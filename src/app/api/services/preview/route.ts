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
import { getService } from "@/lib/db/repositories/services";
import type { Service } from "@/lib/domain/service";
import { serviceConfigSchema, type ServiceConfigFor } from "@/lib/domain/service-config";
import { isServiceType, type ServiceType } from "@/lib/domain/types";
import { strategyFor } from "@/lib/updaters";
import type { CommandPreview } from "@/lib/updaters/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface DraftService {
  id: string;
  serverId: string;
  type: ServiceType;
  name: string;
  identifier: string;
  path: string | null;
  config: ServiceConfigFor<ServiceType>;
  state: "discovered";
  status: "unknown";
  currentVersion: null;
  availableVersion: null;
  updateAvailable: false;
  lastCheckedAt: null;
  lastAppliedAt: null;
  lastError: null;
  createdAt: 0;
  updatedAt: 0;
}

/** The strategies only read `type` and `config`, so a draft can stand in for a row. */
function draftService(type: ServiceType, config: ServiceConfigFor<ServiceType>): Service {
  const service: DraftService = {
    id: "preview",
    serverId: "preview",
    type,
    name: "preview",
    identifier: "preview",
    path: null,
    config,
    state: "discovered",
    status: "unknown",
    currentVersion: null,
    availableVersion: null,
    updateAvailable: false,
    lastCheckedAt: null,
    lastAppliedAt: null,
    lastError: null,
    createdAt: 0,
    updatedAt: 0,
  };

  return service as unknown as Service;
}

function previewFor(type: ServiceType, config: ServiceConfigFor<ServiceType>): CommandPreview[] {
  const service = draftService(type, config);
  return strategyFor(service).preview(service);
}

/**
 * Previews an unsaved config (`{type, config}`), one saved service
 * (`{serviceId}`) or several saved services (`{ids}`). Preview never mutates
 * anything and works for every service state.
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const raw = await readJsonBody(request);
    if (raw === undefined || typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return jsonError("VALIDATION_ERROR", "Request body must be a JSON object", 400);
    }
    const body = raw as Record<string, unknown>;

    if (Array.isArray(body.ids)) {
      const ids = body.ids;
      if (!ids.every((id): id is string => typeof id === "string" && id.trim() !== "")) {
        return jsonError("VALIDATION_ERROR", "ids must be an array of service ids", 400);
      }
      const db = getDb();
      const previews = ids.map((serviceId) => {
        const service = getService(db, serviceId);
        return { serviceId, preview: strategyFor(service).preview(service) };
      });
      return jsonOk({ previews });
    }

    const serviceId =
      typeof body.serviceId === "string"
        ? body.serviceId
        : typeof body.id === "string"
          ? body.id
          : null;
    if (serviceId !== null) {
      if (serviceId.trim() === "") {
        return jsonError("VALIDATION_ERROR", "serviceId must not be empty", 400);
      }
      const service = getService(getDb(), serviceId);
      return jsonOk({ preview: strategyFor(service).preview(service) });
    }

    const type = body.type;
    if (typeof type !== "string" || !isServiceType(type)) {
      return jsonError(
        "VALIDATION_ERROR",
        "Provide type/config, serviceId, or ids for a preview",
        400,
      );
    }
    if (body.config === undefined) {
      return jsonError("VALIDATION_ERROR", "config is required", 400);
    }

    const parsed = serviceConfigSchema(type).safeParse(body.config);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    return jsonOk({ preview: previewFor(type, parsed.data) });
  } catch (error) {
    return toErrorResponse(error);
  }
}
