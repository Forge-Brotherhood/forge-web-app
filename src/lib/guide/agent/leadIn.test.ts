// The reading lead-in as its own small model call: one call per reading still without a lead-in, a
// refusal fed back once, and the same action the actions step makes from the same arguments. A fake
// model, a fake card resolver and invented people only. Importing the card code opens the KV client,
// closed after.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import { GUIDE_SOUL } from "@/lib/guide/soul";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import type { GuideAction } from "./action";
import { REASONING_EFFORT, costCents } from "./config";
import { writeLeadIns } from "./leadIn";
import type { ModelCall } from "./model";
import { guidePrompt } from "./prompts";
import { planGoals } from "./schedule";
import { runGuideSession, type SessionInput } from "./session";

after(() => getKVClient().disconnect?.());

const NOW = new Date("2026-12-07T15:00:00Z"); // Monday, 10:00 in New York
const GOALS = planGoals([
  { collection: "goal", id: "goal-john-00000001", value: { title: "Read John", why: "I want to know who Jesus is.", shape: "finish", status: "active", schedule: { books: ["JHN"], startDate: "2026-12-01", chaptersPerDay: 1 } }, updatedAt: NOW } as SharedRecord,
]);

const call = (args: unknown, id = "c"): any => ({ type: "function_call", name: "send_action", call_id: id, arguments: JSON.stringify(args) });
const say = (text: string): any => ({ type: "message", content: [{ type: "output_text", text }] });

const LEAD_IN = "This chapter keeps the feast in view. Read for what Jesus says about who he is, and stop at the line that holds you. You marked his words about light, and this chapter carries them on.";
const reading = (day: string, ref: string, over: Record<string, unknown> = {}) => ({
  idea: "daily reading",
  thread: "reading",
  day,
  time: "06:30",
  follows: null,
  surface: "reading",
  target_goal: null,
  push: null,
  matters: 2,
  timed: true,
  card: null,
  opening: [{ kind: "text", text: LEAD_IN, block: null }],
  choices: [],
  plan: { after: "", until: day, guess: "", learns: "", why: "w [note:aa11bb22]" },
  activity: JSON.stringify({ type: "reading", goal_id: "goal-john-00000001", payload: { ref, focus: "Who Jesus says he is.", notes: [{ ref_key: `${ref}:12`, kind: "look_for", text: "Light again." }] } }),
  ...over,
});

/** Answers each request with the next output, keeps the requests, and reports 100 in, 20 cached, 50 out. */
function scripted(outputs: ((body: any) => any[])[]): { model: ModelCall; requests: any[] } {
  const requests: any[] = [];
  return {
    requests,
    model: async (body) => {
      requests.push(JSON.parse(JSON.stringify(body)));
      const next = outputs[requests.length - 1];
      return { output: next ? next(body) : [say("?")], usage: { input_tokens: 100, output_tokens: 50, input_tokens_details: { cached_tokens: 20 } } };
    },
  };
}
/** The reading the request asks for, from its input. */
const askedFor = (body: any) => {
  const text = JSON.stringify(body.input);
  const m = text.match(/Write the lead-in for (\d{4}-\d{2}-\d{2}): (JHN:\d+)/);
  return { day: m![1], ref: m![2] };
};
const answers = (n: number) => Array.from({ length: n }, () => (body: any) => [call(reading(askedFor(body).day, askedFor(body).ref))]);

const ids = () => {
  let n = 0;
  return () => `55555555-5555-4555-8555-${String(n++).padStart(12, "0")}`;
};

const ENTRIES = [
  { id: "note:aa11bb22", line: '[note:aa11bb22] 4 Dec, on John 3:16: "So loved."' },
  { id: "highlight:cc33dd44", line: "[highlight:cc33dd44] 5 Dec, highlighted John 6:35." },
  { id: "reading:JHN.6.1205", line: "[reading:JHN.6.1205] 5 Dec, 7:00 am, read John 6, 8 minutes." },
  { id: "journal:ee55ff66", line: '[journal:ee55ff66] 5 Dec, titled "Work": "Tomas has an interview Friday."' },
  { id: "note:gg77hh88", line: '[note:gg77hh88] 5 Dec, on Psalm 23:1: "Shepherd."' },
];

const input = (model: ModelCall, over: Partial<Parameters<typeof writeLeadIns>[0]> = {}): Parameters<typeof writeLeadIns>[0] => ({
  runId: "run-12345678",
  now: NOW,
  model: "gpt-5.5",
  instructions: "write the lead-in",
  first: "Today is Monday 7 December 2026, 10:00 in the morning. The person's first name is Ruth.",
  standing: ["[preferences:me] Reads in the morning."],
  entries: ENTRIES,
  files: { "who.md": "Ruth reads early.", "direction.md": "Toward trust.", "ideas.md": "1. SECRET IDEA", "tries.md": "SECRET TRIES" },
  planned: [],
  goals: GOALS,
  passagesRead: ["JHN:6"],
  timezone: "America/New_York",
  quiet: { start: "21:30", end: "07:00" },
  sendTimes: [],
  callModel: model,
  resolveCard: async (json, kind, blockId) => ({ ok: true, block: { id: blockId, ...JSON.parse(json), kind } as any }),
  newId: ids(),
  days: 3,
  ...over,
});

test("the lead-in prompt is the soul, then its own rules, and says it is not a conversation", () => {
  const prompt = guidePrompt("lead_in");
  assert.ok(prompt.startsWith(GUIDE_SOUL.trim()));
  assert.match(prompt, /THIS IS NOT A CONVERSATION/);
  assert.match(prompt, /600 characters and six sentences/);
});

test("one forced send_action call per reading without a lead-in; none for a day that has one", async () => {
  const planned = [{ id: "x", surface: "reading", day: "2026-12-08", thread: "reading:goal-john-00000001", push: null, activity: { type: "reading", goalId: "goal-john-00000001" } } as unknown as GuideAction];
  const { model, requests } = scripted(answers(2));
  const result = await writeLeadIns(input(model, { planned }));
  assert.equal(requests.length, 2);
  assert.deepEqual(result.actions.map((a) => a.day), ["2026-12-07", "2026-12-09"]);
  assert.deepEqual(result.actions.map((a) => a.activity?.goalId), ["goal-john-00000001", "goal-john-00000001"]);
  const body = requests[0];
  assert.deepEqual(body.tool_choice, { type: "function", name: "send_action" });
  assert.deepEqual(body.tools.map((t: any) => t.name), ["send_action"]);
  assert.equal(body.reasoning.effort, REASONING_EFFORT);
  assert.equal(result.counts.leadInsMissing, 0);
});

test("no call at all when every reading already has its lead-in", async () => {
  const planned = ["2026-12-07", "2026-12-08", "2026-12-09"].map((day) => ({ id: day, surface: "reading", day, thread: "reading:goal-john-00000001", push: null, activity: { type: "reading", goalId: "goal-john-00000001" } }) as unknown as GuideAction);
  const { model, requests } = scripted([]);
  const result = await writeLeadIns(input(model, { planned }));
  assert.equal(requests.length, 0);
  assert.deepEqual(result.actions, []);
  assert.deepEqual([result.counts.rounds, result.counts.costCents, result.counts.leadInsMissing], [0, 0, 0]);
});

test("a refused answer is fed back once; refused again, the reading is counted missing", async () => {
  const dashed = (body: any) => [call(reading(askedFor(body).day, askedFor(body).ref, { opening: [{ kind: "text", text: "Read it slowly — and stay.", block: null }] }), "bad")];
  const { model, requests } = scripted([dashed, dashed]);
  const result = await writeLeadIns(input(model, { days: 1 }));
  assert.equal(requests.length, 2);
  const fedBack = requests[1].input.at(-1);
  assert.equal(fedBack.type, "function_call_output");
  assert.equal(fedBack.call_id, "bad");
  assert.match(fedBack.output, /^Not sent\..*dash/);
  assert.deepEqual(result.actions, []);
  assert.deepEqual([result.counts.leadInsMissing, result.counts.actionsRefused, result.counts.actionsSaved, result.counts.rounds], [1, 2, 0, 2]);
});

test("a refused answer fixed on the second try is kept", async () => {
  const { model, requests } = scripted([(body) => [call(reading(askedFor(body).day, askedFor(body).ref, { day: "2026-11-01", activity: "not json" }))], ...answers(1)]);
  const result = await writeLeadIns(input(model, { days: 1 }));
  assert.equal(requests.length, 2);
  assert.equal(result.actions.length, 1);
  assert.deepEqual([result.counts.leadInsMissing, result.counts.actionsRefused, result.counts.actionsSaved], [0, 1, 1]);
});

test("the action is the one the actions step makes from the same arguments: surface reading, no push, no card, the goal's thread, the day", async () => {
  const args = reading("2026-12-07", "JHN:7");
  const { model } = scripted([() => [call(args)]]);
  const ours = await writeLeadIns(input(model, { days: 1 }));
  const theirs = await runGuideSession({
    kind: "actions",
    runId: "run-12345678",
    now: NOW,
    model: "gpt-5.5",
    instructions: "act",
    first: "",
    standing: [],
    entries: ENTRIES,
    around: [],
    seen: new Set(),
    files: {},
    planned: [],
    townSet: [],
    timezone: "America/New_York",
    quiet: { start: "21:30", end: "07:00" },
    sendTimes: [],
    searches: 0,
    callModel: scripted([() => [call(args)], () => [say("Done.")]]).model,
    resolveBlock: async () => ({ ok: false, reason: "no" }),
    goals: GOALS,
    passagesRead: ["JHN:6"],
    resolveCard: input(model).resolveCard,
    newId: ids(),
  } satisfies SessionInput);
  assert.equal(ours.actions.length, 1);
  assert.deepEqual(ours.actions[0], theirs.actions[0]);
  const a = ours.actions[0];
  assert.deepEqual([a.surface, a.push, a.card, a.thread, a.day, a.activity?.scheduledFor], ["reading", null, null, "reading:goal-john-00000001", "2026-12-07", "2026-12-07"]);
});

test("a reading keeps its notification and card only when nothing else that day has a notification, and a lead-in for another goal or day is refused", async () => {
  const push = { title: "Today", body: "Your reading." };
  const card = { title: "t", body: "b", chips: [] };
  const withPush = (body: any) => [call(reading(askedFor(body).day, askedFor(body).ref, { time: "11:00", push, card }))];
  const alone = await writeLeadIns(input(scripted([withPush]).model, { days: 1 }));
  assert.deepEqual([alone.actions[0].push, alone.actions[0].card, alone.actions[0].day, alone.actions[0].time], [push, card, "2026-12-07", "11:00"], "it keeps its day and time");
  const other = (day: string, withNotification: boolean) => ({ id: `other-${day}`, surface: "conversation", day, time: "18:00", thread: "work", idea: "a talk", push: withNotification ? push : null, activity: null }) as unknown as GuideAction;
  const quietDay = await writeLeadIns(input(scripted([withPush]).model, { days: 1, planned: [other("2026-12-07", false), other("2026-12-08", true)] }));
  assert.deepEqual([quietDay.actions[0].push, quietDay.actions[0].card], [push, card], "another action that day without a notification, or one on another day, leaves it");
  const busy = await writeLeadIns(input(scripted([withPush]).model, { days: 1, planned: [other("2026-12-07", true)] }));
  assert.deepEqual([busy.actions[0].push, busy.actions[0].card], [null, null]);
  // Its notification is checked as the actions step checks one: not in quiet hours, not already past.
  const early = (body: any) => [call(reading(askedFor(body).day, askedFor(body).ref, { time: "06:30", push, card }))];
  const { model: earlyModel, requests: earlyRequests } = scripted([early, early]);
  assert.equal((await writeLeadIns(input(earlyModel, { days: 1 }))).actions.length, 0);
  assert.match(earlyRequests[1].input.at(-1).output, /^Not sent\./);
  const wrongDay = (body: any) => [call(reading("2026-12-08", "JHN:8"))];
  const { model, requests } = scripted([wrongDay, wrongDay]);
  const refused = await writeLeadIns(input(model, { days: 1 }));
  assert.equal(refused.actions.length, 0);
  assert.match(requests[1].input.at(-1).output, /^Not sent\..*2026-12-07/);
});

test("the request shows what is already planned on that reading's day, as the actions step is shown it", async () => {
  const other = (day: string) => ({ id: `abcdef12-${day}`, surface: "conversation", day, time: "18:00", thread: "work", idea: "a talk", push: { title: "t", body: "b" }, activity: null }) as unknown as GuideAction;
  const { model, requests } = scripted(answers(2));
  await writeLeadIns(input(model, { days: 2, planned: [other("2026-12-07")] }));
  const [first, second] = requests.map((r) => JSON.stringify(r.input));
  assert.match(first, /# ALREADY PLANNED THAT DAY\\n\\n- 2026-12-07 18:00, work: a talk \(with a notification\) \[id abcdef12\]/);
  assert.doesNotMatch(second, /a talk/);
  assert.match(second, /# ALREADY PLANNED THAT DAY\\n\\nNothing\./);
});

test("the request holds who.md and direction.md and nothing else from the folder, and only the entries on that book", async () => {
  const { model, requests } = scripted(answers(1));
  await writeLeadIns(input(model, { days: 1 }));
  const sent = JSON.stringify(requests[0].input);
  assert.match(sent, /Ruth reads early/);
  assert.match(sent, /Toward trust/);
  assert.doesNotMatch(sent, /SECRET IDEA|SECRET TRIES/);
  assert.match(sent, /So loved/);
  assert.match(sent, /highlighted John 6:35/);
  assert.match(sent, /read John 6, 8 minutes/);
  assert.doesNotMatch(sent, /Tomas|Shepherd/);
  assert.match(sent, /I want to know who Jesus is/);
  assert.match(sent, /John 7 \(JHN:7\)/);
  assert.match(sent, /Reads in the morning/);
});

test("the counts add up: tokens, rounds, saved, refused, and the cost of those tokens", async () => {
  const dashed = (body: any) => [call(reading(askedFor(body).day, askedFor(body).ref, { opening: [{ kind: "text", text: "Read it — slowly.", block: null }] }))];
  const good = answers(1)[0];
  const { model } = scripted([dashed, good, good]);
  const { counts } = await writeLeadIns(input(model, { days: 2 }));
  assert.deepEqual([counts.rounds, counts.actionsSaved, counts.actionsRefused, counts.leadInsMissing], [3, 2, 1, 0]);
  assert.deepEqual([counts.inputTokens, counts.cachedTokens, counts.outputTokens], [300, 60, 150]);
  assert.equal(counts.costCents, costCents("gpt-5.5", counts, 0));
  assert.deepEqual([counts.searches, counts.filesWritten, counts.entriesNew], [0, 0, 0]);
});
