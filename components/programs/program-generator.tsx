'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Loader2, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import type { GeneratedProgram } from '@/lib/schemas/program-generation';
import {
  isGeneratedCardio,
  type NormalizedExerciseField,
  type ProgramAdjustment,
} from '@/lib/schemas/program-generation-normalize';
import {
  CARDIO_PRESCRIPTION_KEYS,
  GENERATED_CARDIO_FIELD,
  readCardioPrescription,
  type CardioPrescription,
} from '@/lib/schemas/cardio-target';
import { distanceUnitLabel } from '@/lib/cardio-target';
import { speedUnitLabel } from '@/lib/cardio-machine';
import { CardioPrescriptionFields } from '@/components/shared/cardio-prescription-fields';
import { PROGRAM_GOAL_MAX_LENGTH, PROGRAM_GOAL_MIN_LENGTH } from '@/lib/schemas/program-goal';
import { aiErrorMessage, type AiErrorFields } from '@/lib/ai-error-message';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { muscleGroupMessageKeys } from '@/i18n/enum-keys';
import { useEffortScale } from '@/components/shared/effort-scale-provider';
import { EffortInput } from '@/components/shared/effort-input';

type Draft = GeneratedProgram;

// A value the server moved into range (issue #601), with the names it had in
// the draft as generated, so later edits do not change what the list says.
interface ShownAdjustment extends ProgramAdjustment {
  workoutName: string;
  exerciseName: string;
}

export function ProgramGenerator() {
  const t = useTranslations('programs');
  const common = useTranslations('common');
  const exerciseT = useTranslations('exercises');
  const locale = useLocale();
  const router = useRouter();
  // The effort target is shown and typed on the user's scale and kept in the
  // draft as the stored RIR (issue #390).
  const effortScale = useEffortScale();
  const [goal, setGoal] = useState('');
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [adjustments, setAdjustments] = useState<ShownAdjustment[]>([]);

  const fieldLabel: Record<NormalizedExerciseField, string> = {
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

  async function generate() {
    setGenerating(true);
    setError(null);
    try {
      const res = await fetch('/api/programs/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ goal }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string } & AiErrorFields;
        // A provider failure carries a stable code: show its translation.
        throw new Error(aiErrorMessage(common, j) ?? j.error ?? `Error ${res.status}`);
      }
      const j = (await res.json()) as { program: Draft; adjustments?: ProgramAdjustment[] };
      setDraft(j.program);
      setAdjustments(
        (j.adjustments ?? []).map((a) => {
          const workout = j.program.workouts[a.workoutIndex];
          return {
            ...a,
            workoutName: workout?.name ?? '',
            exerciseName: workout?.exercises[a.exerciseIndex]?.name ?? '',
          };
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : t('generator.generationError'));
    } finally {
      setGenerating(false);
    }
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/programs/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(j.error ?? `Error ${res.status}`);
      }
      const j = (await res.json()) as { id: string };
      toast.success(t('created'));
      router.push(`/programs/${j.id}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('generator.saveError'));
      setSaving(false);
    }
  }

  function patchProgram(patch: Partial<Draft>) {
    setDraft((d) => (d ? { ...d, ...patch } : d));
  }

  function patchWorkout(wi: number, patch: Partial<Draft['workouts'][number]>) {
    setDraft((d) =>
      d ? { ...d, workouts: d.workouts.map((w, i) => (i === wi ? { ...w, ...patch } : w)) } : d,
    );
  }

  function patchExercise(
    wi: number,
    ei: number,
    patch: Partial<Draft['workouts'][number]['exercises'][number]>,
  ) {
    setDraft((d) => {
      if (!d) return d;
      const workouts = d.workouts.map((w, i) =>
        i !== wi
          ? w
          : { ...w, exercises: w.exercises.map((e, j) => (j === ei ? { ...e, ...patch } : e)) },
      );
      return { ...d, workouts };
    });
  }

  function removeExercise(wi: number, ei: number) {
    setDraft((d) => {
      if (!d) return d;
      const workouts = d.workouts.map((w, i) =>
        i !== wi ? w : { ...w, exercises: w.exercises.filter((_, j) => j !== ei) },
      );
      return { ...d, workouts: workouts.filter((w) => w.exercises.length > 0) };
    });
  }

  function removeWorkout(wi: number) {
    setDraft((d) => (d ? { ...d, workouts: d.workouts.filter((_, i) => i !== wi) } : d));
  }

  const num = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center gap-2">
            <Wand2 className="size-5" />
            <h2 className="text-base font-semibold">{t('generator.title')}</h2>
          </div>
          <p className="text-xs text-muted-foreground">{t('generator.description')}</p>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <Textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            rows={4}
            maxLength={PROGRAM_GOAL_MAX_LENGTH}
            placeholder={t('generator.placeholder')}
          />
          <div>
            <Button
              type="button"
              onClick={generate}
              disabled={generating || goal.trim().length < PROGRAM_GOAL_MIN_LENGTH}
              className="min-h-tap"
            >
              {generating ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  <span className="ml-2">{t('generator.generating')}</span>
                </>
              ) : (
                <>
                  <Sparkles className="size-4" />
                  <span className="ml-2">{common('actions.generate')}</span>
                </>
              )}
            </Button>
          </div>
          {error && <p className="text-sm text-rose-600">{error}</p>}
        </CardContent>
      </Card>

      {draft && (
        <Card>
          <CardHeader className="pb-3">
            <h2 className="text-base font-semibold">{t('generator.review')}</h2>
            <p className="text-xs text-muted-foreground">{t('generator.reviewDescription')}</p>
          </CardHeader>
          <CardContent className="flex flex-col gap-5">
            {adjustments.length > 0 && (
              <div
                role="status"
                className="rounded-md border border-amber-500/50 bg-amber-500/5 p-3 text-sm"
              >
                <p className="font-medium">
                  {t('generator.adjustedTitle', { count: adjustments.length })}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('generator.adjustedDescription')}
                </p>
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
                  {adjustments.map((a) => (
                    <li key={a.path}>
                      {t('generator.adjustedItem', {
                        workout: a.workoutName,
                        exercise: a.exerciseName,
                        field: fieldLabel[a.field],
                        received: a.received,
                        // A removed cardio value has nothing in its place.
                        used: a.used ?? '-',
                      })}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-sm">{t('programName')}</Label>
                <Input
                  value={draft.name}
                  onChange={(e) => patchProgram({ name: e.target.value })}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-sm">{t('phase')}</Label>
                <Input
                  value={draft.phase}
                  onChange={(e) => patchProgram({ phase: e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label className="text-sm">{common('fields.description')}</Label>
              <Textarea
                value={draft.description ?? ''}
                rows={2}
                onChange={(e) => patchProgram({ description: e.target.value })}
              />
            </div>

            {draft.workouts.map((w, wi) => (
              <div key={wi} className="rounded-lg border p-3">
                <div className="mb-3 flex items-center gap-2">
                  <Input
                    value={w.name}
                    onChange={(e) => patchWorkout(wi, { name: e.target.value })}
                    className="font-medium"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeWorkout(wi)}
                    aria-label={t('generator.removeWorkout')}
                  >
                    <Trash2 className="size-4 text-rose-600" />
                  </Button>
                </div>

                <ul className="flex flex-col gap-3">
                  {w.exercises.map((ex, ei) => (
                    <li key={ei} className="rounded-md bg-muted/40 p-2">
                      <div className="mb-2 flex items-center gap-2">
                        <Input
                          value={ex.name}
                          onChange={(e) => patchExercise(wi, ei, { name: e.target.value })}
                          className="h-8 text-sm"
                        />
                        <Badge variant="secondary" className="shrink-0 text-[10px]">
                          {exerciseT(`muscleGroups.${muscleGroupMessageKeys[ex.muscleGroup]}`)}
                        </Badge>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={() => removeExercise(wi, ei)}
                          aria-label={t('generator.removeExercise')}
                        >
                          <Trash2 className="size-4 text-rose-600" />
                        </Button>
                      </div>
                      {isCardioDraft(ex) ? (
                        // A cardio exercise is prescribed by a duration and
                        // what goes with it (issue #558), never by sets, reps
                        // and RIR: those stay the placeholders it came with.
                        <CardioPrescriptionFields
                          idPrefix={`cardio-${wi}-${ei}`}
                          value={readCardioPrescription(ex, GENERATED_CARDIO_FIELD)}
                          onChange={(patch) => patchExercise(wi, ei, cardioPatch(patch))}
                        />
                      ) : (
                        <>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                            <NumField
                              label={t('exercise.sets')}
                              value={ex.targetSets}
                              onChange={(v) => patchExercise(wi, ei, { targetSets: num(v) })}
                            />
                            <NumField
                              label={t('exercise.repsMin')}
                              value={ex.targetRepsMin}
                              onChange={(v) => patchExercise(wi, ei, { targetRepsMin: num(v) })}
                            />
                            <NumField
                              label={t('exercise.repsMax')}
                              value={ex.targetRepsMax}
                              onChange={(v) => patchExercise(wi, ei, { targetRepsMax: num(v) })}
                            />
                            <div className="space-y-1">
                              <Label
                                htmlFor={`effort-${wi}-${ei}`}
                                className="text-[11px] text-muted-foreground"
                              >
                                {effortScale}
                              </Label>
                              <EffortInput
                                id={`effort-${wi}-${ei}`}
                                rir={ex.targetRIR}
                                // An empty or invalid entry writes nothing: the draft
                                // keeps its target and the field shows it again on blur.
                                onRirChange={(rir) => {
                                  if (rir != null) patchExercise(wi, ei, { targetRIR: rir });
                                }}
                                className="h-8 text-sm"
                              />
                            </div>
                            <NumField
                              label={t('exercise.rest')}
                              value={ex.restSec}
                              onChange={(v) => patchExercise(wi, ei, { restSec: num(v) })}
                            />
                          </div>
                          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">
                                {t('exercise.autoregulationMode')}
                              </Label>
                              <Select
                                value={ex.autoregulationMode ?? 'PRESERVE_RIR'}
                                onValueChange={(value) =>
                                  patchExercise(wi, ei, {
                                    autoregulationMode: value as 'PRESERVE_RIR' | 'PRESERVE_REPS',
                                  })
                                }
                              >
                                <SelectTrigger className="h-8 text-xs">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="PRESERVE_RIR">
                                    {t('exercise.preserveRir')}
                                  </SelectItem>
                                  <SelectItem value="PRESERVE_REPS">
                                    {t('exercise.preserveReps')}
                                  </SelectItem>
                                </SelectContent>
                              </Select>
                            </div>
                            <OptionalNumField
                              label={t('exercise.fatigueRate')}
                              value={ex.fatigueRate}
                              onChange={(value) => patchExercise(wi, ei, { fatigueRate: value })}
                            />
                            <OptionalNumField
                              label={t('exercise.loadAdjustment')}
                              value={ex.loadAdjustmentPct}
                              onChange={(value) => patchExercise(wi, ei, { loadAdjustmentPct: value })}
                            />
                          </div>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}

            <div>
              <Button
                type="button"
                onClick={save}
                disabled={saving || draft.workouts.length === 0}
                className="min-h-tap"
              >
                {saving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Sparkles className="size-4" />
                )}
                <span className="ml-2">{t('createProgram')}</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

type DraftExercise = Draft['workouts'][number]['exercises'][number];

// True when the draft exercise is shown as cardio: it will be saved as cardio
// and the model gave it a duration. `null` is a duration the user emptied, so
// the row does not turn into a strength row while they retype it; a cardio
// exercise the model wrote the old way (no cardio field at all) keeps the
// strength fields it came with.
function isCardioDraft(exercise: DraftExercise): boolean {
  return isGeneratedCardio(exercise) && exercise.targetDurationMin !== undefined;
}

// A change made in the cardio fields, under the keys of the draft.
function cardioPatch(patch: CardioPrescription): Partial<DraftExercise> {
  const out: Partial<DraftExercise> = {};
  for (const key of CARDIO_PRESCRIPTION_KEYS) {
    if (key in patch) out[GENERATED_CARDIO_FIELD[key]] = patch[key];
  }
  return out;
}

function NumField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px] text-muted-foreground">{label}</Label>
      <Input
        type="number"
        inputMode="numeric"
        value={String(value)}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 text-sm"
      />
    </div>
  );
}

function OptionalNumField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
}) {
  return (
    <div className="space-y-1">
      <Label className="text-[11px] text-muted-foreground">{label}</Label>
      <Input
        type="number"
        inputMode="decimal"
        value={value ?? ''}
        onChange={(event) => {
          const next = event.target.value;
          onChange(next === '' ? undefined : Number(next));
        }}
        className="h-8 text-sm"
      />
    </div>
  );
}
