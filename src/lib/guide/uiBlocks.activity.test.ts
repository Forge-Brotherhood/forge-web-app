// Runs without a database or network: activity cards are built from the model's arguments alone.
import assert from "node:assert/strict";
import { test } from "node:test";

import { GUIDE_BLOCK_KINDS, buildShowBlockTool, buildUiBlocksSystemPrompt, parseReadingRef, resolveShowBlockCall, type GuideBlockKind } from "./uiBlocks";

const kinds: GuideBlockKind[] = ["reading_card", "prompt_card"];

const resolve = (args: object, goalIds?: string[]) =>
  resolveShowBlockCall({ argumentsJson: JSON.stringify(args), allowedKinds: kinds, userId: "user-1", blockId: "block-1", goalIds });

const wire = (block: unknown) => JSON.parse(JSON.stringify(block));

test("the activity card kinds are known to the server, the tool and the prompt", () => {
  for (const kind of kinds) assert.ok(GUIDE_BLOCK_KINDS.includes(kind), kind);
  const properties = (buildShowBlockTool(kinds).parameters as any).properties;
  assert.deepEqual(properties.kind.enum, kinds);
  assert.ok(properties.prompt && properties.goalId && properties.ref_key && properties.notes);
  const prompt = buildUiBlocksSystemPrompt(kinds);
  for (const kind of kinds) assert.ok(prompt.includes(`- ${kind}:`), kind);
  assert.match(prompt, /For a run of chapters, name every chapter/);
  assert.match(prompt, /Notes are optional: short notes of yours, each pinned to one verse/);
});

test("reading references are checked and spelled out; the card carries no facts", async () => {
  assert.deepEqual(parseReadingRef(" num:14 "), { refKey: "NUM:14", reference: "Numbers 14" });
  assert.deepEqual(parseReadingRef("NUM:14-16"), { refKey: "NUM:14-16", reference: "Numbers 14, 15 and 16" });
  assert.equal(parseReadingRef("JHN:10-11")?.reference, "John 10 and 11");
  assert.equal(parseReadingRef("JHN:10-13")?.reference, "John 10, 11, 12 and 13");
  assert.equal(parseReadingRef("JHN:10-14")?.reference, "John 10 to 14");
  assert.deepEqual(parseReadingRef("PSA:23:1-6"), { refKey: "PSA:23:1-6", reference: "Psalms 23:1-6" });
  assert.deepEqual(parseReadingRef("PSA:23:4"), { refKey: "PSA:23:4", reference: "Psalms 23:4" });
  for (const bad of ["XYZ:1", "NUM", "NUM:0", "NUM:16-14", "NUM:14-14", "NUM:1-12", "NUM:14:5-2", "NUM:14-16:2"]) {
    assert.equal(parseReadingRef(bad), null, bad);
  }

  const result = await resolve({ kind: "reading_card", goalId: "g1", ref_key: "num:14" }, ["g1"]);
  assert.ok(result.ok);
  assert.deepEqual(wire(result.block), {
    id: "block-1",
    kind: "reading_card",
    v: 1,
    hydrate: true,
    goalId: "g1",
    ref_key: "NUM:14",
    reference: "Numbers 14",
    fallback_text: "Reading: Numbers 14.",
  });
  // Lumen's notes are checked one by one: a note outside the reading is left out, not the card.
  const withNotes = await resolve(
    {
      kind: "reading_card",
      goalId: "g1",
      ref_key: "JHN:10-11",
      notes: [
        { ref_key: "jhn:10:3", kind: "look_for", text: "He calls his own by name.", phrase: "by name" },
        { ref_key: "JHN:12:1", kind: "context", text: "Outside the reading." },
        { kind: "context", text: "No verse." },
      ],
    },
    ["g1"]
  );
  assert.ok(withNotes.ok);
  assert.deepEqual(wire(withNotes.block).notes, [{ ref_key: "JHN:10:3", kind: "look_for", text: "He calls his own by name.", phrase: "by name" }]);
  const noneKept = await resolve({ kind: "reading_card", goalId: "g1", ref_key: "JHN:10", notes: [{ ref_key: "JHN:12:1", kind: "context", text: "Outside." }] }, ["g1"]);
  assert.ok(noneKept.ok);
  assert.equal("notes" in wire(noneKept.block), false);
  assert.deepEqual(await resolve({ kind: "reading_card", goalId: "g1", ref_key: "XYZ:1" }), {
    ok: false,
    reason: "ref_key must be BOOK:CHAPTER, BOOK:FIRST-LAST or BOOK:CHAPTER:FIRST-LAST",
  });
});

test("prompt_card carries the question and the goal", async () => {
  const result = await resolve({ kind: "prompt_card", goalId: "g1", prompt: " Where did you see God's patience this week? " });
  assert.ok(result.ok);
  assert.deepEqual(wire(result.block), {
    id: "block-1",
    kind: "prompt_card",
    v: 1,
    hydrate: true,
    goalId: "g1",
    prompt: "Where did you see God's patience this week?",
    fallback_text: "A question to write on: Where did you see God's patience this week?",
  });
  assert.equal((await resolve({ kind: "prompt_card", goalId: "g1", prompt: "short" })).ok, false);
});

test("an activity card must name a goal the app listed", async () => {
  assert.deepEqual(await resolve({ kind: "prompt_card", goalId: "ghost", prompt: "A question long enough." }, ["g1"]), {
    ok: false,
    reason: "goalId is not one of the user's goals",
  });
});

test("journal_card carries the entry's title, how it begins and the reading it is about", async () => {
  const journal = (args: object, goalIds?: string[]) =>
    resolveShowBlockCall({ argumentsJson: JSON.stringify({ kind: "journal_card", ...args }), allowedKinds: ["journal_card"], userId: "user-1", blockId: "block-1", goalIds });
  const seed = "I keep my anger at home away from God, as if I have to fix it first. What would change if I brought it to him as it is?";

  const result = await journal({ goalId: "g1", title: " Bringing it as it is ", seed, ref_key: "jhn:10" }, ["g1"]);
  assert.ok(result.ok);
  assert.deepEqual(wire(result.block), {
    id: "block-1",
    kind: "journal_card",
    v: 1,
    goalId: "g1",
    title: "Bringing it as it is",
    seed,
    ref_key: "JHN:10",
    reference: "John 10",
    fallback_text: `Journal: Bringing it as it is. ${seed}`,
  });

  // The reading is optional; a wrong one, an unknown goal, or a seed too short to start from is refused.
  const plain = await journal({ goalId: "g1", title: "Known", seed }, ["g1"]);
  assert.ok(plain.ok && !("ref_key" in wire(plain.block)));
  assert.equal((await journal({ goalId: "g1", title: "Known", seed, ref_key: "XYZ:1" }, ["g1"])).ok, false);
  assert.equal((await journal({ goalId: "g2", title: "Known", seed }, ["g1"])).ok, false);
  assert.equal((await journal({ goalId: "g1", title: "Known", seed: "Too short." }, ["g1"])).ok, false);

  // Outside a goal's conversation it needs no goal.
  const anywhere = await journal({ title: "Known", seed }, ["g1"]);
  assert.ok(anywhere.ok && !("goalId" in wire(anywhere.block)));

  const prompt = buildUiBlocksSystemPrompt(["journal_card"]);
  assert.ok(prompt.includes("- journal_card:"));
  assert.ok((buildShowBlockTool(["journal_card"]).parameters as any).properties.seed);
});
