import { guideEvalActions, guideEvalGrade, guideEvalHeartbeat } from "./steps";

/**
 * One run of one guide eval case as a Vercel Workflow, as church knowledge and guide runs are: a case
 * takes minutes, longer than a request may. Only the result's id passes between steps. The run page
 * polls the result until its status is "done".
 */
export async function guideEvalItem(resultId: string) {
  "use workflow";
  let status = await guideEvalHeartbeat(resultId);
  if (status === "ok") status = await guideEvalActions(resultId);
  if (status === "ok") await guideEvalGrade(resultId);
}
