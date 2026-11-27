ALTER TABLE "hubTurn" ADD COLUMN "unread" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "hubTurn_organizationId_userId_unread_idx" ON "hubTurn"("organizationId", "userId", "unread");
