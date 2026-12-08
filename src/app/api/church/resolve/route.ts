import { after, NextRequest, NextResponse } from "next/server";
import { start } from "workflow/api";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { resolveChurch } from "@/lib/church/churchStore";
import { finishRun, openFirstRead } from "@/lib/church/knowledge/store";
import { firstRead as knowledgeFirstRead } from "@/lib/church/knowledge/workflow";
import { refreshChurch } from "@/lib/church/refresh";
import { resolveBodySchema } from "@/lib/church/requests";
import { setChurchTown } from "@/lib/guide/town/store";

export const runtime = "nodejs";
// The first read of a new church runs after the response, within this limit.
export const maxDuration = 300;

const noStore = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

// POST /api/church/resolve
// The person confirmed a church: find it (by Places id, then website) or create it, and return its id.
// Nothing about who asked is stored or logged: the log line has neither the user nor the church.
export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  try {
    if (!(await getAuth())) return noStore({ error: "Unauthorized" }, 401);
    const input = resolveBodySchema.parse(await request.json().catch(() => null));
    const { church, created, firstRead } = await resolveChurch(input);
    if (firstRead) after(() => refreshChurch(church, false));
    // The town its address is in (heartbeat-agent-contract.md §12), for the town store.
    if (!church.townId) after(() => setChurchTown(church.id).catch((e) => console.error(JSON.stringify({ tag: "api.church.resolve", event: "town-failed", error: e instanceof Error ? e.name : "unknown" }))));
    // The knowledge base's first read (church-knowledge-phase1-plan.md §5), once it is switched on.
    if (process.env.CHURCH_KNOWLEDGE_READS === "on") after(() => startKnowledgeRead(church.id));
    console.info(JSON.stringify({ tag: "api.church.resolve", event: "resolved", created, firstRead, latencyMs: Date.now() - startedAt }));
    return noStore({ churchId: church.id, status: church.status });
  } catch (error) {
    if (error instanceof z.ZodError) return noStore({ error: "Invalid request data" }, 400);
    console.error(JSON.stringify({ tag: "api.church.resolve", event: "failed", error: error instanceof Error ? error.name : "unknown", latencyMs: Date.now() - startedAt }));
    return noStore({ error: "Could not resolve the church" }, 500);
  }
}

async function startKnowledgeRead(churchId: string) {
  const runId = await openFirstRead(churchId);
  if (!runId) return;
  try {
    await start(knowledgeFirstRead, [runId]);
  } catch (error) {
    await finishRun(runId, "failed", [`start: ${error instanceof Error ? error.name : "error"}`]);
  }
}
