import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import { NO_CACHE_HEADERS } from "@/lib/http";

export async function POST() {
  const session = await getSession();
  session.destroy();
  return NextResponse.json({ ok: true }, { status: 200, headers: NO_CACHE_HEADERS });
}
