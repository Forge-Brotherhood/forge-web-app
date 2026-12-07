import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { appNow } from "@/lib/devClock";
import { getBriefKeyVault, type BriefKeyVault } from "@/lib/heartbeat/kms";

/**
 * The guide's side of the vault (heartbeat-agent-contract.md §1 to §3): records the phone sealed
 * under the shared key, and the guide's own records, sealed the same way. The shared and push keys
 * are held only wrapped by KMS, in `GuideGrant`, while the grant lasts. A key is unwrapped for one
 * step and the caller zeroes it. Nothing here logs, and no error carries a record or a key.
 */

export type SharedRecord = { collection: string; id: string; value: unknown; updatedAt: Date };
export type GuideKeys = { shared: Buffer; push: Buffer };

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * The KMS encryption context value for a guide key. The IAM policy allows only the context key
 * `userId`, so the purpose rides in the value, and a brief key never unwraps as a guide key.
 */
export const guideKmsContext = (userId: string) => `${userId}#guide`;

const associatedData = (collection: string, id: string) => Buffer.from(`${collection}/${id}`, "utf8");

/** Seals with associated data `<collection>/<id>`, the vault's wire form. */
export function sealWith(key: Buffer, collection: string, id: string, value: unknown): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(associatedData(collection, id));
  const plain = Buffer.from(JSON.stringify(value), "utf8");
  try {
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64");
  } finally {
    plain.fill(0);
  }
}

/** Throws if the key, the collection or the id is not the one it was sealed with, or it was altered. */
export function openWith(key: Buffer, collection: string, id: string, ciphertext: string): unknown {
  const data = Buffer.from(ciphertext, "base64");
  if (data.length < NONCE_BYTES + TAG_BYTES) throw new Error("malformed ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, NONCE_BYTES));
  decipher.setAAD(associatedData(collection, id));
  decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
  const plain = Buffer.concat([decipher.update(data.subarray(NONCE_BYTES, data.length - TAG_BYTES)), decipher.final()]);
  try {
    return JSON.parse(plain.toString("utf8"));
  } finally {
    plain.fill(0);
  }
}

// ---------- storage, behind a small interface so tests need no database ----------

export type SharedRows = {
  /** The user's rows with scope "shared" in these collections. */
  list(userId: string, collections: string[]): Promise<{ collection: string; id: string; ciphertext: string; updatedAt: Date }[]>;
  /** Every put and delete in one transaction. */
  apply(userId: string, puts: { collection: string; id: string; ciphertext: string }[], deletes: { collection: string; id: string }[]): Promise<void>;
  /** The wrapped keys of a grant that has not expired at `now`. */
  grant(userId: string, now: Date): Promise<{ wrappedSharedKey: string; wrappedPushKey: string } | null>;
};

export const prismaSharedRows: SharedRows = {
  list: (userId, collections) =>
    prisma.vaultRecord.findMany({
      where: { userId, scope: "shared", collection: { in: collections } },
      select: { collection: true, id: true, ciphertext: true, updatedAt: true },
    }),
  async apply(userId, puts, deletes) {
    await prisma.$transaction([
      ...puts.map((p) =>
        prisma.vaultRecord.upsert({
          where: { userId_collection_id: { userId, collection: p.collection, id: p.id } },
          create: { userId, collection: p.collection, id: p.id, ciphertext: p.ciphertext, scope: "shared" },
          update: { ciphertext: p.ciphertext, indexToken: null, scope: "shared" },
        })
      ),
      ...deletes.map((d) => prisma.vaultRecord.deleteMany({ where: { userId, collection: d.collection, id: d.id, scope: "shared" } })),
    ]);
  },
  grant: (userId, now) =>
    prisma.guideGrant.findFirst({
      where: { userId, expiresAt: { gt: now } },
      select: { wrappedSharedKey: true, wrappedPushKey: true },
    }),
};

export async function unwrapGuideKeysFrom(deps: { rows: SharedRows; kms: BriefKeyVault }, userId: string, now: Date): Promise<GuideKeys | null> {
  const grant = await deps.rows.grant(userId, now);
  if (!grant) return null;
  const shared = await deps.kms.unwrap(guideKmsContext(userId), grant.wrappedSharedKey);
  try {
    return { shared, push: await deps.kms.unwrap(guideKmsContext(userId), grant.wrappedPushKey) };
  } catch (error) {
    shared.fill(0);
    throw error;
  }
}

export async function listSharedIn(
  rows: SharedRows,
  userId: string,
  key: Buffer,
  collections: string[]
): Promise<{ records: SharedRecord[]; skipped: number }> {
  if (collections.length === 0) return { records: [], skipped: 0 };
  const records: SharedRecord[] = [];
  let skipped = 0;
  for (const row of await rows.list(userId, collections)) {
    try {
      records.push({ collection: row.collection, id: row.id, value: openWith(key, row.collection, row.id, row.ciphertext), updatedAt: row.updatedAt });
    } catch {
      skipped++;
    }
  }
  return { records, skipped };
}

export async function saveSharedIn(
  rows: SharedRows,
  userId: string,
  key: Buffer,
  writes: { collection: string; id: string; value: unknown | null }[]
): Promise<void> {
  // Everything is sealed before anything is written, so a value that cannot be sealed writes nothing.
  const puts: { collection: string; id: string; ciphertext: string }[] = [];
  const deletes: { collection: string; id: string }[] = [];
  for (const w of writes) {
    if (w.value === null) deletes.push({ collection: w.collection, id: w.id });
    else {
      if (w.value === undefined) throw new Error("a write needs a value, or null to delete");
      puts.push({ collection: w.collection, id: w.id, ciphertext: sealWith(key, w.collection, w.id, w.value) });
    }
  }
  if (puts.length === 0 && deletes.length === 0) return;
  await rows.apply(userId, puts, deletes);
}

// ---------- the contract's functions, on the database and the environment's KMS ----------

/** Null when the person has no live grant. The caller zeroes both buffers when done. */
export function unwrapGuideKeys(userId: string): Promise<GuideKeys | null> {
  return unwrapGuideKeysFrom({ rows: prismaSharedRows, kms: getBriefKeyVault() }, userId, appNow());
}

/** Every shared record in these collections that opens with the key. Unreadable rows are skipped and counted, never thrown. */
export function listShared(userId: string, key: Buffer, collections: string[]): Promise<{ records: SharedRecord[]; skipped: number }> {
  return listSharedIn(prismaSharedRows, userId, key, collections);
}

/** Writes and deletes (value null) in one transaction, sealed under the key, scope "shared". */
export function saveShared(userId: string, key: Buffer, writes: { collection: string; id: string; value: unknown | null }[]): Promise<void> {
  return saveSharedIn(prismaSharedRows, userId, key, writes);
}

/** The lapse: deletes the expired grants and nothing else. The folder and actions stay in the vault. */
export async function sweepLapsedGrants(now: Date): Promise<number> {
  const result = await prisma.guideGrant.deleteMany({ where: { expiresAt: { lte: now } } });
  return result.count;
}
