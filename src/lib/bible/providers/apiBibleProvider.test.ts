// Fixtures are trimmed copies of what rest.api.bible returns for the NLT (content-type=json).
import assert from "node:assert/strict";
import { test } from "node:test";

import type { BibleContentElement } from "@/core/models/bibleModels";
import { apiBibleContentToCanonical, type ApiBibleContentItem } from "./apiBibleProvider";

const text = (value: string): ApiBibleContentItem => ({ type: "text", text: value });
const tag = (name: string, style: string, items: ApiBibleContentItem[]): ApiBibleContentItem => ({
  type: "tag",
  name,
  attrs: { style },
  items,
});
const para = (style: string, ...items: ApiBibleContentItem[]) => tag("para", style, items);
const char = (style: string, ...items: ApiBibleContentItem[]) => tag("char", style, items);
const verse = (number: number): ApiBibleContentItem => ({
  type: "tag",
  name: "verse",
  attrs: { number: String(number), style: "v" },
  items: [text(String(number))],
});

/** A verse as text, with words of Jesus in [brackets] and line breaks as " / ". */
const show = (el: BibleContentElement): string => {
  if (el.type === "line_break") return "¶";
  const body = el.inline
    .map((i) => {
      if (i.type === "inline_line_break") return "/ ";
      if (i.type === "text") return i.text;
      if (i.type === "formatted_text") return i.wordsOfJesus ? `[${i.text}]` : i.text;
      return "";
    })
    .join("");
  return el.type === "verse" ? `${el.number} ${body}` : `${el.type}: ${body}`;
};

test("each prose paragraph is its own paragraph, and a verse can run on into the next", () => {
  // John 3:2-5, shortened.
  const out = apiBibleContentToCanonical([
    para("p", verse(2), text("After dark he came to speak with Jesus. "), verse(3), text("Jesus replied, "), char("wj", text("“I tell you the truth,")), text(" "), char("wj", text("you must be born again.”"))),
    para("p", verse(4), text("“What do you mean?” exclaimed Nicodemus, ")),
    para("p", text("and he asked again.")),
  ]);

  assert.deepEqual(out.map(show), [
    "2 After dark he came to speak with Jesus.",
    "3 Jesus replied, [“I tell you the truth,] [you must be born again.”]",
    "¶",
    "4 “What do you mean?” exclaimed Nicodemus,",
    "¶",
    "4 and he asked again.",
  ]);
});

test("each poetry paragraph is one line, and the divine name is in capitals", () => {
  // Psalm 23:1 and 1 Samuel 2:1.
  const out = apiBibleContentToCanonical([
    para("d", text("A psalm of David.")),
    para("b"),
    para("q1", verse(1), text("The "), char("nd", text("Lord")), text(" is my shepherd;")),
    para("q2", text("I have all that I need.")),
    para("q1", verse(2), text("“My heart rejoices in the "), char("nd", text("Lord")), text("!")),
  ]);

  assert.deepEqual(out.map(show), [
    "hebrew_subtitle: A psalm of David.",
    "¶",
    "1 The LORD is my shepherd; / I have all that I need.",
    "2 “My heart rejoices in the LORD!",
  ]);
  const first = out[2];
  assert.equal(first.type, "verse");
  if (first.type === "verse") {
    const levels = first.inline.map((i) => (i.type === "formatted_text" ? i.poem : undefined));
    assert.deepEqual(levels, [1, 1, 1, undefined, 2]);
  }
});

test("a verse that opens in prose and continues as poetry breaks before the first line", () => {
  // Romans 9:25, as the WEB sets it.
  const out = apiBibleContentToCanonical([
    para("p", verse(25), text("As he says also in Hosea,")),
    para("q1", char("wj", text("“I will call them ‘my people,’"))),
    para("q2", text("which were not my people.”")),
    para("p", verse(26), text("It will be.")),
  ]);

  assert.deepEqual(out.map(show), [
    "25 As he says also in Hosea, / [“I will call them ‘my people,’ ]/ which were not my people.”",
    "¶",
    "26 It will be.",
  ]);
});

test("headings stay out of the verse text, and parallel references are left out", () => {
  // Psalm 119:8-9 around the acrostic heading "Beth".
  const out = apiBibleContentToCanonical([
    para("s1", text("The Sermon on the Mount")),
    para("r", text("(Luke 6:20-23)")),
    para("q1", verse(8), text("I will obey your decrees.")),
    para("qa", text("Beth")),
    para("q1", verse(9), text("How can a young person stay pure?")),
  ]);

  assert.deepEqual(out.map(show), [
    "heading: The Sermon on the Mount",
    "8 I will obey your decrees.",
    "heading: Beth",
    "9 How can a young person stay pure?",
  ]);
});
