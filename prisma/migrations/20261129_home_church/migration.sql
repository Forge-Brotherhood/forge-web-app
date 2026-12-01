-- Home churches (Church, ChurchItem). Public information only: neither table has a user id.
-- CreateTable
CREATE TABLE "Church" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "website" TEXT,
    "host" TEXT,
    "placeId" TEXT,
    "city" TEXT,
    "region" TEXT,
    "country" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "sources" JSONB NOT NULL DEFAULT '{}',
    "about" JSONB NOT NULL DEFAULT '{}',
    "lastReadAt" TIMESTAMP(3),
    "lastWantedAt" TIMESTAMP(3),
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Church_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChurchItem" (
    "id" TEXT NOT NULL,
    "churchId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "startsAt" TEXT,
    "endsAt" TEXT,
    "allDay" BOOLEAN NOT NULL DEFAULT false,
    "yearAssumed" BOOLEAN NOT NULL DEFAULT false,
    "passages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "series" TEXT,
    "url" TEXT,
    "generic" BOOLEAN NOT NULL DEFAULT false,
    "fromSource" TEXT NOT NULL,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChurchItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Church_host_key" ON "Church"("host");

-- CreateIndex
CREATE UNIQUE INDEX "Church_placeId_key" ON "Church"("placeId");

-- CreateIndex
CREATE INDEX "Church_status_lastWantedAt_idx" ON "Church"("status", "lastWantedAt");

-- CreateIndex
CREATE INDEX "ChurchItem_churchId_kind_idx" ON "ChurchItem"("churchId", "kind");

-- AddForeignKey
ALTER TABLE "ChurchItem" ADD CONSTRAINT "ChurchItem_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE;
