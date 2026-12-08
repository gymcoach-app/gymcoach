import { z } from 'zod';
import {
  MACHINE_INCLINE_PCT_MAX,
  MACHINE_INCLINE_PCT_MIN,
  roundInclinePct,
} from '@/lib/cardio-machine';

// The incline of a cardio machine as every writer takes it (issue #558,
// slice 3): a number of percent within the bounds, stored to one decimal.
// One rule for the four inputs (the cardio target of a programmed exercise,
// a logged set, the edit of a logged set, the backup import), so what is
// stored is always what the fields show and read back: a client that sends
// 2.25 stores 2.3, and saving a row again never changes it. Not coerced: a
// JSON null stays null (the callers add .nullable()) and is never read as a
// flat belt.
export const machineInclinePctSchema = z
  .number()
  .min(MACHINE_INCLINE_PCT_MIN)
  .max(MACHINE_INCLINE_PCT_MAX)
  .transform(roundInclinePct);
