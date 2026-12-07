import { appNow } from "@/lib/devClock";
import { prismaGuideStore as store } from "@/lib/guide/agent/prismaStore";
import { nudge } from "@/lib/guide/agent/stateApi";
import { heartbeatRoute, noStore } from "@/lib/heartbeat/http";
import { isPlusAccount } from "@/lib/subscription/status";

export const runtime = "nodejs";

// POST /api/guide/nudge  (no body)
// Sent by the phone after it writes an answer: a Plus person's next run comes sooner (contract §10).
export const POST = heartbeatRoute("api.guide.nudge", async ({ userId, log }) => {
  const outcome = await nudge({ store, isPlus: isPlusAccount }, userId, appNow());
  log({ event: outcome });
  return noStore({ nudged: outcome === "nudged" });
});
