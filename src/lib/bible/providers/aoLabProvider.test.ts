// Fixtures are trimmed copies of what bible.helloao.org returns for the BSB.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { BibleContentElement } from "@/core/models/bibleModels";
import { aoLabContentToCanonical } from "./aoLabProvider";
import bsbWordsOfJesus from "./bsbWordsOfJesus.json";

const convert = aoLabContentToCanonical;

/** A verse as text, with words of Jesus in [brackets] and line breaks as " / ". */
const show = (el: BibleContentElement): string => {
  if (el.type === "line_break") return "¶";
  const text = el.inline
    .map((i) => {
      if (i.type === "inline_line_break") return "/ ";
      if (i.type === "footnote_ref") return "*";
      if (i.type === "inline_heading") return i.heading;
      return i.type === "formatted_text" && i.wordsOfJesus ? `[${i.text}]` : i.text;
    })
    .join("");
  return el.type === "verse" ? `${el.number} ${text}` : `${el.type}: ${text}`;
};

test("the words of Jesus are marked from their exact positions, across verses", () => {
  // AO Lab marks only the first verse of a speech. Positions count characters that are not spaces.
  const out = convert(
    [
      { type: "verse", number: 5, content: ["He said,", { text: "“Follow Me,", wordsOfJesus: true }] },
      { type: "verse", number: 6, content: ["and I will send you", { noteId: 14 }, "out.” And at once they left."] },
      { type: "line_break" },
      { type: "verse", number: 7, content: ["“How can this be?” Nicodemus asked."] },
    ],
    { "5": [16, 7, 16], "6": [38, 0, 20] }
  );

  assert.deepEqual(out.map(show), [
    "5 He said, [“Follow Me,]",
    "6 [and I will send you]* [out.” ]And at once they left.",
    "¶",
    "7 “How can this be?” Nicodemus asked.",
  ]);
});

test("a verse that opens with his words is marked, though AO Lab leaves it bare", () => {
  // John 14:1 with the real marks: the whole verse is his.
  const out = convert(
    [{ type: "verse", number: 1, content: ["“Do not let your hearts be troubled. You believe in God; believe in Me as well."] }],
    bsbWordsOfJesus.JHN["14"]
  );

  assert.deepEqual(out.map(show), ["1 [“Do not let your hearts be troubled. You believe in God; believe in Me as well.]"]);
});

test("a verse split across paragraphs keeps its place in the marks", () => {
  const out = convert(
    [
      { type: "verse", number: 9, content: ["He told them,", { lineBreak: true, paragraph: "p" }, "“Come and see.”"] },
    ],
    { "9": [24, 11, 24] }
  );

  assert.deepEqual(out.map(show), ["9 He told them,", "¶", "9 [“Come and see.”]"]);
});

test("when a verse's text no longer matches the marks, AO Lab's own marks stand", () => {
  const out = convert(
    [{ type: "verse", number: 3, content: ["Jesus replied,", { text: "“Truly.”", wordsOfJesus: true }] }],
    { "3": [999] }
  );

  assert.deepEqual(out.map(show), ["3 Jesus replied, [“Truly.”]"]);
});

test("other translations keep AO Lab's own marks", () => {
  const out = convert([
    { type: "verse", number: 8, content: [{ text: "The wind bloweth where it listeth.", wordsOfJesus: true }] },
    { type: "verse", number: 9, content: ["Nicodemus answered and said unto him, How can these things be?"] },
  ]);

  assert.deepEqual(out.map(show), [
    "8 [The wind bloweth where it listeth.]",
    "9 Nicodemus answered and said unto him, How can these things be?",
  ]);
});

test("each poetry line is its own line, and the psalm title leaves verse 1", () => {
  // Psalm 23:1-3 with Psalm 3's "Selah".
  const out = convert([
    { type: "heading", content: ["The LORD Is My Shepherd"] },
    {
      type: "verse",
      number: 1,
      content: [
        { text: "A Psalm of David.", descriptive: true },
        { text: "The LORD is my shepherd;", poem: 1 },
        { noteId: 50 },
        { text: "I shall not want.", poem: 2 },
      ],
    },
    {
      type: "verse",
      number: 3,
      content: [
        { text: "He restores my soul;", poem: 1 },
        { text: "He guides me in the paths of righteousness", poem: 2 },
        { lineBreak: true },
        { text: "for the sake of His name.", poem: 2 },
        "Selah",
      ],
    },
  ]);

  assert.deepEqual(out.map(show), [
    "heading: The LORD Is My Shepherd",
    "hebrew_subtitle: A Psalm of David.",
    "1 The LORD is my shepherd; */ I shall not want.",
    "3 He restores my soul; / He guides me in the paths of righteousness / for the sake of His name. Selah",
  ]);
  const levels = out[3].type === "verse" ? out[3].inline.map((i) => (i.type === "formatted_text" ? i.poem : undefined)) : [];
  assert.deepEqual(levels, [1, undefined, 2, undefined, 2, undefined]);
});

test("a paragraph break inside a verse splits it, and a break after a heading is dropped", () => {
  // Genesis 14:20.
  const out = convert([
    { type: "heading", content: ["Melchizedek Blesses Abram"] },
    { type: "line_break" },
    {
      type: "verse",
      number: 20,
      content: [
        { text: "and blessed be God Most High,", poem: 1 },
        { text: "who has delivered your enemies into your hand.”", poem: 2 },
        { lineBreak: true, paragraph: "p" },
        "Then Abram gave Melchizedek a tenth of everything.",
      ],
    },
  ]);

  assert.deepEqual(out.map(show), [
    "heading: Melchizedek Blesses Abram",
    "20 and blessed be God Most High, / who has delivered your enemies into your hand.”",
    "¶",
    "20 Then Abram gave Melchizedek a tenth of everything.",
  ]);
});

test("no space lands before closing punctuation", () => {
  const out = convert([
    { type: "verse", number: 15, content: ["and you will strike his heel.", { noteId: 14 }, "”"] },
    { type: "verse", number: 23, content: ["which means, “God with us”", { noteId: 5 }, ")."] },
  ]);

  assert.deepEqual(out.map(show), ["15 and you will strike his heel.*”", "23 which means, “God with us”*)."]);
});
