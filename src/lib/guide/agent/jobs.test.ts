// The old heartbeat's jobs done through actions (heartbeat-agent-plan.md §12): reading lead-ins and
// notes written days ahead from the known schedule, check-ins and other activities, a glad word and a
// look back when something is finished, and a church item raised for a goal. A fake model, a fake card
// resolver and invented people only. Importing the card code opens the KV client, closed after.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import type { GuideAction } from "./action";
import type { ModelCall } from "./model";
import { comingReadings, comingUpSection, planGoals, planOf, readingsOn } from "./schedule";
import { runGuideSession, type SessionInput } from "./session";

after(() => getKVClient().disconnect?.());

const NOW = new Date("2026-12-07T15:00:00Z"); // Monday, 10:00 in New York
const rec = (collection: string, id: string, value: unknown): SharedRecord => ({ collection, id, value, updatedAt: NOW });
const GOALS = planGoals([
  rec("goal", "goal-john-00000001", { title: "Read John", shape: "finish", status: "active", schedule: { books: ["JHN"], startDate: "2026-12-01", chaptersPerDay: 1 } }),
  rec("goal", "goal-pray-00000002", { title: "Pray each morning", shape: "practice", status: "active" }),
  rec("goal", "goal-hidden-0000003", { title: "Private", shape: "grow", status: "active", deviceOnly: true }),
]);

const call = (name: string, args: unknown, id = name): any => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
const say = (text: string): any => ({ type: "message", content: [{ type: "output_text", text }] });

/** Sends each round's calls and keeps what each tool answered. */
function scripted(rounds: any[][]): { model: ModelCall; answers: string[]; inputs: string[] } {
  const answers: string[] = [];
  const inputs: string[] = [];
  let i = 0;
  return {
    answers,
    inputs,
    model: async (body: any) => {
      if (i === 0) inputs.push(typeof body.input[0].content === "string" ? body.input[0].content : body.input[0].content[0].text);
      for (const item of body.input) if (item.type === "function_call_output" && !answers.includes(item.output)) answers.push(item.output);
      return { output: rounds[i++] ?? [say("Done.")] };
    },
  };
}

const LEAD_IN = (n: number) =>
  `John ${n} keeps the feast in view. Read for what Jesus says about who he is, and stop at the line that holds you. You marked his words about light, and this chapter carries them on.`;

const reading = (day: string, ref: string, over: Record<string, unknown> = {}) => ({
  idea: "daily reading",
  thread: "anything",
  day,
  time: "06:30",
  follows: null,
  surface: "reading",
  target_goal: null,
  push: null,
  matters: 3,
  timed: true,
  card: null,
  opening: [{ kind: "text", text: LEAD_IN(Number(ref.split(":")[1])), block: null }],
  choices: [],
  plan: { after: "a", until: day, guess: "", learns: "", why: "w" },
  activity: JSON.stringify({ type: "reading", goal_id: "goal-john-00000001", payload: { ref, focus: "Who Jesus says he is.", notes: [{ ref_key: `${ref}:12`, kind: "look_for", text: "Light again." }, { ref_key: "MAT:1:1", kind: "context", text: "Outside the reading." }] } }),
  ...over,
});

const conversation = (over: Record<string, unknown> = {}) => ({
  idea: "1",
  thread: "Read John",
  day: "2026-12-08",
  time: "08:00",
  follows: null,
  surface: "conversation",
  target_goal: null,
  push: { title: "Something for this week", body: "I put a few thoughts together." },
  matters: 3,
  timed: true,
  card: { title: "A few thoughts", body: "Something I put together for you.", chips: [] },
  opening: [{ kind: "text", text: "### Why now\n\nYou wrote about the light.", block: null }],
  choices: ["Thanks"],
  plan: { after: "a", until: "2026-12-10", guess: "", learns: "", why: "w" },
  activity: null,
  ...over,
});

const session = (model: ModelCall, over: Partial<SessionInput> = {}): SessionInput => ({
  kind: "actions",
  runId: "run-12345678",
  now: NOW,
  model: "m",
  instructions: "act",
  first: "Today is Monday 7 December 2026, 10:00 in the morning. The person's first name is Ruth.",
  standing: [],
  entries: [{ id: "note:aa11bb22", line: '[note:aa11bb22] 4 Dec, on John 3:16: "So loved."' }],
  around: [{ id: "church:info", line: "[church:info] Their church is Grace Chapel. Its prayer breakfast: https://gracechapel.example/breakfast" }],
  seen: new Set(),
  files: { "ideas.md": "1. Something." },
  planned: [],
  townSet: [],
  timezone: "America/New_York",
  quiet: { start: "21:30", end: "07:00" },
  sendTimes: [],
  searches: 0,
  callModel: model,
  resolveBlock: async (json, blockId) => ({ ok: true, block: { id: blockId, ...JSON.parse(json) } as any }),
  goals: GOALS,
  passagesRead: ["JHN:6"],
  resolveCard: async (json, kind, blockId) => ({ ok: true, block: { id: blockId, ...JSON.parse(json), kind } as any }),
  newId: (() => {
    let n = 0;
    return () => `55555555-5555-4555-8555-${String(n++).padStart(12, "0")}`;
  })(),
  ...over,
});

test("a goal's schedule gives each day's reading; device-only and inactive goals are left out", () => {
  assert.deepEqual(GOALS.map((g) => g.id), ["goal-john-00000001", "goal-pray-00000002"]);
  const plan = GOALS[0].plan!;
  assert.deepEqual(readingsOn(plan, "2026-12-07"), ["JHN:7"]);
  assert.deepEqual(readingsOn(plan, "2026-11-30"), []);
  // Two chapters a day, joined; a finish date sets the pace when none is kept.
  assert.deepEqual(readingsOn(planOf({ schedule: { books: ["JHN"], startDate: "2026-12-01", chaptersPerDay: 2 } })!, "2026-12-02"), ["JHN:3-4"]);
  assert.equal(planOf({ schedule: { books: ["MRK"], startDate: "2026-12-01", endDate: "2026-12-08" } })!.pace, 2);
  // A week of Paul's letters, a book a week.
  const weekly = planOf({ schedule: { books: ["GAL", "EPH"], unit: "book", period: "week", perPeriod: 1, startDate: "2026-12-01" } })!;
  assert.deepEqual(readingsOn(weekly, "2026-12-09"), ["EPH:1-6"]);
});

test("COMING UP shows seven days, the end of a book, and which days already have a lead-in", () => {
  const planned = [{ surface: "reading", day: "2026-12-08", activity: { type: "reading", goalId: "goal-john-00000001" } } as unknown as GuideAction];
  const coming = comingReadings(GOALS, planned, "2026-12-07");
  assert.deepEqual(coming.map((c) => c.day), ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
  assert.deepEqual(coming.map((c) => c.leadIn), [false, true, false, false, false, false, false]);
  const end = comingReadings(GOALS, [], "2026-12-21");
  assert.deepEqual(end[0], { goalId: "goal-john-00000001", day: "2026-12-21", refs: ["JHN:21"], leadIn: false, ends: ["the end of John", "the last reading of this goal"] });
  const text = comingUpSection(GOALS, coming);
  assert.match(text, /Tue 2026-12-08: John 8 \(JHN:8\)\. Lead-in planned\./);
  assert.match(text, /Mon 2026-12-07: John 7 \(JHN:7\)\. No lead-in yet\./);
});

test("one run writes several days of lead-ins and notes; they have their own thread and do not block other actions on the goal", async () => {
  const { model, answers, inputs } = scripted([
    [
      call("send_action", reading("2026-12-07", "JHN:7"), "r1"),
      call("send_action", reading("2026-12-08", "JHN:8"), "r2"),
      call("send_action", reading("2026-12-09", "JHN:9"), "r3"),
      call("send_action", conversation(), "c1"),
      call("send_action", reading("2026-12-08", "JHN:8"), "r4"),
    ],
    [say("Done.")],
  ]);
  const result = await runGuideSession(session(model));
  assert.match(inputs[0], /# COMING UP/);
  assert.deepEqual(answers.slice(0, 4).map((a) => a.slice(0, 5)), ["Sent.", "Sent.", "Sent.", "Sent."]);
  assert.match(answers[4], /lead-in for this goal's reading on 2026-12-08 is already planned/);
  const readings = result.actions.filter((a) => a.surface === "reading");
  assert.deepEqual(readings.map((a) => a.thread), Array(3).fill("reading:goal-john-00000001"));
  const a = readings[1].activity!;
  assert.equal(a.id, "goal-john-00000001:reading:2026-12-08");
  assert.equal(a.status, "posted");
  assert.equal(a.scheduledFor, "2026-12-08");
  assert.equal(a.scheduledTime, "06:30");
  assert.equal(a.postedAt, "2026-12-08T11:30:00.000Z");
  assert.equal(a.message, LEAD_IN(8));
  const card = a.card as any;
  assert.equal(card.kind, "reading_card");
  assert.equal(card.activityId, a.id);
  assert.deepEqual(card.notes.map((n: any) => n.ref_key), ["JHN:8:12"], "a note outside the reading is left out");
});

test("a lead-in is held to the old limits and the schedule", async () => {
  const long = `${LEAD_IN(7)} ${"More words to read slowly. ".repeat(20)}`;
  const { model, answers } = scripted([
    [
      call("send_action", reading("2026-12-07", "JHN:7", { opening: [{ kind: "text", text: long, block: null }] }), "a"),
      call("send_action", reading("2026-12-07", "JHN:12"), "b"),
      call("send_action", reading("2026-12-07", "JHN:7", { opening: [{ kind: "text", text: "You haven't kept up. Read John 7.", block: null }] }), "c"),
      call("send_action", reading("2026-12-07", "JHN:7", { surface: "today" }), "d"),
    ],
    [say("Done.")],
  ]);
  const result = await runGuideSession(session(model));
  assert.equal(result.actions.length, 0);
  assert.match(answers[0], /at most 600 characters and 6 sentences/);
  assert.match(answers[1], /not on their schedule for that day \(JHN:7\)/);
  assert.match(answers[2], /pressure or a streak/);
  assert.match(answers[3], /surface "reading" carries only a reading/);
});

test("check-ins, reflections, prayers, verses to carry and steps toward a person go out as activities", async () => {
  const today = (type: string, payload: object, text: string, surface = "today", goal = "goal-pray-00000002") =>
    conversation({ surface, thread: type, push: null, card: null, opening: [{ kind: "text", text, block: null }], activity: JSON.stringify({ type, goal_id: goal, payload }) });
  const { model, answers } = scripted([
    [
      call("send_action", today("check_in", { options: ["Going well", "It has been hard"] }, "How are the mornings going?"), "a"),
      call("send_action", today("prayer", { body: "Lord, meet me in the quiet before the day begins. Amen." }, "A prayer for tomorrow morning.", "suggestion"), "b"),
      call("send_action", today("memorize", { ref: "PSA:5:3" }, "A verse for the mornings."), "c"),
      call("send_action", today("people", {}, "You need to tell a friend about it."), "d"),
      call("send_action", today("reflection", { prompt: "What did the light mean to you in John 7?" }, "One question to write on.", "today", "goal-john-00000001"), "e"),
    ],
    [say("Done.")],
  ]);
  const result = await runGuideSession(session(model));
  assert.deepEqual(result.actions.map((a) => a.activity?.type), ["check_in", "prayer", "memorize"]);
  assert.equal((result.actions[0].activity!.card as any).kind, "quick_replies");
  assert.equal(result.actions[2].activity!.note, "verse:PSA:5:3");
  assert.match(answers[3], /A people is not for a goal of this kind \(practice\)/);
  assert.match(answers[4], /A reflection is not for a goal of this kind \(finish\)\. It serves learn, grow/);
});

test("a glad word and a look back go out as a conversation made from their notes; a milestone card is refused with the way to do it", async () => {
  const lookBack = conversation({
    idea: "Mark the end of John",
    day: "2026-12-21",
    opening: [
      { kind: "text", text: "### You finished John\n\nYou started on 1 December. On John 3:16 you wrote \"So loved.\"", block: null },
      { kind: "block", text: null, block: "b1" },
    ],
  });
  const { model, answers } = scripted([
    [call("show_block", { kind: "timeline", title: "Your way through John", events: [] }, "s")],
    [call("send_action", lookBack, "a"), call("send_action", conversation({ day: "2026-12-22", surface: "today", activity: JSON.stringify({ type: "milestone", goal_id: "goal-john-00000001", payload: { completionId: "x" } }) }), "b")],
    [say("Done.")],
  ]);
  const result = await runGuideSession(session(model));
  assert.equal(result.actions.length, 1);
  assert.equal(result.actions[0].opening[1].kind, "block");
  assert.match(answers[2], /Mark what they finished in a conversation/);
});

test("a church item raised for a goal goes in that goal's thread with its listed source; an address from nowhere is refused", async () => {
  const church = (url: string, day = "2026-12-08") =>
    conversation({ day, surface: "thread", target_goal: "goal-pray-00000002", thread: "praying with others", opening: [{ kind: "text", text: `Grace Chapel lists a prayer breakfast: ${url}`, block: null }] });
  const { model, answers } = scripted([[call("send_action", church("https://gracechapel.example/breakfast"), "a"), call("send_action", church("https://made-up.example/x", "2026-12-09"), "b")], [say("Done.")]]);
  const result = await runGuideSession(session(model));
  assert.equal(result.actions.length, 1);
  assert.deepEqual(result.actions[0].target, { goalId: "goal-pray-00000002" });
  assert.match(answers[1], /does not appear in any entry/);
});

test("once it has chosen before, the actions step is given what is new, what its strongest ideas cite and their signals, not every entry", async () => {
  const entries = Array.from({ length: 60 }, (_, i) => ({ id: `note:n${String(i).padStart(7, "0")}`, line: `[note:n${String(i).padStart(7, "0")}] ${"An invented note about the week, a sentence or two long. ".repeat(3)}` }));
  entries.push({ id: "answer:abcd1234", line: '[answer:abcd1234] They chose "I\'ll try it".' });
  const ideas = "## Strongest\n\n1. **Opportunity:** [note:n0000003] **Idea:** x **Plan:** 2026-12-09\n\n## For breadth\n\n13. **Opportunity:** [note:n0000040]";
  const inputOf = async (seen: Set<string>) => {
    const { model, inputs } = scripted([[say("Done.")]]);
    await runGuideSession(session(model, { entries, files: { "ideas.md": ideas }, seen }));
    return inputs[0];
  };
  const everything = await inputOf(new Set());
  const cut = await inputOf(new Set([...entries.slice(0, 59).map((e) => e.id), "answer:abcd1234", "church:info"]));
  assert.match(cut, /# NEW SINCE YOU LAST CHOSE\n\n\[note:n0000059\]/);
  assert.match(cut, /# WHAT YOUR STRONGEST IDEAS REST ON\n\n\[note:n0000003\]/);
  assert.match(cut, /# THEIR ANSWERS, AND WHAT IS STILL UNANSWERED\n\n\[answer:abcd1234\]/);
  assert.ok(!cut.includes("[note:n0000040] An invented") && !cut.includes("[note:n0000010] An invented"), "older entries cited only for breadth, or not at all, are left out");
  assert.match(everything, /\[note:n0000010\]/);
  console.log(`actions input on 61 invented entries: ${everything.length} characters with every entry, ${cut.length} cut`);
  assert.ok(cut.length < everything.length / 2);
});

/** A model that answers from a script and keeps every request. */
function recorded(rounds: any[][]) {
  const requests: any[] = [];
  const model: ModelCall = async (body: any) => (requests.push(JSON.parse(JSON.stringify(body))), { output: rounds[requests.length - 1] ?? [say("Done.")] });
  const nudges = () => requests.at(-1).input.filter((item: any) => item.role === "user").slice(1).map((item: any) => item.content as string);
  return { model, requests, nudges };
}

test("an actions step that would end with near readings lacking lead-ins is told which, and sends them", async () => {
  const days = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
  const { model, requests, nudges } = recorded([
    [say("Done.")],
    days.map((day, i) => call("send_action", reading(day, `JHN:${7 + i}`), `r${i}`)),
    [say("Done.")],
  ]);
  const result = await runGuideSession(session(model));
  assert.equal(nudges().length, 1);
  assert.match(nudges()[0], /^Before you finish: these readings still have no lead-in\./);
  for (const [i, day] of days.entries()) assert.ok(nudges()[0].includes(`- The goal "Read John" (goal_id goal-john-00000001), ${day}: JHN:${7 + i}`));
  assert.ok(!nudges()[0].includes("2026-12-11"), "only today and the next three days");
  assert.equal(result.actions.filter((a) => a.surface === "reading").length, 4);
  assert.equal(result.counts.leadInsMissing, 0);
  for (let i = 1; i < requests.length; i++) assert.deepEqual(requests[i].input.slice(0, requests[i - 1].input.length), requests[i - 1].input, "the nudge only appends");
});

test("a model that keeps skipping lead-ins is told twice, then the step ends with the number missing", async () => {
  const { model, requests, nudges } = recorded([]);
  const result = await runGuideSession(session(model));
  assert.equal(requests.length, 3);
  assert.equal(nudges().length, 2);
  assert.equal(result.counts.leadInsMissing, 4);
  assert.equal(result.counts.rounds, 3);
});

test("a stored lead-in counts; nothing missing, or a heartbeat, is not told", async () => {
  const stored = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"].map(
    (day) => ({ id: `s-${day}`, day, time: "06:30", thread: "reading:goal-john-00000001", idea: "r", push: null, surface: "reading", activity: { type: "reading", goalId: "goal-john-00000001" } }) as unknown as GuideAction
  );
  const planned = recorded([]);
  assert.equal((await runGuideSession(session(planned.model, { planned: stored }))).counts.leadInsMissing, 0);
  assert.equal(planned.requests.length, 1);
  const beat = recorded([]);
  await runGuideSession(session(beat.model, { kind: "heartbeat" }));
  assert.equal(beat.requests.length, 1);
});
