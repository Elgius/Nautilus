DROP TRIGGER knowledge_source_changed ON "knowledgeSource";
DROP FUNCTION knowledge_source_changed();

CREATE TABLE "agentMemory" (
  id TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  quote TEXT NOT NULL,
  "sourceTurnId" TEXT NOT NULL,
  "sourceRoomId" TEXT REFERENCES room(id) ON DELETE CASCADE,
  "sourceCompletedAt" TIMESTAMPTZ(3) NOT NULL,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "editedAt" TIMESTAMPTZ(3),
  "forgottenAt" TIMESTAMPTZ(3),
  UNIQUE ("organizationId", "userId", key)
);
CREATE INDEX "agentMemory_owner_updated_idx" ON "agentMemory" ("organizationId", "userId", "updatedAt");

CREATE TABLE "agentMemoryTurn" (
  "organizationId" TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  "turnId" TEXT NOT NULL,
  PRIMARY KEY ("organizationId", "userId", "turnId")
);

CREATE TABLE "agentMemorySettings" (
  "organizationId" TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  "userId" TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL,
  "changedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("organizationId", "userId")
);
