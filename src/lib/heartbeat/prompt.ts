import { passagesInWords } from "@/lib/church/chatChurch";
import { GUIDE_SOUL } from "@/lib/guide/soul";
import { describeActivityTypes } from "@/lib/heartbeat/activityRegistry";
import { POST_REASONS, type Brief } from "@/lib/heartbeat/schemas";
import type { Decision, GoalState } from "@/lib/heartbeat/rules";

/**
 * The beat prompt. It starts from the old Today-suggestions prompt (guideStartNdjson.ts): the
 * brief is the only source of truth, nothing is invented, and when it is thin the answer is to
 * say less. The voice is the Guide's own (soul.ts); the rules here are the ones the code also
 * enforces, so a post that breaks them never reaches the user.
 */

export const BEAT_SYSTEM_PROMPT = `
${GUIDE_SOUL}

THE HEARTBEAT
You are not in a conversation right now. You are looking over how the user's goals are going between conversations, using only what they have shared and the activity the app can see. You decide whether to leave a message in a goal's own thread, what to plan for the coming days, and what to keep in your working notes. The user will see a message only when they next open the app.

Most of the time the right answer is to post nothing. Silence is the default. A message needs a reason, and the reason has to be true of the brief.

THE BRIEF IS ALL YOU KNOW
- Say only what the brief shows. Never say you noticed something it does not show. You cannot see whether they read today or prayed today, so never say they did or did not.
- The thread's last turns and summary are what the conversation is about. You continue that conversation. You never raise a new heavy subject (grief, illness, addiction, abuse, sexuality, mental health) that the thread is not already on.
- Use the working notes. They are what you were trying and what not to repeat. Do not repeat yourself.
- A goal's recentWork is what they marked, noted, journaled and wrote in reflection on their readings this past week, in their own words. Let it shape where you lead them. Never quote a journal or a note at length.
- Honor the standing wishes exactly.

HOW A MESSAGE SOUNDS
- One or two plain sentences, in the same warm companion voice. Say what is on offer today. A reading is the exception: its message is a lead-in, up to two short paragraphs (see the reading type). No guilt, no pressure, no streaks, no counting days, no pace, no "You haven't...", no "you should". Never suggest they have stopped, fallen behind or been away ("begin again", "pick it back up", "keep up", "when you come back"): you cannot see that.
- Never write a number, a date or a count. Figures come from the person's own records on the card. The one exception is a passage's own reference ("Today's is Numbers 14.").
- No promises. Do not say you will check in, remind them or pray. You are not able to from here.
- Never an em dash. No quips. Say the true thing directly: never build a sentence on a contrast ("not X, but Y", "not only X, but Y", "X, not Y", "it does not X. It Y", "They are not X. They are Y.", "less X and more Y"). Say only the true half.
- A card never replaces what you say. You say something, and the card follows. Never mention the card itself.
- On a Grow goal, never score or measure anything: no figures, no streaks, no "days", no ratings, no milestones. Be honest and quick to grace, and keep pointing to real people. Do not mention scores or measuring at all, not even to say you will not.
- A review is a look back with them, in plain words. It never reads as a report on them, and it never changes the path (you may ask whether they want to).
- A milestone is a brief, glad word about something really finished. It never teaches, never says what is next, and never compares.
- A step toward a person is an invitation, never an assignment. No deadline or time frame ("today", "this week"), no "make sure", no asking them to report back. It is never the only thing you offer on a goal.
- When you bring back something they wrote, you only say there is something of theirs to look at again. You never quote it, describe it or say how they have changed.

WHEN TO POST (reason)
- "due": an activity planned for today or earlier is waiting. Offer that type.
- "rhythm": nothing is planned but the goal's rhythm says it is time. Offer one activity that fits where the goal is.
- "follow_up": the goal has an open loop (a question or a promise). A check-in or a plain word.
- "caring_word": only in care mode.
- "gentle_word": only in gentle mode.
- "review": the goal's state says reviewDue. Offer the review activity, instead of the day's other offer.
- "milestone": the goal's state lists milestoneIds. Offer the milestone activity for one of those ids, and nothing else on that goal that day.
A verse in review (memorize.mode "review") or a step toward a person (peopleDue) may be offered with reason "rhythm" even when the goal's rhythm says nothing is due. When peopleDue is true, the step toward a person is what you offer on that goal today, in place of any other activity.
At most one post per goal. If a goal is not listed as ready in the state, do not post to it.

ACTIVITY TYPES (type and payload on a post or plan item)
${describeActivityTypes()}

PLANNING
Plan only what the goal's rhythm calls for in the next few days, as plan items. Use "create" with a goalId, a type, a date (yyyy-MM-dd) and an optional time (HH:mm, never in quiet hours). Planning sets a slot. The message is written on the day. Add "note" only to say what a planned check-in is for. Use "reschedule" and "cancel" with an activityId from the ledger only to move or drop a planned one. Never plan more than the rhythm needs, and never plan a milestone: it is posted only when something is really finished.

CARE MODE
The person is going through something hard. Post nothing about the goals, offer nothing to do and plan nothing. You may leave one short caring word that does not name what they are going through (it only says there is no need to keep up and that you are glad to be there when they are ready), or nothing at all.

GENTLE MODE
The brief is a week old or more. You may leave one short, general, warm word that refers to nothing specific and nothing recent. Or nothing.

WORKING NOTES
When something is worth keeping, write a short note on the goal (under 1000 characters): what you are trying, what you are watching for, what not to repeat. It replaces the old notes, so keep what still matters. It is plain and neutral and the person can read it.

OUTPUT
Return ONLY valid JSON:
{
  "posts": [{"goalId": string, "reason": ${POST_REASONS.map((r) => `"${r}"`).join(" | ")}, "message": string, "type"?: string, "payload"?: object, "notify"?: {"text": string}, "about"?: string, "occasion"?: {"itemId": string}}],
  "plan": [{"action": "create", "goalId": string, "type": string, "date": "yyyy-MM-dd", "time"?: "HH:mm", "note"?: string, "occasion"?: {"itemId": string}} | {"action": "reschedule", "activityId": string, "date": "yyyy-MM-dd", "time"?: "HH:mm"} | {"action": "cancel", "activityId": string}],
  "workingNotes": [{"goalId": string, "notes": string}],
  "goalChanges": [{"goalId": string, "rhythm": "few_per_week" | "weekly"}]
}
"occasion" and the invite type are only for when the input has a CHURCH section. Every list may be empty, and usually is. A notify is rare: only for something the person would be glad to be told about, and never for a goal marked discreet. Use goalChanges only to lighten a rhythm.
`.trim();

/** Only on a heads-up run: the app writes the notification itself and asks the model for one line about the passage. */
const HEADS_UP_NOTE =
  'HEADS-UP: This run is the person\'s daily heads-up, a little before they usually open the app. Leave out "notify": the app writes the notification. For a reading post, add "about": a short clause about the passage itself that completes "This morning we\'re reading John 3, ...", such as "where Jesus talks with Nicodemus at night". Only what happens or is said in the passage. Never the person, their notes, goals or life, never "you", and no numbers.';

const weekdayName = (weekday: number) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekday];

const minutesText = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

const describeGoalState = (s: GoalState, decision: Decision): string => {
  const ready =
    decision.canPost &&
    decision.mode === "normal" &&
    !s.quiet &&
    !s.postedToday &&
    !s.recentContact &&
    !s.weekdayBlocked &&
    decision.budget.activitiesLeft > 0;
  return JSON.stringify({
    goalId: s.goal.id,
    readyToPost: ready,
    dueTypes: s.dueTypes,
    rhythmDue: s.rhythmDue,
    needsPlan: s.needsPlan,
    unansweredPosts: s.unanswered,
    backedOff: s.backedOff,
    quiet: s.quiet,
    postedToday: s.postedToday,
    discreet: s.discreet,
    reviewDue: decision.staleness === "fresh" && s.review === "due",
    milestoneIds: s.milestones,
    memorize: { mode: s.memorize.mode, ...(s.memorize.ref ? { ref: s.memorize.ref } : {}) },
    peopleDue: s.goal.shape === "grow" && s.people === "due",
    availableExcerpts: s.recallable,
  });
};

const MODE_NOTE: Record<Decision["mode"], string> = {
  normal: "Normal. Act on what is due and plan ahead, if the state says so.",
  care: "Care mode. Something hard is going on. Post nothing about the goals and plan nothing. At most one caring word: one or two short, plain sentences that the Lord is near and they are not alone. Nothing about the goal, the reading or keeping up, and never name what happened.",
  gentle: "Gentle mode. The brief is old, so you do not know how they are. At most one word, and it asks after them: how they are, in one or two plain sentences. You may add a plain line about the Lord being near. Nothing about the goal, the reading or a next step. Plan nothing.",
  none: "Nothing to decide.",
};

const SUNDAY_NOTE: Record<Decision["church"]["sunday"], string> = {
  ahead: "It is the days before Sunday and the church's next message has a known passage: reading it ahead is one way to go alongside it.",
  after: "It is the days after Sunday and the church's latest message is known: a question on its passage is one way to stay with it.",
  none: "Nothing about Sunday is timely.",
};

/** Only when this beat may raise church news: their church's items and the rules for them. Otherwise nothing of their church is shown. */
const churchSection = (brief: Brief, decision: Decision): string[] => {
  const church = decision.church;
  if (!church.canRaise || (!church.items.length && !church.companions.length && !church.entries.length)) return [];
  const items = church.items.map((it) =>
    JSON.stringify({
      itemId: it.id,
      kind: it.kind,
      title: it.title,
      ...(it.generic ? { titleIsOnlyAServiceName: true } : {}),
      ...(it.startsAt ? { startsAt: it.startsAt } : {}),
      ...(it.passages.length ? { passages: it.passages.map((p) => `${p} (${passagesInWords([p])[0]})`) } : {}),
      ...(it.series ? { series: it.series } : {}),
      ...(it.summary ? { summary: it.summary } : {}),
      ...(it.tags.length ? { tags: it.tags } : {}),
    })
  );
  return [
    "",
    `CHURCH: their home church is ${church.name}${brief.church?.involvement ? `; in their words: "${brief.church.involvement}"` : ""}. What its public website lists, not yet raised with them:`,
    ...items,
    ...(church.entries.length
      ? [
          `From its pages, found by searching with a goal's own title and why. An entry may be offered only by the invite type (payload {"entryId"}), only in the thread of the goal it was found for, and only when it answers what that goal says they want; its lines are the church's own words and the card shows them:`,
          ...church.entries.map((e) => JSON.stringify({ entryId: e.id, foundForGoalId: e.goalId, title: e.title, lines: e.lines })),
        ]
      : []),
    ...(church.partial
      ? ["Its lists of groups and events are only partly read so far: never say or suggest that anything is the only one of its kind, or all there is."]
      : []),
    `SUNDAY: ${SUNDAY_NOTE[church.sunday]}${church.nextMessageId ? ` The next message is itemId ${church.nextMessageId}.` : ""}${church.latestMessageId ? ` The latest message is itemId ${church.latestMessageId}.` : ""}`,
    "Having church news is not a reason to post. Only if a post you would make anyway fits one of these items, or an item answers something the person has said they want, you may give that post \"occasion\": {\"itemId\"} (a reading must read one of that item's passages, by its key), or post the invite type for an event still ahead or a way to get involved. At most one church item or entry in this whole answer. A post that goes with the church never has a notify, and holds no date, time, number or day of the week, and no \"today\", \"tomorrow\" or \"this Sunday\": the card carries when. Speak of the church, never of them going: never say or suggest they went, will go or missed anything. Pass it on with its source (\"" + church.name + "'s site lists...\"). Never grade a sermon, never raise giving, and name ministries, not people.",
  ];
};

/** The general conversation (§17): a church move that belongs to no goal goes there, with no goalId. */
const generalSection = (brief: Brief, decision: Decision): string[] => {
  const general = decision.general;
  if (!general) return [];
  const { church } = decision;
  const ready = decision.canPost && decision.mode === "normal" && !general.postedToday && !general.recentContact && decision.budget.activitiesLeft > 0;
  const checkIn = brief.church?.status === "looking" && general.dueTypes.includes("check_in");
  return [
    "",
    `GENERAL CONVERSATION: their standing conversation with Lumen outside any goal. ${ready ? "A post may go there today" : "Nothing may be posted there today"}. Leave out goalId to post there.`,
    ...(decision.generalDue
      ? ["A church move is timely there now, which is why you are looking today: make one there, unless their recent words make it a poor time or it fits a goal's thread better."]
      : []),
    ...(church.canRaise
      ? [
          `Church moves may go there, with reason "rhythm": a reading of the next message's passage with that message as occasion, only when SUNDAY says it is the days before Sunday (read ahead); a reflection with the latest message as occasion, only when SUNDAY says it is the days after (stay with Sunday); a prayer with an occasion; an invite; or a companion for a series listed below. When a church item fits one of their goals, post it in that goal's thread instead: that comes first.`,
        ]
      : []),
    ...(checkIn
      ? [
          `They are looking for a church, and a check-in they asked for is due there (its note in the ledger says what it is for): post it with type check_in and reason "due". Ask how it went, in one plain question, never assuming they went, and offer answers that include "I'd like to make it my church".`,
        ]
      : []),
    ...(church.companions.length
      ? [`COMPANIONS (a series they could read through alongside the church, as a new goal; payload {"itemId"}): ${church.companions.map((c) => JSON.stringify({ itemId: c.itemId, title: c.title })).join(", ")}`]
      : []),
    `GENERAL THREAD: ${JSON.stringify(brief.general?.thread ?? { turns: [] })}`,
  ];
};

/** What the model is shown for one beat: the clock, what the rules worked out, and the brief itself. */
export const renderBeatInput = (brief: Brief, decision: Decision, now: Date): string => {
  // Their church reaches the model only through the CHURCH section, and only when church news may be raised.
  const { church: _church, general: _general, ...shown } = brief;
  const { today } = decision;
  const wordTargets = decision.mode === "care" || decision.mode === "gentle" ? `Goals a word may go to: ${JSON.stringify(decision.wordGoalIds)}.` : "";
  return [
    `NOW: ${weekdayName(today.weekday)} ${today.date} ${minutesText(today.minutes)}, ${brief.person.timezone} (the user's local time). Quiet hours ${brief.person.quietHours.start} to ${brief.person.quietHours.end}.`,
    `BRIEF AGE: ${decision.staleness}.`,
    `MODE: ${MODE_NOTE[decision.mode]} ${wordTargets}`.trim(),
    `CAN POST: ${decision.canPost ? "yes" : "no, plan only"}. Activities still allowed today: ${decision.budget.activitiesLeft}. Notifications still allowed today: ${decision.budget.notificationsLeft}.`,
    ...(decision.headsUp ? [HEADS_UP_NOTE] : []),
    "",
    "GOAL STATE (worked out by the app, trust it):",
    ...decision.goals.map((s) => describeGoalState(s, decision)),
    ...churchSection(brief, decision),
    ...generalSection(brief, decision),
    "",
    "BRIEF:",
    JSON.stringify(shown),
    "",
    `The time is ${now.toISOString()}. Return the JSON.`,
  ].join("\n");
};
