import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { getKVClient } from "@/lib/kv";
import { FakeKms } from "@/lib/heartbeat/fixtures/fakes";
import { putGuideGrant, putGuideGrantSchema, type GuideGrantStore } from "./grant";

// The heartbeat fakes import code that opens a Redis client; it is closed so the process exits.
after(() => getKVClient().disconnect?.());

const NOW = new Date("2026-12-06T15:00:00.000Z");
const CHECK = "0123456789abcdef0123456789abcdef";
const b64 = () => randomBytes(32).toString("base64");

class MemoryGrants implements GuideGrantStore {
  checks = new Map<string, string>([["u1", CHECK]]);
  grants = new Map<string, { wrappedSharedKey: string; wrappedPushKey: string; expiresAt: Date }>();
  async keyCheck(userId: string) {
    return this.checks.get(userId) ?? null;
  }
  async put(userId: string, grant: { wrappedSharedKey: string; wrappedPushKey: string; expiresAt: Date }) {
    this.grants.set(userId, grant);
  }
}

test("the grant body needs two 32-byte base64 keys and a 32-hex key check", () => {
  const ok = { sharedKey: b64(), pushKey: b64(), keyCheck: CHECK };
  assert.ok(putGuideGrantSchema.safeParse(ok).success);
  for (const bad of [
    {},
    { ...ok, sharedKey: undefined },
    { ...ok, pushKey: randomBytes(16).toString("base64") },
    { ...ok, sharedKey: randomBytes(33).toString("base64") },
    { ...ok, sharedKey: "not base64!".padEnd(44, "=") },
    { ...ok, keyCheck: "ABCDEF".padEnd(32, "0") },
    { ...ok, keyCheck: "abc" },
  ]) {
    assert.equal(putGuideGrantSchema.safeParse(bad).success, false, JSON.stringify(Object.keys(bad)));
  }
});

test("a grant wraps both keys under <userId>#guide for 14 days, keeps only the wrapped forms, and a repeat renews", async () => {
  const store = new MemoryGrants();
  const kms = new FakeKms();
  const sharedKey = b64();
  const pushKey = b64();

  const result = await putGuideGrant({ store, kms }, "u1", { sharedKey, pushKey, keyCheck: CHECK }, NOW);
  assert.deepEqual(result, { ok: true, expiresAt: "2026-12-20T15:00:00.000Z" });
  assert.deepEqual(kms.wrapCalls, ["u1#guide", "u1#guide"]);
  const stored = store.grants.get("u1")!;
  assert.ok(!JSON.stringify(stored).includes(sharedKey) && !JSON.stringify(stored).includes(pushKey), "no plain key is stored");
  assert.equal((await kms.unwrap("u1#guide", stored.wrappedSharedKey)).toString("base64"), sharedKey);
  assert.equal((await kms.unwrap("u1#guide", stored.wrappedPushKey)).toString("base64"), pushKey);
  await assert.rejects(kms.unwrap("u1", stored.wrappedSharedKey), "not as a brief key");

  const later = new Date(NOW.getTime() + 86_400_000);
  const again = await putGuideGrant({ store, kms }, "u1", { sharedKey: b64(), pushKey: b64(), keyCheck: CHECK }, later);
  assert.equal(again.ok && again.expiresAt, "2026-12-21T15:00:00.000Z");
});

test("a key check that is not the account's is refused (the route answers 409) and nothing is wrapped or stored", async () => {
  const store = new MemoryGrants();
  const kms = new FakeKms();
  const body = { sharedKey: b64(), pushKey: b64(), keyCheck: "f".repeat(32) };
  assert.deepEqual(await putGuideGrant({ store, kms }, "u1", body, NOW), { ok: false, reason: "key_check_mismatch" });
  assert.deepEqual(await putGuideGrant({ store, kms }, "no-vault", { ...body, keyCheck: CHECK }, NOW), { ok: false, reason: "key_check_mismatch" });
  assert.deepEqual(kms.wrapCalls, []);
  assert.equal(store.grants.size, 0);
});
