-- Guide: town workstream (heartbeat-agent-contract.md §12). Public information only: no table has a user id.

-- AlterTable
ALTER TABLE "Church" ADD COLUMN     "townId" TEXT;

-- CreateTable
CREATE TABLE "Town" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "region" TEXT NOT NULL DEFAULT '',
    "country" TEXT NOT NULL,
    "lastGatheredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Town_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TownItem" (
    "id" TEXT NOT NULL,
    "townId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "whenText" TEXT NOT NULL DEFAULT '',
    "startsAt" TEXT,
    "endsAt" TEXT,
    "place" TEXT NOT NULL DEFAULT '',
    "what" TEXT NOT NULL DEFAULT '',
    "cost" TEXT NOT NULL DEFAULT '',
    "ahead" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL,
    "foundAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TownItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TownSetItem" (
    "id" TEXT NOT NULL,
    "townId" TEXT NOT NULL,
    "weekKey" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "action" JSONB NOT NULL,
    "sourceItemIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TownSetItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TownRun" (
    "id" TEXT NOT NULL,
    "townId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "searches" INTEGER NOT NULL DEFAULT 0,
    "modelCalls" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costCents" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "itemsFound" INTEGER NOT NULL DEFAULT 0,
    "itemsKept" INTEGER NOT NULL DEFAULT 0,
    "setItems" INTEGER NOT NULL DEFAULT 0,
    "setRefused" INTEGER NOT NULL DEFAULT 0,
    "errors" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "TownRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Church_townId_idx" ON "Church"("townId");

-- CreateIndex
CREATE UNIQUE INDEX "Town_key_key" ON "Town"("key");

-- CreateIndex
CREATE INDEX "TownItem_townId_kind_idx" ON "TownItem"("townId", "kind");

-- CreateIndex
CREATE INDEX "TownItem_expiresAt_idx" ON "TownItem"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TownSetItem_townId_weekKey_position_key" ON "TownSetItem"("townId", "weekKey", "position");

-- CreateIndex
CREATE INDEX "TownRun_townId_startedAt_idx" ON "TownRun"("townId", "startedAt");

-- CreateIndex
CREATE INDEX "TownRun_status_idx" ON "TownRun"("status");

-- At most one running run per town.
CREATE UNIQUE INDEX "TownRun_one_running_key" ON "TownRun"("townId") WHERE "status" = 'running';

-- AddForeignKey
ALTER TABLE "Church" ADD CONSTRAINT "Church_townId_fkey" FOREIGN KEY ("townId") REFERENCES "Town"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TownItem" ADD CONSTRAINT "TownItem_townId_fkey" FOREIGN KEY ("townId") REFERENCES "Town"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TownSetItem" ADD CONSTRAINT "TownSetItem_townId_fkey" FOREIGN KEY ("townId") REFERENCES "Town"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TownRun" ADD CONSTRAINT "TownRun_townId_fkey" FOREIGN KEY ("townId") REFERENCES "Town"("id") ON DELETE CASCADE ON UPDATE CASCADE;
