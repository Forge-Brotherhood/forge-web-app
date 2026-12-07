import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanFinds, cleanUrl, flat } from "./clean";

const NOW = new Date("2026-12-07T15:00:00Z");
const find = (over: Record<string, string> = {}) => ({ kind: "event", title: "Lantern Walk", when: "Saturday 12 December, 5pm", starts: "2026-12-12", ends: "2026-12-12", where: "Riverside Park, Maple Hollow", what: "A walk with lanterns for families.", cost: "free", ahead: "", url: "https://parks.example.org/lantern-walk", ...over });

test("inline citations and Markdown links are taken out of the text", () => {
  assert.equal(flat("A walk with lanterns ([parks.example.org](https://parks.example.org/x?utm_source=openai)).  "), "A walk with lanterns");
  assert.equal(flat("See [the page](https://a.example.org/) for   more."), "See the page for more");
});

test("tracking parameters and text fragments are removed from addresses", () => {
  assert.equal(cleanUrl("https://parks.example.org/walk?utm_source=openai"), "https://parks.example.org/walk");
  assert.equal(cleanUrl("https://parks.example.org/walk?id=4&utm_medium=x&fbclid=abc"), "https://parks.example.org/walk?id=4");
  assert.equal(cleanUrl("https://parks.example.org/walk#:~:text=lanterns"), "https://parks.example.org/walk");
  assert.equal(cleanUrl("javascript:alert(1)"), null);
  assert.equal(cleanUrl("not a url"), null);
});

test("finds become rows; unusable ones are dropped and repeats kept once", () => {
  const rows = cleanFinds([find(), find(), find({ kind: "concert" }), find({ title: "" }), find({ url: "" }), find({ kind: "serve", title: "Coat drive", when: "", starts: "", ends: "", url: "https://help.example.org/coats?utm_campaign=w" })], "town-1", NOW);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].kind, "event");
  assert.equal(rows[0].what, "A walk with lanterns for families");
  assert.equal(rows[1].url, "https://help.example.org/coats");
  assert.equal(rows[1].startsAt, null);
  assert.equal(rows[1].expiresAt.toISOString(), "2026-12-21T15:00:00.000Z");
  assert.match(rows[0].id, /^[0-9a-f]{24}$/);
});

test("past-dated finds are dropped; one still on today is kept", () => {
  const rows = cleanFinds(
    [find({ title: "Last week", starts: "2026-11-30", ends: "2026-11-30" }), find({ title: "Yesterday", starts: "2026-12-06", ends: "2026-12-06" }), find({ title: "Today", starts: "2026-12-07", ends: "2026-12-07" }), find({ title: "Ran all autumn", starts: "2026-09-01", ends: "2026-12-01" })],
    "town-1",
    NOW
  );
  assert.deepEqual(rows.map((r) => r.title), ["Today"]);
  assert.equal(rows[0].expiresAt.toISOString(), "2026-12-08T12:00:00.000Z");
});

test("an end before the start is ignored", () => {
  const [row] = cleanFinds([find({ starts: "2026-12-12", ends: "2026-12-01" })], "town-1", NOW);
  assert.equal(row.endsAt, null);
  assert.equal(row.startsAt, "2026-12-12");
});
