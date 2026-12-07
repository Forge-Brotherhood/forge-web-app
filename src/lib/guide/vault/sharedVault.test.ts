import assert from "node:assert/strict";
import { createDecipheriv, randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import { FakeKms } from "@/lib/heartbeat/fixtures/fakes";
import { guideKmsContext, listSharedIn, openWith, saveSharedIn, sealWith, unwrapGuideKeysFrom, type SharedRows } from "./sharedVault";

// The heartbeat fakes import code that opens a Redis client; it is closed so the process exits.
after(() => getKVClient().disconnect?.());

const NOW = new Date("2026-12-06T15:00:00.000Z");

/** Rows in memory. `apply` is all or nothing, as the database transaction is, and can be made to fail. */
class MemoryRows implements SharedRows {
  rows = new Map<string, { collection: string; id: string; ciphertext: string; scope: string; updatedAt: Date }>();
  grants = new Map<string, { wrappedSharedKey: string; wrappedPushKey: string; expiresAt: Date }>();
  applyCalls = 0;
  failApply = false;

  async list(userId: string, collections: string[]) {
    return [...this.rows.entries()]
      .filter(([k, r]) => k.startsWith(`${userId}|`) && r.scope === "shared" && collections.includes(r.collection))
      .map(([, r]) => ({ collection: r.collection, id: r.id, ciphertext: r.ciphertext, updatedAt: r.updatedAt }));
  }
  async apply(userId: string, puts: { collection: string; id: string; ciphertext: string }[], deletes: { collection: string; id: string }[]) {
    this.applyCalls++;
    const next = new Map(this.rows);
    for (const p of puts) next.set(`${userId}|${p.collection}|${p.id}`, { ...p, scope: "shared", updatedAt: NOW });
    for (const d of deletes) {
      if (this.failApply) throw new Error("connection lost");
      const k = `${userId}|${d.collection}|${d.id}`;
      if (next.get(k)?.scope === "shared") next.delete(k);
    }
    this.rows = next;
  }
  async grant(userId: string, now: Date) {
    const g = this.grants.get(userId);
    return g && g.expiresAt > now ? g : null;
  }
  put(userId: string, collection: string, id: string, ciphertext: string, scope = "shared") {
    this.rows.set(`${userId}|${collection}|${id}`, { collection, id, ciphertext, scope, updatedAt: NOW });
  }
}

test("seal and open round trip, in the vault's wire form: base64(nonce 12 || ciphertext || tag 16), AAD <collection>/<id>", () => {
  const key = randomBytes(32);
  const value = { path: "ideas.md", content: "An invented idea.", updatedAt: NOW.toISOString() };
  const sealed = sealWith(key, "guide_file", "ideas.md", value);
  assert.deepEqual(openWith(key, "guide_file", "ideas.md", sealed), value);

  // Opened by hand, as the phone's CryptoKit `SealedBox.combined` would be.
  const data = Buffer.from(sealed, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from("guide_file/ideas.md", "utf8"));
  decipher.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([decipher.update(data.subarray(12, data.length - 16)), decipher.final()]);
  assert.deepEqual(JSON.parse(plain.toString("utf8")), value);
  assert.equal(data.length, 12 + plain.length + 16);
  assert.notEqual(sealWith(key, "guide_file", "ideas.md", value), sealed, "a fresh nonce each time");
});

test("the wrong key, collection or id does not open", () => {
  const key = randomBytes(32);
  const sealed = sealWith(key, "note", "n1", { content: "x" });
  assert.throws(() => openWith(randomBytes(32), "note", "n1", sealed));
  assert.throws(() => openWith(key, "journal", "n1", sealed));
  assert.throws(() => openWith(key, "note", "n2", sealed));
  assert.throws(() => openWith(key, "note", "n1", "AAAA"), /malformed/);
});

test("listShared opens shared rows of the asked collections, and skips and counts what does not open", async () => {
  const key = randomBytes(32);
  const rows = new MemoryRows();
  rows.put("u1", "note", "n1", sealWith(key, "note", "n1", { content: "one" }));
  rows.put("u1", "note", "n2", sealWith(randomBytes(32), "note", "n2", { content: "other key" }));
  rows.put("u1", "note", "n3", sealWith(key, "note", "moved", { content: "bound elsewhere" }));
  rows.put("u1", "note", "n4", "not base64 at all");
  rows.put("u1", "note", "d1", sealWith(key, "note", "d1", { content: "device" }), "device");
  rows.put("u1", "journal", "j1", sealWith(key, "journal", "j1", { body: "not asked for" }));
  rows.put("u2", "note", "n1", sealWith(key, "note", "n1", { content: "another person" }));

  const { records, skipped } = await listSharedIn(rows, "u1", key, ["note"]);
  assert.deepEqual(records, [{ collection: "note", id: "n1", value: { content: "one" }, updatedAt: NOW }]);
  assert.equal(skipped, 3);
  assert.deepEqual(await listSharedIn(rows, "u1", key, []), { records: [], skipped: 0 });
});

test("saveShared writes and deletes in one go, sealed under the key, and leaves device rows alone", async () => {
  const key = randomBytes(32);
  const rows = new MemoryRows();
  rows.put("u1", "guide_file", "old.md", sealWith(key, "guide_file", "old.md", { content: "old" }));
  rows.put("u1", "note", "d1", "device-ciphertext", "device");

  await saveSharedIn(rows, "u1", key, [
    { collection: "guide_file", id: "ideas.md", value: { content: "new" } },
    { collection: "guide_file", id: "old.md", value: null },
    { collection: "note", id: "d1", value: null },
  ]);
  const { records } = await listSharedIn(rows, "u1", key, ["guide_file"]);
  assert.deepEqual(records.map((r) => [r.id, r.value]), [["ideas.md", { content: "new" }]]);
  assert.equal(rows.rows.get("u1|note|d1")?.ciphertext, "device-ciphertext", "a device row is never deleted");
});

test("saveShared is all or nothing: a value that cannot be sealed, or a failed transaction, writes nothing", async () => {
  const key = randomBytes(32);
  const rows = new MemoryRows();
  rows.put("u1", "guide_file", "a.md", sealWith(key, "guide_file", "a.md", { content: "a" }));
  const before = new Map(rows.rows);

  await assert.rejects(
    saveSharedIn(rows, "u1", key, [
      { collection: "guide_file", id: "b.md", value: { content: "b" } },
      { collection: "guide_file", id: "c.md", value: undefined },
    ])
  );
  assert.equal(rows.applyCalls, 0, "nothing reaches the store");

  rows.failApply = true;
  await assert.rejects(
    saveSharedIn(rows, "u1", key, [
      { collection: "guide_file", id: "b.md", value: { content: "b" } },
      { collection: "guide_file", id: "a.md", value: null },
    ]),
    /connection lost/
  );
  assert.deepEqual(rows.rows, before);
});

test("unwrapGuideKeys: both keys under the guide context, null without a live grant, the shared key zeroed if the push key fails", async () => {
  const kms = new FakeKms();
  const rows = new MemoryRows();
  const shared = randomBytes(32);
  const push = randomBytes(32);
  rows.grants.set("u1", {
    wrappedSharedKey: await kms.wrap(guideKmsContext("u1"), shared),
    wrappedPushKey: await kms.wrap(guideKmsContext("u1"), push),
    expiresAt: new Date(NOW.getTime() + 1000),
  });

  const keys = await unwrapGuideKeysFrom({ rows, kms }, "u1", NOW);
  assert.deepEqual(keys, { shared, push });
  assert.deepEqual(kms.unwrapCalls, ["u1#guide", "u1#guide"]);
  await assert.rejects(kms.unwrap("u1", rows.grants.get("u1")!.wrappedSharedKey), "a guide key does not unwrap as a brief key");

  assert.equal(await unwrapGuideKeysFrom({ rows, kms }, "u2", NOW), null);
  assert.equal(await unwrapGuideKeysFrom({ rows, kms }, "u1", new Date(NOW.getTime() + 1000)), null, "expired");

  rows.grants.get("u1")!.wrappedPushKey = "AAAA";
  const handedOut = kms.unwrapped.length;
  await assert.rejects(unwrapGuideKeysFrom({ rows, kms }, "u1", NOW));
  assert.ok(kms.unwrapped[handedOut].every((b) => b === 0), "the shared key is zeroed");
});
