import { NextRequest, NextResponse } from "next/server";
import { getAuth } from "@/lib/auth";
import { appNow } from "@/lib/devClock";
import { townSet } from "@/lib/guide/town";
import { townSetResponse } from "@/lib/guide/town/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/guide/town-set?churchId=
// This week's prepared conversations for the church's town (heartbeat-agent-contract.md §12). Signed in.
// The church id is not stored against the person, and the log line has neither.
export async function GET(request: NextRequest) {
  const { status, body } = await townSetResponse(request.nextUrl, { signedIn: async () => Boolean(await getAuth()), townSet, now: appNow });
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
