import type { NextResponse } from "next/server";

import { jsonOk, toErrorResponse } from "@/lib/api/response";
import { getDb } from "@/lib/db";
import { listJobs } from "@/lib/db/repositories/jobs";
import { isJobKind, isJobStatus, type JobKind, type JobStatus } from "@/lib/domain/job";
import { UpdaterError } from "@/lib/errors";
import type { JobListFilter } from "@/lib/jobs/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

function readInteger(
  params: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = params.get(name);
  if (raw === null || raw === "") {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new UpdaterError("VALIDATION_ERROR", `${name} must be a non-negative integer`);
  }

  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new UpdaterError(
      "VALIDATION_ERROR",
      `${name} must be an integer between ${min} and ${max}`,
    );
  }
  return value;
}

function readStatus(params: URLSearchParams): JobStatus | undefined {
  const value = params.get("status");
  if (value === null || value === "") {
    return undefined;
  }
  if (!isJobStatus(value)) {
    throw new UpdaterError("VALIDATION_ERROR", `Unknown job status "${value}"`);
  }
  return value;
}

function readKind(params: URLSearchParams): JobKind | undefined {
  const value = params.get("kind");
  if (value === null || value === "") {
    return undefined;
  }
  if (!isJobKind(value)) {
    throw new UpdaterError("VALIDATION_ERROR", `Unknown job kind "${value}"`);
  }
  return value;
}

function readFilter(params: URLSearchParams): JobListFilter {
  const serverId = params.get("serverId") ?? undefined;
  const serviceId = params.get("serviceId") ?? undefined;
  const batchId = params.get("batchId") ?? undefined;

  return {
    status: readStatus(params),
    kind: readKind(params),
    serverId: serverId === "" ? undefined : serverId,
    serviceId: serviceId === "" ? undefined : serviceId,
    batchId: batchId === "" ? undefined : batchId,
  };
}

/** Lists jobs newest first with optional status/kind/server/batch filters. */
export function GET(request: Request): NextResponse {
  try {
    const url = new URL(request.url);
    const filter = readFilter(url.searchParams);
    const limit = readInteger(url.searchParams, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT);
    const offset = readInteger(url.searchParams, "offset", 0, 0, Number.MAX_SAFE_INTEGER);

    const result = listJobs(getDb(), filter, { limit, offset });

    return jsonOk({
      jobs: result.rows,
      total: result.total,
      limit,
      offset,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
