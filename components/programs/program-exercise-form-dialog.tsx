'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import type {
  Exercise,
  MuscleGroup,
  ProgramExercise,
  SetAutoregulationMode,
} from '@/lib/prisma-client';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EffortInput } from '@/components/shared/effort-input';
import { useEffortScale } from '@/components/shared/effort-scale-provider';
import { effortRange } from '@/lib/effort';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  programExerciseInputSchema,
  type ProgramExerciseInput,
} from '@/lib/schemas/program-exercise';
import { muscleGroupMessageKeys } from '@/i18n/enum-keys';
import { useExerciseName } from '@/components/shared/use-exercise-name';
import { addedExerciseTargets } from '@/lib/freestyle';
import {
  distanceMToInput,
  distanceUnitLabel,
  maxTargetDistance,
  durationSecToMinutesInput,
  isCardioExercise,
  distanceInputToM,
  heartRateInputsToRange,
  minutesInputToDurationSec,
  optionalIntInput,
  TARGET_HR_MAX,
  TARGET_HR_MIN,
  TARGET_RPE_MAX,
  TARGET_RPE_MIN,
} from '@/lib/cardio-target';
import {
  inclineInputToPct,
  MACHINE_INCLINE_PCT_MAX,
  MACHINE_INCLINE_PCT_MIN,
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  machineSettingsToInputs,
  maxMachineSpeed,
  resistanceInputToLevel,
  speedInputToKmh,
  speedUnitLabel,
} from '@/lib/cardio-machine';
import { machineTargetSettings } from '@/lib/cardio-target';
import { useDistanceUnit } from '@/components/shared/distance-unit-provider';

interface CreateProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'create';
  workoutId: string;
  catalog: Exercise[];
}

interface EditProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'edit';
  programExercise: ProgramExercise & { exercise: Exercise };
  catalog: Exercise[];
}

type Props = CreateProps | EditProps;

const DEFAULT_VALUES: ProgramExerciseInput = {
  exerciseId: '',
  targetSets: 4,
  targetRepsMin: 8,
  targetRepsMax: 10,
  targetRIR: 2,
  restSec: 90,
  autoregulationMode: 'PRESERVE_RIR',
  fatigueRate: null,
  loadAdjustmentPct: null,
  tempo: '',
  notes: '',
};

// Value of an optional number field ("Auto" when empty). react-hook-form also
// runs setValueAs on the default value, so a null default must stay null:
// Number(null) is 0, which the schema refuses, and the form then failed to
// save without showing an error on a row whose two overrides were never set
// (every new row, and every cardio row, whose override fields are hidden).
function optionalNumber(value: unknown): number | null {
  return value === '' || value == null ? null : Number(value);
}

export function ProgramExerciseFormDialog(props: Props) {
  const t = useTranslations('programs.exercise');
  const locale = useLocale();
  const exerciseT = useTranslations('exercises');
  const common = useTranslations('common');
  const exerciseName = useExerciseName();
  const router = useRouter();

  const initial: ProgramExerciseInput = useMemo(() => {
    if (props.mode === 'edit') {
      const pe = props.programExercise;
      return {
        exerciseId: pe.exerciseId,
        targetSets: pe.targetSets,
        targetRepsMin: pe.targetRepsMin,
        targetRepsMax: pe.targetRepsMax,
        targetRIR: pe.targetRIR,
        restSec: pe.restSec,
        autoregulationMode: pe.autoregulationMode,
        fatigueRate: pe.fatigueRate,
        loadAdjustmentPct: pe.loadAdjustmentPct,
        tempo: pe.tempo ?? '',
        notes: pe.notes ?? '',
      };
    }
    return DEFAULT_VALUES;
  }, [props]);

  // Cardio target (issue #558): typed as minutes and a distance, kept as raw
  // strings while typing and converted to the stored seconds and meters on
  // submit. The distance is typed in the unit the set logger uses (issues
  // #576 and #582): the user's distance unit, resolved by one rule
  // (cardioDistanceUnit) on the server page, so the two never disagree.
  const distanceUnit = useDistanceUnit();
  const distanceUnitText = distanceUnitLabel(distanceUnit, locale);
  const distanceMax = maxTargetDistance(distanceUnit);
  const initialDurationMin =
    props.mode === 'edit' ? durationSecToMinutesInput(props.programExercise.targetDurationSec) : '';
  const initialDistanceKm =
    props.mode === 'edit'
      ? distanceMToInput(props.programExercise.targetDistanceM, distanceUnit)
      : '';
  const [durationMin, setDurationMin] = useState(initialDurationMin);
  const [distanceKm, setDistanceKm] = useState(initialDistanceKm);
  // Intensity of the cardio target (issue #558, slice 2): an optional RPE
  // from 1 to 10 and an optional heart rate range in bpm, raw strings too.
  const initialRpe =
    props.mode === 'edit' && props.programExercise.targetRpe != null
      ? String(props.programExercise.targetRpe)
      : '';
  const initialHrMin =
    props.mode === 'edit' && props.programExercise.targetHrMin != null
      ? String(props.programExercise.targetHrMin)
      : '';
  const initialHrMax =
    props.mode === 'edit' && props.programExercise.targetHrMax != null
      ? String(props.programExercise.targetHrMax)
      : '';
  const [rpeInput, setRpeInput] = useState(initialRpe);
  const [hrMinInput, setHrMinInput] = useState(initialHrMin);
  const [hrMaxInput, setHrMaxInput] = useState(initialHrMax);
  // Machine settings of the cardio target (issue #558, slice 3): an optional
  // speed in the user's unit (km/h, or mph for a miles user), an optional
  // incline in percent and an optional resistance level, raw strings too.
  const speedUnitText = speedUnitLabel(distanceUnit, locale);
  const speedMax = maxMachineSpeed(distanceUnit);
  const initialMachine = machineSettingsToInputs(
    props.mode === 'edit' ? machineTargetSettings(props.programExercise) : {},
    distanceUnit,
  );
  const initialSpeed = initialMachine.speedInput;
  const initialIncline = initialMachine.inclineInput;
  const initialResistance = initialMachine.resistanceInput;
  const [speedInput, setSpeedInput] = useState(initialSpeed);
  const [inclineInput, setInclineInput] = useState(initialIncline);
  const [resistanceInput, setResistanceInput] = useState(initialResistance);
  const [cardioSubmitted, setCardioSubmitted] = useState(false);

  const form = useForm<ProgramExerciseInput>({
    resolver: zodResolver(programExerciseInputSchema),
    defaultValues: initial,
  });

  // The effort target is typed on the user's scale (issue #390) and written
  // to the form as the stored RIR.
  const effortScale = useEffortScale();
  const watchedRir = form.watch('targetRIR');

  // The target is required. An emptied or invalid field holds NaN, which the
  // schema refuses, so the form cannot save a target the field does not show
  // (an empty string would be coerced to RIR 0, a maximal effort).
  function setTargetRir(rir: number | null) {
    form.setValue('targetRIR', rir ?? Number.NaN, {
      shouldDirty: true,
      shouldValidate: form.formState.isSubmitted,
    });
  }

  useEffect(() => {
    if (props.open) {
      form.reset(initial);
      setDurationMin(initialDurationMin);
      setDistanceKm(initialDistanceKm);
      setRpeInput(initialRpe);
      setHrMinInput(initialHrMin);
      setHrMaxInput(initialHrMax);
      setSpeedInput(initialSpeed);
      setInclineInput(initialIncline);
      setResistanceInput(initialResistance);
      setCardioSubmitted(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, initial]);

  function findExercise(exerciseId: string): Exercise | undefined {
    const fromCatalog = props.catalog.find((e) => e.id === exerciseId);
    if (fromCatalog) return fromCatalog;
    return props.mode === 'edit' && props.programExercise.exerciseId === exerciseId
      ? props.programExercise.exercise
      : undefined;
  }

  // A cardio exercise is prescribed by duration and distance (issue #558):
  // the strength fields are hidden for it and the two cardio fields shown.
  const watchedExerciseId = form.watch('exerciseId');
  const selectedExercise = findExercise(watchedExerciseId);
  const isCardio = selectedExercise ? isCardioExercise(selectedExercise) : false;
  const durationSec = minutesInputToDurationSec(durationMin);
  // A field left as it was shown keeps the stored meters: a 5000 m target
  // reads "3.11" in miles, and saving the row again must not turn it into the
  // 5005 m that 3.11 mi converts to.
  const distanceM = distanceInputToM(
    distanceKm,
    distanceUnit,
    props.mode === 'edit' ? [props.programExercise.targetDistanceM] : [],
  );
  // Both intensity targets are optional: null is an empty field, undefined a
  // value the schema would refuse (a half or reversed heart rate range too).
  const targetRpe = optionalIntInput(rpeInput, TARGET_RPE_MIN, TARGET_RPE_MAX);
  const hrRange = heartRateInputsToRange(hrMinInput, hrMaxInput);
  const durationInvalid = cardioSubmitted && durationSec === null;
  const distanceInvalid = cardioSubmitted && distanceM === undefined;
  const rpeInvalid = cardioSubmitted && targetRpe === undefined;
  const hrInvalid = cardioSubmitted && hrRange === undefined;
  // The machine settings are optional too. A speed left as it was shown keeps
  // the stored km/h (a 5 km/h target reads "3.11" in mph).
  const targetSpeedKmh = speedInputToKmh(
    speedInput,
    distanceUnit,
    props.mode === 'edit' ? [props.programExercise.targetSpeedKmh] : [],
  );
  const targetInclinePct = inclineInputToPct(inclineInput);
  const targetResistanceLevel = resistanceInputToLevel(resistanceInput);
  const speedInvalid = cardioSubmitted && targetSpeedKmh === undefined;
  const inclineInvalid = cardioSubmitted && targetInclinePct === undefined;
  const resistanceInvalid = cardioSubmitted && targetResistanceLevel === undefined;

  // When an exercise is selected from the catalog, we pre-fill restSec
  // with its defaultRestSec (only in create mode).
  function handleExerciseChange(exerciseId: string) {
    const previous = findExercise(form.getValues('exerciseId'));
    form.setValue('exerciseId', exerciseId, { shouldValidate: true });
    const exo = findExercise(exerciseId);
    if (!exo) return;
    if (props.mode === 'create') form.setValue('restSec', exo.defaultRestSec);
    // Switching between a cardio and a strength exercise: the strength fields
    // hidden for cardio must still hold values the schema accepts, and the
    // ones shown again must not be the cardio placeholders. Cardio takes the
    // repo rule (one continuous effort is one set, lib/freestyle), strength
    // the defaults of a new row.
    const wasCardio = previous ? isCardioExercise(previous) : false;
    const nowCardio = isCardioExercise(exo);
    if (nowCardio && !wasCardio) {
      const targets = addedExerciseTargets(exo);
      form.setValue('targetSets', targets.targetSets);
      form.setValue('targetRepsMin', targets.targetRepsMin);
      form.setValue('targetRepsMax', targets.targetRepsMax);
      form.setValue('targetRIR', targets.targetRIR);
      form.setValue('tempo', '');
    } else if (!nowCardio && wasCardio) {
      form.setValue('targetSets', DEFAULT_VALUES.targetSets);
      form.setValue('targetRepsMin', DEFAULT_VALUES.targetRepsMin);
      form.setValue('targetRepsMax', DEFAULT_VALUES.targetRepsMax);
      form.setValue('targetRIR', DEFAULT_VALUES.targetRIR);
    }
  }

  async function onSubmit(values: ProgramExerciseInput) {
    // The cardio target is validated here, not by the form schema: its two
    // fields are typed in minutes and the user's distance unit and only exist for a cardio
    // exercise. Duration is required; distance, RPE, heart rate and the
    // machine settings (speed, incline, resistance level) are optional.
    // One exception: a cardio row saved before targets existed has none, and
    // it can still be edited (its notes, say) with every field left empty; no
    // target is sent and the row keeps reading as cardio without a target.
    let cardioTarget: {
      targetDurationSec?: number;
      targetDistanceM?: number | null;
      targetRpe?: number | null;
      targetHrMin?: number | null;
      targetHrMax?: number | null;
      targetSpeedKmh?: number | null;
      targetInclinePct?: number | null;
      targetResistanceLevel?: number | null;
    } = {};
    const untouchedLegacyCardio =
      props.mode === 'edit' &&
      props.programExercise.targetDurationSec == null &&
      values.exerciseId === props.programExercise.exerciseId &&
      durationMin.trim() === '' &&
      distanceKm.trim() === '' &&
      rpeInput.trim() === '' &&
      hrMinInput.trim() === '' &&
      hrMaxInput.trim() === '' &&
      speedInput.trim() === '' &&
      inclineInput.trim() === '' &&
      resistanceInput.trim() === '';
    if (isCardio && !untouchedLegacyCardio) {
      setCardioSubmitted(true);
      if (
        durationSec === null ||
        distanceM === undefined ||
        targetRpe === undefined ||
        hrRange === undefined ||
        targetSpeedKmh === undefined ||
        targetInclinePct === undefined ||
        targetResistanceLevel === undefined
      ) {
        return;
      }
      cardioTarget = {
        targetDurationSec: durationSec,
        targetDistanceM: distanceM,
        targetRpe,
        targetHrMin: hrRange?.min ?? null,
        targetHrMax: hrRange?.max ?? null,
        targetSpeedKmh,
        targetInclinePct,
        targetResistanceLevel,
      };
    }
    const url =
      props.mode === 'edit'
        ? `/api/program-exercises/${props.programExercise.id}`
        : `/api/workouts/${props.workoutId}/program-exercises`;
    const method = props.mode === 'edit' ? 'PUT' : 'POST';

    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...values,
        ...cardioTarget,
        tempo: values.tempo || null,
        notes: values.notes || null,
      }),
    });
    if (!res.ok) {
      toast.error(res.status === 409 ? t('duplicate') : t('saveError'));
      return;
    }
    toast.success(props.mode === 'edit' ? t('updated') : t('added'));
    props.onOpenChange(false);
    router.refresh();
  }

  // Group the catalog by muscleGroup for the dropdown list.
  const grouped = useMemo(() => {
    const out = new Map<string, Exercise[]>();
    for (const ex of props.catalog) {
      const key = ex.muscleGroup;
      if (!out.has(key)) out.set(key, []);
      out.get(key)!.push(ex);
    }
    return Array.from(out.entries());
  }, [props.catalog]);

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{props.mode === 'edit' ? t('edit') : t('add')}</DialogTitle>
        </DialogHeader>

        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4" noValidate>
          <div className="space-y-2">
            <Label htmlFor="exerciseId">{t('add')}</Label>
            <Select value={form.watch('exerciseId')} onValueChange={handleExerciseChange}>
              <SelectTrigger id="exerciseId">
                <SelectValue placeholder={t('choose')} />
              </SelectTrigger>
              <SelectContent>
                {grouped.map(([group, list]) => (
                  <SelectGroup key={group}>
                    <SelectLabel>
                      {exerciseT(`muscleGroups.${muscleGroupMessageKeys[group as MuscleGroup]}`)}
                    </SelectLabel>
                    {list.map((ex) => (
                      <SelectItem key={ex.id} value={ex.id}>
                        {exerciseName(ex.name)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
            {form.formState.errors.exerciseId && (
              <p className="text-sm text-destructive">{form.formState.errors.exerciseId.message}</p>
            )}
          </div>

          {isCardio ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="targetDurationMin">{t('cardioDuration')}</Label>
                  <Input
                    id="targetDurationMin"
                    type="number"
                    inputMode="decimal"
                    min="1"
                    max="1440"
                    step="1"
                    value={durationMin}
                    onChange={(e) => setDurationMin(e.target.value)}
                    aria-invalid={durationInvalid ? true : undefined}
                  />
                  {durationInvalid && (
                    <p className="text-sm text-destructive">{t('cardioDurationError')}</p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="targetDistanceKm">
                    {t('cardioDistance', { unit: distanceUnitText })}
                  </Label>
                  <Input
                    id="targetDistanceKm"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    max={distanceMax}
                    step="0.01"
                    value={distanceKm}
                    onChange={(e) => setDistanceKm(e.target.value)}
                    aria-invalid={distanceInvalid ? true : undefined}
                  />
                  {distanceInvalid && (
                    <p className="text-sm text-destructive">
                      {t('cardioDistanceError', {
                        max: String(distanceMax),
                        unit: distanceUnitText,
                      })}
                    </p>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="targetRpe">{t('cardioRpe')}</Label>
                <Input
                  id="targetRpe"
                  type="number"
                  inputMode="numeric"
                  min={TARGET_RPE_MIN}
                  max={TARGET_RPE_MAX}
                  step="1"
                  value={rpeInput}
                  onChange={(e) => setRpeInput(e.target.value)}
                  aria-invalid={rpeInvalid ? true : undefined}
                  aria-describedby="targetRpeHint"
                />
                <p id="targetRpeHint" className="text-xs text-muted-foreground">
                  {t('cardioRpeHint')}
                </p>
                {rpeInvalid && <p className="text-sm text-destructive">{t('cardioRpeError')}</p>}
              </div>
              <div className="space-y-2">
                <div className="grid grid-cols-2 items-end gap-3">
                  <div className="space-y-2">
                    <Label htmlFor="targetHrMin">{t('cardioHrMin')}</Label>
                    <Input
                      id="targetHrMin"
                      type="number"
                      inputMode="numeric"
                      min={TARGET_HR_MIN}
                      max={TARGET_HR_MAX}
                      step="1"
                      value={hrMinInput}
                      onChange={(e) => setHrMinInput(e.target.value)}
                      aria-invalid={hrInvalid ? true : undefined}
                      aria-describedby={hrInvalid ? 'targetHrError' : undefined}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="targetHrMax">{t('cardioHrMax')}</Label>
                    <Input
                      id="targetHrMax"
                      type="number"
                      inputMode="numeric"
                      min={TARGET_HR_MIN}
                      max={TARGET_HR_MAX}
                      step="1"
                      value={hrMaxInput}
                      onChange={(e) => setHrMaxInput(e.target.value)}
                      aria-invalid={hrInvalid ? true : undefined}
                      aria-describedby={hrInvalid ? 'targetHrError' : undefined}
                    />
                  </div>
                </div>
                {hrInvalid && (
                  <p id="targetHrError" className="text-sm text-destructive">
                    {t('cardioHrError', { min: TARGET_HR_MIN, max: TARGET_HR_MAX })}
                  </p>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="targetSpeed">{t('cardioSpeed', { unit: speedUnitText })}</Label>
                  <Input
                    id="targetSpeed"
                    type="number"
                    inputMode="decimal"
                    min="0"
                    max={speedMax}
                    step="0.1"
                    value={speedInput}
                    onChange={(e) => setSpeedInput(e.target.value)}
                    aria-invalid={speedInvalid ? true : undefined}
                  />
                  {speedInvalid && (
                    <p className="text-sm text-destructive">
                      {t('cardioSpeedError', { max: String(speedMax), unit: speedUnitText })}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="targetIncline">{t('cardioIncline')}</Label>
                  <Input
                    id="targetIncline"
                    type="number"
                    inputMode="decimal"
                    min={MACHINE_INCLINE_PCT_MIN}
                    max={MACHINE_INCLINE_PCT_MAX}
                    step="0.5"
                    value={inclineInput}
                    onChange={(e) => setInclineInput(e.target.value)}
                    aria-invalid={inclineInvalid ? true : undefined}
                  />
                  {inclineInvalid && (
                    <p className="text-sm text-destructive">
                      {t('cardioInclineError', {
                        min: MACHINE_INCLINE_PCT_MIN,
                        max: MACHINE_INCLINE_PCT_MAX,
                      })}
                    </p>
                  )}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="targetResistance">{t('cardioResistance')}</Label>
                <Input
                  id="targetResistance"
                  type="number"
                  inputMode="numeric"
                  min={MACHINE_RESISTANCE_MIN}
                  max={MACHINE_RESISTANCE_MAX}
                  step="1"
                  value={resistanceInput}
                  onChange={(e) => setResistanceInput(e.target.value)}
                  aria-invalid={resistanceInvalid ? true : undefined}
                />
                {resistanceInvalid && (
                  <p className="text-sm text-destructive">
                    {t('cardioResistanceError', {
                      min: MACHINE_RESISTANCE_MIN,
                      max: MACHINE_RESISTANCE_MAX,
                    })}
                  </p>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="targetSets">{t('sets')}</Label>
                  <Input
                    id="targetSets"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={20}
                    {...form.register('targetSets')}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="targetRIR">{effortScale}</Label>
                  <EffortInput
                    id="targetRIR"
                    rir={
                      typeof watchedRir === 'number' && Number.isFinite(watchedRir)
                        ? watchedRir
                        : null
                    }
                    aria-invalid={form.formState.errors.targetRIR ? true : undefined}
                    onRirChange={(rir) => setTargetRir(rir)}
                    onInvalidEntry={() => setTargetRir(null)}
                  />
                  {form.formState.errors.targetRIR && (
                    <p className="text-sm text-destructive">
                      {t('effortRange', effortRange(effortScale))}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="targetRepsMin">{t('repsMin')}</Label>
                  <Input
                    id="targetRepsMin"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={50}
                    {...form.register('targetRepsMin')}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="targetRepsMax">{t('repsMax')}</Label>
                  <Input
                    id="targetRepsMax"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={50}
                    {...form.register('targetRepsMax')}
                  />
                  {form.formState.errors.targetRepsMax && (
                    <p className="text-sm text-destructive">
                      {form.formState.errors.targetRepsMax.message}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="restSec">{t('rest')}</Label>
                  <Input
                    id="restSec"
                    type="number"
                    inputMode="numeric"
                    min={15}
                    max={600}
                    {...form.register('restSec')}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="tempo">{t('tempo')}</Label>
                  <Input id="tempo" placeholder="3-1-1-0" {...form.register('tempo')} />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="autoregulationMode">{t('autoregulationMode')}</Label>
                <Select
                  value={form.watch('autoregulationMode') ?? 'PRESERVE_RIR'}
                  onValueChange={(value) =>
                    form.setValue('autoregulationMode', value as SetAutoregulationMode)
                  }
                >
                  <SelectTrigger id="autoregulationMode">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PRESERVE_RIR">{t('preserveRir')}</SelectItem>
                    <SelectItem value="PRESERVE_REPS">{t('preserveReps')}</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {form.watch('autoregulationMode') === 'PRESERVE_REPS'
                    ? t('preserveRepsHelp')
                    : t('preserveRirHelp')}
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="fatigueRate">{t('fatigueRate')}</Label>
                  <Input
                    id="fatigueRate"
                    type="number"
                    inputMode="decimal"
                    min="0.25"
                    max="2"
                    step="0.05"
                    placeholder={t('automatic')}
                    {...form.register('fatigueRate', {
                      setValueAs: optionalNumber,
                    })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="loadAdjustmentPct">{t('loadAdjustment')}</Label>
                  <Input
                    id="loadAdjustmentPct"
                    type="number"
                    inputMode="decimal"
                    min="1"
                    max="5"
                    step="0.1"
                    placeholder={t('automatic')}
                    {...form.register('loadAdjustmentPct', {
                      setValueAs: optionalNumber,
                    })}
                  />
                </div>
              </div>
            </>
          )}

          <div className="space-y-2">
            <Label htmlFor="notes">{t('notes')}</Label>
            <Textarea id="notes" rows={2} {...form.register('notes')} />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => props.onOpenChange(false)}
              disabled={form.formState.isSubmitting}
            >
              {common('actions.cancel')}
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting
                ? common('actions.saving')
                : props.mode === 'edit'
                  ? common('actions.save')
                  : common('actions.add')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
