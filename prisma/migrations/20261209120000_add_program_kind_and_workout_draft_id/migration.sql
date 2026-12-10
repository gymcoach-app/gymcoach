-- Plan today follow-ups (issue #611): additive only, a new enum, a defaulted
-- column on Program and a nullable column on Workout with a unique index.
-- Program.kind marks the one program "Plan today for me" saves its sessions
-- in, so the app stops finding it by its English name. Every existing program
-- stays STANDARD. Workout.draftId makes the Start step idempotent: NULL values
-- never collide in a Postgres unique index, so existing workouts are untouched.
-- Rollback: DROP INDEX "Workout_programId_draftId_key";
--   ALTER TABLE "Workout" DROP COLUMN "draftId";
--   ALTER TABLE "Program" DROP COLUMN "kind"; DROP TYPE "ProgramKind";

-- CreateEnum
CREATE TYPE "ProgramKind" AS ENUM ('STANDARD', 'GENERATED_SESSIONS');

-- AlterTable
ALTER TABLE "Program" ADD COLUMN "kind" "ProgramKind" NOT NULL DEFAULT 'STANDARD';

-- AlterTable
ALTER TABLE "Workout" ADD COLUMN "draftId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Workout_programId_draftId_key" ON "Workout"("programId", "draftId");
