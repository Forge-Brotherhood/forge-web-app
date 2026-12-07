// Runs without a database or network. Importing uiBlocks opens a Redis client, which is closed after the
// tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { HandedOut } from "@/lib/church/chatChurch";
import { churchEntries, townEntries } from "./entries";
import { CHURCH, FINDS, NOW, TOWN } from "./fixtures";
import { checkSetItem, currentSet, urlsIn, weekKey, type SetContext } from "./set";

after(() => getKVClient().disconnect?.());

const entries = [...churchEntries(CHURCH, "2026-12-07", "A church in the town: Cedar Lane Fellowship."), ...townEntries(TOWN, FINDS, NOW)];
const handedOut: HandedOut = { church: { name: CHURCH.name, host: CHURCH.host }, items: new Map(CHURCH.items.map((it) => [it.id, it])) };
const ctx: SetContext = { entries: new Map(entries.map((e) => [e.id, e])), handedOut: [handedOut], today: "2026-12-07", now: NOW };

const good = (over: Record<string, unknown> = {}) => ({
  sources: ["town:evt-aaaa1111"],
  idea: "A lantern walk in the park",
  thread: "lantern walk",
  push: { title: "A lantern walk on Saturday", body: "Riverside Park, free, 5pm." },
  card: { title: "Lantern Walk", body: "A free walk with lanterns in Riverside Park.", chips: [{ source: "label", text: "Maple Hollow" }] },
  opening: [
    { kind: "text", text: "There is a lantern walk in Riverside Park this Saturday.\n\n### What it is\nA walk for families. Source: https://parks.example.org/lantern-walk" },
    { kind: "block", block: { kind: "table", title: "The walk", columns: ["", "Details"], rows: [{ cells: ["When", "Saturday 5pm"] }, { cells: ["Cost", "Free"] }] } },
    { kind: "block", block: { kind: "prayer_card", body: "Lord, light our way as we walk together this evening, and make us glad of one another." } },
  ],
  choices: ["I'll go", "Not for me"],
  plan: { after: "If they go, ask how it was.", until: "2026-12-12", learns: "", why: "Time together outdoors [town:evt-aaaa1111]." },
  ...over,
});

test("a good item becomes an action in the contract's shape", async () => {
  const check = await checkSetItem(good(), ctx);
  assert.equal(check.ok, true);
  if (!check.ok) return;
  assert.deepEqual(check.sourceItemIds, ["town:aaaa1111bbbb2222cccc3333"]);
  const a = check.action;
  assert.equal(a.surface, "conversation");
  assert.equal(a.target, null);
  assert.equal(a.activity, null);
  assert.equal(a.opening[1].kind, "block");
  assert.equal(a.opening[1].kind === "block" && a.opening[1].block.kind, "table");
  for (const gone of ["id", "runId", "day", "time", "follows"]) assert.equal(gone in a, false);
  assert.equal("guess" in a.plan, false);
});

test("a church_item card names its entry and is filled from the church's item", async () => {
  const check = await checkSetItem(
    good({ sources: ["church:way-wayfoodp"], opening: [{ kind: "text", text: "Cedar Lane Fellowship's pantry team needs hands." }, { kind: "block", block: { kind: "church_item", itemId: "church:way-wayfoodp" } }], plan: { after: "a", until: "2026-12-20", why: "w" } }),
    ctx
  );
  assert.equal(check.ok, true);
  if (!check.ok) return;
  const block = check.action.opening[1].kind === "block" ? (check.action.opening[1].block as any) : null;
  assert.equal(block.itemId, "wayfoodpantry001");
  assert.equal(block.url, "https://cedarlane.example.org/serve/pantry");
  assert.deepEqual(check.sourceItemIds, ["church:wayfoodpantry001"]);
});

test("every address must come from the store", async () => {
  const invented = good({ opening: [{ kind: "text", text: "Tickets at https://tickets.example.com/lanterns and https://parks.example.org/lantern-walk" }] });
  assert.deepEqual(await checkSetItem(invented, ctx), { ok: false, reason: "an address is not one the entries give" });
  const inCard = good({ card: { title: "Walk", body: "See https://elsewhere.example.net", chips: [] } });
  assert.equal((await checkSetItem(inCard, ctx)).ok, false);
  // A trailing slash or full stop does not make a known address unknown.
  const tidy = good({ opening: [{ kind: "text", text: "Details at https://parks.example.org/lantern-walk/." }] });
  assert.equal((await checkSetItem(tidy, ctx)).ok, true);
});

test("an item must give its source's address", async () => {
  const silent = good({ opening: [{ kind: "text", text: "There is a lantern walk this Saturday." }] });
  assert.deepEqual(await checkSetItem(silent, ctx), { ok: false, reason: "the item does not give its source's address" });
});

test("refusals: sources, blocks, choices, dates and lock-screen wording", async () => {
  const reason = async (over: Record<string, unknown>) => {
    const c = await checkSetItem(good(over), ctx);
    return c.ok ? "ok" : c.reason;
  };
  assert.match(await reason({ sources: ["town:evt-nothere"] }), /^sources/);
  assert.match(await reason({ sources: ["town:area"] }), /^sources/);
  assert.match(await reason({ opening: [{ kind: "text", text: "https://parks.example.org/lantern-walk" }, { kind: "block", block: { kind: "goal_progress", goalId: "g" } }] }), /^opening card refused/);
  assert.match(await reason({ opening: [{ kind: "text", text: "https://parks.example.org/lantern-walk" }, { kind: "block", block: { kind: "table", title: "x", columns: ["a"], rows: [] } }] }), /^opening card refused/);
  assert.match(await reason({ opening: [{ kind: "text", text: `https://parks.example.org/lantern-walk ${"x".repeat(6001)}` }] }), /over 6000/);
  assert.match(await reason({ choices: ["Yes"] }), /^choices/);
  assert.match(await reason({ plan: { after: "a", until: "2026-12-01", why: "w" } }), /^plan.until/);
  assert.match(await reason({ plan: { after: "a", until: "2027-02-01", why: "w" } }), /^plan.until/);
  assert.match(await reason({ push: { title: "Don't give up", body: "You missed the last one." } }), /lock screen/);
  assert.match(await reason({ card: { title: "After the funeral", body: "A walk to help with grief.", chips: [] } }), /lock screen/);
  assert.match(await reason({ card: { title: "x", body: "y", chips: [{ source: "person", text: "z" }] } }), /chips/);
});

test("addresses are found anywhere in an action", () => {
  assert.deepEqual(urlsIn({ a: ["see (https://a.example.org/x)."], b: { c: "[x](https://b.example.org/)" } }), ["https://a.example.org/x", "https://b.example.org"]);
});

test("week keys are ISO weeks", () => {
  assert.equal(weekKey(new Date("2026-12-07T15:00:00Z")), "2026-W50");
  assert.equal(weekKey(new Date("2026-12-06T23:00:00Z")), "2026-W49");
  assert.equal(weekKey(new Date("2027-01-01T12:00:00Z")), "2026-W53");
});

test("the route's set leaves out another church's items and past ones", () => {
  const rows = [
    { id: "r1", action: { idea: "walk", plan: { until: "2026-12-12" } }, sourceItemIds: ["town:a"] },
    { id: "r2", action: { idea: "pantry", plan: { until: "2026-12-20" } }, sourceItemIds: ["church:wayfoodpantry001", "town:b"] },
    { id: "r3", action: { idea: "other church", plan: { until: "2026-12-20" } }, sourceItemIds: ["church:someoneelse"] },
    { id: "r4", action: { idea: "over", plan: { until: "2026-12-06" } }, sourceItemIds: ["town:c"] },
  ];
  const set = currentSet(rows, new Set(["wayfoodpantry001"]), "2026-12-07") as any[];
  assert.deepEqual(set.map((s) => [s.setItemId, s.idea]), [["r1", "walk"], ["r2", "pantry"]]);
});
