// renderEntries on invented records: every collection, the 14-day window, expiry, device-only goals,
// and the guide's own answer and sent entries. No real person's data.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import { renderEntries } from "./entries";

const TZ = "America/Chicago";
// Sunday 6 December 2026, 3:05 pm in Chicago.
const NOW = new Date("2026-12-06T21:05:00.000Z");
const UPLOADED = new Date("2026-12-06T20:00:00.000Z");
const rec = (collection: string, id: string, value: unknown): SharedRecord => ({ collection, id, value, updatedAt: UPLOADED });

const ACTION_A = "aaaaaaaa-1111-4111-8111-111111111111";
const ACTION_B = "bbbbbbbb-2222-4222-8222-222222222222";
const ACTION_C = "cccccccc-3333-4333-8333-333333333333";
const ACTION_OLD = "dddddddd-4444-4444-8444-444444444444";
const action = (id: string, extra: object) => ({ id, runId: "r1", createdAt: "2026-12-01T11:00:00Z", idea: "an invented idea", thread: "Rest", day: "2026-12-02", time: "07:15", ...extra });
const status = (id: string, extra: object) => ({ actionId: id, deliveredAt: null, openedAt: null, answeredAt: null, choice: null, words: null, dismissedAt: null, sessionId: null, updatedAt: "2026-12-05T00:00:00Z", ...extra });

const RECORDS: SharedRecord[] = [
  rec("preferences", "me", { displayName: "Sam", explanationStyle: "plain", experienceLevel: "new", studyIntent: ["habit", "questions"] }),
  rec("life_context", "church-1", { type: "church", createdAt: "2026-10-01T00:00:00Z", value: { church: { status: "has", name: "Invented Chapel", city: "Springfield" } } }),
  rec("life_context", "season-1", { type: "season", createdAt: "2026-11-01T15:00:00Z", value: { season: "new_job", note: "busy  weeks" } }),
  rec("life_context", "intent-x", { type: "weekly_intention", createdAt: "2026-12-01T15:00:00Z", value: { carrying: "a move", hoping: "quiet" } }),
  rec("life_context", "sched-1", { type: "schedule", createdAt: "2026-12-01T15:00:00Z", value: { busyDays: ["Mon"], preferredTime: "morning" } }),
  rec("life_context", "prayer-1", { type: "prayer_topic", createdAt: "2026-11-20T15:00:00Z", value: { topic: "a friend's health" } }),
  rec("life_context", "prayer-old", { type: "prayer_topic", createdAt: "2026-11-01T15:00:00Z", expiresAt: "2026-12-01T00:00:00Z", value: { topic: "EXPIRED-PRAYER" } }),
  rec("life_context", "lcgoal-1", { type: "goal", createdAt: "2026-11-20T15:00:00Z", value: { goal: "read more" } }),
  rec("goal", "goal-1", {
    title: "Read John",
    rhythm: "daily",
    status: "active",
    createdAt: "2026-11-01T15:00:00Z",
    why: "to know Jesus",
    progress: { standing: "steady", checkIns: [{ date: "2026-12-03", note: "good week" }, { date: "2026-11-01", note: "OLD-CHECKIN" }] },
  }),
  rec("goal", "goal-dev", { title: "SECRET-GOAL", rhythm: "daily", status: "active", deviceOnly: true, createdAt: "2026-11-01T15:00:00Z" }),
  rec("goal", "goal-no", { title: "DECLINED-GOAL", rhythm: "daily", status: "declined", createdAt: "2026-11-01T15:00:00Z" }),
  rec("memory", "mem-1", { text: "Likes long walks.", createdAt: "2026-09-01T15:00:00Z" }),
  rec("memory", "mem-old", { text: "EXPIRED-MEMORY", createdAt: "2026-09-01T15:00:00Z", expiresAt: "2026-12-05T00:00:00Z" }),
  rec("reading_segment", "s1", { bookId: "JHN", chapter: 3, startedAt: "2026-12-04T13:00:00Z", durationSeconds: 200 }),
  rec("reading_segment", "s2", { bookId: "JHN", chapter: 3, startedAt: "2026-12-04T14:00:00Z", durationSeconds: 100 }),
  rec("reading_segment", "s3", { bookId: "JHN", chapter: 4, startedAt: "2026-12-04T14:30:00Z", durationSeconds: 20 }),
  rec("reading_segment", "s4", { bookId: "JHN", chapter: 1, startedAt: "2026-11-01T14:30:00Z", durationSeconds: 600 }),
  rec("note", "note-1", { bookId: "JHN", chapter: 3, verseStart: 16, verseEnd: 17, content: "God so loved", updatedAt: "2026-12-05T02:30:00Z" }),
  rec("note", "note-old", { bookId: "JHN", chapter: 1, verseStart: 1, verseEnd: 1, content: "OLD-NOTE", updatedAt: "2026-11-15T02:30:00Z" }),
  rec("highlight", "hl-1", { bookId: "PSA", chapter: 23, verseStart: 1, verseEnd: 1, createdAt: "2026-12-02T16:00:00Z" }),
  rec("chat_session", "chat-1", { goalId: "goal-1", endedAt: "2026-12-03T23:00:00Z", summary: { summary: "Talked about prayer.", topics: ["prayer"], userExpressedConcerns: ["time"], openQuestions: ["how to start"] } }),
  rec("chat_session", "chat-dev", { goalId: "goal-dev", endedAt: "2026-12-03T23:00:00Z", title: "SECRET-CHAT" }),
  rec("journal", "jr-1", { title: "Tuesday", body: "Felt grateful.", updatedAt: "2026-12-01T18:00:00Z" }),
  rec("journal", "jr-dev", { goalId: "goal-dev", title: "SECRET-JOURNAL", body: "x", updatedAt: "2026-12-01T18:00:00Z" }),
  rec("activity", "act-1", { goalId: "goal-1", type: "check_in", status: "done", postedAt: "2026-12-02T14:00:00Z", message: "How is it going?", outcome: { note: "well" } }),
  rec("activity", "act-dev", { goalId: "goal-dev", type: "check_in", status: "done", postedAt: "2026-12-02T14:00:00Z", message: "SECRET-ACTIVITY" }),
  rec("outreach", "out-1", { at: "2026-12-05T13:00:00Z", opened: true, text: "A word for today" }),
  rec("outreach", "out-dev", { goalId: "goal-dev", at: "2026-12-05T13:00:00Z", text: "SECRET-OUTREACH" }),
  rec("guide_action", ACTION_A, action(ACTION_A, { card: { title: "Ten quiet minutes", body: "" }, push: { title: "push A", body: "" } })),
  rec("guide_action", ACTION_B, action(ACTION_B, { card: null, push: { title: "A short walk", body: "" }, thread: "Walks" })),
  rec("guide_action", ACTION_C, action(ACTION_C, { card: null, push: null, idea: "call a friend", thread: "Friends" })),
  rec("guide_action", ACTION_OLD, action(ACTION_OLD, { card: { title: "OLD-ACTION", body: "" } })),
  rec("guide_action_status", ACTION_A, status(ACTION_A, { deliveredAt: "2026-12-02T13:15:00Z", openedAt: "2026-12-02T13:20:00Z", answeredAt: "2026-12-02T13:30:00Z", choice: "I'll try it", words: "maybe  tomorrow" })),
  rec("guide_action_status", ACTION_B, status(ACTION_B, { deliveredAt: "2026-12-04T13:15:00Z", openedAt: "2026-12-04T14:00:00Z" })),
  rec("guide_action_status", ACTION_C, status(ACTION_C, { deliveredAt: "2026-12-05T13:15:00Z" })),
  rec("guide_action_status", ACTION_OLD, status(ACTION_OLD, { deliveredAt: "2026-11-01T13:15:00Z", answeredAt: "2026-11-01T14:00:00Z", choice: "x" })),
  rec("guide_action_status", "eeeeeeee-5555-4555-8555-555555555555", status("eeeeeeee-5555-4555-8555-555555555555", { deliveredAt: "2026-12-05T13:15:00Z" })),
  rec("guide_file", "ideas.md", { path: "ideas.md", content: "FOLDER-CONTENT", updatedAt: "2026-12-05T00:00:00Z" }),
];

const out = renderEntries(RECORDS, NOW, TZ);
const all = [out.first, ...out.standing, ...out.entries.map((e) => e.line)].join("\n");

test("the first line: the day and time in their zone, their town and their name", () => {
  assert.equal(out.first, "Today is Sunday 6 December 2026, 3:05 in the afternoon, in Springfield. The person's first name is Sam.");
  const tokyo = renderEntries([], NOW, "Asia/Tokyo").first;
  assert.equal(tokyo, "Today is Monday 7 December 2026, 6:05 in the morning. The person's first name is (name).");
});

test("standing facts have no window and no id; expired life context and memory are skipped", () => {
  assert.deepEqual(out.standing, [
    "[preferences:me] Explanation style: plain. Experience: new. Study intent: habit, questions.",
    "[season:season1] Since 1 Nov: new job. Note: \"busy weeks\"",
    "[carrying:intentx] This week, in their words: carrying \"a move\"; hoping \"quiet\".",
    "[schedule:sched1] Busy days: Mon. Preferred time: morning.",
    "[prayer:prayer1] Since 20 Nov: praying about \"a friend's health\".",
    "[intent:lcgoal1] Since 20 Nov: said they want \"read more\".",
    "[goal:goal1] Goal since 1 Nov: \"Read John\", daily. Reason they gave: \"to know Jesus\". Status: active. Where it stands, in your words: \"steady\"",
    "[memory:mem1] Remembered 1 Sept: Likes long walks.",
  ]);
  assert.ok(!all.includes("EXPIRED-PRAYER") && !all.includes("EXPIRED-MEMORY"));
  assert.ok(!all.includes("DECLINED-GOAL"));
});

test("dated entries: the last 14 days by the record's own dates, oldest first, in their zone, with ids", () => {
  assert.deepEqual(out.entries, [
    { id: "journal:jr1", line: "[journal:jr1] 1 Dec, 12:00 pm, titled \"Tuesday\": \"Felt grateful.\"" },
    { id: "answer:aaaaaaaa", line: "[answer:aaaaaaaa] 2 Dec, 7:30 am, they answered what you sent: \"Ten quiet minutes\", on Rest. They chose \"I'll try it\". In their words: \"maybe tomorrow\"" },
    { id: "activity:goal1-check_in-1202", line: "[activity:goal1-check_in-1202] 2 Dec, you offered a check in for \"Read John\": \"How is it going?\" They did it. They wrote: \"well\"" },
    { id: "highlight:hl1", line: "[highlight:hl1] 2 Dec, 10:00 am, highlighted Psalms 23:1." },
    { id: "checkin:goal1-1203", line: "[checkin:goal1-1203] 3 Dec, checked in on \"Read John\": \"good week\"" },
    { id: "conversation:chat1", line: "[conversation:chat1] 3 Dec, 5:00 pm. In the thread for the goal \"Read John\". Summary: Talked about prayer. Topics: prayer. Concerns in their words: \"time\". Left open: how to start" },
    { id: "reading:JHN.3.1204", line: "[reading:JHN.3.1204] 4 Dec, 7:00 am, read John 3, 5 minutes." },
    { id: "sent:bbbbbbbb", line: "[sent:bbbbbbbb] 4 Dec, 8:00 am, you sent \"A short walk\", on Walks. They opened it and have not answered." },
    { id: "note:note1", line: "[note:note1] 4 Dec, 8:30 pm, on John 3:16-17: \"God so loved\"" },
    { id: "outreach:out1", line: "[outreach:out1] 5 Dec, 7:00 am, you sent a notification, which they opened: \"A word for today\"" },
    { id: "sent:cccccccc", line: "[sent:cccccccc] 5 Dec, 7:15 am, you sent \"call a friend\", on Friends. It reached them; not opened yet." },
  ]);
  for (const old of ["OLD-CHECKIN", "OLD-NOTE", "OLD-ACTION", "John 1,"]) assert.ok(!all.includes(old), old);
  assert.ok(!all.includes("John 4"), "a visit of under a minute is not a reading");
});

test("a device-only goal and everything that belongs to it is left out", () => {
  for (const secret of ["SECRET-GOAL", "SECRET-CHAT", "SECRET-JOURNAL", "SECRET-ACTIVITY", "SECRET-OUTREACH"]) assert.ok(!all.includes(secret), secret);
});

test("the guide's folder is not an entry, and a status without its action is skipped", () => {
  assert.ok(!all.includes("FOLDER-CONTENT"));
  assert.ok(!all.includes("eeeeeeee"));
});

test("a dismissed action reads as dismissed, and a church kept private gives no town", () => {
  const { entries, first } = renderEntries(
    [
      rec("life_context", "c", { type: "church", createdAt: "2026-10-01T00:00:00Z", value: { church: { status: "has", city: "Springfield", keepPrivate: true } } }),
      rec("guide_action", ACTION_C, action(ACTION_C, { card: { title: "A card", body: "" } })),
      rec("guide_action_status", ACTION_C, status(ACTION_C, { dismissedAt: "2026-12-05T13:15:00Z" })),
    ],
    NOW,
    TZ
  );
  assert.deepEqual(entries.map((e) => e.line), ["[sent:cccccccc] 5 Dec, 7:15 am, you sent \"A card\", on Rest. They dismissed it."]);
  assert.ok(!first.includes("Springfield"));
});
