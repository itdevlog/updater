import type { z } from "zod";
import { assertSameOrigin, getClientIp, trustProxyFromEnv } from "@/lib/auth/origin";
import type { BucketedRateLimiter } from "@/lib/auth/rate-limit";
import { requireSession } from "@/lib/auth/require-session";
import { UpdaterError } from "@/lib/errors";
import { toErrorResponse } from "./response";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface RateLimitContext {
  request: Request;
  ip: string;
}

export interface RateLimitOptions {
  limiter: BucketedRateLimiter;
  /** Defaults to the single administrator plus the resolved client IP. */
  key?: (context: RateLimitContext) => string;
}

export interface ApiHandlerOptions<TBody = undefined, TQuery = undefined, TParams = undefined> {
  body?: z.ZodType<TBody>;
  query?: z.ZodType<TQuery>;
  params?: z.ZodType<TParams>;
  /** Reject JSON bodies whose UTF-8 byte length exceeds this limit. */
  maxBodyBytes?: number;
  /** Force the Origin check for handlers that are mutations despite their method. */
  mutation?: boolean;
  rateLimit?: BucketedRateLimiter | RateLimitOptions;
}

export interface ApiHandlerContext<TBody = undefined, TQuery = undefined, TParams = undefined> {
  request: Request;
  body: TBody;
  query: TQuery;
  params: TParams;
  ip: string;
}

interface RouteContext {
  params: Promise<Record<string, string | string[]>>;
}

type ApiRoute = (request: Request, context?: RouteContext) => Promise<Response>;

/**
 * Shared boundary for every protected API route: session, Origin, zod input
 * parsing, rate limiting and centralized error mapping. Route modules only
 * provide their schemas and business handler.
 */
export function apiHandler<TBody = undefined, TQuery = undefined, TParams = undefined>(
  options: ApiHandlerOptions<TBody, TQuery, TParams>,
  handler: (context: ApiHandlerContext<TBody, TQuery, TParams>) => Response | Promise<Response>,
): ApiRoute {
  return async (request, routeContext) => {
    try {
      await requireSession(request);
      const trustProxy = trustProxyFromEnv();

      if (options.mutation === true || MUTATING_METHODS.has(request.method.toUpperCase())) {
        assertSameOrigin(request, trustProxy, options.mutation === true);
      }

      const ip = getClientIp(request, trustProxy);
      consumeRateLimit(options.rateLimit, request, ip);

      const query =
        options.query === undefined
          ? (undefined as TQuery)
          : parseInput(
              options.query,
              Object.fromEntries(new URL(request.url).searchParams.entries()),
              "query",
            );

      const body =
        options.body === undefined
          ? (undefined as TBody)
          : parseInput(options.body, await readJson(request, options.maxBodyBytes), "body");

      const params =
        options.params === undefined
          ? (undefined as TParams)
          : parseInput(options.params, routeContext ? await routeContext.params : {}, "params");

      return await handler({ request, body, query, params, ip });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}

async function readJson(request: Request, maxBodyBytes?: number): Promise<unknown> {
  let text: string;
  try {
    text = await readText(request, maxBodyBytes);
  } catch (error) {
    if (error instanceof UpdaterError) {
      throw error;
    }
    throw new UpdaterError("VALIDATION_ERROR", "Invalid JSON body");
  }

  if (text.trim().length === 0) {
    return undefined;
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new UpdaterError("VALIDATION_ERROR", "Invalid JSON body");
  }
}

/**
 * Reads the body incrementally so a declared or chunked payload cannot consume
 * unbounded memory. The limit is enforced in UTF-8 bytes, matching the wire
 * representation rather than JavaScript string length.
 */
async function readText(request: Request, maxBodyBytes: number | undefined): Promise<string> {
  if (maxBodyBytes === undefined) {
    return request.text();
  }

  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBodyBytes) {
    throw bodyTooLarge();
  }
  if (request.body === null) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      total += value.byteLength;
      if (total > maxBodyBytes) {
        await reader.cancel();
        throw bodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
}

function bodyTooLarge(): UpdaterError {
  return new UpdaterError("VALIDATION_ERROR", "Request body is too large");
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new UpdaterError("VALIDATION_ERROR", `Invalid request ${label}`);
  }
  return result.data;
}

function consumeRateLimit(
  rateLimit: BucketedRateLimiter | RateLimitOptions | undefined,
  request: Request,
  ip: string,
): void {
  if (rateLimit === undefined) {
    return;
  }

  const limiter = "limiter" in rateLimit ? rateLimit.limiter : rateLimit;
  const key =
    "limiter" in rateLimit && rateLimit.key !== undefined
      ? rateLimit.key({ request, ip })
      : `admin:${ip}`;

  if (!limiter.consume(key)) {
    throw new UpdaterError("RATE_LIMITED", "Too many requests");
  }
}
