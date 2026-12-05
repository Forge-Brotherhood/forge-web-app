// Entries from the church's knowledge pages in the heartbeat (home-connections-proposal.md, Phase 1), with a
// scripted model and a scripted knowledge base in place of the database and the embeddings API. Importing
// the card code opens a Redis client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import { entryKey, findBeatEntries } from "@/lib/church/beatChurch";
import { applyBeat } from "./apply";
import { FIXTURE_NOW, KNOWLEDGE_CHURCH, TODAY, entry, fixture, fixtureChurchStore, fixtureKnowledgeStore, makeBrief, type Fixture } from "./fixtures";
import type { BeatModelInput } from "./model";
import { runBeat } from "./runBeat";
import { beatOutputSchema, briefSchema, type Brief } from "./schemas";

after(() => getKVClient().disconnect?.());

const PRAYER = entryKey("ways-to-belong", "Wednesday Morning Prayer");
const CHURCH = { name: "Northside Community Church", host: "northside.example" };

const beat = async (f: Fixture, raw: unknown, options: { allowModel?: () => Promise<boolean>; failSearch?: boolean } = {}) => {
  const calls: BeatModelInput[] = [];
  const knowledge = fixtureKnowledgeStore(f);
  const knowledgeStore = knowledge && options.failSearch ? { ...knowledge, nearest: async () => Promise.reject(new Error("embeddings down")) } : knowledge;
  const output = await runBeat(f.brief, FIXTURE_NOW, {
    trigger: f.trigger,
    callModel: async (input) => (calls.push(input), raw),
    churchStore: fixtureChurchStore(f),
    knowledgeStore,
    allowModel: options.allowModel,
  });
  assert.ok(beatOutputSchema.safeParse(output).success);
  return { output, calls, queries: knowledge?.queries ?? [], codes: output.meta.dropped.map((d) => d.code) };
};

const INVITE = {
  goalId: "g-pray-together",
  reason: "rhythm",
  type: "invite",
  payload: { entryId: PRAYER },
  message: "Northside's site lists a prayer gathering in its chapel that is open to anyone, which is close to what you said about wanting to pray with others.",
};

// MARK: - The key

test("an entry's key: its file and a hash of file and heading, the same wherever the entry sits, and never over 64 characters", () => {
  assert.match(PRAYER, /^ways-to-belong#[0-9a-f]{12}$/);
  assert.equal(entryKey("ways-to-belong", "Wednesday Morning Prayer"), PRAYER);
  assert.notEqual(entryKey("ways-to-belong", "Men's Breakfast"), PRAYER);
  assert.notEqual(entryKey("ways-find-a-group", "Wednesday Morning Prayer"), PRAYER);
  const long = "ways-find-a-group-lake-forest-campus-and-online-community-groups-4";
  assert.ok(entryKey(long, "Friday Night Prayer Gathering").length <= 64);
  assert.notEqual(entryKey(long, "A"), entryKey(`${long}-2`, "A"), "two long files that share a start still differ");
});

// MARK: - The search

test("the search: the goal's title and why, current entries only, above the floor, with their checked lines", async () => {
  const f = fixture("church-entry-prayer");
  const store = fixtureKnowledgeStore(f)!;
  const found = await findBeatEntries(f.brief, ["g-pray-together"], CHURCH, TODAY, store);
  assert.deepEqual(store.queries, ["Learn to pray with other people. I only ever pray on my own, and I would like to pray with others."]);
  assert.equal(found.length, 1, "not the ended vigil, not the section's opening lines, not the breakfast below the floor");
  assert.deepEqual(found[0], {
    id: PRAYER,
    goalId: "g-pray-together",
    title: "Wednesday Morning Prayer",
    lines: ["A weekly gathering in the chapel to pray together for the church and the city, open to anyone.", "Meets Wednesdays at 6:30 AM."],
    url: "https://northside.example/prayer/",
  });
  assert.deepEqual(await findBeatEntries(f.brief, [], CHURCH, TODAY, store), [], "no goal, no search");
  assert.deepEqual(await findBeatEntries(fixture("church-entry-nothing-fits").brief, ["g-mark"], CHURCH, TODAY, fixtureKnowledgeStore(fixture("church-entry-nothing-fits"))!), []);
});

test("the search: an entry raised in the last 60 days is not found again, one raised 61 days ago is, and two goals never share one", async () => {
  const f = fixture("church-entry-prayer");
  const g = f.brief.goals[0];
  const raised = (days: number): Brief => ({ ...f.brief, goals: [{ ...g, activities: [...g.activities, entry(g.id, "invite", days, "done", { occasion: { itemId: PRAYER } })] }] });
  const store = fixtureKnowledgeStore(f)!;
  assert.deepEqual(await findBeatEntries(raised(-50), [g.id], CHURCH, TODAY, store), []);
  assert.equal((await findBeatEntries(raised(-61), [g.id], CHURCH, TODAY, store)).length, 1);
  const two = makeBrief([g, fixture("church-entry-nothing-fits").brief.goals[0]], { church: f.brief.church });
  const both = await findBeatEntries(two, ["g-pray-together", "g-mark"], CHURCH, TODAY, store);
  assert.deepEqual(both.map((e) => e.goalId), ["g-pray-together"]);
});

// MARK: - A beat

test("a prayer goal and a weekly prayer gathering: one invite in that goal's thread, its card filled from the page, its key as the occasion, and no notification", async () => {
  const { output, calls, queries, codes } = await beat(fixture("church-entry-prayer"), { posts: [{ ...INVITE, notify: { text: "Something from Northside" } }] });
  assert.equal(queries.length, 1);
  const user = calls[0].user;
  assert.match(user, /CHURCH: their home church is Northside Community Church/);
  assert.ok(user.includes(`"entryId":"${PRAYER}","foundForGoalId":"g-pray-together","title":"Wednesday Morning Prayer"`));
  assert.ok(!user.includes("Advent Prayer Vigil") && !user.includes("[inferred]") && !user.includes("Men's Breakfast"));
  assert.ok(!user.includes("only partly read"), "every directory was read");
  assert.equal(output.posts.length, 1, codes.join(","));
  const post = output.posts[0];
  assert.equal(post.goalId, "g-pray-together");
  const card = post.card as any;
  assert.equal(card.kind, "church_entry");
  assert.equal(card.entryId, PRAYER);
  assert.equal(card.title, "Wednesday Morning Prayer");
  assert.deepEqual(card.lines, ["A weekly gathering in the chapel to pray together for the church and the city, open to anyone.", "Meets Wednesdays at 6:30 AM."]);
  assert.equal(card.url, "https://northside.example/prayer/");
  assert.equal(card.churchName, "Northside Community Church");
  assert.deepEqual(post.occasion, { itemId: PRAYER, line: "For Wednesday Morning Prayer at Northside Community Church" });
  assert.equal(post.notify, undefined);
  assert.ok(codes.includes("church_no_notify"));
  const created = output.activities.find((a) => a.action === "create")!;
  assert.ok(created.action === "create" && created.activity.type === "invite");
  assert.deepEqual(created.action === "create" && created.activity.occasion, post.occasion);
});

test("an entry post holds no day, time or number and never says they went; the card carries when", async () => {
  const f = fixture("church-entry-prayer");
  const say = async (message: string) => (await beat(f, { posts: [{ ...INVITE, message }] })).codes;
  assert.deepEqual(await say("Northside's site lists a prayer gathering on Wednesday mornings, close to what you said you wanted."), ["church_when_in_message"]);
  assert.deepEqual(await say("Northside's site lists a prayer gathering at 6:30, close to what you said you wanted."), ["figures_in_message"]);
  assert.deepEqual(await say("Before you go, Northside's site lists a prayer gathering open to anyone."), ["church_attendance"]);
});

test("an entry goes only in the thread of the goal it was found for, only as an invite, and only one church item or entry a beat", async () => {
  const f = fixture("church-entry-prayer");
  const general = await beat(f, { posts: [{ ...INVITE, goalId: undefined }] });
  assert.deepEqual(general.codes, ["church_entry_other_goal"]);
  // Two goals: the prayer gathering was found for the prayer goal, not the reading goal.
  const two: Fixture = { ...f, brief: makeBrief([f.brief.goals[0], fixture("church-entry-nothing-fits").brief.goals[0]], { church: f.brief.church }) };
  assert.deepEqual((await beat(two, { posts: [{ ...INVITE, goalId: "g-mark" }] })).codes, ["church_entry_other_goal"]);
  // An id by position is not handed out; nor is a key as the occasion of another type.
  assert.deepEqual((await beat(f, { posts: [{ ...INVITE, payload: { entryId: "ways-to-belong#2" } }] })).codes, ["church_entry_not_handed"]);
  const prayer = { goalId: "g-pray-together", reason: "rhythm", type: "prayer", payload: { body: "Lord, teach me to pray with others and not only on my own." }, message: "A short prayer for today.", occasion: { itemId: PRAYER } };
  assert.deepEqual((await beat(f, { posts: [prayer] })).codes, ["church_item_not_handed"]);
  // An entry and a church item in one answer: the second is refused.
  const plan = { action: "create", goalId: "g-pray-together", type: "prayer", date: "2026-11-25", occasion: { itemId: "m-mary" } };
  assert.deepEqual((await beat(f, { posts: [INVITE], plan: [plan] })).codes, ["church_one_per_beat"]);
});

test("nothing near the goal: the model is shown no entry, and an invite naming one is refused", async () => {
  const f = fixture("church-entry-nothing-fits");
  const { calls, queries, codes, output } = await beat(f, { posts: [{ ...INVITE, goalId: "g-mark" }] });
  assert.equal(queries.length, 1, "searched once, for the one goal");
  assert.ok(!calls[0].user.includes("entryId"));
  assert.deepEqual(output.posts, []);
  assert.deepEqual(codes, ["church_entry_not_handed"]);
});

test("care mode: no search, no church shown, and an invite is refused", async () => {
  const { calls, queries, output } = await beat(fixture("church-entry-care-mode"), { posts: [{ ...INVITE, reason: "caring_word" }, INVITE] });
  assert.deepEqual(queries, [], "the goal's words are never sent when nothing could come of it");
  for (const c of calls) assert.ok(!c.user.includes("CHURCH:") && !c.user.includes("Northside"));
  assert.deepEqual(output.posts, []);
});

test("partial coverage: the model is told, and a reason that calls it the only one is refused; with every directory read it is kept", async () => {
  const only = { ...INVITE, message: "Northside's site lists the only prayer gathering in its groups, which fits what you said about wanting to pray with others." };
  const partial = await beat(fixture("church-entry-partial"), { posts: [only] });
  assert.match(partial.calls[0].user, /only partly read so far: never say or suggest that anything is the only one/);
  assert.deepEqual(partial.codes, ["church_only_one"]);
  for (const message of ["Northside's site lists a prayer gathering, and no other group meets for prayer.", "Of all the groups there, this is the one and only for prayer."]) {
    assert.deepEqual((await beat(fixture("church-entry-partial"), { posts: [{ ...INVITE, message }] })).codes, ["church_only_one"], message);
  }
  assert.equal((await beat(fixture("church-entry-partial"), { posts: [INVITE] })).output.posts.length, 1, "a plain reason is fine");
  assert.equal((await beat(fixture("church-entry-prayer"), { posts: [only] })).output.posts.length, 1);
});

test("no search without a model call, while church news waits, without read pages, or on a failed search", async () => {
  const f = fixture("church-entry-prayer");
  assert.deepEqual((await beat(f, { posts: [INVITE] }, { allowModel: async () => false })).queries, [], "the daily limit (and a free account) asks nothing");
  for (const brief of [
    { ...f.brief, church: { ...f.brief.church!, raise: false } },
    { ...f.brief, goals: [{ ...f.brief.goals[0], activities: [...f.brief.goals[0].activities, entry("g-pray-together", "invite", -3, "done", { occasion: { itemId: "e-groups" } })] }] },
  ]) {
    const run = await beat({ ...f, brief }, { posts: [INVITE] });
    assert.ok(run.calls.length > 0);
    assert.deepEqual(run.queries, []);
    assert.deepEqual(run.codes, ["church_not_now"]);
  }
  const stale = await beat({ ...f, church: { ...KNOWLEDGE_CHURCH, lastReadAt: new Date(FIXTURE_NOW.getTime() - 3 * 86_400_000) } }, { posts: [INVITE] });
  assert.deepEqual(stale.queries, []);
  const unread = await beat({ ...f, church: { ...KNOWLEDGE_CHURCH, knowledge: null } }, { posts: [INVITE] });
  assert.deepEqual(unread.queries, []);
  assert.deepEqual(unread.codes, ["church_entry_not_handed"]);
  const failed = await beat(f, { posts: [INVITE] }, { failSearch: true });
  assert.ok(failed.output.meta.modelCalled);
  assert.deepEqual(failed.codes, ["church_entry_not_handed"]);
});

// MARK: - The ledger

test("the ledger keeps the entry's key as its occasion, so the next search skips it, and every entry fixture parses", async () => {
  for (const name of ["church-entry-prayer", "church-entry-nothing-fits", "church-entry-care-mode", "church-entry-partial"]) {
    assert.ok(briefSchema.safeParse(fixture(name).brief).success, name);
  }
  const f = fixture("church-entry-prayer");
  const { output } = await beat(f, { posts: [INVITE] });
  const next = applyBeat(f.brief, output, FIXTURE_NOW) as Brief;
  assert.ok(briefSchema.safeParse(next).success);
  const invite = next.goals[0].activities.find((a) => a.type === "invite")!;
  assert.deepEqual(invite.occasion, { itemId: PRAYER, line: "For Wednesday Morning Prayer at Northside Community Church" });
  assert.deepEqual(await findBeatEntries(next, ["g-pray-together"], CHURCH, TODAY, fixtureKnowledgeStore(f)!), []);
});
