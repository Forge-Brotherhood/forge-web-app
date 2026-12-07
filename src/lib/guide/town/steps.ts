import { prisma } from "@/lib/prisma";
import { callKnowledgeModel } from "@/lib/church/knowledge/model";
import { gatherTown, writeTownSet } from "./run";
import { prismaTownStore, TOWN_STALE_MS } from "./store";

/**
 * The town Workflow's steps, as the church knowledge steps are built: each takes the run id and returns
 * only a status string. Nothing found or written is passed between steps or logged. Nothing but steps
 * lives here, so the workflow bundle drops everything they import.
 */

const MAX_RUNNING = 2; // town runs at a time across the app
const deps = () => ({ model: callKnowledgeModel, store: prismaTownStore });

/** True when fewer than MAX_RUNNING town runs that started before this one are still running. */
export async function claimTownSlot(runId: string): Promise<boolean> {
  "use step";
  const run = await prisma.townRun.findUniqueOrThrow({ where: { id: runId }, select: { startedAt: true } });
  const ahead = await prisma.townRun.count({ where: { status: "running", id: { not: runId }, startedAt: { lt: run.startedAt, gt: new Date(Date.now() - TOWN_STALE_MS) } } });
  return ahead < MAX_RUNNING;
}

export async function gatherStep(runId: string): Promise<string> {
  "use step";
  const status = await gatherTown(runId, new Date(), deps());
  console.info(JSON.stringify({ tag: "guide.town", event: "gather", runId, status }));
  return status;
}
gatherStep.maxRetries = 1;

export async function writeSetStep(runId: string): Promise<string> {
  "use step";
  const status = await writeTownSet(runId, new Date(), deps());
  console.info(JSON.stringify({ tag: "guide.town", event: "set", runId, status }));
  return status;
}
writeSetStep.maxRetries = 1;

export async function finishTownRun(runId: string, status: "done" | "failed", why?: string) {
  "use step";
  await prismaTownStore.finish(runId, status, why ? [why.slice(0, 200)] : []);
  console.info(JSON.stringify({ tag: "guide.town", event: status, runId }));
}
