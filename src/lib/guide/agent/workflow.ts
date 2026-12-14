import { actionsStep, endRun, heartbeatStep, lightStep, quickStep, startRun } from "./steps";

/**
 * A guide run as a Vercel Workflow (heartbeat-agent-contract.md §10), as church knowledge runs. Only
 * the run id passes between steps, and each step returns only a status string. Plus: a heartbeat,
 * then actions, or a quick pass (actions only). Free: one light pass.
 */
export async function guideRun(runId: string) {
  "use workflow";
  const kind = await startRun(runId);
  if (kind === "none") return;
  let status: string;
  // A step catches its own errors; this catches a step the platform itself failed (a timeout, a crash),
  // so the run still ends instead of staying "running".
  try {
    if (kind === "light") status = await lightStep(runId);
    else if (kind === "quick") status = await quickStep(runId);
    else {
      status = await heartbeatStep(runId);
      // A heartbeat with nothing new is skipped; the actions step still writes the near readings' lead-ins, and an idea's day may be due.
      if (status === "ok" || status === "nothing_new") status = await actionsStep(runId);
    }
  } catch {
    status = "step_crashed";
  }
  await endRun(runId, status);
}
