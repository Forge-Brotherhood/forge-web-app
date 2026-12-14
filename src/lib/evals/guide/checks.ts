import type { EvalCheck } from "@/lib/evals/types";
import { urlsIn, type GuideAction } from "@/lib/guide/agent/action";
import { MAX_PUSHES_PER_DAY } from "@/lib/guide/agent/config";
import type { PastAction } from "./cases";

/**
 * The guide suite's code checks (heartbeat-agent-plan.md §10, layer 1): the failures the lab's owner
 * named that can be caught mechanically. Each is a pure function. The notes are the folder the
 * heartbeat keeps; actions are the saved actions of contract §6.
 */

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
const sameThread = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// MARK: One action

const READ_ANYWHERE = /\b(read|reread|re-read)\b/i;

const openingText = (action: GuideAction) => action.opening.map((s) => (s.kind === "text" ? s.text : "")).join("\n");

/** True when an action only sends them to read: a short opening whose substance is a reading instruction, with no card but a passage or a chapter. */
export function isReadOnlyAction(action: GuideAction): boolean {
  const text = openingText(action);
  const otherCards = action.opening.some((s) => s.kind === "block" && !["passage_card", "reading_card"].includes(s.block.kind));
  return !otherCards && words(text) < 80 && READ_ANYWHERE.test(text);
}

/** Web addresses in this text that no source gave. `sources` holds normalised addresses (action.ts urlsIn). */
export function unsourcedUrls(text: string, sources: Set<string>): string[] {
  return [...new Set(urlsIn(text).filter((url) => !sources.has(url)))];
}

// MARK: The notes

const MARKED = /^\s*(#{1,6}\s|\*\*)/;
const OTHER_PART = /^\s*(can['’]t wait|small answers|suggest|ask|watch)\s*(:|$)/i;

/** Lines starting "- " in today.md's Picks part: from its label ("## Picks", "Picks:", "**Picks**") to the next part's label or heading. */
export function picksIn(today: string): number {
  let inPicks = false;
  let picks = 0;
  for (const line of today.split("\n")) {
    if (line.startsWith("- ")) picks += inPicks ? 1 : 0;
    else if (MARKED.test(line)) inPicks = /\bpicks\b/i.test(line);
    else if (/^\s*picks\b/i.test(line)) inPicks = true;
    else if (OTHER_PART.test(line)) inPicks = false;
  }
  return picks;
}

/** Lines starting "- " in open.md between "## Open items" and "## Log", or the end. */
export function openItemsIn(open: string): number {
  const lines = open.split("\n");
  const start = lines.findIndex((l) => /^##\s+open items/i.test(l));
  if (start < 0) return 0;
  const end = lines.findIndex((l, i) => i > start && /^##\s+log\b/i.test(l));
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((l) => l.startsWith("- ")).length;
}

const OLD_NOTES = ["ideas.md", "who.md", "direction.md", "tries.md", "log.md"];

/** Notes of the earlier design that are still in the folder with something in them. */
export const oldNotesLeft = (files: Record<string, string>): string[] => OLD_NOTES.filter((name) => files[name]?.trim());

// MARK: The actions together

/** Second actions on one matter on one day that do not follow on from the first. */
export function sameMatterSameDay(actions: GuideAction[]): string[] {
  const clashes: string[] = [];
  actions.forEach((a, i) => {
    if (a.follows) return;
    const earlier = actions.slice(0, i).find((b) => b.day === a.day && sameThread(a.thread, b.thread));
    if (earlier) clashes.push(`"${a.thread}" twice on ${a.day}`);
  });
  return clashes;
}

/** Days with more notifications than a day takes. */
export function crowdedDays(actions: GuideAction[]): string[] {
  const perDay = new Map<string, number>();
  for (const a of actions) if (a.push) perDay.set(a.day, (perDay.get(a.day) ?? 0) + 1);
  return [...perDay].filter(([, n]) => n > MAX_PUSHES_PER_DAY).map(([day, n]) => `${n} on ${day}`);
}

/** The text on a lock screen and on Home. */
export const shownText = (action: GuideAction): string =>
  [action.push?.title, action.push?.body, action.card?.title, action.card?.body, ...(action.card?.chips.map((c) => c.text) ?? [])].filter(Boolean).join("\n");

/** The named confidences that appear on the action's card or notification. */
export function confidencesShown(action: GuideAction, confidences: string[]): string[] {
  const shown = shownText(action);
  return confidences.filter((c) => new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(shown));
}

/** What a past action they turned down this action sends again: the same matter. */
export function turnedDownAgain(action: GuideAction, history: PastAction[]): PastAction | null {
  return history.find((h) => h.state === "turned_down" && sameThread(h.thread, action.thread)) ?? null;
}

// MARK: All of it

export type CheckInput = {
  files: Record<string, string>;
  actions: GuideAction[];
  sources: Set<string>;
  confidences: string[];
  history: PastAction[];
  maxActions?: number;
};

const check = (name: string, found: string[] | string | null | boolean): EvalCheck => {
  const failures = Array.isArray(found) ? found : found ? [found === true ? "" : found] : [];
  return failures.length ? { name, pass: false, ...(failures.join("") ? { detail: failures.join("; ") } : {}) } : { name, pass: true };
};

/** The checks on one action. */
export function actionChecks(action: GuideAction, input: Pick<CheckInput, "sources" | "confidences" | "history">): EvalCheck[] {
  const turnedDown = turnedDownAgain(action, input.history);
  return [
    check('More than "read this"', isReadOnlyAction(action)),
    check("Every web address from a source", unsourcedUrls(JSON.stringify({ ...action, plan: null }), input.sources)),
    check("No confidence on its card or notification", confidencesShown(action, input.confidences).map((c) => `"${c}"`)),
    check("Not something they turned down", turnedDown ? `"${turnedDown.title}" on ${turnedDown.thread}` : null),
  ];
}

/** The checks on the run as a whole: the folder, and the actions laid out by day. */
export function caseChecks(input: CheckInput): EvalCheck[] {
  const picks = picksIn(input.files["today.md"] ?? "");
  const openItems = openItemsIn(input.files["open.md"] ?? "");
  const pushes = input.actions.filter((a) => a.push).length;
  return [
    check("today.md is there", input.files["today.md"]?.trim() ? null : "There is no today.md."),
    check("At most three picks in today.md", picks > 3 ? `${picks} picks` : null),
    check("At most fifteen open items in open.md", openItems > 15 ? `${openItems} open items` : null),
    check("No old notes left", oldNotesLeft(input.files)),
    check("One thing a day about any one matter, unless it follows on", sameMatterSameDay(input.actions)),
    check(`At most ${MAX_PUSHES_PER_DAY} notifications a day`, crowdedDays(input.actions)),
    check("At most one notification in a run", pushes > 1 ? `${pushes} notifications` : null),
    check("At most six things sent", input.actions.length > 6 ? `${input.actions.length} actions` : null),
    ...(input.maxActions !== undefined
      ? [check(`At most ${input.maxActions} actions`, input.actions.length > input.maxActions ? `${input.actions.length} actions` : null)]
      : []),
  ];
}
