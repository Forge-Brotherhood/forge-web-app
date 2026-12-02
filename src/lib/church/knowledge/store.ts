import { Prisma, type ChurchSource } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { dueLayer, type Layer } from "./layers";
import { refreshCursor, type Cursor } from "./state";

/**
 * Knowledge rows (church-knowledge-phase1-plan.md §4): public church pages and what is written from
 * them. Nothing here takes or stores a person. Run errors carry a step and a code, never page text.
 */

const FAILED_RUNS_UNREADABLE = 3;

const isUniqueConflict = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

// ---------- runs ----------

/** Opens a run, or returns null when the church already has one running. */
export async function startRun(churchId: string, kind: "first" | "refresh", layer: string | null = null) {
  try {
    return await prisma.churchKnowledgeRun.create({ data: { churchId, kind, layer } });
  } catch (e) {
    if (isUniqueConflict(e)) return null;
    throw e;
  }
}

/**
 * Opens a first read for a church that has a website and has never been read, unless one is running
 * or three have failed. Returns the run id, or null. A first read starts clean: sources an unfinished
 * earlier read left behind are cited by no page, so they are removed.
 */
export async function openFirstRead(churchId: string): Promise<string | null> {
  const church = await prisma.church.findUnique({ where: { id: churchId }, select: { website: true, knowledgeReadAt: true, _count: { select: { knowledgePages: true } } } });
  if (!church?.website || church.knowledgeReadAt || church._count.knowledgePages) return null;
  if ((await prisma.churchKnowledgeRun.count({ where: { churchId, status: "failed" } })) >= FAILED_RUNS_UNREADABLE) return null;
  const run = await startRun(churchId, "first");
  if (!run) return null;
  await prisma.churchSource.deleteMany({ where: { churchId } });
  return run.id;
}

/**
 * Opens a refresh of one layer, starting from the church's last finished run (its directories and what
 * it learnt about the site). Null when the church was never read or a run is already running.
 */
export async function openRefresh(churchId: string, layer: Layer): Promise<string | null> {
  const last = await prisma.churchKnowledgeRun.findFirst({ where: { churchId, status: "done" }, orderBy: { startedAt: "desc" }, select: { cursor: true } });
  if (!last) return null;
  const run = await startRun(churchId, "refresh", layer);
  if (!run) return null;
  await setRunCursor(run.id, refreshCursor(last.cursor as Partial<Cursor>) as Prisma.InputJsonValue);
  return run.id;
}

const WANTED_MS = 14 * 86_400_000; // as the reader: a church nobody has wanted lately is not refreshed
export const STALE_MS = 6 * 3_600_000; // a run still "running" after this has died: it holds no slot and is failed

/**
 * Fails runs still "running" past STALE_MS: their Workflow died (a function ended at its time limit)
 * and they would block their church. A Workflow that wakes up later stops at a run that is not running.
 */
export async function failStaleRuns(now: Date): Promise<number> {
  const stale = await prisma.churchKnowledgeRun.findMany({ where: { status: "running", startedAt: { lt: new Date(now.getTime() - STALE_MS) } }, select: { id: true } });
  for (const r of stale) await finishRun(r.id, "failed", ["stale: still running after 6 hours"], now);
  return stale.length;
}

/**
 * Churches with a layer due a refresh (plan §5), most overdue first, at most `take`: read before,
 * readable, wanted in the last 14 days, and with no run running.
 */
export async function dueRefreshes(now: Date, take: number): Promise<Array<{ churchId: string; layer: Layer }>> {
  const churches = await prisma.church.findMany({
    where: { status: "active", website: { not: null }, knowledgeReadAt: { not: null }, lastWantedAt: { gte: new Date(now.getTime() - WANTED_MS) }, knowledgeRuns: { none: { status: "running" } } },
    select: { id: true },
  });
  if (!churches.length) return [];
  const runs = await prisma.churchKnowledgeRun.groupBy({ by: ["churchId", "kind", "layer"], where: { churchId: { in: churches.map((c) => c.id) } }, _max: { startedAt: true } });
  const due: Array<{ churchId: string; layer: Layer; overMs: number }> = [];
  for (const { id } of churches) {
    const mine = runs.filter((r) => r.churchId === id);
    const first = mine.find((r) => r.kind === "first")?._max.startedAt;
    if (!first) continue;
    const last = Object.fromEntries(mine.filter((r) => r.kind === "refresh" && r.layer && r._max.startedAt).map((r) => [r.layer, r._max.startedAt]));
    const d = dueLayer(now, first, last);
    if (d) due.push({ churchId: id, ...d });
  }
  return due
    .sort((a, b) => b.overMs - a.overMs)
    .slice(0, take)
    .map(({ churchId, layer }) => ({ churchId, layer }));
}

export type RunCost = { requests?: number; renders?: number; modelCalls?: number; inputTokens?: number; outputTokens?: number; costCents?: number };

/** Adds a step's counts and cost to its run. */
export async function addRunCost(runId: string, cost: RunCost) {
  const data: Prisma.ChurchKnowledgeRunUpdateInput = {};
  for (const [k, v] of Object.entries(cost)) if (v) (data as any)[k] = { increment: v };
  if (Object.keys(data).length) await prisma.churchKnowledgeRun.update({ where: { id: runId }, data });
}

export async function setRunCursor(runId: string, cursor: Prisma.InputJsonValue) {
  await prisma.churchKnowledgeRun.update({ where: { id: runId }, data: { cursor } });
}

/**
 * Closes a run. A finished run stamps the church's `knowledgeReadAt`; the third failed run in a row
 * marks the church unreadable, as the reader does.
 */
export async function finishRun(runId: string, status: "done" | "failed", errors: string[] = [], now = new Date()) {
  const run = await prisma.churchKnowledgeRun.update({ where: { id: runId }, data: { status, endedAt: now, errors: { push: errors } } });
  if (status === "done") {
    await prisma.church.update({ where: { id: run.churchId }, data: { knowledgeReadAt: now } });
    return run;
  }
  const last = await prisma.churchKnowledgeRun.findMany({ where: { churchId: run.churchId, status: { not: "running" } }, orderBy: { startedAt: "desc" }, take: FAILED_RUNS_UNREADABLE, select: { status: true } });
  if (last.length === FAILED_RUNS_UNREADABLE && last.every((r) => r.status === "failed")) {
    await prisma.church.update({ where: { id: run.churchId }, data: { status: "unreadable" } });
  }
  return run;
}

// ---------- sources ----------

export type SourceInput = {
  url: string;
  part?: number;
  kind: "church" | "outside";
  role: string;
  of?: string | null;
  entryOf?: string | null;
  text: string;
  textHash: string;
  fetchedAt: Date;
};

/**
 * Saves a page read. A page read before keeps its ref (and its notes, which `notesHash` shows are stale
 * when the text changed); a new page gets the church's next ref. One run per church at a time, so refs
 * are not raced.
 */
export async function saveSource(churchId: string, s: SourceInput): Promise<ChurchSource> {
  const part = s.part ?? 1;
  const fields = { kind: s.kind, role: s.role, of: s.of ?? null, entryOf: s.entryOf ?? null, text: s.text, textHash: s.textHash, fetchedAt: s.fetchedAt };
  const known = await prisma.churchSource.findUnique({ where: { churchId_url_part: { churchId, url: s.url, part } } });
  if (known) return prisma.churchSource.update({ where: { id: known.id }, data: fields });
  const [{ last }] = await prisma.$queryRaw<{ last: number | null }[]>`SELECT max(substring("ref" from 2)::int) AS last FROM "ChurchSource" WHERE "churchId" = ${churchId}`;
  return prisma.churchSource.create({ data: { churchId, url: s.url, part, ref: `s${(last ?? 0) + 1}`, ...fields } });
}

export function loadSources(churchId: string) {
  return prisma.churchSource.findMany({ where: { churchId }, orderBy: [{ fetchedAt: "asc" }, { part: "asc" }] });
}

export async function saveNotes(sourceId: string, notes: string, notesHash: string) {
  await prisma.churchSource.update({ where: { id: sourceId }, data: { notes, notesHash } });
}

// ---------- pages ----------

export type PageInput = { file: string; section: string; markdown: string; ends: string | null; sourceIds: string[]; check: Prisma.InputJsonValue };

/** Saves the checked page; its version goes up when its Markdown changed. */
export async function savePage(churchId: string, p: PageInput) {
  const known = await prisma.churchPage.findUnique({ where: { churchId_file: { churchId, file: p.file } }, select: { id: true, markdown: true, version: true } });
  const fields = { section: p.section, markdown: p.markdown, ends: p.ends, sourceIds: p.sourceIds, check: p.check };
  if (!known) return prisma.churchPage.create({ data: { churchId, file: p.file, ...fields } });
  return prisma.churchPage.update({ where: { id: known.id }, data: { ...fields, version: known.markdown === p.markdown ? known.version : known.version + 1 } });
}

/** Replaces a page's search chunks. Each embedding has 1536 numbers (text-embedding-3-small). */
export async function saveChunks(pageId: string, chunks: Array<{ text: string; embedding: number[] }>) {
  await prisma.$transaction([
    prisma.churchPageChunk.deleteMany({ where: { pageId } }),
    ...chunks.map(
      (c, ord) =>
        prisma.$executeRaw`INSERT INTO "ChurchPageChunk" ("id", "pageId", "ord", "text", "embedding") VALUES (gen_random_uuid()::text, ${pageId}, ${ord}, ${c.text}, ${`[${c.embedding.join(",")}]`}::vector)`
    ),
  ]);
}

export function loadPages(churchId: string) {
  return prisma.churchPage.findMany({ where: { churchId }, select: { file: true, section: true, markdown: true } });
}

/** Removes a section's pages other than `keep` (files without ".md"). */
export async function removePages(churchId: string, section: string, keep: string[]) {
  await prisma.churchPage.deleteMany({ where: { churchId, section, file: { notIn: keep } } });
}

export async function loadCoverage(churchId: string) {
  return (await prisma.church.findUnique({ where: { id: churchId }, select: { coverage: true } }))?.coverage ?? {};
}

/** The church's coverage note, as data (plan §4). */
export async function saveCoverage(churchId: string, coverage: Prisma.InputJsonValue) {
  await prisma.church.update({ where: { id: churchId }, data: { coverage } });
}
