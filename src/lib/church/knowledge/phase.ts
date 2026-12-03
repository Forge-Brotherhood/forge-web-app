import type { Chosen, Source } from "./context";
import { coverage, refreshedCoverage, type Coverage } from "./coverage";
import { chunkPage, embedChunks } from "./index";
import { LAYERS, layerOf } from "./layers";
import { mapSite } from "./map";
import { embedTexts } from "./model";
import { takeNotes } from "./notes";
import { SECTIONS } from "./prompts";
import { discover, readChosen, readEntries, readFeeds, recordUnreadFeeds, rereadFeeds, rereadListing, rereadPage } from "./read";
import type { LoadedRun, Phase } from "./state";
import { loadCoverage, loadPages, removePages, saveChunks, saveCoverage, savePage } from "./store";
import { pageEnds, sectionJobs, sectionOf, writeSection, writeWho } from "./write";

/**
 * One phase of a first read or a refresh (church-knowledge-phase1-plan.md §3, §5), apart from the
 * Workflow's steps: a workflow bundle keeps whatever a step file uses outside its steps, and this needs
 * Node. A refresh starts at "listings" instead of "map": it reads its layer's known pages again, then
 * new directory entries, then with the reads left the known entries again, the longest unread first (a
 * large directory is re-checked across refreshes). It takes notes only of what changed, and rewrites only
 * the sections that changed.
 */

const NOTES_PER_STEP = 48; // sources
const WRITE_PARALLEL = 4;

type Run = Pick<LoadedRun, "k" | "phase" | "queue" | "jobsDone" | "churchId" | "layer" | "touched" | "startedAt">;

/** Marks the sections these sources belong to as changed in this run. */
function touch(run: Run, srcs: Source[]) {
  for (const s of srcs) for (const sec of SECTIONS) if (sec.roles.includes(sectionOf(s) ?? "") && !run.touched.includes(sec.key)) run.touched.push(sec.key);
}

const isFeed = (s: Source) => /^(Podcast|Calendar) feed: /.test(s.text);
/** A refresh's layer's known pages, one source each, apart from listings and feeds. */
const layerPages = ({ k, layer }: Run) => k.sources.filter((s) => s.part === 1 && s.role !== "directory" && layerOf(s) === layer && !isFeed(s));

/** Runs the current phase until it is done or `until` (a time) has passed, always making some progress. */
export async function runPhase(run: Run, until: number): Promise<Phase> {
  const { k, layer } = run;
  const entriesOf = layer ? LAYERS[layer].directories : undefined;
  switch (run.phase) {
    case "map":
      run.queue = await mapSite(k);
      return "read";
    case "read":
      await readChosen(k, run.queue, until);
      return run.queue.length ? "read" : "discover";
    case "discover":
      run.queue = await discover(k);
      return "read2";
    case "read2":
      await readChosen(k, run.queue, until);
      return run.queue.length ? "read2" : "feeds";
    case "feeds":
      await readFeeds(k);
      return "entries";
    case "listings": {
      // A refresh: its directories' listings first, then every other page of the layer it knows but entries.
      for (const d of k.directories.filter((x) => x.of === entriesOf)) touch(run, await rereadListing(k, d));
      run.queue = layerPages(run).filter((s) => !s.entryOf).map((s) => ({ url: s.url, role: s.role }) as Chosen);
      return "reread";
    }
    case "reread":
      for (let first = true; run.queue.length && (first || Date.now() < until); first = false) touch(run, await rereadPage(k, run.queue.shift()!.url));
      if (run.queue.length) return "reread";
      return layer === "teaching" ? "refeeds" : "entries";
    case "refeeds":
      touch(run, await rereadFeeds(k));
      return "entries";
    case "entries": {
      if (layer && !entriesOf) return "notes";
      await readEntries(k, until, entriesOf ?? undefined);
      const more = k.directories.some((d) => (!entriesOf || d.of === entriesOf) && d.queue.length) && k.deps.fetcher.requests < k.deps.budget.reads;
      if (more && Date.now() >= until) return "entries";
      if (!layer) {
        recordUnreadFeeds(k);
        return "notes";
      }
      // The known entries again, the longest unread first; one read in this run is not read again.
      const known = layerPages(run).filter((s) => s.entryOf && Date.parse(s.fetchedAt) < run.startedAt);
      run.queue = known.sort((a, b) => a.fetchedAt.localeCompare(b.fetchedAt)).map((s) => ({ url: s.url, role: s.role }) as Chosen);
      return "reentries";
    }
    case "reentries": {
      const left = () => run.queue.length > 0 && k.deps.fetcher.requests < k.deps.budget.reads;
      for (let first = true; left() && (first || Date.now() < until); first = false) touch(run, await rereadPage(k, run.queue.shift()!.url));
      if (left()) return "reentries";
      run.queue = [];
      return "notes";
    }
    case "notes": {
      const todo = k.sources.filter((s) => s.notes == null).slice(0, NOTES_PER_STEP);
      touch(run, todo);
      await takeNotes(k, todo);
      // A batch that failed (or met the budget) gets empty notes, so the run moves on without it.
      for (const s of todo) s.notes ??= "";
      return k.sources.some((s) => s.notes == null) ? "notes" : "write";
    }
    case "write": {
      const jobs = sectionJobs(k).filter((job) => !layer || (LAYERS[layer].sections.includes(job.key) && run.touched.includes(job.key)));
      for (let first = true; run.jobsDone < jobs.length && (first || Date.now() < until); first = false) {
        const batch = jobs.slice(run.jobsDone, run.jobsDone + WRITE_PARALLEL);
        await Promise.all(batch.map((job) => writeSection(k, job)));
        run.jobsDone += batch.length;
      }
      return run.jobsDone < jobs.length ? "write" : "who";
    }
    case "who":
      if (!layer) await writeWho(k);
      else if (layer === "foundations" && run.touched.length) {
        // Written from every page the church has, as the refresh left them.
        const pages = new Map((await loadPages(run.churchId)).map((p) => [`${p.file}.md`, { file: `${p.file}.md`, markdown: p.markdown }]));
        for (const p of k.pages.values()) pages.set(p.file, p);
        await writeWho(k, [...pages.values()]);
      }
      return "index";
    case "index":
      await savePages(run);
      return "finish";
    case "finish":
      if (!layer) await saveCoverage(run.churchId, coverage(k, new Date()) as object);
      else {
        const files = (await loadPages(run.churchId)).map((p) => `${p.file}.md`);
        await saveCoverage(run.churchId, refreshedCoverage((await loadCoverage(run.churchId)) as Partial<Coverage>, k, files) as object);
      }
      return "done";
    case "done":
      return "done";
  }
}

/**
 * The run's pages and their search chunks. A refresh's rewritten section replaces the section: a page
 * of it this run did not write again (a campus part, an "other" page) is removed, unless a write in it
 * failed.
 */
async function savePages(run: Pick<LoadedRun, "k" | "churchId" | "layer">) {
  const { k } = run;
  for (const p of k.pages.values()) {
    const saved = await savePage(run.churchId, {
      file: p.file.replace(/\.md$/, ""),
      section: p.section,
      markdown: p.markdown,
      ends: pageEnds(p.markdown),
      sourceIds: [...new Set([...p.markdown.matchAll(/\[(s\d+)\]/gi)].map((m) => m[1].toLowerCase()))],
      check: p.check as object,
    });
    const chunks = chunkPage(p.markdown);
    const { vectors, cents } = await embedChunks(embedTexts, chunks);
    k.cost.cents += cents;
    await saveChunks(saved.id, chunks.map((text, i) => ({ text, embedding: vectors[i] })));
  }
  if (!run.layer) return;
  const written = [...k.pages.values()];
  // A section a write failed in (or the budget stopped) keeps the pages it had.
  const whole = (section: string) => !k.stopped && !k.errors.some((e) => e.startsWith(`write ${section}:`));
  for (const section of new Set(written.map((p) => p.section).filter(whole))) {
    await removePages(run.churchId, section, written.filter((p) => p.section === section).map((p) => p.file.replace(/\.md$/, "")));
  }
}
