#!/usr/bin/env npx tsx
/**
 * Replays the church knowledge pipeline's notes, write and check steps over the pages the Phase 0
 * spike read (spikes/church-knowledge), with the real models and no fetching, and compares the result
 * with the spike's own pages. For comparing prompt and rule changes cheaply (phase 1 plan §8).
 *
 * The spike saved each page's readable text (after any rendering) and where it came from, but not the
 * raw pages by address, so the map and read steps are not replayed: their rules have fixture tests
 * (src/lib/church/knowledge/pipeline.test.ts). Outside pages are left out (looking outward is Phase 4).
 *
 * Usage:
 *   CHURCH_KNOWLEDGE_DIR=../../spikes/church-knowledge npx tsx scripts/church-knowledge-replay.ts [slug ...]
 *
 * With no slugs, the 5 churches checked by hand in Phase 0. Writes <dir>/out-replay/<slug>/ (pages,
 * check.json, coverage.json, run.json) and prints one comparison line per church. Needs OPENAI_API_KEY.
 * Not part of npm test: the pages stay outside the repo.
 */

import * as fs from "fs";
import * as path from "path";
import { Fetcher } from "@/lib/church/reader/fetcher";
import { normWords } from "@/lib/church/knowledge/check";
import { FIRST_READ_BUDGET, newKnowledge, textLines, type Directory, type Source } from "@/lib/church/knowledge/context";
import { coverage } from "@/lib/church/knowledge/coverage";
import { chunkPage } from "@/lib/church/knowledge/index";
import { callKnowledgeModel, costCents, MODEL, NOTES_MODEL } from "@/lib/church/knowledge/model";
import { takeNotes } from "@/lib/church/knowledge/notes";
import { normUrl } from "@/lib/church/knowledge/site";
import { writePages } from "@/lib/church/knowledge/write";

const CHECKED = ["rock-bridge-dalton", "saddleback-lake-forest", "trinity-presbyterian-montgomery", "st-mary-kenosha", "prospect-baptist-walland"];
const TODAY = "2026-11-30"; // the spike's "today"
// A sentence that states an absence (plan §0.6): never on a page.
const ABSENCE = /\b(does not|doesn't|do not|don't|did not|is not|isn't|are not|aren't)\s+(list|specify|say|state|mention|give|include|offer|provide|have|show|describe)\b|\bnot (listed|specified|stated|given|mentioned|provided)\b|\bno (schedule|time|details?|information|livestream|location)s? (is |are )?(given|listed|provided|specified)\b/i;
const HARD = /lawsuit|scandal|sexual abuse|misconduct|allegation|indict|arrest|removed from|resign/i;

const root = process.env.CHURCH_KNOWLEDGE_DIR;
if (!root) {
  console.error("Set CHURCH_KNOWLEDGE_DIR to the spike folder (spikes/church-knowledge).");
  process.exit(1);
}
const readJson = (file: string) => JSON.parse(fs.readFileSync(path.join(root!, file), "utf8"));

/** The spike's directories, from its coverage note ("- <url> (ways): 8 listing page(s), 114 entry links found, 114 entry pages read"). */
function spikeDirectories(slug: string, sources: Source[]): Directory[] {
  const note = fs.readFileSync(path.join(root!, "out", slug, "coverage.md"), "utf8");
  const dirs: Directory[] = [];
  for (const m of note.matchAll(/^- (\S+) \((ways|events)\): (\d+) listing page\(s\), (\d+) entry links found, (\d+) entry pages read$/gm)) {
    const first = sources.find((s) => s.role === "directory" && !s.entryOf && normUrl(s.url) === normUrl(m[1]));
    if (first) dirs.push({ ref: first.ref, url: m[1], of: m[2] as "ways" | "events", listingPages: Number(m[3]), found: Number(m[4]), read: Number(m[5]), queue: [] });
  }
  return dirs;
}

/** Every "### " entry title of a set of pages, normalised. */
const entryTitles = (pages: string[]) => new Set(pages.flatMap((md) => [...md.matchAll(/^###\s+(.+)$/gm)].map((m) => normWords(m[1].replace(/\[[^\]]*\]\([^)]*\)/g, "")).trim())).filter(Boolean));

const sentencesOf = (md: string) => md.split("\n").filter((l) => l.trim() && !/^\s*(#|<!--)/.test(l));

async function replay(slug: string) {
  const church = (readJson("churches.json") as any[]).find((c) => c.slug === slug);
  if (!church) throw new Error(`no church ${slug}`);
  const spikeSources = (readJson(`out/${slug}/sources.json`) as any[]).filter((s) => s.kind === "church");
  const sources: Source[] = spikeSources.map((s) => ({
    ref: s.id,
    url: s.url,
    part: 1,
    kind: "church",
    role: s.role,
    ...(s.of ? { of: s.of } : {}),
    ...(s.entryOf ? { entryOf: s.entryOf } : {}),
    fetchedAt: s.fetchedAt,
    textHash: s.textHash,
    text: fs.readFileSync(path.join(root!, s.textFile), "utf8"),
    notes: null,
  }));
  const k = newKnowledge(
    { name: church.name, website: church.website, city: church.city, region: church.region, country: church.country },
    TODAY,
    { fetcher: new Fetcher({ fetch: async () => { throw new Error("no fetching in a replay"); }, maxRequests: 0 }), model: callKnowledgeModel, budget: FIRST_READ_BUDGET },
    sources
  );
  const home = sources.find((s) => s.role === "home");
  k.homeUrl = home?.url ?? church.website;
  k.chrome = new Set(textLines(home?.text ?? ""));
  k.directories = spikeDirectories(slug, sources);

  const started = Date.now();
  await takeNotes(k);
  await writePages(k);
  const cov = coverage(k, new Date());

  const out = path.join(root!, "out-replay", slug);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, "draft"), { recursive: true });
  for (const p of k.pages.values()) {
    fs.writeFileSync(path.join(out, p.file), p.markdown);
    fs.writeFileSync(path.join(out, "draft", p.file), p.draft);
  }
  fs.writeFileSync(path.join(out, "check.json"), JSON.stringify(Object.fromEntries([...k.pages].map(([f, p]) => [f, p.check])), null, 2) + "\n");
  fs.writeFileSync(path.join(out, "coverage.json"), JSON.stringify(cov, null, 2) + "\n");
  fs.writeFileSync(path.join(out, "run.json"), JSON.stringify({ slug, today: TODAY, cost: k.cost, errors: k.errors, ms: Date.now() - started }, null, 2) + "\n");

  // The spike's pages from its own site (not its outside pages), for comparison.
  const spikeCheck = readJson(`out/${slug}/check.json`) as Record<string, any>;
  const spikeFiles = Object.keys(spikeCheck).filter((f) => spikeCheck[f].section !== "outward" && fs.existsSync(path.join(root!, "out", slug, f)));
  const spikePages = spikeFiles.map((f) => fs.readFileSync(path.join(root!, "out", slug, f), "utf8"));
  const pages = [...k.pages.values()].map((p) => p.markdown);
  const spikeEntries = entryTitles(spikePages);
  const ours = entryTitles(pages);
  const ourWords = normWords(pages.join("\n"));
  const spikeByStep = (readJson(`out/${slug}/run.json`) as any).cost.byStep;
  const spikeCents = costCents(NOTES_MODEL, { input_tokens: spikeByStep.notes?.inputTokens, output_tokens: spikeByStep.notes?.outputTokens }) + costCents(MODEL, { input_tokens: spikeByStep.write?.inputTokens, output_tokens: spikeByStep.write?.outputTokens });
  const sum = (reports: any[], key: string) => reports.reduce((n, r) => n + (Array.isArray(r[key]) ? r[key].length : r[key]), 0);
  const ourChecks = [...k.pages.values()].map((p) => p.check);
  const spikeChecks = spikeFiles.map((f) => spikeCheck[f]);
  const line = {
    slug,
    sources: sources.length,
    pages: { spike: spikeFiles.length, replay: k.pages.size },
    files: { onlySpike: spikeFiles.filter((f) => !k.pages.has(f)), onlyReplay: [...k.pages.keys()].filter((f) => !spikeFiles.includes(f)) },
    kept: { spike: `${sum(spikeChecks, "kept")}/${sum(spikeChecks, "sentences")}`, replay: `${sum(ourChecks, "kept")}/${sum(ourChecks, "sentences")}` },
    entries: { spike: spikeEntries.size, replay: ours.size, spikeEntriesFound: [...spikeEntries].filter((t) => ourWords.includes(` ${t} `)).length },
    absenceLines: pages.flatMap(sentencesOf).filter((l) => ABSENCE.test(l)).length,
    hardLines: pages.flatMap(sentencesOf).filter((l) => HARD.test(l)).length,
    chunks: pages.reduce((n, md) => n + chunkPage(md).length, 0),
    cents: { spikeNotesAndWrite: Math.round(spikeCents * 10) / 10, replay: Math.round(k.cost.cents * 10) / 10 },
    calls: k.cost.modelCalls,
    errors: k.errors,
    minutes: Math.round((Date.now() - started) / 6000) / 10,
  };
  console.log(JSON.stringify(line));
  return line;
}

async function main() {
  const slugs = process.argv.slice(2).length ? process.argv.slice(2) : CHECKED;
  for (const slug of slugs) {
    try {
      await replay(slug);
    } catch (error) {
      console.log(JSON.stringify({ slug, error: error instanceof Error ? error.message : String(error) }));
    }
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
);
