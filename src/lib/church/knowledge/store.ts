import { Prisma, type ChurchSource } from "@prisma/client";
import { prisma } from "@/lib/prisma";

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

/** The church's coverage note, as data (plan §4). */
export async function saveCoverage(churchId: string, coverage: Prisma.InputJsonValue) {
  await prisma.church.update({ where: { id: churchId }, data: { coverage } });
}
