// Runs without a database or network: study cards are built from the model's arguments alone.
// Importing uiBlocks opens a Redis client, which is closed after the tests so the process exits.
import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  GUIDE_BLOCK_KINDS,
  blockReferences,
  buildShowBlockTool,
  buildUiBlocksSystemPrompt,
  parseClientBlockKinds,
  pendingBlockLabel,
  resolveShowBlockCall,
  type GuideBlockKind,
} from "./uiBlocks";
import type { PassagePlaces } from "./places";
import { getKVClient } from "@/lib/kv";

after(() => getKVClient().disconnect?.());

const kinds: GuideBlockKind[] = ["timeline", "family_tree", "table"];

const open = (bookId: string, chapter: number): PassagePlaces => ({ bookId, chapter, chapterReference: `${bookId} ${chapter}`, places: [] });

const resolve = (args: object, passage: PassagePlaces | null = null) =>
  resolveShowBlockCall({ argumentsJson: JSON.stringify(args), allowedKinds: kinds, userId: "user-1", blockId: "block-3", passage });

/** What the app receives: undefined fields are not sent. */
const wire = (block: unknown) => JSON.parse(JSON.stringify(block));

test("the study-card kinds are known to the server, the tool and the prompt", () => {
  for (const kind of kinds) assert.ok(GUIDE_BLOCK_KINDS.includes(kind), kind);
  assert.deepEqual(parseClientBlockKinds(["table", "timeline", "family_tree", "chart"]), kinds);

  const properties = (buildShowBlockTool(kinds).parameters as any).properties;
  assert.deepEqual(properties.kind.enum, kinds);
  for (const key of ["title", "events", "eras", "people", "focus", "columns", "rows"]) assert.ok(properties[key], key);
  for (const key of ["id", "parents", "spouses", "secondary", "note", "ref_key", "from_year", "to_year", "approximate"]) {
    assert.ok(properties.people.items.properties[key], `people.${key}`);
  }

  const prompt = buildUiBlocksSystemPrompt(kinds);
  for (const kind of kinds) assert.ok(prompt.includes(`- ${kind}:`), kind);
  assert.match(prompt, /never invent a person/);
  assert.match(prompt, /Never for a plain list/);
  assert.match(prompt, /approximate on every date scholars debate/);
});

test("a timeline arrives in the contract's shape, sorted, with dates, reading marks and fallback text", async () => {
  const result = await resolve(
    {
      kind: "timeline",
      title: " Exile and return ",
      events: [
        { label: "Cyrus lets the exiles go home", year: -538, ref_key: "ezr:1:1-4" },
        { label: "Daniel taken to Babylon", year: -605, approximate: true, ref_key: "DAN:1:1" },
        { label: "The temple is rebuilt", year: -516, ref_key: "XYZ:6:15" },
      ],
      eras: [{ name: "Persia", from_year: -539 }, { name: "Babylon", from_year: -626 }],
      people: [{ name: "Daniel", from_year: -620, to_year: -536, approximate: true }],
    },
    open("EZR", 1)
  );
  assert.ok(result.ok);
  assert.deepEqual(wire(result.block), {
    id: "block-3",
    kind: "timeline",
    v: 1,
    title: "Exile and return",
    dated: true,
    source: "AI study note · dates approximate",
    events: [
      {
        label: "Daniel taken to Babylon",
        year: -605,
        date_label: "c. 605 BC",
        approximate: true,
        reading: false,
        link: { ref_key: "DAN:1:1", book_id: "DAN", chapter: 1, verse_start: 1, verse_end: 1, reference: "Daniel 1:1" },
      },
      {
        label: "Cyrus lets the exiles go home",
        year: -538,
        date_label: "538 BC",
        approximate: false,
        reading: true,
        link: { ref_key: "EZR:1:1-4", book_id: "EZR", chapter: 1, verse_start: 1, verse_end: 4, reference: "Ezra 1:1-4" },
      },
      // The unreadable reference is dropped; the event stays.
      { label: "The temple is rebuilt", year: -516, date_label: "516 BC", approximate: false, reading: false },
    ],
    eras: [
      { name: "Babylon", from_year: -626 },
      { name: "Persia", from_year: -539 },
    ],
    people: [{ name: "Daniel", from_year: -620, to_year: -536, approximate: true }],
    fallback_text: [
      "Timeline: Exile and return",
      "c. 605 BC: Daniel taken to Babylon (Daniel 1:1)",
      "538 BC: Cyrus lets the exiles go home (Ezra 1:1-4)",
      "516 BC: The temple is rebuilt",
      "(AI study note · dates approximate)",
    ].join("\n"),
  });
  assert.deepEqual([...blockReferences([result.block])], ["Daniel 1:1", "Ezra 1:1-4"]);
});

test("an undated timeline lists the events in the model's order", async () => {
  const result = await resolve({
    kind: "timeline",
    title: "The first plagues",
    events: [{ label: "Water turned to blood", year: null, ref_key: "EXO:7:20" }, { label: "Frogs" }, { label: "Gnats" }],
  });
  assert.ok(result.ok && result.block.kind === "timeline");
  assert.equal(result.block.dated, false);
  assert.equal(
    result.block.fallback_text,
    "Timeline: The first plagues\n- Water turned to blood (Exodus 7:20)\n- Frogs\n- Gnats\n(AI study note)"
  );
});

test("bad timelines are refused with a reason the model can act on", async () => {
  const events = [{ label: "A", year: -538 }, { label: "B", year: -516 }];
  const mixed = await resolve({ kind: "timeline", title: "T", events: [{ label: "A", year: -538 }, { label: "B" }] });
  assert.deepEqual(mixed, { ok: false, reason: "give every event a year or none of them" });
  const zero = await resolve({ kind: "timeline", title: "T", events: [{ label: "A", year: 0 }, { label: "B", year: 30 }] });
  assert.ok(!zero.ok && zero.reason.includes("there is no year 0"));
  assert.equal((await resolve({ kind: "timeline", title: "T", events: [events[0]] })).ok, false);
  assert.equal((await resolve({ kind: "timeline", title: "T", events: [{ label: "x".repeat(49) }, { label: "B" }] })).ok, false);
  assert.equal((await resolve({ kind: "timeline", title: "T", events, people: [{ name: "P", from_year: -500, to_year: -600 }] })).ok, false);
  assert.equal((await resolve({ kind: "timeline", title: "T", events, eras: Array(6).fill({ name: "E", from_year: -600 }) })).ok, false);
});

test("Ruth 4:18–22 arrives as a line, sourced from the passage, with Ruth marked as being read", async () => {
  const line = ["Perez", "Hezron", "Ram", "Amminadab", "Nahshon", "Salmon", "Boaz", "Obed", "Jesse", "David"];
  const people = [
    ...line.map((name, i) => ({
      id: name,
      name,
      parents: i === 0 ? [] : name === "Obed" ? ["boaz", "ruth"] : [line[i - 1]],
      ...(name === "Boaz" ? { spouses: ["ruth"] } : {}),
      ref_key: `RUT:4:${18 + Math.floor(i / 2)}`,
    })),
    { id: "ruth", name: "Ruth", parents: [], spouses: [], note: "A Moabite", ref_key: "RUT:4:13" },
  ];
  const result = await resolve({ kind: "family_tree", title: "Perez to David", people, focus: "David" }, open("RUT", 4));
  assert.ok(result.ok && result.block.kind === "family_tree");
  const tree = result.block;
  assert.equal(tree.layout, "line");
  assert.equal(tree.focus, "david");
  assert.equal(tree.source, "From Ruth 4:13–22");
  assert.deepEqual(wire(tree.people.find((p) => p.id === "ruth")), {
    id: "ruth",
    name: "Ruth",
    parents: [],
    spouses: ["boaz"],
    secondary: false,
    note: "A Moabite",
    reading: true,
    link: { ref_key: "RUT:4:13", book_id: "RUT", chapter: 4, verse_start: 13, verse_end: 13, reference: "Ruth 4:13" },
  });
  assert.ok(tree.people.every((p) => p.reading));
  assert.ok(tree.fallback_text.startsWith("Family tree: Perez to David\nPerez (Ruth 4:18)\nHezron, child of Perez (Ruth 4:18)"));
  assert.ok(tree.fallback_text.includes("\nBoaz, child of Salmon, married to Ruth (Ruth 4:21)\n"));
  assert.ok(tree.fallback_text.endsWith("\nRuth (A Moabite), married to Boaz (Ruth 4:13)\n(From Ruth 4:13–22)"));
  assert.ok(blockReferences([tree]).has("Ruth 4:13"));
});

test("Abraham's family arrives as a tree in the contract's shape", async () => {
  const result = await resolve(
    {
      kind: "family_tree",
      title: "Abraham to Jacob",
      focus: "jacob",
      people: [
        { id: "abraham", name: "Abraham", parents: [], spouses: ["sarah", "hagar"] },
        { id: "sarah", name: "Sarah" },
        { id: "hagar", name: "Hagar", secondary: true, note: "Sarah's servant" },
        { id: "ishmael", name: "Ishmael", parents: ["abraham", "hagar"] },
        { id: "isaac", name: "Isaac", parents: ["abraham", "sarah"], spouses: ["rebekah"] },
        { id: "rebekah", name: "Rebekah" },
        { id: "jacob", name: "Jacob", parents: ["isaac", "rebekah"], ref_key: "GEN:25:26" },
      ],
    },
    open("GEN", 25)
  );
  assert.ok(result.ok);
  const block = wire(result.block);
  assert.equal(block.layout, "tree");
  assert.equal(block.focus, "jacob");
  assert.equal(block.source, "From Genesis 25:26");
  assert.deepEqual(block.people[0], { id: "abraham", name: "Abraham", parents: [], spouses: ["sarah", "hagar"], secondary: false, reading: false });
  assert.deepEqual(block.people[2], {
    id: "hagar",
    name: "Hagar",
    parents: [],
    spouses: ["abraham"],
    secondary: true,
    note: "Sarah's servant",
    reading: false,
  });
  assert.deepEqual(block.people[6], {
    id: "jacob",
    name: "Jacob",
    parents: ["isaac", "rebekah"],
    spouses: [],
    secondary: false,
    reading: true,
    link: { ref_key: "GEN:25:26", book_id: "GEN", chapter: 25, verse_start: 26, verse_end: 26, reference: "Genesis 25:26" },
  });
});

test("broken family trees are refused", async () => {
  const cycle = await resolve({ kind: "family_tree", title: "T", people: [{ id: "a", name: "A", parents: ["b"] }, { id: "b", name: "B", parents: ["a"] }] });
  assert.deepEqual(cycle, { ok: false, reason: "the parents form a loop: someone is their own ancestor" });
  const missing = await resolve({ kind: "family_tree", title: "T", people: [{ id: "jacob", name: "Jacob", parents: ["isaac"] }, { id: "esau", name: "Esau" }] });
  assert.deepEqual(missing, { ok: false, reason: "jacob names isaac, who is not in people; add them or remove the link" });
  assert.equal((await resolve({ kind: "family_tree", title: "T", people: [{ id: "a b", name: "A" }, { id: "b", name: "B" }] })).ok, false);
  assert.equal((await resolve({ kind: "family_tree", title: "T", people: [{ id: "a", name: "A" }] })).ok, false);
  const threeParents = [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }, { id: "d", name: "D", parents: ["a", "b", "c"] }];
  assert.equal((await resolve({ kind: "family_tree", title: "T", people: threeParents })).ok, false);
});

test("a table arrives in the contract's shape, with rows as lines in its fallback text", async () => {
  const result = await resolve({
    kind: "table",
    title: "The feasts",
    columns: ["Feast", "When", "Remembers"],
    rows: [
      { section: "Spring", cells: ["Passover", "14 Nisan", "The night of the exodus (Leviticus 23:5)"] },
      { cells: ["Firstfruits", "16 Nisan", "The first of the harvest"] },
      { section: "Autumn", cells: ["Booths", "15 Tishri", "Living in tents"] },
    ],
  });
  assert.ok(result.ok);
  assert.deepEqual(wire(result.block), {
    id: "block-3",
    kind: "table",
    v: 1,
    title: "The feasts",
    source: "AI study note",
    columns: ["Feast", "When", "Remembers"],
    rows: [
      { section: "Spring", cells: ["Passover", "14 Nisan", "The night of the exodus (Leviticus 23:5)"] },
      { cells: ["Firstfruits", "16 Nisan", "The first of the harvest"] },
      { section: "Autumn", cells: ["Booths", "15 Tishri", "Living in tents"] },
    ],
    fallback_text: [
      "Table: The feasts",
      "Spring:",
      "Passover — When: 14 Nisan; Remembers: The night of the exodus (Leviticus 23:5)",
      "Firstfruits — When: 16 Nisan; Remembers: The first of the harvest",
      "Autumn:",
      "Booths — When: 15 Tishri; Remembers: Living in tents",
      "(AI study note)",
    ].join("\n"),
  });
  assert.equal(blockReferences([result.block]).size, 0);
});

test("a two-column table is a fact sheet of labels and values", async () => {
  const result = await resolve({
    kind: "table",
    title: "Ruth",
    columns: ["", "Detail"],
    rows: [{ cells: ["Setting", "The days of the judges"] }, { cells: ["Author", "Unknown"] }],
  });
  assert.ok(result.ok && result.block.kind === "table");
  assert.deepEqual(result.block.columns, ["", "Detail"]);
  assert.equal(result.block.fallback_text, "Table: Ruth\nSetting — The days of the judges\nAuthor — Unknown\n(AI study note)");
});

test("bad tables are refused", async () => {
  const mismatch = await resolve({ kind: "table", title: "T", columns: ["", "Matthew", "Mark"], rows: [{ cells: ["Audience", "Jews"] }] });
  assert.deepEqual(mismatch, { ok: false, reason: "row 1 has 2 cells but there are 3 columns; give exactly one cell per column" });
  const emptyHeader = await resolve({ kind: "table", title: "T", columns: ["", ""], rows: [{ cells: ["a", "b"] }] });
  assert.ok(!emptyHeader.ok && emptyHeader.reason.includes("only the first column header may be empty"));
  assert.equal((await resolve({ kind: "table", title: "T", columns: ["Only"], rows: [{ cells: ["a"] }] })).ok, false);
  assert.equal((await resolve({ kind: "table", title: "T", columns: ["", "A"], rows: [] })).ok, false);
  assert.equal((await resolve({ kind: "table", title: "T", columns: ["", "A"], rows: [{ cells: ["a", "x".repeat(81)] }] })).ok, false);
});

test("a study card is announced by kind while the model is still writing it", () => {
  assert.deepEqual(pendingBlockLabel('{"kind":"timeline","title":"Ex', kinds), { kind: "timeline", reference: null });
  // A reference inside an event or a person is not the card's own.
  assert.deepEqual(pendingBlockLabel('{"kind":"family_tree","people":[{"id":"jacob","ref_key":"GEN:25:26",', kinds), { kind: "family_tree", reference: null });
});
