// Runs without a database or network: the study-card checks are pure.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checkFamilyTree,
  checkTimeline,
  dateLabel,
  generations,
  isReading,
  passageSource,
  tableProblem,
  treeLayout,
  type TreePersonInput,
} from "./studyCards";
import type { RefLink } from "./uiBlocks";

const link = (bookId: string, book: string, chapter: number, verseStart?: number, verseEnd = verseStart): RefLink => ({
  ref_key: verseStart ? `${bookId}:${chapter}:${verseStart}${verseEnd !== verseStart ? `-${verseEnd}` : ""}` : `${bookId}:${chapter}`,
  book_id: bookId,
  chapter,
  ...(verseStart ? { verse_start: verseStart, verse_end: verseEnd } : {}),
  reference: verseStart ? `${book} ${chapter}:${verseStart}` : `${book} ${chapter}`,
});

const person = (id: string, parents: string[] = [], spouses: string[] = [], extra: Partial<TreePersonInput> = {}): TreePersonInput => ({
  id,
  name: id.charAt(0).toUpperCase() + id.slice(1),
  parents,
  spouses,
  ...extra,
});

/** Ruth 4:18–22: Perez to David, ten generations, with Ruth beside Boaz. */
const ruthLine = (): TreePersonInput[] => {
  const line = ["perez", "hezron", "ram", "amminadab", "nahshon", "salmon", "boaz", "obed", "jesse", "david"];
  return [
    ...line.map((id, i) =>
      person(id, i === 0 ? [] : id === "obed" ? ["boaz", "ruth"] : [line[i - 1]], id === "boaz" ? ["ruth"] : [], {
        link: link("RUT", "Ruth", 4, 18 + Math.floor(i / 2)),
      })
    ),
    person("ruth", [], [], { link: link("RUT", "Ruth", 4, 13) }),
  ];
};

/** Abraham, his wives, two sons, Isaac's wife and twins. */
const abrahamFamily = (): TreePersonInput[] => [
  person("abraham", [], ["sarah", "hagar"]),
  person("sarah"),
  person("hagar", [], ["abraham"], { secondary: true, note: "Sarah's servant" }),
  person("ishmael", ["abraham", "hagar"], [], { link: link("GEN", "Genesis", 16, 15) }),
  person("isaac", ["abraham", "sarah"], ["rebekah"], { link: link("GEN", "Genesis", 21, 3) }),
  person("rebekah"),
  person("esau", ["isaac", "rebekah"], [], { link: link("GEN", "Genesis", 25, 25) }),
  person("jacob", ["isaac", "rebekah"], [], { link: link("GEN", "Genesis", 25, 26) }),
];

test("date labels: BC, AD and approximate", () => {
  assert.equal(dateLabel(-538, false), "538 BC");
  assert.equal(dateLabel(30, false), "AD 30");
  assert.equal(dateLabel(-970, true), "c. 970 BC");
  assert.equal(dateLabel(1, true), "c. AD 1");
});

test("reading marks compare a link's chapter with the chapter open in the reader", () => {
  const open = { bookId: "EZR", chapter: 1 };
  assert.equal(isReading(link("EZR", "Ezra", 1, 1, 4), open), true);
  assert.equal(isReading(link("EZR", "Ezra", 3, 8), open), false);
  assert.equal(isReading(link("NEH", "Nehemiah", 1, 1), open), false);
  assert.equal(isReading(undefined, open), false);
  assert.equal(isReading(link("EZR", "Ezra", 1, 1), null), false);
});

test("a dated timeline is sorted, labelled and marked; eras sorted; people kept", () => {
  const result = checkTimeline(
    {
      events: [
        { label: "Cyrus lets the exiles go home", year: -538, link: link("EZR", "Ezra", 1, 1, 4) },
        { label: "Jerusalem falls", year: -586 },
        { label: "Daniel taken to Babylon", year: -605, approximate: true, link: link("DAN", "Daniel", 1, 1) },
      ],
      eras: [
        { name: "Persia", from_year: -539 },
        { name: "Babylon", from_year: -626 },
      ],
      people: [{ name: "Daniel", from_year: -620, to_year: -536, approximate: true }],
    },
    { bookId: "EZR", chapter: 1 }
  );
  assert.ok(result.ok);
  const t = result.value;
  assert.equal(t.dated, true);
  assert.equal(t.source, "AI study note · dates approximate");
  assert.deepEqual(
    t.events.map((e) => [e.year, e.date_label, e.approximate, e.reading]),
    [
      [-605, "c. 605 BC", true, false],
      [-586, "586 BC", false, false],
      [-538, "538 BC", false, true],
    ]
  );
  assert.equal(t.events[1].link, undefined);
  assert.deepEqual(t.eras.map((e) => e.name), ["Babylon", "Persia"]);
  assert.deepEqual(t.people, [{ name: "Daniel", from_year: -620, to_year: -536, approximate: true }]);
});

test("an undated timeline keeps the model's order and has no dates, eras or people", () => {
  const result = checkTimeline(
    {
      events: [
        { label: "Water turned to blood", link: link("EXO", "Exodus", 7, 20) },
        { label: "Frogs", approximate: true },
        { label: "Gnats" },
      ],
      eras: [{ name: "Egypt", from_year: -1500 }],
      people: [{ name: "Moses", from_year: -1520, to_year: -1400 }],
    },
    null
  );
  assert.ok(result.ok);
  const t = result.value;
  assert.equal(t.dated, false);
  assert.equal(t.source, "AI study note");
  assert.deepEqual(t.events.map((e) => e.label), ["Water turned to blood", "Frogs", "Gnats"]);
  for (const e of t.events) {
    assert.equal("year" in e, false);
    assert.equal("date_label" in e, false);
    assert.equal(e.approximate, false);
    assert.equal(e.reading, false);
  }
  assert.deepEqual(t.eras, []);
  assert.deepEqual(t.people, []);
});

test("a timeline with only some years is refused", () => {
  const result = checkTimeline({ events: [{ label: "A", year: -538 }, { label: "B" }] }, null);
  assert.deepEqual(result, { ok: false, reason: "give every event a year or none of them" });
});

test("generations place spouses from outside beside their husband or wife", () => {
  const people = ruthLine().map((p) => ({ id: p.id, parents: p.parents ?? [], spouses: p.id === "ruth" ? ["boaz"] : p.spouses ?? [] }));
  const gen = generations(people);
  assert.equal(gen.get("perez"), 0);
  assert.equal(gen.get("boaz"), 6);
  assert.equal(gen.get("ruth"), 6);
  assert.equal(gen.get("obed"), 7);
  assert.equal(gen.get("david"), 9);
  assert.equal(treeLayout(people, gen), "line");
});

test("Ruth 4:18–22 is a line of ten generations, sourced from the passage, with spouses made symmetric", () => {
  const result = checkFamilyTree({ people: ruthLine(), focus: "david" }, { bookId: "RUT", chapter: 4 });
  assert.ok(result.ok);
  const tree = result.value;
  assert.equal(tree.layout, "line");
  assert.equal(tree.focus, "david");
  assert.equal(tree.source, "From Ruth 4:13–22");
  const ruth = tree.people.find((p) => p.id === "ruth")!;
  assert.deepEqual(ruth.spouses, ["boaz"]);
  assert.equal(ruth.reading, true);
  assert.equal(ruth.secondary, false);
});

test("a short single line is still a tree", () => {
  const result = checkFamilyTree({ people: [person("abraham"), person("isaac", ["abraham"]), person("jacob", ["isaac"])] }, null);
  assert.ok(result.ok);
  assert.equal(result.value.layout, "tree");
  assert.equal(result.value.source, "AI study note");
  assert.equal("focus" in result.value, false);
});

test("Abraham's family is a tree; focus falls back to the person being read", () => {
  const result = checkFamilyTree({ people: abrahamFamily(), focus: "nobody" }, { bookId: "GEN", chapter: 25 });
  assert.ok(result.ok);
  const tree = result.value;
  assert.equal(tree.layout, "tree");
  assert.equal(tree.focus, "esau");
  assert.equal(tree.source, "From Genesis 16–25");
  const byId = new Map(tree.people.map((p) => [p.id, p]));
  assert.deepEqual(byId.get("sarah")!.spouses, ["abraham"]);
  assert.deepEqual(byId.get("rebekah")!.spouses, ["isaac"]);
  assert.equal(byId.get("hagar")!.secondary, true);
  assert.equal(byId.get("hagar")!.note, "Sarah's servant");
  assert.equal(byId.get("abraham")!.reading, false);
  assert.equal(byId.get("jacob")!.reading, true);
  assert.equal(byId.get("abraham")!.link, undefined);
});

test("broken trees are refused with a reason", () => {
  assert.deepEqual(checkFamilyTree({ people: [person("a", ["b"]), person("b", ["a"])] }, null), {
    ok: false,
    reason: "the parents form a loop: someone is their own ancestor",
  });
  assert.deepEqual(checkFamilyTree({ people: [person("isaac", ["abraham"]), person("jacob", ["isaac"])] }, null), {
    ok: false,
    reason: "isaac names abraham, who is not in people; add them or remove the link",
  });
  assert.deepEqual(checkFamilyTree({ people: [person("a"), person("a")] }, null), { ok: false, reason: "the id a is used twice" });
  assert.equal(checkFamilyTree({ people: [person("a", [], ["a"]), person("b")] }, null).ok, false);

  // Nine generations that branch are too many for a tree; the same depth as one line is fine.
  const chain = Array.from({ length: 9 }, (_, i) => person(`g${i}`, i ? [`g${i - 1}`] : []));
  assert.equal(checkFamilyTree({ people: chain }, null).ok, true);
  const branching = checkFamilyTree({ people: [...chain, person("cousin", ["g1"])] }, null);
  assert.deepEqual(branching, { ok: false, reason: "9 generations is too many for a tree; show at most 8, or a single line of descent" });
});

test("the source names the passage only when every link is in one book within 10 chapters", () => {
  assert.equal(passageSource([]), "AI study note");
  assert.equal(passageSource([link("RUT", "Ruth", 4, 18), link("RUT", "Ruth", 4, 22)]), "From Ruth 4:18–22");
  assert.equal(passageSource([link("RUT", "Ruth", 4, 18)]), "From Ruth 4:18");
  assert.equal(passageSource([link("RUT", "Ruth", 4, 18), link("RUT", "Ruth", 4)]), "From Ruth 4");
  assert.equal(passageSource([link("GEN", "Genesis", 16, 15), link("GEN", "Genesis", 25, 26)]), "From Genesis 16–25");
  assert.equal(passageSource([link("GEN", "Genesis", 16, 15), link("GEN", "Genesis", 35, 18)]), "AI study note");
  assert.equal(passageSource([link("RUT", "Ruth", 4, 18), link("MAT", "Matthew", 1, 5)]), "AI study note");
});

test("a table row must have one cell per column", () => {
  assert.equal(tableProblem(["", "Matthew", "Mark"], [{ cells: ["Audience", "Jews", "Romans"] }]), null);
  assert.equal(
    tableProblem(["", "Matthew", "Mark"], [{ cells: ["Audience", "Jews", "Romans"] }, { cells: ["Length", "28"] }]),
    "row 2 has 2 cells but there are 3 columns; give exactly one cell per column"
  );
});

test("a spouse who is also a parent or child is refused", () => {
  const lot = [person("lot"), person("daughter", ["lot"], ["lot"]), person("moab", ["lot", "daughter"])];
  assert.deepEqual(checkFamilyTree({ people: lot }, null), {
    ok: false,
    reason: "daughter and lot are listed as both spouses and parent and child; keep only one of those links",
  });
  // Listed from the parent's side only.
  const fromParent = [person("lot", [], ["daughter"]), person("daughter", ["lot"])];
  assert.equal(checkFamilyTree({ people: fromParent }, null).ok, false);
});

test("a mother named only as a parent stands one generation above her child: Ruth's line is still a line", () => {
  // Ruth has no spouse link; she is only Obed's parent.
  const people = ruthLine().map((p) => (p.id === "boaz" ? { ...p, spouses: [] } : p));
  const gen = generations(people.map((p) => ({ id: p.id, parents: p.parents ?? [], spouses: p.spouses ?? [] })));
  assert.equal(gen.get("ruth"), 6);
  const result = checkFamilyTree({ people }, null);
  assert.ok(result.ok);
  assert.equal(result.value.layout, "line");
  assert.deepEqual(result.value.people.find((p) => p.id === "ruth")!.spouses, []);
});

test("Judah and Tamar to David, with Rahab and Ruth named only as mothers, is a line", () => {
  const line = ["judah", "perez", "hezron", "ram", "amminadab", "nahshon", "salmon", "boaz", "obed", "jesse", "david"];
  const mothers: Record<string, string> = { perez: "tamar", boaz: "rahab", obed: "ruth" };
  const people = [
    ...line.map((id, i) => person(id, i === 0 ? [] : [line[i - 1], ...(mothers[id] ? [mothers[id]] : [])])),
    person("tamar"),
    person("rahab"),
    person("ruth"),
  ];
  const gen = generations(people.map((p) => ({ id: p.id, parents: p.parents ?? [], spouses: p.spouses ?? [] })));
  assert.deepEqual(
    ["judah", "tamar", "perez", "salmon", "rahab", "boaz", "ruth", "david"].map((id) => gen.get(id)),
    [0, 0, 1, 6, 6, 7, 7, 10]
  );
  const result = checkFamilyTree({ people, focus: "david" }, null);
  assert.ok(result.ok);
  assert.equal(result.value.layout, "line");
});

