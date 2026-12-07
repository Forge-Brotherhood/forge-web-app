// The gather and the set with a fake model and a fake store: no database, network or model. Importing
// uiBlocks opens a Redis client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { KnowledgeModel, ModelCall } from "@/lib/church/knowledge/model";
import type { TownItemRow } from "./clean";
import { CHURCH, NOW, TOWN } from "./fixtures";
import { gatherTown, TOWN_RUN_CENTS, writeTownSet, type LoadedTownRun, type RunCounts, type TownStore } from "./run";
import type { SetAction } from "./set";

after(() => getKVClient().disconnect?.());

function fakeStore(run: Partial<LoadedTownRun> = {}) {
  const state = {
    run: { runId: "run-1", townId: "town-1", status: "running", costCents: 0, town: TOWN, ...run } as LoadedTownRun,
    items: [] as TownItemRow[],
    counts: {} as Record<string, number>,
    set: null as null | { weekKey: string; items: Array<{ action: SetAction; sourceItemIds: string[] }> },
  };
  const store: TownStore = {
    loadRun: async () => state.run,
    addCounts: async (_id, c: RunCounts) => {
      for (const [k, v] of Object.entries(c)) state.counts[k] = (state.counts[k] ?? 0) + (v ?? 0);
      state.run.costCents += c.costCents ?? 0;
    },
    replaceItems: async (_t, items) => void (state.items = items),
    around: async () => ({ items: state.items, churches: [CHURCH] }),
    saveSet: async (_t, weekKey, items) => void (state.set = { weekKey, items }),
    finish: async () => {},
  };
  return { state, store };
}

const usage = { input_tokens: 1000, output_tokens: 500 };
const finds = [
  { kind: "event", title: "Lantern Walk", when: "Saturday 12 December, 5pm", starts: "2026-12-12", ends: "2026-12-12", where: "Riverside Park", what: "A walk with lanterns ([x](https://parks.example.org/lantern-walk)).", cost: "free", ahead: "", url: "https://parks.example.org/lantern-walk?utm_source=openai" },
  { kind: "serve", title: "Winter Coat Drive", when: "Until 20 December", starts: "", ends: "2026-12-20", where: "Library", what: "Coats for children.", cost: "", ahead: "", url: "https://help.example.org/coats" },
  { kind: "event", title: "Last Year's Fair", when: "1 December", starts: "2026-12-01", ends: "2026-12-01", where: "", what: "", cost: "", ahead: "", url: "https://fair.example.org/" },
];

const item = (n: number, url: string, source: string) => ({
  sources: [source],
  idea: `idea ${n}`,
  thread: `thread ${n}`,
  push: { title: "On near you", body: "Free, this week." },
  card: { title: `Item ${n}`, body: "Something on near you.", chips: [] },
  opening: [{ kind: "text", text: `Something on near you. Source: ${url}` }],
  choices: ["I'll go", "Not for me"],
  plan: { after: "Ask how it went.", until: "2026-12-12", learns: "", why: `[${source}]` },
});

test("the gather searches with the brief, cleans the finds and replaces the town's items", async () => {
  const { state, store } = fakeStore();
  const calls: ModelCall[] = [];
  const model: KnowledgeModel = async (call) => {
    calls.push(call);
    return { json: { finds }, usage, searches: 6 };
  };
  assert.equal(await gatherTown("run-1", NOW, { model, store }), "gathered");
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].tools, [{ type: "web_search" }]);
  assert.match(calls[0].input, /^The place: Maple Hollow, Ohio, United States\nToday: Monday 7 December 2026$/);
  assert.match(calls[0].instructions, /You know nothing about any one person/);
  assert.deepEqual(state.items.map((i) => [i.title, i.url, i.what]), [
    ["Lantern Walk", "https://parks.example.org/lantern-walk", "A walk with lanterns"],
    ["Winter Coat Drive", "https://help.example.org/coats", "Coats for children"],
  ]);
  assert.equal(state.counts.itemsFound, 3);
  assert.equal(state.counts.itemsKept, 2);
  assert.equal(state.counts.searches, 6);
  assert.ok(state.counts.costCents > 6);
});

test("the gather does nothing for a run that is over or over budget", async () => {
  const model: KnowledgeModel = async () => assert.fail("no call");
  assert.equal(await gatherTown("run-1", NOW, { model, store: fakeStore({ status: "failed" }).store }), "not-running");
  assert.equal(await gatherTown("run-1", NOW, { model, store: fakeStore({ costCents: TOWN_RUN_CENTS }).store }), "over-budget");
});

test("the set keeps items that pass, refuses the rest and asks once more when too few pass", async () => {
  const { state, store } = fakeStore();
  await gatherTown("run-1", NOW, { model: async () => ({ json: { finds }, usage }), store });
  const walk = "https://parks.example.org/lantern-walk";
  const inputs: string[] = [];
  const model: KnowledgeModel = async (call) => {
    inputs.push(call.input);
    if (inputs.length === 1) {
      return {
        json: {
          items: [
            item(1, walk, "town:evt-" + state.items[0].id.slice(0, 8)),
            item(2, "https://cedarlane.example.org/serve/pantry", "church:way-wayfoodp"),
            item(3, "https://made-up.example.com/", "town:evt-" + state.items[0].id.slice(0, 8)),
            { ...item(4, walk, "town:evt-" + state.items[0].id.slice(0, 8)), thread: "Thread 1" },
          ],
        },
        usage,
      };
    }
    return { json: { items: [5, 6, 7].map((n) => item(n, "https://help.example.org/coats", "town:serve-" + state.items[1].id.slice(0, 8))) }, usage };
  };
  assert.equal(await writeTownSet("run-1", NOW, { model, store }), "written");
  assert.equal(inputs.length, 2);
  assert.match(inputs[0], /\[church:info-church00\] A church in the town: Cedar Lane Fellowship/);
  assert.match(inputs[0], /\[town:evt-[0-9a-f]{8}\] "Lantern Walk"/);
  assert.match(inputs[1], /an address is not one the entries give/);
  assert.match(inputs[1], /another item has the same thread/);
  assert.equal(state.set?.weekKey, "2026-W50");
  assert.deepEqual(state.set?.items.map((i) => i.action.idea), ["idea 1", "idea 2", "idea 5", "idea 6", "idea 7"]);
  assert.deepEqual(state.set?.items[1].sourceItemIds, ["church:wayfoodpantry001"]);
  assert.equal(state.counts.setItems, 5);
  assert.equal(state.counts.setRefused, 2);
});

test("the set is not written from too little, and stops at the cost cap", async () => {
  const empty = fakeStore();
  const noChurch: TownStore = { ...empty.store, around: async () => ({ items: [], churches: [] }) };
  assert.equal(await writeTownSet("run-1", NOW, { model: async () => assert.fail("no call"), store: noChurch }), "too-little");
  const spent = fakeStore({ costCents: TOWN_RUN_CENTS });
  assert.equal(await writeTownSet("run-1", NOW, { model: async () => assert.fail("no call"), store: spent.store }), "over-budget");
  assert.equal(spent.state.set, null);
});
