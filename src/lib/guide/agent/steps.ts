import { resolveShowBlockCall, type GuideBlockKind } from "@/lib/guide/uiBlocks";
import type { GoalShape } from "@/lib/goals/goalTypes";
import { listShared, saveShared, sealWith, unwrapGuideKeys } from "@/lib/guide/vault/sharedVault";
import { aroundEntries, townSet } from "@/lib/guide/town";
import { appNow } from "@/lib/devClock";
import { renderEntries } from "./entries";
import { postResponses } from "./model";
import { prismaGuideStore } from "./prismaStore";
import { guidePrompt } from "./prompts";
import { runEnd, runGuideStep, type StepDeps, type StepStatus } from "./run";
import { OPENING_BLOCK_KINDS, type StepKind } from "./session";

/**
 * The Workflow's steps (heartbeat-agent-contract.md §10). Each takes the run id and returns only a
 * status string: the agent's exchange, the person's entries and the folder stay inside the step.
 * A step never throws, and is not retried: a retry would run the whole agent again.
 */

const deps: StepDeps = {
  store: prismaGuideStore,
  unwrapGuideKeys,
  listShared,
  saveShared,
  sealWith,
  renderEntries,
  aroundEntries,
  townSet,
  callModel: postResponses,
  prompt: guidePrompt,
  resolveBlock: (userId, argumentsJson, blockId) => resolveShowBlockCall({ argumentsJson, allowedKinds: OPENING_BLOCK_KINDS, userId, blockId }),
  resolveCard: (userId, argumentsJson, kind, blockId, goals) =>
    resolveShowBlockCall({
      argumentsJson,
      allowedKinds: [kind as GuideBlockKind],
      userId,
      blockId,
      goalIds: goals.map((g) => g.id),
      goalShapes: Object.fromEntries(goals.map((g) => [g.id, g.shape])) as Record<string, GoalShape>,
    }),
  log: (event) => console.info(JSON.stringify(event)),
  now: appNow,
};

const step = async (kind: StepKind, runId: string): Promise<StepStatus> => {
  try {
    return await runGuideStep(kind, runId, deps);
  } catch (error) {
    console.error(JSON.stringify({ tag: "guide.step", runId, step: kind, status: "error", error: error instanceof Error ? error.name : "unknown" }));
    return "failed";
  }
};

/** Queued becomes running. Returns "full", "quick", "light", or "none" when there is nothing to run. */
export async function startRun(runId: string): Promise<string> {
  "use step";
  return (await prismaGuideStore.markRunning(runId)) ?? "none";
}

export async function heartbeatStep(runId: string): Promise<string> {
  "use step";
  return step("heartbeat", runId);
}
heartbeatStep.maxRetries = 0;

export async function actionsStep(runId: string): Promise<string> {
  "use step";
  return step("actions", runId);
}
actionsStep.maxRetries = 0;

export async function quickStep(runId: string): Promise<string> {
  "use step";
  return step("quick", runId);
}
quickStep.maxRetries = 0;

export async function lightStep(runId: string): Promise<string> {
  "use step";
  return step("light", runId);
}
lightStep.maxRetries = 0;

/** Ends the run from the last step's status. A run a step already failed keeps its error code. */
export async function endRun(runId: string, status: string): Promise<void> {
  "use step";
  const ended = runEnd(status);
  await prismaGuideStore.endRun(runId, ended.status, ended.error, appNow());
  console.info(JSON.stringify({ tag: "guide.run", runId, status: ended.status, code: status }));
}
