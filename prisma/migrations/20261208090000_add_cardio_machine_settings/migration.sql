-- Machine settings of a cardio exercise (issue #558, slice 3): additive only.
-- The speed, incline and resistance level a cardio machine is set to, as a
-- plan on a programmed exercise and as what was done on a logged set.
-- Nullable columns without a default are a metadata-only change, so existing
-- rows read NULL (no machine setting) and no reader of the other columns
-- changes. Nothing is backfilled or converted.
-- Rollback: ALTER TABLE "ProgramExercise" DROP COLUMN "targetSpeedKmh", DROP COLUMN "targetInclinePct", DROP COLUMN "targetResistanceLevel"; ALTER TABLE "Set" DROP COLUMN "speedKmh", DROP COLUMN "inclinePct", DROP COLUMN "resistanceLevel";

-- AlterTable
ALTER TABLE "ProgramExercise" ADD COLUMN "targetSpeedKmh" DOUBLE PRECISION;
ALTER TABLE "ProgramExercise" ADD COLUMN "targetInclinePct" DOUBLE PRECISION;
ALTER TABLE "ProgramExercise" ADD COLUMN "targetResistanceLevel" INTEGER;

-- AlterTable
ALTER TABLE "Set" ADD COLUMN "speedKmh" DOUBLE PRECISION;
ALTER TABLE "Set" ADD COLUMN "inclinePct" DOUBLE PRECISION;
ALTER TABLE "Set" ADD COLUMN "resistanceLevel" INTEGER;
