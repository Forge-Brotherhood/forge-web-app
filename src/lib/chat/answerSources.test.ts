import assert from "node:assert/strict";
import { test } from "node:test";

import { answerSources, createCitationFilter, handedOutInHistory, handedOutSources, stripCitations } from "./answerSources";
import { iconLinks } from "@/lib/church/siteIcon";

const streamed = (deltas: string[]) => {
  const filter = createCitationFilter();
  const text = deltas.map((d) => filter.push(d)).join("") + filter.flush();
  return { text, refs: filter.refs };
};

test("citations are taken out of streamed text, even split across deltas", () => {
  assert.deepEqual(streamed(["Saturdays at 7am in the cafe [s4]. It meets ", "weekly [", "s12] [s4][inf", "erred]."]), {
    text: "Saturdays at 7am in the cafe. It meets weekly.",
    refs: ["s4", "s12"],
  });
});

test("brackets that are not citations, and line breaks before one, are kept", () => {
  assert.equal(streamed(["Read [John 3] ", "today.\n", "- item [s2]\n- next"]).text, "Read [John 3] today.\n- item\n- next");
  assert.equal(stripCitations("A [s1] and [S2]."), "A and.");
});

const SEARCH = JSON.stringify({
  ok: true,
  church: "Northside",
  sections: [{ page: "ways-groups", text: "Groups > Men's breakfast\n\nSaturdays at 7am in the cafe [s4]." }],
  sources: { s4: "https://northside.example/groups/mens-breakfast", s9: "https://northside.example/join-a-group/" },
});

test("a search answer hands out its citations, titled by the entry that cites them or by the address", () => {
  assert.deepEqual([...handedOutSources(SEARCH)], [
    ["s4", { url: "https://northside.example/groups/mens-breakfast", title: "Men's breakfast" }],
    ["s9", { url: "https://northside.example/join-a-group/", title: "Join a group" }],
  ]);
  const page = JSON.stringify({ ok: true, markdown: "# Groups\n\n### Tuesday Night Men\nDinner first [s7].", sources: { s7: "https://northside.example/men" } });
  assert.equal(handedOutSources(page).get("s7")?.title, "Tuesday Night Men");
  assert.equal(handedOutSources("not json").size, 0);
});

test("history hands out only the church tools' answers", () => {
  const history = [
    { type: "function_call", call_id: "a", name: "search_church", arguments: "{}" },
    { type: "function_call_output", call_id: "a", output: SEARCH },
    { type: "function_call", call_id: "b", name: "get_verse_notes", arguments: "{}" },
    { type: "function_call_output", call_id: "b", output: JSON.stringify({ sources: { s1: "https://elsewhere.example" } }) },
  ];
  assert.deepEqual([...handedOutInHistory(history, new Set(["search_church"])).keys()], ["s4", "s9"]);
});

test("sources: handed-out pages only, once each, in order of citation, with the church's icon", () => {
  const handedOut = new Map([
    ["s4", { url: "https://www.northside.example/groups/mens", title: "Men's breakfast" }],
    ["s5", { url: "https://www.northside.example/groups/mens", title: "Men's breakfast" }],
    ["s9", { url: "https://planningcenter.example/forms/1", title: "Form" }],
  ]);
  const sources = answerSources({
    refs: ["s9", "s4", "s5", "s77"],
    handedOut,
    church: { name: "Northside", host: "northside.example", readAt: new Date("2026-12-02T10:00:00Z") },
  });
  assert.deepEqual(
    sources.map((s) => [s.url, s.host, s.icon, s.readAt]),
    [
      ["https://planningcenter.example/forms/1", "planningcenter.example", null, "2026-12-02"],
      ["https://www.northside.example/groups/mens", "northside.example", "/api/church-icon/northside.example", "2026-12-02"],
    ]
  );
});

test("icon links: the touch icon first, then icons; never SVG", () => {
  const html = `<link rel="icon" href="/fav.svg" type="image/svg+xml"><link rel="shortcut icon" href="/favicon-32.png"><link rel="apple-touch-icon" sizes="180x180" href="https://cdn.example/touch.png">`;
  assert.deepEqual(iconLinks(html, "https://northside.example/"), ["https://cdn.example/touch.png", "https://northside.example/favicon-32.png"]);
});
