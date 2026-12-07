import assert from "node:assert/strict";
import { test } from "node:test";
import { townSetResponse, type TownSetDeps } from "./route";

const asked: string[] = [];
const deps = (signedIn: boolean): TownSetDeps => ({
  signedIn: async () => signedIn,
  townSet: async (churchId) => {
    asked.push(churchId);
    return [{ setItemId: "r1" }];
  },
  now: () => new Date("2026-12-07T15:00:00Z"),
});

test("signed out is refused before anything is read", async () => {
  assert.deepEqual(await townSetResponse({ churchId: "c1" }, deps(false)), { status: 401, body: { error: "Unauthorized" } });
  assert.deepEqual(asked, []);
});

test("a missing body, or a missing, empty, non-string or overlong church id, is a 400", async () => {
  for (const body of [null, "c1", {}, { churchId: "" }, { churchId: "  " }, { churchId: 7 }, { churchId: "x".repeat(65) }]) assert.equal((await townSetResponse(body, deps(true))).status, 400);
  assert.deepEqual(asked, []);
});

test("a church id returns its set", async () => {
  assert.deepEqual(await townSetResponse({ churchId: " c1 " }, deps(true)), { status: 200, body: { items: [{ setItemId: "r1" }] } });
  assert.deepEqual(asked, ["c1"]);
});

test("a failure is a 500 with no detail", async () => {
  const failing = { ...deps(true), townSet: async () => Promise.reject(new Error("db down: church c1")) };
  assert.deepEqual(await townSetResponse({ churchId: "c1" }, failing), { status: 500, body: { error: "Could not load the town set" } });
});
