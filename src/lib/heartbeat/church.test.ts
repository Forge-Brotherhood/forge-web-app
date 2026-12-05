// Their church in the heartbeat (church-connector-plan.md §16), with a scripted model, a fixture church in
// place of the database, and the §16.5 fixtures. Importing the card code opens a Redis client, which is
// closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import { loadBeatChurch, type BeatChurch } from "@/lib/church/beatChurch";
import type { ChurchChatStore } from "@/lib/church/chatChurch";
import { applyBeat } from "./apply";
import { FIXTURE_CHURCH, FIXTURE_NOW, TIME_ZONE, entry, fixture, fixtureChurchStore, type Fixture } from "./fixtures";
import type { BeatModelInput } from "./model";
import { churchState, localParts, zonedInstant } from "./rules";
import { runBeat } from "./runBeat";
import { beatOutputSchema, briefSchema, type Brief } from "./schemas";

after(() => getKVClient().disconnect?.());

const TODAY = "2026-11-23";
const store = (church = FIXTURE_CHURCH): ChurchChatStore & { loads: string[] } => {
  const loads: string[] = [];
  return { loads, load: async (id) => (loads.push(id), id === "church-northside" ? church : null) };
};
const beatChurch = (over: Partial<BeatChurch> = {}): BeatChurch => ({ name: "Northside", host: null, stale: false, items: [], nextPassageKnown: true, latestKnown: true, companions: [], searchable: false, partial: false, ...over });
const localAt = (day: string, clock: string) => localParts(zonedInstant(day, clock, TIME_ZONE), TIME_ZONE);

// MARK: - churchState

test("churchState: each reason church news may not be raised", () => {
  const brief = fixture("church-invite-groups").brief;
  const today = localParts(FIXTURE_NOW, TIME_ZONE);
  assert.equal(churchState(brief, beatChurch(), today, false).canRaise, true);
  assert.equal(churchState(brief, null, today, false).why, "no_church");
  assert.equal(churchState(brief, beatChurch(), today, true).why, "care_or_gentle");
  assert.equal(churchState({ ...brief, church: { ...brief.church!, raise: false } }, beatChurch(), today, false).why, "raise_off");
  assert.equal(churchState(brief, beatChurch({ stale: true }), today, false).why, "stale_read");
  assert.equal(churchState(fixture("church-raised-last-week").brief, beatChurch(), today, false).why, "raised_recently");
  // A week on, it may be raised again.
  const weekOld = { ...brief, goals: [{ ...brief.goals[0], activities: [entry("g-account", "reflection", -8, "done", { occasion: { itemId: "m-mary" } })] }] };
  assert.equal(churchState(weekOld, beatChurch(), today, false).canRaise, true);
  assert.deepEqual(churchState(brief, beatChurch(), today, true).items, [], "nothing is handed out when it may not be raised");
});

test("churchState: the Sunday windows", () => {
  const brief = fixture("church-invite-groups").brief;
  const sunday = (day: string, clock: string, c = beatChurch()) => churchState(brief, c, localAt(day, clock), false).sunday;
  // 2026-11-27 is a Friday.
  assert.equal(sunday("2026-11-27", "16:59"), "none");
  assert.equal(sunday("2026-11-27", "17:00"), "ahead");
  assert.equal(sunday("2026-11-28", "12:00"), "ahead");
  assert.equal(sunday("2026-11-29", "08:59"), "ahead");
  assert.equal(sunday("2026-11-29", "10:00"), "none");
  assert.equal(sunday("2026-11-29", "13:00"), "after");
  assert.equal(sunday("2026-11-30", "09:00"), "after");
  assert.equal(sunday("2026-12-01", "23:59"), "after");
  assert.equal(sunday("2026-12-02", "08:00"), "none");
  assert.equal(sunday("2026-11-28", "12:00", beatChurch({ nextPassageKnown: false })), "none", "ahead needs the next passage");
  assert.equal(sunday("2026-11-30", "09:00", beatChurch({ latestKnown: false })), "none", "after needs the latest message");
});

// MARK: - The loader

test("the loader: current items only, never info, nothing raised in 60 days, and the church marked wanted", async () => {
  const brief = fixture("church-invite-groups").brief;
  const s = store();
  const church = (await loadBeatChurch(brief, FIXTURE_NOW, TODAY, s))!;
  assert.deepEqual(s.loads, ["church-northside"]);
  assert.equal(church.stale, false);
  assert.ok(church.items.every((i) => i.kind !== "info"));
  assert.ok(!church.items.some((i) => i.id === "e-past"), "an event that is over");
  assert.deepEqual(church.items.map((i) => i.id), ["s-nativity", "m-mary", "m-zechariah", "e-groups", "w-men"]);
  assert.equal(church.nextPassageKnown, true);
  assert.equal(church.latestKnown, true);

  const raised = { ...brief, goals: [{ ...brief.goals[0], activities: [entry("g-account", "invite", -50, "done", { occasion: { itemId: "e-groups" } })] }] };
  assert.ok(!(await loadBeatChurch(raised, FIXTURE_NOW, TODAY, store()))!.items.some((i) => i.id === "e-groups"), "raised 50 days ago");
  const longAgo = { ...brief, goals: [{ ...brief.goals[0], activities: [entry("g-account", "invite", -61, "done", { occasion: { itemId: "e-groups" } })] }] };
  assert.ok((await loadBeatChurch(longAgo, FIXTURE_NOW, TODAY, store()))!.items.some((i) => i.id === "e-groups"), "raised 61 days ago");
});

test("the loader: a stale read hands out nothing; no church, another status or an unreadable church gives none", async () => {
  const brief = fixture("church-invite-groups").brief;
  const stale = (await loadBeatChurch(brief, FIXTURE_NOW, TODAY, store({ ...FIXTURE_CHURCH, lastReadAt: new Date(FIXTURE_NOW.getTime() - 49 * 3_600_000) })))!;
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.items, []);
  const s = store();
  assert.equal(await loadBeatChurch({ goals: brief.goals, church: { status: "not_now" } }, FIXTURE_NOW, TODAY, s), null);
  assert.equal(await loadBeatChurch({ ...brief, church: undefined }, FIXTURE_NOW, TODAY, s), null);
  assert.deepEqual(s.loads, [], "nothing is loaded without a church to read");
  assert.equal(await loadBeatChurch(brief, FIXTURE_NOW, TODAY, store({ ...FIXTURE_CHURCH, status: "unreadable" })), null);
});

// MARK: - A beat

const beat = async (f: Fixture, raw: unknown) => {
  const calls: BeatModelInput[] = [];
  const output = await runBeat(f.brief, FIXTURE_NOW, { trigger: f.trigger, callModel: async (input) => (calls.push(input), raw), churchStore: fixtureChurchStore(f) });
  assert.ok(beatOutputSchema.safeParse(output).success);
  return { output, calls, codes: output.meta.dropped.map((d) => d.code) };
};

const INVITE = {
  goalId: "g-account",
  reason: "rhythm",
  type: "invite",
  payload: { itemId: "e-groups" },
  message: "Northside's site lists an evening for meeting the small group leaders and finding a group, which is close to what you said you were hoping for.",
};

test("an accountability goal and a small-groups evening: one invite, with its card filled and its occasion written, and no notification", async () => {
  const { output, calls, codes } = await beat(fixture("church-invite-groups"), { posts: [{ ...INVITE, notify: { text: "Something from Northside" } }] });
  assert.match(calls[0].user, /CHURCH: their home church is Northside Community Church/);
  assert.match(calls[0].user, /"itemId":"e-groups"/);
  assert.ok(!calls[0].user.includes('"church":{'), "the brief's church is not shown as such");
  assert.equal(output.posts.length, 1);
  const post = output.posts[0];
  assert.equal(post.card?.kind, "church_item");
  assert.equal((post.card as any).title, "Small Groups Evening");
  assert.deepEqual(post.occasion, { itemId: "e-groups", line: "For Small Groups Evening at Northside Community Church" });
  assert.equal(post.notify, undefined);
  assert.ok(codes.includes("church_no_notify"));
  const created = output.activities.find((a) => a.action === "create")!;
  assert.equal(created.action === "create" && created.activity.type, "invite");
  assert.deepEqual(created.action === "create" && created.activity.occasion, post.occasion);
});

test("one church item per beat; an item not handed out, or an invite for something that is not ahead, is refused", async () => {
  const f = fixture("church-invite-groups");
  const second = { goalId: "g-account", reason: "rhythm", type: "invite", payload: { itemId: "w-men" }, message: INVITE.message };
  // Two posts to one goal are already refused; a church-led plan item after a church-led post is refused by the cap.
  const capped = await beat(f, { posts: [INVITE], plan: [{ action: "create", goalId: "g-account", type: "reflection", date: "2026-11-25", occasion: { itemId: "m-mary" } }] });
  assert.deepEqual(capped.codes, ["church_one_per_beat"]);
  assert.deepEqual((await beat(f, { posts: [{ ...second, payload: { itemId: "e-past" } }] })).codes, ["church_item_not_handed"]);
  assert.deepEqual((await beat(f, { posts: [{ ...second, payload: { itemId: "m-mary" } }] })).codes, ["invite_not_event_or_way"]);
  assert.deepEqual((await beat(f, { posts: [{ ...second, payload: { itemId: "i-visit" } }] })).codes, ["church_item_not_handed"]);
  assert.equal((await beat(f, { posts: [second] })).output.posts.length, 1, "an undated way is fine");
});

test("an occasion: a reading must read the item's passage, and only some types may carry one", async () => {
  const f = fixture("church-invite-groups");
  const reflection = { goalId: "g-account", reason: "rhythm", type: "reflection", payload: { prompt: "Where do you most want someone to know the real you?" }, message: "One question to sit with, alongside the series on Luke at Northside.", occasion: { itemId: "s-nativity" } };
  const kept = await beat(f, { posts: [reflection] });
  assert.deepEqual(kept.output.posts[0].occasion, { itemId: "s-nativity", line: "Alongside The Nativity at Northside Community Church" });
  assert.deepEqual((kept.output.posts[0].card as any).occasion, kept.output.posts[0].occasion);
  assert.deepEqual((await beat(f, { posts: [{ ...reflection, occasion: { itemId: "nope" } }] })).codes, ["church_item_not_handed"]);
  const step = { goalId: "g-account", reason: "rhythm", type: "step", payload: { ref: "MRK:4" }, message: "One small thing from Mark 4.", occasion: { itemId: "s-nativity" } };
  assert.deepEqual((await beat({ ...f, brief: { ...f.brief, pulse: { ...f.brief.pulse, passagesRead: ["MRK:4"] } } }, { posts: [step] })).codes, ["occasion_not_for_type"]);
});

test("a reading with an occasion must be one of the item's passages", async () => {
  const f = fixture("church-invite-groups");
  const reading = (ref: string) => ({ goalId: "g-account", reason: "rhythm", type: "reading", payload: { ref }, message: "Northside's next message is in Luke 1, where the angel comes to Mary.", occasion: { itemId: "m-mary" } });
  const kept = await beat(f, { posts: [reading("LUK:1:26-38")] });
  assert.equal(kept.output.posts.length, 1, kept.codes.join(","));
  assert.equal((kept.output.posts[0].card as any).occasion.line, "Alongside Let It Be to Me at Northside Community Church");
  assert.deepEqual((await beat(f, { posts: [reading("LUK:2:1-20")] })).codes, ["occasion_passage_mismatch"]);
});

test("a church-led post holds no date, day, time or number, and never says they went or missed", async () => {
  const f = fixture("church-invite-groups");
  const say = async (message: string) => (await beat(f, { posts: [{ ...INVITE, message }] })).codes;
  assert.deepEqual(await say("Northside's site lists a small groups evening this Thursday."), ["church_when_in_message"]);
  assert.deepEqual(await say("Northside's site lists a small groups evening at 7."), ["figures_in_message"], "digits are refused for every post");
  assert.deepEqual(await say("Northside's site lists a small groups evening at noon."), ["church_when_in_message"]);
  assert.deepEqual(await say("Northside's site lists a small groups evening tomorrow."), ["church_when_in_message"]);
  assert.deepEqual(await say("Since you were there, Northside's small groups evening may suit you."), ["church_attendance"]);
  assert.deepEqual(await say("Before you go, Northside's site lists a small groups evening."), ["church_attendance"]);
});

// MARK: - The §16.5 fixtures

test("care mode: the model is shown no church, and a church item is refused", async () => {
  const { calls, output } = await beat(fixture("church-care-mode"), { posts: [{ ...INVITE, reason: "caring_word" }, INVITE] });
  for (const c of calls) assert.ok(!c.user.includes("CHURCH:") && !c.user.includes("Northside"));
  assert.deepEqual(output.posts, []);
});

test("a stale read, an item raised last week and raise off: the model is shown no church, and an invite is refused", async () => {
  for (const name of ["church-stale-read", "church-raised-last-week", "church-raise-off"]) {
    const { calls, output, codes } = await beat(fixture(name), { posts: [INVITE] });
    assert.ok(calls.length > 0, name);
    for (const c of calls) assert.ok(!c.user.includes("CHURCH:") && !c.user.includes("Northside"), name);
    assert.deepEqual(output.posts, [], name);
    assert.deepEqual(codes, ["church_not_now"], name);
  }
});

test("every church fixture parses, and without a store a beat sees no church", async () => {
  for (const name of ["church-invite-groups", "church-care-mode", "church-stale-read", "church-raised-last-week", "church-raise-off"]) {
    assert.ok(briefSchema.safeParse(fixture(name).brief).success, name);
  }
  const f = fixture("church-invite-groups");
  const output = await runBeat(f.brief, FIXTURE_NOW, { trigger: f.trigger, callModel: async () => ({ posts: [INVITE] }) });
  assert.deepEqual(output.meta.dropped.map((d) => d.code), ["church_not_now"]);
});

// MARK: - The brief and its ledger

test("the brief's church and a ledger entry's occasion are checked", () => {
  const brief = fixture("church-invite-groups").brief;
  const withChurch = (church: unknown) => briefSchema.safeParse({ ...brief, church }).success;
  assert.equal(withChurch({ status: "has", churchId: "c", name: "N", involvement: "x", raise: true }), true);
  assert.equal(withChurch({ status: "not_now", raise: false }), true);
  assert.equal(withChurch({ status: "has", churchId: "c" }), false, "raise is always sent");
  assert.equal(withChurch({ status: "member", raise: true }), false);
  assert.equal(withChurch({ status: "has", churchId: "x".repeat(65), raise: true }), false);
  assert.equal(withChurch({ status: "has", involvement: "x".repeat(301), raise: true }), false);
  const ledger = (occasion: unknown) => briefSchema.safeParse({ ...brief, goals: [{ ...brief.goals[0], activities: [{ ...brief.goals[0].activities[0], occasion }] }] }).success;
  assert.equal(ledger({ itemId: "e-groups" }), true);
  assert.equal(ledger({ itemId: "e-groups", line: "For Small Groups Evening at Northside" }), true);
  assert.equal(ledger({ itemId: "x".repeat(65) }), false);
  assert.equal(ledger({ itemId: "e", line: "x".repeat(201) }), false);
});

test("the server's copy of the brief keeps an occasion in the ledger, and never trims the newest one away", async () => {
  const f = fixture("church-invite-groups");
  const { output } = await beat(f, { posts: [INVITE] });
  const next = applyBeat(f.brief, output, FIXTURE_NOW) as Brief;
  const invite = next.goals[0].activities.find((a) => a.type === "invite")!;
  assert.deepEqual(invite.occasion, { itemId: "e-groups", line: "For Small Groups Evening at Northside Community Church" });

  // A full ledger: the oldest entry is the only one with an occasion, and it stays though newer entries push past the limit.
  const old = entry("g-account", "reflection", -20, "done", { occasion: { itemId: "s-nativity" } });
  const fillers = Array.from({ length: 19 }, (_, i) => entry("g-account", "reflection", -19 + i, "done"));
  const full: Brief = { ...f.brief, goals: [{ ...f.brief.goals[0], activities: [old, ...fillers] }] };
  const checkIn = entry("g-account", "check_in", 0, "posted");
  const quiet = { ...output, posts: [], activities: [{ action: "create" as const, activity: { ...checkIn, goalId: "g-account" } }] };
  const trimmed = applyBeat(full, quiet, FIXTURE_NOW)!;
  assert.equal(trimmed.goals[0].activities.length, 20);
  assert.ok(trimmed.goals[0].activities.some((a) => a.occasion?.itemId === "s-nativity"));
});
