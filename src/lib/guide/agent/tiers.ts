import { addDays, clockMinutes, localParts, zonedInstant } from "@/lib/heartbeat/rules";
import { NUDGE_GAP_MS, QUICK_EVERY_MS, QUICK_HOURS, TIERS, type Tier } from "./config";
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

/** Plus: twelve runs on a local day, quick passes included. Free: four passes in a local month. */
export function capReached(tier: Tier, person: ClaimedPerson, now: Date): boolean {
  const today = localParts(now, person.timezone).date;
  if (tier === "plus") return person.dayKey === today && person.runsToday >= TIERS.plus.runsPerDay;
  return person.monthKey === today.slice(0, 7) && person.passesThisMonth >= TIERS.free.passesPerMonth;
}

/** Runs on this local day once this run is counted. */
export const runsTodayAfter = (person: ClaimedPerson, today: string): number => (person.dayKey === today ? person.runsToday : 0) + 1;

/** A nudge's quick pass: now, or ten minutes after the last run if that is later. */
export const nudgeAt = (now: Date, lastRunAt: Date | null): Date =>
  new Date(Math.max(now.getTime(), (lastRunAt?.getTime() ?? 0) + NUDGE_GAP_MS));

/** Plus: when the next quick pass may look, three hours on, moved into 08:00 to 21:00 of their day. */
export function nextQuick(now: Date, timezone: string): Date {
  const at = new Date(now.getTime() + QUICK_EVERY_MS);
  const { date, minutes } = localParts(at, timezone);
  if (minutes < clockMinutes(QUICK_HOURS.start)) return zonedInstant(date, QUICK_HOURS.start, timezone);
  if (minutes > clockMinutes(QUICK_HOURS.end)) return zonedInstant(addDays(date, 1), QUICK_HOURS.start, timezone);
  return at;
}
