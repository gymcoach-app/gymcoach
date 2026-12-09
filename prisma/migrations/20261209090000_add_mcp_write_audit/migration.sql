-- MCP write audit log (issue #331): additive only, a new enum and a new table.
-- One row per call of an MCP write tool, including refusals and failures.
-- tokenId is a plain scalar, not a foreign key, so a row outlives a revoked
-- token; the owning user is the one real foreign key, so rows go away with the
-- account. Arguments are stored as a SHA-256 hash and a size-capped summary.
-- Rollback: DROP TABLE "McpWriteAudit"; DROP TYPE "McpWriteOutcome";

-- CreateEnum
CREATE TYPE "McpWriteOutcome" AS ENUM ('OK', 'REFUSED', 'ERROR');

-- CreateTable
CREATE TABLE "McpWriteAudit" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "outcome" "McpWriteOutcome" NOT NULL,
    "errorCode" TEXT,
    "argsHash" TEXT NOT NULL,
    "argsSummary" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "McpWriteAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "McpWriteAudit_userId_createdAt_idx" ON "McpWriteAudit"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "McpWriteAudit_tokenId_createdAt_idx" ON "McpWriteAudit"("tokenId", "createdAt");

-- AddForeignKey
ALTER TABLE "McpWriteAudit" ADD CONSTRAINT "McpWriteAudit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
