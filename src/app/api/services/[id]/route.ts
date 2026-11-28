import type { NextResponse } from "next/server";

import {
  jsonError,
  jsonOk,
  jsonValidationError,
  readJsonBody,
  toErrorResponse,
} from "@/lib/api/response";
import { assertSameOrigin } from "@/lib/auth/origin";
import { getDb } from "@/lib/db";
import {
  deleteServiceIfNotEnabled,
  getServiceRow,
  updateServiceConfig,
  updateServiceName,
} from "@/lib/db/repositories/services";
import type { ServiceConfig } from "@/lib/domain/service-config";
import { isServiceType } from "@/lib/domain/types";
import { serviceConfigSchema, servicePatchSchema } from "@/lib/validation/service";
import { getServiceDetail } from "@/lib/views/service-detail";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface ServiceRouteContext {
  params: Promise<{ id: string }>;
}

function notFound(): NextResponse {
  return jsonError("NOT_FOUND", "Service not found", 404);
}

/** Returns the service with its check history and recent jobs. */
export async function GET(_request: Request, context: ServiceRouteContext): Promise<NextResponse> {
  try {
    const { id } = await context.params;
    const detail = await getServiceDetail(getDb(), id);
    if (detail === null) {
      return notFound();
    }

    return jsonOk(detail);
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * Renames a service and/or replaces its config. Config shape is validated with
 * the shared schema for the stored service type before anything is written.
 */
export async function PATCH(request: Request, context: ServiceRouteContext): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    const row = getServiceRow(db, id);
    if (row === undefined) {
      return notFound();
    }

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = servicePatchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    let config: ServiceConfig | undefined;
    if (parsed.data.config !== undefined) {
      if (!isServiceType(row.type)) {
        return jsonError("CONFIG_INVALID", "Service has an unknown type", 500);
      }
      const configResult = serviceConfigSchema(row.type).safeParse(parsed.data.config);
      if (!configResult.success) {
        return jsonValidationError(configResult.error);
      }
      config = configResult.data;
    }

    if (parsed.data.name !== undefined) {
      updateServiceName(db, id, parsed.data.name);
    }
    if (config !== undefined) {
      updateServiceConfig(db, id, config);
    }

    const detail = await getServiceDetail(db, id);
    if (detail === null) {
      return notFound();
    }

    return jsonOk(detail);
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** Deletes a service unless it is enabled. Enabled services return 409. */
export async function DELETE(
  request: Request,
  context: ServiceRouteContext,
): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const { id } = await context.params;
    const db = getDb();
    if (getServiceRow(db, id) === undefined) {
      return notFound();
    }

    const deleted = deleteServiceIfNotEnabled(db, id);
    if (!deleted) {
      return notFound();
    }

    return jsonOk({ deleted: true });
  } catch (error) {
    return toErrorResponse(error);
  }
}
