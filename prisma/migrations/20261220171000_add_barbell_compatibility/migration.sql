-- Existing shared plate and bar lists are left intact.
ALTER TABLE "Gym" ADD COLUMN "barbellCompatibility" JSONB;
