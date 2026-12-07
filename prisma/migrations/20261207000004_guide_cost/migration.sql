-- Guide agent run cost (heartbeat-agent-plan.md §7). NOT APPLIED to any database yet.
--
-- Counts and cents only. "steps" holds the same counts for each step, by step name; never content.

-- AlterTable
ALTER TABLE "GuideRun" ADD COLUMN "cachedTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "reasoningTokens" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "costCents" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN "steps" JSONB;
