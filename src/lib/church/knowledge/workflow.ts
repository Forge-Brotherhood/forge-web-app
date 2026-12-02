import { sleep } from "workflow";
import { advance, claimSlot, failRun } from "./steps";

/**
 * A church's first read, and a refresh of one layer, as Vercel Workflows (church-knowledge-phase1-plan.md
 * §3, §5): wait for one of the app's run slots, then step through the phases until the run is done. The
 * run row says which kind it is. Only the run id passes between steps. A step that still fails after its
 * retries ends the run as failed; the church keeps whatever pages it had.
 */

const MAX_STEPS = 300;

export async function firstRead(runId: string) {
  "use workflow";
  await runToEnd(runId);
}

export async function refresh(runId: string) {
  "use workflow";
  await runToEnd(runId);
}

async function runToEnd(runId: string) {
  while (!(await claimSlot(runId))) await sleep("2m");
  try {
    for (let i = 0; i < MAX_STEPS; i++) if ((await advance(runId)) === "done") return;
    await failRun(runId, "too many steps");
  } catch (e) {
    await failRun(runId, `step failed: ${e instanceof Error ? e.name : "error"}`);
  }
}
