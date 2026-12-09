// The guide's cron, plans and caps, and the phone's state and nudge requests, with an in-memory
// store (heartbeat-agent-contract.md §7, §10). Invented data only. Importing the heartbeat's rules
// opens the KV client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getKVClient } from "@/lib/kv";
import type { PushPayload } from "@/lib/apns";
import { runGuideCron, type CronDeps } from "./cron";
import { isGuideAgentEnabled, modelFor } from "./config";
import { nudge } from "./stateApi";
import type { ClaimedPerson, DueSend, GuideStateRow, GuideStore } from "./store";
import { capReached, nextDue, nextQuick, nudgeAt } from "./tiers";

after(() => getKVClient().disconnect?.());

const NOW = new Date("2026-12-07T15:00:00Z"); // 10:00 in New York
const TZ = "America/New_York";
const min = (n: number) => new Date(NOW.getTime() + n * 60_000);

type Send = { id: string; userId: string; sealed: string; sendAt: Date; state: string };

class FakeStore implements GuideStore {
  sends: Send[] = [];
  due: ClaimedPerson[] = [];
  push = new Map<string, boolean>();
  runs: { id: string; userId: string; tier: string; kind: string; nextRunAt: Date; nextQuickAt?: Date | null; runsToday: number; status: string; error: string | null; startedAt?: Date }[] = [];
  quickAt = new Map<string, Date>();
  claims = new Map<string, Date | null>();
  released: { userId: string; nextRunAt: Date }[] = [];
  state = new Map<string, GuideStateRow>();
  grantsSwept = 0;
  async getState(userId: string) {
    return this.state.get(userId) ?? null;
  }
  async putState(userId: string, input: { timezone: string; sendTimes: Date[]; pushEnabled: boolean }, now: Date) {
    const row = { quietStart: "21:30", quietEnd: "07:00", nextRunAt: now, lastRunAt: null, ...this.state.get(userId), ...input };
    this.state.set(userId, row);
    return row;
  }
  async nudge(userId: string, at: Date) {
    if (!this.state.get(userId)) return false;
    const was = this.quickAt.get(userId);
    this.quickAt.set(userId, was && was < at ? was : at);
    return true;
  }
  async grantExpiresAt() {
    return null;
  }
  async sweepLapsedGrants() {
    return ++this.grantsSwept;
  }
  async expireLateSends(lateBefore: Date) {
    const late = this.sends.filter((s) => s.state === "pending" && s.sendAt < lateBefore);
    late.forEach((s) => (s.state = "expired"));
    return late.length;
  }
  async claimDueSends(now: Date, notBefore: Date): Promise<DueSend[]> {
    const due = this.sends.filter((s) => s.state === "pending" && s.sendAt <= now && s.sendAt >= notBefore);
    due.forEach((s) => (s.state = "sent"));
    return due.map((s) => ({ id: s.id, userId: s.userId, sealed: s.sealed, sendAt: s.sendAt, pushEnabled: this.push.get(s.userId) ?? true }));
  }
  async markSend(id: string, state: "held" | "pending") {
    this.sends.find((s) => s.id === id)!.state = state;
  }
  async claimDue() {
    return this.due.splice(0);
  }
  async openRun(userId: string, run: { tier: string; kind: string; nextRunAt: Date; nextQuickAt: Date | null; runsToday: number }) {
    const id = `run-${this.runs.length + 1}`;
    this.runs.push({ id, userId, ...run, status: "queued", error: null });
    return id;
  }
  async endStaleRuns(startedBefore: Date) {
    const stale = this.runs.filter((r) => (r.status === "queued" || r.status === "running") && r.startedAt && r.startedAt < startedBefore);
    for (const r of stale) {
      r.status = "failed";
      r.error ??= "stale";
      this.claims.set(r.userId, null);
    }
    return stale.length;
  }
  async release(userId: string, nextRunAt: Date) {
    this.released.push({ userId, nextRunAt });
  }
  async loadRun() {
    return null;
  }
  async markRunning() {
    return null;
  }
  async addCounts() {}
  async countPass() {}
  async createSends() {}
  async endRun(runId: string, status: string, error: string | null) {
    const run = this.runs.find((r) => r.id === runId)!;
    run.status = status;
    run.error = error;
  }
}

const person = (userId: string, over: Partial<ClaimedPerson> = {}): ClaimedPerson => ({ userId, timezone: TZ, nextRunAt: min(-1), lastRunAt: null, runsToday: 0, dayKey: null, passesThisMonth: 0, monthKey: null, ...over });

function deps(store: FakeStore, over: Partial<CronDeps> = {}) {
  const pushed: { tokens: string[]; payload: PushPayload }[] = [];
  const started: string[] = [];
  const logs: string[] = [];
  const d: CronDeps = {
    store,
    enabled: true,
    isPlus: async (userId) => userId.startsWith("plus"),
    startWorkflow: async (runId) => void started.push(runId),
    push: {
      tokensFor: async (userId) => (userId === "no-device" ? [] : ["abc123"]),
      send: async (tokens, payload) => (pushed.push({ tokens, payload }), { successCount: 1, failedTokens: [] }),
      cleanup: async () => {},
    },
    log: (e) => logs.push(JSON.stringify(e)),
    now: () => NOW,
    ...over,
  };
  return { d, pushed, started, logs };
}

test("off: only the lapsed grants are swept; nothing is sent or started", async () => {
  const store = new FakeStore();
  store.sends.push({ id: "s1", userId: "plus-1", sealed: "x", sendAt: min(-1), state: "pending" });
  store.due.push(person("plus-1"));
  const { d, pushed, started } = deps(store, { enabled: false });
  const summary = await runGuideCron(d);
  assert.equal(summary.lapsed, 1);
  assert.deepEqual([pushed.length, started.length, store.sends[0].state], [0, 0, "pending"]);
});

test("due sends go out sealed as they are, under the neutral alert; late ones expire; push off or no device holds them", async () => {
  const store = new FakeStore();
  store.sends.push(
    { id: "due", userId: "plus-1", sealed: "SEALED-1", sendAt: min(-5), state: "pending" },
    { id: "late", userId: "plus-1", sealed: "SEALED-2", sendAt: min(-61), state: "pending" },
    { id: "later", userId: "plus-1", sealed: "SEALED-3", sendAt: min(30), state: "pending" },
    { id: "off", userId: "plus-off", sealed: "SEALED-4", sendAt: min(-1), state: "pending" },
    { id: "none", userId: "no-device", sealed: "SEALED-5", sendAt: min(-1), state: "pending" }
  );
  store.push.set("plus-off", false);
  const { d, pushed, logs } = deps(store);
  const summary = await runGuideCron(d);
  assert.deepEqual(Object.fromEntries(store.sends.map((s) => [s.id, s.state])), { due: "sent", late: "expired", later: "pending", off: "held", none: "held" });
  assert.equal(pushed.length, 1);
  assert.deepEqual(pushed[0].payload.data, { type: "guide_push", v: "1", sealed: "SEALED-1" });
  assert.equal(pushed[0].payload.title, "Lumen");
  assert.equal(pushed[0].payload.expiresAt?.toISOString(), min(55).toISOString());
  assert.deepEqual([summary.sent, summary.expired, summary.held], [1, 1, 2]);
  assert.ok(!logs.some((l) => l.includes("SEALED")));
});

test("a send Apple did not take goes back to pending, to try again", async () => {
  const store = new FakeStore();
  store.sends.push({ id: "s", userId: "plus-1", sealed: "x", sendAt: min(-1), state: "pending" });
  const { d } = deps(store, { push: { tokensFor: async () => ["t"], send: async () => ({ successCount: 0, failedTokens: ["t"] }), cleanup: async () => {} } });
  const summary = await runGuideCron(d);
  assert.equal(store.sends[0].state, "pending");
  assert.equal(summary.unsent, 1);
});

test("claimed people get a run by plan: Plus a full run due again at 05:00 local or a quick pass, free a light pass a week on", async () => {
  const store = new FakeStore();
  // plus-2 and free-2 were claimed before their full run is due: for a quick pass, which is Plus only.
  store.due.push(person("plus-1"), person("free-1"), person("plus-2", { nextRunAt: min(600) }), person("free-2", { nextRunAt: min(600) }));
  const { d, started } = deps(store);
  const summary = await runGuideCron(d);
  assert.deepEqual(started, ["run-1", "run-2", "run-3"]);
  assert.deepEqual(
    store.runs.map((r) => [r.userId, r.tier, r.kind, r.nextRunAt.toISOString(), r.nextQuickAt?.toISOString() ?? null, r.runsToday]),
    [
      // A quick pass may look three hours on: 13:00 in New York.
      ["plus-1", "plus", "full", "2026-12-08T10:00:00.000Z", "2026-12-07T18:00:00.000Z", 1],
      ["free-1", "free", "light", "2026-12-14T15:00:00.000Z", null, 1],
      ["plus-2", "plus", "quick", min(600).toISOString(), "2026-12-07T18:00:00.000Z", 1],
    ]
  );
  assert.deepEqual(store.released.map((r) => [r.userId, r.nextRunAt.toISOString()]), [["free-2", min(600).toISOString()]]);
  assert.equal(summary.started, 3);
});

test("caps: Plus twelve runs a local day, free four passes a local month; a capped person is put back", async () => {
  const store = new FakeStore();
  store.due.push(person("plus-1", { dayKey: "2026-12-07", runsToday: 12 }), person("free-1", { monthKey: "2026-12", passesThisMonth: 4 }), person("plus-2", { dayKey: "2026-12-06", runsToday: 12 }));
  const { d, started } = deps(store);
  const summary = await runGuideCron(d);
  assert.equal(summary.capped, 2);
  assert.deepEqual(store.released.map((r) => r.userId), ["plus-1", "free-1"]);
  assert.deepEqual(started, ["run-1"]);
  assert.equal(store.runs[0].runsToday, 1, "a new day starts the count again");
});

test("a Workflow that will not start fails its run by code", async () => {
  const store = new FakeStore();
  store.due.push(person("plus-1"));
  const { d } = deps(store, {
    startWorkflow: async () => {
      throw new RangeError("nope");
    },
  });
  const summary = await runGuideCron(d);
  assert.deepEqual([store.runs[0].status, store.runs[0].error, summary.failed], ["failed", "start:RangeError", 1]);
});

test("plan rules: due times, caps and the nudge", () => {
  assert.equal(nextDue("plus", NOW, TZ).toISOString(), "2026-12-08T10:00:00.000Z");
  assert.equal(nextDue("plus", new Date("2026-12-07T08:00:00Z"), TZ).toISOString(), "2026-12-07T10:00:00.000Z");
  assert.equal(capReached("plus", person("p", { dayKey: "2026-12-07", runsToday: 11 }), NOW), false);
  assert.equal(capReached("free", person("f", { monthKey: "2026-11", passesThisMonth: 4 }), NOW), false);
  assert.equal(nudgeAt(NOW, null).toISOString(), NOW.toISOString());
  assert.equal(nudgeAt(NOW, min(-30)).toISOString(), NOW.toISOString());
  assert.equal(nudgeAt(NOW, min(-5)).toISOString(), min(5).toISOString());
  // Quick passes look three hours on, between 08:00 and 21:00 in their day.
  assert.equal(nextQuick(NOW, TZ).toISOString(), "2026-12-07T18:00:00.000Z");
  assert.equal(nextQuick(new Date("2026-12-08T00:30:00Z"), TZ).toISOString(), "2026-12-08T13:00:00.000Z", "19:30 plus three hours is past 21:00: 08:00 next day");
  assert.equal(nextQuick(new Date("2026-12-07T08:00:00Z"), TZ).toISOString(), "2026-12-07T13:00:00.000Z", "03:00 plus three hours is before 08:00: 08:00 that day");
  assert.equal(modelFor("free", { GUIDE_LIGHT_MODEL: "small-model" }), "small-model");
  assert.notEqual(modelFor("free", {}), "");
  assert.equal(isGuideAgentEnabled({ GUIDE_AGENT_ENABLED: "true" }), true);
  assert.equal(isGuideAgentEnabled({}), false);
});

test("a nudge is Plus only, and brings a quick pass no sooner than ten minutes after the last run", async () => {
  const store = new FakeStore();
  const env = { GUIDE_AGENT_ENABLED: "true" };
  await store.putState("plus-1", { timezone: TZ, sendTimes: [], pushEnabled: true }, min(-600));
  store.state.get("plus-1")!.nextRunAt = min(600);
  store.state.get("plus-1")!.lastRunAt = min(-5);
  const isPlus = async (u: string) => u.startsWith("plus");
  assert.equal(await nudge({ store, isPlus, env }, "free-1", NOW), "not_plus");
  assert.equal(await nudge({ store, isPlus, env: {} }, "plus-1", NOW), "off");
  assert.equal(await nudge({ store, isPlus, env }, "plus-9", NOW), "no_state");
  assert.equal(await nudge({ store, isPlus, env }, "plus-1", NOW), "nudged");
  assert.equal(store.quickAt.get("plus-1")!.toISOString(), min(5).toISOString());
  assert.equal(store.state.get("plus-1")!.nextRunAt.toISOString(), min(600).toISOString(), "the full run keeps its time");
});

test("a run still queued or running half an hour after it started ends as failed, stale, and its person is released", async () => {
  const store = new FakeStore();
  const run = (id: string, userId: string, status: string, minutesAgo: number) =>
    ({ id, userId, tier: "plus", kind: "full", nextRunAt: NOW, runsToday: 1, status, error: null, startedAt: min(-minutesAgo) });
  store.runs.push(run("old-running", "plus-1", "running", 31), run("old-queued", "plus-2", "queued", 45), run("young", "plus-3", "running", 29), run("done", "plus-4", "done", 90));
  for (const r of store.runs) store.claims.set(r.userId, min(10));
  const summary = await runGuideCron(deps(store).d);
  assert.equal(summary.stale, 2);
  assert.deepEqual(store.runs.map((r) => [r.id, r.status, r.error]), [["old-running", "failed", "stale"], ["old-queued", "failed", "stale"], ["young", "running", null], ["done", "done", null]]);
  assert.deepEqual([...store.claims].filter(([, at]) => at === null).map(([u]) => u), ["plus-1", "plus-2"]);
});

test("off: no run is swept as stale", async () => {
  const store = new FakeStore();
  store.runs.push({ id: "r", userId: "plus-1", tier: "plus", kind: "full", nextRunAt: NOW, runsToday: 1, status: "running", error: null, startedAt: min(-60) });
  await runGuideCron(deps(store, { enabled: false }).d);
  assert.equal(store.runs[0].status, "running");
});
