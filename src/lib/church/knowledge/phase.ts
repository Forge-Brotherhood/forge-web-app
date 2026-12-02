import { coverage } from "./coverage";
import { chunkPage, embedChunks } from "./index";
import { mapSite } from "./map";
import { embedTexts } from "./model";
import { takeNotes } from "./notes";
import { discover, readChosen, readEntries, readFeeds, recordUnreadFeeds } from "./read";
import type { LoadedRun, Phase } from "./state";
import { saveChunks, saveCoverage, savePage } from "./store";
import { pageEnds, sectionJobs, writeSection, writeWho } from "./write";

/**
 * One phase of a first read (church-knowledge-phase1-plan.md §3), apart from the Workflow's steps:
 * a workflow bundle keeps whatever a step file uses outside its steps, and this needs Node.
 */

const NOTES_PER_STEP = 48; // sources
const WRITE_PARALLEL = 4;

/** Runs the current phase until it is done or `until` (a time) has passed, always making some progress. */
export async function runPhase(run: Pick<LoadedRun, "k" | "phase" | "queue" | "jobsDone" | "churchId">, until: number): Promise<Phase> {
  const { k } = run;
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
    case "entries": {
      await readEntries(k, until);
      const more = k.directories.some((d) => d.queue.length) && k.deps.fetcher.requests < k.deps.budget.reads;
      if (more && Date.now() >= until) return "entries";
      recordUnreadFeeds(k);
      return "notes";
    }
    case "notes": {
      const todo = k.sources.filter((s) => s.notes == null).slice(0, NOTES_PER_STEP);
      await takeNotes(k, todo);
      // A batch that failed (or met the budget) gets empty notes, so the run moves on without it.
      for (const s of todo) s.notes ??= "";
      return k.sources.some((s) => s.notes == null) ? "notes" : "write";
    }
    case "write": {
      const jobs = sectionJobs(k);
      for (let first = true; run.jobsDone < jobs.length && (first || Date.now() < until); first = false) {
        const batch = jobs.slice(run.jobsDone, run.jobsDone + WRITE_PARALLEL);
        await Promise.all(batch.map((job) => writeSection(k, job)));
        run.jobsDone += batch.length;
      }
      return run.jobsDone < jobs.length ? "write" : "who";
    }
    case "who":
      await writeWho(k);
      return "index";
    case "index":
      await savePages(run);
      return "finish";
    case "finish":
      await saveCoverage(run.churchId, coverage(k, new Date()) as object);
      return "done";
    case "done":
      return "done";
  }
}

/** The run's pages and their search chunks. */
async function savePages(run: Pick<LoadedRun, "k" | "churchId">) {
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
}
