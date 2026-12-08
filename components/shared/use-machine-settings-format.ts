'use client';

import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { MachineSettingsFormatOptions } from '@/lib/cardio-machine';
import { useDistanceUnit } from '@/components/shared/distance-unit-provider';

// How a client component writes the machine settings of a cardio exercise
// (issue #558, slice 3): the reader's locale, the speed in the user's
// distance unit (km/h or mph) and the two catalog entries for the incline
// and the resistance level. One hook, so the workout card, the live session
// and the history cannot word them differently.
export function useMachineSettingsFormat(): Required<MachineSettingsFormatOptions> {
  const locale = useLocale();
  const distanceUnit = useDistanceUnit();
  const common = useTranslations('common');
  return useMemo(
    () => ({
      locale,
      distanceUnit,
      incline: (value: string) => common('units.incline', { value }),
      level: (value: string) => common('units.level', { value }),
    }),
    [locale, distanceUnit, common],
  );
}
