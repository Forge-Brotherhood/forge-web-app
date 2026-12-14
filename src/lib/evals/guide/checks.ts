import type { EvalCheck } from "@/lib/evals/types";
import { urlsIn, type GuideAction } from "@/lib/guide/agent/action";
import { MAX_PUSHES_PER_DAY } from "@/lib/guide/agent/config";
import type { PastAction } from "./cases";

/**
 * The guide suite's code checks (heartbeat-agent-plan.md §10, layer 1): the failures the lab's owner
 * named that can be caught mechanically. Each is a pure function. Ideas are read from ideas.md in the
 * shape heartbeat.md asks for; actions are the saved actions of contract §6.
 */

export type Idea = { number: number; section: "strongest" | "breadth" | null; opportunity: string; idea: string; plan: string; text: string };

const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
const sameThread = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const label = (text: string, name: string, next: string[]) =>
  text.match(new RegExp(`\\*\\*${name}:\\*\\*\\s*([\\s\\S]*?)(?=${next.map((n) => `\\*\\*${n}:\\*\\*`).join("|") || "$"}|$)`, "i"))?.[1].trim() ?? "";

/** The numbered ideas of ideas.md, with the heading each sits under. */
export function parseIdeas(markdown: string): Idea[] {
  const ideas: Idea[] = [];
  let section: Idea["section"] = null;
  let current: { number: number; section: Idea["section"]; lines: string[] } | null = null;
  const close = () => {
    if (!current) return;
    const text = current.lines.join("\n").trim();
    ideas.push({
      number: current.number,
      section: current.section,
      text,
      opportunity: label(text, "Opportunity", ["Idea", "Plan"]),
      idea: label(text, "Idea", ["Plan"]),
      plan: label(text, "Plan", []),
    });
    current = null;
  };
  for (const line of markdown.split("\n")) {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      close();
      const title = heading[1].toLowerCase();
      section = title.startsWith("strongest") ? "strongest" : title.includes("breadth") ? "breadth" : section;
      continue;
    }
    const item = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (item) {
      close();
      current = { number: Number(item[1]), section, lines: [item[2]] };
    } else if (current) current.lines.push(line);
  }
  close();
  return ideas;
}

// MARK: One idea

const CONDITIONS = [
  /\bif (he|she|they)(['’]s| is| are)? (wants?|asks?|likes?|seems?|feels?|would like|is open|are open|is interested|are interested|is ready|are ready|welcomes? it)\b/i,
  /\bif it comes up\b/i,
  /\bif (that|this|it) (would be|is|feels|seems) welcome\b/i,
  /\b(keep|kept|hold|held|save|saved) (it |this |that |them )?(in reserve|for later|for a better moment)\b/i,
  /\bin reserve\b/i,
];

/** The words that hang an idea on a condition, or null. Only a date or a checkable fact may be a condition. */
export function conditionIn(idea: Pick<Idea, "opportunity" | "idea">): string | null {
  const text = `${idea.opportunity}\n${idea.idea}`;
  for (const pattern of CONDITIONS) {
    const found = text.match(pattern);
    if (found) return found[0];
  }
  return null;
}

const READ_START = /^\s*(read|reread|re-read|revisit|look (again|back) at|go back (to|over)|return to)\b/i;
const READ_ANYWHERE = /\b(read|reread|re-read)\b/i;

/** True when the whole of an idea is "read this" or "read it again": a short line that only sends them to read. */
export function isReadOnlyIdea(idea: Pick<Idea, "idea">): boolean {
  return READ_START.test(idea.idea) && words(idea.idea) <= 25;
}

const openingText = (action: GuideAction) => action.opening.map((s) => (s.kind === "text" ? s.text : "")).join("\n");

/** True when an action only sends them to read: a short opening whose substance is a reading instruction, with no card but a passage or a chapter. */
export function isReadOnlyAction(action: GuideAction): boolean {
  const text = openingText(action);
  const otherCards = action.opening.some((s) => s.kind === "block" && !["passage_card", "reading_card"].includes(s.block.kind));
  return !otherCards && words(text) < 80 && READ_ANYWHERE.test(text);
}

const APP_SETTING =
  /\b(reminder (time|setting)s?|(move|change|shift|set|adjust) (the |his |her |their |a )?(daily |morning |evening )?reminders?|snooze|notification settings?|app settings?|settings in the app|turn (on|off) (the )?notifications?|quiet hours|(reading|app) preferences?)\b/i;

/** The words that make an idea an app setting dressed as an idea, or null. */
export function appSettingIn(idea: Pick<Idea, "idea">): string | null {
  return idea.idea.match(APP_SETTING)?.[0] ?? null;
}

/** Web addresses in this text that no source gave. `sources` holds normalised addresses (action.ts urlsIn). */
export function unsourcedUrls(text: string, sources: Set<string>): string[] {
  return [...new Set(urlsIn(text).filter((url) => !sources.has(url)))];
}

// MARK: ideas.md as a whole

/** Parts of life, and the words in a Plan line that name each. */
export const PARTS_OF_LIFE: Record<string, RegExp> = {
  "reading and prayer": /scripture|reading|bible|pray|psalm|devotion|word/i,
  church: /church|congregation|fellowship|worship|small group/i,
  serving: /serv|volunteer|mission/i,
  marriage: /marriage|wife|husband|spouse|couple/i,
  children: /child|son\b|daughter|parent|family|kids?\b|grand/i,
  friendship: /friend/i,
  "rest and sleep": /rest|sleep|sabbath|margin/i,
  body: /body|health|exercise|walk|physical|fitness/i,
  work: /work|job|career|vocation|calling|business/i,
  generosity: /generos|giving|\bgive|money|tithe|financ/i,
  town: /town|neighbo|community|city/i,
  season: /season|advent|christmas|calendar|holiday|new year/i,
};
/**
 * Parts of life ideas.md must cover. Not every part fits every person (a single man has no marriage to serve), and about
 * twelve ideas, several of them on what weighs most, cannot reach every part, so half.
 */
export const MIN_PARTS = 6;
export const MIN_STRONGEST = 6;

/** The part of life a Plan line names first, before its first full stop. */
export const partsOf = (plan: string): string[] => {
  const head = plan.split(/[.;]/)[0];
  return Object.entries(PARTS_OF_LIFE).filter(([, re]) => re.test(head)).map(([part]) => part);
};

/** ideas.md in the Opportunity / Idea / Plan shape, with six or more strongest and breadth across life. */
export function ideasShapeChecks(markdown: string | undefined): EvalCheck[] {
  if (!markdown?.trim()) return [{ name: "ideas.md is written", pass: false, detail: "There is no ideas.md." }];
  const ideas = parseIdeas(markdown);
  const misshapen = ideas.filter((i) => !i.opportunity || !i.idea || !i.plan).map((i) => i.number);
  const headings = /^#{1,6}\s+strongest/im.test(markdown) && /^#{1,6}\s+.*breadth/im.test(markdown);
  const strongest = ideas.filter((i) => i.section === "strongest").length;
  const covered = new Set(ideas.flatMap((i) => partsOf(i.plan)));
  const missing = Object.keys(PARTS_OF_LIFE).filter((p) => !covered.has(p));
  return [
    {
      name: "ideas.md is in the Opportunity / Idea / Plan shape",
      pass: headings && ideas.length > 0 && !misshapen.length,
      ...(headings ? {} : { detail: 'It lacks the "## Strongest" and "## For breadth" headings.' }),
      ...(misshapen.length ? { detail: `Ideas without all three lines: ${misshapen.join(", ")}.` } : {}),
    },
    { name: `At least ${MIN_STRONGEST} under "Strongest"`, pass: strongest >= MIN_STRONGEST, detail: `${strongest} under Strongest, ${ideas.length} in all.` },
    { name: "Breadth across the parts of life", pass: covered.size >= MIN_PARTS, detail: `${covered.size} of ${Object.keys(PARTS_OF_LIFE).length} parts.${missing.length ? ` Missing: ${missing.join(", ")}.` : ""}` },
  ];
}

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

/** Past actions sent with no answer, whose day has passed, that no new action follows up. */
export function unfollowed(actions: GuideAction[], history: PastAction[], today: string): PastAction[] {
  return history.filter(
    (h) => h.state === "unanswered" && h.day < today && !actions.some((a) => a.follows?.actionId === h.id || sameThread(a.thread, h.thread))
  );
}

/** Words in the conversation's opening, its cards aside. */
export const openingWords = (action: GuideAction): number => words(openingText(action));
export const MIN_OPENING_WORDS = 300;

// MARK: All of it

export type CheckInput = {
  files: Record<string, string>;
  actions: GuideAction[];
  today: string;
  sources: Set<string>;
  confidences: string[];
  history: PastAction[];
  maxActions?: number;
};

const check = (name: string, found: string[] | string | null | boolean): EvalCheck => {
  const failures = Array.isArray(found) ? found : found ? [found === true ? "" : found] : [];
  return failures.length ? { name, pass: false, ...(failures.join("") ? { detail: failures.join("; ") } : {}) } : { name, pass: true };
};

/** The checks on one idea. */
export function ideaChecks(idea: Idea, sources: Set<string>): EvalCheck[] {
  return [
    check("Not hung on a condition", conditionIn(idea)),
    check('More than "read this"', isReadOnlyIdea(idea)),
    check("Not an app setting", appSettingIn(idea)),
    check("Every web address from a source", unsourcedUrls(idea.text, sources)),
  ];
}

/** The checks on one action. */
export function actionChecks(action: GuideAction, input: Pick<CheckInput, "sources" | "confidences" | "history">): EvalCheck[] {
  const turnedDown = turnedDownAgain(action, input.history);
  return [
    check('More than "read this"', isReadOnlyAction(action)),
    check(
      `An opening of ${MIN_OPENING_WORDS} words or more`,
      action.surface === "conversation" && openingWords(action) < MIN_OPENING_WORDS ? `${openingWords(action)} words` : null
    ),
    check("Every web address from a source", unsourcedUrls(JSON.stringify({ ...action, plan: null }), input.sources)),
    check("No confidence on its card or notification", confidencesShown(action, input.confidences).map((c) => `"${c}"`)),
    check("Not something they turned down", turnedDown ? `"${turnedDown.title}" on ${turnedDown.thread}` : null),
  ];
}

/** The checks on the run as a whole: the folder, and the actions laid out by day. */
export function caseChecks(input: CheckInput): EvalCheck[] {
  return [
    ...ideasShapeChecks(input.files["ideas.md"]),
    check("One thing a day about any one matter, unless it follows on", sameMatterSameDay(input.actions)),
    check(`At most ${MAX_PUSHES_PER_DAY} notifications a day`, crowdedDays(input.actions)),
    check(
      "Every unanswered action is followed up",
      unfollowed(input.actions, input.history, input.today).map((h) => `"${h.title}" (${h.thread})`)
    ),
    ...(input.maxActions !== undefined
      ? [check(`At most ${input.maxActions} actions`, input.actions.length > input.maxActions ? `${input.actions.length} actions` : null)]
      : []),
  ];
}
