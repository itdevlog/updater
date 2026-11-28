import { NextResponse } from "next/server";

import { getDb } from "@/lib/db";
import { checkHealth } from "@/lib/health";
import { getRuntime } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export function GET(): NextResponse<{ status: "ok" } | { status: "error" }> {
  try {
    // Prefer the runtime's handle once the worker has booted; both point at the
    // same SQLite database.
    checkHealth(getRuntime()?.db ?? getDb());
    return NextResponse.json({ status: "ok" });
  } catch {
    return NextResponse.json({ status: "error" }, { status: 503 });
  }
}
