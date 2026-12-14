// A Workflow step with a fake vault, town and model (heartbeat-agent-contract.md §5, §10, §13): the
// folder, what was seen and the actions are saved in one call or not at all, the keys are zeroed, and
// nothing readable reaches a log, the run row or the step's result. Invented data only. Importing the
// card code opens the KV client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import { getKVClient } from "@/lib/kv";
import type { ModelCall } from "./model";
import { actionsDue, churchIdOf, runEnd, runGuideStep, weightOf, type StepDeps } from "./run";
import type { RunInfo } from "./store";

after(() => getKVClient().disconnect?.());

const SECRET = "Hannah worries about Tomas's job";
const NOW = new Date("2026-12-07T15:00:00Z"); // 10:00 in New York

const records: SharedRecord[] = [
  { collection: "journal", id: "j1", value: { title: "Advent", body: SECRET }, updatedAt: NOW },
  { collection: "life_context", id: "c1", value: { type: "church", value: { church: { status: "has", churchId: "church-1" } } }, updatedAt: NOW },
  { collection: "guide_file", id: "ideas.md", value: { path: "ideas.md", content: `1. Help with ${SECRET}.`, updatedAt: NOW.toISOString() }, updatedAt: NOW },
  { collection: "guide_state", id: "seen", value: { seen: ["journal:old"] }, updatedAt: NOW },
];

const call = (name: string, args: unknown, id = name): any => ({ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) });
const say = (text: string): any => ({ type: "message", content: [{ type: "output_text", text }] });
const scripted = (rounds: any[][]): ModelCall => {
  let i = 0;
  return async () => {
    const output = rounds[i++];
    if (!output) throw new Error(`timeout while writing about ${SECRET}`);
    return { output, usage: { input_tokens: 100, output_tokens: 50 } };
  };
};

const sendArgs = {
  idea: "1",
  thread: "work",
  day: "2026-12-08",
  time: "08:00",
  follows: null,
  surface: "conversation",
  target_goal: null,
  push: { title: "Something for this week", body: "I put a few thoughts together." },
  matters: 3,
  timed: true,
  card: null,
  opening: [{ kind: "text", text: `About ${SECRET}.`, block: null }],
  choices: ["Thanks"],
  plan: { after: "a", until: "2026-12-10", guess: "", learns: "", why: "w" },
  activity: null,
};

function harness(kind: "full" | "light", model: ModelCall, over: Partial<StepDeps> = {}) {
  const logs: string[] = [];
  const saves: { collection: string; id: string; value: unknown }[][] = [];
  const sends: { actionId: string; sendAt: Date; sealed: string }[] = [];
  const ended: { status: string; error: string | null }[] = [];
  const counted: object[] = [];
  const passes: string[] = [];
  const keys = { shared: Buffer.alloc(32, 7), push: Buffer.alloc(32, 9) };
  const run: RunInfo = { userId: "user-1", tier: kind === "full" ? "plus" : "free", kind, status: "running", timezone: "America/New_York", quietStart: "21:30", quietEnd: "07:00", sendTimes: [] };
  let n = 0;
  const deps: StepDeps = {
    store: {
      loadRun: async () => run,
      addCounts: async (_id, c, step) => void counted.push({ ...c, step }),
      countPass: async (_u, month) => void passes.push(month),
      createSends: async (_u, s) => void sends.push(...s),
      endRun: async (_id, status, error) => void ended.push({ status, error }),
    },
    unwrapGuideKeys: async () => keys,
    listShared: async (_u, key) => (assert.equal(key, keys.shared), { records, skipped: 0 }),
    saveShared: async (_u, key, writes) => (assert.equal(key[0], 7, "saved while the key is live"), void saves.push(writes)),
    sealWith: (key, collection, id, value) => `sealed(${key[0]}:${collection}/${id}:${(value as any).actionId})`,
    renderEntries: () => ({
      first: "Today is Monday 7 December 2026, 10:00 in the morning. The person's first name is Hannah.",
      standing: [],
      entries: [
        { id: "journal:old", line: "[journal:old] older" },
        { id: "journal:j1", line: `[journal:j1] "${SECRET}"` },
      ],
    }),
    aroundEntries: async (churchId) => (churchId === "church-1" ? [{ id: "church:info", line: "[church:info] Their church is Grace Chapel." }] : []),
    townSet: async () => [],
    callModel: model,
    prompt: (name) => `instructions for ${name}`,
    resolveBlock: async () => ({ ok: false, reason: "no" }),
    resolveCard: async () => ({ ok: false, reason: "no" }),
    log: (event) => logs.push(JSON.stringify(event)),
    now: () => NOW,
    newId: () => `55555555-5555-4555-8555-55555555555${n++}`,
    ...over,
  };
  return { deps, logs, saves, sends, ended, counted, passes, keys, run };
}

const readable = (text: string) => text.includes("Hannah") || text.includes("Tomas") || text.includes("worries");

test("a heartbeat saves its files and what it saw in one call, zeroes the keys, and returns only a status", async () => {
  const h = harness("full", scripted([[call("write_file", { path: "who.md", content: `Who: ${SECRET}` })], [say(`Wrote about ${SECRET}.`)]]));
  const status = await runGuideStep("heartbeat", "run-1", h.deps);
  assert.equal(status, "ok");
  assert.equal(h.saves.length, 1);
  assert.deepEqual(h.saves[0].map((w) => `${w.collection}/${w.id}`), ["guide_file/who.md", "guide_state/seen"]);
  assert.deepEqual((h.saves[0][1].value as any).seen, ["journal:old", "journal:j1", "church:info"]);
  assert.ok(h.keys.shared.every((b) => b === 0) && h.keys.push.every((b) => b === 0), "keys zeroed");
  assert.deepEqual(h.ended, []);
  assert.equal((h.counted[0] as any).entriesNew, 2);
  assert.ok(!readable(status) && !h.logs.some(readable), "nothing readable logged");
});

test("a file the person saved from the phone during the step keeps their version; the step's other writes are saved", async () => {
  let reads = 0;
  const edited: SharedRecord = { collection: "guide_file", id: "ideas.md", value: { path: "ideas.md", content: "Their words." }, updatedAt: new Date(NOW.getTime() + 60_000) };
  const h = harness(
    "full",
    scripted([[call("write_file", { path: "ideas.md", content: "The guide's words." }), call("write_file", { path: "who.md", content: "Who." })], [say("Done.")]]),
    { listShared: async () => ({ records: reads++ === 0 ? records : [...records.filter((r) => r.id !== "ideas.md"), edited], skipped: 0 }) },
  );
  assert.equal(await runGuideStep("heartbeat", "run-1", h.deps), "ok");
  assert.deepEqual(h.saves[0].map((w) => `${w.collection}/${w.id}`), ["guide_file/who.md", "guide_state/seen"]);
});

test("the actions step saves its actions with the folder in one call and schedules sealed pushes", async () => {
  const h = harness("full", scripted([[call("send_action", sendArgs, "a"), call("write_file", { path: "tries.md", content: "sent" }, "w")], [say("done")]]));
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "ok");
  assert.equal(h.saves.length, 1);
  assert.deepEqual(h.saves[0].map((w) => `${w.collection}/${w.id.slice(0, 8)}`), ["guide_file/tries.md", "guide_state/actions", "guide_action/55555555"]);
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].sealed, "sealed(9:guide_push/user-1:55555555-5555-4555-8555-555555555550)");
  assert.equal(h.sends[0].sendAt.toISOString(), "2026-12-08T13:00:00.000Z");
  assert.ok(h.keys.push.every((b) => b === 0));
});

test("the notification sent at once names what reaches Home with it, and only that one is scheduled", async () => {
  const sealedValues: any[] = [];
  const card = { title: "Something for this week", body: "I put a few thoughts together.", chips: [] };
  const rounds = [[call("send_action", { ...sendArgs, thread: "one", matters: 5, card, timed: false }, "a")], [call("send_action", { ...sendArgs, thread: "two", matters: 4, card, timed: false }, "b")], [say("done")]];
  const h = harness("full", scripted(rounds), { sealWith: (_key, _collection, _id, value) => (sealedValues.push(value), "sealed") });
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "ok");
  // The higher goes a minute from now with its notification; the other is on Home now, without one.
  assert.deepEqual(h.sends.map((send) => [send.actionId.slice(-1), send.sendAt.toISOString()]), [["0", "2026-12-07T15:01:00.000Z"]]);
  assert.deepEqual(sealedValues.map((v) => [v.actionId.slice(-1), v.also.map((id: string) => id.slice(-1))]), [["0", ["1"]]]);
  const saved = h.saves[0].filter((w) => w.collection === "guide_action").map((w) => w.value as any);
  assert.deepEqual(saved.map((a) => [a.thread, a.day, a.time, Boolean(a.push)]), [["one", "2026-12-07", "10:01", true], ["two", "2026-12-07", "10:00", false]]);
});

test("a step records its tokens, cached and reasoning tokens, rounds and cost under its own name", async () => {
  const usage = { input_tokens: 10_000, input_tokens_details: { cached_tokens: 6_000 }, output_tokens: 1_000, output_tokens_details: { reasoning_tokens: 400 } };
  const rounds = [[call("write_file", { path: "who.md", content: "x" })], [say("done")]];
  let i = 0;
  const h = harness("full", async () => ({ output: rounds[i++], usage }));
  assert.equal(await runGuideStep("heartbeat", "run-1", h.deps), "ok");
  const c = h.counted[0] as any;
  assert.equal(c.step, "heartbeat");
  assert.deepEqual([c.inputTokens, c.cachedTokens, c.outputTokens, c.reasoningTokens, c.rounds], [20_000, 12_000, 2_000, 800, 2]);
  // CHAT_MODEL (gpt-5.5 unless set): 8,000 uncached at $5, 12,000 cached at $0.50, 2,000 out at $30 per million.
  if (!process.env.CHAT_MODEL) assert.equal(Math.round(c.costCents * 100) / 100, 10.6);
});

test("a step that fails part way saves nothing, records a code only, and zeroes the keys", async () => {
  // The model writes a file, then its next call fails.
  const h = harness("full", scripted([[call("write_file", { path: "who.md", content: SECRET })]]));
  const status = await runGuideStep("heartbeat", "run-1", h.deps);
  assert.equal(status, "failed");
  assert.equal(h.saves.length, 0, "nothing saved");
  assert.equal(h.sends.length, 0);
  assert.deepEqual(h.ended, [{ status: "failed", error: "heartbeat:model_failed" }]);
  assert.ok(h.keys.shared.every((b) => b === 0) && h.keys.push.every((b) => b === 0));
  assert.ok(!h.logs.some(readable) && !readable(JSON.stringify(h.ended)));
});

test("a save that fails leaves no pushes and records its code", async () => {
  const h = harness("full", scripted([[call("send_action", sendArgs)], [say("done")]]), {
    saveShared: async () => {
      throw new TypeError(`could not save ${SECRET}`);
    },
  });
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "failed");
  assert.equal(h.sends.length, 0);
  assert.deepEqual(h.ended, [{ status: "failed", error: "actions:TypeError" }]);
  assert.ok(!h.logs.some(readable));
});

test("no grant: nothing is read and the run fails as no_grant", async () => {
  let listed = false;
  const h = harness("full", scripted([]), { unwrapGuideKeys: async () => null, listShared: async () => ((listed = true), { records: [], skipped: 0 }) });
  assert.equal(await runGuideStep("heartbeat", "run-1", h.deps), "no_grant");
  assert.equal(listed, false);
  assert.deepEqual(h.ended, [{ status: "failed", error: "heartbeat:no_grant" }]);
});

test("a light pass with nothing new calls no model and uses no pass", async () => {
  let called = false;
  const h = harness("light", async () => ((called = true), { output: [] }), {
    renderEntries: () => ({ first: "Today is.", standing: [], entries: [{ id: "journal:old", line: "x" }] }),
    aroundEntries: async () => [],
  });
  assert.equal(await runGuideStep("light", "run-1", h.deps), "nothing_new");
  assert.equal(called, false);
  assert.deepEqual(h.passes, []);
  assert.deepEqual(h.ended, [{ status: "skipped", error: null }]);
});

test("a heartbeat with nothing new calls no model and leaves the run for the actions step", async () => {
  let called = false;
  const h = harness("full", async () => ((called = true), { output: [] }), {
    renderEntries: () => ({ first: "Today is.", standing: [], entries: [{ id: "journal:old", line: "x" }] }),
    aroundEntries: async () => [],
  });
  assert.equal(await runGuideStep("heartbeat", "run-1", h.deps), "nothing_new");
  assert.equal(called, false);
  assert.equal(h.saves.length, 0);
  assert.equal((h.counted[0] as any).step, "heartbeat");
  assert.deepEqual(h.ended, [], "the Workflow goes on to the actions step");
});

test("a quick pass looks only at what the person did: the guide's own sends and untouched offers do not wake it", async () => {
  let called = false;
  const seenByActions: SharedRecord = { collection: "guide_state", id: "actions", value: { seen: ["journal:old"] }, updatedAt: NOW };
  const quiet = [...records, seenByActions];
  const h = harness("full", async () => ((called = true), { output: [] }), {
    listShared: async () => ({ records: quiet, skipped: 0 }),
    renderEntries: () => ({
      first: "Today is.",
      standing: [],
      entries: [
        { id: "journal:old", line: "x" },
        { id: "sent:abc", line: "[sent:abc] Monday, you sent something." },
        { id: "activity:g1-check_in-1207", line: "[activity:g1-check_in-1207] Monday, you offered a check in. Not taken up yet." },
      ],
    }),
  });
  assert.equal(await runGuideStep("quick", "run-1", h.deps), "nothing_new");
  assert.equal(called, false);
  assert.equal(h.saves.length, 0);
  assert.equal((h.counted[0] as any).step, "quick");
});

test("a quick pass with something of theirs new runs the quick prompt with no files, one search and the actions step's seen list", async () => {
  const requests: any[] = [];
  const model: ModelCall = async (body) => (requests.push(body), { output: [say("Nothing calls for anything.")], usage: { input_tokens: 100, output_tokens: 50 } });
  const h = harness("full", model);
  assert.equal(await runGuideStep("quick", "run-1", h.deps), "ok");
  assert.equal(requests.length, 1);
  assert.match(JSON.stringify(requests[0]), /instructions for quick/);
  assert.deepEqual(requests[0].tools.map((t: any) => t.name), ["search_web", "send_action", "show_block"]);
  assert.deepEqual(h.saves[0].map((w) => `${w.collection}/${w.id}`), ["guide_state/actions"]);
});

test("a light pass with something new counts a pass in the local month", async () => {
  const h = harness("light", scripted([[say("ok")]]));
  assert.equal(await runGuideStep("light", "run-1", h.deps), "ok");
  assert.deepEqual(h.passes, ["2026-12"]);
});

test("a run that is not running is left alone", async () => {
  const h = harness("full", scripted([]));
  h.run.status = "failed";
  assert.equal(await runGuideStep("heartbeat", "run-1", h.deps), "not_running");
});

test("the church comes from a shared church record not kept private", () => {
  assert.equal(churchIdOf(records), "church-1");
  assert.equal(churchIdOf([{ ...records[1], value: { type: "church", value: { church: { status: "has", churchId: "c", keepPrivate: true } } } }]), null);
});

test("the actions step is skipped without a model call when nothing is near, due or answered", async () => {
  let called = false;
  const quiet: SharedRecord[] = [
    ...records.filter((r) => r.collection !== "guide_file"),
    { collection: "guide_file", id: "ideas.md", value: { path: "ideas.md", content: "1. **Plan:** reading, 2026-12-20. new." }, updatedAt: NOW },
    { collection: "guide_state", id: "actions", value: { seen: ["journal:old", "journal:j1", "church:info"] }, updatedAt: NOW },
  ];
  const h = harness("full", async () => ((called = true), { output: [] }), { listShared: async () => ({ records: quiet, skipped: 0 }) });
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "no_actions_due");
  assert.equal(called, false);
  assert.equal(h.saves.length, 0);
  assert.equal((h.counted[0] as any).rounds, 0);
  assert.equal((h.counted[0] as any).step, "actions");
  assert.deepEqual(h.ended, [], "the Workflow ends it as done");
});

test("each thing that makes the actions step run", () => {
  const today = "2026-12-07";
  const e = (id: string, line = id) => ({ id, line });
  const base = { actionsSeen: new Set(["note:1"]), lastChose: "2026-12-01", entries: [e("note:1")], around: [], notes: "- 1. Work decision, held to 2026-12-11. Sent 2026-12-01.", today };
  assert.equal(actionsDue(base), null);
  assert.equal(actionsDue({ ...base, actionsSeen: null }), "first");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, e("answer:abcd1234")] }), "answer");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, e("note:2")] }), "theirs", "anything of theirs wakes it");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, e("reading:JHN.3.1207")] }), "theirs", "a chapter read too");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, e("activity:g1-check_in-1207", "Not taken up yet.")] }), null, "an offer they have not touched is not theirs");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, e("sent:abcd1234")] }), "unanswered");
  assert.equal(actionsDue({ ...base, notes: "- 1. Work decision, look again 2026-12-07." }), "item_day");
  assert.equal(actionsDue({ ...base, notes: "- 1. Work decision, held to 2026-12-10." }), null, "a day ahead waits for its day");
  assert.equal(actionsDue({ ...base, notes: "- 1. Work decision, held to 2026-12-01." }), null, "the day it last chose was already chosen on");
  assert.equal(actionsDue({ ...base, around: [e("church:info"), e("town:area")] }), "around", "news around them, once QUIET_DAYS have passed");
  assert.equal(actionsDue({ ...base, lastChose: "2026-12-05", around: [e("church:info")] }), null, "news around them is not theirs, and waits like a send");
  assert.equal(actionsDue({ ...base, around: [e("note:2")] }), "around", "only their own entries are theirs");
});

test("a person who is away: follow-ups and days the notes name wait three days from the last choice, and a skipped day is caught up", () => {
  const away = { actionsSeen: new Set<string>(), lastChose: "2026-12-04", entries: [], around: [] };
  // Day 1 after it chose, the notes name that day: it waits.
  assert.equal(actionsDue({ ...away, notes: "- 1. Work, held to 2026-12-05.", today: "2026-12-05" }), null);
  assert.equal(actionsDue({ ...away, entries: [{ id: "sent:abcd1234", line: "x" }], notes: "", today: "2026-12-05" }), null, "an unanswered send waits too");
  // Day 3: a line naming today runs it, and so does one naming day 1, which was skipped.
  assert.equal(actionsDue({ ...away, notes: "- 1. Work, held to 2026-12-07.", today: "2026-12-07" }), "item_day");
  assert.equal(actionsDue({ ...away, notes: "- 1. Work, held to 2026-12-05.", today: "2026-12-07" }), "item_day", "a skipped day is caught up");
  assert.equal(actionsDue({ ...away, entries: [{ id: "sent:abcd1234", line: "x" }], notes: "", today: "2026-12-07" }), "unanswered");
  // Anything of theirs, or an answer, does not wait.
  assert.equal(actionsDue({ ...away, entries: [{ id: "answer:abcd1234", line: "x" }], notes: "", today: "2026-12-05" }), "answer");
  assert.equal(actionsDue({ ...away, entries: [{ id: "highlight:abcd1234", line: "x" }], notes: "", today: "2026-12-05" }), "theirs");
  // News around them waits as a send does.
  assert.equal(actionsDue({ ...away, around: [{ id: "church:info", line: "x" }], notes: "", today: "2026-12-05" }), null);
  assert.equal(actionsDue({ ...away, around: [{ id: "church:info", line: "x" }], notes: "", today: "2026-12-07" }), "around");
});

test("entries weigh by their kind", () => {
  const w = (id: string, line = id) => weightOf([{ id, line }]);
  assert.deepEqual(
    ["journal:a", "answer:a", "conversation:a", "checkin:a-1207", "note:a", "highlight:a", "reading:JHN.3.1207", "sent:a", "outreach:a", "church:info", "town:area", "season:a"].map((id) => w(id)),
    [5, 5, 4, 4, 3, 1, 1, 1, 1, 1, 1, 1],
  );
  assert.equal(w("activity:g1-check_in-1207", "x. They did it."), 3, "an activity they did something with");
  assert.equal(w("activity:g1-check_in-1207", "x. Not taken up yet."), 1, "an offer they have not touched");
  assert.equal(weightOf([{ id: "reading:a", line: "x" }, { id: "note:a", line: "x" }]), 4);
});

// One person's day: what the heartbeat, the quick pass and the actions step have seen, and what is new.
function day(entries: { id: string; line: string }[], state: { seenAt?: string | null; actionsAt?: string | null } = {}, around: { id: string; line: string }[] = []) {
  const old = ["journal:old"];
  const saved: SharedRecord[] = [
    { collection: "guide_file", id: "ideas.md", value: { path: "ideas.md", content: "1. **Plan:** work, 2026-12-20." }, updatedAt: NOW },
    ...(state.seenAt === null ? [] : [{ collection: "guide_state", id: "seen", value: { seen: old, updatedAt: state.seenAt ?? "2026-12-06T10:00:00.000Z" } as unknown, updatedAt: NOW }]),
    ...(state.actionsAt === null ? [] : [{ collection: "guide_state", id: "actions", value: { seen: old, updatedAt: state.actionsAt ?? "2026-12-06T10:00:00.000Z" } as unknown, updatedAt: NOW }]),
  ];
  let calls = 0;
  const h = harness("full", async () => (calls++, { output: [say("done")], usage: { input_tokens: 100, output_tokens: 50 } }), {
    listShared: async () => ({ records: saved, skipped: 0 }),
    renderEntries: () => ({ first: "Today is.", standing: [], entries: [{ id: "journal:old", line: "x" }, ...entries] }),
    aroundEntries: async () => around,
  });
  return { h, calls: () => calls };
}

const chapter = { id: "reading:JHN.3.1207", line: "[reading:JHN.3.1207] read John 3." };

test("only a chapter read: the heartbeat and the quick pass wait, the actions step runs as theirs", async () => {
  const beat = day([chapter]);
  assert.equal(await runGuideStep("heartbeat", "run-1", beat.h.deps), "nothing_new");
  assert.equal(beat.calls(), 0);
  assert.equal(beat.h.saves.length, 0, "the reading stays unseen and adds up towards the next heartbeat");
  assert.equal(JSON.parse(beat.h.logs[0]).weight, 1);
  assert.deepEqual(beat.h.ended, [], "the Workflow goes on to the actions step");

  const quick = day([chapter]);
  assert.equal(await runGuideStep("quick", "run-1", quick.h.deps), "nothing_new");
  assert.equal(quick.calls(), 0);

  const act = day([chapter]);
  assert.equal(await runGuideStep("actions", "run-1", act.h.deps), "ok");
  assert.equal((act.h.counted[0] as any).why, "theirs");
  assert.equal(JSON.parse(act.h.logs[0]).why, "theirs");
});

test("a journal entry: the heartbeat, the quick pass and the actions step all run", async () => {
  const journal = { id: "journal:j2", line: "[journal:j2] wrote." };
  const beat = day([journal]);
  assert.equal(await runGuideStep("heartbeat", "run-1", beat.h.deps), "ok");
  assert.equal(JSON.parse(beat.h.logs[0]).weight, 5);
  assert.equal(await runGuideStep("quick", "run-1", day([journal]).h.deps), "ok");
  const act = day([journal]);
  assert.equal(await runGuideStep("actions", "run-1", act.h.deps), "ok");
  assert.equal((act.h.counted[0] as any).why, "theirs");
});

test("light things add up to a heartbeat, and anything new wakes one three days after the last", async () => {
  const light = [chapter, { id: "highlight:h1", line: "x" }, { id: "reading:JHN.4.1207", line: "x" }, { id: "sent:s1", line: "x" }];
  assert.equal(await runGuideStep("heartbeat", "run-1", day(light.slice(0, 4)).h.deps), "nothing_new", "weight 4");
  assert.equal(await runGuideStep("heartbeat", "run-1", day([...light, { id: "outreach:o1", line: "x" }]).h.deps), "ok", "weight 5");
  // 10:00 UTC is the morning of that day in New York; today there is 7 December.
  assert.equal(await runGuideStep("heartbeat", "run-1", day([chapter], { seenAt: "2026-12-05T10:00:00.000Z" }).h.deps), "nothing_new", "two days");
  assert.equal(await runGuideStep("heartbeat", "run-1", day([chapter], { seenAt: "2026-12-04T10:00:00.000Z" }).h.deps), "ok", "three days");
  assert.equal(await runGuideStep("heartbeat", "run-1", day([], { seenAt: "2026-11-01T10:00:00.000Z" }).h.deps), "nothing_new", "nothing new at all");
  assert.equal(await runGuideStep("heartbeat", "run-1", day([chapter], { seenAt: null }).h.deps), "ok", "the first time");
});

test("news around them does not weigh towards a heartbeat; it is taken up with something weighty of theirs or three days after the last", async () => {
  const news = ["church:a", "church:b", "town:c", "town:d", "church:e", "town:f"].map((id) => ({ id, line: "x" }));
  const quiet = day([], {}, news);
  assert.equal(await runGuideStep("heartbeat", "run-1", quiet.h.deps), "nothing_new", "six pieces of news, the day after the last");
  assert.equal(JSON.parse(quiet.h.logs[0]).weight, 0);
  assert.equal(await runGuideStep("heartbeat", "run-1", day([{ id: "journal:j2", line: "x" }], {}, news).h.deps), "ok");
  assert.equal(await runGuideStep("heartbeat", "run-1", day([], { seenAt: "2026-12-04T10:00:00.000Z" }, news).h.deps), "ok", "three days");
});

test("a quick pass wakes for an answer or the person's own entries weighing three, not for a chapter or a highlight", async () => {
  const ran = async (entries: { id: string; line: string }[]) => runGuideStep("quick", "run-1", day(entries).h.deps);
  assert.equal(await ran([{ id: "answer:a1", line: "x" }]), "ok");
  assert.equal(await ran([{ id: "note:n1", line: "x" }]), "ok");
  assert.equal(await ran([{ id: "conversation:c1", line: "x" }]), "ok");
  assert.equal(await ran([chapter, { id: "highlight:h1", line: "x" }]), "nothing_new", "weight 2");
  assert.equal(await ran([chapter, { id: "highlight:h1", line: "x" }, { id: "highlight:h2", line: "x" }]), "ok", "weight 3");
  assert.equal(await ran([chapter, { id: "sent:s1", line: "x" }, { id: "outreach:o1", line: "x" }]), "nothing_new", "what the guide sent is not theirs");
});

test("a run always ends as done, skipped or failed", () => {
  assert.deepEqual(runEnd("ok"), { status: "done", error: null });
  assert.deepEqual(runEnd("no_actions_due"), { status: "done", error: null });
  assert.deepEqual(runEnd("nothing_new"), { status: "skipped", error: null });
  for (const code of ["failed", "no_grant", "missing", "not_running", "step_crashed"]) assert.deepEqual(runEnd(code), { status: "failed", error: code });
});

// The day's reading lead-ins, written on a full run by their own call before the actions loop.
const goal: SharedRecord = { collection: "goal", id: "goal-john-00000001", value: { title: "Read John", why: "To know him.", shape: "finish", status: "active", schedule: { books: ["JHN"], startDate: "2026-12-01", chaptersPerDay: 1 } }, updatedAt: NOW };
const leadIn = (day: string, ref: string, over: Record<string, unknown> = {}) => ({
  ...sendArgs,
  idea: "daily reading",
  thread: "reading",
  day,
  time: "11:00",
  surface: "reading",
  matters: 2,
  opening: [{ kind: "text", text: "This chapter keeps the feast in view. Read for what Jesus says about who he is.", block: null }],
  choices: [],
  plan: { after: "", until: day, guess: "", learns: "", why: "w" },
  activity: JSON.stringify({ type: "reading", goal_id: "goal-john-00000001", payload: { ref, focus: "Who he is.", notes: [] } }),
  ...over,
});

/** A model that writes each lead-in it is asked for (the forced send_action calls) and answers the loop from `loop`; `events` keeps the order of calls and saves. */
function withLeadIns(loop: any[][] | null, events: string[], over: (h: ReturnType<typeof harness>) => Partial<StepDeps> = () => ({})) {
  const loopInputs: string[] = [];
  let i = 0;
  const model: ModelCall = async (body: any) => {
    if (body.tool_choice) {
      events.push("lead_in");
      const [, day, ref] = JSON.stringify(body.input).match(/Write the lead-in for (\d{4}-\d{2}-\d{2}): (JHN:\d+)/)!;
      return { output: [call("send_action", leadIn(day, ref))], usage: { input_tokens: 100, output_tokens: 50 } };
    }
    events.push("loop");
    if (!loop) throw new Error(`timeout while writing about ${SECRET}`);
    if (i === 0) loopInputs.push(body.input[0].content);
    return { output: loop[i++] ?? [say("done")], usage: { input_tokens: 100, output_tokens: 50 } };
  };
  const h = harness("full", model);
  Object.assign(h.deps, {
    listShared: async () => ({ records: [...records, goal], skipped: 0 }),
    resolveCard: async (_u: string, json: string, kind: string, blockId: string) => ({ ok: true, block: { id: blockId, ...JSON.parse(json), kind } }),
    saveShared: async (_u: string, _k: Buffer, writes: any[]) => (events.push(`save:${writes.length}`), void h.saves.push(writes)),
    ...over(h),
  });
  return { h, loopInputs };
}

test("a full run's actions step writes the missing lead-ins first, saves them and their notifications, records them under lead_in, and its loop sees them planned", async () => {
  const events: string[] = [];
  const { h, loopInputs } = withLeadIns([[say("done")]], events);
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "ok");
  assert.deepEqual(events, ["lead_in", "lead_in", "lead_in", "save:3", "loop", "save:1"], "today to two days ahead, saved before the loop starts");
  assert.deepEqual(h.saves[0].map((w) => [w.collection, (w.value as any).day, (w.value as any).surface]), [["guide_action", "2026-12-07", "reading"], ["guide_action", "2026-12-08", "reading"], ["guide_action", "2026-12-09", "reading"]]);
  // Nothing else is planned on those days, so each keeps its notification, at its day and time.
  assert.deepEqual(h.sends.map((s) => s.sendAt.toISOString()), ["2026-12-07T16:00:00.000Z", "2026-12-08T16:00:00.000Z", "2026-12-09T16:00:00.000Z"]);
  assert.equal(h.sends[0].sealed, `sealed(9:guide_push/user-1:${(h.saves[0][0].value as any).id})`);
  assert.match(loopInputs[0], /Mon 2026-12-07: John 7 \(JHN:7\)\. Lead-in planned\./);
  assert.match(loopInputs[0], /# ALREADY PLANNED\n\n- 2026-12-07 11:00, reading:goal-john-00000001: daily reading \(with a notification\)/);
  const [leadIns, actions] = h.counted as any[];
  assert.deepEqual([leadIns.step, leadIns.rounds, leadIns.actionsSaved, leadIns.inputTokens, leadIns.leadInsMissing], ["lead_in", 3, 3, 300, 0]);
  assert.equal(actions.step, "actions");
  assert.ok(!h.logs.some(readable));
});

test("the lead-ins are written even when the actions loop does not run", async () => {
  const events: string[] = [];
  const quiet = [
    ...records.filter((r) => r.collection !== "guide_file"),
    goal,
    { collection: "guide_state", id: "actions", value: { seen: ["journal:old", "journal:j1", "church:info"] }, updatedAt: NOW },
  ];
  const { h } = withLeadIns([], events, () => ({ listShared: async () => ({ records: quiet, skipped: 0 }) }));
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "no_actions_due");
  assert.deepEqual(events, ["lead_in", "lead_in", "lead_in", "save:3"]);
  assert.equal(h.sends.length, 3);
  assert.deepEqual((h.counted as any[]).map((c) => c.step), ["lead_in", "actions"]);
});

test("a loop that fails after the lead-ins keeps them", async () => {
  const events: string[] = [];
  const { h } = withLeadIns(null, events);
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "failed");
  assert.deepEqual(events, ["lead_in", "lead_in", "lead_in", "save:3", "loop"]);
  assert.equal(h.sends.length, 3);
  assert.equal((h.counted[0] as any).step, "lead_in");
  assert.deepEqual(h.ended, [{ status: "failed", error: "actions:model_failed" }]);
});

test("a lead-in call that fails is recorded by its code, and the actions step goes on", async () => {
  const events: string[] = [];
  const { h } = withLeadIns([[say("done")]], events, () => ({
    callModel: async (body: any) => {
      if (body.tool_choice) throw new Error(`timeout while writing about ${SECRET}`);
      return { output: [say("done")], usage: { input_tokens: 100, output_tokens: 50 } };
    },
  }));
  assert.equal(await runGuideStep("actions", "run-1", h.deps), "ok");
  assert.deepEqual((h.counted as any[]).map((c) => [c.step, c.error]), [["lead_in", "model_failed"], ["actions", undefined]]);
  assert.equal(h.saves.length, 1, "only the loop's save");
  assert.ok(!h.logs.some(readable) && !h.counted.some((c) => readable(JSON.stringify(c))));
  assert.deepEqual(h.ended, []);
});

test("no lead-ins are written by a heartbeat, a quick pass or a light pass", async () => {
  for (const kind of ["heartbeat", "quick", "light"] as const) {
    const events: string[] = [];
    const { h } = withLeadIns([[say("done")]], events);
    assert.equal(await runGuideStep(kind, "run-1", h.deps), "ok");
    assert.ok(!events.includes("lead_in"), kind);
    assert.ok(!(h.counted as any[]).some((c) => c.step === "lead_in"));
  }
});
