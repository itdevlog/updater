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
import { getSettings, updateSettings } from "@/lib/db/repositories/settings";
import { settingsFormSchema, settingsPatchSchema } from "@/lib/validation/settings";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Returns the fully merged settings, including values still at their defaults. */
export async function GET(): Promise<NextResponse> {
  try {
    return jsonOk(getSettings(getDb()));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/**
 * Applies a validated partial update and returns the merged settings. The
 * scheduler and retention runner re-read persisted settings on every tick, so
 * interval and retention changes apply without a restart.
 */
export async function PATCH(request: Request): Promise<NextResponse> {
  try {
    assertSameOrigin(request);

    const body = await readJsonBody(request);
    if (body === undefined) {
      return jsonError("VALIDATION_ERROR", "Request body must be valid JSON", 400);
    }

    const parsed = settingsPatchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonValidationError(parsed.error);
    }

    const db = getDb();
    const merged = settingsFormSchema.safeParse({ ...getSettings(db), ...parsed.data });
    if (!merged.success) {
      return jsonValidationError(merged.error);
    }

    return jsonOk(updateSettings(db, parsed.data));
  } catch (error) {
    return toErrorResponse(error);
  }
}
