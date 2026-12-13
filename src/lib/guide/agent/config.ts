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
export const MAX_PUSHES_PER_DAY = 8;
/** A conversation the agent rates this high, of 5, may reach the person at once and not on the day it gave: the highest of a run does. */
export const SEND_NOW_FROM = 4;
/** A push near one of the person's own send times may fall in quiet hours. */
export const SEND_TIME_SLACK_MINUTES = 30;

/** A planned push this late is not sent. */
export const SEND_LATE_MS = 60 * 60_000;
/** A run still queued or running this long after it started is ended as failed ("stale"). */
export const STALE_RUN_MS = 30 * 60_000;
/** A claimed person is held this long. */
export const CLAIM_LOCK_MS = 15 * 60_000;
/** A nudge (an answer) brings a quick pass no closer than this after the last run. */
export const NUDGE_GAP_MS = 10 * 60_000;
/** A quick pass looks again this long after the last run, inside QUICK_HOURS of their day. */
export const QUICK_EVERY_MS = 3 * 60 * 60_000;
export const QUICK_HOURS = { start: "08:00", end: "21:00" };

/**
 * How much a new entry counts towards waking a step, by its id prefix (entries.ts); anything not listed
 * counts 1, and so does an activity they have not touched. Not yet reviewed by the product owner.
 */
export const ENTRY_WEIGHTS: Record<string, number> = { journal: 5, answer: 5, conversation: 4, checkin: 4, note: 3, activity: 3, highlight: 1, reading: 1, sent: 1, outreach: 1 };
/** A heartbeat runs when the person's own entries it has not seen weigh this much. */
export const HEARTBEAT_WEIGHT = 5;
/** A quick pass runs when the person's own entries it has not seen weigh this much. */
export const QUICK_WEIGHT = 3;
/** Light news waits this many days for a heartbeat, and the actions step follows up or keeps a Plan day this often for a person who is away. */
export const QUIET_DAYS = 3;
/** A full run writes the lead-ins of readings from today to two days ahead: this many days. */
export const LEAD_IN_DAYS = 3;

export type Tier = "plus" | "free";

/** What each plan gets (contract §10). */
export const TIERS = {
  plus: { runsPerDay: 12, searchesPerStep: 3, dueClock: "05:00", quickSearches: 1, quickActions: 2 },
  free: { passesPerMonth: 4, searchesPerStep: 0, everyDays: 7, ownActions: 2 },
} as const;

/**
 * Dollars per million tokens. Input and output are OpenAI's list prices as src/lib/evals/cost.ts and
 * src/lib/church/knowledge/model.ts keep them. Cached input is not priced anywhere in the code base:
 * it is taken here as a tenth of input, OpenAI's usual discount; check it before relying on it.
 * Input written to the cache costs CACHE_WRITE_EXTRA more: the guide writes at the 30-minute rate only,
 * which OpenAI prices at 1.25 times input.
 */
export const USD_PER_MILLION: Record<string, { input: number; cachedInput: number; output: number }> = {
  "gpt-5.5": { input: 5, cachedInput: 0.5, output: 30 },
  "gpt-6.2-sol": { input: 2, cachedInput: 0.2, output: 10 },
  "gpt-6-luna": { input: 0.1, cachedInput: 0.01, output: 0.5 },
};
export const CACHE_WRITE_EXTRA = 0.25;
/** OpenAI's price for one web search call, in cents ($10 per 1,000), as the town gather counts it. */
export const SEARCH_CENTS = 1;

/** What a step's tokens and searches cost, in cents. A model not in the table is priced as the dearest one. */
export const costCents = (model: string, usage: { inputTokens: number; cachedTokens: number; cacheWriteTokens: number; outputTokens: number }, searches: number): number => {
  const price = USD_PER_MILLION[model] ?? USD_PER_MILLION["gpt-5.5"];
  const uncached = Math.max(0, usage.inputTokens - usage.cachedTokens);
  return (uncached * price.input + usage.cacheWriteTokens * price.input * CACHE_WRITE_EXTRA + usage.cachedTokens * price.cachedInput + usage.outputTokens * price.output) / 10_000 + searches * SEARCH_CENTS;
};

export const modelFor = (tier: Tier, env: Record<string, string | undefined> = process.env): string =>
  tier === "free" ? env.GUIDE_LIGHT_MODEL?.trim() || CHAT_MODEL : CHAT_MODEL;

/** Everything is off unless the switch is on. */
export const isGuideAgentEnabled = (env: Record<string, string | undefined> = process.env): boolean =>
  env.GUIDE_AGENT_ENABLED?.trim().toLowerCase() === "true";
