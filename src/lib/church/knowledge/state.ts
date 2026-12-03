import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { Fetcher, type FetcherState } from "@/lib/church/reader/fetcher";
import { emptyRefs, type PlatformRefs } from "@/lib/church/reader/platforms";
import { publicFetch } from "@/lib/church/reader/publicFetch";
import { FIRST_READ_BUDGET, newKnowledge, REFRESH_BUDGET, type Chosen, type Knowledge, type Page, type Role, type Source } from "./context";
import type { Layer } from "./layers";
import { callKnowledgeModel } from "./model";
import { HUB_ROLES } from "./read";
import type { RenderPage } from "./render";
import { sameSite } from "./site";

/**
 * A run's state between Workflow steps (church-knowledge-phase1-plan.md §3). Steps pass only the run
 * id: page text lives in ChurchSource, and everything else a read has learnt is the run's cursor. A
 * step's new sources, notes, counts and cursor are saved in one transaction, so a step that fails and
 * is retried starts again from the same state.
 */

export type Phase = "map" | "read" | "discover" | "read2" | "feeds" | "listings" | "reread" | "refeeds" | "entries" | "reentries" | "notes" | "write" | "who" | "index" | "finish" | "done";

export type Cursor = {
  phase: Phase;
  today: string;
  /** Pages still to read in this phase. */
  queue: Chosen[];
  /** Write jobs finished. */
  jobsDone: number;
  /** Sections with a page new, changed or gone in this run. */
  touched: string[];
  /** Refs of sources new, changed or gone that no page has been written again for yet; carried to the next run. */
  changed: string[];
  lastRef: number;
  homeUrl: string | null;
  chrome: string[];
  renderAll: boolean;
  renderedHome: boolean;
  busyHosts: Array<[string, number]>;
  refs: unknown;
  candidates: Array<[string, { url: string; text: string }]>;
  pageLinks: Array<[string, Array<{ url: string; text: string }>]>;
  directories: Knowledge["directories"];
  unread: Knowledge["unread"];
  feeds: Knowledge["feeds"];
  errors: string[];
  cost: Knowledge["cost"];
  stopped: string | null;
  fetcher: FetcherState | null;
  pages: Page[];
};

// Robots.txt and redirect hops count as requests too: the page budget is checked before them.
const FETCH_HEADROOM = 30;

export type LoadedRun = {
  runId: string;
  churchId: string;
  /** Null for a first read. */
  layer: Layer | null;
  k: Knowledge;
  phase: Phase;
  queue: Chosen[];
  jobsDone: number;
  touched: string[];
  changed: string[];
  /** The church's saved pages (files without ".md") and the refs they cite, as this step started. */
  cited: Array<{ file: string; section: string; refs: string[] }>;
  /** When the run started: entries read since are not read again in it. */
  startedAt: number;
  /** Database ids of the sources saved before this step, by ref, and their text, notes and read time then. */
  saved: Map<string, { id: string; textHash: string; notes: string | null; fetchedAt: string }>;
};

export async function loadRun(runId: string, render?: RenderPage): Promise<LoadedRun> {
  const run = await prisma.churchKnowledgeRun.findUniqueOrThrow({ where: { id: runId }, include: { church: true } });
  const { church } = run;
  if (!church.website) throw new Error("church has no website");
  const c = run.cursor as Partial<Cursor>;
  const rows = await prisma.churchSource.findMany({ where: { churchId: church.id } });
  const pages = await prisma.churchPage.findMany({ where: { churchId: church.id }, select: { file: true, section: true, sourceIds: true } });
  rows.sort((a, b) => Number(a.ref.slice(1)) - Number(b.ref.slice(1)));
  const sources: Source[] = rows.map((r) => ({
    ref: r.ref,
    url: r.url,
    part: r.part,
    kind: r.kind as Source["kind"],
    role: r.role as Role,
    ...(r.of ? { of: r.of as "ways" | "events" } : {}),
    ...(r.entryOf ? { entryOf: r.entryOf } : {}),
    fetchedAt: r.fetchedAt.toISOString(),
    textHash: r.textHash,
    text: r.text,
    notes: r.notes,
  }));
  const layer = run.kind === "refresh" ? (run.layer as Layer) : null;
  const budget = layer ? REFRESH_BUDGET : FIRST_READ_BUDGET;
  const fetcher = new Fetcher({ fetch: publicFetch, maxRequests: budget.reads + FETCH_HEADROOM });
  const today = c.today ?? new Date().toISOString().slice(0, 10);
  const k = newKnowledge({ name: church.name, website: church.website, city: church.city, region: church.region, country: church.country }, today, { fetcher, model: callKnowledgeModel, render, budget }, sources);
  if (c.phase) applyCursor(k, c);
  return {
    runId,
    churchId: church.id,
    layer,
    k,
    phase: c.phase ?? "map",
    queue: c.queue ?? [],
    jobsDone: c.jobsDone ?? 0,
    touched: c.touched ?? [],
    changed: c.changed ?? [],
    cited: pages.map((p) => ({ file: p.file, section: p.section, refs: p.sourceIds })),
    startedAt: run.startedAt.getTime(),
    saved: new Map(rows.map((r) => [r.ref, { id: r.id, textHash: r.textHash, notes: r.notes, fetchedAt: r.fetchedAt.toISOString() }])),
  };
}

/**
 * A refresh's first cursor, from the church's last finished run: what the site was learnt to be (home,
 * menus, rendering, feeds found), the directories with their queues, and the changes no page was
 * written again for, so a refresh carries on where the last run stopped.
 */
export function refreshCursor(last: Partial<Cursor>): Partial<Cursor> {
  return {
    phase: "listings",
    homeUrl: last.homeUrl ?? null,
    chrome: last.chrome ?? [],
    renderAll: last.renderAll ?? false,
    renderedHome: last.renderedHome ?? false,
    refs: last.refs,
    directories: last.directories ?? [],
    changed: last.changed ?? [],
    ...(last.lastRef ? { lastRef: last.lastRef } : {}),
  };
}

/** Saves what the step added, changed and removed, and the cursor for the next phase, all at once. */
export async function saveRun(run: LoadedRun, next: Phase) {
  const { k } = run;
  const kept = new Set(k.sources.map((s) => s.ref));
  const removed = [...run.saved].filter(([ref]) => !kept.has(ref)).map(([, row]) => row.id);
  const fresh = k.sources.filter((s) => !run.saved.has(s.ref));
  const changed = k.sources.filter((s) => {
    const row = run.saved.get(s.ref);
    return row && (s.notes !== row.notes || s.textHash !== row.textHash);
  });
  // Read again and unchanged: only the time it was read moves.
  const reread = k.sources.filter((s) => {
    const row = run.saved.get(s.ref);
    return row && !changed.includes(s) && s.fetchedAt !== row.fetchedAt;
  });
  const cursor = cursorOf(run, next);
  await prisma.$transaction(
    async (tx) => {
      if (removed.length) await tx.churchSource.deleteMany({ where: { id: { in: removed } } });
      if (fresh.length) {
        await tx.churchSource.createMany({
          data: fresh.map((s) => ({
            churchId: run.churchId,
            ref: s.ref,
            url: s.url,
            part: s.part,
            kind: s.kind,
            role: s.role,
            of: s.of ?? null,
            entryOf: s.entryOf ?? null,
            fetchedAt: new Date(s.fetchedAt),
            textHash: s.textHash,
            text: s.text,
            notes: s.notes,
            notesHash: s.notes == null ? null : s.textHash,
          })),
        });
      }
      for (const s of changed) {
        await tx.churchSource.update({
          where: { id: run.saved.get(s.ref)!.id },
          data: { text: s.text, textHash: s.textHash, fetchedAt: new Date(s.fetchedAt), notes: s.notes, notesHash: s.notes == null ? null : s.textHash },
        });
      }
      if (reread.length) await tx.churchSource.updateMany({ where: { id: { in: reread.map((s) => run.saved.get(s.ref)!.id) } }, data: { fetchedAt: new Date() } });
      await tx.churchKnowledgeRun.update({
        where: { id: run.runId },
        data: {
          cursor: cursor as unknown as Prisma.InputJsonValue,
          requests: k.cost.requests,
          renders: k.cost.renders,
          modelCalls: k.cost.modelCalls,
          inputTokens: k.cost.inputTokens,
          outputTokens: k.cost.outputTokens,
          costCents: k.cost.cents,
        },
      });
    },
    { timeout: 60_000 }
  );
}

/** The run's state for the next step, as JSON. */
export function cursorOf(run: Pick<LoadedRun, "k" | "queue" | "jobsDone" | "touched" | "changed">, next: Phase): Cursor {
  const { k } = run;
  // The second level is chosen once; after it, only hub pages' links were ever needed.
  const pastDiscover = !["map", "read", "discover"].includes(next);
  const hubs = new Set(k.sources.filter((s) => HUB_ROLES.has(s.role)).map((s) => s.ref));
  return {
    phase: next,
    today: k.today,
    queue: run.queue,
    jobsDone: run.jobsDone,
    touched: run.touched,
    changed: run.changed,
    lastRef: k.lastRef,
    homeUrl: k.homeUrl,
    chrome: [...k.chrome],
    renderAll: k.renderAll,
    renderedHome: k.renderedHome,
    busyHosts: [...k.busyHosts],
    refs: refsToJson(k.refs),
    candidates: pastDiscover ? [] : [...k.candidates],
    pageLinks: pastDiscover ? [] : [...k.pageLinks].filter(([ref]) => hubs.has(ref)),
    directories: k.directories,
    unread: k.unread,
    feeds: k.feeds,
    errors: k.errors,
    cost: k.cost,
    stopped: k.stopped,
    fetcher: k.deps.fetcher.state(),
    pages: [...k.pages.values()],
  };
}

/** Restores a run's state onto a fresh Knowledge built from the church and its saved sources. */
export function applyCursor(k: Knowledge, c: Partial<Cursor>) {
  k.homeUrl = c.homeUrl ?? null;
  k.inSite = (u) => sameSite(u, k.church.website) || (!!k.homeUrl && sameSite(u, k.homeUrl));
  k.chrome = new Set(c.chrome);
  k.renderAll = Boolean(c.renderAll);
  k.renderedHome = Boolean(c.renderedHome);
  k.busyHosts = new Map(c.busyHosts);
  k.refs = refsFromJson(c.refs);
  k.candidates = new Map(c.candidates);
  k.pageLinks = new Map(c.pageLinks);
  k.directories = c.directories ?? [];
  k.unread = c.unread ?? [];
  k.feeds = c.feeds ?? [];
  k.errors = c.errors ?? [];
  k.cost = c.cost ?? k.cost;
  k.stopped = c.stopped ?? null;
  k.pages = new Map((c.pages ?? []).map((p) => [p.file, p]));
  k.lastRef = Math.max(k.lastRef, c.lastRef ?? 0);
  if (c.fetcher) k.deps.fetcher.restore(c.fetcher);
}

function refsToJson(refs: PlatformRefs) {
  return JSON.parse(JSON.stringify(refs, (_, v) => (v instanceof Set ? [...v] : v)));
}

function refsFromJson(json: unknown): PlatformRefs {
  const refs = emptyRefs();
  const j = (json ?? {}) as any;
  for (const key of ["podcastFeeds", "podbean", "apple", "ical", "gcal"] as const) for (const v of j[key] ?? []) refs[key].add(v);
  for (const key of ["channels", "handles", "users", "videos", "playlists"] as const) for (const v of j.yt?.[key] ?? []) refs.yt[key].add(v);
  return refs;
}
