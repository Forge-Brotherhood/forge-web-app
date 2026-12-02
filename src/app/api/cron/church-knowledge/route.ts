import { NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { z } from "zod";
import { dueRefreshes, failStaleRuns, finishRun, openFirstRead, openRefresh } from "@/lib/church/knowledge/store";
import { firstRead, refresh } from "@/lib/church/knowledge/workflow";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";
import { appNow } from "@/lib/devClock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ churchId: z.string().min(1), layer: z.enum(["teaching", "ways", "foundations"]).optional() });
// Refreshes started per hourly call; past the app's 4 run slots they wait their turn in the Workflow.
const REFRESHES_PER_CALL = 20;

// GET /api/cron/church-knowledge
// Hourly. Starts a refresh of each church's most overdue layer (church-knowledge-phase1-plan.md §5),
// only while knowledge reads are switched on. Protected by the cron secret. Logs counts only.
export async function GET(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (process.env.CHURCH_KNOWLEDGE_READS !== "on") return NextResponse.json({ started: 0, off: true });
  const summary = { stale: 0, due: 0, started: 0, skipped: 0, failed: 0 };
  try {
    summary.stale = await failStaleRuns(appNow());
    const due = await dueRefreshes(appNow(), REFRESHES_PER_CALL);
    summary.due = due.length;
    for (const { churchId, layer } of due) {
      const runId = await openRefresh(churchId, layer);
      if (!runId) {
        summary.skipped++;
        continue;
      }
      try {
        await start(refresh, [runId]);
        summary.started++;
      } catch (error) {
        await finishRun(runId, "failed", [`start: ${error instanceof Error ? error.name : "error"}`]);
        summary.failed++;
      }
    }
    console.info(JSON.stringify({ tag: "api.cron.church-knowledge", event: "refreshes", ...summary }));
    return NextResponse.json(summary, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error(JSON.stringify({ tag: "api.cron.church-knowledge", event: "refreshes-failed", error: error instanceof Error ? error.name : "unknown", ...summary }));
    return NextResponse.json({ error: "Refreshes failed" }, { status: 500 });
  }
}

// POST /api/cron/church-knowledge  { churchId, layer? }
// Starts a church's first knowledge read by hand (church-knowledge-phase1-plan.md §9 step 3), or with a
// layer a refresh of it now (the admin's "read again now", plan §6), whether or not reads are switched on.
// Protected by the cron secret. Logs ids and outcomes only.
export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request data" }, { status: 400 });
  const { churchId, layer } = parsed.data;
  const runId = layer ? await openRefresh(churchId, layer) : await openFirstRead(churchId);
  if (!runId) return NextResponse.json({ started: false }, { status: 409 });
  try {
    if (layer) await start(refresh, [runId]);
    else await start(firstRead, [runId]);
  } catch (error) {
    await finishRun(runId, "failed", [`start: ${error instanceof Error ? error.name : "error"}`]);
    console.error(JSON.stringify({ tag: "api.cron.church-knowledge", event: "start-failed", runId }));
    return NextResponse.json({ error: "Could not start the read" }, { status: 500 });
  }
  console.info(JSON.stringify({ tag: "api.cron.church-knowledge", event: "started", runId, layer: layer ?? null }));
  return NextResponse.json({ started: true, runId });
}
