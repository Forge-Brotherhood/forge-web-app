// Needs a database: run with DATABASE_URL pointing at a scratch database that has the schema.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { prisma } from "@/lib/prisma";
import {
  deleteRecords,
  getHomeBundle,
  getKeyCheck,
  listRecords,
  putRecords,
  registerKeyCheck,
  wipeVault,
} from "./vaultStore";

const users = { a: "", b: "" };

before(async () => {
  for (const name of ["a", "b"] as const) {
    const tag = `vault-test-${name}-${crypto.randomUUID()}`;
    const user = await prisma.user.create({ data: { clerkId: tag, email: `${tag}@example.test` } });
    users[name] = user.id;
  }
});

after(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [users.a, users.b] } } });
});

const list = (userId: string, query: { collection: string; id?: string; indexToken?: string }) =>
  listRecords(userId, { limit: 200, offset: 0, ...query });

test("an account's first key check is kept; a different one is refused", async () => {
  assert.equal(await getKeyCheck(users.a), null);
  assert.deepEqual(await registerKeyCheck(users.a, "a".repeat(32)), { registered: true, keyCheck: "a".repeat(32) });
  assert.deepEqual(await registerKeyCheck(users.a, "a".repeat(32)), { registered: true, keyCheck: "a".repeat(32) });
  assert.deepEqual(await registerKeyCheck(users.a, "b".repeat(32)), { registered: false, keyCheck: "a".repeat(32) });
  assert.equal(await getKeyCheck(users.a), "a".repeat(32));
});

test("records are stored as given, replaced by collection and id, and found by index token", async () => {
  await putRecords(users.a, {
    records: [
      { collection: "note", id: "n1", ciphertext: "c1", indexToken: "chapter-x" },
      { collection: "note", id: "n2", ciphertext: "c2", indexToken: "chapter-y" },
      { collection: "highlight", id: "n1", ciphertext: "h1" },
    ],
  });
  await putRecords(users.a, { records: [{ collection: "note", id: "n1", ciphertext: "c1-new", indexToken: "chapter-x" }] });

  const notes = await list(users.a, { collection: "note" });
  assert.deepEqual(notes.map((r) => [r.id, r.ciphertext, r.indexToken]).sort(), [
    ["n1", "c1-new", "chapter-x"],
    ["n2", "c2", "chapter-y"],
  ]);
  assert.equal(notes[0].id, "n1", "most recently updated comes first");
  assert.deepEqual((await list(users.a, { collection: "note", indexToken: "chapter-y" })).map((r) => r.id), ["n2"]);
  assert.deepEqual((await list(users.a, { collection: "note", id: "n2" })).map((r) => r.ciphertext), ["c2"]);
  assert.deepEqual((await list(users.a, { collection: "highlight" })).map((r) => r.ciphertext), ["h1"]);
});

test("a record's scope is kept as uploaded, is device when not given, and comes back in listings", async () => {
  await putRecords(users.a, { records: [{ collection: "journal", id: "j1", ciphertext: "shared", scope: "shared" }] });
  assert.deepEqual((await list(users.a, { collection: "journal" })).map((r) => r.scope), ["shared"]);
  await putRecords(users.a, { records: [{ collection: "journal", id: "j1", ciphertext: "device" }] });
  assert.deepEqual((await list(users.a, { collection: "journal" })).map((r) => r.scope), ["device"]);
  await deleteRecords(users.a, { collection: "journal" });
});

test("one account never sees or changes another's records", async () => {
  await putRecords(users.b, { records: [{ collection: "note", id: "n1", ciphertext: "b-secret" }] });

  assert.deepEqual((await list(users.b, { collection: "note" })).map((r) => r.ciphertext), ["b-secret"]);
  assert.ok(!(await list(users.a, { collection: "note" })).some((r) => r.ciphertext === "b-secret"));

  assert.equal(await deleteRecords(users.a, { collection: "note", ids: ["n1"] }), 1);
  assert.deepEqual((await list(users.b, { collection: "note" })).map((r) => r.ciphertext), ["b-secret"]);
});

test("deleting without ids clears the collection; wiping removes everything and the key", async () => {
  assert.equal(await deleteRecords(users.a, { collection: "note" }), 1);
  assert.deepEqual(await list(users.a, { collection: "note" }), []);
  assert.equal((await list(users.a, { collection: "highlight" })).length, 1);

  await wipeVault(users.a);
  assert.deepEqual(await list(users.a, { collection: "highlight" }), []);
  assert.equal(await getKeyCheck(users.a), null);
  assert.equal((await list(users.b, { collection: "note" })).length, 1, "another account is untouched");
});

test("Home's bundle holds the key check and the pages Home reads, and nothing of another account's", async () => {
  assert.deepEqual(await getHomeBundle(users.a), {
    keyCheck: null,
    goals: [],
    activities: [],
    generalThread: [],
    lifeContext: [],
    readingSegments: [],
  });

  await registerKeyCheck(users.a, "c".repeat(32));
  const activities = Array.from({ length: 201 }, (_, i) => ({ collection: "activity", id: `a${i}`, ciphertext: `act${i}` }));
  for (let start = 0; start < activities.length; start += 100) {
    await putRecords(users.a, { records: activities.slice(start, start + 100) });
  }
  await putRecords(users.a, {
    records: [
      { collection: "goal", id: "g1", ciphertext: "goal" },
      { collection: "chat_session", id: "general", ciphertext: "general" },
      { collection: "chat_session", id: "other", ciphertext: "other" },
      { collection: "life_context", id: "l1", ciphertext: "church" },
      { collection: "reading_segment", id: "s1", ciphertext: "segment" },
      { collection: "note", id: "n1", ciphertext: "note" },
    ],
  });
  await putRecords(users.b, { records: [{ collection: "goal", id: "g1", ciphertext: "b-goal" }] });

  const bundle = await getHomeBundle(users.a);
  assert.equal(bundle.keyCheck, "c".repeat(32));
  assert.deepEqual(bundle.goals.map((r) => r.ciphertext), ["goal"]);
  assert.deepEqual(bundle.generalThread.map((r) => r.ciphertext), ["general"]);
  assert.deepEqual(bundle.lifeContext.map((r) => r.ciphertext), ["church"]);
  assert.deepEqual(bundle.readingSegments.map((r) => r.ciphertext), ["segment"]);
  assert.equal(bundle.activities.length, 200, "the 200 most recently changed, as the app reads them");
  assert.deepEqual(
    bundle.activities,
    await listRecords(users.a, { collection: "activity", limit: 200, offset: 0 }),
    "the same page /api/vault/records returns"
  );
});
