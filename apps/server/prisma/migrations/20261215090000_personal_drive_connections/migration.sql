BEGIN;
CREATE TABLE "drive_connection" (
    "id" TEXT PRIMARY KEY,
    "userId" TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "googleUserId" TEXT,
    "email" TEXT,
    "displayName" TEXT,
    "refreshToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "drive_connection_userId_googleUserId_key"
    ON "drive_connection"("userId", "googleUserId");

-- Move only personal Drive grants. The per-user encryption key remains unchanged.
WITH legacy AS (
    DELETE FROM "account"
    WHERE "providerId" = 'google-drive' AND "accountId" = "userId" AND "refreshToken" IS NOT NULL
    RETURNING "id", "userId", "refreshToken", "createdAt", "updatedAt"
)
INSERT INTO "drive_connection" ("id", "userId", "refreshToken", "createdAt", "updatedAt")
SELECT * FROM legacy;
COMMIT;
