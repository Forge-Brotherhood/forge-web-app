import assert from "node:assert/strict";
import { test } from "node:test";

import { addTableVerseActions, extractUiActionsDeterministic } from "./structuredActions";

const references = (answerText: string, verseReference: string) =>
  extractUiActionsDeterministic({ answerText, verseReference }).map((a) => a.params.reference);

test("a verse cited from another book is not repeated in the book being read", () => {
  assert.deepEqual(
    references(
      "In Matthew 3:3, Isaiah is referring to John the Baptist. Matthew is saying that John fulfills Isaiah 40:3.",
      "Matthew 3:3"
    ),
    ["Isaiah 40:3"]
  );
  assert.deepEqual(references("Paul echoes John 3:16 here.", "Romans 8:1"), ["John 3:16"]);
});

test("a reference without a book still resolves to the book being read", () => {
  assert.deepEqual(references("See Romans 8:1 and 8:5-11.", "Romans 7:1"), ["Romans 8:1", "Romans 8:5-11"]);
});

test("a reference without a book follows the last book named in its sentence", () => {
  assert.deepEqual(references("He quotes Isaiah 40:3 and 40:5.", "Matthew 3:3"), ["Isaiah 40:3", "Isaiah 40:5"]);
  assert.deepEqual(
    references("Paul says the same in Romans 12:14. Earlier in this book, 4:10 says to worship God alone.", "Matthew 5:44"),
    ["Romans 12:14", "Matthew 4:10"]
  );
});

test("references into the chapter being read are not linked", () => {
  const answer =
    "Matthew 13:31-32 and 13:33 picture the kingdom growing, as Matthew 12:28 says it has come. See Matthew 13 and Matthew 14.";
  const expected = ["Matthew 12:28", "Matthew 14"];
  assert.deepEqual(references(answer, "Matthew 13:29-30"), expected);
  assert.deepEqual(references(answer, "Matthew 13"), expected);
});

test("each link carries the reference as the answer wrote it", () => {
  const mentions = extractUiActionsDeterministic({
    answerText: "Psalm 104:12 and Isaiah 40:3–5 agree. Compare 4:10. See also Ps 23.",
    verseReference: "Daniel 3:1",
  }).map((a) => [a.params.reference, a.params.mention]);
  assert.deepEqual(mentions, [
    ["Psalms 104:12", "Psalm 104:12"],
    ["Isaiah 40:3-5", "Isaiah 40:3–5"],
    ["Daniel 4:10", "4:10"],
    ["Psalms 23", "Ps 23"],
  ]);
});

const tableLinks = (table: { title: string; columns: string[]; rows: Array<{ cells: string[] }> }, verseReference?: string, answerText = "") =>
  addTableVerseActions(extractUiActionsDeterministic({ answerText, verseReference }), [table], verseReference).map((a) => [
    a.id,
    a.params.reference,
    a.params.mention,
    a.params.scope,
  ]);

const gospels = {
  title: "The four Gospels",
  columns: ["", "Luke", "John"],
  rows: [
    { cells: ["Purpose", "An orderly account (Luke 1:3)", "That you may believe (John 20:31)"] },
    { cells: ["Opening", "A preface, 1:1–4", "The Word, 1:1"] },
  ],
};

const feasts = {
  title: "The feasts",
  columns: ["Feast", "When", "Text"],
  rows: [
    { cells: ["Passover", "14 Nisan", "23:5"] },
    { cells: ["Weeks", "Fifty days later", "23:15–16"] },
  ],
};

test("a full reference in a table cell gets a table-scoped action with the cell's own wording", () => {
  assert.deepEqual(tableLinks(gospels), [
    ["NAVIGATE_TO_VERSE:Luke 1:3:table:Luke 1:3", "Luke 1:3", "Luke 1:3", "table"],
    ["NAVIGATE_TO_VERSE:John 20:31:table:John 20:31", "John 20:31", "John 20:31", "table"],
  ]);
});

test("a short reference in a table that names no book resolves to the open chapter only", () => {
  assert.deepEqual(tableLinks(feasts, "Leviticus 23"), [
    ["NAVIGATE_TO_VERSE:Leviticus 23:5:table:23:5", "Leviticus 23:5", "23:5", "table"],
    ["NAVIGATE_TO_VERSE:Leviticus 23:15-16:table:23:15–16", "Leviticus 23:15-16", "23:15–16", "table"],
  ]);
  // Reading Exodus 12, "23:5" is not Exodus 23:5.
  assert.deepEqual(tableLinks(feasts, "Exodus 12"), []);
  // A title that names the book settles it for any chapter, without an open chapter.
  assert.deepEqual(
    tableLinks({ ...feasts, title: "The feasts of Leviticus 23", rows: [{ cells: ["Atonement", "10 Tishri", "16:29"] }] }).map((l) => l[1]),
    ["Leviticus 16:29"]
  );
});

test("a short reference is left alone when the table's book is ambiguous", () => {
  // Luke and John are both named: "1:1" could be either, even with Luke open.
  assert.deepEqual(tableLinks(gospels, "Luke 1").map((l) => l[1]), ["Luke 1:3", "John 20:31"]);
  // No book named and nothing open.
  assert.deepEqual(tableLinks({ title: "Feasts", columns: ["Feast", "Text"], rows: [{ cells: ["Passover", "23:5"] }] }), []);
});

test("the answer and a table each keep their own action for the same reference, with no duplicates within either", () => {
  const table = { ...feasts, title: "The feasts of Leviticus 23", rows: [...feasts.rows, { cells: ["Passover again", "", "23:5"] }] };
  const links = tableLinks(table, undefined, "Passover is set in Leviticus 23:5, and Leviticus 23:5 says when.");
  assert.deepEqual(links, [
    ["NAVIGATE_TO_VERSE:Leviticus 23:5", "Leviticus 23:5", "Leviticus 23:5", undefined],
    ["NAVIGATE_TO_VERSE:Leviticus 23:5:table:23:5", "Leviticus 23:5", "23:5", "table"],
    ["NAVIGATE_TO_VERSE:Leviticus 23:15-16:table:23:15–16", "Leviticus 23:15-16", "23:15–16", "table"],
  ]);
  assert.equal(new Set(links.map((l) => l[0])).size, links.length);
});
