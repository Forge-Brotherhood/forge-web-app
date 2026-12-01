import assert from "node:assert/strict";
import { test } from "node:test";

import { FIXTURE_CHURCH } from "./chatChurch.fixture";
import { churchHeadline, lookUpChurch, occasionLine, type ChurchForChat, type HandedOut } from "./chatChurch";

const TODAY = "2026-11-27";
const fresh = (): HandedOut => ({ church: { name: "", host: null }, items: new Map() });
const has = { status: "has" as const, churchId: "church-northside", name: "Northside Community Church", city: "Columbus", involvement: "Most Sundays." };

test("headline for a readable church: name, current series, latest and next message with passages, and their ids handed out", () => {
  const handed = fresh();
  const text = churchHeadline(has, FIXTURE_CHURCH, TODAY, handed);
  assert.match(text, /Their home church: Northside Community Church, Columbus\./);
  assert.match(text, /In their words: "Most Sundays\."/);
  assert.match(text, /Current series: "Romans: The Gospel of God" \[itemId s-romans\]/);
  assert.match(text, /Latest message: "Mercy and the Potter", 2026-11-22, Romans 9:14-24, \[itemId m-potter\]/);
  assert.match(text, /Next message: "The Remnant", 2026-11-29, Romans 9:25-33/);
  assert.ok(!/over three weeks/.test(text));
  assert.match(text, /say where it came from \("Northside Community Church's site lists…"\)[\s\S]*point them back to their pastor/);
  assert.ok(text.length < 800, `about 150 tokens, not ${text.length} characters`);
  assert.deepEqual([...handed.items.keys()].sort(), ["m-potter", "m-remnant", "s-romans"]);
  assert.equal(handed.church.name, "Northside Community Church");
});

test("headline: a stale latest message is named as such", () => {
  const stale: ChurchForChat = { ...FIXTURE_CHURCH, about: { latestMessage: { id: "m-older", stale: true } } };
  assert.match(churchHeadline(has, stale, TODAY, fresh()), /Latest message \(over three weeks old\): "Not All Israel"/);
});

test("headline: an unreadable or unknown church gives only what they said, and hands out nothing", () => {
  for (const church of [{ ...FIXTURE_CHURCH, status: "unreadable" }, { ...FIXTURE_CHURCH, lastReadAt: null }, null]) {
    const handed = fresh();
    const text = churchHeadline(has, church, TODAY, handed);
    assert.match(text, /Lumen cannot read its website/);
    assert.ok(!/Romans/.test(text));
    assert.equal(handed.items.size, 0);
  }
});

test("headline: looking, not now and none tell Lumen not to raise church; no context, no line", () => {
  assert.match(churchHeadline({ status: "looking" }, null, TODAY, fresh()), /Do not bring up church yourself/);
  assert.match(churchHeadline({ status: "not_now" }, null, TODAY, fresh()), /Do not bring up church yourself/);
  assert.match(churchHeadline({ status: "none" }, null, TODAY, fresh()), /Do not bring up church yourself/);
  assert.equal(churchHeadline(undefined, FIXTURE_CHURCH, TODAY, fresh()), "");
});

const look = (args: object, church: ChurchForChat | null = FIXTURE_CHURCH, handed = fresh()) => JSON.parse(lookUpChurch(JSON.stringify(args), church, TODAY, handed));

test("look_up_church: current items only, never info, at most 8, by kind and newest or soonest first", () => {
  const all = look({});
  assert.equal(all.ok, true);
  assert.ok(all.items.length <= 8);
  assert.ok(all.items.every((i: any) => i.kind !== "info"));
  assert.deepEqual(look({ about: "messages" }).items.map((i: any) => i.itemId), ["m-remnant", "m-potter", "m-older"]);
  assert.deepEqual(look({ about: "events" }).items.map((i: any) => i.itemId), ["e-family", "e-lunch"]);
  const past = { ...FIXTURE_CHURCH, items: [...FIXTURE_CHURCH.items, { ...FIXTURE_CHURCH.items[4], id: "e-past", title: "Thanksgiving Supper", startsAt: "2026-11-25T18:00" }] };
  assert.ok(!look({ about: "events" }, past).items.some((i: any) => i.itemId === "e-past"), "an event that is over is not current");
  const potter = look({ about: "messages" }).items.find((i: any) => i.itemId === "m-potter");
  assert.deepEqual(potter.passages, [{ refKey: "ROM:9:14-24", reference: "Romans 9:14-24" }]);
});

test("look_up_church: matched loosely on the query, plural or singular", () => {
  const handed = fresh();
  const families = look({ query: "young families" }, FIXTURE_CHURCH, handed);
  assert.equal(families.matched, true);
  assert.deepEqual(families.items.map((i: any) => i.itemId).sort(), ["e-family", "w-young"]);
  assert.ok(handed.items.has("w-young") && handed.items.has("e-family"), "what was given is handed out");
  assert.equal(look({ query: "Romans 9" }).items[0].kind, "series");
  const none = look({ about: "ways", query: "skateboarding" });
  assert.equal(none.matched, false);
  assert.deepEqual(none.items.map((i: any) => i.itemId), ["w-young", "w-men", "w-greet"], "nothing matched: the kind's items, said as unmatched");
});

test("look_up_church is refused without a readable church", () => {
  assert.deepEqual(look({}, null), { ok: false, reason: "no_church" });
  assert.deepEqual(look({}, { ...FIXTURE_CHURCH, status: "unreadable" }), { ok: false, reason: "no_church" });
});

test("occasion lines", () => {
  const [series, message, , , event, , way] = FIXTURE_CHURCH.items;
  assert.equal(occasionLine(series, "Northside"), "Alongside Romans: The Gospel of God at Northside");
  assert.equal(occasionLine(message, "Northside"), "Alongside Mercy and the Potter at Northside");
  assert.equal(occasionLine({ ...message, generic: true }, "Northside"), "Alongside the message at Northside");
  assert.equal(occasionLine(event, "Northside"), "For Family Advent Night at Northside");
  assert.equal(occasionLine(way, "Northside"), "For Young Families Group at Northside");
});

test("headline: after not now, the last invitation's day is given", () => {
  assert.match(churchHeadline({ status: "not_now", invitedAt: "2026-10-01T12:00:00Z" }, null, TODAY, fresh()), /The last invitation toward a church was on 2026-10-01\./);
  assert.match(churchHeadline({ status: "not_now" }, null, TODAY, fresh()), /an invitation only under the invitation rules\.<\/home_church>/);
});
