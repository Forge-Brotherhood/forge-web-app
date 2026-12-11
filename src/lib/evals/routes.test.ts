import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { NextRequest } from "next/server";
import { getKVClient } from "@/lib/kv";
import type { EvalSuite } from "./types";

// Install a store before importing the routes; no database URL or connection is needed.
const prisma = { evalRun: {
  findUnique: async (_args: any): Promise<any> => { throw new Error("Unexpected read"); },
  findMany: async (_args: any): Promise<any[]> => { throw new Error("Unexpected list"); },
}, evalResult: { findMany: async () => [] } };
const globals = globalThis as typeof globalThis & { prisma?: unknown };
const previousPrisma = globals.prisma;
let getRun: typeof import("@/app/api/evals/runs/[id]/route").GET;
let getRuns: typeof import("@/app/api/evals/runs/route").GET;
let runCase: typeof import("@/app/api/evals/runs/[id]/items/route").POST;
let voiceSuite: EvalSuite;
let voiceBaselineSuite: EvalSuite;
before(async () => {
  globals.prisma = prisma;
  ({ GET: getRun } = await import("@/app/api/evals/runs/[id]/route"));
  ({ GET: getRuns } = await import("@/app/api/evals/runs/route"));
  ({ POST: runCase } = await import("@/app/api/evals/runs/[id]/items/route"));
  ({ voiceSuite, voiceBaselineSuite } = await import("./suites/voice"));
});

const originalSecret = process.env.CRON_SECRET;
process.env.CRON_SECRET = "voice-route-test";
const originalFindUnique = prisma.evalRun.findUnique;
const originalFindMany = prisma.evalRun.findMany;
afterEach(() => {
  prisma.evalRun.findUnique = originalFindUnique;
  prisma.evalRun.findMany = originalFindMany;
});
after(() => {
  if (originalSecret === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = originalSecret;
  globals.prisma = previousPrisma;
  getKVClient().disconnect?.();
});

const request = (path: string, body?: object) => new NextRequest(`http://localhost/api/evals/${path}`, {
  headers: { Authorization: "Bearer voice-route-test", "Content-Type": "application/json" },
  ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
});
const fixture = (suite = voiceSuite) => ({
  id: suite.id, suiteId: suite.id, suiteVersion: suite.version, label: null, repeats: 1,
  caseIds: ["prayer-gap"], createdAt: new Date("2026-12-11T12:00:00Z"), estimatedUsd: 0.1,
  results: [{ id: `result-${suite.id}`, caseId: "prayer-gap", repeat: 1, passed: true, output: `${suite.id} reply`, checks: [], ratings: [], status: "done", items: null, grade: { pass: true, reason: "Example" }, raw: null, error: null, durationMs: 1 }],
});

test("run comparison requires authorization before reading results", async () => {
  prisma.evalRun.findUnique = (async () => { throw new Error("must not read"); }) as typeof originalFindUnique;
  const response = await getRun(new NextRequest("http://localhost/api/evals/runs/test"), { params: Promise.resolve({ id: "test" }) });
  assert.equal(response.status, 401);
});

test("the comparison returns both voices' exact replies and repeat numbers", async () => {
  const current = fixture();
  const baseline = fixture(voiceBaselineSuite);
  prisma.evalRun.findUnique = (async (args: any) => args.where.id === current.id ? current : baseline) as typeof originalFindUnique;
  const response = await getRun(request(`runs/${current.id}?compareTo=${baseline.id}`), { params: Promise.resolve({ id: current.id }) });
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.run.results[0].output, current.results[0].output);
  assert.equal(data.comparison.run.results[0].output, baseline.results[0].output);
  assert.equal(data.comparison.run.results[0].repeat, 1);
  assert.equal(data.comparison.cases[0].change, "same");
});

test("unrelated suite outputs cannot be compared as if they were matched cases", async () => {
  const current = fixture();
  prisma.evalRun.findUnique = (async (args: any) => args.where.id === current.id ? current : { ...fixture(), suiteId: "heartbeat" }) as typeof originalFindUnique;
  const response = await getRun(request(`runs/${current.id}?compareTo=unrelated`), { params: Promise.resolve({ id: current.id }) });
  assert.equal(response.status, 400);
});

test("the comparison picker includes both voice suites but a suite's history stays separate", async () => {
  const queries: any[] = [];
  prisma.evalRun.findMany = (async (args: any) => { queries.push(args); return []; }) as typeof originalFindMany;
  await getRuns(request(`runs?suiteId=${voiceSuite.id}&includeComparable=1`));
  await getRuns(request(`runs?suiteId=${voiceSuite.id}`));
  assert.deepEqual(queries[0].where.suiteId.in, [voiceSuite.id, voiceBaselineSuite.id]);
  assert.deepEqual(queries[1].where.suiteId.in, [voiceSuite.id]);
});

test("resuming an old prompt version is rejected before any model call or result write", async () => {
  prisma.evalRun.findUnique = (async () => ({ ...fixture(), suiteVersion: "older prompts" })) as typeof originalFindUnique;
  const response = await runCase(request("runs/old/items", { caseId: "prayer-gap", repeat: 1 }), { params: Promise.resolve({ id: "old" }) });
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /Start a new run/);
});
