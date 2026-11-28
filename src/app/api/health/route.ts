import { NextResponse } from "next/server";

import { getDb } from "@/lib/db";
import { checkHealth } from "@/lib/health";

export const dynamic = "force-dynamic";

export function GET(): NextResponse<{ status: "ok" } | { status: "error" }> {
  try {
    checkHealth(getDb());
    return NextResponse.json({ status: "ok" });
  } catch {
    return NextResponse.json({ status: "error" }, { status: 503 });
  }
}
