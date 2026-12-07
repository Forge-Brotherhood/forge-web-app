import { appNow } from "@/lib/devClock";
import { prismaGuideStore as store } from "@/lib/guide/agent/prismaStore";
import { getGuideState, putGuideState, putGuideStateSchema } from "@/lib/guide/agent/stateApi";
import { heartbeatRoute, noStore, readBody } from "@/lib/heartbeat/http";
import { isPlusAccount } from "@/lib/subscription/status";

export const runtime = "nodejs";

// GET /api/guide/state
// Whether the guide agent is on, when this person's guide grant ends, and their plan.
export const GET = heartbeatRoute("api.guide.state.get", async ({ userId }) => noStore(await getGuideState({ store, isPlus: isPlusAccount }, userId)));

// PUT /api/guide/state  { timezone, sendTimes, pushEnabled }
export const PUT = heartbeatRoute("api.guide.state.put", async ({ userId, request, log }) => {
  await putGuideState({ store, isPlus: isPlusAccount }, userId, await readBody(request, putGuideStateSchema), appNow());
  log({ event: "state_saved" });
  return noStore({ ok: true });
});
