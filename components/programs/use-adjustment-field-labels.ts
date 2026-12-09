'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { NormalizedExerciseField } from '@/lib/schemas/program-generation-normalize';
import { distanceUnitLabel } from '@/lib/cardio-target';
import { speedUnitLabel } from '@/lib/cardio-machine';

// Labels of the prescription fields the repair step of a generated draft may
// adjust (issue #601), under the names the program editor uses. Shared by the
// program generator and the Plan today card (issue #611), which list the
// adjusted values the same way.
export function useAdjustmentFieldLabels(): Record<NormalizedExerciseField, string> {
  const t = useTranslations('programs');
  const locale = useLocale();
  return {
    targetSets: t('exercise.sets'),
    targetRepsMin: t('exercise.repsMin'),
    targetRepsMax: t('exercise.repsMax'),
    targetRIR: t('print.rir'),
    restSec: t('exercise.rest'),
    fatigueRate: t('exercise.fatigueRate'),
    loadAdjustmentPct: t('exercise.loadAdjustment'),
    // Cardio values (issue #558) are listed as the model wrote them, in
    // kilometers and km/h, under the labels of the program editor.
    targetDurationMin: t('exercise.cardioDuration'),
    targetDistanceKm: t('exercise.cardioDistance', { unit: distanceUnitLabel('km', locale) }),
    targetRpe: t('exercise.cardioRpe'),
    targetHrMinBpm: t('exercise.cardioHrMin'),
    targetHrMaxBpm: t('exercise.cardioHrMax'),
    targetSpeedKmh: t('exercise.cardioSpeed', { unit: speedUnitLabel('km', locale) }),
    targetInclinePct: t('exercise.cardioIncline'),
    targetResistanceLevel: t('exercise.cardioResistance'),
  };
}
