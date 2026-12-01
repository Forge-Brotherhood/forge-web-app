// The general conversation and the church moves outside goals (church-connector-plan.md §17), with a
// scripted model and a fixture church in place of the database. Importing the card code opens a Redis
// client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import { buildChatContextBundle, generalThreadSchema } from "@/lib/chat/chatContextBundle";
import type { ChurchChatStore, ChurchForChat, ChurchItemRow } from "@/lib/church/chatChurch";
import { bookNamedIn, companionReading, companionsFor } from "@/lib/church/companion";
import { applyBeat } from "./apply";
import { NATIVITY_CHURCH, SATURDAY, at, entry, fixture, type Fixture } from "./fixtures";
import type { BeatModelInput } from "./model";
import { runBeat } from "./runBeat";
import { beatOutputSchema, briefSchema, type Brief } from "./schemas";

after(() => getKVClient().disconnect?.());

/** The church as read four hours before `now`, so it is never stale. */
const storeAt = (now: Date, church: ChurchForChat = NATIVITY_CHURCH): ChurchChatStore => ({
  load: async (id) => (id === "church-northside" ? { ...church, lastReadAt: new Date(now.getTime() - 4 * 3_600_000) } : null),
});

const beat = async (f: Fixture, raw: unknown, now = f.now ?? SATURDAY, store: ChurchChatStore | null = storeAt(now)) => {
  const calls: BeatModelInput[] = [];
  const output = await runBeat(f.brief, now, { trigger: f.trigger, callModel: async (input) => (calls.push(input), raw), ...(store ? { churchStore: store } : {}) });
  assert.ok(beatOutputSchema.safeParse(output).success);
  return { output, calls, codes: output.meta.dropped.map((d) => d.code) };
};

const COMPANION = { reason: "rhythm", type: "companion", payload: { itemId: "s-nativity" }, message: "Northside's site lists a new series called The Nativity, in the first chapters of Luke. Would you like to read through it alongside them?" };
const READ_AHEAD = { reason: "rhythm", type: "reading", payload: { ref: "LUK:1:5-25" }, message: "Northside's next message is in Luke 1, where an angel comes to Zechariah in the temple.", occasion: { itemId: "m-zechariah" } };

// MARK: - Zero-goal beats

test("a beat with no goals runs only when the church may be raised, and offers a companion study in the general conversation", async () => {
  const f = fixture("church-nativity-general");
  const { output, calls } = await beat(f, { posts: [{ ...COMPANION, notify: { text: "A new series" } }] });
  assert.equal(calls.length, 1);
  assert.match(calls[0].user, /GENERAL CONVERSATION/);
  assert.match(calls[0].user, /COMPANIONS .*"itemId":"s-nativity"/);
  assert.equal(output.posts.length, 1);
  const post = output.posts[0];
  assert.equal(post.goalId, undefined);
  assert.equal(post.id, "general:companion:2026-11-28");
  assert.equal(post.notify, undefined);
  assert.deepEqual(post.occasion, { itemId: "s-nativity", line: "Alongside The Nativity at Northside Community Church" });
  const card = post.card as any;
  assert.equal(card.kind, "goal_proposal");
  assert.equal(card.shape, "finish");
  assert.deepEqual(card.reading, { passages: ["LUK:1:5-25", "LUK:1:26-38"] });
  assert.deepEqual(card.occasion, post.occasion);
  const created = output.activities[0];
  assert.ok(created.action === "create" && created.activity.goalId === undefined && created.activity.type === "companion");
  assert.equal(created.action === "create" && created.activity.expiresAt, "2026-12-06T04:59:59.000Z", "on offer seven days");

  // Without the church, or in care mode, a beat with no goals asks the model nothing.
  assert.equal((await beat(f, { posts: [COMPANION] }, SATURDAY, null)).calls.length, 0);
  const care = await beat(fixture("church-nativity-care"), { posts: [COMPANION] });
  assert.equal(care.calls.length, 0);
  assert.deepEqual(care.output.posts, []);
});

test("without a goal, only church moves are posted, and nothing is planned", async () => {
  const f = fixture("church-nativity-general");
  const codes = async (post: object) => (await beat(f, { posts: [post] })).codes;
  assert.deepEqual(await codes({ ...READ_AHEAD, occasion: undefined }), ["general_not_church_move"]);
  assert.deepEqual(await codes({ reason: "rhythm", type: "check_in", payload: { options: ["Good", "Hard"] }, message: "How are you doing?" }), ["general_not_church_move"]);
  assert.deepEqual(await codes({ reason: "rhythm", message: "Thinking of you today." }), ["general_not_church_move"]);
  assert.deepEqual((await beat(f, { plan: [{ action: "create", type: "prayer", date: "2026-11-29" }] })).codes, ["general_no_plan"]);
  const withGoal = fixture("church-nativity-luke-goal");
  assert.deepEqual((await beat(withGoal, { posts: [{ ...COMPANION, goalId: "g-luke" }] })).codes, ["companion_general_only"]);
});

test("the read-ahead and stay-with-Sunday windows", async () => {
  const f = fixture("church-nativity-general");
  const kept = await beat(f, { posts: [READ_AHEAD] });
  assert.equal(kept.output.posts.length, 1, kept.codes.join(","));
  assert.equal((kept.output.posts[0].card as any).occasion.line, "Alongside A Promise in the Temple at Northside Community Church");
  assert.equal((kept.output.posts[0].card as any).goalId, undefined, "a card in the general conversation names no goal");

  const thursday = new Date("2026-11-26T15:00:00.000Z");
  assert.deepEqual((await beat(f, { posts: [READ_AHEAD] }, thursday)).codes, ["move_not_timely"]);
  const stay = { reason: "rhythm", type: "reflection", payload: { prompt: "What did the psalm of thanks stir in you?" }, message: "Northside's last message was on Psalm 100, a psalm of thanks. One question to sit with.", occasion: { itemId: "m-thanks" } };
  assert.deepEqual((await beat(f, { posts: [stay] })).codes, ["move_not_timely"], "Saturday is not after Sunday");
  // On the Monday after, the latest message is The Nativity's first.
  const monday = new Date("2026-11-30T15:00:00.000Z");
  const after = { ...NATIVITY_CHURCH, about: { latestMessage: { id: "m-zechariah" } } };
  const afterStay = { ...stay, message: "Northside's last message was on Luke 1, where Zechariah meets the angel. One question to sit with.", occasion: { itemId: "m-zechariah" } };
  const kept2 = await beat(f, { posts: [afterStay] }, monday, storeAt(monday, after));
  assert.equal(kept2.output.posts.length, 1, kept2.codes.join(","));
  assert.equal(kept2.output.posts[0].id, "general:reflection:2026-11-30");
});

test("the weekly budget is shared between goal threads and the general conversation", async () => {
  const general = fixture("church-nativity-general");
  // A church item raised in a goal thread three days ago: nothing in the general conversation.
  const raisedInGoal: Brief = { ...general.brief, goals: [{ ...fixture("church-nativity-luke-goal").brief.goals[0], activities: [entry("g-luke", "reading", 2, "done", { occasion: { itemId: "m-thanks" } })] }] };
  assert.deepEqual((await beat({ ...general, brief: raisedInGoal }, { posts: [COMPANION] })).codes, ["church_not_now"]);
  // Raised in the general conversation three days ago: nothing in a goal thread either.
  const luke = fixture("church-nativity-luke-goal");
  const raisedInGeneral: Brief = { ...luke.brief, general: { thread: { turns: [] }, activities: [{ ...entry("general", "invite", 2, "done"), occasion: { itemId: "w-men" } }], openLoops: [] } };
  const toGoal = { ...READ_AHEAD, goalId: "g-luke", reason: "due", payload: { ref: "LUK:1" } };
  assert.deepEqual((await beat({ ...luke, brief: raisedInGeneral }, { posts: [toGoal] })).codes, ["church_not_now"]);
});

test("someone with a Luke goal: the goal thread gets the read-ahead, and nothing goes to the general conversation", async () => {
  const f = fixture("church-nativity-luke-goal");
  const toGoal = { ...READ_AHEAD, goalId: "g-luke", reason: "due", payload: { ref: "LUK:1" } };
  const { output, codes } = await beat(f, { posts: [toGoal, COMPANION] });
  assert.deepEqual(codes, ["church_one_per_beat"]);
  assert.equal(output.posts.length, 1);
  assert.equal(output.posts[0].goalId, "g-luke");
  assert.equal((output.posts[0].card as any).occasion.line, "Alongside A Promise in the Temple at Northside Community Church");
});

// MARK: - Companion readings

const series = (id: string, title: string, startsAt: string | null = null): ChurchItemRow => ({
  id, kind: "series", title, summary: "", startsAt, endsAt: null, allDay: false, yearAssumed: false, passages: [], tags: [], series: null, url: null, generic: false,
});
const message = (id: string, seriesTitle: string, startsAt: string, passages: string[]): ChurchItemRow => ({ ...series(id, id, startsAt), kind: "message", series: seriesTitle, passages });

test("a companion reading: from two known passages, from the book a series is named for, and none with neither", () => {
  const nativity = series("s1", "The Nativity");
  assert.deepEqual(companionReading(nativity, [nativity, message("a", "The Nativity", "2026-11-29", ["LUK:1:5-25"]), message("b", "The Nativity", "2026-12-06", ["LUK:1:26-38"])]), { passages: ["LUK:1:5-25", "LUK:1:26-38"] });
  const romans = series("s2", "Romans: The Gospel of God");
  assert.deepEqual(companionReading(romans, [romans, message("c", "Romans: The Gospel of God", "2026-11-29", ["ROM:9:14-24"])]), { books: ["ROM"] });
  assert.equal(companionReading(nativity, [nativity, message("a", "The Nativity", "2026-11-29", ["LUK:1:5-25"])]), null);
  assert.equal(bookNamedIn("Walking with 1 John"), "1JN");
  assert.equal(bookNamedIn("The Gospel of John"), "JHN");
  assert.equal(bookNamedIn("Advent Hope"), null);
});

test("a companion is offered for a series starting within 10 days or started in the last 7, and never twice", () => {
  const items = (start: string) => [series("s1", "Romans", start)];
  const ids = (start: string, offered = new Set<string>()) => companionsFor(items(start), "2026-11-28", offered).map((c) => c.itemId);
  assert.deepEqual(ids("2026-12-08"), ["s1"]);
  assert.deepEqual(ids("2026-12-09"), []);
  assert.deepEqual(ids("2026-11-21"), ["s1"]);
  assert.deepEqual(ids("2026-11-20"), []);
  assert.deepEqual(ids("2026-11-29", new Set(["s1"])), []);
  assert.deepEqual(companionsFor([series("s2", "Advent Hope", "2026-11-29")], "2026-11-28", new Set()), [], "no reading, no offer");
});

test("a series offered as a companion before is not offered again", async () => {
  const f = fixture("church-nativity-general");
  const offered: Brief = { ...f.brief, general: { thread: { turns: [] }, activities: [{ ...entry("general", "companion", -70, "done"), occasion: { itemId: "s-nativity" } }], openLoops: [] } };
  const { codes } = await beat({ ...f, brief: offered }, { posts: [COMPANION] });
  assert.deepEqual(codes, ["companion_not_offered"]);
});

// MARK: - The brief and the server's copy of it

test("the brief's general section is checked, and the server's copy keeps what was posted there", async () => {
  const f = fixture("church-nativity-general");
  const withGeneral = (general: unknown) => briefSchema.safeParse({ ...f.brief, general }).success;
  const turn = { role: "assistant", content: "Hello", at: at(5) };
  assert.equal(withGeneral({ thread: { turns: [turn] }, activities: [], openLoops: [] }), true);
  assert.equal(withGeneral({ thread: { turns: Array(13).fill(turn) }, activities: [], openLoops: [] }), false);
  assert.equal(withGeneral({ thread: { turns: [] }, activities: Array(21).fill(entry("general", "invite", 0, "done")), openLoops: [] }), false);

  const { output } = await beat(f, { posts: [COMPANION] });
  const next = applyBeat(f.brief, output, SATURDAY)!;
  assert.equal(next.general?.activities[0].type, "companion");
  assert.equal(next.general?.activities[0].occasion?.itemId, "s-nativity");
  assert.equal(next.general?.thread.turns[0].content, COMPANION.message);
  assert.deepEqual(next.goals, []);
});

// MARK: - Chat from the general conversation

test("a chat request from the general conversation carries its summary and last turns", () => {
  const thread = { summary: "Lumen offered a study of The Nativity.", turns: [{ role: "assistant" as const, content: "Northside starts The Nativity tomorrow.", at: at(5, "10:00") }] };
  assert.ok(generalThreadSchema.safeParse(thread).success);
  assert.equal(generalThreadSchema.safeParse({ turns: Array(13).fill(thread.turns[0]) }).success, false);
  assert.equal(generalThreadSchema.safeParse({ turns: [{ ...thread.turns[0], content: "x".repeat(601) }] }).success, false);
  const bundle = buildChatContextBundle({ context: undefined, entrypoint: "other", mode: "general", isNewConversation: false, message: "Yes, I'd like that.", generalThread: thread });
  const system = bundle.instructions.map((i) => i.content).join("\n");
  assert.match(system, /GENERAL CONVERSATION/);
  assert.match(system, /Lumen offered a study of The Nativity\./);
  assert.match(system, /You \(.*\): Northside starts The Nativity tomorrow\./);
});

// MARK: - Someone looking for a church (§18.4)

test("a check-in planned for someone looking for a church is posted in the general conversation on its day, and only for them", async () => {
  const visit = { ...entry("general", "check_in", 5, "planned"), note: "Before Sunday: the visit to Grace Chapel" };
  const brief: Brief = { ...fixture("church-nativity-care").brief, person: fixture("church-nativity-general").brief.person, church: { status: "looking", raise: true }, general: { thread: { turns: [] }, activities: [visit], openLoops: [] } };
  const f: Fixture = { name: "looking", description: "", brief, trigger: "app_open", expect: "", now: SATURDAY };
  const checkIn = { reason: "due", type: "check_in", payload: { options: ["It went well", "I didn't make it", "I'd like to make it my church"] }, message: "How was Grace Chapel, if you were able to visit?" };
  const { output, calls } = await beat(f, { posts: [checkIn] }, SATURDAY, null);
  assert.equal(calls.length, 1, "the due check-in is reason enough for a beat with no goals");
  assert.match(calls[0].user, /a check-in they asked for is due there/);
  assert.equal(output.posts.length, 1);
  assert.equal(output.posts[0].goalId, undefined);
  assert.equal(output.posts[0].id, "general:check_in:2026-11-28");
  assert.equal((output.posts[0].card as any).kind, "quick_replies");

  const notLooking: Brief = { ...brief, church: { status: "not_now", raise: true } };
  const refused = await beat({ ...f, brief: notLooking }, { posts: [checkIn] }, SATURDAY, null);
  assert.equal(refused.calls.length, 0);
});
