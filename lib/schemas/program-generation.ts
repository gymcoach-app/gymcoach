import { z } from 'zod';
import { stripLeadingReasoning } from '@/lib/llm/reasoning';
import {
  EquipmentType,
  MuscleGroup,
  ExerciseCategory,
  SetAutoregulationMode,
} from '@/lib/prisma-client';
import {
  MAX_FATIGUE_RATE,
  MAX_LOAD_ADJUSTMENT_PCT,
  MIN_FATIGUE_RATE,
  MIN_LOAD_ADJUSTMENT_PCT,
} from '@/lib/intra-set-autoregulation';
import { MAX_SUPERSET_GROUP, MIN_SUPERSET_GROUP } from '@/lib/supersets';
import {
  normalizeGeneratedProgram,
  type NormalizeOptions,
  type ProgramAdjustment,
} from '@/lib/schemas/program-generation-normalize';
import {
  GENERATED_CARDIO_FIELD,
  PRESCRIPTION_KEY_OF,
  applyCardioPrescription,
  generatedCardioShape,
  hasCardioPrescription,
  readCardioPrescription,
  type CardioPrescription,
} from '@/lib/schemas/cardio-target';

// ============================================================
// Structured output for AI-generated programs (LOT: program generation)
// ============================================================
// The model is asked to return a single JSON object matching this schema. We
// validate it with Zod before previewing or persisting. Pure module (no DB
// imports) so it is cheap to unit-test.

export const generatedExerciseSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    muscleGroup: z.nativeEnum(MuscleGroup),
    category: z.nativeEnum(ExerciseCategory),
    equipmentType: z.nativeEnum(EquipmentType).optional(),
    targetSets: z.number().int().min(1).max(20),
    targetRepsMin: z.number().int().min(1).max(50),
    targetRepsMax: z.number().int().min(1).max(50),
    targetRIR: z.number().int().min(0).max(5),
    restSec: z.number().int().min(15).max(600),
    autoregulationMode: z.nativeEnum(SetAutoregulationMode).optional(),
    fatigueRate: z.number().min(MIN_FATIGUE_RATE).max(MAX_FATIGUE_RATE).optional(),
    loadAdjustmentPct: z
      .number()
      .min(MIN_LOAD_ADJUSTMENT_PCT)
      .max(MAX_LOAD_ADJUSTMENT_PCT)
      .optional(),
    supersetGroup: z.number().int().min(MIN_SUPERSET_GROUP).max(MAX_SUPERSET_GROUP).nullish(),
    tempo: z.string().trim().max(20).nullish(),
    notes: z.string().trim().max(500).nullish(),
    // Cardio prescription (issue #558, slice 4): a duration in minutes and,
    // next to it, an optional distance in kilometers, effort (RPE 1 to 10),
    // heart rate range in bpm and machine settings. Same names as the coach
    // payload, same bounds and rules as the program editor
    // (lib/schemas/cardio-target.ts). Saved only on an exercise that is
    // cardio in the catalog; targetSets, the reps, targetRIR and restSec are
    // then the placeholders every cardio row carries.
    ...generatedCardioShape,
  })
  .refine((e) => e.targetRepsMax >= e.targetRepsMin, {
    message: 'targetRepsMax must be >= targetRepsMin',
    path: ['targetRepsMax'],
  })
  .superRefine((e, ctx) => {
    const prescription = generatedCardioPrescription(e);
    if (!hasCardioPrescription(prescription)) return;
    const result = applyCardioPrescription(prescription);
    if (result.ok) return;
    for (const issue of result.issues) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: issue.message,
        path: [GENERATED_CARDIO_FIELD[PRESCRIPTION_KEY_OF[issue.key]]],
      });
    }
  });

// The cardio prescription of a generated exercise, under neutral names.
export function generatedCardioPrescription(
  exercise: Parameters<typeof readCardioPrescription<typeof GENERATED_CARDIO_FIELD>>[0],
): CardioPrescription {
  return readCardioPrescription(exercise, GENERATED_CARDIO_FIELD);
}

export const generatedWorkoutSchema = z.object({
  name: z.string().trim().min(1).max(120),
  dayOfWeek: z.number().int().min(1).max(7).nullish(),
  exercises: z.array(generatedExerciseSchema).min(1).max(15),
});

export const generatedProgramSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).nullish(),
  phase: z.string().trim().min(1).max(60),
  workouts: z.array(generatedWorkoutSchema).min(1).max(7),
});

export type GeneratedExercise = z.infer<typeof generatedExerciseSchema>;
export type GeneratedWorkout = z.infer<typeof generatedWorkoutSchema>;
export type GeneratedProgram = z.infer<typeof generatedProgramSchema>;

// Pulls a JSON object out of a model response: tolerates code fences and
// surrounding prose by slicing from the first '{' to the last '}'. A leading
// reasoning block (<think>...</think>) is dropped first, so a brace or a fence
// in the model's thinking is not taken for the answer.
export function extractJsonObject(rawText: string): string | null {
  const text = stripLeadingReasoning(rawText);
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced?.[1] ?? text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end === -1 || end < start) return null;
  return body.slice(start, end + 1);
}

// One rule the strict schema refused: where, and what it requires.
export interface ProgramValidationIssue {
  path: string;
  message: string;
}

export type ParseResult =
  | { ok: true; program: GeneratedProgram; adjustments: ProgramAdjustment[] }
  | { ok: false; error: string; issues: ProgramValidationIssue[] };

// Extracts, parses and validates a generated program from raw model text.
// Out-of-range prescription values are repaired first (bounded, recorded in
// `adjustments`, see program-generation-normalize.ts); the strict schema then
// runs on the repaired data, so nothing invalid gets through. `options.catalog`
// is the user's catalog: with it, what is cardio is decided the way the save
// decides it (issue #558).
export function parseGeneratedProgram(text: string, options: NormalizeOptions = {}): ParseResult {
  const json = extractJsonObject(text);
  if (!json) {
    return { ok: false, error: 'No JSON object found in the model response.', issues: [] };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      issues: [],
    };
  }
  const { value, adjustments } = normalizeGeneratedProgram(raw, options);
  const result = generatedProgramSchema.safeParse(value);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({
      path: i.path.join('.'),
      message: i.message,
    }));
    return {
      ok: false,
      error: issues.map((i) => `${i.path}: ${i.message}`).join('; '),
      issues,
    };
  }
  return { ok: true, program: result.data, adjustments };
}
