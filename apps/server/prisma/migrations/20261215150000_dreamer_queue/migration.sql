-- AlterTable
ALTER TABLE "hubTurn" ADD COLUMN     "dreamerEligible" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "agentActivityRun" ADD COLUMN     "dreamerEligible" BOOLEAN NOT NULL DEFAULT false;

-- Imports, incomplete replies and clarifications cannot be distinguished by
-- reply text. Only trust prior server receipts or the legacy alarm importer.
WITH receipts AS (
  SELECT "organizationId", "userId", "turnId" AS key FROM "agentMemoryTurn"
  UNION ALL SELECT "organizationId", "userId", "turnKey" FROM "dreamerReview"
)
UPDATE "hubTurn" t SET "dreamerEligible" = true FROM receipts r
WHERE (t."organizationId", t."userId") = (r."organizationId", r."userId")
  AND r.key = '[null,' || to_json(t.id)::text || ']';

WITH receipts AS (
  SELECT "organizationId", "userId", "turnId" AS key FROM "agentMemoryTurn"
  UNION ALL SELECT "organizationId", "userId", "turnKey" FROM "dreamerReview"
)
UPDATE "agentActivityRun" t SET "dreamerEligible" = true FROM receipts r
WHERE (t."organizationId", t."userId") = (r."organizationId", r."userId")
  AND r.key = '[' || to_json(t."roomId")::text || ',' || to_json(t.id)::text || ']';

-- AlterTable
ALTER TABLE "dreamerCorrection" ADD COLUMN     "runId" UUID;

-- CreateTable
CREATE TABLE "dreamerSettings" (
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "idleMinutes" INTEGER NOT NULL DEFAULT 15,
    "offlineMinutes" INTEGER NOT NULL DEFAULT 5,
    "maxWaitHours" INTEGER NOT NULL DEFAULT 24,

    CONSTRAINT "dreamerSettings_pkey" PRIMARY KEY ("organizationId","userId")
);

-- CreateTable
CREATE TABLE "dreamerJob" (
    "id" UUID NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "turnKey" TEXT NOT NULL,
    "roomId" TEXT,
    "turnId" TEXT NOT NULL,
    "sourceAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "trigger" TEXT NOT NULL DEFAULT 'auto',
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "nextAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMPTZ(3),
    "leaseId" UUID,
    "offset" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "dreamerJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dreamerRun" (
    "id" UUID NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'processing',
    "startedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseUntil" TIMESTAMPTZ(3) NOT NULL,
    "finishedAt" TIMESTAMPTZ(3),
    "queueMs" BIGINT NOT NULL,
    "modelMs" INTEGER,
    "tokens" INTEGER,
    "error" TEXT,
    "outcomes" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "dreamerRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dreamerAttempt" (
    "runId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL DEFAULT 'processing',

    CONSTRAINT "dreamerAttempt_pkey" PRIMARY KEY ("runId","jobId")
);

-- CreateIndex
CREATE INDEX "dreamerJob_state_nextAt_idx" ON "dreamerJob"("state", "nextAt");

-- CreateIndex
CREATE INDEX "dreamerJob_userId_state_nextAt_idx" ON "dreamerJob"("userId", "state", "nextAt");

-- CreateIndex
CREATE INDEX "dreamerJob_leaseId_idx" ON "dreamerJob"("leaseId");

-- CreateIndex
CREATE UNIQUE INDEX "dreamerJob_organizationId_userId_turnKey_key" ON "dreamerJob"("organizationId", "userId", "turnKey");

-- CreateIndex
CREATE INDEX "dreamerRun_organizationId_userId_startedAt_idx" ON "dreamerRun"("organizationId", "userId", "startedAt");

-- CreateIndex
CREATE INDEX "dreamerRun_state_leaseUntil_idx" ON "dreamerRun"("state", "leaseUntil");

-- CreateIndex
CREATE INDEX "dreamerAttempt_jobId_idx" ON "dreamerAttempt"("jobId");

-- AddForeignKey
ALTER TABLE "dreamerCorrection" ADD CONSTRAINT "dreamerCorrection_runId_fkey" FOREIGN KEY ("runId") REFERENCES "dreamerRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dreamerSettings" ADD CONSTRAINT "dreamerSettings_organizationId_userId_fkey" FOREIGN KEY ("organizationId", "userId") REFERENCES "member"("organizationId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dreamerJob" ADD CONSTRAINT "dreamerJob_organizationId_userId_fkey" FOREIGN KEY ("organizationId", "userId") REFERENCES "member"("organizationId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dreamerRun" ADD CONSTRAINT "dreamerRun_organizationId_userId_fkey" FOREIGN KEY ("organizationId", "userId") REFERENCES "member"("organizationId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dreamerAttempt" ADD CONSTRAINT "dreamerAttempt_runId_fkey" FOREIGN KEY ("runId") REFERENCES "dreamerRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dreamerAttempt" ADD CONSTRAINT "dreamerAttempt_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "dreamerJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One account can only run one consolidation, even across workspaces.
CREATE UNIQUE INDEX dreamer_running_user ON "dreamerRun" ("userId") WHERE state = 'processing';

-- Use the same eligibility rules for transactional handoff and missed work.
-- Preserve the existing JSON.stringify([roomId, turnId]) receipt format.
CREATE VIEW "dreamerCandidates" AS
SELECT t.*, coalesce(to_json(t."roomId")::text, 'null') || ',' || to_json(t."turnId")::text AS "keyParts"
FROM (
  SELECT "organizationId", "userId", "roomId", id AS "turnId", "finishedAt" AT TIME ZONE 'UTC' AS "sourceAt"
  FROM "agentActivityRun" WHERE "dreamerEligible" AND status='complete' AND source='manual'
    AND btrim(reply) <> '' AND "finishedAt" IS NOT NULL
  UNION ALL
  SELECT "organizationId", "userId", NULL::text, id::text, "createdAt" AT TIME ZONE 'UTC'
  FROM "hubTurn" WHERE "dreamerEligible" AND "claimToken" IS NULL AND btrim(reply) <> ''
) t JOIN member m USING ("organizationId", "userId")
LEFT JOIN "agentMemorySettings" s USING ("organizationId", "userId")
WHERE (s.enabled IS NULL OR (s.enabled AND s."changedAt" <= t."sourceAt"))
AND (t."roomId" IS NULL OR EXISTS (SELECT 1 FROM "roomMember" r WHERE r."organizationMemberId"=m.id
  AND r."organizationId"=m."organizationId" AND r."roomId"=t."roomId"));

CREATE VIEW "dreamerUnreviewed" AS
SELECT c."organizationId", c."userId", c."roomId", c."turnId", c."sourceAt", '[' || c."keyParts" || ']' AS "turnKey"
FROM "dreamerCandidates" c
WHERE NOT EXISTS (SELECT 1 FROM "dreamerReview" r WHERE r."organizationId"=c."organizationId"
  AND r."userId"=c."userId" AND r."turnKey"='[' || c."keyParts" || ']');

CREATE VIEW "dreamerMissing" AS
SELECT c.* FROM "dreamerUnreviewed" c
WHERE NOT EXISTS (SELECT 1 FROM "dreamerJob" j WHERE j."organizationId"=c."organizationId"
  AND j."userId"=c."userId" AND j."turnKey"=c."turnKey");

CREATE FUNCTION dreamer_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "dreamerJob" (id, "organizationId", "userId", "roomId", "turnId", "sourceAt", "turnKey")
  SELECT gen_random_uuid(), c.* FROM "dreamerMissing" c
  WHERE c."userId"=NEW."userId" AND c."organizationId"=NEW."organizationId" AND c."turnId"=NEW.id::text
    AND c."roomId" IS NOT DISTINCT FROM (to_jsonb(NEW)->>'roomId')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER dreamer_room AFTER INSERT OR UPDATE ON "agentActivityRun"
  FOR EACH ROW WHEN (NEW.status='complete' AND NEW.source='manual' AND NEW."dreamerEligible") EXECUTE FUNCTION dreamer_enqueue();
CREATE TRIGGER dreamer_hub AFTER INSERT OR UPDATE OF "claimToken",reply,"dreamerEligible" ON "hubTurn"
  FOR EACH ROW WHEN (NEW."claimToken" IS NULL AND NEW."dreamerEligible") EXECUTE FUNCTION dreamer_enqueue();
