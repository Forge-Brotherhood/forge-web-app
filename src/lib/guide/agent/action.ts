import { z } from "zod";
import type { GuideBlock } from "@/lib/guide/uiBlocks";
import { activitySchema, clock, day, type Activity } from "@/lib/heartbeat/schemas";
import { addDays, clockMinutes, isQuietMinute } from "@/lib/heartbeat/rules";
import { DASHES, NUDGE_LANGUAGE, sensitiveFamilies } from "@/lib/heartbeat/terms";
import { MAX_OPENING_BLOCKS, MAX_OPENING_CHARS, MAX_PUSHES_PER_DAY, PLAN_DAYS, SEND_TIME_SLACK_MINUTES } from "./config";

/**
 * An action (heartbeat-agent-contract.md §6): its shape, how it is built from what the model sends,
 * and the checks before it is saved. Every refusal is text the agent can act on.
 */

export const SURFACES = ["conversation", "thread", "reading", "today", "suggestion"] as const;
export const ACTIVITY_SURFACES = new Set(["reading", "today", "suggestion"]);

/**
 * The thread every reading action of a goal is given, whatever the agent sent. A day's lead-in is
 * daily work planned ahead, not a new idea: under its own thread it never blocks, and is never
 * blocked by, another action about the same goal, and check 2 still allows one a day per goal.
 */
export const readingThread = (goalId: string) => `reading:${goalId}`;
const CHIP_SOURCES = ["goal", "church", "note", "passage", "label"] as const;

const short = z.string().trim().min(1).max(300);
const text = z.string().trim().min(1).max(1000);
const block = z.custom<GuideBlock>((v) => typeof v === "object" && v !== null && typeof (v as any).kind === "string");

export const guideActionSchema = z.object({
  id: z.string().uuid(),
  runId: z.string().min(1),
  createdAt: z.string().datetime(),
  idea: short,
  thread: z.string().trim().min(1).max(80),
  day,
  time: clock,
  follows: z.object({ actionId: z.string().uuid(), answer: short }).nullable(),
  surface: z.enum(SURFACES),
  push: z.object({ title: z.string().trim().min(1).max(80), body: z.string().trim().min(1).max(200) }).nullable(),
  /** How much the agent judged it worth interrupting the person for, 1 to 5. Absent on actions saved before it was asked for. */
  matters: z.number().int().min(1).max(5).optional(),
  /** Whether its day matters (a reminder before an event, the day after a book ends). Untimed ones reach Home in the run that makes them. Absent on actions saved before it was asked for. */
  timed: z.boolean().optional(),
  card: z
    .object({
      title: z.string().trim().min(1).max(120),
      body: text,
      chips: z.array(z.object({ source: z.enum(CHIP_SOURCES), text: z.string().trim().min(1).max(80) })).max(2),
    })
    .nullable(),
  opening: z
    .array(z.union([z.object({ kind: z.literal("text"), text: z.string().min(1) }), z.object({ kind: z.literal("block"), block })]))
    .refine((segments) => segments.reduce((n, s) => n + (s.kind === "text" ? s.text.length : 0), 0) <= MAX_OPENING_CHARS, `the opening's text is at most ${MAX_OPENING_CHARS} characters`)
    .refine((segments) => segments.filter((s) => s.kind === "block").length <= MAX_OPENING_BLOCKS, `the opening has at most ${MAX_OPENING_BLOCKS} cards`),
  choices: z.array(z.string().trim().min(1).max(80)).max(4),
  plan: z.object({ after: z.string().max(2000), until: day, guess: z.string().max(1000), learns: z.string().max(1000), why: z.string().max(2000) }),
  target: z.union([z.object({ goalId: z.string().min(1).max(128) }), z.object({ general: z.literal(true) })]).nullable(),
  activity: activitySchema.nullable(),
});

export type GuideAction = z.infer<typeof guideActionSchema>;

// MARK: What the model sends

const nullableObject = (properties: Record<string, object>) => ({
  anyOf: [{ type: "object", properties, required: Object.keys(properties), additionalProperties: false }, { type: "null" }],
});
const str = { type: "string" };
const strOrNull = { type: ["string", "null"] };

/** send_action. The light pass may also pick an action from the town's set by its position. */
export const sendActionTool = (light: boolean) => {
  const properties: Record<string, object> = {
    idea: { type: "string", description: "The item in open.md it serves: its number there and a few words." },
    thread: { type: "string", description: "The matter it belongs to, in a word or two, the same words every time." },
    day: { type: "string", description: "The day it reaches them, like 2026-12-09, in their time zone." },
    time: { type: "string", description: "The time of day, 24-hour, like 07:15." },
    follows: { ...nullableObject({ actionId: str, answer: str }), description: "Null, or the action this follows on from (its id) and the answer of theirs that leads here." },
    surface: { type: "string", enum: [...SURFACES] },
    target_goal: { ...strOrNull, description: 'For surface "thread": the goal id whose conversation it goes in, or null for the general conversation. Otherwise null.' },
    push: { ...nullableObject({ title: str, body: str }), description: "The notification, or null." },
    matters: { type: "integer", enum: [1, 2, 3, 4, 5], description: "How much this is worth interrupting them for, 1 to 5. Of what is not timed, the conversation rated highest, if 4 or 5, interrupts them at once with its notification; the rest go on Home without one. So a conversation rated 4 or 5 needs a notification and a Home card." },
    timed: { type: "boolean", description: "True only when the day itself matters: a reminder before an event, the day after a book ends, a check-back after a gap, a reading. False for everything else, which reaches their Home page when you finish, whatever day you gave." },
    card: {
      ...nullableObject({
        title: str,
        body: str,
        chips: { type: "array", items: { type: "object", properties: { source: { type: "string", enum: [...CHIP_SOURCES] }, text: str }, required: ["source", "text"], additionalProperties: false } },
      }),
      description: "The Home card, or null.",
    },
    opening: {
      type: "array",
      description: 'The opening message, in order: {"kind":"text","text":"Markdown","block":null} or {"kind":"block","text":null,"block":"<id show_block gave you>"}.',
      items: { type: "object", properties: { kind: { type: "string", enum: ["text", "block"] }, text: strOrNull, block: strOrNull }, required: ["kind", "text", "block"], additionalProperties: false },
    },
    choices: { type: "array", items: str, description: "The answers offered at the end, as they read on screen." },
    plan: {
      type: "object",
      properties: { after: str, until: str, guess: str, learns: str, why: str },
      required: ["after", "until", "guess", "learns", "why"],
      additionalProperties: false,
      description: "Never shown. after: what you do with each answer. until: the last day it is worth showing. guess: the guess it rests on, or empty. learns: what each answer would tell you, or empty. why: how this moves them closer to God, with entry ids.",
    },
    activity: {
      ...strOrNull,
      description: 'For surface "reading", "today" or "suggestion": the activity as JSON, {"type": "reading" | "check_in" | "reflection" | "prayer" | "review" | "lesson" | "memorize" | "step" | "people", "goal_id": "<a goal_id>", "payload": {...}}. Its words are the opening. Otherwise null.',
    },
  };
  if (light) properties.town = { type: ["integer", "null"], description: "The position of an action in the town's set to send, with your day, time, thread, idea and plan; your opening text goes before its own. Null for one of your own." };
  return {
    type: "function",
    name: "send_action",
    description: "Put one thing in front of the person.",
    strict: true,
    parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
  };
};

export const sendActionArgs = z.object({
  idea: z.string(),
  thread: z.string(),
  day: z.string(),
  time: z.string(),
  follows: z.object({ actionId: z.string(), answer: z.string() }).nullable(),
  surface: z.enum(SURFACES),
  target_goal: z.string().nullable(),
  push: z.object({ title: z.string(), body: z.string() }).nullable(),
  matters: z.number().int().min(1).max(5),
  timed: z.boolean(),
  card: z.object({ title: z.string(), body: z.string(), chips: z.array(z.object({ source: z.string(), text: z.string() })) }).nullable(),
  opening: z.array(z.object({ kind: z.enum(["text", "block"]), text: z.string().nullable(), block: z.string().nullable() })),
  choices: z.array(z.string()),
  plan: z.object({ after: z.string(), until: z.string(), guess: z.string(), learns: z.string(), why: z.string() }),
  activity: z.string().nullable(),
  town: z.number().int().nullable().optional(),
});
export type SendActionArgs = z.infer<typeof sendActionArgs>;

/** A town set item: an action without id, runId, day, time, follows and plan.guess (contract §12). */
const townItemSchema = guideActionSchema
  .omit({ id: true, runId: true, createdAt: true, day: true, time: true, follows: true, plan: true })
  .extend({ plan: guideActionSchema.shape.plan.omit({ guess: true }) })
  .partial({ idea: true, thread: true, target: true, activity: true });

const issues = (error: z.ZodError) => error.issues.map((i) => `${i.path.join(".") || "action"}: ${i.message}`).join("; ");

/**
 * The action the model's arguments describe, or why it cannot be one. Blocks are looked up by the
 * ids show_block gave; a follow-on's id may be its first 8 characters.
 */
export function buildAction(
  args: SendActionArgs,
  ctx: { id: string; runId: string; now: Date; blocks: Map<string, GuideBlock>; knownIds: string[]; townSet: unknown[]; activity?: Activity }
): { action: GuideAction } | { refusal: string } {
  let follows: GuideAction["follows"] = null;
  if (args.follows) {
    const wanted = args.follows.actionId.trim().toLowerCase();
    const id = ctx.knownIds.find((known) => known === wanted || (wanted.length >= 8 && known.startsWith(wanted)));
    if (!id) return { refusal: `Not sent. "follows" names an action that is not one you sent or planned: ${args.follows.actionId}.` };
    follows = { actionId: id, answer: args.follows.answer };
  }

  const opening: GuideAction["opening"] = [];
  for (const segment of args.opening) {
    if (segment.kind === "text") {
      if (segment.text?.trim()) opening.push({ kind: "text", text: segment.text.trim() });
    } else {
      const found = segment.block ? ctx.blocks.get(segment.block) : undefined;
      if (!found) return { refusal: `Not sent. "${segment.block}" is not a card you made with show_block in this step. Make it with show_block and use the id it gives.` };
      opening.push({ kind: "block", block: found });
    }
  }

  // Built and checked by the caller (activity.ts), which needs the person's goals and the card code.
  let activity: GuideAction["activity"] = null;
  if (ACTIVITY_SURFACES.has(args.surface)) {
    if (!ctx.activity) return { refusal: `Not sent. Surface "${args.surface}" needs its activity.` };
    activity = ctx.activity;
  }

  const base = {
    id: ctx.id,
    runId: ctx.runId,
    createdAt: ctx.now.toISOString(),
    idea: args.idea,
    thread: args.surface === "reading" && activity?.goalId ? readingThread(activity.goalId) : args.thread,
    day: args.day,
    time: args.time,
    follows,
    surface: args.surface,
    push: args.push,
    matters: args.matters,
    timed: args.timed,
    card: args.card,
    opening,
    choices: args.choices,
    plan: args.plan,
    target: args.surface === "thread" ? (args.target_goal ? { goalId: args.target_goal } : { general: true as const }) : null,
    activity,
  };

  let candidate: unknown = base;
  if (args.town !== null && args.town !== undefined) {
    const item = townItemSchema.safeParse(ctx.townSet[args.town]);
    if (!item.success) return { refusal: `Not sent. There is no action at position ${args.town} in the town's set.` };
    candidate = {
      ...base,
      ...item.data,
      idea: args.idea || item.data.idea,
      thread: args.thread || item.data.thread,
      opening: [...opening.filter((s) => s.kind === "text"), ...item.data.opening],
      plan: { ...item.data.plan, guess: args.plan.guess },
      target: item.data.target ?? null,
      activity: item.data.activity ?? null,
    };
  }
  const parsed = guideActionSchema.safeParse(candidate);
  return parsed.success ? { action: parsed.data } : { refusal: `Not sent. ${issues(parsed.error)}.` };
}

// MARK: At once

export const clockOf = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** The first moment a notification may go: a minute from now, or the end of quiet hours when that minute is in them. */
export function soonest(today: string, nowMinutes: number, quiet: { start: string; end: string }): { day: string; time: string } {
  let day = today;
  let minute = nowMinutes + 1;
  if (minute >= 1440) [day, minute] = [addDays(today, 1), 0];
  if (!isQuietMinute(minute, quiet)) return { day, time: clockOf(minute) };
  return { day: clockMinutes(quiet.end) > minute ? day : addDays(day, 1), time: quiet.end };
}

/** A Home card is 148 pt: its title in two lines and why it is theirs in two more. */
export const CARD_TITLE_MAX = 60;
export const CARD_REASON_MAX = 80;

/**
 * Why an action of the agent's own cannot have the Home card it was given, or null. A thread post
 * shows on Home as its thread's question, so it needs a card whose title is that question.
 */
export function cardRefusal(surface: GuideAction["surface"], card: SendActionArgs["card"]): string | null {
  if (surface === "thread" && !card) {
    return "Not sent. A post in a thread shows on their Home page as a card. Give it a Home card: the question you ask there as its title, and why in one sentence, and send it again.";
  }
  if (!card) return null;
  const title = card.title.trim();
  const reason = card.body.trim();
  if (title.length > CARD_TITLE_MAX) return `Not sent. The Home card's title is ${title.length} characters. It shows in two lines, so keep it to ${CARD_TITLE_MAX}: what it is, in a few words.`;
  if (reason.length > CARD_REASON_MAX) return `Not sent. The Home card's body is ${reason.length} characters. It is one sentence on why this is theirs, in two lines, so keep it to ${CARD_REASON_MAX}. The rest belongs in the opening.`;
  return null;
}

// MARK: The checks (contract §6)

export type CheckContext = {
  /** The person's local date and minutes since midnight now. */
  today: string;
  nowMinutes: number;
  quiet: { start: string; end: string };
  /** The local clock minutes of the person's own send times. */
  sendClocks: number[];
  /** Actions already planned: stored ones not expired and this run's. */
  planned: GuideAction[];
  /** Every address seen in an entry, a folder file, the town store or a search of this run, normalised. */
  sources: Set<string>;
};

const URL = /https?:\/\/[^\s<>"'`\])|]+/gi;
export const normaliseUrl = (url: string) => url.replace(/[.,;:!?)]+$/, "").replace(/\/+$/, "").toLowerCase();
export const urlsIn = (text: string): string[] => (text.match(URL) ?? []).map(normaliseUrl);

/** Why an address in this text was never seen, or null. Checks 5. */
export function unseenUrl(text: string, sources: Set<string>): string | null {
  const unseen = urlsIn(text).find((url) => !sources.has(url));
  return unseen ? `Not sent. ${unseen} does not appear in any entry, file, town listing or search result you have. Give only addresses from a real source.` : null;
}

const sameThread = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why the action cannot be saved, or null. `raw` is what the model sent, for the address check. */
export function checkAction(action: GuideAction, raw: string, ctx: CheckContext): string | null {
  // 1. Today or later, within the window; a push today not already past.
  if (action.day < ctx.today) return `Not sent. ${action.day} has passed. Today is ${ctx.today}.`;
  if (action.day > addDays(ctx.today, PLAN_DAYS)) return `Not sent. ${action.day} is more than ${PLAN_DAYS} days ahead. Plan it nearer the time.`;
  if (action.push && action.day === ctx.today && clockMinutes(action.time) <= ctx.nowMinutes) return `Not sent. ${action.time} today has already passed. Choose a later time or another day.`;

  // 2. One thing a day about one matter, unless it follows on. A reading never follows on: one a day per goal.
  const clash = ctx.planned.find((other) => other.day === action.day && sameThread(other.thread, action.thread));
  if (clash && action.surface === "reading") return `Not sent. A lead-in for this goal's reading on ${action.day} is already planned.`;
  if (clash && !action.follows) {
    return `Not sent. "${clash.card?.title || clash.idea}" is already planned about ${action.thread} on ${action.day}. One thing a day about the same matter: move this to another day, fold it into that one, or, if it is what you say once they have answered that one, send it again with "follows" filled in.`;
  }

  // 3. Four notifications a day.
  if (action.push && ctx.planned.filter((other) => other.day === action.day && other.push).length >= MAX_PUSHES_PER_DAY) {
    return `Not sent. ${action.day} already has ${MAX_PUSHES_PER_DAY} notifications. Send this without one, or on another day.`;
  }

  // 4. No push in quiet hours, unless near one of their own send times.
  if (action.push) {
    const minutes = clockMinutes(action.time);
    const nearSendTime = ctx.sendClocks.some((c) => Math.min(Math.abs(c - minutes), 1440 - Math.abs(c - minutes)) <= SEND_TIME_SLACK_MINUTES);
    if (isQuietMinute(minutes, ctx.quiet) && !nearSendTime) return `Not sent. ${action.time} is in their quiet hours (${ctx.quiet.start} to ${ctx.quiet.end}). Choose another time, or send it without a notification.`;
  }

  // 5. Every address from a real source.
  const unseen = unseenUrl(raw, ctx.sources);
  if (unseen) return unseen;

  // 7. Nothing on the lock screen or Home that the existing checks forbid there.
  const shown = [action.push?.title, action.push?.body, action.card?.title, action.card?.body, ...(action.card?.chips.map((c) => c.text) ?? [])].filter((t): t is string => Boolean(t));
  for (const words of shown) {
    if (sensitiveFamilies(words).size) return `Not sent. "${words}" names a heavy or private matter, and a notification or card can be seen by anyone. Say nothing of it there; speak of it inside the conversation.`;
    if (NUDGE_LANGUAGE.test(words)) return `Not sent. "${words}" sounds like pressure or a streak. Say it as an invitation.`;
    if (DASHES.test(words)) return `Not sent. "${words}" has a dash. Use a full stop or a comma.`;
  }
  return null;
}
