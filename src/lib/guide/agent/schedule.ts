import { getBookDisplayNameFromCode } from "@/lib/bible/bookCodes";
import { parsePassageRef } from "@/lib/goals/goalTypes";
import { addDays, daysBetween } from "@/lib/heartbeat/rules";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import type { GuideAction } from "./action";

/**
 * What is coming on each goal's reading schedule, so the agent can write a reading's lead-in and
 * notes days ahead (heartbeat-agent-plan.md §7, §12). Read from the goal records in the vault.
 *
 * The days are the plan's own dates: a portion a period from the start, at the pace kept or the pace
 * that reaches the last day. The phone's catch-up and moved-finish adjustments are not on the server,
 * so for someone behind or ahead the day's reading here is where the plan puts it, not where they are.
 */

/** Chapters in each book, by the app's book codes. */
const CHAPTERS: Record<string, number> = {
  GEN: 50, EXO: 40, LEV: 27, NUM: 36, DEU: 34, JOS: 24, JDG: 21, RUT: 4, "1SA": 31, "2SA": 24, "1KI": 22, "2KI": 25, "1CH": 29, "2CH": 36,
  EZR: 10, NEH: 13, EST: 10, JOB: 42, PSA: 150, PRO: 31, ECC: 12, SNG: 8, ISA: 66, JER: 52, LAM: 5, EZK: 48, DAN: 12, HOS: 14, JOL: 3,
  AMO: 9, OBA: 1, JON: 4, MIC: 7, NAM: 3, HAB: 3, ZEP: 3, HAG: 2, ZEC: 14, MAL: 4, MAT: 28, MRK: 16, LUK: 24, JHN: 21, ACT: 28, ROM: 16,
  "1CO": 16, "2CO": 13, GAL: 6, EPH: 6, PHP: 4, COL: 4, "1TH": 5, "2TH": 3, "1TI": 6, "2TI": 4, TIT: 3, PHM: 1, HEB: 13, JAS: 5, "1PE": 5,
  "2PE": 3, "1JN": 5, "2JN": 1, "3JN": 1, JUD: 1, REV: 22,
};

/** How many days ahead the agent is shown. */
export const COMING_DAYS = 7;

export type Plan = { portions: string[]; start: string; end: string | null; pace: number; weekly: boolean };

/** An active goal the agent may write activities for. */
export type PlanGoal = { id: string; title: string; why?: string; shape: string; path: string[]; plan: Plan | null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const pace = (n: unknown) => (typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 20 ? n : null);

/** A goal's schedule as portions and a pace, or null when it has none the server can follow. */
export function planOf(goal: any): Plan | null {
  const s = goal?.schedule ?? goal?.reading;
  if (!s || typeof s.startDate !== "string" || !DAY.test(s.startDate)) return null;
  const portions: string[] = [];
  for (const raw of Array.isArray(s.books) ? s.books : []) {
    const book = String(raw).toUpperCase();
    const n = CHAPTERS[book];
    if (!n) continue;
    if (s.unit === "book") portions.push(n === 1 ? `${book}:1` : `${book}:1-${n}`);
    else for (let c = 1; c <= n; c++) portions.push(`${book}:${c}`);
  }
  for (const raw of Array.isArray(s.passages) ? s.passages : []) {
    const ref = typeof raw === "string" ? parsePassageRef(raw) : null;
    if (ref) portions.push(ref);
  }
  if (!portions.length) return null;
  const weekly = s.period === "week";
  const end = typeof s.endDate === "string" && DAY.test(s.endDate) && s.endDate >= s.startDate ? s.endDate : null;
  const periods = end ? (weekly ? Math.floor(daysBetween(s.startDate, end) / 7) : daysBetween(s.startDate, end)) + 1 : 0;
  return { portions, start: s.startDate, end, pace: pace(s.perPeriod) ?? pace(s.chaptersPerDay) ?? (end ? Math.ceil(portions.length / periods) : 1), weekly };
}

/** Runs of chapters of one book joined: JHN:3, JHN:4 becomes JHN:3-4. */
function joined(portions: string[]): string[] {
  const out: string[] = [];
  for (const ref of portions) {
    const last = out.at(-1)?.match(/^([^:]+):(\d+)(?:-(\d+))?$/);
    const next = ref.match(/^([^:]+):(\d+)$/);
    if (last && next && last[1] === next[1] && Number(last[3] ?? last[2]) + 1 === Number(next[2])) out[out.length - 1] = `${last[1]}:${last[2]}-${next[2]}`;
    else out.push(ref);
  }
  return out;
}

/** Where the day falls in the plan: the index of its period, or null outside the plan's days. */
const periodOf = (plan: Plan, day: string): number | null => {
  if (day < plan.start || (plan.end && day > plan.end)) return null;
  const days = daysBetween(plan.start, day);
  return plan.weekly ? Math.floor(days / 7) : days;
};

/** The portions the plan gives a day (a week's, for a weekly plan), as reading refs. */
export function readingsOn(plan: Plan, day: string): string[] {
  const period = periodOf(plan, day);
  return period === null ? [] : joined(plan.portions.slice(period * plan.pace, period * plan.pace + plan.pace));
}

/** The active goals that are not device-only, with their plans. */
export function planGoals(records: SharedRecord[]): PlanGoal[] {
  return records
    .filter((r) => r.collection === "goal")
    .map((r) => ({ id: r.id, value: r.value as any }))
    .filter(({ value }) => value && !value.deviceOnly && value.status === "active")
    .map(({ id, value }) => ({
      id,
      title: String(value.title ?? ""),
      ...(typeof value.why === "string" ? { why: value.why } : {}),
      shape: String(value.shape ?? ""),
      path: (Array.isArray(value.path) ? value.path : []).map((step: any) => (typeof step === "string" ? step : String(step?.title ?? ""))).filter(Boolean),
      plan: planOf(value),
    }));
}

/** A planned reading action for this goal on this day, among the stored ones and this run's. */
export const hasLeadIn = (planned: GuideAction[], goalId: string, day: string): boolean =>
  planned.some((a) => a.surface === "reading" && a.day === day && a.activity?.type === "reading" && a.activity.goalId === goalId);

export type ComingReading = { goalId: string; day: string; refs: string[]; leadIn: boolean; ends: string[] };

/** Each goal's readings for the next `days` days from today; a weekly plan's week shows on its first day in view. */
export function comingReadings(goals: PlanGoal[], planned: GuideAction[], today: string, days = COMING_DAYS): ComingReading[] {
  const out: ComingReading[] = [];
  for (const goal of goals) {
    if (!goal.plan) continue;
    const plan = goal.plan;
    let lastPeriod: number | null = null;
    for (let i = 0; i < days; i++) {
      const day = addDays(today, i);
      const period = periodOf(plan, day);
      if (period === null || period === lastPeriod) continue;
      lastPeriod = period;
      const slice = plan.portions.slice(period * plan.pace, period * plan.pace + plan.pace);
      if (!slice.length) continue;
      // What the day finishes: a book's last chapter, or the last of the plan.
      const ends = slice.flatMap((ref) => {
        const m = ref.match(/^([^:]+):(?:\d+-)?(\d+)$/);
        return m && CHAPTERS[m[1]] === Number(m[2]) ? [`the end of ${getBookDisplayNameFromCode(m[1]) ?? m[1]}`] : [];
      });
      if (period * plan.pace + plan.pace >= plan.portions.length) ends.push("the last reading of this goal");
      out.push({ goalId: goal.id, day, refs: joined(slice), leadIn: hasLeadIn(planned, goal.id, day), ends });
    }
  }
  return out;
}

const refWords = (ref: string) => {
  const [book, ...rest] = ref.split(":");
  return `${getBookDisplayNameFromCode(book) ?? book} ${rest.join(":")}`;
};
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });

/** The "COMING UP" section of a step's input. */
export function comingUpSection(goals: PlanGoal[], coming: ComingReading[]): string {
  const lines = goals
    .filter((g) => g.plan)
    .flatMap((g) => {
      const days = coming.filter((c) => c.goalId === g.id);
      return [
        `- The goal "${g.title}" (goal_id ${g.id}, ${g.shape}${g.plan!.weekly ? ", read by the week" : ""}):`,
        ...(days.length
          ? days.map((c) => `  - ${weekday(c.day)} ${c.day}: ${c.refs.map((r) => `${refWords(r)} (${r})`).join(", ")}${c.ends.length ? `, ${c.ends.join(" and ")}` : ""}. ${c.leadIn ? "Lead-in planned." : "No lead-in yet."}`)
          : ["  - Nothing on its schedule in these days."]),
      ];
    });
  return `# COMING UP\n\nThe readings on their goals' schedules for the next ${COMING_DAYS} days, by the plan's dates, and whether a lead-in is already planned for each.\n\n${lines.join("\n") || "No goal has a reading schedule."}`;
}
