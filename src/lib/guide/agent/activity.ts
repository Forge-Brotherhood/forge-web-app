import { z } from "zod";
import { readingNotes } from "@/lib/guide/readingNotes";
import { parseReadingRef, type GuideBlock, type ShowBlockResult } from "@/lib/guide/uiBlocks";
import { activityDefinition, chaptersOf, type ActivityType, type GoalFile } from "@/lib/heartbeat/activityRegistry";
import { activityId, expiryFor, zonedInstant } from "@/lib/heartbeat/rules";
import { activitySchema, type Activity } from "@/lib/heartbeat/schemas";
import {
  ASSIGNMENT_LANGUAGE,
  DASHES,
  FALSE_PROMISE,
  MILESTONE_WORD,
  NUDGE_LANGUAGE,
  OBSERVATION_CLAIM,
  READING_STATE_CLAIM,
  SCORING_LANGUAGE,
  goalCorpus,
  sensitiveFamilies,
  withoutReferences,
} from "@/lib/heartbeat/terms";
import {
  ACTIVITY_CARD_KINDS,
  MAX_LEAD_IN_CHARS,
  MAX_LEAD_IN_SENTENCES,
  MAX_MESSAGE_CHARS,
  MAX_SENTENCES,
  numbersIn,
  sentenceCount,
} from "@/lib/heartbeat/validate";
import { readingsOn, type PlanGoal } from "./schedule";

/**
 * The activity a reading, today or suggestion action carries (heartbeat-agent-contract.md §9), built
 * on the server from what the agent names: a type from the old heartbeat's registry, the goal, and
 * its payload. The card comes from the registry and the app's card checks; the message is the
 * action's opening, held to the old heartbeat's wording rules and limits (a reading's lead-in at most
 * 600 characters and six sentences, any other at most 320 and three; notes as readingNotes keeps
 * them). Every refusal is text the agent can act on.
 */

/** The registry's types an action may carry. The rest need what only the old brief had. */
export const ACTION_ACTIVITY_TYPES = ["reading", "check_in", "reflection", "prayer", "review", "lesson", "memorize", "step", "people"] as const;

const NOT_FROM_ACTIONS: Record<string, string> = {
  milestone: "A milestone card needs a completion the phone has checked. Mark what they finished in a conversation instead: be glad with them and make the look back from their own notes.",
  note_recall: "Bringing back their words needs the phone's excerpts. Quote the entry in a conversation instead.",
  invite: "A church item for a goal goes in a conversation, or in that goal's thread, with the listing and its source.",
  companion: "A church item for a goal goes in a conversation, or in that goal's thread, with the listing and its source.",
};

const specSchema = z.object({ type: z.string(), goal_id: z.string(), payload: z.record(z.string(), z.unknown()) });

export type ActivityContext = {
  day: string;
  time: string;
  timezone: string;
  /** The words the person reads with it: the action's opening text. */
  message: string;
  goals: PlanGoal[];
  /** BOOK:CHAPTER of what they read lately, for a step's passage. */
  passagesRead: string[];
  resolveCard: (argumentsJson: string, kind: string, blockId: string, goals: PlanGoal[]) => Promise<ShowBlockResult>;
};

const asGoalFile = (goal: PlanGoal, day: string): GoalFile => {
  const next = goal.plan ? readingsOn(goal.plan, day) : [];
  return { id: goal.id, title: goal.title, why: goal.why, path: goal.path, thread: { turns: [] }, noteExcerpts: [], ...(next.length ? { nextReadings: next } : {}) };
};

const CHECK_WORDS: Record<string, string> = {
  invalid_ref: "the passage is not a reference like JHN:3, JHN:3-4 or PSA:23:1-6",
  ref_not_on_schedule: "that passage is not on their schedule for that day",
  verse_too_long: "a verse to carry is at most three verses",
  passage_not_in_brief: "a step comes from a passage they have read lately or one on their schedule",
  person_not_in_brief: "name only a person their own words already name",
};

/** What is wrong with these words for the person to read, or null: the old heartbeat's rules. */
function wordingProblem(text: string, type: ActivityType, goal: GoalFile, refs: string[]): string | null {
  const plain = withoutReferences(text);
  const allowed = new Set(refs.flatMap((ref) => [...numbersIn(ref.split(":").slice(1).join(":")), ...chaptersOf(ref).map((c) => c.split(":")[1])]));
  const known = sensitiveFamilies(goalCorpus(goal));
  if (DASHES.test(plain)) return "it has a dash; use a full stop or a comma";
  if (NUDGE_LANGUAGE.test(text)) return "it sounds like pressure or a streak; say it as an invitation";
  if (OBSERVATION_CLAIM.test(text)) return "it claims to have noticed or watched them; say 'you wrote' or 'you marked'";
  if (FALSE_PROMISE.test(text)) return "it promises something you cannot do, such as praying for them";
  if (numbersIn(plain).some((n) => !allowed.has(n))) return "it has figures other than the passage's own";
  if ([...sensitiveFamilies(text)].some((f) => !known.has(f))) return "it names a heavy or private matter this goal has not been about";
  if (type === "reading" && READING_STATE_CLAIM.test(text)) return "it says whether they have read it, which you cannot see";
  if (type === "people" && ASSIGNMENT_LANGUAGE.test(text)) return "it reads as a task; make it an invitation";
  return null;
}

export async function buildActivity(specJson: string | null, ctx: ActivityContext): Promise<{ activity: Activity } | { refusal: string }> {
  const refuse = (why: string) => ({ refusal: `Not sent. ${why}` });
  if (!specJson) return refuse('This surface needs its activity: {"type": ..., "goal_id": ..., "payload": {...}}.');
  let raw: unknown;
  try {
    raw = JSON.parse(specJson);
  } catch {
    return refuse("The activity is not valid JSON.");
  }
  const spec = specSchema.safeParse(raw);
  if (!spec.success) return refuse('The activity is {"type": ..., "goal_id": ..., "payload": {...}}.');
  const { type: typeName, payload: rawPayload } = spec.data;
  if (NOT_FROM_ACTIONS[typeName]) return refuse(NOT_FROM_ACTIONS[typeName]);
  if (!(ACTION_ACTIVITY_TYPES as readonly string[]).includes(typeName)) return refuse(`"${typeName}" is not an activity. Use one of: ${ACTION_ACTIVITY_TYPES.join(", ")}.`);
  const type = typeName as ActivityType;
  const def = activityDefinition(type)!;

  const wanted = spec.data.goal_id.trim();
  const goal = ctx.goals.find((g) => g.id === wanted || (wanted.length >= 8 && g.id.startsWith(wanted)));
  if (!goal) return refuse(`${wanted} is not one of their active goals. Use a goal_id from COMING UP or a goal entry.`);
  if (!def.serves.includes(goal.shape as any)) return refuse(`A ${type} is not for a goal of this kind (${goal.shape}). It serves ${def.serves.join(", ")}.`);

  const parsed = def.payload.safeParse(rawPayload);
  if (!parsed.success) return refuse(`The ${type} payload is not right. It is ${def.payloadHint}.`);
  let payload: Record<string, unknown> = parsed.data;
  const goalFile = asGoalFile(goal, ctx.day);
  const code = def.check?.(payload, { goal: goalFile, brief: { pulse: { passagesRead: ctx.passagesRead } } });
  if (code) return refuse(`The ${type}: ${CHECK_WORDS[code] ?? code}${code === "ref_not_on_schedule" ? ` (${goalFile.nextReadings?.join(", ")})` : ""}.`);

  // The message: the old limits, by type.
  const message = ctx.message.replace(/\s+/g, " ").trim();
  if (!message) return refuse(`A ${type} needs its words: put them in the opening.`);
  const [limit, sentences] = type === "reading" ? [MAX_LEAD_IN_CHARS, MAX_LEAD_IN_SENTENCES] : [MAX_MESSAGE_CHARS, MAX_SENTENCES];
  if (message.length > limit || sentenceCount(message) > sentences) {
    return refuse(`The words for a ${type} are at most ${limit} characters and ${sentences} sentences; these are ${message.length} characters and ${sentenceCount(message)} sentences.`);
  }
  const refs = [typeof payload.ref === "string" ? payload.ref : "", ...(goalFile.nextReadings ?? [])].filter(Boolean);
  const scored = goal.shape === "grow" && (SCORING_LANGUAGE.test(message) || MILESTONE_WORD.test(message));
  const wording = scored ? "a Grow goal is never measured or scored" : wordingProblem(message, type, goalFile, refs);
  if (wording) return refuse(`The words for the ${type}: ${wording}.`);
  if (type === "reading") {
    const chapters = chaptersOf(String(payload.ref)).map((c) => c.split(":")[1]);
    const named = chapters.length >= 5 ? [chapters[0], chapters.at(-1)!] : chapters;
    if (chapters.length > 1 && named.some((n) => !(numbersIn(message) as string[]).includes(n))) return refuse("A lead-in to more than one chapter names each one (the first and last of five or more).");
  }

  // What the card shows in the guide's own words is held to the same rules.
  for (const text of [payload.focus, payload.note, payload.title, type === "lesson" ? undefined : payload.body].filter((t): t is string => typeof t === "string")) {
    const why = wordingProblem(text, type, goalFile, refs);
    if (why) return refuse(`The card's words "${text}": ${why}.`);
  }
  if (type === "reading" && payload.notes) {
    const refKey = parseReadingRef(String(payload.ref))!.refKey;
    payload = { ...payload, notes: readingNotes(refKey, payload.notes).filter((n) => !wordingProblem(n.text, type, goalFile, [refKey, n.ref_key])) };
  }

  const id = activityId(goal.id, type, ctx.day);
  let card: GuideBlock | undefined;
  if (def.card) {
    const { kind, ...args } = def.card({ goalId: goal.id, payload, goal: goalFile });
    const built = await ctx.resolveCard(JSON.stringify({ kind, ...args }), kind, `block-${id}`, ctx.goals);
    if (!built.ok) return refuse(`The ${type}'s card could not be made: ${built.reason}.`);
    card = ACTIVITY_CARD_KINDS.has(built.block.kind) ? ({ ...built.block, activityId: id } as GuideBlock) : built.block;
  }
  const about = def.noteFor?.(payload, goalFile);
  const activity = activitySchema.safeParse({
    id,
    goalId: goal.id,
    type,
    status: "posted",
    scheduledFor: ctx.day,
    scheduledTime: ctx.time,
    expiresAt: expiryFor(type, ctx.day, ctx.timezone),
    message,
    ...(card ? { card } : {}),
    postedAt: zonedInstant(ctx.day, ctx.time, ctx.timezone).toISOString(),
    ...(about ? { note: about } : {}),
  });
  return activity.success ? { activity: activity.data } : refuse("The activity could not be made from what you gave.");
}
