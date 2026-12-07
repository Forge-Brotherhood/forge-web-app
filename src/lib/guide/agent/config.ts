import { CHAT_MODEL } from "@/lib/chat/chatModel";

/** The guide agent's limits, in one place (heartbeat-agent-contract.md §5, §6, §10, §11). */

/** Model rounds in one step at most. */
export const MAX_ROUNDS = 16;
/** Every model call is aborted after this long. */
export const MODEL_TIMEOUT_MS = 180_000;
/** No new round starts after this long in one step: the step keeps what it has done. */
export const STEP_BUDGET_MS = 10 * 60_000;
export const REASONING_EFFORT = "medium";

export const MAX_FILE_CHARS = 40_000;
export const MAX_FOLDER_CHARS = 120_000;
export const MAX_FILES = 20;

export const MAX_OPENING_CHARS = 6_000;
export const MAX_OPENING_BLOCKS = 8;
/** An action's day is at most this many days ahead. */
export const PLAN_DAYS = 28;
export const MAX_PUSHES_PER_DAY = 4;
/** A push near one of the person's own send times may fall in quiet hours. */
export const SEND_TIME_SLACK_MINUTES = 30;

/** A planned push this late is not sent. */
export const SEND_LATE_MS = 60 * 60_000;
/** A claimed person is held this long. */
export const CLAIM_LOCK_MS = 15 * 60_000;
/** A nudge brings the next run no closer than this after the last one. */
export const NUDGE_GAP_MS = 2 * 60 * 60_000;

export type Tier = "plus" | "free";

/** What each plan gets (contract §10). */
export const TIERS = {
  plus: { runsPerDay: 4, searchesPerStep: 3, dueClock: "05:00" },
  free: { passesPerMonth: 4, searchesPerStep: 0, everyDays: 7, ownActions: 2 },
} as const;

export const modelFor = (tier: Tier, env: Record<string, string | undefined> = process.env): string =>
  tier === "free" ? env.GUIDE_LIGHT_MODEL?.trim() || CHAT_MODEL : CHAT_MODEL;

/** Everything is off unless the switch is on. */
export const isGuideAgentEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  env.GUIDE_AGENT_ENABLED?.trim().toLowerCase() === "true";
