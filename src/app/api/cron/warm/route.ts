import { NextRequest, NextResponse } from "next/server";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/cron/warm
// Keeps the server warm. Most API routes, the app's included, share one function, which goes cold
// after about five idle minutes; the next request then waits 1.5-2 s while it starts. Vercel cron
// calls this every three minutes. It sets no limits of its own, so it lands in that shared function.
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return new NextResponse(null, { status: 204 });
}
