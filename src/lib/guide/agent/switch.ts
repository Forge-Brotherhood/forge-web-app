import type { BeatOutput } from "@/lib/heartbeat/schemas";
import { isGuideAgentEnabled } from "./config";

/**
 * The switch between the old heartbeat and the guide agent (heartbeat-agent-plan.md §12, §14). With
 * GUIDE_AGENT_ENABLED on, a person who holds a live guide grant is the agent's: the old cron does not
 * claim them and the old beat route answers with nothing to do. Otherwise the old heartbeat runs as
 * it always has.
 */

const DAY_MS = 86_400_000;

/** True when the agent has taken over from the old heartbeat for this person. */
export async function guideAgentOwns(
  userId: string,
  now: Date,
  deps: { enabled: boolean; grantExpiresAt: (userId: string) => Promise<Date | null> }
): Promise<boolean> {
  if (!deps.enabled) return false;
  const expiresAt = await deps.grantExpiresAt(userId);
  return expiresAt !== null && expiresAt.getTime() > now.getTime();
}

/** The same, against the database and the environment. */
export async function guideAgentOwnsUser(userId: string, now: Date): Promise<boolean> {
  if (!isGuideAgentEnabled()) return false;
  const { prismaGuideStore } = await import("./prismaStore");
  return guideAgentOwns(userId, now, { enabled: true, grantExpiresAt: (id) => prismaGuideStore.grantExpiresAt(id) });
}

/**
 * A beat that does nothing, as the old route answers when it has nothing to say: no posts, no
 * activities, no model call. The phone applies it as an empty beat and asks again a day later.
 */
export const beatOffOutput = (now: Date): BeatOutput => ({
  v: 1,
  goalChanges: [],
  activities: [],
  posts: [],
  workingNotes: [],
  nextBeatAt: new Date(now.getTime() + DAY_MS).toISOString(),
  meta: { staleness: "fresh", careMode: false, modelCalled: false, dropped: [] },
});
