import { z } from "zod";
import { prisma } from "@/lib/prisma";

/**
 * Storage for private records that are encrypted on the user's device. The key never reaches
 * the server, so nothing here can read a record: it only keeps and returns ciphertext.
 */

const collectionSchema = z.string().regex(/^[a-z_]{1,40}$/);
const idSchema = z.string().min(1).max(128);
const indexTokenSchema = z.string().min(1).max(64);

/** Which key sealed a record: the record key (phone only) or the shared key (heartbeat-agent-contract.md §2). */
export const scopeSchema = z.enum(["device", "shared"]);

export const keyCheckSchema = z.string().regex(/^[0-9a-f]{32}$/);

export const listRecordsSchema = z.object({
  collection: collectionSchema,
  id: idSchema.optional(),
  indexToken: indexTokenSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

export const putRecordsSchema = z.object({
  records: z
    .array(
      z.object({
        collection: collectionSchema,
        id: idSchema,
        ciphertext: z.string().min(1).max(2_000_000),
        indexToken: indexTokenSchema.nullish(),
        scope: scopeSchema.default("device"),
      })
    )
    .min(1)
    .max(100),
});

export const deleteRecordsSchema = z.object({
  collection: collectionSchema,
  ids: z.array(idSchema).min(1).max(500).optional(),
});

export async function getKeyCheck(userId: string): Promise<string | null> {
  const row = await prisma.vaultKey.findUnique({ where: { userId }, select: { keyCheck: true } });
  return row?.keyCheck ?? null;
}

/**
 * Registers the account's key check. An account has one key: registering a different one is
 * refused (records under the old key would become unreadable), and returns the one on file.
 */
export async function registerKeyCheck(
  userId: string,
  keyCheck: string
): Promise<{ registered: boolean; keyCheck: string }> {
  const row = await prisma.vaultKey.upsert({
    where: { userId },
    create: { userId, keyCheck },
    update: {},
    select: { keyCheck: true },
  });
  return { registered: row.keyCheck === keyCheck, keyCheck: row.keyCheck };
}

/** Starting over: removes every record and the key registration. */
export async function wipeVault(userId: string): Promise<void> {
  await prisma.$transaction([
    prisma.vaultRecord.deleteMany({ where: { userId } }),
    prisma.vaultKey.deleteMany({ where: { userId } }),
  ]);
}

export async function listRecords(userId: string, query: z.infer<typeof listRecordsSchema>) {
  const rows = await prisma.vaultRecord.findMany({
    where: {
      userId,
      collection: query.collection,
      ...(query.id ? { id: query.id } : {}),
      ...(query.indexToken ? { indexToken: query.indexToken } : {}),
    },
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    take: query.limit,
    skip: query.offset,
    select: { id: true, ciphertext: true, indexToken: true, scope: true, updatedAt: true },
  });
  return rows.map((r) => ({ ...r, updatedAt: r.updatedAt.toISOString() }));
}

/**
 * What the app's Home reads as it opens, in one response: the key check and the same pages of
 * records the app would otherwise ask `/api/vault/records` for one by one. Still only ciphertext.
 */
export async function getHomeBundle(userId: string) {
  const page = (collection: string, limit: number, id?: string) =>
    listRecords(userId, { collection, id, limit, offset: 0 });
  const [keyCheck, goals, activities, generalThread, lifeContext, readingSegments] = await Promise.all([
    getKeyCheck(userId),
    page("goal", 500),
    page("activity", 200),
    page("chat_session", 1, "general"),
    page("life_context", 500),
    page("reading_segment", 500),
  ]);
  return { keyCheck, goals, activities, generalThread, lifeContext, readingSegments };
}

/** A record uploaded without a scope is a device record, even if it replaces a shared one. */
export async function putRecords(userId: string, input: z.input<typeof putRecordsSchema>): Promise<void> {
  await prisma.$transaction(
    input.records.map((r) => {
      const data = { ciphertext: r.ciphertext, indexToken: r.indexToken ?? null, scope: r.scope ?? "device" };
      return prisma.vaultRecord.upsert({
        where: { userId_collection_id: { userId, collection: r.collection, id: r.id } },
        create: { userId, collection: r.collection, id: r.id, ...data },
        update: data,
      });
    })
  );
}

/** Without `ids`, the whole collection is deleted. */
export async function deleteRecords(userId: string, input: z.infer<typeof deleteRecordsSchema>): Promise<number> {
  const result = await prisma.vaultRecord.deleteMany({
    where: { userId, collection: input.collection, ...(input.ids ? { id: { in: input.ids } } : {}) },
  });
  return result.count;
}
