import { quotesBrief, type HeadsUpFact } from "@/lib/heartbeat/headsUpText";
import { readingNotes } from "@/lib/guide/readingNotes";
import { looksInstructional, looksSensitive } from "@/lib/chat/tools/contextTools";
import { activityDefinition, chaptersOf, type ActivityType } from "@/lib/heartbeat/activityRegistry";
import {
  PLAN_MAX_DAYS,
  MAX_ACTIVITIES_PER_DAY,
  MAX_NOTIFICATIONS_PER_DAY,
  activitiesOn,
  activityId,
  addDays,
  daysBetween,
  effectiveStatus,
  expiryFor,
  isLighterRhythm,
  isQuietAt,
  isQuietMinute,
  localParts,
  memorizeStatus,
  notificationsOn,
  peopleStatus,
  reviewStatus,
  zonedInstant,
  clockMinutes,
  GENERAL_ID,
  type Decision,
  type GoalState,
} from "@/lib/heartbeat/rules";
import {
  modelGoalChangeSchema,
  modelOutputSchema,
  modelPlanSchema,
  modelPostSchema,
  modelWorkingNotesSchema,
  type Activity,
  type BeatOutput,
  type Brief,
  type Staleness,
} from "@/lib/heartbeat/schemas";
import {
  ASSIGNMENT_LANGUAGE,
  ATTENDANCE_CLAIM,
  CHURCH_TIME_WORDS,
  ONLY_ONE_CLAIM,
  DASHES,
  MILESTONE_WORD,
  NEUTRAL_NOTIFICATION_TEXT,
  NUDGE_LANGUAGE,
  OBSERVATION_CLAIM,
  FALSE_PROMISE,
  READING_STATE_CLAIM,
  RECENCY_WORDS,
  SCORING_LANGUAGE,
  goalCorpus,
  sensitiveFamilies,
  withoutReferences,
} from "@/lib/heartbeat/terms";
import { parseReadingRef, resolveShowBlockCall, type GuideBlock } from "@/lib/guide/uiBlocks";
import { occasionLine, readsPassage, type ChurchItemRow, type HandedOut } from "@/lib/church/chatChurch";
import { companionCard } from "@/lib/church/companionCard";

/** The activity types a church item may be the occasion of (church-connector-plan.md §16.3). */
const OCCASION_TYPES: ReadonlySet<string> = new Set(["reading", "reflection", "prayer", "people", "check_in"]);
/** The cards that show an occasion line. */
const OCCASION_CARD_KINDS: ReadonlySet<string> = new Set(["reading_card", "prompt_card", "prayer_card"]);

/**
 * Checks what the model said against the brief and the rules, and drops whatever fails. The model
 * is asked to behave; this is what makes it so. Silence is the default: a post needs a reason that
 * the brief bears out, and anything that does not pass is simply not sent.
 */

export const MAX_MESSAGE_CHARS = 320;
const MAX_WORD_CHARS = 220;
export const MAX_SENTENCES = 3;
/** A reading's message is a lead-in to the passage, so it may run longer than other posts. */
export const MAX_LEAD_IN_CHARS = 600;
export const MAX_LEAD_IN_SENTENCES = 6;
const MAX_NOTIFY_CHARS = 100;

export type Validated = Pick<BeatOutput, "goalChanges" | "activities" | "posts" | "workingNotes"> & {
  dropped: BeatOutput["meta"]["dropped"];
  /** On a heads-up run, each activity posted, for the heads-up to choose from. */
  headsUpFacts: HeadsUpFact[];
  /** Everything this beat planned or posted, for working out when to look again. */
  added: Array<{ goalId: string; day: string; time?: string; posted: boolean }>;
};

export const sentenceCount = (text: string) => (text.match(/[.!?](?=\s|$)/g) ?? []).length;
export const numbersIn = (text: string) => text.match(/\d+/g) ?? [];

/** What a thread is already about, for the rule that the Guide continues and never opens a subject. */
const threadCorpus = (state: GoalState): string => goalCorpus(state.goal);

/** Scoring, ranking and counting: never on a Grow goal, and never in a milestone, which marks and does not compare. */
const scores = (text: string, state: GoalState, type: ActivityType | undefined): boolean =>
  state.goal.shape === "grow"
    ? SCORING_LANGUAGE.test(text) || MILESTONE_WORD.test(text)
    : type === "milestone" && SCORING_LANGUAGE.test(text);

/** The cards that name the activity they belong to, so the app can mark the right one. */
export const ACTIVITY_CARD_KINDS: ReadonlySet<string> = new Set(["reading_card", "prompt_card", "recap_card", "milestone_card", "note_recall"]);

/**
 * The cadence rules of the Phase 6 types, read from what the rules worked out about the goal.
 * Null means the type may be posted now. These are code, not guidance: the model is told the same
 * things in its prompt, and this is what holds when it does not listen.
 */
const cadenceDrop = (type: ActivityType, payload: Record<string, unknown>, state: GoalState, staleness: Staleness): string | null => {
  switch (type) {
    case "review":
      if (staleness !== "fresh") return "review_not_fresh";
      return state.review === "due" ? null : state.review === "too_soon" ? "review_too_soon" : "review_not_due";
    case "milestone":
      return state.milestones.includes(String(payload.completionId)) ? null : "milestone_not_proven";
    case "memorize": {
      const ref = parseReadingRef(String(payload.ref))?.refKey;
      if (state.memorize.mode === "wait") return "memorize_too_soon";
      if (state.memorize.mode === "review") return ref === state.memorize.ref ? null : "memorize_review_due";
      return ref && state.memorize.offered.includes(ref) ? "memorize_already_offered" : null;
    }
    case "people":
      return state.people === "due" ? null : state.people === "too_soon" ? "people_too_soon" : "people_only_offer";
    case "note_recall":
      return state.recallable.includes(Number(payload.excerptIndex)) ? null : "note_recall_repeated";
    default:
      return null;
  }
};

/** Types whose own cadence can make them due, when the goal's rhythm says nothing is: a verse back in review, a step toward a person. */
const cadenceDue = (type: ActivityType, state: GoalState): boolean =>
  (type === "memorize" && state.memorize.mode === "review") || (type === "people" && state.people === "due");

/** The same cadence at planning time, for the types spaced by time. Only what is already too soon is refused. */
const planCadenceDrop = (type: ActivityType, goal: GoalState["goal"], date: string, timeZone: string): string | null => {
  if (type === "review" && reviewStatus(goal, timeZone, date) === "too_soon") return "review_too_soon";
  if (type === "people" && peopleStatus(goal, timeZone, date) === "too_soon") return "people_too_soon";
  if (type === "memorize" && memorizeStatus(goal, timeZone, date).mode === "wait") return "memorize_too_soon";
  return null;
};

/** The words a card shows: the Guide's own held to the same plain wording as a message, apart from its length. */
const cardTextDrop = (type: ActivityType, payload: Record<string, unknown>, state: GoalState): string | null => {
  const known = sensitiveFamilies(threadCorpus(state));
  // Their own words come back unchanged, so only the subject is checked: a heavy one is not opened by a recall.
  if (type === "note_recall") {
    const excerpt = state.goal.noteExcerpts[Number(payload.excerptIndex)] ?? "";
    return [...sensitiveFamilies(excerpt)].some((f) => !known.has(f)) ? "card_opens_sensitive_subject" : null;
  }
  const texts = (type === "review" ? [payload.note] : type === "lesson" ? [payload.title, payload.body] : type === "reading" ? [payload.focus] : []).filter(
    (t): t is string => typeof t === "string"
  );
  for (const text of texts) {
    const plain = withoutReferences(text);
    const code = DASHES.test(plain)
      ? "dash"
      : NUDGE_LANGUAGE.test(text)
        ? "nudge_language"
        : OBSERVATION_CLAIM.test(text)
          ? "unseen_observation"
          : FALSE_PROMISE.test(text)
            ? "false_promise"
            : type === "review" && numbersIn(plain).length
              ? "figures_in_message"
              : scores(text, state, type)
                ? "grow_scoring"
                : // A lesson's background is about the passage, not the person, so it may speak of death or grief.
                  !(type === "lesson" && text === payload.body) && [...sensitiveFamilies(text)].some((f) => !known.has(f))
                  ? "opens_sensitive_subject"
                  : null;
    if (code) return `card_${code}`;
  }
  return null;
};

const blockedNote = (text: string) => looksSensitive(text) || looksInstructional(text);

export async function validateBeat(args: {
  brief: Brief;
  now: Date;
  decision: Decision;
  raw: unknown;
  /** Whose reader settings a passage card uses for its translation. */
  userId?: string;
}): Promise<Validated> {
  const { brief, now, decision } = args;
  const tz = brief.person.timezone;
  const today = decision.today.date;
  const states = new Map(decision.goals.map((s) => [s.goal.id, s]));
  // The general conversation takes church moves when the church may be raised (§17.3).
  if (decision.general) states.set(GENERAL_ID, decision.general);
  const goalIds = [...states.keys()];
  const goalShapes = Object.fromEntries(decision.goals.map((s) => [s.goal.id, s.goal.shape]));

  const out: Validated = { goalChanges: [], activities: [], posts: [], workingNotes: [], dropped: [], added: [], headsUpFacts: [] };
  const drop = (what: string, code: string) => out.dropped.push({ what, code });

  const parsed = modelOutputSchema.safeParse(args.raw);
  if (!parsed.success) {
    drop("output", "invalid");
    return out;
  }
  const raw = parsed.data;

  const planningOpen = decision.mode === "normal";
  // On a heads-up run the send time decides, not quiet hours: the device chose it as a time the person is up.
  const inQuiet = !decision.headsUp && isQuietAt(now, brief.person);
  let activitiesPosted = 0;
  const notifiesByDay = new Map<string, number>();
  const newOnDay = new Map<string, number>([[today, 0]]);
  const usedIds = new Set<string>();
  const postedGoals = new Set<string>();

  // Their church: the items handed to this beat, only when church news may be raised, and at most one church-led item in all.
  const church = decision.church;
  const churchItems = new Map<string, ChurchItemRow>(church.items.map((it) => [it.id, it]));
  // Entries of its pages, by their stable key: only an invite may offer one, and its card is filled from it.
  const churchEntries = new Map(church.entries.map((e) => [e.id, e]));
  const handedOut: HandedOut = { church: { name: church.name ?? "", host: church.host ?? null }, items: churchItems, entries: churchEntries };
  const churchContext = church.canRaise ? { items: church.items, today, companions: church.companions, entries: church.entries } : undefined;
  let churchLed = 0;
  /** Why a church-led item or entry cannot be offered, or null. */
  const churchDrop = (type: string | undefined, itemId: string): string | null =>
    !church.canRaise
      ? "church_not_now"
      : churchLed >= 1
        ? "church_one_per_beat"
        : !churchItems.has(itemId) && !(type === "invite" && churchEntries.has(itemId))
          ? "church_item_not_handed"
          : type !== "invite" && type !== "companion" && (!type || !OCCASION_TYPES.has(type))
            ? "occasion_not_for_type"
            : null;
  const occasionOf = (itemId: string) => {
    const entry = churchEntries.get(itemId);
    const line = entry ? `For ${entry.title} at ${handedOut.church.name}` : occasionLine(churchItems.get(itemId)!, handedOut.church.name);
    return { itemId, line: line.slice(0, 200) };
  };

  const notifyFor = (state: GoalState, text: string, at: Date, what: string): { at: string; text: string } | null => {
    const date = localParts(at, tz).date;
    const used = notificationsOn(brief, date) + (notifiesByDay.get(date) ?? 0);
    if (used >= MAX_NOTIFICATIONS_PER_DAY) return drop(what, "notify_budget"), null;
    if (!(decision.headsUp && at === now) && isQuietAt(at, brief.person)) return drop(what, "notify_quiet_hours"), null;
    const plain =
      !state.discreet &&
      text.length <= MAX_NOTIFY_CHARS &&
      !DASHES.test(text) &&
      !NUDGE_LANGUAGE.test(text) &&
      sensitiveFamilies(text).size === 0 &&
      !numbersIn(text).length;
    notifiesByDay.set(date, (notifiesByDay.get(date) ?? 0) + 1);
    return { at: at.toISOString(), text: plain ? text : NEUTRAL_NOTIFICATION_TEXT };
  };

  // MARK: Posts

  for (const item of raw.posts ?? []) {
    const post = modelPostSchema.safeParse(item);
    if (!post.success) {
      drop("post", "invalid");
      continue;
    }
    const p = { ...post.data, goalId: post.data.goalId ?? GENERAL_ID };
    const isGeneral = !post.data.goalId;
    const reject = (code: string) => drop("post", code);
    const state = states.get(p.goalId);
    if (!state) {
      reject(isGeneral ? "church_not_now" : "unknown_goal");
      continue;
    }

    if (!decision.canPost) {
      reject("trigger_no_posts");
      continue;
    }
    if (decision.mode === "none") {
      reject("silence");
      continue;
    }
    const isWord = p.reason === "caring_word" || p.reason === "gentle_word";
    if (decision.mode === "care" ? p.reason !== "caring_word" : decision.mode === "gentle" ? p.reason !== "gentle_word" : isWord) {
      reject("reason_not_allowed");
      continue;
    }
    if (isWord && !decision.wordGoalIds.includes(p.goalId)) {
      reject("word_not_for_goal");
      continue;
    }
    if (state.quiet) {
      reject("goal_quiet");
      continue;
    }
    if (state.postedToday || postedGoals.has(p.goalId)) {
      reject("already_posted_today");
      continue;
    }
    if (state.recentContact) {
      reject("recent_contact");
      continue;
    }
    if (state.weekdayBlocked) {
      reject("asked_not_today");
      continue;
    }

    const type = p.type ?? undefined;
    if (isWord && (type || p.payload)) {
      reject("word_has_activity");
      continue;
    }
    const def = type ? activityDefinition(type) : undefined;
    // The general conversation takes only church moves; a companion goes nowhere else.
    // Someone looking for a church: the check-in they asked for in chat, on its day (§18.4).
    const lookingCheckIn = isGeneral && type === "check_in" && p.reason === "due" && brief.church?.status === "looking" && state.dueTypes.includes("check_in");
    if (isGeneral && !lookingCheckIn && !(type === "invite" || type === "companion" || (p.occasion && (type === "reading" || type === "reflection" || type === "prayer")))) {
      reject("general_not_church_move");
      continue;
    }
    if (!isGeneral && type === "companion") {
      reject("companion_general_only");
      continue;
    }
    if (!isGeneral && type && !def?.serves.includes(state.goal.shape)) {
      reject("type_not_for_shape");
      continue;
    }
    // Read ahead and stay with Sunday, outside a goal, belong to their windows and their messages (§17.4).
    const window =
      isGeneral && type === "reading"
        ? church.sunday === "ahead" && p.occasion?.itemId === church.nextMessageId
        : isGeneral && type === "reflection"
          ? church.sunday === "after" && p.occasion?.itemId === church.latestMessageId
          : true;
    if (!window) {
      reject("move_not_timely");
      continue;
    }
    // The two reasons that come from the cadence rules belong to their own type, and the other way round.
    if ((p.reason === "review" && type !== "review") || (p.reason === "milestone" && type !== "milestone") || (type === "milestone" && p.reason !== "milestone")) {
      reject("reason_type_mismatch");
      continue;
    }
    if (!isGeneral && p.reason === "due" && (!type || !state.dueTypes.includes(type))) {
      reject("nothing_due");
      continue;
    }
    if (!isGeneral && p.reason === "rhythm" && (!type || !(state.rhythmDue || cadenceDue(type, state)))) {
      reject("not_due_by_rhythm");
      continue;
    }
    if (!isGeneral && p.reason === "follow_up" && (!state.goal.openLoops.length || (type && type !== "check_in"))) {
      reject("no_open_loop");
      continue;
    }

    // Wording.
    const message = p.message.replace(/\s+/g, " ").trim();
    const limit = isWord || !type ? MAX_WORD_CHARS : type === "reading" ? MAX_LEAD_IN_CHARS : MAX_MESSAGE_CHARS;
    const maxSentences = type === "reading" ? MAX_LEAD_IN_SENTENCES : MAX_SENTENCES;
    let payload: Record<string, unknown> | undefined;
    if (type && def) {
      const checked = def.payload.safeParse(p.payload ?? {});
      if (!checked.success) {
        reject("invalid_payload");
        continue;
      }
      payload = checked.data;
      const why =
        def.check?.(payload, { goal: state.goal, brief, church: churchContext }) ??
        (isGeneral ? null : cadenceDrop(type, payload, state, decision.staleness)) ??
        cardTextDrop(type, payload, state);
      if (why) {
        reject(why);
        continue;
      }
      if (activitiesPosted >= decision.budget.activitiesLeft) {
        reject("activity_budget");
        continue;
      }
      // A reading's notes are held to the card's wording one by one, and never repeat what the brief
      // holds about the person. A note that fails is left out; the reading still goes.
      if (type === "reading" && payload.notes) {
        const notes = readingNotes(parseReadingRef(String(payload.ref))!.refKey, payload.notes).filter((n) => {
          const code = cardTextDrop(type, { focus: n.text }, state) ?? (quotesBrief(n.text, brief) ? "card_from_brief" : null);
          if (code) drop(`note ${n.ref_key}`, code.replace(/^card_/, "note_"));
          return !code;
        });
        payload = { ...payload, notes };
      }
    }

    // A post that goes with their church: one per beat, an item handed to this beat, and a reading of that item's own passage.
    const churchItemId = type === "invite" || type === "companion" ? String(payload?.itemId ?? payload?.entryId ?? "") : p.occasion?.itemId;
    const isChurchLed = churchItemId !== undefined;
    if (isChurchLed) {
      const why =
        churchDrop(type, churchItemId) ??
        (type === "reading" && !churchItems.get(churchItemId)!.passages.some((passage) => readsPassage(String(payload?.ref), passage)) ? "occasion_passage_mismatch" : null);
      if (why) {
        reject(why);
        continue;
      }
    }

    // Bible references aside, the only digits a message may carry are those of the passage it is about.
    // A reading's lead-in may also name the passages it builds on, those the brief already holds.
    const leadInRefs =
      type === "reading"
        ? [
            ...(state.goal.recentWork?.highlights ?? []).map((h) => h.ref),
            ...(state.goal.recentWork?.notes ?? []).map((n) => n.ref),
            ...(state.goal.nextReadings ?? []),
            ...brief.pulse.passagesRead,
          ]
        : [];
    const allowedNumbers = new Set(
      [...(typeof payload?.ref === "string" ? [payload.ref] : []), ...leadInRefs].flatMap((ref) => [
        ...numbersIn(ref.split(":").slice(1).join(":")),
        // A run of chapters is named chapter by chapter ("John 10, 11 and 12").
        ...chaptersOf(ref).map((c) => c.split(":")[1]),
      ])
    );
    // A lead-in to a run of chapters names each one (the first and last of five or more), so the
    // first chapter doesn't read as the whole reading.
    const readingChapters = type === "reading" ? chaptersOf(String(payload?.ref)).map((c) => c.split(":")[1]) : [];
    const namedChapters = readingChapters.length >= 5 ? [readingChapters[0], readingChapters.at(-1)!] : readingChapters;
    const said = new Set<string>(numbersIn(message));
    const missesChapter = readingChapters.length > 1 && namedChapters.some((n) => !said.has(n));
    const families = sensitiveFamilies(message);
    const known = sensitiveFamilies(threadCorpus(state));
    const plain = withoutReferences(message);
    const wording =
      message.length > limit || sentenceCount(message) > maxSentences
        ? "too_long"
        : DASHES.test(plain)
          ? "dash"
          : NUDGE_LANGUAGE.test(message)
            ? "nudge_language"
            : OBSERVATION_CLAIM.test(message)
              ? "unseen_observation"
              : FALSE_PROMISE.test(message)
                ? "false_promise"
                : numbersIn(plain).some((n) => !allowedNumbers.has(n))
                  ? "figures_in_message"
                  : scores(message, state, type)
                    ? "grow_scoring"
                    : type === "people" && ASSIGNMENT_LANGUAGE.test(message)
                      ? "people_assignment"
                      : [...families].some((f) => !known.has(f))
                        ? "opens_sensitive_subject"
                        : type === "reading" && READING_STATE_CLAIM.test(message)
                          ? "reading_state_claim"
                          : missesChapter
                            ? "lead_in_misses_chapter"
                          : isChurchLed && (numbersIn(plain).length > 0 || CHURCH_TIME_WORDS.test(plain))
                            ? "church_when_in_message"
                            : isChurchLed && ATTENDANCE_CLAIM.test(message)
                              ? "church_attendance"
                            : isChurchLed && church.partial && ONLY_ONE_CLAIM.test(message)
                              ? "church_only_one"
                          : decision.staleness !== "fresh" && RECENCY_WORDS.test(message)
                            ? "recency_when_stale"
                            : null;
    if (wording) {
      reject(wording);
      continue;
    }

    // The activity and its card.
    let activity: Activity | undefined;
    let card: GuideBlock | undefined;
    const id = type ? activityId(p.goalId, type, today) : `${p.goalId}:word:${today}`;
    if (usedIds.has(id)) {
      reject("duplicate");
      continue;
    }
    if (type && def && payload) {
      const existing = state.goal.activities.find((a) => a.id === id);
      const status = existing ? effectiveStatus(existing, now) : undefined;
      if (existing && status !== "planned" && !(status === "expired" && !existing.postedAt)) {
        reject("duplicate");
        continue;
      }
      // A plan made earlier with an occasion keeps it when it is posted.
      const carried = !isChurchLed ? existing?.occasion : undefined;
      const companion = type === "companion" ? church.companions.find((c) => c.itemId === churchItemId) : undefined;
      const cardOf = companion
        ? () => companionCard(companion, handedOut.church.name)
        : def.card && ((args: Parameters<NonNullable<typeof def.card>>[0]) => def.card!(args));
      if (cardOf) {
        const { kind, ...cardArgs } = cardOf({ goalId: p.goalId, payload, goal: state.goal });
        const withOccasion = p.occasion && OCCASION_CARD_KINDS.has(kind) ? { ...cardArgs, occasion: { itemId: p.occasion.itemId } } : cardArgs;
        const built = await resolveShowBlockCall({
          argumentsJson: JSON.stringify({ kind, ...withOccasion }),
          allowedKinds: [kind],
          userId: args.userId ?? "heartbeat",
          blockId: `block-${id}`,
          goalIds,
          goalShapes,
          noteExcerpts: state.goal.noteExcerpts.map((e) => e.trim()),
          handedOut,
        }).catch(() => null);
        if (!built?.ok) {
          reject("card_failed");
          continue;
        }
        // The goal cards the app fills in say which activity they belong to; in the general conversation there is no goal to name.
        card = ACTIVITY_CARD_KINDS.has(built.block.kind) ? ({ ...built.block, activityId: id } as GuideBlock) : built.block;
        if (isGeneral && "goalId" in card) card = { ...card, goalId: undefined } as unknown as GuideBlock;
        if (carried?.line && OCCASION_CARD_KINDS.has(card.kind)) card = { ...card, occasion: { itemId: carried.itemId, line: carried.line } } as GuideBlock;
      }
      const occasion = isChurchLed ? occasionOf(churchItemId) : carried;
      // What it was about, so a later beat can tell (a verse, an excerpt, a completion). Otherwise what a plan said it was for.
      const about = def.noteFor?.(payload, state.goal) ?? existing?.note;
      activity = {
        id,
        ...(isGeneral ? {} : { goalId: p.goalId }),
        type,
        status: "posted",
        scheduledFor: existing?.scheduledFor ?? today,
        ...(existing?.scheduledTime ? { scheduledTime: existing.scheduledTime } : {}),
        expiresAt: existing?.expiresAt ?? expiryFor(type, today, tz),
        message,
        ...(card ? { card } : {}),
        postedAt: now.toISOString(),
        ...(about ? { note: about } : {}),
        ...(occasion ? { occasion } : {}),
      };
    }

    // A word never notifies. An activity may, once, and never at night. On a heads-up run the app writes the notification.
    let notify: { at: string; text: string } | undefined;
    if (p.notify && (isChurchLed || activity?.occasion)) drop("notify", "church_no_notify");
    else if (p.notify && decision.headsUp) drop("notify", "heads_up_run");
    else if (p.notify && (isWord || inQuiet)) drop("notify", isWord ? "word_does_not_notify" : "notify_quiet_hours");
    else if (p.notify) notify = notifyFor(state, p.notify.text, now, "notify") ?? undefined;
    if (activity && notify) activity.notify = notify;

    usedIds.add(id);
    postedGoals.add(p.goalId);
    if (isChurchLed) churchLed += 1;
    if (type) {
      activitiesPosted += 1;
      newOnDay.set(today, (newOnDay.get(today) ?? 0) + 1);
    }
    if (activity) {
      out.activities.push({ action: "create", activity });
      out.added.push({ goalId: p.goalId, day: today, posted: true });
      if (decision.headsUp && type && !isGeneral) {
        const completion = type === "milestone" ? state.goal.completions?.find((c) => c.id === payload?.completionId) : undefined;
        out.headsUpFacts.push({
          goalId: p.goalId,
          activityId: id,
          type,
          ...(typeof payload?.ref === "string" ? { ref: payload.ref } : {}),
          ...(type === "reading" && p.about ? { about: p.about } : {}),
          timed: activity.scheduledFor === today && activity.scheduledTime !== undefined,
          ...(completion ? { completion: { kind: completion.kind, label: completion.label } } : {}),
        });
      }
    }
    out.posts.push({
      id,
      ...(isGeneral ? {} : { goalId: p.goalId }),
      ...(activity ? { activityId: id } : {}),
      message,
      ...(card ? { card } : {}),
      ...(notify ? { notify } : {}),
      reason: p.reason,
      ...(activity?.occasion ? { occasion: activity.occasion } : {}),
    });
  }

  // MARK: Plan

  const ledger = new Map(brief.goals.flatMap((g) => g.activities.map((a) => [a.id, { goal: g, entry: a }] as const)));
  for (const item of raw.plan ?? []) {
    const plan = modelPlanSchema.safeParse(item);
    if (!plan.success) {
      drop("plan", "invalid");
      continue;
    }
    const p = plan.data;
    if (!planningOpen) {
      drop("plan", "planning_paused");
      continue;
    }
    const inRange = (date: string) => date >= today && daysBetween(today, date) <= PLAN_MAX_DAYS;
    const clearQuietTime = (time: string | null | undefined, what: string): string | undefined => {
      if (!time) return undefined;
      if (isQuietMinute(clockMinutes(time), brief.person.quietHours)) return drop(what, "time_in_quiet_hours"), undefined;
      return time;
    };

    if (p.action === "create") {
      // The general conversation is posted to on the day, never planned (§17.3).
      if (!p.goalId) {
        drop("plan", "general_no_plan");
        continue;
      }
      const goalId = p.goalId;
      const state = states.get(goalId);
      if (!state || goalId === GENERAL_ID) {
        drop("plan", "unknown_goal");
        continue;
      }
      const def = activityDefinition(p.type);
      if (!def?.serves.includes(state.goal.shape)) {
        drop("plan", "type_not_for_shape");
        continue;
      }
      if (state.quiet) {
        drop("plan", "goal_quiet");
        continue;
      }
      // A goal that has backed off is offered things at the lighter rhythm, and plans keep to it too.
      const lastPost = postedGoals.has(goalId) ? today : state.lastPostedDay;
      if (state.backedOff && lastPost && p.date < addDays(lastPost, state.gapDays)) {
        drop("plan", "backed_off_too_soon");
        continue;
      }
      if (!def.plannable) {
        drop("plan", "not_plannable");
        continue;
      }
      const tooSoon = planCadenceDrop(p.type, state.goal, p.date, tz);
      if (tooSoon) {
        drop("plan", tooSoon);
        continue;
      }
      if (!inRange(p.date)) {
        drop("plan", "date_out_of_range");
        continue;
      }
      const id = activityId(goalId, p.type, p.date);
      const existing = ledger.get(id)?.entry;
      const existingStatus = existing ? effectiveStatus(existing, now) : undefined;
      if (usedIds.has(id) || (existing && !(existingStatus === "expired" && !existing.postedAt))) {
        drop("plan", "duplicate");
        continue;
      }
      if (activitiesOn(brief, p.date) + (newOnDay.get(p.date) ?? 0) >= MAX_ACTIVITIES_PER_DAY) {
        drop("plan", "day_is_full");
        continue;
      }
      if (p.note && blockedNote(p.note)) {
        drop("plan", "note_blocked");
        continue;
      }
      // A reading's passage is chosen on the day, so a reading goes with the church only when it is posted.
      const planOccasion = p.occasion ? (p.type === "reading" ? "occasion_on_planned_reading" : churchDrop(p.type, p.occasion.itemId)) : null;
      if (planOccasion) {
        drop("plan", planOccasion);
        continue;
      }
      const time = clearQuietTime(p.time, "plan");
      let notify: { at: string; text: string } | undefined;
      if (p.notify) {
        const clock = time ?? brief.person.preferredTime;
        const at = clock ? zonedInstant(p.date, clock, tz) : undefined;
        if (!at || at.getTime() < now.getTime()) drop("plan.notify", "no_time_to_notify");
        else notify = notifyFor(state, p.notify.text, at, "plan.notify") ?? undefined;
      }
      usedIds.add(id);
      newOnDay.set(p.date, (newOnDay.get(p.date) ?? 0) + 1);
      if (p.occasion) churchLed += 1;
      out.activities.push({
        action: "create",
        activity: {
          id,
          goalId,
          type: p.type,
          status: "planned",
          scheduledFor: p.date,
          ...(time ? { scheduledTime: time } : {}),
          expiresAt: expiryFor(p.type, p.date, tz),
          ...(p.note ? { note: p.note } : {}),
          ...(notify && !p.occasion ? { notify } : {}),
          ...(p.occasion ? { occasion: occasionOf(p.occasion.itemId) } : {}),
        },
      });
      out.added.push({ goalId, day: p.date, ...(time ? { time } : {}), posted: false });
      continue;
    }

    const found = ledger.get(p.activityId);
    if (!found || effectiveStatus(found.entry, now) !== "planned") {
      drop("plan", found ? "not_planned" : "unknown_activity");
      continue;
    }
    if (p.action === "cancel") {
      out.activities.push({ action: "cancel", activityId: p.activityId });
      continue;
    }
    if (!inRange(p.date)) {
      drop("plan", "date_out_of_range");
      continue;
    }
    const time = clearQuietTime(p.time, "plan");
    out.activities.push({ action: "reschedule", activityId: p.activityId, scheduledFor: p.date, ...(time ? { scheduledTime: time } : {}) });
    out.added.push({ goalId: found.goal.id, day: p.date, ...(time ? { time } : {}), posted: false });
  }

  // MARK: Notes and rhythm

  for (const item of raw.workingNotes ?? []) {
    const n = modelWorkingNotesSchema.safeParse(item);
    const state = n.success ? states.get(n.data.goalId) : undefined;
    if (!n.success || !state) {
      drop("workingNotes", n.success ? "unknown_goal" : "invalid");
    } else if (blockedNote(n.data.notes)) {
      drop("workingNotes", "blocked");
    } else if (n.data.notes !== state.goal.workingNotes && !out.workingNotes.some((w) => w.goalId === n.data.goalId)) {
      out.workingNotes.push({ goalId: n.data.goalId, workingNotes: n.data.notes });
    }
  }

  for (const item of raw.goalChanges ?? []) {
    const c = modelGoalChangeSchema.safeParse(item);
    const state = c.success ? states.get(c.data.goalId) : undefined;
    if (!c.success || !state) drop("goalChange", c.success ? "unknown_goal" : "invalid");
    else if (!isLighterRhythm(state.goal.rhythm, c.data.rhythm)) drop("goalChange", "not_lighter");
    else if (!out.goalChanges.some((g) => g.goalId === c.data.goalId)) out.goalChanges.push(c.data);
  }

  return out;
}
