-- Idempotency key of a session written by the MCP log_session tool (issue
-- #331). Additive: a nullable column, NULL on every existing row, and a unique
-- index per user (Postgres treats NULLs as distinct, so sessions without a
-- key never collide).
ALTER TABLE "Session" ADD COLUMN "importKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Session_userId_importKey_key" ON "Session"("userId", "importKey");
