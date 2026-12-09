import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { ClaimedPerson, DueSend, GuideStateRow, GuideStore, RunInfo, RunKind } from "./store";

/** Shared records the person changes. One changed since their last run makes a quick pass worth a look. */
const QUICK_SIGNALS = ["note", "highlight", "journal", "reading_segment", "goal", "activity", "memory", "life_context", "preferences", "chat_session", "guide_action_status"];

/**
 * The database side of `GuideStore`, in raw SQL as the heartbeat's store is: the claims need
 * `FOR UPDATE SKIP LOCKED`, and "GuideGrant" belongs to the vault workstream. Table and column names
 * are those of migrations 20261207000001_guide_vault and 20261207000002_guide_runs.
 *
 * Only ids, times, flags, counts, codes and sealed push text pass through here.
 */

export const prismaGuideStore: GuideStore = {
  async getState(userId) {
    const rows = await prisma.$queryRaw<GuideStateRow[]>`
      SELECT "timezone", "quietStart", "quietEnd", "sendTimes", "pushEnabled", "nextRunAt", "lastRunAt" FROM "GuideState" WHERE "userId" = ${userId}`;
    return rows[0] ?? null;
  },

  async putState(userId, input, now) {
    const rows = await prisma.$queryRaw<GuideStateRow[]>`
      INSERT INTO "GuideState" ("userId", "timezone", "sendTimes", "pushEnabled", "nextRunAt", "createdAt", "updatedAt")
      VALUES (${userId}, ${input.timezone}, ${input.sendTimes}::timestamp(3)[], ${input.pushEnabled}, ${now}, ${now}, ${now})
      ON CONFLICT ("userId") DO UPDATE SET
        "timezone" = EXCLUDED."timezone", "sendTimes" = EXCLUDED."sendTimes", "pushEnabled" = EXCLUDED."pushEnabled", "updatedAt" = EXCLUDED."updatedAt"
      RETURNING "timezone", "quietStart", "quietEnd", "sendTimes", "pushEnabled", "nextRunAt", "lastRunAt"`;
    return rows[0];
  },

  async nudge(userId, at, now) {
    const count = await prisma.$executeRaw`
      UPDATE "GuideState" SET "nextQuickAt" = LEAST(COALESCE("nextQuickAt", ${at}), ${at}), "updatedAt" = ${now} WHERE "userId" = ${userId}`;
    return count > 0;
  },

  async grantExpiresAt(userId) {
    const rows = await prisma.$queryRaw<Array<{ expiresAt: Date }>>`SELECT "expiresAt" FROM "GuideGrant" WHERE "userId" = ${userId}`;
    return rows[0]?.expiresAt ?? null;
  },

  async sweepLapsedGrants(now) {
    return prisma.$executeRaw`DELETE FROM "GuideGrant" WHERE "expiresAt" <= ${now}`;
  },

  async expireLateSends(lateBefore) {
    return prisma.$executeRaw`UPDATE "GuideSend" SET "state" = 'expired' WHERE "state" = 'pending' AND "sendAt" < ${lateBefore}`;
  },

  // Marked sent in the same statement that picks them, so two overlapping crons never send one twice.
  async claimDueSends(now, notBefore, limit) {
    return prisma.$queryRaw<DueSend[]>`
      WITH picked AS MATERIALIZED (
        SELECT "id" FROM "GuideSend"
        WHERE "state" = 'pending' AND "sendAt" <= ${now} AND "sendAt" >= ${notBefore}
        ORDER BY "sendAt" ASC
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE "GuideSend" gs SET "state" = 'sent', "sentAt" = ${now}
      FROM picked WHERE gs."id" = picked."id"
      RETURNING gs."id", gs."userId", gs."sealed", gs."sendAt",
        COALESCE((SELECT st."pushEnabled" FROM "GuideState" st WHERE st."userId" = gs."userId"), false) AS "pushEnabled"`;
  },

  async markSend(id, state) {
    await prisma.$executeRaw`UPDATE "GuideSend" SET "state" = ${state}, "sentAt" = NULL WHERE "id" = ${id}`;
  },

  async claimDue(now, lockUntil, limit) {
    return prisma.$queryRaw<ClaimedPerson[]>`
      WITH picked AS MATERIALIZED (
        SELECT s."userId" FROM "GuideState" s
        JOIN "GuideGrant" g ON g."userId" = s."userId"
        WHERE (
            s."nextRunAt" <= ${now}
            OR (s."nextQuickAt" <= ${now} AND EXISTS (
              SELECT 1 FROM "VaultRecord" v
              WHERE v."userId" = s."userId" AND v."scope" = 'shared' AND v."collection" = ANY(${QUICK_SIGNALS})
                AND v."updatedAt" > COALESCE(s."lastRunAt", TIMESTAMP 'epoch')
            ))
          )
          AND (s."claimedUntil" IS NULL OR s."claimedUntil" <= ${now})
          AND g."expiresAt" > ${now}
        ORDER BY LEAST(s."nextRunAt", COALESCE(s."nextQuickAt", s."nextRunAt")) ASC
        LIMIT ${limit}
        FOR UPDATE OF s SKIP LOCKED
      )
      UPDATE "GuideState" st SET "claimedUntil" = ${lockUntil}
      FROM picked WHERE st."userId" = picked."userId"
      RETURNING st."userId", st."timezone", st."nextRunAt", st."lastRunAt", st."runsToday", st."dayKey", st."passesThisMonth", st."monthKey"`;
  },

  async openRun(userId, run) {
    const id = randomUUID();
    await prisma.$transaction([
      prisma.$executeRaw`
        INSERT INTO "GuideRun" ("id", "userId", "tier", "kind", "status", "startedAt")
        VALUES (${id}, ${userId}, ${run.tier}, ${run.kind}, 'queued', ${run.now})`,
      prisma.$executeRaw`
        UPDATE "GuideState" SET "lastRunAt" = ${run.now}, "nextRunAt" = ${run.nextRunAt}, "nextQuickAt" = ${run.nextQuickAt}, "dayKey" = ${run.dayKey}, "runsToday" = ${run.runsToday}, "updatedAt" = ${run.now}
        WHERE "userId" = ${userId}`,
    ]);
    return id;
  },

  async endStaleRuns(startedBefore, now) {
    const rows = await prisma.$queryRaw<Array<{ n: number }>>`
      WITH stale AS (
        UPDATE "GuideRun" SET "status" = 'failed', "error" = COALESCE("error", 'stale'), "finishedAt" = ${now}
        WHERE "status" IN ('queued', 'running') AND "startedAt" < ${startedBefore}
        RETURNING "userId"
      ), released AS (
        UPDATE "GuideState" s SET "claimedUntil" = NULL, "updatedAt" = ${now}
        WHERE s."userId" IN (SELECT "userId" FROM stale)
        RETURNING 1
      )
      SELECT (SELECT COUNT(*) FROM stale)::int AS "n"`;
    return rows[0]?.n ?? 0;
  },

  async release(userId, nextRunAt, now) {
    await prisma.$executeRaw`UPDATE "GuideState" SET "nextRunAt" = ${nextRunAt}, "nextQuickAt" = NULL, "claimedUntil" = NULL, "updatedAt" = ${now} WHERE "userId" = ${userId}`;
  },

  async loadRun(runId) {
    const rows = await prisma.$queryRaw<RunInfo[]>`
      SELECT r."userId", r."tier", r."kind", r."status", s."timezone", s."quietStart", s."quietEnd", s."sendTimes"
      FROM "GuideRun" r JOIN "GuideState" s ON s."userId" = r."userId" WHERE r."id" = ${runId}`;
    return rows[0] ?? null;
  },

  async markRunning(runId) {
    const rows = await prisma.$queryRaw<Array<{ kind: RunKind }>>`
      UPDATE "GuideRun" SET "status" = 'running' WHERE "id" = ${runId} AND "status" = 'queued' RETURNING "kind"`;
    return rows[0]?.kind ?? null;
  },

  async addCounts(runId, c, step) {
    // Counts only: the same numbers, kept per step so the heartbeat and the actions step can be priced apart.
    const stepCounts = JSON.stringify(c);
    await prisma.$executeRaw`
      UPDATE "GuideRun" SET
        "entriesNew" = "entriesNew" + ${c.entriesNew}, "filesWritten" = "filesWritten" + ${c.filesWritten}, "searches" = "searches" + ${c.searches},
        "actionsSaved" = "actionsSaved" + ${c.actionsSaved}, "actionsRefused" = "actionsRefused" + ${c.actionsRefused},
        "inputTokens" = "inputTokens" + ${c.inputTokens}, "outputTokens" = "outputTokens" + ${c.outputTokens},
        "cachedTokens" = "cachedTokens" + ${c.cachedTokens}, "reasoningTokens" = "reasoningTokens" + ${c.reasoningTokens},
        "costCents" = "costCents" + ${c.costCents},
        "steps" = COALESCE("steps", '{}'::jsonb) || jsonb_build_object(${step}::text, ${stepCounts}::jsonb)
      WHERE "id" = ${runId}`;
  },

  async countPass(userId, monthKey) {
    await prisma.$executeRaw`
      UPDATE "GuideState" SET
        "passesThisMonth" = CASE WHEN "monthKey" = ${monthKey} THEN "passesThisMonth" + 1 ELSE 1 END, "monthKey" = ${monthKey}
      WHERE "userId" = ${userId}`;
  },

  async createSends(userId, sends) {
    await prisma.$transaction(
      sends.map(
        (s) => prisma.$executeRaw`
          INSERT INTO "GuideSend" ("id", "userId", "actionId", "sendAt", "sealed", "state")
          VALUES (${randomUUID()}, ${userId}, ${s.actionId}, ${s.sendAt}, ${s.sealed}, 'pending')`
      )
    );
  },

  async endRun(runId, status, error, now) {
    await prisma.$executeRaw`
      UPDATE "GuideRun" SET
        "status" = CASE WHEN "status" = 'failed' THEN 'failed' ELSE ${status} END,
        "error" = COALESCE("error", ${error}),
        "finishedAt" = COALESCE("finishedAt", ${now})
      WHERE "id" = ${runId}`;
  },
};
