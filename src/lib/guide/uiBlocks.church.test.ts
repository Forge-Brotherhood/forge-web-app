// Runs without a database or network. Importing uiBlocks opens a Redis client, which is closed after the
// tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import type { FoundPlace } from "@/lib/chat/tools/churchTools";
import type { HandedOut } from "@/lib/church/chatChurch";
import { FIXTURE_CHURCH } from "@/lib/church/chatChurch.fixture";
import { GUIDE_BLOCK_KINDS, buildShowBlockTool, buildUiBlocksSystemPrompt, resolveShowBlockCall, type GuideBlockKind } from "./uiBlocks";

after(() => getKVClient().disconnect?.());

const grace: FoundPlace = { placeId: "p1", name: "Grace Church", city: "Tulsa", website: "https://grace.example/" };
const resolve = (args: object, churchPlaces?: Map<string, FoundPlace>) =>
  resolveShowBlockCall({ argumentsJson: JSON.stringify(args), allowedKinds: ["church_card"], userId: "user-1", blockId: "block-1", churchPlaces });

test("church_card is known to the server, the tool and the prompt", () => {
  assert.ok(GUIDE_BLOCK_KINDS.includes("church_card"));
  const tool = buildShowBlockTool(["church_card"]) as unknown as { parameters: { properties: Record<string, unknown> } };
  assert.ok(tool.parameters.properties.placeId);
  assert.ok(buildUiBlocksSystemPrompt(["church_card"]).includes("- church_card:"));
});

test("church_card is filled from the search result; the model gives only the place id", async () => {
  const result = await resolve({ kind: "church_card", placeId: "p1", mode: "confirm", name: "Made-up Name" }, new Map([["p1", grace]]));
  assert.deepEqual(result, {
    ok: true,
    block: { id: "block-1", kind: "church_card", v: 1, mode: "confirm", placeId: "p1", name: "Grace Church", city: "Tulsa", website: "https://grace.example/", fallback_text: "Is this your church? Grace Church, Tulsa." },
  });
  assert.equal((await resolve({ kind: "church_card", placeId: "p1" }, new Map([["p1", grace]]))).ok, true, "mode defaults to confirm");
});

test("church_card refuses a place it did not see", async () => {
  assert.deepEqual(await resolve({ kind: "church_card", placeId: "p2" }, new Map([["p1", grace]])), { ok: false, reason: "placeId is not one of this turn's find_church results" });
  assert.equal((await resolve({ kind: "church_card", placeId: "p1" })).ok, false, "no search in this request");
  assert.equal((await resolve({ kind: "church_card", placeId: "p1", mode: "list" }, new Map([["p1", grace]]))).ok, false);
});

// ---------- church items and occasions ----------

const handedOut = (...ids: string[]): HandedOut => ({
  church: { name: "Northside Community Church", host: "northside.example" },
  items: new Map(FIXTURE_CHURCH.items.filter((i) => ids.includes(i.id)).map((i) => [i.id, i])),
});
const resolveWith = (args: object, handed?: HandedOut, kinds: GuideBlockKind[] = ["church_item", "reading_card", "prompt_card", "prayer_card"]) =>
  resolveShowBlockCall({ argumentsJson: JSON.stringify(args), allowedKinds: kinds, userId: "user-1", blockId: "block-2", goalIds: ["goal-1"], handedOut: handed });

test("church_item is filled from the stored item the model was handed", async () => {
  const result = await resolveWith({ kind: "church_item", itemId: "m-potter", title: "Made up" }, handedOut("m-potter"));
  assert.ok(result.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(result.block)), {
    id: "block-2",
    kind: "church_item",
    v: 1,
    itemId: "m-potter",
    itemKind: "message",
    kindLabel: "Message",
    title: "Mercy and the Potter",
    startsAt: "2026-11-22",
    allDay: true,
    passages: [{ ref_key: "ROM:9:14-24", book_id: "ROM", chapter: 9, verse_start: 14, verse_end: 24, reference: "Romans 9:14-24" }],
    summary: "On God's mercy and the potter and the clay in Romans 9.",
    url: "https://northside.example/m-potter",
    source: "northside.example",
    icon: "/api/church-icon/northside.example",
    churchName: "Northside Community Church",
    fallback_text:
      "Message at Northside Community Church: Mercy and the Potter. When: 2026-11-22. Romans 9:14-24. On God's mercy and the potter and the clay in Romans 9. From northside.example.",
  });
});

test("church_item refuses an item it did not hand out in this request", async () => {
  assert.deepEqual(await resolveWith({ kind: "church_item", itemId: "e-family" }, handedOut("m-potter")), { ok: false, reason: "itemId is not a church item you were given in this reply" });
  assert.equal((await resolveWith({ kind: "church_item", itemId: "m-potter" })).ok, false, "no church in this request");
});

test("an occasion fills its line on reading, prompt and prayer cards", async () => {
  const handed = handedOut("m-remnant", "e-family");
  const reading = await resolveWith({ kind: "reading_card", goalId: "goal-1", ref_key: "ROM:9:25-33", occasion: { itemId: "m-remnant" } }, handed);
  assert.ok(reading.ok);
  assert.deepEqual((reading.block as any).occasion, { itemId: "m-remnant", line: "Alongside The Remnant at Northside Community Church" });
  const prompt = await resolveWith({ kind: "prompt_card", goalId: "goal-1", prompt: "What do you hope to hear on Sunday?", occasion: { itemId: "m-remnant" } }, handed);
  assert.deepEqual((prompt as any).block.occasion.line, "Alongside The Remnant at Northside Community Church");
  const prayer = await resolveWith({ kind: "prayer_card", body: "Lord, bless the families gathering this week at our church.", occasion: { itemId: "e-family" } }, handed);
  assert.deepEqual((prayer as any).block.occasion, { itemId: "e-family", line: "For Family Advent Night at Northside Community Church" });
  const none = await resolveWith({ kind: "prayer_card", body: "Lord, be near to me this week, I pray.", occasion: { itemId: "" } }, handed);
  assert.equal((none as any).block.occasion, undefined, "an empty occasion is no occasion");
});

test("an occasion is checked: handed out, and a reading must be one of the item's passages", async () => {
  const handed = handedOut("m-remnant", "e-family");
  assert.deepEqual(await resolveWith({ kind: "prayer_card", body: "Lord, be near to me this week, I pray.", occasion: { itemId: "m-potter" } }, handed), {
    ok: false,
    reason: "occasion.itemId is not a church item you were given in this reply",
  });
  assert.deepEqual(await resolveWith({ kind: "reading_card", goalId: "goal-1", ref_key: "ROM:8", occasion: { itemId: "m-remnant" } }, handed), {
    ok: false,
    reason: "a reading_card with an occasion must read one of that item's passages",
  });
  assert.equal((await resolveWith({ kind: "reading_card", goalId: "goal-1", ref_key: "ROM:9:25-33", occasion: { itemId: "e-family" } }, handed)).ok, false, "an event has no passage");
  assert.equal((await resolveWith({ kind: "reading_card", goalId: "goal-1", ref_key: "ROM:8" }, handed)).ok, true, "no occasion, no passage rule");
});

test("church_list is filled from this request's search, in the order given, and refuses an unknown place", async () => {
  const places = new Map<string, FoundPlace>([
    ["p1", grace],
    ["p2", { placeId: "p2", name: "Hope Church", address: "2 Elm St, Tulsa, OK" }],
  ]);
  const list = (args: object) => resolveShowBlockCall({ argumentsJson: JSON.stringify(args), allowedKinds: ["church_list"], userId: "u", blockId: "block-3", churchPlaces: places });
  assert.deepEqual(await list({ kind: "church_list", placeIds: ["p2", "p1"] }), {
    ok: true,
    block: { id: "block-3", kind: "church_list", v: 1, places: [places.get("p2"), grace], fallback_text: "Churches near you: Hope Church, 2 Elm St, Tulsa, OK; Grace Church." },
  });
  assert.deepEqual(await list({ kind: "church_list", placeIds: ["p1", "p9"] }), { ok: false, reason: "a placeId is not one of this turn's find_church results" });
  assert.equal((await list({ kind: "church_list", placeIds: ["p1", "p2", "p1", "p2", "p1", "p2"] })).ok, false, "at most five");
  assert.equal((await list({ kind: "church_list", placeIds: [] })).ok, false);
});

// ---------- church knowledge entries ----------

test("church_entry is filled from the entry search_church handed out, and refuses any other", async () => {
  const handed: HandedOut = {
    church: { name: "Rock Bridge Community Church", host: "rockbridge.cc" },
    items: new Map(),
    entries: new Map([["ways-connect-group#4", { id: "ways-connect-group#4", title: "Rock Bridge Walks", lines: ["A walking group open to everyone."], url: "https://www.rockbridge.cc/connect-group/walks/" }]]),
  };
  const entry = (args: object, h?: HandedOut) => resolveWith(args, h, ["church_entry"]);
  assert.ok(buildUiBlocksSystemPrompt(["church_entry"]).includes("- church_entry:"));
  assert.ok((buildShowBlockTool(["church_entry"]) as unknown as { parameters: { properties: Record<string, unknown> } }).parameters.properties.entryId);
  const result = await entry({ kind: "church_entry", entryId: "ways-connect-group#4", title: "Made up" }, handed);
  assert.ok(result.ok);
  assert.deepEqual(JSON.parse(JSON.stringify(result.block)), {
    id: "block-2",
    kind: "church_entry",
    v: 1,
    entryId: "ways-connect-group#4",
    title: "Rock Bridge Walks",
    lines: ["A walking group open to everyone."],
    url: "https://www.rockbridge.cc/connect-group/walks/",
    source: "rockbridge.cc",
    icon: "/api/church-icon/rockbridge.cc",
    churchName: "Rock Bridge Community Church",
    fallback_text: "At Rock Bridge Community Church: Rock Bridge Walks. A walking group open to everyone. From rockbridge.cc.",
  });
  handed.entries!.set("ways-connect-group#6", { id: "ways-connect-group#6", title: "Elsewhere", lines: [], url: "https://signup.example.org/walks" });
  const elsewhere = (await entry({ kind: "church_entry", entryId: "ways-connect-group#6" }, handed)) as { block: { source?: string; icon?: string } };
  assert.equal(elsewhere.block.source, "signup.example.org");
  assert.equal(elsewhere.block.icon, undefined, "no icon for a page on another site");
  assert.deepEqual(await entry({ kind: "church_entry", entryId: "ways-connect-group#5" }, handed), { ok: false, reason: "entryId is not an entry search_church gave you in this reply" });
  assert.equal((await entry({ kind: "church_entry", entryId: "ways-connect-group#4" })).ok, false, "nothing handed out in this request");
});

test("church_entry keeps when, where and about only when copied word for word from the entry", async () => {
  const handed: HandedOut = {
    church: { name: "Saddleback Church", host: "saddleback.com" },
    items: new Map(),
    entries: new Map([
      [
        "events#2",
        {
          id: "events#2",
          title: "Christmas Village",
          lines: ["The free Christmas Village runs on Saturdays, December 5, 12 and 19, 5:00 PM–8:30 PM PST on the Lake Forest campus.", "There’s cookie decorating, crafts, festive photo spots and live music."],
          url: null,
        },
      ],
    ]),
  };
  const result = await resolveWith(
    {
      kind: "church_entry",
      entryId: "events#2",
      when: "Saturdays, December 5, 12 and 19, 5:00 PM-8:30 PM",
      where: "Lake Forest campus.",
      about: "There's cookie decorating, crafts, festive photo spots and live music",
    },
    handed,
    ["church_entry"]
  );
  assert.ok(result.ok);
  const block = result.block as { when?: string; where?: string; about?: string };
  assert.equal(block.when, "Saturdays, December 5, 12 and 19, 5:00 PM-8:30 PM", "a plain dash matches the page's en dash");
  assert.equal(block.where, "Lake Forest campus", "a closing period is dropped");
  assert.equal(block.about, "There's cookie decorating, crafts, festive photo spots and live music");

  const invented = await resolveWith({ kind: "church_entry", entryId: "events#2", when: "Every Saturday night", where: "The Refinery", about: "A fun night for families" }, handed, ["church_entry"]);
  assert.ok(invented.ok, "the card is still shown");
  const plain = invented.block as { when?: string; where?: string; about?: string };
  assert.deepEqual([plain.when, plain.where, plain.about], [undefined, undefined, undefined], "words the entry does not say are dropped");
});
