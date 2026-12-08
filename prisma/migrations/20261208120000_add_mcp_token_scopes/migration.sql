-- Per-domain write scopes for MCP access tokens (issue #331): additive only.
-- "scopes" replaces the single "canWrite" boolean as the authority for MCP
-- write tools. The column is NOT NULL with a constant empty default, so adding
-- it is a metadata-only change, every existing row starts with no scope, and
-- an insert that does not name the column (the previous version) gets none.
--
-- Backfill: a token with canWrite = true gets exactly the three scopes that
-- cover the write tools the boolean allowed (program authoring, gym inventory
-- and equipment history, user properties). It never gets 'sessions:write', and
-- a token with canWrite = false keeps the empty set, so no token gains or
-- loses anything. The scope strings are the ones in lib/mcp/scopes.ts
-- (MCP_LEGACY_WRITE_SCOPES); lib/mcp/scopes.test.ts pins the two together and
-- tests/integration/mcp-token-scopes-api.test.ts runs the UPDATE on Postgres.
--
-- "canWrite" is not dropped. The application no longer reads it but keeps
-- writing it (true only when the token holds all three scopes above), so the
-- previous version can be redeployed against this schema without any token
-- gaining access. A token the previous version creates during such a rollback
-- has the flag but no scope: once this version runs again it is read-only,
-- and stays so until it is recreated.
-- Rollback: ALTER TABLE "McpAccessToken" DROP COLUMN "scopes";

-- AlterTable
ALTER TABLE "McpAccessToken" ADD COLUMN     "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill
UPDATE "McpAccessToken"
SET "scopes" = ARRAY['programs:write', 'equipment:write', 'profile:write']::TEXT[]
WHERE "canWrite" = true;
