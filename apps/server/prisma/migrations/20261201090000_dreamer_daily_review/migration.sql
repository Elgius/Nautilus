ALTER TABLE "dreamerPresence" ADD COLUMN "timeZone" TEXT NOT NULL DEFAULT 'UTC';
ALTER TABLE "dreamerCorrection" ADD COLUMN kind TEXT NOT NULL DEFAULT 'correct';
ALTER TABLE "dreamerCorrection" ADD CONSTRAINT "dreamerCorrection_kind_check" CHECK (kind IN ('add', 'correct', 'update'));
CREATE INDEX "agentActivityRun_dreamer_day_idx" ON "agentActivityRun" ("organizationId", "userId", "finishedAt")
  WHERE status = 'complete' AND source = 'manual';
CREATE INDEX "hubTurn_dreamer_day_idx" ON "hubTurn" ("organizationId", "userId", "createdAt") WHERE "claimToken" IS NULL;
