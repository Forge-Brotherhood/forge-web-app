import assert from "node:assert/strict";
import { test } from "node:test";
import { Fetcher, type FetchLike } from "@/lib/church/reader/fetcher";
import { newKnowledge, type Knowledge, type Source } from "./context";
import type { KnowledgeModel } from "./model";
import { applyCursor, cursorOf, type Phase } from "./state";
import { runPhase } from "./steps";

// A read carried across Workflow steps (church-knowledge-phase1-plan.md §3) ends where a read done in
// one go does: after every step the run is rebuilt from its sources and its cursor, both through JSON
// as the database keeps them, and each step is given no time, so it does the least it can.

const SITE = "https://test.church/";
const words = (topic: string) => Array.from({ length: 12 }, (_, i) => `${topic} line ${i + 1} tells visitors about ${topic} at Test Church in plain words.`).join("\n");
const page = (topic: string, links: string[]) => `<html><body><nav><a href="/about/">About</a> <a href="/beliefs/">Beliefs</a> <a href="/groups/">Groups</a></nav><main>${words(topic)
  .split("\n")
  .map((l) => `<p>${l}</p>`)
  .join("")}${links.map((l) => `<a href="${l}">${l}</a>`).join(" ")}</main></body></html>`;
const PAGES: Record<string, string> = {
  [SITE]: page("welcome", []),
  [`${SITE}about/`]: page("history", ["/staff/"]),
  [`${SITE}staff/`]: page("staff", []),
  [`${SITE}beliefs/`]: page("beliefs", []),
  [`${SITE}groups/`]: page("groups", ["/groups/men/", "/groups/women/", "/groups/youth/", "/groups/seniors/"]),
  [`${SITE}groups/men/`]: page("men's breakfast", []),
  [`${SITE}groups/women/`]: page("women's bible study", []),
  [`${SITE}groups/youth/`]: page("youth night", []),
  [`${SITE}groups/seniors/`]: page("seniors lunch", []),
};
const ROLES: Record<string, string> = { about: "about", staff: "about", beliefs: "beliefs", groups: "directory" };

const model: KnowledgeModel = async (call) => {
  const usage = { input_tokens: 100, output_tokens: 50 };
  if (call.input.includes("Candidate pages")) {
    const urls = [...call.input.matchAll(/^- (\S+)/gm)].map((m) => m[1]);
    // Directory entries are left to the directory, as the model usually does.
    const top = urls.filter((url) => new URL(url).pathname.split("/").filter(Boolean).length === 1);
    return { json: { pages: top.map((url) => ({ url, role: ROLES[new URL(url).pathname.split("/")[1]] ?? "other-useful", of: "ways" })) }, usage };
  }
  if (call.input.includes("<<<PAGE")) {
    const notes = [...call.input.matchAll(/<<<PAGE (s\d+)\n([\s\S]*?)\nPAGE \1>>>/g)].map((m) => ({ id: m[1], notes: m[2].split("\n").find((l) => /line 1 /.test(l)) ?? "" }));
    return { json: { notes }, usage };
  }
  // A write call: one entry per note, citing it.
  const file = call.input.match(/\b([a-z0-9-]+\.md)\b/)?.[1] ?? "page.md";
  const entries = [...call.input.matchAll(/^\[(s\d+)\] [^\n]*\n([^\n]+)/gm)].map((m) => `### ${m[2].split(" line")[0]}\n\n${m[2]} [${m[1]}]`);
  return { json: { pages: [{ file, markdown: `# ${file}\n\n${entries.join("\n\n")}` }] }, usage };
};

function knowledge(sources: Source[]): Knowledge {
  const fetch: FetchLike = async (url) => {
    if (new URL(url).pathname === "/robots.txt") return new Response("", { status: 404 });
    const body = PAGES[url];
    return body == null ? new Response("not found", { status: 404 }) : new Response(body, { status: 200, headers: { "content-type": "text/html" } });
  };
  return newKnowledge({ name: "Test Church", website: SITE }, "2026-11-30", { fetcher: new Fetcher({ fetch, maxRequests: 1000, hostGapMs: 0 }), model, budget: { reads: 250, cents: 150 }, sleep: async () => undefined }, sources);
}

async function read(until: () => number) {
  let sources: Source[] = [];
  let cursor: any = {};
  let steps = 0;
  for (let phase: Phase = "map"; phase !== "index"; steps++) {
    assert.ok(steps < 200, "the run ends");
    const k = knowledge(JSON.parse(JSON.stringify(sources)));
    if (cursor.phase) applyCursor(k, cursor);
    const run = { k, phase, queue: cursor.queue ?? [], jobsDone: cursor.jobsDone ?? 0, churchId: "c1" };
    phase = await runPhase(run, until());
    cursor = JSON.parse(JSON.stringify(cursorOf(run, phase)));
    sources = k.sources;
  }
  return { sources, cursor, steps };
}

test("a read carried across steps ends where a read in one go does", async () => {
  const oneGo = await read(() => Infinity);
  const stepped = await read(() => 0);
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
