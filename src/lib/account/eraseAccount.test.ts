import assert from "node:assert/strict";
import { test } from "node:test";

import { eraseAccount } from "./eraseAccount";

// Runs against the local database only, inside a transaction that is always rolled back.
const local = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL ?? "");

class Rollback extends Error {}

test("a deleted account leaves nothing personal on the server", { skip: !local && "needs DATABASE_URL on localhost" }, async () => {
  const { prisma } = await import("../prisma");
  try {
    await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: { clerkId: `test_${Date.now()}`, email: `erase-${Date.now()}@example.com`, firstName: "Anna", lastName: "Lewis", displayName: "Anna", handle: "anna", profileImageUrl: "https://example.com/a.png" },
      });
      const userId = user.id;
      const now = new Date();
      await tx.vaultKey.create({ data: { userId, keyCheck: "check" } });
      await tx.vaultRecord.create({ data: { userId, collection: "notes", id: "n1", ciphertext: "x" } });
      await tx.heartbeatState.create({ data: { userId, timezone: "UTC", quietStart: "22:00", quietEnd: "07:00", nextBeatAt: now } });
      await tx.heartbeatBrief.create({ data: { userId, ciphertext: "x", keyId: "k", deviceWrittenAt: now } });
      await tx.heartbeatGrant.create({ data: { userId, wrappedKey: "x", keyId: "k", expiresAt: now } });
      await tx.heartbeatOutbox.create({ data: { userId, ciphertext: "x", keyId: "k" } });
      await tx.heartbeatRun.create({ data: { userId, trigger: "test", outcome: "test" } });
      await tx.pushToken.create({ data: { userId, token: `token-${Date.now()}`, platform: "ios" } });
      await tx.readerSettings.create({ data: { userId } });

      await eraseAccount(tx, userId);

      const where = { userId };
      const left = await Promise.all([
        tx.vaultKey.count({ where }), tx.vaultRecord.count({ where }),
        tx.heartbeatState.count({ where }), tx.heartbeatBrief.count({ where }), tx.heartbeatGrant.count({ where }),
        tx.heartbeatOutbox.count({ where }), tx.heartbeatRun.count({ where }),
        tx.pushToken.count({ where }), tx.readerSettings.count({ where }),
      ]);
      assert.deepEqual(left, [0, 0, 0, 0, 0, 0, 0, 0, 0]);

      const after = await tx.user.findUniqueOrThrow({ where: { id: userId } });
      assert.equal(after.email, `deleted-${userId}@invalid`);
      assert.deepEqual([after.firstName, after.lastName, after.displayName, after.handle, after.profileImageUrl], [null, null, null, null, null]);
      assert.equal(after.banState, "banned");
      assert.ok(after.deletedAt);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  } finally {
    await prisma.$disconnect();
  }
});
