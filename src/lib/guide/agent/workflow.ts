import { actionsStep, endRun, heartbeatStep, lightStep, startRun } from "./steps";

/**
 * A guide run as a Vercel Workflow (heartbeat-agent-contract.md §10), as church knowledge runs. Only
 * the run id passes between steps, and each step returns only a status string. Plus: a heartbeat,
 * then actions. Free: one light pass.
 */
export async function guideRun(runId: string) {
  "use workflow";
  const kind = await startRun(runId);
  if (kind === "none") return;
  let status: string;
  if (kind === "light") status = await lightStep(runId);
  else {
    status = await heartbeatStep(runId);
    if (status === "ok") status = await actionsStep(runId);
  }
  await endRun(runId, status);
}
