// The pipeline's code steps on real pages (church-knowledge-phase1-plan.md §8): the Phase 0 site shapes
// as fixtures (fixtures/, text the spike saved), the read budget and its cursor, long pages, the
// always-read rule, the completeness pass's list, chunks. No network and no model: a scripted model and
// a local fetch stand in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { Fetcher, type FetchLike } from "@/lib/church/reader/fetcher";
import { checkPage, indexSource } from "./check";
import { alwaysRead, choosePages } from "./choose";
import { addSource, newKnowledge, textLines, type Knowledge } from "./context";
import { chunkPage } from "./index";
import { mapSite } from "./map";
import type { KnowledgeModel } from "./model";
import { noteText } from "./notes";
import { readable, readEntries, readingOrder } from "./read";
import { renderThin } from "./render";
import { missingNames, pageEnds } from "./write";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");
const asHtml = (text: string) => `<html><body>${text.split("\n").map((l) => `<p>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`).join("")}</body></html>`;
const noModel: KnowledgeModel = async () => {
  throw new Error("no model in this test");
};

/** A fetcher over a map of address -> page; robots.txt is absent everywhere. */
function site(pages: Record<string, string>, maxRequests = 1000) {
  const fetch: FetchLike = async (url) => {
    if (new URL(url).pathname === "/robots.txt") return new Response("", { status: 404 });
    const body = pages[url];
    return body == null ? new Response("not found", { status: 404 }) : new Response(body, { status: 200, headers: { "content-type": "text/html" } });
  };
  return new Fetcher({ fetch, maxRequests, hostGapMs: 0 });
}

function church(website: string, opts: { render?: Knowledge["deps"]["render"]; pages?: Record<string, string>; reads?: number; model?: KnowledgeModel } = {}): Knowledge {
  const k = newKnowledge({ name: "Test Church", website }, "2026-11-30", {
    fetcher: site(opts.pages ?? {}, opts.reads ?? 1000),
    model: opts.model ?? noModel,
    render: opts.render,
    budget: { reads: opts.reads ?? 1000, cents: 100 },
    sleep: async () => undefined,
  });
  k.homeUrl = website;
  k.inSite = (u) => u.startsWith(website);
  return k;
}

test("a JavaScript site (Saddleback): a thin page is rendered, and a real gain switches the site to rendering", async () => {
  const rendered = fixture("saddleback-locations.rendered.txt");
  const k = church("https://saddleback.com/", { render: async (url) => ({ html: asHtml(url.endsWith("/locations/") ? rendered : "Locations\nWatch\nA page drawn the same as it was fetched, with enough words of its own to pass the menus test easily, twice over and more."), finalUrl: url }) });
  k.chrome = new Set(textLines(fixture("saddleback-home.txt")));
  k.renderedHome = true;
  const plain = fixture("saddleback-locations.plain.txt");
  const page = { body: asHtml(plain), finalUrl: "https://saddleback.com/locations/" };
  const text = await renderThin(k, page, plain);
  assert.ok(textLines(rendered).slice(10, 20).every((l) => text.includes(l)), "returns the rendered text");
  assert.ok(text.length > plain.length * 3, "rendering drew the page's own text");
  assert.ok(k.renderAll, "the site switched to rendering");
  // After the switch, a page with plenty of static text of its own is rendered too.
  const before = k.cost.renders;
  await renderThin(k, { body: "<p>x</p>", finalUrl: "https://saddleback.com/about/" }, "A long static page ".repeat(20));
  assert.equal(k.cost.renders, before + 1);
});

test("a campus page as the website (Saddleback Lake Forest): the map reaches the rest of the site and its sitemap", async () => {
  const campus = "https://saddleback.com/locations/campus-page/lake-forest-campus/";
  const k = church(campus, {
    pages: {
      [campus]: `<html><body><a href="/about/">About</a><a href="/groups/">Groups</a><a href="https://other.example/x">Other</a><p>${"Lake Forest campus. Sundays 9 and 11 AM. ".repeat(20)}</p></body></html>`,
      "https://saddleback.com/sitemap.xml": `<urlset><url><loc>https://saddleback.com/beliefs/</loc></url></urlset>`,
    },
  });
  await mapSite(k);
  const found = [...k.candidates.keys()];
  for (const path of ["about", "groups", "beliefs"]) assert.ok(found.includes(`https://saddleback.com/${path}`), `${path} is a candidate`);
  assert.ok(!found.some((u) => u.includes("other.example")), "another site's page is not");
});

test("pages sent as data (St. Mary): never read as text; rendered, without switching the site", async () => {
  const body = fixture("st-mary-page-data.txt");
  assert.ok(!body.trimStart().startsWith("<"));
  const page = () => ({ body, finalUrl: "https://www.stmarycatholic.org/mass-times", contentType: "text/html" });
  const plainSite = church("https://www.stmarycatholic.org/");
  assert.equal(await readable(plainSite, page(), page().finalUrl), null, "no browser: the data page is not read as text");
  assert.equal(plainSite.unread.at(-1)?.why, "javascript");
  const drawn = "Mass Times\nSaturday Vigil: 4:00 PM\nSunday: 8:00 AM, 10:00 AM\n" + "The parish welcomes everyone to Mass.\n".repeat(12);
  const k = church("https://www.stmarycatholic.org/", { render: async (url) => ({ html: asHtml(drawn), finalUrl: url }) });
  k.renderedHome = true;
  const text = await readable(k, page(), page().finalUrl);
  assert.ok(text?.includes("Saturday Vigil: 4:00 PM"));
  assert.ok(!text?.includes("dmBody"), "none of the data's CSS");
  assert.equal(k.renderAll, false);
});

test("a home page that repeats every page (Prospect): a thin page on a plain site is read as it is", async () => {
  const k = church("https://sites.google.com/view/prospectbaptistwalland", { render: async () => null });
  k.chrome = new Set(textLines(fixture("prospect-home.txt")));
  const text = fixture("prospect-bible-study.txt");
  const got = await readable(k, { body: asHtml(text), finalUrl: "https://sites.google.com/view/prospectbaptistwalland/worship/wednesday-bible-study", contentType: "text/html" }, "x");
  assert.ok(got?.includes("Wednesday Bible Study"));
  assert.equal(k.unread.length, 0);
});

test("entry pages with the office address in the footer (Rock Bridge): the notes see only the entry's own lines", () => {
  const k = church("https://rockbridge.cc/");
  k.chrome = new Set(textLines(fixture("rock-bridge-home.txt")));
  const listing = addSource(k, { url: "https://rockbridge.cc/connect-group/", kind: "church", role: "directory", of: "ways", text: "Connect Groups\n".repeat(30) });
  const entry = addSource(k, { url: "https://rockbridge.cc/connect-group/connect-group-marriage-group-guevara/", kind: "church", role: "ways", text: fixture("rock-bridge-group.txt"), entryOf: listing.ref });
  assert.match(entry.text, /121 W\. Crawford St\./);
  const own = noteText(k, entry);
  assert.doesNotMatch(own, /Crawford St/, "the office address is furniture");
  assert.match(own, /Marriage/i, "the group's own lines stay");
  assert.equal(noteText(k, { ...entry, entryOf: undefined }), entry.text, "a page that is not an entry is sent whole");
});

test("a page in Chinese (Saddleback): a name beside its own-language form is kept", () => {
  const index = new Map([["s1", indexSource(fixture("saddleback-mandarin-group.txt"))]]);
  const kept = (s: string) => checkPage(s, index, "Saddleback Church").report.kept;
  assert.equal(kept("The Chinese (中文堂) congregation's small group meets Thursdays at 7:00 PM in the Plaza Building. [s1]"), 1);
  assert.equal(kept("The Chinese congregation's small group meets Thursdays at 7:00 PM in the Plaza Building. [s1]"), 0);
  assert.equal(kept("The Chinese (中文堂) congregation's small group meets Fridays at 7:00 PM. [s1]"), 0, "a wrong day still drops");
});

test("the read budget stops a directory part-way; the next run carries on where it stopped", async () => {
  const base = "https://example.church/groups/";
  const pages: Record<string, string> = {};
  const urls = Array.from({ length: 30 }, (_, i) => `${base}group-${String(i).padStart(2, "0")}/`);
  for (const u of urls) pages[u] = asHtml(`Group ${u.slice(-3, -1)}\nMeets Tuesdays at 7 pm in the fellowship hall, all welcome, bring a friend along.\n`.repeat(8));
  const first = church("https://example.church/", { pages, reads: 12 });
  first.directories.push({ ref: "s1", url: base, of: "ways", listingPages: 1, found: urls.length, read: 0, queue: readingOrder(urls) });
  assert.notDeepEqual(first.directories[0].queue.slice(0, 5), urls.slice(0, 5), "not read in the listing's order");
  await readEntries(first);
  const d = first.directories[0];
  assert.ok(d.read > 0 && d.read < urls.length, `read ${d.read} of ${urls.length}`);
  assert.equal(d.read + d.queue.length, urls.length, "everything not read is still queued");
  // The next refresh: a new budget, the queue as its cursor, the pages already read known.
  const next = church("https://example.church/", { pages, reads: 1000 });
  next.sources.push(...first.sources);
  next.lastRef = first.lastRef;
  next.directories.push({ ...d, queue: [...d.queue] });
  await readEntries(next);
  assert.equal(next.directories[0].queue.length, 0);
  assert.equal(new Set(next.sources.map((s) => s.url)).size, urls.length, "every entry read once");
});

test("a long page is split into parts, not cut", () => {
  const k = church("https://example.church/");
  const text = Array.from({ length: 1400 }, (_, i) => `Missionary ${i}: serving with an organisation abroad.`).join("\n");
  const first = addSource(k, { url: "https://example.church/missions", kind: "church", role: "other-useful", text });
  const parts = k.sources.filter((s) => s.url === first.url);
  assert.ok(parts.length >= 3, `${parts.length} parts`);
  assert.deepEqual(parts.map((p) => p.part), parts.map((_, i) => i + 1));
  assert.ok(parts.every((p) => p.text.length <= 30_000));
  assert.match(parts.at(-1)!.text, /Missionary 1399:/, "the end of the page is kept");
  assert.equal(new Set(parts.map((p) => p.ref)).size, parts.length, "each part has its own ref");
});

test("always-read pages: services, beliefs, groups, events and next steps, whatever the model picks", async () => {
  const candidates = new Map(
    [
      ["https://x.church/about/what-we-believe", ""],
      ["https://x.church/service-times", ""],
      ["https://x.church/groups", "Groups"],
      ["https://x.church/events/christmas-eve/2026/details", "Christmas Eve"],
      ["https://x.church/give", "Give"],
      ["https://x.church/start", "Next Steps"],
    ].map(([url, text]) => [url, { url, text }])
  );
  assert.deepEqual(
    alwaysRead(candidates).map((c) => `${c.role} ${c.url}`),
    ["beliefs https://x.church/about/what-we-believe", "gathering https://x.church/service-times", "ways https://x.church/groups", "next-steps https://x.church/start"]
  );
  const k = church("https://x.church/", { model: async () => ({ json: { pages: [{ url: "https://x.church/give", role: "other-useful" }, { url: "https://x.church/groups", role: "directory", of: "ways" }] }, usage: {} }) });
  const chosen = await choosePages(k, "map", candidates, 2);
  assert.deepEqual(chosen.slice(0, 4).map((c) => c.url), ["https://x.church/about/what-we-believe", "https://x.church/service-times", "https://x.church/groups", "https://x.church/start"]);
  assert.equal(chosen.find((c) => c.url.endsWith("/groups"))?.role, "directory", "the model's role wins when it picked the page too");
  assert.ok(chosen.some((c) => c.url.endsWith("/give")));
});

test("the completeness pass lists named things in the notes that the page never mentions", () => {
  const k = church("https://x.church/");
  const s = addSource(k, { url: "https://x.church/groups", kind: "church", role: "ways", text: "x" });
  s.notes = "Men's Breakfast\nTuesdays at 6:30 am in Fellowship Hall.\nRooted\nA six-week class led by Pastor Chris Elrod.\nWomen's Tuesday Study\nMeets in The Loft.";
  const draft = "# Ways\n\n### Men's Breakfast\nTuesdays at 6:30 am in Fellowship Hall. [s1]\n\n### Rooted\nA six-week class. [s1]";
  assert.deepEqual(missingNames([s], draft, "Test Church"), ["Women's Tuesday Study", "Chris Elrod", "Loft"]);
});

test("chunks carry the page title and heading path; ends only when every entry ends", () => {
  const md = "# What's on\n\n## December\n\n### Christmas Eve\n<!-- ends: 2026-12-24 -->\nServices at 4 pm. [s1]\n\n### Carols\n<!-- ends: 2026-12-20 -->\nSing along. [s2]";
  const chunks = chunkPage(md);
  assert.deepEqual(chunks, ["What's on > December > Christmas Eve\n\nServices at 4 pm. [s1]", "What's on > December > Carols\n\nSing along. [s2]"]);
  assert.equal(pageEnds(md), "2026-12-24");
  assert.equal(pageEnds(md + "\n\n### Choir\nEvery Thursday. [s3]"), null);
});
