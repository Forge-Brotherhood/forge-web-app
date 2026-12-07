import type { EvalCheck, Grade } from "@/lib/evals/types";
import { guideCase } from "./cases";
import type { GuideItem, ItemGrader } from "./rubric";
import { describeState, emptyState, finishGuideCase, runGuideStage, type GuideDeps, type GuideState } from "./run";

/**
 * One Workflow step of a guide eval case: the heartbeat, the actions, or the checks and grading. What
 * a stage leaves is saved with the result (synthetic, so readable), and the next stage starts from it.
 * A failure ends the result with its error, so the run page stops waiting on it.
 */

export type EvalStage = "heartbeat" | "actions" | "grade";
export type StageStatus = "ok" | "failed" | "missing" | "not_running";

export type FinishData = {
  output: string;
  raw: GuideState;
  checks: EvalCheck[];
  items: GuideItem[] | null;
  grade: Grade | null;
  passed: boolean;
  error: string | null;
  durationMs: number;
};

export type EvalResultStore = {
  load: (resultId: string) => Promise<{ caseId: string; status: string; raw: unknown; startedAt: Date } | null>;
  saveState: (resultId: string, state: GuideState) => Promise<void>;
  finish: (resultId: string, data: FinishData) => Promise<void>;
};

export type StageDeps = { store: EvalResultStore; guide: GuideDeps; grade: ItemGrader; now: () => Date };

export async function runGuideEvalStage(stage: EvalStage, resultId: string, deps: StageDeps): Promise<StageStatus> {
  const row = await deps.store.load(resultId);
  if (!row) return "missing";
  if (row.status !== "running") return "not_running";
  const c = guideCase(row.caseId);
  const state = stage === "heartbeat" ? emptyState(c) : (row.raw as GuideState);
  const durationMs = () => deps.now().getTime() - row.startedAt.getTime();
  try {
    if (stage === "grade") {
      const run = await finishGuideCase(c, state, deps.grade);
      await deps.store.finish(resultId, {
        output: run.output,
        raw: state,
        checks: run.checks,
        items: run.items,
        grade: run.grade,
        passed: run.checks.every((ch) => ch.pass) && run.grade.pass,
        error: null,
        durationMs: durationMs(),
      });
    } else {
      await deps.store.saveState(resultId, await runGuideStage(stage, c, state, deps.guide));
    }
    return "ok";
  } catch (error) {
    const message = `${stage}: ${error instanceof Error ? error.message : "failed"}`;
    await deps.store.finish(resultId, { output: describeState(state), raw: state, checks: [], items: null, grade: null, passed: false, error: message, durationMs: durationMs() });
    return "failed";
  }
}
