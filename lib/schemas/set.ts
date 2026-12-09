import { z } from 'zod';
import type { ExerciseCategory } from '@/lib/prisma-client';
import {
  AVG_HR_MAX,
  AVG_HR_MIN,
  MAX_DISTANCE_M,
  MAX_DURATION_SEC,
  MAX_HR_MAX,
  MAX_HR_MIN,
} from '@/lib/cardio';
import { MAX_EXERCISE_BLOCK } from '@/lib/exercise-blocks';
import {
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  MACHINE_SPEED_KMH_MAX,
} from '@/lib/cardio-machine';
import { machineInclinePctSchema } from '@/lib/schemas/cardio-machine';

export const setInputSchema = z.object({
  exerciseId: z.string().min(1),
  gymEquipmentId: z.string().min(1).nullable().optional(),
  setNumber: z.coerce.number().int().min(1).max(50),
  weight: z.coerce.number().min(0).max(500),
  reps: z.coerce.number().int().min(0).max(100),
  rir: z.union([z.coerce.number().int().min(0).max(5), z.null()]).optional().nullable(),
  // Cardio fields (issue #133): only valid on CARDIO exercises - the API
  // enforces that with validateSetForCategory below, since the category lives
  // on the exercise row, not in the payload. Bounds: 1 second to 24 hours,
  // 0 to 1000 km.
  durationSec: z
    .union([z.coerce.number().int().min(1).max(MAX_DURATION_SEC), z.null()])
    .optional()
    .nullable(),
  distanceM: z
    .union([z.coerce.number().min(0).max(MAX_DISTANCE_M), z.null()])
    .optional()
    .nullable(),
  // Average heart rate in bpm (issue #152): cardio-only like the fields
  // above, mainly written by the TCX import. 40..250 when present.
  avgHr: z
    .union([z.coerce.number().int().min(AVG_HR_MIN).max(AVG_HR_MAX), z.null()])
    .optional()
    .nullable(),
  // Maximum (peak) heart rate in bpm (issue #203): cardio-only like avgHr,
  // mainly written by the TCX import. 40..250 when present.
  maxHr: z
    .union([z.coerce.number().int().min(MAX_HR_MIN).max(MAX_HR_MAX), z.null()])
    .optional()
    .nullable(),
  // Machine settings (issue #558, slice 3): what the console of the cardio
  // machine was set to. Speed in km/h, incline in percent (negative for a
  // decline), resistance level. Cardio-only like the fields above. Not
  // coerced, so a JSON null stays null and never reads as an incline of 0.
  // The incline is stored to one decimal (machineInclinePctSchema).
  speedKmh: z.number().positive().max(MACHINE_SPEED_KMH_MAX).nullable().optional(),
  inclinePct: machineInclinePctSchema.nullable().optional(),
  resistanceLevel: z
    .number()
    .int()
    .min(MACHINE_RESISTANCE_MIN)
    .max(MACHINE_RESISTANCE_MAX)
    .nullable()
    .optional(),
  notes: z.string().trim().max(500).optional().nullable(),
  isWarmup: z.boolean().optional().default(false),
  isDropSet: z.boolean().optional().default(false),
  // Block of a deliberately repeated exercise (issue #429): which occurrence
  // of the exercise in the session's workout this set was logged against.
  // Not coerced, so a JSON null stays null. The route normalizes it against
  // the workout (lib/exercise-blocks.ts).
  block: z.number().int().min(0).max(MAX_EXERCISE_BLOCK).nullable().optional(),
});

export type SetInput = z.infer<typeof setInputSchema>;

export const setUpdateSchema = setInputSchema.pick({
  weight: true,
  reps: true,
}).extend({
  rir: z.union([z.null(), z.coerce.number().int().min(0).max(5)]),
});

export type SetUpdateInput = z.infer<typeof setUpdateSchema>;

// Editing a finished session (issue #389). The live logger and its offline
// queue keep being refused once a session is finished: only a request that
// says `amend: true` may add to or change a finished session, so a set queued
// offline never slips into a session that was closed in the meantime.
const amendFlag = z.literal(true).optional();

// POST /api/sessions/[id]/sets.
export const setCreateSchema = setInputSchema.extend({ amend: amendFlag });

// PATCH /api/sets/[id] on a strength set. The set type is only applied to a
// finished session; the live table sends none.
export const strengthSetPatchSchema = setUpdateSchema.extend({
  isWarmup: z.boolean().optional(),
  isDropSet: z.boolean().optional(),
  amend: amendFlag,
});

// PATCH /api/sets/[id] on a cardio set of a finished session: the fields a
// cardio set is logged with, under the bounds of setInputSchema. The machine
// settings (slice 3) are the exception to "absent clears": absent leaves the
// stored value as it is and null clears it, so a client that does not know
// them never wipes them.
export const cardioSetPatchSchema = setInputSchema
  .pick({
    distanceM: true,
    avgHr: true,
    maxHr: true,
    speedKmh: true,
    inclinePct: true,
    resistanceLevel: true,
  })
  .extend({
    durationSec: z.coerce.number().int().min(1).max(MAX_DURATION_SEC),
    isWarmup: z.boolean().optional(),
    amend: amendFlag,
  });

// A body with a weight and reps is a strength edit; one without is read as a
// cardio edit. The route then checks the shape against the exercise.
export const setPatchSchema = z.union([strengthSetPatchSchema, cardioSetPatchSchema]);

export type SetPatchInput = z.infer<typeof setPatchSchema>;

// Cross-field rule the schema alone cannot express: duration/distance are
// accepted only on CARDIO exercises (so strength data stays clean), and a
// cardio set requires a duration. Returns an error message or null when valid.
export function validateSetForCategory(
  category: ExerciseCategory,
  data: Pick<SetInput, 'durationSec' | 'distanceM' | 'avgHr' | 'maxHr'> &
    Partial<Pick<SetInput, 'speedKmh' | 'inclinePct' | 'resistanceLevel'>>,
): string | null {
  if (category === 'CARDIO') {
    if (data.durationSec == null) {
      return 'A cardio set requires a duration.';
    }
    return null;
  }
  if (
    data.durationSec != null ||
    data.distanceM != null ||
    data.avgHr != null ||
    data.maxHr != null
  ) {
    return 'Duration, distance and heart rate are only valid on cardio exercises.';
  }
  if (data.speedKmh != null || data.inclinePct != null || data.resistanceLevel != null) {
    return 'Speed, incline and resistance level are only valid on cardio exercises.';
  }
  return null;
}

// The values a new set row stores, from a set that passed setInputSchema and
// validateSetForCategory. Cardio sets store weight = 0 / reps = 1 by
// convention (the columns are NOT NULL; the UI never shows them for CARDIO
// exercises) and no RIR; strength sets store none of the cardio fields. Shared
// by POST /api/sessions/[id]/sets and the MCP log_session tool (issue #331),
// so both write a set the same way.
export function storedSetValues(
  isCardio: boolean,
  data: Pick<
    SetInput,
    | 'weight'
    | 'reps'
    | 'rir'
    | 'durationSec'
    | 'distanceM'
    | 'avgHr'
    | 'maxHr'
    | 'speedKmh'
    | 'inclinePct'
    | 'resistanceLevel'
    | 'notes'
    | 'isWarmup'
    | 'isDropSet'
  >,
) {
  return {
    weight: isCardio ? 0 : data.weight,
    reps: isCardio ? 1 : data.reps,
    rir: isCardio ? null : (data.rir ?? null),
    durationSec: isCardio ? (data.durationSec ?? null) : null,
    distanceM: isCardio ? (data.distanceM ?? null) : null,
    avgHr: isCardio ? (data.avgHr ?? null) : null,
    maxHr: isCardio ? (data.maxHr ?? null) : null,
    // Machine settings (issue #558, slice 3), cardio only.
    speedKmh: isCardio ? (data.speedKmh ?? null) : null,
    inclinePct: isCardio ? (data.inclinePct ?? null) : null,
    resistanceLevel: isCardio ? (data.resistanceLevel ?? null) : null,
    notes: data.notes ?? null,
    isWarmup: data.isWarmup ?? false,
    isDropSet: data.isDropSet ?? false,
  };
}
