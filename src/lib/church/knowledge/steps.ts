import { prisma } from "@/lib/prisma";
import { browserRenderer } from "./browser";
import { runPhase } from "./phase";
import { loadRun, saveRun, type Phase } from "./state";
import { finishRun, STALE_MS } from "./store";

/**
 * The Workflow's steps (church-knowledge-phase1-plan.md §3). Each takes the run id, loads the run,
 * does at most STEP_MS of one phase's work, and saves before returning the next phase. Nothing
 * but steps lives here, so the workflow bundle drops everything they import. No page text is
 * passed between steps or logged.
 */

const STEP_MS = 120_000;
const MAX_RUNNING = 4; // church runs at a time across the app (plan §5)

/** True when fewer than MAX_RUNNING runs that started before this one are still running. */
export async function claimSlot(runId: string): Promise<boolean> {
  "use step";
  const run = await prisma.churchKnowledgeRun.findUniqueOrThrow({ where: { id: runId }, select: { startedAt: true } });
  const ahead = await prisma.churchKnowledgeRun.count({ where: { status: "running", id: { not: runId }, startedAt: { lt: run.startedAt, gt: new Date(Date.now() - STALE_MS) } } });
  return ahead < MAX_RUNNING;
}

/** One step of the run: the current phase, up to STEP_MS of it. Returns the phase to run next. */
export async function advance(runId: string): Promise<Phase> {
  "use step";
  // A step delivered again after its function was ended can find its run already failed: stop there.
  const { status } = await prisma.churchKnowledgeRun.findUniqueOrThrow({ where: { id: runId }, select: { status: true } });
  if (status !== "running") {
    console.info(JSON.stringify({ tag: "church.knowledge", event: "not-running", runId, status }));
    return "done";
  }
  const renderer = browserRenderer();
  try {
    const run = await loadRun(runId, renderer.render);
    const next = await runPhase(run, Date.now() + STEP_MS);
    await saveRun(run, next);
    if (next === "done") await finishRun(runId, "done", run.k.errors);
    console.info(JSON.stringify({ tag: "church.knowledge", event: "step", runId, phase: run.phase, next, sources: run.k.sources.length, pages: run.k.pages.size, requests: run.k.cost.requests, cents: Math.round(run.k.cost.cents) }));
    return next;
  } finally {
    await renderer.close();
  }
}
advance.maxRetries = 2;

export async function failRun(runId: string, why: string) {
  "use step";
  await finishRun(runId, "failed", [why.slice(0, 200)]);
  console.info(JSON.stringify({ tag: "church.knowledge", event: "failed", runId }));
}
