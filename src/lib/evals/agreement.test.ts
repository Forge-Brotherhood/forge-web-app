// How often the grader agrees with a person's ratings, and two runs' rubric answers side by side. Pure.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agreement, checkFailures, compareItems, questionTallies } from "./agreement";

const item = (key: string, graderPass: boolean | null, answers: Array<[string, boolean | null]> = [], checks: Array<[string, boolean]> = []) => ({
  key,
  kind: "idea",
  label: key,
  text: "",
  checks: checks.map(([name, pass]) => ({ name, pass })),
  answers: answers.map(([id, yes]) => ({ id, yes, reason: "" })),
  graderPass,
});

const results = [
  { id: "r1", items: [item("idea:1", true), item("idea:2", false), item("action:1", true), item("idea:3", null)] },
  { id: "r2", items: [item("idea:1", false)] },
];
const rating = (resultId: string, itemKey: string | null, score: number | null, kind = "rating") => ({ resultId, kind, itemKey, score });

test("agreement counts a 4 or 5 as good and a 1 or 2 as not, and leaves out 3s, comments and ungraded items", () => {
  const a = agreement(results, [
    rating("r1", "idea:1", 5), // good, grader passed: agree
    rating("r1", "idea:2", 1), // bad, grader failed: agree
    rating("r1", "action:1", 2), // bad, grader passed: disagree
    rating("r2", "idea:1", 4), // good, grader failed: disagree
    rating("r1", "idea:3", 5), // not graded: left out
    rating("r1", "idea:9", 5), // no such item: left out
    rating("r1", "idea:1", 3), // neither: left out
    rating("r1", null, null, "comment"),
  ]);
  assert.deepEqual([a.compared, a.agreed, a.rate], [4, 2, 0.5]);
  assert.deepEqual(a.disagreements, [
    { resultId: "r1", itemKey: "action:1", score: 2, graderPass: true },
    { resultId: "r2", itemKey: "idea:1", score: 4, graderPass: false },
  ]);
  assert.deepEqual(agreement(results, []), { compared: 0, agreed: 0, rate: null, disagreements: [] });
  assert.equal(agreement([{ id: "x", items: null }], [rating("x", "idea:1", 5)]).compared, 0, "a result with no items");
});

test("two runs are compared by each question's yes rate and each check's failures", () => {
  const before = [{ id: "a", checks: [{ name: "At most 4 notifications a day", pass: false }], items: [item("idea:1", true, [["found", true], ["scripture", null]], [["Not an app setting", false]])] }];
  const after = [{ id: "b", checks: [], items: [item("idea:1", true, [["found", true]]), item("idea:2", false, [["found", false], ["scripture", true]])] }];
  const tallies = questionTallies(after);
  assert.deepEqual(tallies.find((t) => t.id === "found"), { id: "found", yes: 1, asked: 2 });
  assert.deepEqual(questionTallies(before).find((t) => t.id === "scripture"), { id: "scripture", yes: 0, asked: 0 }, "null answers are not asked");
  assert.deepEqual(checkFailures(before), { "At most 4 notifications a day": 1, "Not an app setting": 1 });

  const c = compareItems(before, after);
  assert.deepEqual(c.questions.find((q) => q.id === "found"), { id: "found", before: { id: "found", yes: 1, asked: 1 }, after: { id: "found", yes: 1, asked: 2 } });
  assert.deepEqual(c.checks, [
    { name: "At most 4 notifications a day", before: 1, after: 0 },
    { name: "Not an app setting", before: 1, after: 0 },
  ]);
});
