import { sleep } from "workflow";
import { claimTownSlot, finishTownRun, gatherStep, writeSetStep } from "./steps";

/**
 * A town's weekly gather and set (heartbeat-agent-contract.md §12) as a Vercel Workflow: wait for one of
 * the town run slots, gather, then write the set. Only the run id passes between steps. A step that
 * still fails after its retries ends the run as failed; the town keeps the items and set it had.
 */
export async function townGather(runId: string) {
  "use workflow";
  while (!(await claimTownSlot(runId))) await sleep("2m");
  try {
    const gathered = await gatherStep(runId);
    if (gathered === "not-running") return;
    const written = gathered === "gathered" ? await writeSetStep(runId) : gathered;
    if (written === "not-running") return;
    await finishTownRun(runId, "done", written === "written" ? undefined : `set: ${written}`);
  } catch (e) {
    await finishTownRun(runId, "failed", `step failed: ${e instanceof Error ? e.name : "error"}`);
  }
}
