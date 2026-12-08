import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { guideDeps } from "@/lib/evals/suites/guide";
import { callItemGrader } from "./rubric";
import { runGuideEvalStage, type EvalResultStore, type EvalStage } from "./stage";

/** The guide eval's Workflow steps. Each takes the result's id and returns a status string. Not retried: a retry would call the model again. */

const json = (value: unknown) => value as Prisma.InputJsonValue;

const store: EvalResultStore = {
  load: async (id) => {
    const row = await prisma.evalResult.findUnique({ where: { id }, select: { caseId: true, status: true, raw: true, createdAt: true } });
    return row && { caseId: row.caseId, status: row.status, raw: row.raw, startedAt: row.createdAt };
  },
  saveState: async (id, state) => {
    await prisma.evalResult.update({ where: { id }, data: { raw: json(state) } });
  },
  finish: async (id, d) => {
    await prisma.evalResult.update({
      where: { id },
      data: {
        status: "done",
        output: d.output,
        raw: json(d.raw),
        checks: json(d.checks),
        items: d.items ? json(d.items) : Prisma.JsonNull,
        grade: d.grade ? json(d.grade) : Prisma.JsonNull,
        passed: d.passed,
        error: d.error,
        durationMs: d.durationMs,
      },
    });
  },
};

const stage = (name: EvalStage, resultId: string) =>
  runGuideEvalStage(name, resultId, { store, guide: guideDeps, grade: callItemGrader, now: () => new Date() }).catch(() => "failed");

export async function guideEvalHeartbeat(resultId: string): Promise<string> {
  "use step";
  return stage("heartbeat", resultId);
}
guideEvalHeartbeat.maxRetries = 0;

export async function guideEvalActions(resultId: string): Promise<string> {
  "use step";
  return stage("actions", resultId);
}
guideEvalActions.maxRetries = 0;

export async function guideEvalGrade(resultId: string): Promise<string> {
  "use step";
  return stage("grade", resultId);
}
guideEvalGrade.maxRetries = 0;
