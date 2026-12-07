import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { TownItemRow } from "./clean";
import type { AroundChurch } from "./entries";
import { townFromAddress } from "./key";
import type { TownStore } from "./run";

/**
 * Town rows (heartbeat-agent-contract.md §12): public information only. Nothing here takes or stores a
 * person, and a run's errors carry a step and a code, never what was found.
 */

const isUniqueConflict = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

const GATHER_EVERY_MS = 7 * 86_400_000;
/** A town whose gather was started this recently is not started again, even if that run failed. */
const RETRY_MS = 86_400_000;
const WANTED_MS = 14 * 86_400_000; // as the church reader: a town no church in it was wanted in is not gathered
export const TOWN_STALE_MS = 6 * 3_600_000;
const MAX_SET_CHURCHES = 5;
/** As the heartbeat's church (beatChurch.ts): a church read longer ago than this is not offered. */
const STALE_READ_MS = 48 * 3_600_000;

export const CHURCH_ITEM_SELECT = { id: true, kind: true, title: true, summary: true, startsAt: true, endsAt: true, allDay: true, yearAssumed: true, passages: true, tags: true, series: true, url: true, generic: true } as const;

// ---------- a church's town ----------

/**
 * Points a church at the town its address is in, creating the town if it is new. Leaves a church that
 * has a town, or whose address has no city or country, as it is. Returns the town id or null.
 */
export async function setChurchTown(churchId: string): Promise<string | null> {
  const church = await prisma.church.findUnique({ where: { id: churchId }, select: { townId: true, city: true, region: true, country: true } });
  if (!church || church.townId) return church?.townId ?? null;
  const town = townFromAddress(church.city, church.region, church.country);
  if (!town) return null;
  let row = await prisma.town.findUnique({ where: { key: town.key }, select: { id: true } });
  if (!row) {
    try {
      row = await prisma.town.create({ data: town, select: { id: true } });
    } catch (e) {
      // Two churches in one new town at once.
      if (!isUniqueConflict(e)) throw e;
      row = await prisma.town.findUniqueOrThrow({ where: { key: town.key }, select: { id: true } });
    }
  }
  await prisma.church.update({ where: { id: churchId }, data: { townId: row.id } });
  return row.id;
}

/** Sets the town of up to `take` churches that have an address and no town yet. Returns how many were set and how many could not be. */
export async function backfillTowns(take: number): Promise<{ set: number; noTown: number }> {
  const churches = await prisma.church.findMany({ where: { townId: null, city: { not: null }, country: { not: null } }, select: { id: true }, orderBy: { createdAt: "asc" }, take });
  let set = 0;
  for (const { id } of churches) if (await setChurchTown(id)) set++;
  return { set, noTown: churches.length - set };
}

// ---------- runs ----------

/** Opens a town's run, or returns null when it already has one running. */
export async function openTownRun(townId: string): Promise<string | null> {
  try {
    return (await prisma.townRun.create({ data: { townId }, select: { id: true } })).id;
  } catch (e) {
    if (isUniqueConflict(e)) return null;
    throw e;
  }
}

/** Towns due a gather, most overdue first: not gathered for 7 days, a church in them wanted lately, no run started in the last day. */
export async function dueTowns(now: Date, take: number): Promise<string[]> {
  const towns = await prisma.town.findMany({
    where: {
      OR: [{ lastGatheredAt: null }, { lastGatheredAt: { lt: new Date(now.getTime() - GATHER_EVERY_MS) } }],
      churches: { some: { lastWantedAt: { gte: new Date(now.getTime() - WANTED_MS) } } },
      runs: { none: { startedAt: { gte: new Date(now.getTime() - RETRY_MS) } } },
    },
    orderBy: { lastGatheredAt: { sort: "asc", nulls: "first" } },
    select: { id: true },
    take,
  });
  return towns.map((t) => t.id);
}

/** Fails runs still "running" past TOWN_STALE_MS: their Workflow died and they would block their town. */
export async function failStaleTownRuns(now: Date): Promise<number> {
  const { count } = await prisma.townRun.updateMany({ where: { status: "running", startedAt: { lt: new Date(now.getTime() - TOWN_STALE_MS) } }, data: { status: "failed", endedAt: now, errors: { push: "stale: still running after 6 hours" } } });
  return count;
}

/** Deletes every town's finds that are past. */
export async function deleteExpiredTownItems(now: Date): Promise<number> {
  return (await prisma.townItem.deleteMany({ where: { expiresAt: { lte: now } } })).count;
}

// ---------- the run's store ----------

export const prismaTownStore: TownStore = {
  loadRun: async (runId) => {
    const run = await prisma.townRun.findUnique({ where: { id: runId }, include: { town: true } });
    if (!run) return null;
    const { town } = run;
    return { runId, townId: town.id, status: run.status, costCents: run.costCents, town: { name: town.name, region: town.region, country: town.country, lastGatheredAt: town.lastGatheredAt } };
  },
  addCounts: async (runId, counts) => {
    const data: Prisma.TownRunUpdateInput = {};
    for (const [k, v] of Object.entries(counts)) if (v) (data as any)[k] = { increment: v };
    if (Object.keys(data).length) await prisma.townRun.update({ where: { id: runId }, data });
  },
  replaceItems: async (townId, items, now) => {
    await prisma.$transaction([
      prisma.townItem.deleteMany({ where: { townId } }),
      prisma.townItem.createMany({ data: items.map((it) => ({ ...it, townId })) }),
      prisma.town.update({ where: { id: townId }, data: { lastGatheredAt: now } }),
    ]);
  },
  around: async (townId, now) => {
    const items = await prisma.townItem.findMany({ where: { townId, expiresAt: { gt: now } }, orderBy: [{ startsAt: { sort: "asc", nulls: "last" } }, { title: "asc" }] });
    const churches = await prisma.church.findMany({
      where: { townId, status: "active", lastReadAt: { gte: new Date(now.getTime() - STALE_READ_MS) } },
      orderBy: { lastWantedAt: { sort: "desc", nulls: "last" } },
      take: MAX_SET_CHURCHES,
      select: { id: true, name: true, city: true, host: true, website: true, items: { select: CHURCH_ITEM_SELECT } },
    });
    return { items: items.map(toRow), churches };
  },
  saveSet: async (townId, weekKey, items) => {
    await prisma.$transaction([
      prisma.townSetItem.deleteMany({ where: { townId, weekKey } }),
      prisma.townSetItem.createMany({ data: items.map((it, position) => ({ townId, weekKey, position, action: it.action as unknown as Prisma.InputJsonValue, sourceItemIds: it.sourceItemIds })) }),
    ]);
  },
  finish: async (runId, status, errors = []) => {
    await prisma.townRun.update({ where: { id: runId }, data: { status, endedAt: new Date(), errors: { push: errors } } });
  },
};

const toRow = (it: Prisma.TownItemGetPayload<object>): TownItemRow => ({ ...it, kind: it.kind as TownItemRow["kind"] });

// ---------- reads for the agent and the route ----------

/** A church with its items and its town's current finds, or null when there is no such church. */
export async function loadChurchAround(churchId: string, now: Date): Promise<{ church: AroundChurch; town: { name: string; region: string; country: string; lastGatheredAt: Date | null } | null; items: TownItemRow[] } | null> {
  const church = await prisma.church.findUnique({
    where: { id: churchId },
    select: { id: true, name: true, city: true, host: true, website: true, items: { select: CHURCH_ITEM_SELECT, orderBy: [{ kind: "asc" }, { startsAt: "asc" }] }, town: true },
  });
  if (!church) return null;
  const { town, ...rest } = church;
  const items = town ? await prisma.townItem.findMany({ where: { townId: town.id, expiresAt: { gt: now } }, orderBy: [{ startsAt: { sort: "asc", nulls: "last" } }, { title: "asc" }] }) : [];
  return { church: rest, town: town && { name: town.name, region: town.region, country: town.country, lastGatheredAt: town.lastGatheredAt }, items: items.map(toRow) };
}

/** The newest set of the church's town from these weeks, with the ids of the church's own items. */
export async function loadTownSet(churchId: string, weeks: string[]) {
  const church = await prisma.church.findUnique({ where: { id: churchId }, select: { townId: true, items: { select: { id: true } } } });
  if (!church?.townId) return null;
  const rows = await prisma.townSetItem.findMany({ where: { townId: church.townId, weekKey: { in: weeks } }, orderBy: [{ weekKey: "desc" }, { position: "asc" }] });
  const week = rows[0]?.weekKey;
  return { rows: rows.filter((r) => r.weekKey === week), ownItemIds: new Set(church.items.map((i) => i.id)) };
}
