import { Prisma, type Church } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { z } from "zod";
import type { ChurchChatStore } from "@/lib/church/chatChurch";
import type { KnownChurch } from "@/lib/church/preview";
import type { ReadResult } from "@/lib/church/reader/readChurch";
import { normalizeWebsite, type resolveBodySchema } from "@/lib/church/requests";

/**
 * Church rows: public information only. Nothing here takes or stores who asked.
 */

const KEEP_MESSAGES = 6;
const UNSEEN_MS = 72 * 3_600_000; // about three daily reads
const MAX_FAILURES = 3;
const RETRY_UNREADABLE_MS = 7 * 86_400_000;

type ResolveInput = z.infer<typeof resolveBodySchema>;

const isUniqueConflict = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/**
 * Finds the church by its Places id, then by its website's host, else creates it. A found church gets
 * only the blanks filled. `firstRead` is true when the church can be read and never has been.
 */
export async function resolveChurch(input: ResolveInput): Promise<{ church: Church; created: boolean; firstRead: boolean }> {
  const site = input.website ? normalizeWebsite(input.website) : null;
  const find = async () =>
    (input.placeId ? await prisma.church.findUnique({ where: { placeId: input.placeId } }) : null) ??
    (site ? await prisma.church.findUnique({ where: { host: site.host } }) : null);

  let church = await find();
  let created = false;
  if (!church) {
    try {
      church = await prisma.church.create({
        data: {
          name: input.name,
          website: site?.website ?? null,
          host: site?.host ?? null,
          placeId: input.placeId ?? null,
          city: input.city ?? null,
          region: input.region ?? null,
          country: input.country ?? null,
          status: site ? "active" : "manual",
        },
      });
      created = true;
    } catch (e) {
      // Two people confirmed the same church at once.
      if (!isUniqueConflict(e)) throw e;
      church = (await find())!;
    }
  } else {
    const fill: Prisma.ChurchUpdateInput = {};
    if (!church.placeId && input.placeId) fill.placeId = input.placeId;
    if (!church.city && input.city) fill.city = input.city;
    if (!church.region && input.region) fill.region = input.region;
    if (!church.country && input.country) fill.country = input.country;
    if (!church.host && site && !(await prisma.church.findUnique({ where: { host: site.host }, select: { id: true } }))) {
      Object.assign(fill, { website: site.website, host: site.host, status: "active", failureCount: 0 });
    }
    if (Object.keys(fill).length) {
      try {
        church = await prisma.church.update({ where: { id: church.id }, data: fill });
      } catch (e) {
        if (!isUniqueConflict(e)) throw e;
      }
    }
  }
  return { church, created, firstRead: church.status === "active" && !church.lastReadAt };
}

/** The church screen's summary. Touches `lastWantedAt`, which carries no user. Null when there is no such church. */
export async function churchSummary(churchId: string, now: Date) {
  const church = await prisma.church.findUnique({ where: { id: churchId } });
  if (!church) return null;
  await prisma.church.update({ where: { id: churchId }, data: { lastWantedAt: now } });
  const kinds = await prisma.churchItem.groupBy({ by: ["kind"], where: { churchId }, _count: { _all: true } });
  const about = (church.about ?? {}) as Record<string, any>;
  const sources = (church.sources ?? {}) as Record<string, any>;
  const feeds: Array<{ type?: string; read?: boolean }> = Array.isArray(sources.feeds) ? sources.feeds : [];
  const readFeed = (types: string[]) => feeds.some((f) => f.read && types.includes(String(f.type)));
  const counts = Object.fromEntries(["series", "message", "event", "way", "info"].map((k) => [k, kinds.find((g) => g.kind === k)?._count._all ?? 0]));
  return {
    name: church.name,
    city: church.city,
    serviceTimes: Array.isArray(about.serviceTimes) ? (about.serviceTimes as string[]) : [],
    status: church.status,
    lastReadAt: church.lastReadAt?.toISOString() ?? null,
    reads: {
      messages: Boolean(sources.messages) || readFeed(["podcast", "youtube"]),
      events: Boolean(sources.events) || readFeed(["ical", "google-calendar"]),
      groups: Boolean(sources.groups),
    },
    ...(about.currentSeries ? { currentSeries: about.currentSeries } : {}),
    ...(about.latestMessage ? { latestMessage: about.latestMessage } : {}),
    counts,
  };
}

/**
 * Churches due a read, oldest first: wanted in the last 14 days, and either readable and not read for 24
 * hours (12 on Sunday and Monday), or unreadable and not tried for 7 days (a site can come back, or drop
 * its block; robots.txt and opt-outs are checked again on every read).
 */
export async function dueChurches(now: Date, take: number): Promise<Church[]> {
  const sundayOrMonday = now.getUTCDay() === 0 || now.getUTCDay() === 1;
  const readBefore = new Date(now.getTime() - (sundayOrMonday ? 12 : 24) * 3_600_000);
  const retryBefore = new Date(now.getTime() - RETRY_UNREADABLE_MS);
  return prisma.church.findMany({
    where: {
      website: { not: null },
      lastWantedAt: { gte: new Date(now.getTime() - 14 * 86_400_000) },
      OR: [
        { status: "active", lastReadAt: null },
        { status: "active", lastReadAt: { lt: readBefore } },
        { status: "unreadable", lastReadAt: { lt: retryBefore } },
      ],
    },
    orderBy: { lastReadAt: { sort: "asc", nulls: "first" } },
    take,
  });
}

/** Why a read leaves the church unreadable at once: the site refused us, or there is nothing a reader can use. */
const SITE_REFUSALS = new Set(["robots", "ai-optout", "crawl-delay", "robots-5xx", "bot-challenge", "access-error", "redirects"]);

/**
 * Stores one read. A church the site refuses (or that keeps failing) becomes unreadable and keeps no
 * items. Otherwise its items are upserted; items not seen for about three reads, events that are over,
 * and messages beyond the newest six are removed.
 */
export async function saveRead(church: Church, read: ReadResult, now: Date): Promise<"active" | "unreadable" | "failed"> {
  const refused = read.reach.refused;
  if (refused && !SITE_REFUSALS.has(refused)) {
    const failureCount = church.failureCount + 1;
    // A retry of an unreadable church that fails on the network stays unreadable.
    const status = church.status === "unreadable" || failureCount >= MAX_FAILURES ? "unreadable" : "active";
    await prisma.church.update({ where: { id: church.id }, data: { lastReadAt: now, failureCount, status } });
    if (status === "unreadable") await prisma.churchItem.deleteMany({ where: { churchId: church.id } });
    return status === "unreadable" ? "unreadable" : "failed";
  }
  if (refused || (!read.items.length && !read.about.serviceTimes.length)) {
    await prisma.$transaction([
      prisma.churchItem.deleteMany({ where: { churchId: church.id } }),
      // Nothing read from a site that now refuses us is kept, including what the last read cached.
      prisma.church.update({ where: { id: church.id }, data: { lastReadAt: now, status: "unreadable", failureCount: 0, sources: {} } }),
    ]);
    return "unreadable";
  }
  const today = now.toISOString().slice(0, 10);
  await prisma.$transaction(async (tx) => {
    for (const it of read.items) {
      const { id, ...fields } = it;
      await tx.churchItem.upsert({
        where: { id },
        create: { id, churchId: church.id, ...fields, firstSeenAt: now, lastSeenAt: now },
        update: { ...fields, lastSeenAt: now },
      });
    }
    await tx.churchItem.deleteMany({ where: { churchId: church.id, lastSeenAt: { lt: new Date(now.getTime() - UNSEEN_MS) } } });
    const events = await tx.churchItem.findMany({ where: { churchId: church.id, kind: "event" }, select: { id: true, startsAt: true, endsAt: true } });
    const over = events.filter((e) => (e.endsAt ?? e.startsAt) && (e.endsAt ?? e.startsAt)!.slice(0, 10) < today).map((e) => e.id);
    const messages = await tx.churchItem.findMany({ where: { churchId: church.id, kind: "message" }, select: { id: true, startsAt: true } });
    messages.sort((a, b) => (b.startsAt ?? "").localeCompare(a.startsAt ?? ""));
    const latestId = read.latestMessage?.id;
    const extra = messages.slice(KEEP_MESSAGES).map((m) => m.id).filter((id) => id !== latestId);
    if (over.length || extra.length) await tx.churchItem.deleteMany({ where: { id: { in: [...over, ...extra] } } });
    await tx.church.update({
      where: { id: church.id },
      data: {
        sources: read.sources as unknown as Prisma.InputJsonValue,
        about: { ...read.about, latestMessage: read.latestMessage, currentSeries: read.currentSeries } as unknown as Prisma.InputJsonValue,
        lastReadAt: now,
        status: "active",
        failureCount: 0,
      },
    });
  }, { timeout: 30_000 });
  return "active";
}

/** The church a chat request names, with its items (no `info`) and its knowledge base if read, marked wanted. No user is recorded. */
export const prismaChurchChatStore: ChurchChatStore = {
  load: async (churchId, now) => {
    const church = await prisma.church.findUnique({
      where: { id: churchId },
      select: {
        name: true,
        city: true,
        host: true,
        status: true,
        lastReadAt: true,
        about: true,
        items: {
          where: { kind: { not: "info" } },
          select: { id: true, kind: true, title: true, summary: true, startsAt: true, endsAt: true, allDay: true, yearAssumed: true, passages: true, tags: true, series: true, url: true, generic: true },
        },
        knowledgeReadAt: true,
        coverage: true,
        knowledgePages: { where: { file: "who-they-are" }, select: { markdown: true } },
      },
    });
    if (!church) return null;
    await prisma.church.update({ where: { id: churchId }, data: { lastWantedAt: now } });
    const { knowledgeReadAt, coverage, knowledgePages, ...rest } = church;
    return { ...rest, knowledge: knowledgeReadAt ? { readAt: knowledgeReadAt, whoTheyAre: knowledgePages[0]?.markdown ?? null, coverage } : null };
  },
};

/** For preview_church: a church already in the table, by Places id, then website host. Reads only. */
export const findKnownChurch = async (placeId: string, host: string | null): Promise<KnownChurch | null> => {
  const select = {
    name: true,
    status: true,
    lastReadAt: true,
    about: true,
    items: {
      where: { kind: { not: "info" } },
      select: { id: true, kind: true, title: true, summary: true, startsAt: true, endsAt: true, allDay: true, yearAssumed: true, passages: true, tags: true, series: true, url: true, generic: true },
    },
  } as const;
  return (
    (await prisma.church.findUnique({ where: { placeId }, select })) ?? (host ? await prisma.church.findUnique({ where: { host }, select }) : null)
  );
};
