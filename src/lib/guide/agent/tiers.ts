import { addDays, localParts, zonedInstant } from "@/lib/heartbeat/rules";
import { NUDGE_GAP_MS, TIERS, type Tier } from "./config";
import type { ClaimedPerson } from "./store";

/** When each plan is due, and what it is allowed (heartbeat-agent-contract.md §10). */

const DAY_MS = 86_400_000;

/** Plus: the next 05:00 in their time zone. Free: a week from now. */
export function nextDue(tier: Tier, now: Date, timezone: string): Date {
  if (tier === "free") return new Date(now.getTime() + TIERS.free.everyDays * DAY_MS);
  const today = localParts(now, timezone).date;
  const at = zonedInstant(today, TIERS.plus.dueClock, timezone);
  return at.getTime() > now.getTime() ? at : zonedInstant(addDays(today, 1), TIERS.plus.dueClock, timezone);
}

/** Plus: four runs on a local day. Free: four passes in a local month. */
export function capReached(tier: Tier, person: ClaimedPerson, now: Date): boolean {
  const today = localParts(now, person.timezone).date;
  if (tier === "plus") return person.dayKey === today && person.runsToday >= TIERS.plus.runsPerDay;
  return person.monthKey === today.slice(0, 7) && person.passesThisMonth >= TIERS.free.passesPerMonth;
}

/** Runs on this local day once this run is counted. */
export const runsTodayAfter = (person: ClaimedPerson, today: string): number => (person.dayKey === today ? person.runsToday : 0) + 1;

/** A nudge: now, or two hours after the last run if that is later. */
export const nudgeAt = (now: Date, lastRunAt: Date | null): Date =>
  new Date(Math.max(now.getTime(), (lastRunAt?.getTime() ?? 0) + NUDGE_GAP_MS));
