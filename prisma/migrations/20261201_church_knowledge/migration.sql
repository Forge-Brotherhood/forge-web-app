-- Church knowledge (church-knowledge-phase1-plan.md §4). Public information only: no table has a user id.
-- pgvector, for the search chunks' embeddings.
CREATE EXTENSION IF NOT EXISTS vector;

-- AlterTable
ALTER TABLE "Church" ADD COLUMN     "coverage" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "knowledgeReadAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ChurchSource" (
    "id" TEXT NOT NULL,
    "churchId" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "part" INTEGER NOT NULL DEFAULT 1,
    "kind" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "of" TEXT,
    "entryOf" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL,
    "textHash" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "notes" TEXT,
    "notesHash" TEXT,

    CONSTRAINT "ChurchSource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChurchPage" (
    "id" TEXT NOT NULL,
    "churchId" TEXT NOT NULL,
    "file" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "markdown" TEXT NOT NULL,
    "ends" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "sourceIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "check" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChurchPage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChurchPageChunk" (
    "id" TEXT NOT NULL,
    "pageId" TEXT NOT NULL,
    "ord" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "embedding" vector(1536),

    CONSTRAINT "ChurchPageChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChurchKnowledgeRun" (
    "id" TEXT NOT NULL,
    "churchId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "layer" TEXT,
    "status" TEXT NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "requests" INTEGER NOT NULL DEFAULT 0,
    "renders" INTEGER NOT NULL DEFAULT 0,
    "modelCalls" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costCents" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "cursor" JSONB NOT NULL DEFAULT '{}',
    "errors" TEXT[] DEFAULT ARRAY[]::TEXT[],

    CONSTRAINT "ChurchKnowledgeRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChurchSource_churchId_ref_key" ON "ChurchSource"("churchId", "ref");

-- CreateIndex
CREATE UNIQUE INDEX "ChurchSource_churchId_url_part_key" ON "ChurchSource"("churchId", "url", "part");

-- CreateIndex
CREATE UNIQUE INDEX "ChurchPage_churchId_file_key" ON "ChurchPage"("churchId", "file");

-- CreateIndex
CREATE UNIQUE INDEX "ChurchPageChunk_pageId_ord_key" ON "ChurchPageChunk"("pageId", "ord");

-- CreateIndex
CREATE INDEX "ChurchKnowledgeRun_churchId_startedAt_idx" ON "ChurchKnowledgeRun"("churchId", "startedAt");

-- CreateIndex
CREATE INDEX "ChurchKnowledgeRun_status_idx" ON "ChurchKnowledgeRun"("status");

-- Not in the Prisma schema (it cannot express them): one running run per church, and the chunks'
-- nearest-neighbour index (cosine distance).
CREATE UNIQUE INDEX "ChurchKnowledgeRun_one_running_key" ON "ChurchKnowledgeRun"("churchId") WHERE "status" = 'running';
CREATE INDEX "ChurchPageChunk_embedding_idx" ON "ChurchPageChunk" USING hnsw ("embedding" vector_cosine_ops);

-- AddForeignKey
ALTER TABLE "ChurchSource" ADD CONSTRAINT "ChurchSource_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChurchPage" ADD CONSTRAINT "ChurchPage_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChurchPageChunk" ADD CONSTRAINT "ChurchPageChunk_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "ChurchPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChurchKnowledgeRun" ADD CONSTRAINT "ChurchKnowledgeRun_churchId_fkey" FOREIGN KEY ("churchId") REFERENCES "Church"("id") ON DELETE CASCADE ON UPDATE CASCADE;
