-- MCP write audit retention (issue #331): additive only, one index. The
-- hourly sweep deletes every user's rows older than the age limit, so it
-- filters on createdAt alone, which neither (userId, createdAt) nor
-- (tokenId, createdAt) serves.
-- Rollback: DROP INDEX "McpWriteAudit_createdAt_idx";

-- CreateIndex
CREATE INDEX "McpWriteAudit_createdAt_idx" ON "McpWriteAudit"("createdAt");
