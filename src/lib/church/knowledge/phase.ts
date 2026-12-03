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
import { pageEnds, sectionJobs, sectionOf, writeSection, writeWho, type Job } from "./write";

/**
 * One phase of a first read or a refresh (church-knowledge-phase1-plan.md §3, §5), apart from the
 * Workflow's steps: a workflow bundle keeps whatever a step file uses outside its steps, and this needs
 * Node. A refresh starts at "listings" instead of "map": it reads its layer's known pages again, then
 * new directory entries, then with the reads left the known entries again, the longest unread first (a
 * large directory is re-checked across refreshes). It takes notes only of what changed, and writes again
 * only the pages whose own sources changed.
 */

const NOTES_PER_STEP = 48; // sources
const WRITE_PARALLEL = 4;

type Run = Pick<LoadedRun, "k" | "phase" | "queue" | "jobsDone" | "churchId" | "layer" | "touched" | "changed" | "cited" | "startedAt">;

/**
 * Marks these sources (new, changed or gone) and their sections as changed in this run. A directory's
 * listing is left out: its changes reach the pages as entries added or removed, so a changed listing
 * does not write every page of the directory again.
 */
function touch(run: Run, srcs: Source[]) {
  for (const s of srcs) {
    for (const sec of SECTIONS) if (sec.roles.includes(sectionOf(s) ?? "") && !run.touched.includes(sec.key)) run.touched.push(sec.key);
    if (!isListing(run, s) && !run.changed.includes(s.ref)) run.changed.push(s.ref);
  }
}

const isListing = ({ k }: Run, s: Source) => s.role === "directory" && k.directories.some((d) => d.read > 0 && (d.ref === s.ref || s.entryOf === d.ref));

/** The saved pages a write job writes: its file, or for a job whose files the model names, its section's pages. */
const savedOf = (run: Run, job: Job) => run.cited.filter((p) => (job.file ? `${p.file}.md` === job.file : p.section === job.key));
/** Whether a job's page depends on this source: written from it now, or citing it as saved. */
const dependsOn = (run: Run, job: Job, ref: string) => job.srcs.some((s) => s.ref === ref) || savedOf(run, job).some((p) => p.refs.includes(ref));
/** Whether a saved page cites a source this job no longer has, one written elsewhere now (a directory split again). */
const moved = (run: Run, job: Job) => {
  const own = new Set(job.srcs.map((s) => s.ref));
  const noted = new Set(run.k.sources.filter((s) => s.notes).map((s) => s.ref));
  return savedOf(run, job).some((p) => p.refs.some((ref) => noted.has(ref) && !own.has(ref)));
};
/** A refresh writes a page again only when a source it depends on changed or moved, or when it was never written. */
const due = (run: Run, job: Job) => (!!job.file && !savedOf(run, job).length) || run.changed.some((ref) => dependsOn(run, job, ref)) || moved(run, job);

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
      const all = sectionJobs(k);
      const jobs = all.filter((job) => !layer || (LAYERS[layer].sections.includes(job.key) && due(run, job)));
      for (let first = true; run.jobsDone < jobs.length && (first || Date.now() < until); first = false) {
        const batch = jobs.slice(run.jobsDone, run.jobsDone + WRITE_PARALLEL);
        await Promise.all(batch.map((job) => writeSection(k, job)));
        run.jobsDone += batch.length;
      }
      if (run.jobsDone < jobs.length) return "write";
      // A change whose page was not written (the budget stopped it, a write failed, or it is another
      // layer's) waits for the next run; one no page depends on is dropped.
      const written = (job: Job) => (job.file ? k.pages.has(job.file) : [...k.pages.values()].some((p) => p.section === job.key));
      run.changed = run.changed.filter((ref) => all.some((job) => !written(job) && dependsOn(run, job, ref)));
      return "who";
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
 * The run's pages and their search chunks. In a refresh, a section written again loses the pages no
 * write job makes any more (a campus with no entries left; for a section whose files the model names,
 * a page this run did not write again), unless a write in it failed.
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
  const jobs = sectionJobs(k);
  for (const section of new Set(written.map((p) => p.section).filter(whole))) {
    const own = jobs.filter((job) => job.key === section);
    const keep = own.length && own.every((job) => job.file) ? own.map((job) => job.file!) : written.filter((p) => p.section === section).map((p) => p.file);
    await removePages(run.churchId, section, keep.map((f) => f.replace(/\.md$/, "")));
  }
}
