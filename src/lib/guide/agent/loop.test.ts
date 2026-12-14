// The agent loop with a scripted model, its folder and its search guard (heartbeat-agent-contract.md
// §5, §11). No real model or network. Invented data only. Importing the card code opens the KV
// client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import { MAX_FILE_CHARS, MAX_FILES, costCents } from "./config";
import { newFolder, writeFile } from "./folder";
import { runAgentLoop } from "./loop";
import { GUIDE_SOUL } from "@/lib/guide/soul";
import { GuideModelError, type ModelCall, type ModelResponse } from "./model";
import { guidePrompt } from "./prompts";
import { namesOf, refuseQuery } from "./search";
import { runGuideSession, strongestIdeas, type SessionInput } from "./session";

after(() => getKVClient().disconnect?.());

const call = (name: string, args: unknown, id = name): any => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
const say = (text: string): any => ({ type: "message", content: [{ type: "output_text", text }] });

/** A model that answers from a script, round by round, and keeps every request it was sent. */
function scripted(rounds: any[][]): { model: ModelCall; requests: any[] } {
  const requests: any[] = [];
  return {
    requests,
    model: async (body) => {
      requests.push(JSON.parse(JSON.stringify(body)));
      return { output: rounds[requests.length - 1] ?? [say("Done.")], usage: { input_tokens: 10, output_tokens: 5 } } as ModelResponse;
    },
  };
}

test("the loop runs tools until the model stops, replaying the whole exchange each round", async () => {
  const { model, requests } = scripted([[call("note", { a: 1 })], [say("All done.")]]);
  const seen: unknown[] = [];
  const result = await runAgentLoop({ callModel: model, model: "m", effort: "medium", instructions: "be good", input: "hello", tools: [], handle: async (_name, args) => (seen.push(args), "ok") });
  assert.deepEqual(seen, [{ a: 1 }]);
  assert.equal(result.stopped, "done");
  assert.equal(result.note, "All done.");
  assert.equal(result.rounds, 2);
  assert.deepEqual([result.usage.inputTokens, result.usage.outputTokens], [20, 10]);
  assert.equal(requests[0].include[0], "reasoning.encrypted_content");
  // Round two carries the user's input, the model's call and the tool's answer.
  assert.deepEqual(requests[1].input.map((i: any) => i.type ?? i.role), ["user", "function_call", "function_call_output"]);
  assert.equal(requests[1].input[2].output, "ok");
});

test("every round starts with the same bytes as the one before, under one cache key", async () => {
  const { model, requests } = scripted([[call("note", {})], [call("note", {}, "n2")], [say("Done.")]]);
  await runAgentLoop({ callModel: model, model: "gpt-5.5", effort: "e", instructions: "fixed", input: "the first input", tools: [{ name: "t" }], handle: async () => "ok", cacheKey: "guide-run-1-actions" });
  assert.equal(requests.length, 3);
  for (let i = 1; i < requests.length; i++) {
    const [before, now] = [requests[i - 1], requests[i]];
    assert.equal(now.instructions, before.instructions);
    assert.deepEqual(now.tools, before.tools);
    assert.deepEqual(now.input.slice(0, before.input.length), before.input, "only appends");
  }
  assert.ok(requests.every((r) => r.prompt_cache_key === "guide-run-1-actions"));
  assert.equal(requests[0].input[0].content, "the first input", "no breakpoint on a model that rejects them");
});

test("on a model that takes them, the instructions lead the input and the first input ends a cache breakpoint; cached and reasoning tokens are counted", async () => {
  const requests: any[] = [];
  const model: ModelCall = async (body) => (
    requests.push(body),
    { output: [say("Done.")], usage: { input_tokens: 1000, input_tokens_details: { cached_tokens: 800, cache_write_tokens: 150 }, output_tokens: 50, output_tokens_details: { reasoning_tokens: 30 } } }
  );
  const result = await runAgentLoop({ callModel: model, model: "gpt-6.2-sol", effort: "e", instructions: "be good", input: "first", tools: [], handle: async () => "ok", cacheKey: "guide-run-1-actions" });
  // No cache key there: the instructions are read from the cache whoever's run wrote them.
  assert.equal("prompt_cache_key" in requests[0], false);
  // The instructions lead the input, where they are cached, and are not sent as the `instructions` field.
  assert.deepEqual(requests[0].input[0], { role: "developer", content: [{ type: "input_text", text: "be good", prompt_cache_breakpoint: { mode: "explicit", ttl: "30m" } }] });
  assert.equal("instructions" in requests[0], false);
  assert.deepEqual(requests[0].input[1].content, [{ type: "input_text", text: "first", prompt_cache_breakpoint: { mode: "explicit", ttl: "30m" } }]);
  assert.deepEqual(result.usage, { inputTokens: 1000, cachedTokens: 800, cacheWriteTokens: 150, outputTokens: 50, reasoningTokens: 30 });
});

test("tokens written to the cache cost a quarter more than plain input", () => {
  // A real first call: 6,800 in, none read from the cache, 6,797 written to it, 60 out.
  const usage = { inputTokens: 6800, cachedTokens: 0, cacheWriteTokens: 6797, outputTokens: 60 };
  assert.equal(costCents("gpt-6.2-sol", usage, 0), (6800 * 2 + 6797 * 2 * 0.25 + 60 * 10) / 10_000);
  assert.equal(costCents("gpt-6.2-sol", { ...usage, cacheWriteTokens: 0 }, 0), (6800 * 2 + 60 * 10) / 10_000);
});

test("the loop stops at the round cap", async () => {
  const forever: ModelCall = async () => ({ output: [call("again", {})] });
  const result = await runAgentLoop({ callModel: forever, model: "m", effort: "e", instructions: "", input: "", tools: [], handle: async () => "ok", maxRounds: 3 });
  assert.equal(result.rounds, 3);
  assert.equal(result.stopped, "round_cap");
});

test("a model call that runs out of time is aborted and fails as model_timeout", async () => {
  let aborted = false;
  const slow: ModelCall = (_body, signal) =>
    new Promise((resolve) => {
      signal.addEventListener("abort", () => (aborted = true));
      setTimeout(() => resolve({ output: [] }), 1000);
    });
  await assert.rejects(
    runAgentLoop({ callModel: slow, model: "m", effort: "e", instructions: "", input: "", tools: [], handle: async () => "ok", timeoutMs: 20 }),
    (error: unknown) => error instanceof GuideModelError && error.code === "model_timeout"
  );
  assert.ok(aborted);
});

test("a failing model call fails by code, without its message", async () => {
  const broken: ModelCall = async () => {
    throw new Error("upstream said: Ruth's private words");
  };
  await assert.rejects(runAgentLoop({ callModel: broken, model: "m", effort: "e", instructions: "", input: "", tools: [], handle: async () => "ok" }), (error: unknown) => error instanceof GuideModelError && error.message === "model_failed");
});

test("bad arguments come back to the model as text", async () => {
  const { model, requests } = scripted([[{ type: "function_call", name: "x", call_id: "c", arguments: "{oops" }]]);
  await runAgentLoop({ callModel: model, model: "m", effort: "e", instructions: "", input: "", tools: [], handle: async () => "ok" });
  assert.match(requests[1].input[2].output, /not valid JSON/);
});

test("the folder refuses writes over its limits, with words the agent can act on", () => {
  const folder = newFolder({});
  assert.match(writeFile(folder, "../secrets.txt", "x")!, /named like/);
  assert.match(writeFile(folder, "ideas.md", "x".repeat(MAX_FILE_CHARS + 1))!, /at most 40000 characters/);
  for (let i = 0; i < MAX_FILES; i++) assert.equal(writeFile(folder, `f${i}.md`, "x"), null);
  assert.match(writeFile(folder, "one-more.md", "x")!, /at most 20 files/);
  assert.equal(writeFile(folder, "f0.md", ""), null);
  assert.equal(folder.files.has("f0.md"), false);
  assert.ok(folder.written.has("f0.md"));
  const full = newFolder({ "a.md": "x".repeat(39_000), "b.md": "x".repeat(39_000), "c.md": "x".repeat(39_000) });
  assert.match(writeFile(full, "d.md", "x".repeat(5_000))!, /120000 characters in all/);
});

test("a search may not name the person or anyone named in their own words", () => {
  const first = "Today is Monday 7 December 2026, 9:00 in the morning, in Millbrook. The person's first name is Hannah.";
  const entries = [
    { id: "note:1", line: '[note:1] 6 Dec, on John 3:16: "Pray for Tomas before his interview. God is faithful."' },
    { id: "journal:1", line: '[journal:1] 6 Dec, titled "Advent": "Grateful. Want to bring Lena to Grace Chapel."' },
  ];
  const around = [{ id: "church:info", line: "[church:info] Their church is Grace Chapel, in Millbrook." }];
  const names = namesOf(first, entries, around);
  assert.ok(names.has("hannah") && names.has("tomas") && names.has("lena"));
  assert.ok(!names.has("god") && !names.has("grace") && !names.has("millbrook") && !names.has("john") && !names.has("pray"));
  assert.match(refuseQuery("volunteering for hannah millbrook", names)!, /names a person/);
  assert.match(refuseQuery("Tomas's interview tips", names)!, /names a person/);
  assert.equal(refuseQuery("Grace Chapel Millbrook carol service times", names), null);
});

const session = (over: Partial<SessionInput>): SessionInput => ({
  kind: "actions",
  runId: "run-12345678",
  now: new Date("2026-12-07T15:00:00Z"),
  model: "m",
  instructions: "act",
  first: "Today is Monday 7 December 2026, 10:00 in the morning, in Millbrook. The person's first name is Hannah.",
  standing: [],
  entries: [{ id: "note:1", line: '[note:1] 6 Dec: "Pray for Tomas."' }],
  around: [],
  seen: new Set(),
  files: { "ideas.md": "1. A reading for the table." },
  planned: [],
  townSet: [],
  timezone: "America/New_York",
  quiet: { start: "21:30", end: "07:00" },
  goals: [],
  passagesRead: [],
  resolveCard: async () => ({ ok: false, reason: "no" }),
  sendTimes: [],
  searches: 3,
  callModel: scripted([]).model,
  resolveBlock: async () => ({ ok: true, block: { id: "b", kind: "prayer_card" } as any }),
  newId: () => "33333333-3333-4333-8333-333333333333",
  ...over,
});
const sendArgs = (over: object = {}) => ({
  idea: "1",
  thread: "Advent at home",
  day: "2026-12-07",
  time: "18:00",
  follows: null,
  surface: "conversation",
  target_goal: null,
  push: { title: "For your table", body: "A reading for supper." },
  matters: 3,
  timed: true,
  card: null,
  opening: [{ kind: "text", text: "Here it is.", block: null }],
  choices: ["Thanks"],
  plan: { after: "a", until: "2026-12-09", guess: "", learns: "", why: "w" },
  activity: null,
  ...over,
});

test("a refused action goes back to the model as text, and the fixed one is kept", async () => {
  const { model, requests } = scripted([[call("send_action", sendArgs({ time: "23:00" }), "c1")], [call("send_action", sendArgs(), "c2")], [say("Sent one.")]]);
  const result = await runGuideSession(session({ callModel: model }));
  assert.match(requests[1].input.at(-1).output, /quiet hours/);
  assert.match(requests[2].input.at(-1).output, /^Sent\. Its id is 33333333/);
  assert.equal(result.actions.length, 1);
  assert.deepEqual([result.counts.actionsSaved, result.counts.actionsRefused], [1, 1]);
});

const homeCard = { title: "For your table", body: "A reading for supper.", chips: [] };

test("what is not timed reaches Home when the step ends: the highest rated 4 or higher with its notification, the rest without; a timed action keeps its day", async () => {
  const later = { day: "2026-12-12", time: "18:00", card: homeCard, timed: false };
  const { model, requests } = scripted([
    [call("send_action", sendArgs({ ...later, thread: "one", matters: 4 }), "c1")],
    [call("send_action", sendArgs({ ...later, thread: "two", matters: 3 }), "c2")],
    [call("send_action", sendArgs({ ...later, thread: "three", matters: 5, push: null }), "c3")],
    [call("send_action", sendArgs({ ...later, thread: "three", matters: 5, card: null }), "c4")],
    [call("send_action", sendArgs({ ...later, thread: "four", matters: 5 }), "c5")],
    [call("send_action", sendArgs({ ...later, thread: "evening before", matters: 3, timed: true }), "c6")],
    [say("Done.")],
  ]);
  // 15:00 UTC is 10:00 in New York, outside quiet hours.
  const result = await runGuideSession(session({ callModel: model }));
  assert.match(requests[1].input.at(-1).output, /^Sent\. Its id is .* You rated it 4: if nothing in this run is rated higher, it reaches them at once/);
  assert.match(requests[2].input.at(-1).output, /^Sent\. Its id is .*It goes on their Home page when you finish\.$/);
  assert.match(requests[3].input.at(-1).output, /^Not sent\. You rated it 5.*with a notification/);
  assert.match(requests[4].input.at(-1).output, /^Not sent\. It is not timed.*Give it a Home card/);
  assert.match(requests[6].input.at(-1).output, /^Sent\. Its id is [0-9a-f-]+\.$/);
  assert.deepEqual(
    result.actions.map((a) => [a.thread, a.day, a.time, a.matters, Boolean(a.push)]),
    [
      ["one", "2026-12-07", "10:00", 4, false],
      ["two", "2026-12-07", "10:00", 3, false],
      ["four", "2026-12-07", "10:01", 5, true],
      ["evening before", "2026-12-12", "18:00", 3, true],
    ]
  );
  // The notification names what reached Home with it, for the phone's icon.
  assert.deepEqual(result.atOnce, { actionId: result.actions[2].id, also: [result.actions[0].id, result.actions[1].id] });
});

test("an untimed action given a moment already past is taken as the soonest one, not refused", async () => {
  const { model, requests } = scripted([[call("send_action", sendArgs({ thread: "one", day: "2026-12-07", time: "07:16", matters: 4, card: homeCard, timed: false }), "c1")], [say("Done.")]]);
  // 15:00 UTC is 10:00 in New York.
  const result = await runGuideSession(session({ callModel: model }));
  assert.match(requests[1].input.at(-1).output, /^Sent\./);
  assert.deepEqual([result.actions[0].day, result.actions[0].time, Boolean(result.actions[0].push)], ["2026-12-07", "10:01", true]);
  assert.equal(result.atOnce?.actionId, result.actions[0].id, "taking the soonest moment does not hold it back from going at once");
});

test("at once waits for quiet hours to end; of equals the first goes, and one the checks refuse then gives way to the next", async () => {
  const later = { day: "2026-12-12", time: "18:00", card: homeCard, timed: false };
  // 10:00 UTC is 05:00 in New York, in quiet hours.
  const early = { now: new Date("2026-12-07T10:00:00Z") };
  const tie = scripted([[call("send_action", sendArgs({ ...later, thread: "one", matters: 5 }), "c1")], [call("send_action", sendArgs({ ...later, thread: "two", matters: 5 }), "c2")], [say("Done.")]]);
  const tied = await runGuideSession(session({ callModel: tie.model, ...early }));
  // The notification waits for 07:00; the other is on Home now, without one.
  assert.deepEqual(tied.actions.map((a) => [a.thread, a.day, a.time, Boolean(a.push)]), [["one", "2026-12-07", "07:00", true], ["two", "2026-12-07", "05:00", false]]);

  // Something about "one" is already planned for today, so the lower-rated "two" is the one that goes,
  // and "one" keeps its day, without a notification.
  const planned = [{ ...tied.actions[1], id: "44444444-4444-4444-8444-444444444444", thread: "one", day: "2026-12-07", time: "12:00", push: null }];
  const clash = scripted([[call("send_action", sendArgs({ ...later, thread: "one", matters: 5 }), "c1")], [call("send_action", sendArgs({ ...later, thread: "two", matters: 4 }), "c2")], [say("Done.")]]);
  const clashed = await runGuideSession(session({ callModel: clash.model, planned, ...early }));
  assert.deepEqual(clashed.actions.map((a) => [a.thread, a.day, a.time, Boolean(a.push)]), [["one", "2026-12-12", "18:00", false], ["two", "2026-12-07", "07:00", true]]);
  assert.deepEqual(clashed.atOnce?.also, []);

  // A notification already waits for that moment: nothing more is sent at once, and the highest keeps its own.
  const waiting = [{ ...tied.actions[0], id: "55555555-5555-4555-8555-555555555555", thread: "other" }];
  const again = scripted([[call("send_action", sendArgs({ ...later, thread: "two", matters: 5 }), "c1")], [say("Done.")]]);
  const held = await runGuideSession(session({ callModel: again.model, planned: waiting, ...early }));
  assert.deepEqual([held.actions[0].day, held.actions[0].time, Boolean(held.actions[0].push)], ["2026-12-12", "18:00", true]);
  assert.equal(held.atOnce, null);
});

test("a search that names the person is refused in code and never sent", async () => {
  const { model, requests } = scripted([[call("search_web", { query: "gifts for Tomas", looking_for: "x" })], [say("ok")]]);
  const result = await runGuideSession(session({ kind: "heartbeat", callModel: model }));
  assert.equal(requests.length, 2, "no search request was made");
  assert.match(requests[1].input.at(-1).output, /names a person/);
  assert.equal(result.counts.searches, 0);
});

test("a search is a separate request sent only the query, and its addresses become sources", async () => {
  const { model, requests } = scripted([
    [call("search_web", { query: "Millbrook food bank volunteer hours", looking_for: "hours" }, "s")],
    [say("Food bank open Saturdays 9 to 12. https://millbrook-food.example/volunteer")],
    [call("send_action", sendArgs({ opening: [{ kind: "text", text: "Sign up: https://millbrook-food.example/volunteer", block: null }] }), "a")],
    [say("done")],
  ]);
  const result = await runGuideSession(session({ callModel: model }));
  const search = requests[1];
  assert.deepEqual(search.tools, [{ type: "web_search" }]);
  assert.ok(!JSON.stringify(search).includes("Tomas") && !JSON.stringify(search).includes("Hannah"));
  assert.equal(result.actions.length, 1);
  assert.equal(result.counts.searches, 1);
});

test("the heartbeat is told what is new and remembers every entry as seen; the actions step returns its own (saved apart, as guide_state actions)", async () => {
  const { model, requests } = scripted([[say("ok")]]);
  const entries = [
    { id: "note:1", line: "[note:1] old" },
    { id: "note:2", line: "[note:2] new" },
  ];
  const beat = await runGuideSession(session({ kind: "heartbeat", callModel: model, entries, seen: new Set(["note:1"]) }));
  assert.match(requests[0].input[0].content, /# NEW SINCE LAST TIME[\s\S]*\[note:2\] new/);
  assert.deepEqual(beat.seen, ["note:1", "note:2"]);
  assert.equal(beat.counts.entriesNew, 1);
  assert.ok(!requests[0].tools.some((t: any) => t.name === "send_action"));
  const acts = await runGuideSession(session({ callModel: scripted([[say("ok")]]).model }));
  assert.deepEqual(acts.seen, ["note:1"]);
});

test("the light pass has no search, adds at most two actions of its own, and may pick from the town's set", async () => {
  const town = [
    {
      surface: "conversation",
      push: null,
      card: { title: "Carols on the green", body: "An evening of carols.", chips: [] },
      opening: [{ kind: "text", text: "Carols on Saturday." }],
      choices: ["We'll go"],
      plan: { after: "a", until: "2026-12-13", learns: "", why: "town" },
    },
  ];
  let n = 0;
  const { model, requests } = scripted([
    [
      call("send_action", sendArgs({ thread: "one", push: null }), "1"),
      call("send_action", sendArgs({ thread: "two", push: null }), "2"),
      call("send_action", sendArgs({ thread: "three", push: null }), "3"),
      call("send_action", sendArgs({ thread: "carols", push: null, town: 0 }), "4"),
    ],
    [say("ok")],
  ]);
  const result = await runGuideSession(session({ kind: "light", searches: 0, callModel: model, townSet: town, newId: () => `44444444-4444-4444-8444-44444444444${n++}` }));
  assert.ok(!requests[0].tools.some((t: any) => t.name === "search_web"));
  assert.match(requests[0].input[0].content, /# THE TOWN'S SET THIS WEEK\n\n0\. : Carols on the green/);
  const outputs = requests[1].input.filter((i: any) => i.type === "function_call_output").map((i: any) => i.output);
  assert.match(outputs[2], /at most 2 actions of its own/);
  assert.match(outputs[3], /^Sent/);
  assert.deepEqual(result.actions.map((a) => a.thread), ["one", "two", "carols"]);
});

test("each step's instructions load after the soul, with no lab-only parts", () => {
  for (const name of ["heartbeat", "actions", "quick", "light"] as const) {
    const prompt = guidePrompt(name);
    assert.ok(prompt.startsWith(GUIDE_SOUL.trim()));
    assert.match(prompt, name === "quick" ? /THIS IS A QUICK PASS/ : /THIS IS NOT A CONVERSATION/);
    assert.doesNotMatch(prompt, /person building|\[passage:|\| first \| second \|/);
  }
  // The quick pass shares how to judge, timing and writing with the actions step, and none of its daily work or files.
  const quick = guidePrompt("quick");
  for (const heading of ["JUDGE", "ONE THING A DAY ABOUT ANY ONE MATTER", "WHAT SHOULD NOT WAIT", "THE OPENING MESSAGE", "SEND"]) assert.match(quick, new RegExp(`\\n${heading}\\n`));
  for (const heading of ["DAILY WORK, FIRST", "CHOOSE", "RECORD"]) assert.doesNotMatch(quick, new RegExp(`\\n${heading}\\n`));
});

test("a quick pass sends at most two actions and has no file tool", async () => {
  const { model, requests } = scripted([
    [call("send_action", sendArgs({ thread: "one" }), "c1")],
    [call("send_action", sendArgs({ thread: "two" }), "c2")],
    [call("send_action", sendArgs({ thread: "three" }), "c3")],
    [say("Done.")],
  ]);
  let n = 0;
  const result = await runGuideSession(session({ kind: "quick", searches: 1, callModel: model, newId: () => `66666666-6666-4666-8666-66666666666${n++}` }));
  assert.ok(!requests[0].tools.some((t: any) => t.name === "write_file"));
  assert.match(requests[3].input.at(-1).output, /^Not sent\. A quick pass sends at most 2 actions/);
  assert.deepEqual(result.actions.map((a) => a.thread), ["one", "two"]);
});

test("after the first time, the heartbeat and the light pass are sent what is new, the seen entries their files cite in any form, and the answers and sends, not every old entry", async () => {
  const entries = [
    { id: "memory:mm1", line: "[memory:mm1] married to Priya" },
    { id: "goal:g_family", line: "[goal:g_family] pray with Theo" },
    { id: "note:n501", line: "[note:n501] cited whole" },
    { id: "reading:r1", line: "[reading:r1] never cited" },
    { id: "answer:8b7e1d02", line: "[answer:8b7e1d02] not for me" },
    { id: "sent:3f2a9c41", line: "[sent:3f2a9c41] opened, no answer" },
    { id: "note:new", line: "[note:new] fresh" },
  ];
  const files = {
    "who.md": "Told me: married [mm1]. Wants to pray [g_family].\n",
    "tries.md": "- Men's breakfast [8b7e1d02]. Turned down.\n",
    "ideas.md": "## For breadth\n\n31. **Opportunity:** a note (note:n501).\n",
  };
  const seen = new Set(entries.filter((e) => e.id !== "note:new").map((e) => e.id));
  for (const kind of ["heartbeat", "light"] as const) {
    const { model, requests } = scripted([[say("ok")]]);
    await runGuideSession(session({ kind, callModel: model, entries, files, seen, searches: 0 }));
    const input: string = requests[0].input[0].content;
    assert.doesNotMatch(input, /WHAT YOU HAD ALREADY SEEN|never cited/);
    const [fresh, rest] = input.split("# WHAT YOUR FILES REST ON");
    assert.match(fresh, /# NEW SINCE LAST TIME[\s\S]*\[note:new\] fresh/);
    const [cited, signals] = rest.split("# THEIR ANSWERS, AND WHAT IS STILL UNANSWERED");
    for (const id of ["memory:mm1", "goal:g_family", "note:n501", "answer:8b7e1d02"]) assert.ok(cited.includes(`[${id}]`), id);
    assert.ok(signals.includes("[sent:3f2a9c41]") && !signals.includes("[answer:8b7e1d02]"));
  }
});

test("edit_file is offered wherever write_file is, edits the folder, and file and action characters are counted", async () => {
  const edit = { path: "ideas.md", old: "A reading", new: "A psalm" };
  const append = { path: "log.md", old: "", new: "- 7 Dec: sent one.\n" };
  const { model, requests } = scripted([
    [call("edit_file", edit, "e1"), call("edit_file", { path: "ideas.md", old: "nowhere", new: "x" }, "e2"), call("write_file", { path: "who.md", content: "Hannah." }, "w1")],
    [call("edit_file", append, "e3"), call("send_action", sendArgs(), "a1"), call("send_action", sendArgs({ time: "23:00" }), "a2")],
    [say("Done.")],
  ]);
  const result = await runGuideSession(session({ callModel: model }));
  const names = requests[0].tools.map((t: any) => t.name);
  assert.ok(names.includes("write_file") && names.includes("edit_file"));
  const outputs = requests[2].input.filter((i: any) => i.type === "function_call_output").map((i: any) => i.output);
  assert.deepEqual(outputs.slice(0, 4).map((o: string) => o.split(".")[0]), ["Written", "Not written", "Written", "Written"]);
  assert.equal(result.folder.files.get("ideas.md"), "1. A psalm for the table.\n");
  assert.equal(result.folder.files.get("log.md"), "- 7 Dec: sent one.\n");
  assert.equal(result.counts.filesWritten, 3);
  assert.equal(result.counts.fileChars, "A reading".length + "A psalm".length + "Hannah.".length + append.new.length);
  assert.equal(result.counts.actionChars, JSON.stringify(sendArgs()).length, "only the accepted action");
  assert.equal(result.counts.why, undefined);
  for (const kind of ["heartbeat", "light"] as const) {
    const s = scripted([[say("ok")]]);
    await runGuideSession(session({ kind, searches: 0, callModel: s.model }));
    assert.ok(s.requests[0].tools.some((t: any) => t.name === "edit_file"), kind);
  }
  const quick = scripted([[say("ok")]]);
  await runGuideSession(session({ kind: "quick", callModel: quick.model }));
  assert.ok(!quick.requests[0].tools.some((t: any) => t.name === "edit_file"));
});

test("the strongest ideas are the first six items on the page, whatever their numbers", () => {
  const items = [31, 13, 40, 5, 6, 33, 2, 1].map((n) => `${n}. **Idea:** idea ${n}.`).join("\n");
  const top = strongestIdeas(items);
  assert.ok(top.includes("idea 13.") && top.includes("idea 33.") && !top.includes("idea 2.") && !top.includes("idea 1."));
  assert.equal(strongestIdeas(`## Strongest\n\n41. a\n\n## For breadth\n\n3. b`), "## Strongest\n\n41. a\n\n");
});
