-- Guide quick passes: the actions step alone, every three hours in the person's day when something
-- of theirs is new, and soon after they answer. A time only; nothing about content.

-- AlterTable
ALTER TABLE "GuideState" ADD COLUMN "nextQuickAt" TIMESTAMP(3);
