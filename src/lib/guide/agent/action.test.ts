import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import { buildAction, cardRefusal, checkAction, guideActionSchema, soonest, type CheckContext, type GuideAction, type SendActionArgs } from "./action";

// The seven checks of heartbeat-agent-contract.md §6, and building an action from what the model sends.
// Invented data only. Importing the card code opens the KV client, which is closed after the tests so
// the process exits.

after(() => getKVClient().disconnect?.());

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";

const action = (over: Partial<GuideAction> = {}): GuideAction =>
  guideActionSchema.parse({
    id: ID,
    runId: "run-1",
    createdAt: "2026-12-07T10:00:00.000Z",
    idea: "3: a reading for the table",
    thread: "Advent at home",
    day: "2026-12-08",
    time: "18:00",
    follows: null,
    surface: "conversation",
    push: { title: "For your table tonight", body: "A short reading and a prayer, ready to use." },
    card: { title: "For your table", body: "A reading and a prayer for supper.", chips: [{ source: "label", text: "Advent" }] },
    opening: [{ kind: "text", text: "You said supper is the one time you are all together." }],
    choices: ["I'll try it", "Not for me"],
    plan: { after: "Ask how it went the next day.", until: "2026-12-12", guess: "", learns: "", why: "[note:ab12cd34]" },
    target: null,
    activity: null,
    ...over,
  });

const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  today: "2026-12-07",
  nowMinutes: 10 * 60,
  quiet: { start: "21:30", end: "07:00" },
  sendClocks: [],
  planned: [],
  sources: new Set(),
  ...over,
});

const check = (a: GuideAction, c: Partial<CheckContext> = {}, raw = JSON.stringify(a)) => checkAction(a, raw, ctx(c));

test("a good action passes every check", () => {
  assert.equal(check(action()), null);
});

test("1. the day is today or later and within 28 days", () => {
  assert.match(check(action({ day: "2026-12-06" }))!, /has passed/);
  assert.equal(check(action({ day: "2027-01-04" })), null);
  assert.match(check(action({ day: "2027-01-05" }))!, /more than 28 days/);
  assert.match(check(action({ day: "2026-12-07", time: "09:30" }))!, /already passed/);
  assert.equal(check(action({ day: "2026-12-07", time: "09:30", push: null })), null);
});

test("2. one thing a day about one matter, unless it follows on", () => {
  const planned = [action({ id: OTHER, thread: " advent AT home " })];
  assert.match(check(action(), { planned })!, /already planned about Advent at home/);
  assert.equal(check(action({ day: "2026-12-09" }), { planned }), null);
  assert.equal(check(action({ follows: { actionId: OTHER, answer: "I'll try it" } }), { planned }), null);
});

test("3. at most eight notifications a day", () => {
  const planned = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => action({ id: `2222222${n}-2222-4222-8222-222222222222`, thread: `matter ${n}` }));
  assert.match(check(action(), { planned })!, /already has 8 notifications/);
  assert.equal(check(action({ push: null }), { planned }), null);
  assert.equal(check(action(), { planned: planned.slice(0, 7) }), null);
});

test("4. no push in quiet hours unless near one of their own send times", () => {
  assert.match(check(action({ time: "22:00" }))!, /quiet hours/);
  assert.match(check(action({ time: "06:30" }))!, /quiet hours/);
  assert.equal(check(action({ time: "22:00", push: null })), null);
  assert.equal(check(action({ time: "06:30" }), { sendClocks: [6 * 60 + 15] }), null);
  assert.equal(check(action({ time: "07:00" })), null);
});

test("5. every address comes from a source the run saw", () => {
  const withLink = action({ opening: [{ kind: "text", text: "Sign up at https://example.org/serve/winter." }] });
  assert.match(check(withLink)!, /https:\/\/example.org\/serve\/winter does not appear/);
  assert.equal(check(withLink, { sources: new Set(["https://example.org/serve/winter"]) }), null);
});

test("7. nothing on the lock screen or Home that terms.ts forbids there", () => {
  assert.match(check(action({ push: { title: "Thinking of you", body: "Grief at Christmas is hard." } }))!, /heavy or private/);
  assert.match(check(action({ card: { title: "Don't break your streak", body: "Keep going.", chips: [] } }))!, /pressure or a streak/);
  assert.match(check(action({ push: { title: "Tonight — a reading", body: "Ready for supper." } }))!, /dash/);
  assert.match(check(action({ card: { title: "For your table", body: "Ready.", chips: [{ source: "goal", text: "Grief" }] } }))!, /heavy or private/);
});

const args = (over: Partial<SendActionArgs> = {}): SendActionArgs => ({
  idea: "3: a reading for the table",
  thread: "Advent at home",
  day: "2026-12-08",
  time: "18:00",
  follows: null,
  surface: "conversation",
  target_goal: null,
  push: { title: "For your table tonight", body: "A reading and a prayer." },
  matters: 3,
  timed: true,
  card: null,
  opening: [
    { kind: "text", text: "Here is what I put together.", block: null },
    { kind: "block", text: null, block: "b1" },
  ],
  choices: ["I'll try it"],
  plan: { after: "Ask next day.", until: "2026-12-12", guess: "", learns: "", why: "why" },
  activity: null,
  ...over,
});
const block = { id: "block-1", kind: "prayer_card", v: 1, text: "Lord, be at our table.", fallback_text: "A prayer." } as any;
const base = { id: ID, runId: "run-1", now: new Date("2026-12-07T10:00:00Z"), blocks: new Map([["b1", block]]), knownIds: [OTHER], townSet: [] as unknown[] };

test("6. an opening's cards are only those show_block made and checked", () => {
  const built = buildAction(args(), base);
  assert.ok("action" in built);
  assert.deepEqual(built.action.opening[1], { kind: "block", block });
  const refused = buildAction(args({ opening: [{ kind: "block", text: null, block: "b9" }] }), base);
  assert.ok("refusal" in refused && /not a card you made with show_block/.test(refused.refusal));
});

test("an action follows on by a known id or its first 8 characters", () => {
  const built = buildAction(args({ follows: { actionId: OTHER.slice(0, 8), answer: "Not yet" } }), base);
  assert.ok("action" in built && built.action.follows?.actionId === OTHER);
  const refused = buildAction(args({ follows: { actionId: "deadbeef", answer: "x" } }), base);
  assert.ok("refusal" in refused);
});

test("the opening is limited to 6,000 characters of text", () => {
  const refused = buildAction(args({ opening: [{ kind: "text", text: "a".repeat(6001), block: null }] }), base);
  assert.ok("refusal" in refused && /6000 characters/.test(refused.refusal));
});

test("a thread action targets a goal or the general conversation; activity surfaces need the activity built for them", () => {
  const goal = buildAction(args({ surface: "thread", target_goal: "goal-1" }), base);
  assert.ok("action" in goal && JSON.stringify(goal.action.target) === '{"goalId":"goal-1"}');
  const general = buildAction(args({ surface: "thread" }), base);
  assert.ok("action" in general && JSON.stringify(general.action.target) === '{"general":true}');
  assert.ok("refusal" in buildAction(args({ surface: "reading" }), base));
  const activity = { id: "g1:reading:2026-12-08", goalId: "g1", type: "reading" as const, status: "posted" as const, scheduledFor: "2026-12-08", expiresAt: "2026-12-09T05:00:00.000Z" };
  const reading = buildAction(args({ surface: "reading", activity: "{}" }), { ...base, activity });
  assert.ok("action" in reading, JSON.stringify(reading));
  assert.equal(reading.action.thread, "reading:g1", "a reading's thread is its goal's reading thread");
});

test("a pick from the town's set takes the town's content with the agent's day, time and own line first", () => {
  const item = {
    surface: "conversation",
    push: { title: "Carols on the green", body: "Saturday at four, free." },
    card: { title: "Carols on the green", body: "An evening of carols.", chips: [] },
    opening: [{ kind: "text", text: "The town is singing carols on Saturday." }],
    choices: ["We'll go", "Not for me"],
    plan: { after: "Ask after.", until: "2026-12-13", learns: "", why: "town" },
    idea: "carols",
    thread: "carols",
  };
  const built = buildAction(args({ town: 0, opening: [{ kind: "text", text: "Your boys would love this.", block: null }], push: null }), { ...base, townSet: [item] });
  assert.ok("action" in built, JSON.stringify(built));
  assert.equal(built.action.day, "2026-12-08");
  assert.equal(built.action.push?.title, "Carols on the green");
  assert.deepEqual(built.action.opening.map((s) => (s.kind === "text" ? s.text : "")), ["Your boys would love this.", "The town is singing carols on Saturday."]);
  assert.ok("refusal" in buildAction(args({ town: 3 }), { ...base, townSet: [item] }));
});

test("the first moment a notification may go: a minute from now, or when quiet hours end", () => {
  const quiet = { start: "21:30", end: "07:00" };
  assert.deepEqual(soonest("2026-12-07", 10 * 60, quiet), { day: "2026-12-07", time: "10:01" });
  assert.deepEqual(soonest("2026-12-07", 5 * 60 + 10, quiet), { day: "2026-12-07", time: "07:00" }, "before morning: today, when quiet hours end");
  assert.deepEqual(soonest("2026-12-07", 22 * 60, quiet), { day: "2026-12-08", time: "07:00" }, "at night: tomorrow morning");
  assert.deepEqual(soonest("2026-12-07", 23 * 60 + 59, { start: "00:00", end: "00:00" }), { day: "2026-12-08", time: "00:00" }, "no quiet hours, over midnight");
});

test("a Home card fits 148 pt: a title of 60 characters and a one-sentence reason of 80", () => {
  const card = (title: string, body: string) => ({ title, body, chips: [] });
  assert.equal(cardRefusal("conversation", card("Wednesday morning prayer at Grace Community", "You asked for help praying more. They meet at 7, before work, in the chapel.")), null);
  assert.equal(cardRefusal("conversation", null), null);
  assert.match(cardRefusal("conversation", card("x".repeat(61), "Why."))!, /title is 61 characters/);
  assert.match(cardRefusal("conversation", card("A title", "y".repeat(81)))!, /body is 81 characters/);
});

test("a thread post needs a Home card: its question and why", () => {
  assert.match(cardRefusal("thread", null)!, /question you ask there/);
  assert.equal(cardRefusal("thread", { title: "How did last night's prayer go?", body: "You said evenings are when you pray best.", chips: [] }), null);
  assert.equal(cardRefusal("reading", null), null);
});
