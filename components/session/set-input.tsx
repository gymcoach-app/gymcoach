'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { aiErrorMessage, type AiErrorFields } from '@/lib/ai-error-message';
import { Check, Minus, Plus } from 'lucide-react';
import type { Exercise, ProgramExercise, WeightUnit } from '@/lib/prisma-client';
import {
  displayIncrement,
  fromDisplayWeight,
  roundWeight,
  toDisplayWeight,
  unitLabel,
} from '@/lib/units';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { suggestNextWeight, weightIncrement, type ReadinessSignal } from '@/lib/progression';
import {
  distanceToM,
  formatDuration,
  MAX_DISTANCE_M,
  parseDurationToSec,
  type DistanceUnit,
} from '@/lib/cardio';
import {
  cardioTargetLoggerInputs,
  cardioTargetMachineInputs,
  distanceMToInput,
  distanceUnitLabel,
  formatCardioIntensity,
  maxTargetDistance,
} from '@/lib/cardio-target';
import {
  EMPTY_MACHINE_INPUTS,
  MACHINE_INCLINE_PCT_MAX,
  MACHINE_INCLINE_PCT_MIN,
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  machineInputsToSettings,
  machineSettingsToInputs,
  maxMachineSpeed,
  speedUnitLabel,
  type MachineSettingsInputs,
} from '@/lib/cardio-machine';
import { useDistanceUnit } from '@/components/shared/distance-unit-provider';
import { parseSetShorthand, rpeToRir } from '@/lib/set-shorthand';
import type { SetParseResult } from '@/lib/schemas/set-parse';
import { effortOptions, effortTone, effortValue, formatEffort, type EffortTone } from '@/lib/effort';
import { useEffortScale } from '@/components/shared/effort-scale-provider';
import { PlateCalculator } from '@/components/session/plate-calculator';
import { WarmupCalculator } from '@/components/session/warmup-calculator';
import type { PendingSet } from '@/lib/indexeddb';
import type { SerializedLastPerformance } from './session-runner';
import type { IntraSetRecommendation } from '@/lib/intra-set-autoregulation';
import type { ReturnRecommendation } from '@/lib/return-to-training';
import {
  constrainGymWeight,
  constrainGymWeightAtOrBelow,
  type GymLoadConstraints,
} from '@/lib/gym-loads';

interface Props {
  programExercise: ProgramExercise & { exercise: Exercise };
  existingSets: PendingSet[];
  lastPerformance: SerializedLastPerformance | undefined;
  readiness: ReadinessSignal | null;
  // True while a planned deload week is active (issue #112).
  deloadActive: boolean;
  unit: WeightUnit;
  recommendation?: IntraSetRecommendation | null;
  returnRecommendation?: ReturnRecommendation | null;
  loadConstraints?: GymLoadConstraints | null;
  equipmentOptions?: { id: string; name: string }[];
  onSubmit: (values: {
    weight: number;
    reps: number;
    rir: number | null;
    durationSec: number | null;
    distanceM: number | null;
    // Machine settings of a cardio set (issue #558, slice 3), null when the
    // field was left empty and on a strength set.
    speedKmh: number | null;
    inclinePct: number | null;
    resistanceLevel: number | null;
    isWarmup: boolean;
    isDropSet: boolean;
    notes: string | null;
    gymEquipmentId?: string | null;
  }) => Promise<void>;
}

interface FormState extends MachineSettingsInputs {
  weight: number;
  reps: number;
  rir: number | null;
  // Cardio inputs (issue #133), kept as raw strings while typing: duration as
  // "mm:ss" (or plain minutes) and distance in the user's distance unit
  // (issue #582). Empty on strength exercises.
  durationInput: string;
  distanceInput: string;
  // The machine settings (issue #558, slice 3) come from MachineSettingsInputs:
  // speed in the user's unit, incline in percent, resistance level, raw
  // strings like the two above and all optional.
  isWarmup: boolean;
  isDropSet: boolean;
  notes: string;
}

const RIR_OPTIONS = [0, 1, 2, 3];

// Colour band under each effort chip (issue #390), keyed on the stored RIR so
// RIR 0 and RPE 10 share the same colour.
const EFFORT_TONE_CLASSES: Record<EffortTone, string> = {
  max: 'border-b-rose-500',
  hard: 'border-b-orange-500',
  moderate: 'border-b-amber-500',
  easy: 'border-b-emerald-500',
};

// The validated parse the API returns (issue #210). Re-using the schema's type
// keeps the client's narrowing in lockstep with the server contract.
type ParsedSetFill = SetParseResult;

export function SetInput({
  programExercise,
  existingSets,
  lastPerformance,
  readiness,
  deloadActive,
  unit,
  recommendation = null,
  returnRecommendation = null,
  loadConstraints = null,
  equipmentOptions = [],
  onSubmit,
}: Props) {
  const t = useTranslations('session.input');
  const autoT = useTranslations('session.autoregulation');
  const common = useTranslations('common');
  const effortScale = useEffortScale();
  const locale = useLocale();
  // Cardio distance is typed and shown in the user's unit (issue #582); the
  // set is stored in meters whatever the unit.
  const distanceUnit = useDistanceUnit();
  // Pre-fill: last set of this exercise in the current session,
  // otherwise the last performance, otherwise defaults.
  const initial = computeInitial(
    programExercise,
    existingSets,
    lastPerformance,
    readiness,
    deloadActive,
    recommendation,
    returnRecommendation,
    loadConstraints,
    distanceUnit,
  );
  const [form, setForm] = useState<FormState>(initial);
  const [submitting, setSubmitting] = useState(false);
  const [quickEntry, setQuickEntry] = useState('');
  // Opt-in AI free-text parse (issue #210): a DELIBERATE action that fills the
  // form for the user to confirm. The deterministic shorthand above stays the
  // primary fast path; this never auto-logs and never blocks normal logging.
  const [aiText, setAiText] = useState('');
  const [aiParsing, setAiParsing] = useState(false);
  const [aiHint, setAiHint] = useState<string | null>(null);
  // Meters of the last AI-parsed cardio distance: the field shows it rounded
  // in the user's unit, and logging it untouched stores these exact meters.
  const [parsedDistanceM, setParsedDistanceM] = useState<number | null>(null);
  const [gymEquipmentId, setGymEquipmentId] = useState('');

  // Re-init when the exercise changes or a set changes. exerciseId is part of
  // the key because an in-session replace keeps the program row id.
  useEffect(() => {
    setForm(
      computeInitial(
        programExercise,
        existingSets,
        lastPerformance,
        readiness,
        deloadActive,
        recommendation,
        returnRecommendation,
        loadConstraints,
        distanceUnit,
      ),
    );
    setQuickEntry('');
    setAiText('');
    setAiHint(null);
    setParsedDistanceM(null);
    const recentEquipmentId = existingSets.at(-1)?.gymEquipmentId ?? '';
    setGymEquipmentId(
      equipmentOptions.some((equipment) => equipment.id === recentEquipmentId)
        ? recentEquipmentId
        : '',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programExercise.id, programExercise.exerciseId, existingSets.length]);

  // A selected machine the gym no longer offers (issue #326: the server dropped
  // it from a saved set and the runner withdrew it) must not be resent.
  useEffect(() => {
    if (gymEquipmentId && !equipmentOptions.some((equipment) => equipment.id === gymEquipmentId)) {
      setGymEquipmentId('');
    }
  }, [equipmentOptions, gymEquipmentId]);

  const incrementKg = weightIncrement(programExercise.exercise.category);
  // Increment shown in the user's unit (clean plate jumps), applied to the
  // kg-stored weight. The form value stays in kg; only display/input convert.
  const stepDisplay = displayIncrement(incrementKg, unit);
  const stepKg = fromDisplayWeight(stepDisplay, unit);
  // Show the kg-stored weight in the user's unit. KG renders the raw value
  // (unchanged behavior); LB shows a rounded conversion.
  const displayWeight =
    unit === 'LB' ? roundWeight(toDisplayWeight(form.weight, unit), 1) : form.weight;

  function adjustWeight(delta: number) {
    setForm((f) => ({
      ...f,
      weight: Math.max(
        0,
        constrainGymWeight(+(f.weight + delta).toFixed(2), f.weight, loadConstraints),
      ),
    }));
  }
  function adjustReps(delta: number) {
    setForm((f) => ({ ...f, reps: Math.max(0, f.reps + delta) }));
  }

  // Quick entry: parse shorthand like "100x8@9" and fill the classic fields.
  // The user still confirms with the log button; the classic fields keep
  // working unchanged.
  function handleQuickEntry(value: string) {
    setQuickEntry(value);
    const parsed = parseSetShorthand(value);
    if (!parsed) return;
    setForm((f) => ({
      ...f,
      // The shorthand weight is typed in the user's display unit, exactly
      // like the classic weight field.
      weight: fromDisplayWeight(parsed.weight, unit),
      reps: parsed.reps,
      rir: parsed.rpe !== undefined ? rpeToRir(parsed.rpe) : f.rir,
    }));
  }

  const quickEntryInvalid = quickEntry.trim() !== '' && parseSetShorthand(quickEntry) === null;

  // Opt-in AI parse: POST the free text, then FILL the form from the validated
  // result for the user to confirm. Never logs. On any failure (null parse,
  // wrong shape, network error) it fills nothing and shows a small hint - the
  // model output is untrusted, so the UI degrades gracefully and never crashes.
  async function handleAiParse() {
    const text = aiText.trim();
    if (!text || aiParsing) return;
    setAiParsing(true);
    setAiHint(null);
    try {
      const res = await fetch('/api/sets/parse', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exerciseId: programExercise.exercise.id, text }),
      });
      if (!res.ok) {
        // A provider failure carries a code: say what to fix instead of
        // blaming the text.
        const failure = (await res.json().catch(() => ({}))) as AiErrorFields;
        setAiHint(aiErrorMessage(common, failure) ?? t('parseError'));
        return;
      }
      const data = (await res.json()) as { parsed: ParsedSetFill | null };
      const parsed = data.parsed;
      if (!parsed) {
        setAiHint(t('parseError'));
        return;
      }
      if (parsed.kind === 'cardio') {
        if (!isCardio) {
          setAiHint(t('parseError'));
          return;
        }
        setForm((f) => ({
          ...f,
          durationInput: formatDuration(parsed.durationSec),
          distanceInput: distanceMToInput(parsed.distanceM, distanceUnit),
        }));
        setParsedDistanceM(parsed.distanceM ?? null);
      } else {
        if (isCardio) {
          setAiHint(t('parseError'));
          return;
        }
        setForm((f) => ({
          ...f,
          // The model returns the weight in the user's display unit, like the
          // shorthand parser; convert to the kg the form stores.
          weight: fromDisplayWeight(parsed.weight, unit),
          reps: parsed.reps,
          // Clamp the parsed RIR to the selectable button range so a model
          // value of 4-5 maps to the closest option instead of leaving no
          // button highlighted (the set API still accepts 0-5).
          rir:
            parsed.rir != null ? Math.min(parsed.rir, RIR_OPTIONS[RIR_OPTIONS.length - 1]!) : f.rir,
        }));
      }
    } catch {
      setAiHint(t('parseError'));
    } finally {
      setAiParsing(false);
    }
  }

  // Cardio mode (issue #133): the logger swaps weight/reps for duration and
  // optional distance. The set is stored with weight = 0 / reps = 1 (the API
  // normalizes them too) and the UI never shows those fields for CARDIO.
  const isCardio = programExercise.exercise.category === 'CARDIO';
  const durationSec = parseDurationToSec(form.durationInput);
  const durationInvalid = form.durationInput.trim() !== '' && durationSec === null;
  const distanceValue = parseFloat(form.distanceInput);
  const hasDistance = form.distanceInput.trim() !== '';
  // Typed distance to meters, converted once. A field still showing the value
  // it was filled from (the previous set, the row's target, an AI parse) keeps
  // those stored meters, so logging a prefilled distance never drifts.
  const distanceM =
    hasDistance && Number.isFinite(distanceValue) && distanceValue > 0
      ? distanceToM(distanceValue, distanceUnit, [
          ...existingSets.map((s) => s.distanceM),
          programExercise.targetDistanceM,
          parsedDistanceM,
        ])
      : null;
  const distanceInvalid =
    hasDistance &&
    (!Number.isFinite(distanceValue) ||
      distanceValue < 0 ||
      (distanceM != null && distanceM > MAX_DISTANCE_M));
  const distanceUnitText = distanceUnitLabel(distanceUnit, locale);
  // Machine settings (issue #558, slice 3): three optional fields. A speed
  // still showing the value it was filled from (the previous set, the row's
  // target) keeps that stored km/h, like the distance above.
  const machine = machineInputsToSettings(form, distanceUnit, [
    ...existingSets.map((s) => s.speedKmh),
    programExercise.targetSpeedKmh,
  ]);
  const machineInvalid = isCardio && machine === undefined;
  const speedUnitText = speedUnitLabel(distanceUnit, locale);
  const cardioInvalid = isCardio && (durationSec === null || distanceInvalid || machineInvalid);
  // Intensity of the row's cardio target (issue #558, slice 2): the RPE and
  // the heart rate range to hold, shown next to the inputs. The logger has no
  // field for either, so they are a reminder, not a prefill.
  const cardioIntensity = isCardio
    ? formatCardioIntensity(programExercise, {
        bpm: (value) => common('units.bpm', { value }),
      })
    : null;

  async function handleValidate() {
    if (cardioInvalid) return;
    setSubmitting(true);
    try {
      const values = isCardio
        ? {
            weight: 0,
            reps: 1,
            rir: null,
            durationSec: durationSec!,
            distanceM,
            speedKmh: machine?.speedKmh ?? null,
            inclinePct: machine?.inclinePct ?? null,
            resistanceLevel: machine?.resistanceLevel ?? null,
            isWarmup: false,
            isDropSet: false,
            notes: form.notes.trim() || null,
          }
        : {
            weight: form.weight,
            reps: form.reps,
            rir: form.rir,
            durationSec: null,
            distanceM: null,
            speedKmh: null,
            inclinePct: null,
            resistanceLevel: null,
            isWarmup: form.isWarmup,
            isDropSet: form.isDropSet,
            notes: form.notes.trim() || null,
          };
      await onSubmit(
        equipmentOptions.length > 0
          ? { ...values, gymEquipmentId: gymEquipmentId || null }
          : values,
      );
      // The transition animation to the rest timer is handled by the parent.
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardContent className="flex flex-col gap-4 pt-6">
        {recommendation && !isCardio && (
          <div className="rounded-md border border-primary/30 bg-primary/5 p-3">
            <p className="text-xs font-medium uppercase text-muted-foreground">
              {autoT('nextSet')}
            </p>
            <p className="mt-1 text-lg font-semibold">
              {unit === 'LB'
                ? roundWeight(toDisplayWeight(recommendation.weight, unit), 1)
                : recommendation.weight}{' '}
              {unitLabel(unit)} × {recommendation.reps} · {formatEffort(effortScale, recommendation.rir)}
            </p>
            <p className="text-xs text-muted-foreground">
              {autoT(`reasons.${recommendation.reason}`, { scale: effortScale })}
            </p>
          </div>
        )}
        {/* Opt-in AI free-text parse (issue #210): fills the form below from a
            plain-language description. Deliberate action, never auto-logs. */}
        <div className="space-y-1">
          <Label
            htmlFor="ai-parse"
            className="text-xs uppercase tracking-wide text-muted-foreground"
          >
            {t('describe')}
          </Label>
          <div className="flex items-center gap-2">
            <Input
              id="ai-parse"
              type="text"
              inputMode="text"
              autoComplete="off"
              value={aiText}
              onChange={(e) => {
                setAiText(e.target.value);
                if (aiHint) setAiHint(null);
              }}
              placeholder={isCardio ? t('cardioExample') : t('strengthExample')}
            />
            <Button
              type="button"
              variant="secondary"
              onClick={handleAiParse}
              disabled={aiParsing || aiText.trim() === ''}
              className="shrink-0"
            >
              {aiParsing ? t('parsing') : t('parse')}
            </Button>
          </div>
          {aiHint ? (
            <p className="text-xs text-muted-foreground">{aiHint}</p>
          ) : (
            <p className="text-xs text-muted-foreground">{t('parseHelp')}</p>
          )}
        </div>

        {equipmentOptions.length > 0 && (
          <div className="space-y-1">
            <Label
              htmlFor="gym-equipment"
              className="text-xs uppercase tracking-wide text-muted-foreground"
            >
              {t('equipment')}
            </Label>
            <select
              id="gym-equipment"
              value={gymEquipmentId}
              onChange={(event) => setGymEquipmentId(event.target.value)}
              className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
            >
              <option value="">{t('equipmentNone')}</option>
              {equipmentOptions.map((equipment) => (
                <option key={equipment.id} value={equipment.id}>
                  {equipment.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {isCardio ? (
          <>
            {cardioIntensity && (
              <p className="text-sm text-muted-foreground" data-testid="cardio-intensity-target">
                {t('cardioIntensity', { target: cardioIntensity })}
              </p>
            )}
            {/* Duration (required) */}
            <div className="space-y-1">
              <Label
                htmlFor="cardio-duration"
                className="text-xs uppercase tracking-wide text-muted-foreground"
              >
                {t('duration')}
              </Label>
              <Input
                id="cardio-duration"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={form.durationInput}
                onChange={(e) => setForm((f) => ({ ...f, durationInput: e.target.value }))}
                placeholder={t('durationExample')}
                aria-invalid={durationInvalid}
                className="h-14 text-center text-2xl font-semibold"
              />
              {durationInvalid && (
                <p className="text-xs text-muted-foreground">{t('durationError')}</p>
              )}
            </div>

            {/* Distance (optional) */}
            <div className="space-y-1">
              <Label
                htmlFor="cardio-distance"
                className="text-xs uppercase tracking-wide text-muted-foreground"
              >
                {t('distance', { unit: distanceUnitText })}
              </Label>
              <Input
                id="cardio-distance"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                value={form.distanceInput}
                onChange={(e) => setForm((f) => ({ ...f, distanceInput: e.target.value }))}
                placeholder={t('distanceExample')}
                aria-invalid={distanceInvalid}
                className="h-14 text-center text-2xl font-semibold"
              />
              {distanceInvalid && (
                <p className="text-xs text-muted-foreground">
                  {t('distanceError', {
                    max: String(maxTargetDistance(distanceUnit)),
                    unit: distanceUnitText,
                  })}
                </p>
              )}
            </div>

            {/* Machine settings (optional): speed, incline, resistance level */}
            <div className="space-y-1">
              <div className="grid grid-cols-3 gap-2">
                <div className="space-y-1">
                  <Label
                    htmlFor="cardio-speed"
                    className="text-xs uppercase tracking-wide text-muted-foreground"
                  >
                    {t('machineSpeed', { unit: speedUnitText })}
                  </Label>
                  <Input
                    id="cardio-speed"
                    type="text"
                    inputMode="decimal"
                    autoComplete="off"
                    value={form.speedInput}
                    onChange={(e) => setForm((f) => ({ ...f, speedInput: e.target.value }))}
                    aria-invalid={machineInvalid}
                    aria-describedby={machineInvalid ? 'cardio-machine-error' : undefined}
                    className="h-11 text-center text-lg font-semibold"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="cardio-incline"
                    className="text-xs uppercase tracking-wide text-muted-foreground"
                  >
                    {t('machineIncline')}
                  </Label>
                  <Input
                    id="cardio-incline"
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    value={form.inclineInput}
                    onChange={(e) => setForm((f) => ({ ...f, inclineInput: e.target.value }))}
                    aria-invalid={machineInvalid}
                    aria-describedby={machineInvalid ? 'cardio-machine-error' : undefined}
                    className="h-11 text-center text-lg font-semibold"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="cardio-resistance"
                    className="text-xs uppercase tracking-wide text-muted-foreground"
                  >
                    {t('machineResistance')}
                  </Label>
                  <Input
                    id="cardio-resistance"
                    type="text"
                    inputMode="numeric"
                    autoComplete="off"
                    value={form.resistanceInput}
                    onChange={(e) => setForm((f) => ({ ...f, resistanceInput: e.target.value }))}
                    aria-invalid={machineInvalid}
                    aria-describedby={machineInvalid ? 'cardio-machine-error' : undefined}
                    className="h-11 text-center text-lg font-semibold"
                  />
                </div>
              </div>
              {machineInvalid && (
                <p id="cardio-machine-error" className="text-xs text-muted-foreground">
                  {t('machineError', {
                    maxSpeed: String(maxMachineSpeed(distanceUnit)),
                    unit: speedUnitText,
                    minIncline: String(MACHINE_INCLINE_PCT_MIN),
                    maxIncline: String(MACHINE_INCLINE_PCT_MAX),
                    minLevel: String(MACHINE_RESISTANCE_MIN),
                    maxLevel: String(MACHINE_RESISTANCE_MAX),
                  })}
                </p>
              )}
            </div>
          </>
        ) : (
          <>
            {/* Quick entry shorthand */}
            <div className="space-y-1">
              <Label
                htmlFor="quick-entry"
                className="text-xs uppercase tracking-wide text-muted-foreground"
              >
                {t('quickEntry')}
              </Label>
              <Input
                id="quick-entry"
                type="text"
                inputMode="text"
                autoComplete="off"
                value={quickEntry}
                onChange={(e) => handleQuickEntry(e.target.value)}
                placeholder={t('quickEntryExample', { unit: unitLabel(unit) })}
                aria-invalid={quickEntryInvalid}
              />
              {quickEntryInvalid && (
                <p className="text-xs text-muted-foreground">{t('quickEntryError')}</p>
              )}
            </div>

            {/* Load */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                  {t('load', { unit: unitLabel(unit) })}
                </Label>
                <div className="flex items-center gap-1">
                  <WarmupCalculator
                    weightKg={form.weight}
                    unit={unit}
                    barWeightsKg={loadConstraints?.barbellCompatibility
                      ? [
                          ...loadConstraints.barbellCompatibility.large.barsKg,
                          ...loadConstraints.barbellCompatibility.small.barsKg,
                        ]
                      : loadConstraints?.barWeights}
                  />
                  <PlateCalculator
                    weightKg={form.weight}
                    unit={unit}
                    barWeightsKg={loadConstraints?.barWeights}
                    plateWeightsKg={loadConstraints?.plateWeights}
                    barbellCompatibility={loadConstraints?.barbellCompatibility}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => adjustWeight(-stepKg)}
                  className="min-h-tap min-w-tap"
                  aria-label={`-${stepDisplay} ${unitLabel(unit)}`}
                >
                  <Minus className="size-5" />
                </Button>
                <Input
                  type="number"
                  inputMode="decimal"
                  step="0.1"
                  value={displayWeight}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      weight: fromDisplayWeight(parseFloat(e.target.value) || 0, unit),
                    }))
                  }
                  className="h-14 text-center text-2xl font-semibold"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => adjustWeight(stepKg)}
                  className="min-h-tap min-w-tap"
                  aria-label={`+${stepDisplay} ${unitLabel(unit)}`}
                >
                  <Plus className="size-5" />
                </Button>
              </div>
            </div>

            {/* Reps */}
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                {t('reps')}
              </Label>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => adjustReps(-1)}
                  className="min-h-tap min-w-tap"
                  aria-label={t('decreaseReps')}
                >
                  <Minus className="size-5" />
                </Button>
                <Input
                  type="number"
                  inputMode="numeric"
                  value={form.reps}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, reps: parseInt(e.target.value, 10) || 0 }))
                  }
                  className="h-14 text-center text-2xl font-semibold"
                />
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => adjustReps(1)}
                  className="min-h-tap min-w-tap"
                  aria-label={t('increaseReps')}
                >
                  <Plus className="size-5" />
                </Button>
              </div>
            </div>

            {/* Effort: RIR or RPE chips (issue #390). The form always holds
                the RIR; the scale only changes the number on each chip. */}
            <div className="space-y-2">
              <Label className="text-xs uppercase tracking-wide text-muted-foreground">
                {effortScale === 'RPE' ? t('perceivedExertion') : t('repsInReserve')}
              </Label>
              <div className="grid grid-cols-4 gap-2" data-testid="effort-chips">
                {effortOptions(effortScale, RIR_OPTIONS).map((opt) => (
                  <Button
                    key={opt}
                    type="button"
                    variant={form.rir === opt ? 'default' : 'outline'}
                    aria-pressed={form.rir === opt}
                    title={t('effortLevel', { rir: opt })}
                    aria-label={`${formatEffort(effortScale, opt)}: ${t('effortLevel', { rir: opt })}`}
                    onClick={() => setForm((f) => ({ ...f, rir: opt }))}
                    className={`min-h-tap border-b-4 text-lg font-semibold ${EFFORT_TONE_CLASSES[effortTone(opt)]}`}
                  >
                    {effortValue(effortScale, opt)}
                  </Button>
                ))}
              </div>
              {form.rir != null && (
                <p data-testid="effort-level-label" className="text-xs text-muted-foreground">
                  {formatEffort(effortScale, form.rir)}: {t('effortLevel', { rir: form.rir })}
                </p>
              )}
            </div>

            {/* Toggles */}
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <label className="flex cursor-pointer items-center gap-2">
                <Switch
                  checked={form.isDropSet}
                  disabled={returnRecommendation != null && returnRecommendation.mode !== 'normal'}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, isDropSet: v }))}
                />
                <span>{t('dropSet')}</span>
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <Switch
                  checked={form.isWarmup}
                  onCheckedChange={(v) => setForm((f) => ({ ...f, isWarmup: v }))}
                />
                <span>{t('warmup')}</span>
              </label>
            </div>
          </>
        )}

        {/* Notes */}
        <div className="space-y-2">
          <Label
            htmlFor="set-notes"
            className="text-xs uppercase tracking-wide text-muted-foreground"
          >
            {t('note')}
          </Label>
          <Textarea
            id="set-notes"
            rows={2}
            value={form.notes}
            onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
            placeholder={t('notePlaceholder')}
          />
        </div>

        <Button
          type="button"
          onClick={handleValidate}
          disabled={submitting || cardioInvalid}
          className="h-20 w-full text-lg font-semibold"
        >
          <Check className="size-6" />
          <span className="ml-2">{submitting ? common('actions.saving') : t('logSet')}</span>
        </Button>
      </CardContent>
    </Card>
  );
}

function computeInitial(
  pe: ProgramExercise & { exercise: Exercise },
  existingSets: PendingSet[],
  lastPerf: SerializedLastPerformance | undefined,
  readiness: ReadinessSignal | null,
  deloadActive: boolean,
  recommendation: IntraSetRecommendation | null = null,
  returnRecommendation: ReturnRecommendation | null = null,
  loadConstraints: GymLoadConstraints | null = null,
  distanceUnit: DistanceUnit = 'km',
): FormState {
  // Cardio exercises (issue #133): prefill the duration/distance from the
  // last cardio set of this session, otherwise from the workout row's cardio
  // target (issue #558) the way strength inputs start from their targets,
  // otherwise leave the inputs empty. The weight/reps machinery below is
  // strength-only. The machine settings (slice 3) follow the same order: the
  // last cardio set of the session, else the row's target, else empty.
  if (pe.exercise.category === 'CARDIO') {
    const lastCardio = existingSets.filter((s) => s.durationSec != null).at(-1);
    const fromTarget = cardioTargetLoggerInputs(pe, distanceUnit);
    const machineInputs = lastCardio
      ? machineSettingsToInputs(lastCardio, distanceUnit)
      : cardioTargetMachineInputs(pe, distanceUnit);
    return {
      weight: 0,
      reps: 1,
      rir: null,
      durationInput:
        lastCardio?.durationSec != null
          ? formatDuration(lastCardio.durationSec)
          : fromTarget.durationInput,
      distanceInput: lastCardio
        ? distanceMToInput(lastCardio.distanceM, distanceUnit)
        : fromTarget.distanceInput,
      ...machineInputs,
      isWarmup: false,
      isDropSet: false,
      notes: '',
    };
  }

  // 1. If a set already exists for this exercise in the current session,
  //    reuse its values (idea: you aim for the same load, adjust the reps).
  const lastInSession = existingSets.filter((s) => !s.isWarmup).at(-1);
  if (lastInSession) {
    return {
      weight: recommendation?.weight ?? lastInSession.weight,
      reps: recommendation?.reps ?? lastInSession.reps,
      rir: recommendation?.rir ?? lastInSession.rir,
      durationInput: '',
      distanceInput: '',
      ...EMPTY_MACHINE_INPUTS,
      isWarmup: false,
      isDropSet: false,
      notes: '',
    };
  }
  // 2. A return after a long break is a session-only calibration. Keep the
  //    normal progression path intact for ordinary sessions, but start this one
  //    at the conservative history/inventory value and let later sets hand off
  //    to RIR-aware intra-set autoregulation.
  if (returnRecommendation && returnRecommendation.mode !== 'normal') {
    let weight = returnRecommendation.suggestedWeight;
    if (weight == null && lastPerf) {
      const ordinary = suggestNextWeight(
        pe,
        lastPerf.sets,
        readiness,
        deloadActive,
        loadConstraints,
      );
      weight = ordinary.weight ?? lastPerf.maxWeight;
      if (
        returnRecommendation.weightCeiling != null &&
        weight > returnRecommendation.weightCeiling
      ) {
        weight = constrainGymWeightAtOrBelow(returnRecommendation.weightCeiling, loadConstraints);
      }
    }

    return {
      weight: weight ?? 0,
      reps: pe.targetRepsMin,
      rir: pe.targetRIR,
      durationInput: '',
      distanceInput: '',
      ...EMPTY_MACHINE_INPUTS,
      isWarmup: false,
      isDropSet: false,
      notes: '',
    };
  }

  // 2. Otherwise, pre-fill with the suggestion (double progression algo). If
  //    progressing, aim for the bottom of the rep range with the heavier
  //    load; otherwise try to beat the previous reps (at least match them).
  if (lastPerf) {
    const suggestion = suggestNextWeight(
      pe,
      lastPerf.sets,
      readiness,
      deloadActive,
      loadConstraints,
    );
    const initialReps =
      suggestion.reason === 'progression' ? pe.targetRepsMin : lastPerf.repsAtMaxWeight;
    return {
      weight: suggestion.weight ?? lastPerf.maxWeight,
      reps: initialReps,
      rir: pe.targetRIR,
      durationInput: '',
      distanceInput: '',
      ...EMPTY_MACHINE_INPUTS,
      isWarmup: false,
      isDropSet: false,
      notes: '',
    };
  }
  // 3. Defaults: middle of the rep range, target RIR, load 0.
  const midReps = Math.round((pe.targetRepsMin + pe.targetRepsMax) / 2);
  return {
    weight: 0,
    reps: midReps,
    rir: pe.targetRIR,
    durationInput: '',
    distanceInput: '',
    ...EMPTY_MACHINE_INPUTS,
    isWarmup: false,
    isDropSet: false,
    notes: '',
  };
}
