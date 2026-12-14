import { z } from "zod";
import { instant, timeZone } from "@/lib/heartbeat/schemas";
import { isGuideAgentEnabled, type Tier } from "./config";
import type { GuideStore } from "./store";
import { nudgeAt } from "./tiers";

/** The phone's guide requests, apart from HTTP (heartbeat-agent-contract.md §8, §10). */

export const putGuideStateSchema = z.object({
  timezone: timeZone,
  sendTimes: z.array(instant).max(7),
  pushEnabled: z.boolean(),
});

type Deps = { store: GuideStore; isPlus: (userId: string) => Promise<boolean>; env?: Record<string, string | undefined> };

/** lastRunAt: when the guide last looked, which "What Lumen remembers" shows. */
export async function getGuideState(deps: Deps, userId: string): Promise<{ available: boolean; grantExpiresAt: string | null; tier: Tier; lastRunAt: string | null }> {
  const [expiresAt, plus, state] = await Promise.all([deps.store.grantExpiresAt(userId), deps.isPlus(userId).catch(() => false), deps.store.getState(userId)]);
  return { available: isGuideAgentEnabled(deps.env), grantExpiresAt: expiresAt?.toISOString() ?? null, tier: plus ? "plus" : "free", lastRunAt: state?.lastRunAt?.toISOString() ?? null };
}

export async function putGuideState(deps: Deps, userId: string, body: z.infer<typeof putGuideStateSchema>, now: Date): Promise<void> {
  await deps.store.putState(userId, { timezone: body.timezone, sendTimes: body.sendTimes.map((t) => new Date(t)), pushEnabled: body.pushEnabled }, now);
}

/** Plus only: the next run comes now, or two hours after the last one. */
export async function nudge(deps: Deps, userId: string, now: Date): Promise<"nudged" | "off" | "not_plus" | "no_state"> {
  if (!isGuideAgentEnabled(deps.env)) return "off";
  if (!(await deps.isPlus(userId).catch(() => false))) return "not_plus";
  const state = await deps.store.getState(userId);
  if (!state) return "no_state";
  await deps.store.nudge(userId, nudgeAt(now, state.lastRunAt), now);
  return "nudged";
}
