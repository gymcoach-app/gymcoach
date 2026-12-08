'use client';

import { useLocale, useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { distanceInUnit, distanceToM } from '@/lib/cardio';
import { distanceUnitLabel } from '@/lib/cardio-target';
import { speedInUnit, speedToKmh, speedUnitLabel } from '@/lib/cardio-machine';
import type { CardioPrescription, CardioPrescriptionKey } from '@/lib/schemas/cardio-target';
import { useDistanceUnit } from '@/components/shared/distance-unit-provider';

interface Props {
  // Prefix of the input ids, unique on the page (one per row).
  idPrefix: string;
  // The prescription as the AI wrote it: minutes, kilometers, km/h.
  value: CardioPrescription;
  // One changed value; null when its field was emptied.
  onChange: (patch: CardioPrescription) => void;
  disabled?: boolean;
}

// The cardio targets an AI proposed (issue #558, slice 4), editable before
// they are saved: the generated program draft and the coach's adjustments
// show the same fields with the labels of the program editor. The values stay
// in the units the AI writes (kilometers, km/h); the distance and the speed
// are shown and typed in the user's distance unit. Nothing is validated here:
// the server holds every value to the rules of the editor
// (lib/schemas/cardio-target.ts) and answers with the rule that failed.
export function CardioPrescriptionFields({ idPrefix, value, onChange, disabled }: Props) {
  const t = useTranslations('programs.exercise');
  const locale = useLocale();
  const unit = useDistanceUnit();

  const field = (
    key: CardioPrescriptionKey,
    label: string,
    shown: number | null | undefined,
    toStored: (typed: number) => number = (typed) => typed,
  ) => (
    <div className="space-y-1">
      <Label htmlFor={`${idPrefix}-${key}`} className="text-[11px] text-muted-foreground">
        {label}
      </Label>
      <Input
        id={`${idPrefix}-${key}`}
        type="number"
        inputMode="decimal"
        step="any"
        value={shown ?? ''}
        onChange={(event) => {
          const raw = event.target.value;
          const typed = raw === '' ? null : Number(raw);
          onChange({ [key]: typed === null || !Number.isFinite(typed) ? null : toStored(typed) });
        }}
        disabled={disabled}
        className="h-8 text-sm"
      />
    </div>
  );

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {field('durationMin', t('cardioDuration'), value.durationMin)}
      {field(
        'distanceKm',
        t('cardioDistance', { unit: distanceUnitLabel(unit, locale) }),
        value.distanceKm == null ? null : distanceInUnit(value.distanceKm * 1000, unit),
        (typed) => distanceToM(typed, unit) / 1000,
      )}
      {field(
        'speedKmh',
        t('cardioSpeed', { unit: speedUnitLabel(unit, locale) }),
        value.speedKmh == null ? null : speedInUnit(value.speedKmh, unit),
        (typed) => speedToKmh(typed, unit),
      )}
      {field('inclinePct', t('cardioIncline'), value.inclinePct)}
      {field('resistanceLevel', t('cardioResistance'), value.resistanceLevel)}
      {field('rpe', t('cardioRpe'), value.rpe)}
      {field('hrMinBpm', t('cardioHrMin'), value.hrMinBpm)}
      {field('hrMaxBpm', t('cardioHrMax'), value.hrMaxBpm)}
    </div>
  );
}
