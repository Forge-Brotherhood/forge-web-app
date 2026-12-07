-- Guide evals (heartbeat-agent-plan.md §10). NOT APPLIED to any database yet.
--
-- Eval results are synthetic cases only, so items, ratings and comments are stored readable.

-- AlterTable
ALTER TABLE "EvalResult" ADD COLUMN "items" JSONB,
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'done';

-- CreateTable
CREATE TABLE "EvalRating" (
    "id" TEXT NOT NULL,
    "resultId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "itemKey" TEXT,
    "score" INTEGER,
    "text" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvalRating_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "EvalRating_resultId_idx" ON "EvalRating"("resultId");

-- AddForeignKey
ALTER TABLE "EvalRating" ADD CONSTRAINT "EvalRating_resultId_fkey" FOREIGN KEY ("resultId") REFERENCES "EvalResult"("id") ON DELETE CASCADE ON UPDATE CASCADE;
