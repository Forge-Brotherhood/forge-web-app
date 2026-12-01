import { NextRequest, NextResponse } from "next/server";
import { refreshDueChurches } from "@/lib/church/refresh";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;
// No new church read starts after this; one read takes about a minute.
const BUDGET_MS = 180_000;

// GET /api/cron/connectors
// Hourly. Reads the churches that are due (church-connector-plan.md §4.3). Protected by the cron secret;
// the middleware lets /api/cron/* through without a Clerk session. Logs counts only.
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const summary = await refreshDueChurches(BUDGET_MS);
    console.info(JSON.stringify({ tag: "api.cron.connectors", event: "done", ...summary }));
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(JSON.stringify({ tag: "api.cron.connectors", event: "failed", error: error instanceof Error ? error.name : "unknown" }));
    return NextResponse.json({ error: "Connectors run failed" }, { status: 500 });
  }
}
