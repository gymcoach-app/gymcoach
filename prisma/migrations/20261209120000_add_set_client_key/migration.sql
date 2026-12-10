-- Idempotency key of a set sent by the offline queue (issue #496): additive only.
-- A nullable column without a default is a metadata-only change, so existing
-- rows read NULL (no key). The unique index is on (sessionId, clientKey):
-- Postgres never treats two NULLs as equal, so every keyless set, old or new,
-- stays valid and only two sets of one session with the same key collide.
-- Nothing is backfilled or converted.
-- Rollback: DROP INDEX "Set_sessionId_clientKey_key"; ALTER TABLE "Set" DROP COLUMN "clientKey";

-- AlterTable
ALTER TABLE "Set" ADD COLUMN "clientKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Set_sessionId_clientKey_key" ON "Set"("sessionId", "clientKey");
