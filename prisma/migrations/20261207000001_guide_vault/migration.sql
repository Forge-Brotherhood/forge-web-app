-- Guide, vault workstream (heartbeat-agent-contract.md §2, §3). "scope" says which key sealed a vault
-- record; "GuideGrant" keeps the shared and push keys only wrapped by AWS KMS, while the grant lasts.

-- AlterTable
ALTER TABLE "VaultRecord" ADD COLUMN     "scope" TEXT NOT NULL DEFAULT 'device';

-- CreateTable
CREATE TABLE "GuideGrant" (
    "userId" TEXT NOT NULL,
    "wrappedSharedKey" TEXT NOT NULL,
    "wrappedPushKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GuideGrant_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "GuideGrant_expiresAt_idx" ON "GuideGrant"("expiresAt");

-- AddForeignKey
ALTER TABLE "GuideGrant" ADD CONSTRAINT "GuideGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
