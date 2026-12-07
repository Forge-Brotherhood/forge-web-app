import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { DAY_MS, GRANT_DAYS } from "@/lib/heartbeat/config";
import { HeartbeatNotConfigured, getBriefKeyVault, type BriefKeyVault } from "@/lib/heartbeat/kms";
import { keyCheckSchema } from "@/lib/vault/vaultStore";
import { guideKmsContext } from "@/lib/guide/vault/sharedVault";

/**
 * The guide grant (heartbeat-agent-contract.md §3): the phone hands over the shared and push keys,
 * each is wrapped by KMS at once and zeroed, and only the wrapped forms are kept, for 14 days.
 */

const key32 = z
  .string()
  .regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine((v) => v.length === 44 && Buffer.from(v, "base64").length === 32, "must be 32 bytes");

export const putGuideGrantSchema = z.object({
  sharedKey: key32,
  pushKey: key32,
  /** The account's key check, so a key from another vault is refused. */
  keyCheck: keyCheckSchema,
});

export type GuideGrantStore = {
  keyCheck(userId: string): Promise<string | null>;
  put(userId: string, grant: { wrappedSharedKey: string; wrappedPushKey: string; expiresAt: Date }): Promise<void>;
};

export const prismaGuideGrantStore: GuideGrantStore = {
  keyCheck: async (userId) => (await prisma.vaultKey.findUnique({ where: { userId }, select: { keyCheck: true } }))?.keyCheck ?? null,
  async put(userId, grant) {
    await prisma.guideGrant.upsert({ where: { userId }, create: { userId, ...grant }, update: grant });
  },
};

export async function putGuideGrant(
  deps: { store: GuideGrantStore; kms: BriefKeyVault },
  userId: string,
  body: z.infer<typeof putGuideGrantSchema>,
  now: Date
): Promise<{ ok: true; expiresAt: string } | { ok: false; reason: "key_check_mismatch" }> {
  if ((await deps.store.keyCheck(userId)) !== body.keyCheck) return { ok: false, reason: "key_check_mismatch" };
  const shared = Buffer.from(body.sharedKey, "base64");
  const push = Buffer.from(body.pushKey, "base64");
  let wrappedSharedKey: string;
  let wrappedPushKey: string;
  try {
    wrappedSharedKey = await deps.kms.wrap(guideKmsContext(userId), shared);
    wrappedPushKey = await deps.kms.wrap(guideKmsContext(userId), push);
  } finally {
    shared.fill(0);
    push.fill(0);
  }
  const expiresAt = new Date(now.getTime() + GRANT_DAYS * DAY_MS);
  await deps.store.put(userId, { wrappedSharedKey, wrappedPushKey, expiresAt });
  return { ok: true, expiresAt: expiresAt.toISOString() };
}

export async function deleteGuideGrant(userId: string): Promise<void> {
  await prisma.guideGrant.deleteMany({ where: { userId } });
}

/** The KMS vault, or null when the guide is switched off or AWS is not configured. Revoking never needs it. */
export function guideKmsIfAvailable(): BriefKeyVault | null {
  if (process.env.GUIDE_AGENT_ENABLED?.trim().toLowerCase() !== "true") return null;
  try {
    return getBriefKeyVault();
  } catch (error) {
    if (error instanceof HeartbeatNotConfigured) return null;
    throw error;
  }
}
