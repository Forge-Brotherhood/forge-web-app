// The home church path through the chat, with a scripted model and no database: find_church is left
// for the app; its answer comes back in the next request, where a church_card is filled from it and
// update_home_church reaches the app as a `church` event. Importing the chat opens a Redis client,
// which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { NextRequest } from "next/server";

import type { ChurchChatStore } from "@/lib/church/chatChurch";
import type { ChurchKnowledgeStore } from "@/lib/church/chatKnowledge";
import { FIXTURE_CHURCH } from "@/lib/church/chatChurch.fixture";
import { getKVClient } from "@/lib/kv";
import { handleChatRequest, type HandleChatInput } from "./handleChatRequest";
import { TOOL_ENABLED_GUIDE_SYSTEM_PROMPT } from "./toolEnabledSystemPrompt";

after(() => getKVClient().disconnect?.());

process.env.OPENAI_API_KEY = "test-key";

type Body = { input: Array<Record<string, any>>; tools: Array<{ name: string; parameters?: any }> };

const mockModel = (rounds: Array<{ text?: string; output: unknown[] }>) => {
  const bodies: Body[] = [];
  let n = 0;
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    bodies.push(JSON.parse(init?.body ?? "{}"));
    const round = rounds[n++] ?? { output: [] };
    const events = [
      ...(round.text ? [{ type: "response.output_text.delta", delta: round.text }] : []),
      { type: "response.completed", response: { id: `resp_${n}`, output: round.output } },
    ];
    return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""), { status: 200 });
  }) as typeof fetch;
  return bodies;
};

const loads: string[] = [];
const store: ChurchChatStore = {
  load: async (id) => {
    loads.push(id);
    return id === "church-northside" ? FIXTURE_CHURCH : id === "church-knows" ? KNOWS : null;
  },
};

// The same church once it has a knowledge base: who they are, a directory part read, and its pages.
const KNOWS = {
  ...FIXTURE_CHURCH,
  knowledge: {
    readAt: new Date("2026-12-02T12:00:00Z"),
    whoTheyAre: "# Who they are\n\nNorthside is one church meeting in Columbus [s1].",
    coverage: { directories: [{ url: "https://northside.example/groups/", of: "ways", found: 40, read: 12 }] },
  },
};
const searches: string[] = [];
const knowledgeStore: ChurchKnowledgeStore = {
  nearest: async (_id, query) => {
    searches.push(query);
    return [{ file: "ways-groups", text: "Groups > Men's breakfast\n\nSaturdays at 7am in the cafe [s4]." }];
  },
  pages: async () => [{ file: "ways-groups", markdown: "# Groups\n\n### Men's breakfast\nSaturdays at 7am in the cafe [s4]." }],
  sourceUrls: async (_id, refs) => refs.map((ref) => ({ ref, url: "https://northside.example/groups/mens-breakfast" })),
};

const chat = async (input: Partial<HandleChatInput>) => {
  const response = await handleChatRequest({
    request: new NextRequest("http://localhost/api/chat?stream=1", { method: "POST" }),
    userId: "user-1",
    surface: "general",
    input: { history: [], uiBlocks: ["church_card", "church_item", "church_entry", "quick_replies"], ...input },
    force: { mode: "general" },
    churchStore: store,
    knowledgeStore,
  });
  const events = (await response.text())
    .split("\n\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line.replace(/^data: /, "")) as Record<string, any>);
  return { events, done: events.find((e) => e.type === "done")! };
};

const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const call = (callId: string, name: string, args: object) => ({ type: "function_call", call_id: callId, name, arguments: JSON.stringify(args) });

const PLACES = {
  places: [
    {
      placeId: "ChIJ-northside",
      name: "Northside Community Church",
      address: "123 High St, Columbus, OH 43201, USA",
      city: "Columbus",
      region: "Ohio",
      country: "US",
      website: "https://northside.example/",
    },
    { placeId: "ChIJ-other", name: "Northside Baptist", city: "Dayton" },
  ],
};

test("find_church is left for the app, and its answer fills the church card in the next request", async () => {
  const find = call("call_find", "find_church", { name: "Northside Community", near: "Columbus" });
  let bodies = mockModel([{ text: "Let me find it.", output: [message("Let me find it."), find] }]);
  const first = await chat({ message: "We go to Northside Community in Columbus." });

  assert.equal(bodies.length, 1);
  assert.ok(bodies[0].tools.some((t) => t.name === "find_church"));
  assert.ok(bodies[0].tools.some((t) => t.name === "update_home_church"));
  assert.deepEqual(first.done.pendingToolCalls, [{ callId: "call_find", name: "find_church", argumentsJson: find.arguments }]);

  // The app answers with its Places search; the model shows the card for one of the places.
  const show = call("call_card", "show_block", { kind: "church_card", placeId: "ChIJ-northside", mode: "confirm" });
  bodies = mockModel([
    { text: "Is this the one?", output: [message("Is this the one?"), show] },
    { output: [message("")] },
  ]);
  const history = [{ role: "user", content: "We go to Northside Community in Columbus." }, message("Let me find it."), find];
  const second = await chat({ history, toolOutputs: [{ callId: "call_find", output: JSON.stringify(PLACES) }] });

  const block = second.events.find((e) => e.type === "block")?.block;
  assert.deepEqual(
    { ...block, id: undefined },
    {
      id: undefined,
      kind: "church_card",
      v: 1,
      mode: "confirm",
      placeId: "ChIJ-northside",
      name: "Northside Community Church",
      address: "123 High St, Columbus, OH 43201, USA",
      city: "Columbus",
      region: "Ohio",
      country: "US",
      website: "https://northside.example/",
      fallback_text: "Is this your church? Northside Community Church, 123 High St, Columbus, OH 43201, USA.",
    }
  );
  assert.ok(!second.events.some((e) => e.type === "church"), "confirming is the app's, not the model's");
});

test("a church card for a place the search did not return is refused", async () => {
  const find = call("call_find", "find_church", { name: "Northside" });
  const show = call("call_card", "show_block", { kind: "church_card", placeId: "ChIJ-made-up", mode: "confirm" });
  const bodies = mockModel([{ text: "Is this it?", output: [message("Is this it?"), show] }, { output: [message("I couldn't find it.")] }]);
  const history = [{ role: "user", content: "We go to Northside." }, find];
  const { events } = await chat({ history, toolOutputs: [{ callId: "call_find", output: JSON.stringify(PLACES) }] });

  assert.ok(!events.some((e) => e.type === "block" && e.block.kind === "church_card"));
  const told = bodies[1].input.find((i) => i.type === "function_call_output" && i.call_id === "call_card");
  assert.match(told!.output, /^Rejected: placeId is not one of this turn's find_church results/);
});

test("a place from an answer that was not find_church's cannot be shown", async () => {
  const notes = call("call_notes", "get_verse_notes", {});
  const show = call("call_card", "show_block", { kind: "church_card", placeId: "ChIJ-northside" });
  mockModel([{ text: "Here.", output: [message("Here."), show] }, { output: [message("")] }]);
  const { events } = await chat({ history: [{ role: "user", content: "hi" }, notes], toolOutputs: [{ callId: "call_notes", output: JSON.stringify(PLACES) }] });
  assert.ok(!events.some((e) => e.type === "block" && e.block.kind === "church_card"));
});

test("update_home_church reaches the app as a church event, and the model is told only that it worked", async () => {
  const update = call("call_update", "update_home_church", { status: "looking", note: "We just moved to Tulsa." });
  const bodies = mockModel([{ output: [update] }, { text: "That's a big change.", output: [message("That's a big change.")] }]);
  const { events } = await chat({ message: "We just moved to Tulsa and are looking for a church." });

  assert.deepEqual(events.find((e) => e.type === "church"), { type: "church", action: "update", status: "looking", note: "We just moved to Tulsa." });
  const told = bodies[1].input.find((i) => i.type === "function_call_output" && i.call_id === "call_update");
  assert.equal(told!.output, '{"ok":true}');
});

test("the church rules are in the fixed prompt", () => {
  assert.ok(TOOL_ENABLED_GUIDE_SYSTEM_PROMPT.includes("HOME CHURCH RULES"));
  assert.ok(TOOL_ENABLED_GUIDE_SYSTEM_PROMPT.includes("Never say or assume a church is theirs until they confirm it on the card."));
});

const northside = { status: "has" as const, churchId: "church-northside", name: "Northside Community Church", city: "Columbus" };

test("their church: the headline is in the system context, look_up_church answers from its items, and a church_item card is filled", async () => {
  loads.length = 0;
  const look = call("call_look", "look_up_church", { about: "ways", query: "young families" });
  const show = call("call_item", "show_block", { kind: "church_item", itemId: "w-young" });
  const bodies = mockModel([
    { output: [look] },
    { text: "Northside's site lists a group for parents.", output: [message("Northside's site lists a group for parents."), show] },
    { output: [message("")] },
  ]);
  const { events } = await chat({ message: "Is there anything for young families at my church?", context: { today: "2026-11-27", church: northside } });

  assert.deepEqual(loads, ["church-northside"]);
  const system = bodies[0].input.filter((i) => i.role === "system").map((i) => i.content as string).join("\n");
  assert.match(system, /<home_church>[\s\S]*Current series: "Romans: The Gospel of God"[\s\S]*Latest message: "Mercy and the Potter"/);
  assert.ok(bodies[0].tools.some((t) => t.name === "look_up_church"));

  const answer = JSON.parse(bodies[1].input.find((i) => i.type === "function_call_output" && i.call_id === "call_look")!.output);
  assert.equal(answer.ok, true);
  assert.equal(answer.items[0].itemId, "w-young");

  const block = events.find((e) => e.type === "block")?.block;
  assert.equal(block.kind, "church_item");
  assert.equal(block.title, "Young Families Group");
  assert.equal(block.kindLabel, "Get involved");
  assert.equal(block.source, "northside.example");
});

test("a church with a knowledge base: who they are and what is unread are in the headline, search_church replaces look_up_church, and a church_entry card is filled", async () => {
  searches.length = 0;
  const search = call("call_search", "search_church", { query: "men's group, weekends" });
  const show = call("call_entry", "show_block", { kind: "church_entry", entryId: "ways-groups#1" });
  const bodies = mockModel([
    { output: [search] },
    { text: "Northside's site lists a men's breakfast on Saturdays.", output: [message("Northside's site lists a men's breakfast on Saturdays."), show] },
    { output: [message("")] },
  ]);
  const { events } = await chat({ message: "Is there a men's group at my church?", context: { today: "2026-12-03", church: { ...northside, churchId: "church-knows" } } });

  const system = bodies[0].input.filter((i) => i.role === "system").map((i) => i.content as string).join("\n");
  assert.match(system, /Who they are, from those pages:\n# Who they are\n\nNorthside is one church meeting in Columbus\./);
  assert.match(system, /Not read yet: Of the 40 groups and ways to get involved listed at \/groups\/, 12 have been read so far/);
  assert.match(system, /call search_church/);
  assert.match(system, /Current series: "Romans: The Gospel of God"/, "the items' series and messages stay");
  const names = bodies[0].tools.map((t) => t.name);
  assert.ok(names.includes("search_church") && names.includes("open_church_page") && !names.includes("look_up_church"));

  assert.deepEqual(searches, ["men's group, weekends"]);
  const answer = JSON.parse(bodies[1].input.find((i) => i.type === "function_call_output" && i.call_id === "call_search")!.output);
  assert.equal(answer.ok, true);
  assert.equal(answer.sections[0].page, "ways-groups");
  assert.equal(answer.sections[0].entryId, "ways-groups#1");
  assert.equal(answer.sources.s4, "https://northside.example/groups/mens-breakfast");

  const block = events.find((e) => e.type === "block")?.block;
  assert.equal(block.kind, "church_entry");
  assert.equal(block.title, "Men's breakfast");
  assert.deepEqual(block.lines, ["Saturdays at 7am in the cafe"]);
  assert.equal(block.url, "https://northside.example/groups/mens-breakfast");
});

test("a knowledge answer: citations leave the text, and the pages they name arrive as its sources", async () => {
  const search = call("call_search", "search_church", { query: "men's group" });
  const said = "Northside's site lists a men's breakfast on Saturdays [s4] [s99].";
  mockModel([{ output: [search] }, { text: said, output: [message(said)] }]);
  const { events } = await chat({ message: "Is there a men's group?", context: { today: "2026-12-03", church: { ...northside, churchId: "church-knows" } } });

  const text = events.filter((e) => e.type === "delta").map((e) => e.text).join("");
  assert.equal(text, "Northside's site lists a men's breakfast on Saturdays.");
  const sources = events.find((e) => e.type === "sources")?.sources;
  // s99 was never handed out, so it names nothing.
  assert.deepEqual(sources, [
    {
      kind: "church_page",
      url: "https://northside.example/groups/mens-breakfast",
      title: "Men's breakfast",
      site: KNOWS.name,
      host: "northside.example",
      icon: "/api/church-icon/northside.example",
      readAt: "2026-12-02",
    },
  ]);
  assert.ok(events.findIndex((e) => e.type === "sources") < events.findIndex((e) => e.type === "done"));
});

test("answerFormat structured: the structured rules, and line breaks kept; otherwise one paragraph", async () => {
  const said = "Two fit.\n\n- **Tuesday**\n- **Friday**";
  let bodies = mockModel([{ text: said, output: [message(said)] }]);
  let { events } = await chat({ message: "Groups?", answerFormat: "structured" });
  let system = bodies[0].input.filter((i) => i.role === "system").map((i) => JSON.stringify(i.content)).join("\n");
  assert.match(system, /### Heading/);
  assert.doesNotMatch(system, /single plaintext paragraph/);
  assert.equal(events.filter((e) => e.type === "delta").map((e) => e.text).join(""), said);

  bodies = mockModel([{ text: said, output: [message(said)] }]);
  ({ events } = await chat({ message: "Groups?" }));
  system = bodies[0].input.filter((i) => i.role === "system").map((i) => JSON.stringify(i.content)).join("\n");
  assert.match(system, /single plaintext paragraph/);
  assert.doesNotMatch(events.filter((e) => e.type === "delta").map((e) => e.text).join(""), /\n/);
});

test("their church: an item the model was not handed in this request is refused", async () => {
  const show = call("call_item", "show_block", { kind: "church_item", itemId: "w-men" });
  const bodies = mockModel([{ text: "Here.", output: [message("Here."), show] }, { output: [message("")] }]);
  const { events } = await chat({ message: "Anything for men?", context: { today: "2026-11-27", church: northside } });
  assert.ok(!events.some((e) => e.type === "block" && e.block.kind === "church_item"));
  assert.match(bodies[1].input.find((i) => i.type === "function_call_output" && i.call_id === "call_item")!.output, /^Rejected: itemId is not a church item/);
});

test("not now about church: nothing is loaded, look_up_church is not offered, and Lumen is told not to raise it", async () => {
  loads.length = 0;
  const bodies = mockModel([{ text: "Let's pray.", output: [message("Let's pray.")] }]);
  await chat({ message: "Help me pray.", context: { today: "2026-11-27", church: { status: "not_now" } } });
  assert.deepEqual(loads, []);
  assert.ok(!bodies[0].tools.some((t) => t.name === "look_up_church"));
  assert.match(bodies[0].input.filter((i) => i.role === "system").map((i) => i.content).join("\n"), /Do not bring up church yourself/);
});

test("no church in the context: no church line and no lookup", async () => {
  const bodies = mockModel([{ text: "Hi.", output: [message("Hi.")] }]);
  await chat({ message: "Hello" });
  assert.ok(!bodies[0].input.some((i) => i.role === "system" && String(i.content).startsWith("<home_church>")));
  assert.ok(!bodies[0].tools.some((t) => t.name === "look_up_church"));
});

// ---------- no home church (§18) ----------

test("an invitation reaches the app as an invited event, and a second within 60 days is refused", async () => {
  const note = call("call_invite", "note_church_invitation", {});
  let bodies = mockModel([{ output: [note] }, { text: "That's a lot of what a church is for.", output: [message("That's a lot of what a church is for.")] }]);
  const { events } = await chat({ message: "I feel so alone in my faith.", context: { today: "2026-11-29", church: { status: "not_now", askedAt: "2026-09-01T12:00:00Z" } } });
  assert.deepEqual(events.find((e) => e.type === "church"), { type: "church", action: "invited" });
  assert.equal(bodies[1].input.find((i) => i.call_id === "call_invite" && i.type === "function_call_output")!.output, '{"ok":true}');

  bodies = mockModel([{ output: [note] }, { text: "I'm glad you said so.", output: [message("I'm glad you said so.")] }]);
  const again = await chat({ message: "I feel so alone in my faith.", context: { today: "2026-11-29", church: { status: "not_now", invitedAt: new Date(Date.now() - 10 * 86_400_000).toISOString() } } });
  assert.ok(!again.events.some((e) => e.type === "church"));
  assert.equal(JSON.parse(bodies[1].input.find((i) => i.call_id === "call_invite" && i.type === "function_call_output")!.output).reason, "too_soon");
});

test("churches near them: the list is filled from the phone's nearby search, and preview_church reads one from earlier in the conversation", async () => {
  const find = call("call_near", "find_church", { near: "me" });
  const show = call("call_list", "show_block", { kind: "church_list", placeIds: ["ChIJ-other", "ChIJ-northside"] });
  mockModel([{ text: "Here are the nearest.", output: [message("Here are the nearest."), show] }, { output: [message("")] }]);
  const history = [{ role: "user", content: "Can you find churches near me?" }, find];
  const listed = await chat({ history, toolOutputs: [{ callId: "call_near", output: JSON.stringify(PLACES) }], uiBlocks: ["church_list"], context: { church: { status: "looking" } } });
  const block = listed.events.find((e) => e.type === "block")?.block;
  assert.equal(block.kind, "church_list");
  assert.deepEqual(block.places.map((p: any) => p.placeId), ["ChIJ-other", "ChIJ-northside"]);

  const previewed: string[] = [];
  const preview = call("call_preview", "preview_church", { placeId: "ChIJ-northside" });
  const bodies = mockModel([{ output: [preview] }, { text: "Northside's site says it meets at ten.", output: [message("Northside's site says it meets at ten.")] }]);
  const later = [...history, { type: "function_call_output", call_id: "call_near", output: JSON.stringify(PLACES) }, message("Here are the nearest.")];
  const response = await handleChatRequest({
    request: new NextRequest("http://localhost/api/chat?stream=1", { method: "POST" }),
    userId: "user-1",
    surface: "general",
    input: { history: later, message: "Tell me about Northside Community Church", context: { church: { status: "looking" } } },
    force: { mode: "general" },
    previewDeps: {
      fetch: async () => {
        throw new Error("no network in this test");
      },
      model: async () => ({ json: {} }),
      now: () => new Date("2026-11-29T12:00:00Z"),
      findKnown: async (placeId) => (previewed.push(placeId), { ...FIXTURE_CHURCH, lastReadAt: new Date("2026-11-28T12:00:00Z") }),
    },
  });
  await response.text();
  assert.deepEqual(previewed, ["ChIJ-northside"]);
  const out = JSON.parse(bodies[1].input.find((i) => i.call_id === "call_preview" && i.type === "function_call_output")!.output);
  assert.equal(out.ok, true);
  assert.deepEqual(out.serviceTimes, ["Sunday 9:00 and 11:00 am"]);
});

test("the ask, invitation and looking rules are in the fixed prompt", () => {
  for (const rule of ["they have never been asked whether they have a church", "Call note_church_invitation in that same turn", 'call find_church with near "me"', "Never rank churches", "An online church can be a home church"]) {
    assert.ok(TOOL_ENABLED_GUIDE_SYSTEM_PROMPT.includes(rule), rule);
  }
});
