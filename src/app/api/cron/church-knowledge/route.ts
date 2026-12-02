import { NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { z } from "zod";
import { finishRun, openFirstRead } from "@/lib/church/knowledge/store";
import { firstRead } from "@/lib/church/knowledge/workflow";
import { isCronAuthorized } from "@/lib/heartbeat/cronAuth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ churchId: z.string().min(1) });

// POST /api/cron/church-knowledge  { churchId }
// Starts a church's first knowledge read by hand (church-knowledge-phase1-plan.md §9 step 3), whether
// or not reads on resolve are switched on. Protected by the cron secret. Logs ids and outcomes only.
export async function POST(request: NextRequest) {
  if (!isCronAuthorized(request.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid request data" }, { status: 400 });
  const runId = await openFirstRead(parsed.data.churchId);
  if (!runId) return NextResponse.json({ started: false }, { status: 409 });
  try {
    await start(firstRead, [runId]);
  } catch (error) {
    await finishRun(runId, "failed", [`start: ${error instanceof Error ? error.name : "error"}`]);
    console.error(JSON.stringify({ tag: "api.cron.church-knowledge", event: "start-failed", runId }));
    return NextResponse.json({ error: "Could not start the read" }, { status: 500 });
  }
  console.info(JSON.stringify({ tag: "api.cron.church-knowledge", event: "started", runId }));
  return NextResponse.json({ started: true, runId });
}
