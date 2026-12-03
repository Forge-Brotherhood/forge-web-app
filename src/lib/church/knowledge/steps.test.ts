import assert from "node:assert/strict";
import { test } from "node:test";
import { Fetcher, type FetchLike } from "@/lib/church/reader/fetcher";
import { newKnowledge, type Knowledge, type Source } from "./context";
import { dueLayer, type Layer } from "./layers";
import type { KnowledgeModel } from "./model";
import { applyCursor, cursorOf, refreshCursor, type Phase } from "./state";
import { runPhase } from "./phase";

// A read carried across Workflow steps (church-knowledge-phase1-plan.md §3) ends where a read done in
// one go does: after every step the run is rebuilt from its sources and its cursor, both through JSON
// as the database keeps them, and each step is given no time, so it does the least it can.

const SITE = "https://test.church/";
const words = (topic: string) => Array.from({ length: 12 }, (_, i) => `${topic} line ${i + 1} tells visitors about ${topic} at Test Church in plain words.`).join("\n");
const page = (topic: string, links: string[]) => `<html><body><nav><a href="/about/">About</a> <a href="/beliefs/">Beliefs</a> <a href="/groups/">Groups</a> <a href="/serve/">Serve</a></nav><main>${words(topic)
  .split("\n")
  .map((l) => `<p>${l}</p>`)
  .join("")}${links.map((l) => `<a href="${l}">${l}</a>`).join(" ")}</main></body></html>`;
const SITE_PAGES: Record<string, string> = {
  [SITE]: page("welcome", []),
  [`${SITE}about/`]: page("history", ["/staff/"]),
  [`${SITE}staff/`]: page("staff", []),
  [`${SITE}beliefs/`]: page("beliefs", []),
  [`${SITE}groups/`]: page("groups", ["/groups/men/", "/groups/women/", "/groups/youth/", "/groups/seniors/"]),
  [`${SITE}groups/men/`]: page("men's breakfast", []),
  [`${SITE}groups/women/`]: page("women's bible study", []),
  [`${SITE}groups/youth/`]: page("youth night", []),
  [`${SITE}groups/seniors/`]: page("seniors lunch", []),
  [`${SITE}serve/`]: page("serving teams", []),
};
let PAGES: Record<string, string> = { ...SITE_PAGES };
const ROLES: Record<string, string> = { about: "about", staff: "about", beliefs: "beliefs", groups: "directory", serve: "ways" };
const calls = { notes: 0, write: 0 };

const model: KnowledgeModel = async (call) => {
  const usage = { input_tokens: 100, output_tokens: 50 };
  if (call.input.includes("Candidate pages")) {
    const urls = [...call.input.matchAll(/^- (\S+)/gm)].map((m) => m[1]);
    // Directory entries are left to the directory, as the model usually does.
    const top = urls.filter((url) => new URL(url).pathname.split("/").filter(Boolean).length === 1);
    return { json: { pages: top.map((url) => ({ url, role: ROLES[new URL(url).pathname.split("/")[1]] ?? "other-useful", of: "ways" })) }, usage };
  }
  if (call.input.includes("<<<PAGE")) {
    calls.notes++;
    const notes = [...call.input.matchAll(/<<<PAGE (s\d+)\n([\s\S]*?)\nPAGE \1>>>/g)].map((m) => ({ id: m[1], notes: m[2].split("\n").find((l) => /line 1 /.test(l)) ?? "" }));
    return { json: { notes }, usage };
  }
  // A write call: one entry per note, citing it.
  calls.write++;
  const file = call.input.match(/\b([a-z0-9-]+\.md)\b/)?.[1] ?? "page.md";
  const entries = [...call.input.matchAll(/^\[(s\d+)\] [^\n]*\n([^\n]+)/gm)].map((m) => `### ${m[2].split(" line")[0]}\n\n${m[2]} [${m[1]}]`);
  return { json: { pages: [{ file, markdown: `# ${file}\n\n${entries.join("\n\n")}` }] }, usage };
};

function knowledge(sources: Source[], reads: number, cents: number): Knowledge {
  const fetch: FetchLike = async (url) => {
    if (new URL(url).pathname === "/robots.txt") return new Response("", { status: 404 });
    const body = PAGES[url];
    return body == null ? new Response("not found", { status: 404 }) : new Response(body, { status: 200, headers: { "content-type": "text/html" } });
  };
  return newKnowledge({ name: "Test Church", website: SITE }, "2026-11-30", { fetcher: new Fetcher({ fetch, maxRequests: 1000, hostGapMs: 0 }), model, budget: { reads, cents }, sleep: async () => undefined }, sources);
}

type Cited = Array<{ file: string; section: string; refs: string[] }>;
type RunOpts = { until?: () => number; sources?: Source[]; cursor?: any; cited?: Cited; layer?: Layer | null; stopAt?: Phase; reads?: number; cents?: number };

/** A first read (or, given a layer and the last run's sources and cursor, a refresh) carried step by step until `stopAt`. */
async function read(opts: RunOpts = {}) {
  const { until = () => Infinity, layer = null, stopAt = "index", reads = 250, cents = 150, cited = [] } = opts;
  let sources: Source[] = opts.sources ?? [];
  let cursor: any = JSON.parse(JSON.stringify(opts.cursor ?? {})); // as the database keeps it
  let steps = 0;
  let k!: Knowledge;
  const touched: string[] = [];
  await new Promise((r) => setTimeout(r, 2)); // a run starts after the last one's reads
  const startedAt = Date.now();
  for (let phase: Phase = cursor.phase ?? "map"; phase !== stopAt; steps++) {
    assert.ok(steps < 200, "the run ends");
    k = knowledge(JSON.parse(JSON.stringify(sources)), reads, cents);
    if (cursor.phase) applyCursor(k, cursor);
    const run = { k, phase, queue: cursor.queue ?? [], jobsDone: cursor.jobsDone ?? 0, touched: cursor.touched ?? [], changed: cursor.changed ?? [], cited, churchId: "c1", layer, startedAt };
    phase = await runPhase(run, until());
    cursor = JSON.parse(JSON.stringify(cursorOf(run, phase)));
    sources = k.sources;
    touched.splice(0, touched.length, ...run.touched);
  }
  // The pages saved after the run, as savePages leaves them (without removals).
  const written: Cited = cursor.pages.map((p: any) => ({ file: p.file.replace(/\.md$/, ""), section: p.section, refs: [...new Set([...p.markdown.matchAll(/\[(s\d+)\]/gi)].map((m: RegExpMatchArray) => m[1].toLowerCase()))] }));
  const saved = [...cited.filter((p) => !written.some((w) => w.file === p.file)), ...written];
  return { sources, cursor, steps, k, touched, saved };
}

/** A refresh of `layer` after `last`, as the cron would open it, stopping before who-they-are (which reads the database). */
const refreshAfter = (last: Awaited<ReturnType<typeof read>>, layer: Layer, reads = 250, cents = 150) => read({ sources: last.sources, cursor: refreshCursor(last.cursor), cited: last.saved, layer, stopAt: "who", reads, cents });

test("a read carried across steps ends where a read in one go does", async () => {
  const oneGo = await read();
  const stepped = await read({ until: () => 0 });
  assert.ok(stepped.steps > oneGo.steps, `stepped in more steps (${stepped.steps} vs ${oneGo.steps})`);
  const shape = (r: typeof oneGo) => r.sources.map((s) => `${s.ref} ${s.role} ${s.entryOf ?? ""} ${s.url} ${s.notes}`);
  assert.deepEqual(shape(stepped), shape(oneGo));
  assert.ok(oneGo.sources.some((s) => s.url.endsWith("/staff/")), "the second level was read");
  assert.equal(oneGo.sources.filter((s) => s.entryOf).length, 4, "every directory entry was read");
  const pages = (r: typeof oneGo) => Object.fromEntries(r.cursor.pages.map((p: any) => [p.file, p.markdown]));
  assert.deepEqual(pages(stepped), pages(oneGo));
  assert.ok(Object.keys(pages(oneGo)).length >= 3, "pages were written");
  assert.deepEqual(stepped.cursor.directories, oneGo.cursor.directories);
  assert.equal(stepped.cursor.fetcher.requests, oneGo.cursor.fetcher.requests, "robots.txt was not fetched again in later steps");
});

const shapeOf = (srcs: Source[]) => srcs.map((s) => `${s.ref} ${s.url} ${s.textHash} ${s.notes}`);

test("a refresh of a site that has not changed takes no notes and writes nothing", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  for (const layer of ["teaching", "ways", "foundations"] as Layer[]) {
    Object.assign(calls, { notes: 0, write: 0 });
    const r = await refreshAfter(first, layer);
    assert.deepEqual(shapeOf(r.sources), shapeOf(first.sources), `${layer}: sources unchanged`);
    assert.deepEqual(calls, { notes: 0, write: 0 }, `${layer}: no model calls`);
    assert.equal(r.k.pages.size, 0, `${layer}: nothing written`);
  }
});

test("a changed page keeps its ref, and only its own section is written again", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  const men = first.sources.find((s) => s.url.endsWith("/groups/men/"))!;
  PAGES[men.url] = page("men's breakfast moved to saturdays", []);
  Object.assign(calls, { notes: 0, write: 0 });
  const r = await refreshAfter(first, "ways");
  const after = r.sources.find((s) => s.url === men.url)!;
  assert.equal(after.ref, men.ref, "same ref");
  assert.notEqual(after.textHash, men.textHash);
  assert.match(after.notes ?? "", /saturdays/, "notes taken again");
  assert.equal(calls.notes, 1, "only the changed page");
  assert.deepEqual(r.touched, ["ways-to-belong"]);
  assert.ok(r.k.pages.size > 0 && [...r.k.pages.values()].every((p) => p.section === "ways-to-belong"), "only ways to belong written");
  assert.deepEqual(shapeOf(r.sources.filter((s) => s.url !== men.url)), shapeOf(first.sources.filter((s) => s.url !== men.url)), "nothing else changed");
  // The same change seen by the foundations layer is not its business.
  Object.assign(calls, { notes: 0, write: 0 });
  const other = await refreshAfter(first, "foundations");
  assert.deepEqual(calls, { notes: 0, write: 0 });
  assert.deepEqual(other.touched, []);
});

test("an entry gone from its directory is removed, and a new one is read", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  const before = first.cursor.directories[0];
  delete PAGES[`${SITE}groups/seniors/`];
  PAGES[`${SITE}groups/`] = page("groups", ["/groups/men/", "/groups/women/", "/groups/youth/", "/groups/kids/"]);
  PAGES[`${SITE}groups/kids/`] = page("kids club", []);
  const r = await refreshAfter(first, "ways");
  const entries = r.sources.filter((s) => s.entryOf).map((s) => new URL(s.url).pathname).sort();
  assert.deepEqual(entries, ["/groups/kids/", "/groups/men/", "/groups/women/", "/groups/youth/"]);
  assert.equal(r.cursor.directories[0].found, 4);
  assert.equal(r.cursor.directories[0].read, 4);
  assert.equal(before.read, 4);
  const removed = first.sources.find((s) => s.url.endsWith("/seniors/"))!;
  assert.ok(Number(r.sources.find((s) => s.url.endsWith("/kids/"))!.ref.slice(1)) > Number(removed.ref.slice(1)), "a removed ref is never given again");
  assert.deepEqual(r.touched, ["ways-to-belong"]);
});

test("a directory the budget stopped part-way carries on at the next refresh", async () => {
  PAGES = { ...SITE_PAGES };
  const full = await read();
  const first = await read({ reads: full.cursor.fetcher.requests - 2 });
  const d = first.cursor.directories[0];
  assert.ok(d.read < 4 && d.queue.length === 4 - d.read, `stopped part-way (${d.read} of 4 read)`);
  const r = await refreshAfter(first, "ways");
  assert.equal(r.sources.filter((s) => s.entryOf && s.role !== "directory").length, 4, "every entry read");
  assert.equal(r.cursor.directories[0].queue.length, 0);
});

test("a refresh reads new entries first, then the known ones the longest unread first", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  const known = first.sources.filter((s) => s.entryOf);
  PAGES[`${SITE}groups/`] = page("groups", ["/groups/men/", "/groups/women/", "/groups/youth/", "/groups/seniors/", "/groups/kids/"]);
  PAGES[`${SITE}groups/kids/`] = page("kids club", []);
  // A refresh with all it needs but two reads: the new entry, and one known entry again.
  const all = await refreshAfter(first, "ways", 1000);
  const r1 = await refreshAfter(first, "ways", all.cursor.fetcher.requests - known.length + 1);
  const fetched = (r: typeof r1) => new Map(r.sources.map((s) => [new URL(s.url).pathname, s.fetchedAt]));
  const was = fetched(first);
  const again1 = [...fetched(r1)].filter(([path, at]) => was.has(path) && at !== was.get(path) && path.startsWith("/groups/") && path !== "/groups/").map(([path]) => path);
  assert.ok(r1.sources.some((s) => s.url.endsWith("/kids/")), "the new entry was read");
  assert.equal(again1.length, 1, `one known entry read again (${again1})`);
  assert.equal(again1[0], new URL(known[0].url).pathname, "the one read longest ago");
  // The next refresh, with no new entry, has two reads for known ones: it carries on where the last stopped.
  const r2 = await refreshAfter(r1, "ways", all.cursor.fetcher.requests - known.length + 1);
  const was1 = fetched(r1);
  const again2 = [...fetched(r2)].filter(([path, at]) => at !== was1.get(path) && path.startsWith("/groups/") && path !== "/groups/").map(([path]) => path);
  assert.deepEqual(again2, known.slice(1, 3).map((s) => new URL(s.url).pathname), "then the next longest unread");
});

test("a changed listing writes no page again: only its entries' own pages count", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  PAGES[`${SITE}groups/`] = page("groups, now with a welcome line", ["/groups/men/", "/groups/women/", "/groups/youth/", "/groups/seniors/"]);
  Object.assign(calls, { notes: 0, write: 0 });
  const r = await refreshAfter(first, "ways");
  assert.equal(calls.notes, 1, "the listing's notes taken again");
  assert.equal(calls.write, 0, "nothing written");
  assert.deepEqual(r.cursor.changed, []);
});

test("a changed page writes again only the page written from it", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  assert.deepEqual(first.saved.filter((p) => p.section === "ways-to-belong").map((p) => p.file).sort(), ["ways-groups", "ways-to-belong"]);
  PAGES[`${SITE}serve/`] = page("serving teams on sundays", []);
  const hub = await refreshAfter(first, "ways");
  assert.deepEqual([...hub.k.pages.keys()], ["ways-to-belong.md"], "a hub page: only the section's own page");
  PAGES = { ...SITE_PAGES, [`${SITE}groups/men/`]: page("men's breakfast moved to saturdays", []) };
  const entry = await refreshAfter(first, "ways");
  assert.deepEqual([...entry.k.pages.keys()], ["ways-groups.md"], "an entry: only its directory's page");
  delete PAGES[`${SITE}groups/seniors/`];
  PAGES[`${SITE}groups/`] = page("groups", ["/groups/men/", "/groups/women/", "/groups/youth/"]);
  const gone = await refreshAfter(entry, "ways");
  assert.deepEqual([...gone.k.pages.keys()], ["ways-groups.md"], "an entry gone: the page that cited it");
});

test("a page citing a source that is now written on another page is written again", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  const beliefs = first.sources.find((s) => s.url.endsWith("/beliefs/"))!;
  // As if a directory had been split again: the groups page cites a source it is no longer written from.
  const saved = first.saved.map((p) => (p.file === "ways-groups" ? { ...p, refs: [...p.refs, beliefs.ref] } : p));
  const r = await refreshAfter({ ...first, saved }, "ways");
  assert.deepEqual([...r.k.pages.keys()], ["ways-groups.md"]);
});

test("a page the budget did not write is written at the next refresh, whatever layer comes between", async () => {
  PAGES = { ...SITE_PAGES };
  const first = await read();
  const men = first.sources.find((s) => s.url.endsWith("/groups/men/"))!;
  PAGES[men.url] = page("men's breakfast moved to saturdays", []);
  // Enough for one notes call, not for a write.
  const stopped = await refreshAfter(first, "ways", 250, 0.001);
  assert.match(stopped.sources.find((s) => s.ref === men.ref)!.notes ?? "", /saturdays/);
  assert.equal(stopped.k.pages.size, 0, "nothing written");
  assert.deepEqual(stopped.cursor.changed, [men.ref], "the change waits");
  const between = await refreshAfter(stopped, "teaching");
  assert.deepEqual(between.cursor.changed, [men.ref], "another layer carries it on");
  const next = await refreshAfter(between, "ways");
  assert.deepEqual([...next.k.pages.keys()], ["ways-groups.md"]);
  assert.match(next.k.pages.get("ways-groups.md")!.markdown, /saturdays/);
  assert.deepEqual(next.cursor.changed, []);
});

test("the most overdue layer is due: teaching daily (12 hours on Sunday and Monday), ways weekly, foundations monthly", () => {
  const h = 3_600_000;
  const wed = new Date("2026-12-02T12:00:00Z");
  const first = new Date(wed.getTime() - 2 * h);
  assert.equal(dueLayer(wed, first, {}), null, "nothing due two hours after the first read");
  assert.equal(dueLayer(wed, new Date(wed.getTime() - 25 * h), {})?.layer, "teaching");
  assert.equal(dueLayer(wed, new Date(wed.getTime() - 8 * 24 * h), { teaching: new Date(wed.getTime() - h) })?.layer, "ways");
  assert.equal(dueLayer(wed, new Date(wed.getTime() - 31 * 24 * h), { teaching: new Date(wed.getTime() - 25 * h), ways: new Date(wed.getTime() - h) })?.layer, "foundations", "the most overdue first");
  const sun = new Date("2026-12-06T12:00:00Z");
  assert.equal(dueLayer(sun, first, { teaching: new Date(sun.getTime() - 13 * h) })?.layer, "teaching", "twice a day on Sunday");
});
