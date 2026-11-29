CREATE TABLE "dreamerPresence" (
  "userId" TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL,
  tabs JSONB NOT NULL,
  "offlineSince" TIMESTAMPTZ(3) NOT NULL
);

CREATE TABLE "dreamerReview" (
  "organizationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "turnKey" TEXT NOT NULL,
  PRIMARY KEY ("organizationId", "userId", "turnKey"),
  FOREIGN KEY ("organizationId", "userId") REFERENCES member("organizationId", "userId") ON DELETE CASCADE
);

CREATE TABLE "dreamerCorrection" (
  id TEXT PRIMARY KEY,
  "memoryId" TEXT NOT NULL REFERENCES "agentMemory"(id) ON DELETE CASCADE,
  "sourceTurnId" TEXT NOT NULL,
  "sourceRoomId" TEXT,
  quote TEXT NOT NULL,
  "previousText" TEXT NOT NULL,
  "previousQuote" TEXT NOT NULL,
  "previousTurnId" TEXT NOT NULL,
  "previousRoomId" TEXT,
  "previousCompletedAt" TIMESTAMPTZ(3) NOT NULL,
  "appliedAt" TIMESTAMPTZ(3) NOT NULL,
  "undoneAt" TIMESTAMPTZ(3)
);
CREATE INDEX "dreamerCorrection_memory_applied_idx" ON "dreamerCorrection" ("memoryId", "appliedAt");
