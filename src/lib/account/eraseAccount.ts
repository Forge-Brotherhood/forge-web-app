import { BanState, type Prisma } from "@prisma/client";

/**
 * What a deleted account leaves on the server, removed: the encrypted records and their key, the
 * heartbeat's working file and its other rows, push tokens and reader settings. The user row stays,
 * banned and cleared of anything personal, because the old prayer tables point at it and the paid
 * plan's rows (states and counts, no content) are found through it when Apple reports on a
 * subscription.
 */
export async function eraseAccount(db: Prisma.TransactionClient, userId: string): Promise<void> {
  const where = { userId };
  await db.vaultRecord.deleteMany({ where });
  await db.vaultKey.deleteMany({ where });
  await db.heartbeatOutbox.deleteMany({ where });
  await db.heartbeatRun.deleteMany({ where });
  await db.heartbeatBrief.deleteMany({ where });
  await db.heartbeatGrant.deleteMany({ where });
  await db.heartbeatState.deleteMany({ where });
  await db.pushToken.deleteMany({ where });
  await db.readerSettings.deleteMany({ where });
  await db.user.update({
    where: { id: userId },
    data: {
      // The column is unique and required, so it keeps a placeholder that can't receive mail.
      email: `deleted-${userId}@invalid`,
      firstName: null,
      lastName: null,
      displayName: null,
      handle: null,
      profileImageUrl: null,
      voiceIntroUrl: null,
      banState: BanState.banned,
      deletedAt: new Date(),
    },
  });
}
