-- Guide agent runs (heartbeat-agent-contract.md §7, §10). NOT APPLIED to any database yet.
--
-- None of these tables holds readable content about a person. "GuideSend"."sealed" is AES-256-GCM
-- under the person's push key, which the server holds only wrapped (GuideGrant); the cron sends it
-- without opening it. The rest is ids, times, flags, counts and codes. Every table cascades with the user.

-- CreateTable
CREATE TABLE "GuideState" (
    "userId" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "quietStart" TEXT NOT NULL DEFAULT '21:30',
    "quietEnd" TEXT NOT NULL DEFAULT '07:00',
    "sendTimes" TIMESTAMP(3)[] DEFAULT ARRAY[]::TIMESTAMP(3)[],
    "pushEnabled" BOOLEAN NOT NULL DEFAULT false,
    "nextRunAt" TIMESTAMP(3) NOT NULL,
    "lastRunAt" TIMESTAMP(3),
    "claimedUntil" TIMESTAMP(3),
    "passesThisMonth" INTEGER NOT NULL DEFAULT 0,
    "monthKey" TEXT,
    "runsToday" INTEGER NOT NULL DEFAULT 0,
    "dayKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuideState_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "GuideRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "entriesNew" INTEGER NOT NULL DEFAULT 0,
    "filesWritten" INTEGER NOT NULL DEFAULT 0,
    "searches" INTEGER NOT NULL DEFAULT 0,
    "actionsSaved" INTEGER NOT NULL DEFAULT 0,
    "actionsRefused" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,

    CONSTRAINT "GuideRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuideSend" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "sendAt" TIMESTAMP(3) NOT NULL,
    "sealed" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "state" TEXT NOT NULL DEFAULT 'pending',

    CONSTRAINT "GuideSend_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GuideState_nextRunAt_idx" ON "GuideState"("nextRunAt");

-- CreateIndex
CREATE INDEX "GuideRun_userId_startedAt_idx" ON "GuideRun"("userId", "startedAt");

-- CreateIndex
CREATE INDEX "GuideRun_status_startedAt_idx" ON "GuideRun"("status", "startedAt");

-- CreateIndex
CREATE INDEX "GuideSend_state_sendAt_idx" ON "GuideSend"("state", "sendAt");

-- CreateIndex
CREATE INDEX "GuideSend_userId_idx" ON "GuideSend"("userId");

-- AddForeignKey
ALTER TABLE "GuideState" ADD CONSTRAINT "GuideState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuideRun" ADD CONSTRAINT "GuideRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuideSend" ADD CONSTRAINT "GuideSend_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
