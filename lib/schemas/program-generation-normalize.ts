// Bounded repair of an AI-generated program before strict validation
// (issue #601). A local model may answer `restSec: 0` or `targetSets: 25` in an
// otherwise usable program; rejecting the whole draft for that wastes a long
// generation. This step moves a few numeric prescription values to the nearest
// value the schema accepts, records every change, and leaves everything else
// untouched so the strict schema still rejects it.
//
// SAFETY RULE: a repair never asks more of the athlete than the model did.
// Each field has a "safe direction": fewer sets and fewer reps (less volume),
// more reps in reserve (less intensity), more rest (less density). A value
// outside the range is moved to the nearest bound only when that bound lies in
// the safe direction, and a non-integer is rounded in the safe direction. A
// value whose only repair would raise volume or intensity (0 sets, 0 reps, RIR
// above 5) is left as it is and fails validation: we never invent a set or a
// rep, and never make a set harder than asked.
//
// Rest is the one documented exception: rest above 600 s is lowered to 600 s.
// Ten minutes is already full recovery between two sets, so the cap keeps the
// meaning ("rest fully") without a measurable rise in load. Raising rest from
// 0 to 15 s is in the safe direction (more recovery, same work).
//
// fatigueRate and loadAdjustmentPct are clamped both ways: the intra-set
// recommendation already clamps them to the same bounds when it reads them
// (lib/intra-set-autoregulation.ts, resolveIntraSetConfig), so storing the
// clamped value changes nothing the athlete is asked to do.
//
// CARDIO (issue #558, slice 4). A cardio exercise is prescribed by a duration
// and optional distance, effort (RPE), heart rate range and machine settings
// (speed, incline, resistance), under the names the coach payload uses.
//
// A cardio value is never moved to a bound. Every one of them is optional, so
// a value outside its range, on either side, is REMOVED and reported with
// `used: null`: a model often writes 0 for "none", and a value above the range
// (a heart rate of 300, a speed of 150 km/h, 5000 minutes) is a mistake whose
// nearest bound (250 bpm, 100 km/h, a whole day) would be a prescription
// nobody wrote. Taking a target away asks nothing of the athlete. The range of
// a generated duration and distance is narrower than what the editor stores:
// the generation caps of lib/schemas/cardio-target.ts. The only repair kept is
// rounding a fractional RPE, heart rate or resistance level down.
//
// More removals keep what is left consistent with the rules of the editor:
// half a heart rate range goes (a range needs both bounds), and everything
// goes when there is no duration left to hold it for. A heart rate range
// written backwards is swapped, like a rep range, only when both bounds are
// the numbers the model wrote: if either was rounded, the pair goes instead.
// A caller may also ask for no heart rate target at all ("Plan today", whose
// prompt never writes one): the pair is then removed and reported.
//
// PLAUSIBILITY (issue #617). A caller that saves without a review ("Plan
// today") may also give `cardioLimits`, the rules its prompt states: an RPE
// range, the machine settings plausible for the session, and the minutes the
// session lasts. A value outside them is removed and reported like one outside
// its range. Cardio minutes count toward the session: going through a
// workout in order, a duration that would take its cardio past the session's
// minutes is removed, and everything planned with it goes too. The duration
// is the length of one set (the logger shows one row per set), so an
// exercise counts its duration times its sets, the sets as repaired: six
// sets of 15 minutes are 90 minutes, not 15.
//
// WHAT IS CARDIO. The user's catalog decides, as it does when the workout is
// saved (createGeneratedWorkout in lib/program-generation.ts reuses a catalog
// exercise by name and keeps its category). When the caller gives the catalog
// and it holds the exercise, the catalog's spelling of the name, its category
// and its equipment type replace the model's in the draft, so the save reuses
// that very exercise (catalogLookup below: the exact name, otherwise the same
// name without case or outer spaces, issue #617, otherwise the same exercise
// written another way, "Push-ups" for "Push-up", issue #611). Only for a name
// the catalog does not hold does the model's own label count (category CARDIO, or a cardio machine). So a
// Deadlift the model labelled CARDIO stays a strength exercise: its cardio
// values are removed and reported, its sets, reps and RIR are left exactly as
// the model wrote them, and if the model wrote none the strict schema refuses
// the draft on the missing field. A strength prescription is never invented,
// and the cardio placeholders below are never given to a strength exercise.
//
// A cardio exercise WITH a duration does not use reps or RIR: they are set to
// the placeholders every cardio row carries (1 rep, RIR 0, see
// addedExerciseTargets in lib/freestyle), whatever the model wrote there, and
// a missing or unusable set count or rest takes the defaults of one
// continuous effort (1 set, 60 s). Those are not reported: the app never
// shows them on a cardio row. For the same reason no repair of the reps, RIR
// or rest of a cardio exercise is reported (rest raised to 15 s): the value
// is still repaired so the draft stands, but the notice would name a field
// the app hides on that row (issue #617). The sets are the exception: the
// cardio logger shows one row per set, so a set count lowered (25 to 20) is
// reported like on a strength exercise. So a model that still writes sets and reps for
// cardio, writes 0 reps, or leaves them out, does not fail the draft. A cardio
// exercise whose duration was removed keeps the sets, reps and RIR the model
// wrote, and takes the same placeholders for the ones that are missing or
// unusable: a removed cardio value never fails the draft.
// A stray cardio value on an exercise the model itself wrote as strength is
// dropped without a report: it is never saved on a strength row, so nothing
// the user would see changed.
//
// No database or provider imports: the unit tests stay cheap and the client
// imports only its types.

import {
  MAX_FATIGUE_RATE,
  MAX_LOAD_ADJUSTMENT_PCT,
  MIN_FATIGUE_RATE,
  MIN_LOAD_ADJUSTMENT_PCT,
} from '@/lib/intra-set-autoregulation';
import { TARGET_HR_MAX, TARGET_HR_MIN, TARGET_RPE_MAX, TARGET_RPE_MIN } from '@/lib/cardio-target';
import {
  MACHINE_INCLINE_PCT_MAX,
  MACHINE_INCLINE_PCT_MIN,
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  MACHINE_SPEED_KMH_MAX,
} from '@/lib/cardio-machine';
import {
  CARDIO_DISTANCE_KM_MIN,
  CARDIO_DURATION_MIN_MIN,
  CARDIO_PRESCRIPTION_KEYS,
  GENERATED_CARDIO_FIELD,
  GENERATED_DISTANCE_KM_CAP,
  GENERATED_DURATION_MIN_CAP,
  type GeneratedCardioField,
} from '@/lib/schemas/cardio-target';

// The strength fields the repair covers.
export const NORMALIZED_EXERCISE_FIELDS = [
  'targetSets',
  'targetRepsMin',
  'targetRepsMax',
  'targetRIR',
  'restSec',
  'fatigueRate',
  'loadAdjustmentPct',
] as const;

// The cardio fields it covers on a cardio exercise, the duration first.
export const NORMALIZED_CARDIO_FIELDS: readonly GeneratedCardioField[] =
  CARDIO_PRESCRIPTION_KEYS.map((key) => GENERATED_CARDIO_FIELD[key]);

export type NormalizedExerciseField =
  | (typeof NORMALIZED_EXERCISE_FIELDS)[number]
  | GeneratedCardioField;

export interface ProgramAdjustment {
  // Dotted path in the program, same format as a validation issue path,
  // e.g. "workouts.0.exercises.2.restSec".
  path: string;
  workoutIndex: number;
  exerciseIndex: number;
  field: NormalizedExerciseField;
  received: number;
  // The value kept, or null when a cardio value was removed (see header).
  used: number | null;
}

interface FieldRule {
  min: number;
  max: number;
  integer: boolean;
  // Direction that lowers volume or intensity: 'down' for sets and reps
  // (volume), 'up' for RIR (intensity) and rest (density). 'none' when
  // either bound is neutral (see header).
  safe: 'down' | 'up' | 'none';
  // Bounds that may be applied even against the safe direction (rest cap).
  allowMaxAgainstSafe?: boolean;
  // A value outside the range has no repair on either side (cardio values).
  noClamp?: boolean;
}

// The strength bounds mirror lib/schemas/program-generation.ts
// (generatedExerciseSchema); the cardio ones are inside the bounds of that
// schema (the generation caps are narrower). The test suite checks that every
// repaired value passes the schema.
const RULES: Record<NormalizedExerciseField, FieldRule> = {
  targetSets: { min: 1, max: 20, integer: true, safe: 'down' },
  targetRepsMin: { min: 1, max: 50, integer: true, safe: 'down' },
  targetRepsMax: { min: 1, max: 50, integer: true, safe: 'down' },
  targetRIR: { min: 0, max: 5, integer: true, safe: 'up' },
  restSec: { min: 15, max: 600, integer: true, safe: 'up', allowMaxAgainstSafe: true },
  fatigueRate: { min: MIN_FATIGUE_RATE, max: MAX_FATIGUE_RATE, integer: false, safe: 'none' },
  loadAdjustmentPct: {
    min: MIN_LOAD_ADJUSTMENT_PCT,
    max: MAX_LOAD_ADJUSTMENT_PCT,
    integer: false,
    safe: 'none',
  },
  targetDurationMin: {
    min: CARDIO_DURATION_MIN_MIN,
    max: GENERATED_DURATION_MIN_CAP,
    integer: false,
    safe: 'down',
    noClamp: true,
  },
  targetDistanceKm: {
    min: CARDIO_DISTANCE_KM_MIN,
    max: GENERATED_DISTANCE_KM_CAP,
    integer: false,
    safe: 'down',
    noClamp: true,
  },
  targetRpe: {
    min: TARGET_RPE_MIN,
    max: TARGET_RPE_MAX,
    integer: true,
    safe: 'down',
    noClamp: true,
  },
  targetHrMinBpm: {
    min: TARGET_HR_MIN,
    max: TARGET_HR_MAX,
    integer: true,
    safe: 'down',
    noClamp: true,
  },
  targetHrMaxBpm: {
    min: TARGET_HR_MIN,
    max: TARGET_HR_MAX,
    integer: true,
    safe: 'down',
    noClamp: true,
  },
  // The schema asks for a speed above zero: the smallest positive number
  // stands for that bound, so 0 is outside the range.
  targetSpeedKmh: {
    min: Number.MIN_VALUE,
    max: MACHINE_SPEED_KMH_MAX,
    integer: false,
    safe: 'down',
    noClamp: true,
  },
  targetInclinePct: {
    min: MACHINE_INCLINE_PCT_MIN,
    max: MACHINE_INCLINE_PCT_MAX,
    integer: false,
    safe: 'none',
    noClamp: true,
  },
  targetResistanceLevel: {
    min: MACHINE_RESISTANCE_MIN,
    max: MACHINE_RESISTANCE_MAX,
    integer: true,
    safe: 'down',
    noClamp: true,
  },
};

// The repaired value, or null when no safe repair exists: a strength value is
// then left for the strict schema to reject, a cardio value is removed.
export function repairValue(field: NormalizedExerciseField, value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const rule = RULES[field];
  let next = value;
  if (rule.integer && !Number.isInteger(next)) {
    next = rule.safe === 'up' ? Math.ceil(next) : Math.floor(next);
  }
  if (rule.noClamp && (next < rule.min || next > rule.max)) return null;
  if (next < rule.min) {
    // Raising the value: only when higher means less load (or is neutral).
    if (rule.safe === 'down') return null;
    next = rule.min;
  }
  if (next > rule.max) {
    // Lowering the value: only when lower means less load (or is neutral).
    if (rule.safe === 'up' && !rule.allowMaxAgainstSafe) return null;
    next = rule.max;
  }
  return next;
}

function isValidInteger(field: NormalizedExerciseField, value: unknown): value is number {
  const rule = RULES[field];
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= rule.min &&
    value <= rule.max
  );
}

function isValidReps(value: unknown): value is number {
  return isValidInteger('targetRepsMin', value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The placeholders of a cardio row prescribed by time (lib/freestyle,
// addedExerciseTargets) and the defaults of one continuous effort.
const CARDIO_PLACEHOLDER_REPS = 1;
const CARDIO_PLACEHOLDER_RIR = 0;
const CARDIO_DEFAULT_SETS = 1;
const CARDIO_DEFAULT_REST_SEC = 60;

// True when the generated exercise says it is cardio: its category, or a
// cardio machine. This is the rule for an exercise the catalog does not hold
// (createGeneratedWorkout creates it as cardio on the same test); for one it
// holds, the catalog decides (see header), and a draft that went through
// normalizeGeneratedProgram with the catalog already carries its category.
export function isGeneratedCardio(exercise: { category?: unknown; equipmentType?: unknown }): boolean {
  return exercise.category === 'CARDIO' || exercise.equipmentType === 'CARDIO';
}

// What the user's catalog says of an exercise.
export interface CatalogExerciseKind {
  category: string;
  equipmentType?: string | null;
}

// A catalog exercise a name matched: `name` is the catalog's own spelling,
// which the draft takes so the save reuses that exercise.
export interface CatalogMatch extends CatalogExerciseKind {
  name?: string;
}

export type CatalogLookup = (name: string) => CatalogMatch | undefined;

// The plausibility rules of a caller that saves without a review (see header).
export interface CardioLimits {
  rpeMin: number;
  rpeMax: number;
  speedKmhMax: number;
  inclinePctMin: number;
  inclinePctMax: number;
  // The most cardio minutes one workout may hold in all.
  totalDurationMin: number;
}

export interface NormalizeOptions {
  // The user's catalog by exercise name, as the save will match it: undefined
  // for a name it does not hold. Without it the model's label is all there is.
  catalog?: CatalogLookup;
  // False removes any heart rate target (and reports it). Default true.
  heartRate?: boolean;
  // Plausibility rules for a cardio exercise (see header). Default none.
  cardioLimits?: CardioLimits;
}

// Matches a name to a catalog name, in three tiers, each taking the first
// catalog name it matches in the list's order: the exact name; the same name
// without case or outer spaces; then the same exercise written another way
// (looseExerciseKey: "Push-ups" for "Push-up", "Pullups" for "Pull up", issue
// #611). Null when the catalog has no such name. The one rule every
// generation path uses to classify an exercise and to give it the catalog's
// spelling (issue #617), and the one their save uses to reuse a catalog
// exercise, so a near-duplicate the model wrote never becomes a second one.
// nearDuplicates: false drops the third tier, for a caller whose contract is
// an exact name (MCP log_session, issue #632): "Push-ups" then matches no
// "Push-up" and the caller refuses it.
export function catalogNameLookup(
  catalog: readonly { name: string }[],
  options: { nearDuplicates?: boolean } = {},
): (name: string) => string | null {
  const nearDuplicates = options.nearDuplicates ?? true;
  const exact = new Set(catalog.map((e) => e.name));
  const folded = new Map<string, string>();
  const loose = new Map<string, string>();
  for (const { name } of catalog) {
    const key = foldName(name);
    if (!folded.has(key)) folded.set(key, name);
    const looseKey = looseExerciseKey(name);
    if (looseKey !== '' && !loose.has(looseKey)) loose.set(looseKey, name);
  }
  return (name) => {
    if (exact.has(name)) return name;
    const byCase = folded.get(foldName(name));
    if (byCase !== undefined) return byCase;
    if (!nearDuplicates) return null;
    const looseKey = looseExerciseKey(name);
    return looseKey === '' ? null : (loose.get(looseKey) ?? null);
  };
}

function foldName(name: string): string {
  return name.trim().toLowerCase();
}

// The key two spellings of one exercise share: lower case, split into words
// on spaces, hyphens, underscores and dots, each word in the singular
// (singularWord), and the words joined without a separator: "Push-ups",
// "push ups" and "Pushup" all give "pushup", "Bench presses" gives
// "benchpress". Only the matching reads it: a matched name always takes the
// catalog's own spelling.
export function looseExerciseKey(name: string): string {
  return name
    .toLowerCase()
    .split(/[\s\-_.]+/)
    .filter((word) => word !== '')
    .map(singularWord)
    .join('');
}

// The English plurals of exercise names: "flies" and "flyes" to "fly",
// "presses", "crunches", "pushes" and "boxes" lose "es", any other word of
// three letters or more ending in a single "s" loses it ("ups", "curls",
// "lunges"). A word ending in "ss" ("press") is already singular.
function singularWord(word: string): string {
  if (word.length < 3 || !word.endsWith('s') || word.endsWith('ss')) return word;
  if (word.endsWith('ies') || word.endsWith('yes')) return `${word.slice(0, -3)}y`;
  if (/(ss|ch|sh|x)es$/.test(word)) return word.slice(0, -2);
  return word.slice(0, -1);
}

// The catalog lookup of the repair step, matching a name with
// catalogNameLookup: what the catalog says of the exercise, under its own
// spelling, or undefined for a name it does not hold.
export function catalogLookup(
  exercises: readonly ({ name: string } & CatalogExerciseKind)[],
): CatalogLookup {
  const spelling = catalogNameLookup(exercises);
  const byName = new Map(exercises.map((exercise) => [exercise.name, exercise]));
  return (name) => {
    const catalogName = spelling(name);
    const exercise = catalogName === null ? undefined : byName.get(catalogName);
    if (!exercise) return undefined;
    return {
      name: exercise.name,
      category: exercise.category,
      equipmentType: exercise.equipmentType,
    };
  };
}

export interface NormalizeResult {
  // A copy of the input with the repaired values; same shape otherwise.
  value: unknown;
  adjustments: ProgramAdjustment[];
}

// Repairs the numeric prescription values of a parsed (not yet validated)
// program. Anything that is not the expected shape is returned untouched so
// the strict schema reports it: wrong types, missing fields, unknown enums,
// empty workouts, out-of-range day or superset numbers, long strings.
export function normalizeGeneratedProgram(
  raw: unknown,
  options: NormalizeOptions = {},
): NormalizeResult {
  const adjustments: ProgramAdjustment[] = [];
  if (!isRecord(raw) || !Array.isArray(raw.workouts)) return { value: raw, adjustments };

  const workouts = raw.workouts.map((workout: unknown, wi: number) => {
    if (!isRecord(workout) || !Array.isArray(workout.exercises)) return workout;
    // Cardio minutes of this workout kept so far (cardioLimits).
    let cardioMinutes = 0;
    const exercises = workout.exercises.map((exercise: unknown, ei: number) => {
      if (!isRecord(exercise)) return exercise;
      const out: Record<string, unknown> = { ...exercise };
      // One entry per path: the first value received, the last value used.
      const byField = new Map<NormalizedExerciseField, ProgramAdjustment>();
      const record = (field: NormalizedExerciseField, received: number, used: number | null) => {
        const seen = byField.get(field);
        if (seen) {
          seen.used = used;
          return;
        }
        byField.set(field, {
          path: `workouts.${wi}.exercises.${ei}.${field}`,
          workoutIndex: wi,
          exerciseIndex: ei,
          field,
          received,
          used,
        });
      };

      // The catalog decides what is cardio; the model's label only counts for
      // an exercise the catalog does not hold (see header).
      const labelledCardio = isGeneratedCardio(exercise);
      const known =
        typeof exercise.name === 'string' ? options.catalog?.(exercise.name) : undefined;
      if (known) {
        if (known.name !== undefined) out.name = known.name;
        out.category = known.category;
        if (known.equipmentType) out.equipmentType = known.equipmentType;
      }
      const cardio = known ? known.category === 'CARDIO' : labelledCardio;

      if (!cardio) {
        for (const field of NORMALIZED_CARDIO_FIELDS) {
          const value = out[field];
          // Reported when the model planned this exercise as cardio: its
          // plan is not kept. A stray value on a strength exercise is not.
          if (labelledCardio && typeof value === 'number') record(field, value, null);
          delete out[field];
        }
      } else {
        // The duration is the length of ONE set: the logger shows a row per
        // set, so the exercise takes duration x sets of the session.
        const sets = cardioSetCount(out.targetSets);
        repairCardioFields(out, record, {
          heartRate: options.heartRate !== false,
          limits: options.cardioLimits,
          sets,
          minutesLeft: options.cardioLimits
            ? options.cardioLimits.totalDurationMin - cardioMinutes
            : Infinity,
        });
        if (typeof out.targetDurationMin === 'number') {
          cardioMinutes += out.targetDurationMin * sets;
        }
        if (typeof out.targetDurationMin === 'number') {
          fillCardioPlaceholders(out, true);
        } else if (typeof exercise.targetDurationMin === 'number') {
          // The duration was removed: the draft must still stand.
          fillCardioPlaceholders(out, false);
        }
      }

      // The strength fields of a cardio exercise are hidden in the app, except
      // its sets (one logger row each): they are repaired so the draft
      // stands, but only a change of the sets is reported (see header).
      const recordStrength: Recorder = cardio
        ? (field, received, used) => {
            if (field === 'targetSets') record(field, received, used);
          }
        : record;
      for (const field of NORMALIZED_EXERCISE_FIELDS) {
        const received = out[field];
        if (typeof received !== 'number') continue;
        const used = repairValue(field, received);
        if (used === null || used === received) continue;
        out[field] = used;
        recordStrength(field, received, used);
      }
      // A range written backwards (min 12, max 8) keeps its meaning when
      // swapped: both numbers are ones the model asked for, so the top of the
      // range is never above the largest rep count the model wrote. Only a
      // pair of two valid rep counts AS RECEIVED is swapped: a pair that needed
      // a repair (min 60, max 8 would become 8-50 and raise the top from 8 to
      // 50) or holds a 0 is left for the strict schema to reject.
      const min = out.targetRepsMin;
      const max = out.targetRepsMax;
      if (
        min === exercise.targetRepsMin &&
        max === exercise.targetRepsMax &&
        isValidReps(min) &&
        isValidReps(max) &&
        min > max
      ) {
        out.targetRepsMin = max;
        out.targetRepsMax = min;
        recordStrength('targetRepsMin', min, max);
        recordStrength('targetRepsMax', max, min);
      }
      for (const adjustment of byField.values()) {
        if (adjustment.received !== adjustment.used) adjustments.push(adjustment);
      }
      return out;
    });
    return { ...workout, exercises };
  });

  return { value: { ...raw, workouts }, adjustments };
}

type Recorder = (field: NormalizedExerciseField, received: number, used: number | null) => void;

interface CardioRepairOptions {
  heartRate: boolean;
  limits: CardioLimits | undefined;
  // The sets the exercise will carry once repaired (cardioSetCount).
  sets: number;
  // Cardio minutes the workout may still hold (Infinity without limits).
  minutesLeft: number;
}

// True when a kept cardio value breaks the caller's plausibility rules.
function implausible(field: GeneratedCardioField, value: number, limits: CardioLimits): boolean {
  switch (field) {
    case 'targetRpe':
      return value < limits.rpeMin || value > limits.rpeMax;
    case 'targetSpeedKmh':
      return value > limits.speedKmhMax;
    case 'targetInclinePct':
      return value < limits.inclinePctMin || value > limits.inclinePctMax;
    default:
      return false;
  }
}

// Repairs the cardio values of one cardio exercise in place (see header).
// Only numbers are touched: null is "not set" and stays, any other type is
// left for the strict schema to refuse.
function repairCardioFields(
  out: Record<string, unknown>,
  record: Recorder,
  { heartRate, limits, sets, minutesLeft }: CardioRepairOptions,
): void {
  // What the model wrote, so a value changed twice is reported once.
  const received = new Map<GeneratedCardioField, number>();
  const remove = (field: GeneratedCardioField) => {
    const value = out[field];
    if (typeof value !== 'number') return;
    out[field] = null;
    record(field, received.get(field) ?? value, null);
  };

  for (const field of NORMALIZED_CARDIO_FIELDS) {
    const value = out[field];
    if (typeof value !== 'number') continue;
    received.set(field, value);
    const used = repairValue(field, value);
    if (used === null || (limits && implausible(field, used, limits))) remove(field);
    else if (used !== value) {
      out[field] = used;
      record(field, value, used);
    }
  }

  // Cardio minutes count toward the session's (cardioLimits): every set of
  // the exercise lasts the duration.
  if (typeof out.targetDurationMin === 'number' && out.targetDurationMin * sets > minutesLeft) {
    remove('targetDurationMin');
  }

  // A heart rate target is a range: half of one goes. A backwards one is
  // swapped only when both bounds are the numbers the model wrote; if either
  // was rounded, the pair goes.
  const hrMin = out.targetHrMinBpm;
  const hrMax = out.targetHrMaxBpm;
  if (!heartRate) {
    remove('targetHrMinBpm');
    remove('targetHrMaxBpm');
  } else if (typeof hrMin === 'number' && typeof hrMax === 'number') {
    if (hrMin > hrMax) {
      const asWritten =
        received.get('targetHrMinBpm') === hrMin && received.get('targetHrMaxBpm') === hrMax;
      if (asWritten) {
        out.targetHrMinBpm = hrMax;
        out.targetHrMaxBpm = hrMin;
        record('targetHrMinBpm', hrMin, hrMax);
        record('targetHrMaxBpm', hrMax, hrMin);
      } else {
        remove('targetHrMinBpm');
        remove('targetHrMaxBpm');
      }
    }
  } else if (hrMin == null || hrMax == null) {
    remove('targetHrMinBpm');
    remove('targetHrMaxBpm');
  }

  // Nothing is planned without a duration to hold it for.
  if (out.targetDurationMin == null) {
    for (const field of NORMALIZED_CARDIO_FIELDS) remove(field);
  }
}

// The sets a cardio exercise will carry once repaired: the default of one
// continuous effort for a missing or unusable count (fillCardioPlaceholders),
// otherwise the count bounded like any set count (repairValue). A count with
// no repair fails the strict schema anyway; it counts as one meanwhile.
function cardioSetCount(value: unknown): number {
  if (typeof value !== 'number' || !(value >= 1)) return CARDIO_DEFAULT_SETS;
  return repairValue('targetSets', value) ?? CARDIO_DEFAULT_SETS;
}

// The strength fields of a cardio exercise (see header). With `force` (the
// exercise has a duration) reps and RIR become the placeholders whatever the
// model wrote; without it only a missing or unusable value takes one.
function fillCardioPlaceholders(out: Record<string, unknown>, force: boolean): void {
  if (force || !isValidReps(out.targetRepsMin) || !isValidReps(out.targetRepsMax)) {
    out.targetRepsMin = CARDIO_PLACEHOLDER_REPS;
    out.targetRepsMax = CARDIO_PLACEHOLDER_REPS;
  }
  if (force || !isValidInteger('targetRIR', out.targetRIR)) {
    out.targetRIR = CARDIO_PLACEHOLDER_RIR;
  }
  if (typeof out.targetSets !== 'number' || !(out.targetSets >= 1)) {
    out.targetSets = CARDIO_DEFAULT_SETS;
  }
  if (typeof out.restSec !== 'number' || !Number.isFinite(out.restSec)) {
    out.restSec = CARDIO_DEFAULT_REST_SEC;
  }
}
