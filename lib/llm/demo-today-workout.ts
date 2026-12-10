// Demo provider draft for "Plan today for me" (issue #539). No model: the
// draft is built from the context the route sends, so the no-key flow shows
// the real behavior (fresh muscles first, only exercises the chosen gym
// offers, sized to the time) and its answer passes the same checks as a
// model's. Deterministic: the same context gives the same draft.

import { TODAY_FOCUS_MUSCLES, TODAY_FOCUS_VALUES, type TodayFocus } from '@/lib/schemas/today-workout';
import { TODAY_CONTEXT_MARKER } from '@/lib/today-workout-context';

interface DraftExercise {
  name: string;
  muscleGroup: string;
  category: string;
  equipmentType?: string;
  targetSets: number;
  targetRepsMin: number;
  targetRepsMax: number;
  targetRIR: number;
  restSec: number;
}

function prescribe(exercise: {
  name: string;
  muscleGroup: string;
  category: string;
  equipmentType?: string;
}): DraftExercise {
  const compound = exercise.category === 'COMPOUND';
  return {
    ...exercise,
    targetSets: 3,
    targetRepsMin: compound ? 6 : 10,
    targetRepsMax: compound ? 10 : 15,
    targetRIR: compound ? 2 : 1,
    restSec: compound ? 120 : 60,
  };
}

// Used when the message carries no usable context (a contract test calling
// the provider directly). Names are from the starter catalog.
export const DEMO_TODAY_FALLBACK = {
  name: 'Full body - 45 min',
  exercises: [
    { name: 'Barbell bench press', muscleGroup: 'CHEST', category: 'COMPOUND', equipmentType: 'BARBELL' },
    { name: 'Lat pulldown (wide grip)', muscleGroup: 'BACK_WIDTH', category: 'COMPOUND', equipmentType: 'CABLE' },
    { name: 'Leg extension', muscleGroup: 'QUADS', category: 'ISOLATION', equipmentType: 'MACHINE' },
    { name: 'Seated leg curl', muscleGroup: 'HAMSTRINGS', category: 'ISOLATION', equipmentType: 'MACHINE' },
    { name: 'Cable lateral raises', muscleGroup: 'SHOULDERS_LATERAL', category: 'ISOLATION', equipmentType: 'CABLE' },
  ].map(prescribe),
};

const FOCUS_LABEL: Record<TodayFocus, string> = {
  FULL_BODY: 'Full body',
  UPPER: 'Upper body',
  LOWER: 'Lower body',
  PUSH: 'Push',
  PULL: 'Pull',
};

// Under this recovery score a muscle group is left out when others are fresher.
const FRESH_SCORE = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readContext(userText: string): Record<string, unknown> | null {
  const at = userText.indexOf(TODAY_CONTEXT_MARKER);
  if (at === -1) return null;
  try {
    const parsed: unknown = JSON.parse(userText.slice(at + TODAY_CONTEXT_MARKER.length));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// The canned answer: a JSON workout matching todayWorkoutSchema.
export function demoTodayWorkout(userText: string): string {
  const context = readContext(userText);
  const request = context && isRecord(context.request) ? context.request : {};
  const minutes = typeof request.minutes === 'number' ? request.minutes : 45;
  const focus = TODAY_FOCUS_VALUES.find((value) => value === request.focus) ?? null;
  const recovery = context && isRecord(context.recovery) ? context.recovery : {};

  const listed = (context && Array.isArray(context.availableExercises)
    ? context.availableExercises
    : []
  ).flatMap((entry: unknown) => {
    if (!isRecord(entry)) return [];
    const { name, muscleGroup, category, equipmentType, availability } = entry;
    if (typeof name !== 'string' || typeof muscleGroup !== 'string') return [];
    if (typeof category !== 'string' || category === 'CARDIO') return [];
    return [
      {
        name,
        muscleGroup,
        category,
        ...(typeof equipmentType === 'string' ? { equipmentType } : {}),
        // Only the context's "unknown" marks an exercise the gym may not
        // have (issue #611); without a gym nothing carries it.
        unsure: availability === 'unknown',
      },
    ];
  });
  if (listed.length === 0) return JSON.stringify(DEMO_TODAY_FALLBACK, null, 2);

  // Narrow by focus, then by freshness, each only when something is left.
  const focusGroups: readonly string[] = focus ? TODAY_FOCUS_MUSCLES[focus] : [];
  const inFocus = listed.filter((e) => focusGroups.includes(e.muscleGroup));
  const pool = inFocus.length > 0 ? inFocus : listed;
  const scoreOf = (group: string) => {
    const entry = recovery[group];
    return isRecord(entry) && typeof entry.score === 'number' ? entry.score : 100;
  };
  const fresh = pool.filter((e) => scoreOf(e.muscleGroup) >= FRESH_SCORE);
  const candidates = fresh.length > 0 ? fresh : pool;

  // About nine minutes an exercise; one per muscle group first (the list comes
  // freshest first), then a second pass to fill the time. The exercises the
  // gym confirms (or bodyweight ones) are picked first; one the gym may not
  // have only fills what they leave (issue #611).
  const count = Math.min(8, Math.max(3, Math.round(minutes / 9)));
  const picked: typeof candidates = [];
  const perGroup = new Map<string, number>();
  const tiers = [candidates.filter((e) => !e.unsure), candidates.filter((e) => e.unsure)];
  for (const tier of tiers) {
    for (const limit of [1, 2]) {
      for (const exercise of tier) {
        if (picked.length >= count) break;
        if (picked.includes(exercise)) continue;
        const used = perGroup.get(exercise.muscleGroup) ?? 0;
        if (used >= limit) continue;
        perGroup.set(exercise.muscleGroup, used + 1);
        picked.push(exercise);
      }
    }
  }
  const compoundsFirst = [
    ...picked.filter((e) => e.category === 'COMPOUND'),
    ...picked.filter((e) => e.category !== 'COMPOUND'),
  ];

  return JSON.stringify(
    {
      name: `${focus ? FOCUS_LABEL[focus] : 'Fresh muscles'} - ${minutes} min`,
      exercises: compoundsFirst.map((e) =>
        prescribe({
          name: e.name,
          muscleGroup: e.muscleGroup,
          category: e.category,
          ...(e.equipmentType !== undefined ? { equipmentType: e.equipmentType } : {}),
        }),
      ),
    },
    null,
    2,
  );
}
