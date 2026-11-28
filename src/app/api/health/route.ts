import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export function GET(): NextResponse<{ status: "ok" }> {
  return NextResponse.json({ status: "ok" });
}
