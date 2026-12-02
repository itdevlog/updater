import { NextResponse } from "next/server";
import { checkRuntimeHealth } from "@/lib/health";
import { getRuntime } from "@/lib/runtime";

export const dynamic = "force-dynamic";

export function GET() {
  try {
    return NextResponse.json(checkRuntimeHealth(getRuntime()));
  } catch {
    return NextResponse.json({ status: "error" }, { status: 503 });
  }
}
