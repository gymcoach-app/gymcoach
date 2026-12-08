import { z } from 'zod';
import { stripLeadingReasoning } from '@/lib/llm/reasoning';
import {
  CARDIO_PRESCRIPTION_KEYS,
  SUGGESTED_CARDIO_FIELD,
  readCardioPrescription,
  suggestedCardioShape,
  type CardioPrescription,
  type CardioPrescriptionKey,
} from '@/lib/schemas/cardio-target';

// ============================================================
// Adjustments proposed by the coach (BATCH 10)
// ============================================================
// The system prompt asks Claude to emit an <adjustments> XML block
// containing a JSON array at the end of each debrief. We extract, validate
// (Zod) and expose the result to the UI without touching the displayed markdown.

export const adjustmentSchema = z.object({
  exerciseName: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1).max(300),
  rationale: z.string().trim().max(800).optional().nullable(),
  suggestedRepsMin: z.number().int().min(1).max(50).optional().nullable(),
  suggestedRepsMax: z.number().int().min(1).max(50).optional().nullable(),
  suggestedSets: z.number().int().min(1).max(20).optional().nullable(),
  suggestedRIR: z.number().int().min(0).max(5).optional().nullable(),
  suggestedRestSec: z.number().int().min(15).max(600).optional().nullable(),
  currentLoad: z.number().min(0).max(1000).optional().nullable(),
  suggestedLoad: z.number().min(0).max(1000).optional().nullable(),
  note: z.string().trim().max(500).optional().nullable(),
  // Cardio targets (issue #558, slice 4): suggestedDurationMin,
  // suggestedDistanceKm, suggestedRpe, suggestedHrMinBpm, suggestedHrMaxBpm,
  // suggestedSpeedKmh, suggestedInclinePct, suggestedResistanceLevel. Same
  // bounds as the program editor (lib/schemas/cardio-target.ts). An absent
  // value means "unchanged". Null means "clear this value" and only the user
  // can ask for it, in the adjustments form: a null the model writes is read
  // as absent (extractAdjustments drops it), so the coach can never wipe a
  // target by writing null for "no change". Applied only to a cardio
  // exercise, and only when the row's target as a whole still holds the
  // editor's rules once they are laid over it (the apply route).
  ...suggestedCardioShape,
});

export type Adjustment = z.infer<typeof adjustmentSchema>;

// The cardio targets an adjustment proposes, under neutral names. A heart
// rate range written backwards is put in order, as the apply route does for
// a rep range: both bounds are the ones proposed.
export function adjustmentCardioPrescription(adjustment: Adjustment): CardioPrescription {
  const prescription = readCardioPrescription(adjustment, SUGGESTED_CARDIO_FIELD);
  const { hrMinBpm, hrMaxBpm } = prescription;
  if (hrMinBpm != null && hrMaxBpm != null && hrMinBpm > hrMaxBpm) {
    prescription.hrMinBpm = hrMaxBpm;
    prescription.hrMaxBpm = hrMinBpm;
  }
  return prescription;
}

// The cardio targets an apply request asks to clear: the fields sent as null.
export function adjustmentCardioClears(adjustment: Adjustment): CardioPrescriptionKey[] {
  return CARDIO_PRESCRIPTION_KEYS.filter((key) => adjustment[SUGGESTED_CARDIO_FIELD[key]] === null);
}

// True when the adjustment sets or clears at least one cardio target.
export function touchesCardioTarget(adjustment: Adjustment): boolean {
  return CARDIO_PRESCRIPTION_KEYS.some(
    (key) => adjustment[SUGGESTED_CARDIO_FIELD[key]] !== undefined,
  );
}

const ADJUSTMENTS_TAG_RE = /<adjustments>([\s\S]*?)<\/adjustments>/i;

export interface ExtractedAdjustments {
  // Markdown with the <adjustments> block stripped out (ready to display as-is).
  cleaned: string;
  // The valid adjustments. Empty if the block is missing or is not a JSON
  // array; an adjustment that fails validation is left out on its own.
  adjustments: Adjustment[];
  // Parsing errors surfaced for debugging (non-blocking).
  parseErrors: string[];
}

// Extracts and parses the <adjustments>...</adjustments> block from a coach response.
// Returns the cleaned markdown + the valid adjustments. On a JSON parsing error
// we return an empty array and the error in parseErrors (the markdown stays
// displayable). Each adjustment is validated on its own: one that breaks the
// schema (an RPE of 6.5, a duration of 0) is left out whole, with its error in
// parseErrors, and the valid ones next to it are kept. It is not repaired:
// applying half of what the coach proposed would not be what it explained. A leading reasoning block (<think>...</think>) is dropped
// first: it is not part of the debrief, and an <adjustments> example in the
// model's thinking must not be taken for the real block.
export function extractAdjustments(response: string): ExtractedAdjustments {
  const markdown = stripLeadingReasoning(response);
  const match = markdown.match(ADJUSTMENTS_TAG_RE);
  if (!match) {
    return { cleaned: markdown.trim(), adjustments: [], parseErrors: [] };
  }
  const cleaned = markdown.replace(ADJUSTMENTS_TAG_RE, '').trim();
  const raw = match[1]?.trim();
  if (!raw) {
    return { cleaned, adjustments: [], parseErrors: ['Empty <adjustments> block.'] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      cleaned,
      adjustments: [],
      parseErrors: [
        `Invalid JSON in <adjustments>: ${err instanceof Error ? err.message : 'unknown error'}`,
      ],
    };
  }

  if (!Array.isArray(parsed)) {
    return {
      cleaned,
      adjustments: [],
      parseErrors: ['Invalid schema: the <adjustments> block must hold a JSON array.'],
    };
  }

  const adjustments: Adjustment[] = [];
  const parseErrors: string[] = [];
  parsed.forEach((item: unknown, index: number) => {
    const result = adjustmentSchema.safeParse(withoutNullCardio(item));
    if (result.success) {
      adjustments.push(result.data);
      return;
    }
    const issues = result.error.issues.map((i) => `${[index, ...i.path].join('.')}: ${i.message}`);
    parseErrors.push(`Invalid schema: ${issues.join(' ; ')}`);
  });
  return { cleaned, adjustments, parseErrors };
}

// In what the model writes, a null cardio field is "not set": it is dropped
// here, so it can never reach the apply route as a request to clear.
function withoutNullCardio(item: unknown): unknown {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return item;
  const out: Record<string, unknown> = { ...item };
  for (const key of CARDIO_PRESCRIPTION_KEYS) {
    const field = SUGGESTED_CARDIO_FIELD[key];
    if (out[field] === null) delete out[field];
  }
  return out;
}

// ============================================================
// Schema for the POST /api/coach/[id]/apply request
// ============================================================
// The client sends the list of validated adjustments (possibly edited
// by the user). We re-validate server-side via Zod.

export const applyAdjustmentsSchema = z.object({
  adjustments: z.array(adjustmentSchema).min(1, 'No adjustment to apply.'),
});

export type ApplyAdjustmentsInput = z.infer<typeof applyAdjustmentsSchema>;
