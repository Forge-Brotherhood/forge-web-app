import { createHash } from "node:crypto";
import { callUsd } from "@/lib/evals/cost";
import { GRADER_MODEL } from "@/lib/evals/grader";
import { GUIDE_CASES, guideCase } from "@/lib/evals/guide/cases";
import { callItemGrader, RUBRIC_TEXT } from "@/lib/evals/guide/rubric";
import { runGuideCase, type GuideDeps } from "@/lib/evals/guide/run";
import type { EvalSuite } from "@/lib/evals/types";
import { modelFor } from "@/lib/guide/agent/config";
import { postResponses } from "@/lib/guide/agent/model";
import { guidePrompt } from "@/lib/guide/agent/prompts";
import { OPENING_BLOCK_KINDS } from "@/lib/guide/agent/session";
import { resolveShowBlockCall } from "@/lib/guide/uiBlocks";

/**
 * The guide agent (heartbeat-agent-plan.md §10): invented people through a heartbeat and then an
 * actions step with the real model and the agent's own session, searches answered from recordings.
 * Code checks per idea, per action and per run; the grader answers the rubric's questions for each
 * of the twelve strongest ideas and each action. A case takes minutes, so it runs as a Workflow.
 */

/** Cards are made as for a reader with no settings: the provider's default translation. */
const EVAL_USER = "eval-guide";

export const guideDeps: GuideDeps = {
  callModel: postResponses,
  prompt: guidePrompt,
  resolveBlock: (argumentsJson, blockId) => resolveShowBlockCall({ argumentsJson, allowedKinds: OPENING_BLOCK_KINDS, userId: EVAL_USER, blockId }),
};

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

const promptsHash = () => {
  try {
    return hash(guidePrompt("heartbeat") + guidePrompt("actions"));
  } catch {
    return "unread";
  }
};

const MODEL = modelFor("plus");
/** A rough figure for one case: rounds replay the whole exchange, so input grows with each. */
const ROUNDS = { heartbeat: 8, actions: 10 };
const OUTPUT_TOKENS_PER_ROUND = 1500;
const GRADER_CALLS = 17;

const caseChars = (caseId: string) => {
  const c = guideCase(caseId);
  return c.person.length + c.around.length + Object.values(c.files ?? {}).join("").length;
};

export const guideSuite: EvalSuite = {
  id: "guide",
  title: "Guide agent",
  description:
    "Invented people through the guide's heartbeat and actions steps with the real model; searches are recorded. Code checks per idea, per action and per run, and the rubric's questions asked of each of the twelve strongest ideas and each action. Each case runs as a Workflow and takes minutes.",
  repeats: 1,
  model: MODEL,
  version: `${MODEL}, prompts ${promptsHash()}, cases ${hash(JSON.stringify(GUIDE_CASES))}, rubric ${hash(RUBRIC_TEXT)}`,
  rubric: RUBRIC_TEXT,
  cases: GUIDE_CASES.map((c) => ({ id: c.id, title: c.title, input: c.input, expect: c.expect })),
  // The heartbeat's first round: the instructions are about 30,000 characters, then the case.
  promptChars: (caseId) => 30_000 + caseChars(caseId),
  graderContext: (caseId) => {
    const c = guideCase(caseId);
    return `${c.person}\n\n${c.around}`;
  },
  workflow: true,
  usd: (caseId) => {
    const first = 30_000 + caseChars(caseId);
    const heartbeat = ROUNDS.heartbeat * (first + 15_000);
    const actions = ROUNDS.actions * (first + 45_000);
    const model = callUsd(MODEL, heartbeat + actions, (ROUNDS.heartbeat + ROUNDS.actions) * OUTPUT_TOKENS_PER_ROUND);
    const grader = GRADER_CALLS * callUsd(GRADER_MODEL, caseChars(caseId) + 6_000, 800);
    return model + grader;
  },
  run: (caseId) => runGuideCase(guideCase(caseId), guideDeps, callItemGrader),
};
