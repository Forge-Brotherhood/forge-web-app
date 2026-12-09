// A Workflow step with a fake vault, town and model (heartbeat-agent-contract.md §5, §10, §13): the
// folder, what was seen and the actions are saved in one call or not at all, the keys are zeroed, and
// nothing readable reaches a log, the run row or the step's result. Invented data only. Importing the
// card code opens the KV client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import type { SharedRecord } from "@/lib/guide/vault/sharedVault";
import { getKVClient } from "@/lib/kv";
import type { ModelCall } from "./model";
import { actionsDue, churchIdOf, runEnd, runGuideStep, type StepDeps } from "./run";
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
  const base = { actionsSeen: new Set(["note:1"]), entries: [{ id: "note:1" }], ideas: "1. **Plan:** work, 2026-12-11. sent 2026-12-01.", coming: [], today };
  assert.equal(actionsDue(base), null);
  assert.equal(actionsDue({ ...base, actionsSeen: null }), "first");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, { id: "answer:abcd1234" }] }), "answer");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, { id: "sent:abcd1234" }] }), "unanswered");
  assert.equal(actionsDue({ ...base, entries: [...base.entries, { id: "note:2" }] }), null, "a new note alone waits for the next day that is near");
  assert.equal(actionsDue({ ...base, ideas: "1. **Plan:** work, 2026-12-10. next follow-up 2026-12-10." }), "idea_day");
  assert.equal(actionsDue({ ...base, ideas: "**Opportunity:** on 2026-12-08 [note:1]" }), null, "only Plan lines count");
  const reading = { goalId: "g", day: "2026-12-08", refs: ["JHN:8"], ends: [] };
  assert.equal(actionsDue({ ...base, coming: [{ ...reading, leadIn: false }] }), "lead_in");
  assert.equal(actionsDue({ ...base, coming: [{ ...reading, leadIn: true }] }), null);
  assert.equal(actionsDue({ ...base, coming: [{ ...reading, day: "2026-12-09", leadIn: false }] }), null, "only today and tomorrow");
});

test("a run always ends as done, skipped or failed", () => {
  assert.deepEqual(runEnd("ok"), { status: "done", error: null });
  assert.deepEqual(runEnd("no_actions_due"), { status: "done", error: null });
  assert.deepEqual(runEnd("nothing_new"), { status: "skipped", error: null });
  for (const code of ["failed", "no_grant", "missing", "not_running", "step_crashed"]) assert.deepEqual(runEnd(code), { status: "failed", error: code });
});
