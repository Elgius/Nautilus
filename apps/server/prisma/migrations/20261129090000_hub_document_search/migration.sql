ALTER TABLE "hubTurn"
  ADD COLUMN "documentIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "citations" JSONB;

CREATE TABLE "hubDocumentIndex" (
  "documentId" TEXT PRIMARY KEY REFERENCES "document"(id) ON DELETE CASCADE,
  "versionId" TEXT NOT NULL,
  "ready" BOOLEAN NOT NULL DEFAULT false,
  "retryAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "hubDocumentPassage" (
  "documentId" TEXT NOT NULL REFERENCES "hubDocumentIndex"("documentId") ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  locator TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY ("documentId", ordinal)
);

CREATE INDEX "hubDocumentPassage_search_idx"
  ON "hubDocumentPassage" USING GIN (to_tsvector('simple', body));
