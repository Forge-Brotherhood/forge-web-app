import assert from "node:assert/strict";
import { test } from "node:test";

import { readingNotes } from "./readingNotes";

const note = (ref_key: string, kind = "look_for", text = "Watch who the sheep follow.", phrase?: string) => ({ ref_key, kind, text, ...(phrase ? { phrase } : {}) });

test("a note stays only on a verse inside the reading", () => {
  const kept = readingNotes("JHN:10-11", [note("JHN:10:3"), note("jhn:11:25"), note("JHN:12:1"), note("MRK:10:3"), note("JHN:10"), note("JHN:10:0")]);
  assert.deepEqual(
    kept.map((n) => n.ref_key),
    ["JHN:10:3", "JHN:11:25"]
  );
  assert.deepEqual(
    readingNotes("MAT:6:5-15", [note("MAT:6:4"), note("MAT:6:9"), note("MAT:6:16")]).map((n) => n.ref_key),
    ["MAT:6:9"]
  );
  assert.deepEqual(readingNotes("PSA:23", [note("PSA:23:4")]).length, 1);
});

test("at most three a chapter, one a verse and one for_you a reading", () => {
  const kept = readingNotes("JHN:10-11", [
    note("JHN:10:1"),
    note("JHN:10:1", "context"),
    note("JHN:10:3", "for_you"),
    note("JHN:10:7"),
    note("JHN:10:11"),
    note("JHN:11:5", "for_you"),
    note("JHN:11:25", "context"),
  ]);
  assert.deepEqual(
    kept.map((n) => `${n.ref_key} ${n.kind}`),
    ["JHN:10:1 look_for", "JHN:10:3 for_you", "JHN:10:7 look_for", "JHN:11:25 context"]
  );
});

test("a note over 40 words or of an unknown kind is left out, and a long phrase is dropped from its note", () => {
  const long = Array.from({ length: 41 }, () => "word").join(" ");
  assert.equal(readingNotes("JHN:10", [note("JHN:10:3", "look_for", long)]).length, 0);
  assert.equal(readingNotes("JHN:10", [note("JHN:10:3", "reflect")]).length, 0);
  assert.equal(readingNotes("JHN:10", ["not a note", null, { ref_key: "JHN:10:3" }]).length, 0);
  const [kept] = readingNotes("JHN:10", [note("JHN:10:3", "look_for", "He calls them by name.", "calls his own sheep by name and leads them out to the green pasture")]);
  assert.equal(kept.phrase, undefined);
  assert.equal(readingNotes("JHN:10", [note("JHN:10:3", "look_for", "He calls them by name.", "by name")])[0].phrase, "by name");
  assert.deepEqual(readingNotes("JHN:10", undefined), []);
});
