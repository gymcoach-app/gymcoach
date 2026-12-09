'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Loader2, Play, RefreshCw, Sparkles } from 'lucide-react';
import { aiErrorMessage, type AiErrorFields } from '@/lib/ai-error-message';
import {
  TODAY_DEFAULT_MINUTES,
  TODAY_FOCUS_VALUES,
  TODAY_MINUTES_OPTIONS,
  type TodayFocus,
} from '@/lib/schemas/today-workout-options';
import type { TodayAdjustment, TodayWorkout } from '@/lib/schemas/today-workout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useExerciseName } from '@/components/shared/use-exercise-name';
import { useAdjustmentFieldLabels } from '@/components/programs/use-adjustment-field-labels';

const AUTO_FOCUS = 'AUTO';

// What POST /api/coach/today answers: a draft, nothing saved (issue #611).
interface Draft {
  draftId: string;
  workout: TodayWorkout;
  adjustments: TodayAdjustment[];
  // The length and gym the draft was planned for: Start sends these, even if
  // the choices above changed since, and the server checks the draft against
  // them again.
  minutes: number;
  gymId: string | null;
}

// "Plan today for me" (issues #539, #611): asks the coach for one session
// sized to the time available, built from the recovered muscles and the gym
// selected above, and shows the draft with the values the repair step
// adjusted. Start saves it in the generated sessions program and starts it in
// one step; Regenerate asks for another draft (one more call against the
// daily cap). Nothing is saved before Start. A retried Start sends the same
// draft id, so the server never saves the draft twice.
export function PlanTodayCard({ gymId }: { gymId: string | null }) {
  const t = useTranslations('session');
  const common = useTranslations('common');
  const router = useRouter();
  const exerciseName = useExerciseName();
  const fieldLabel = useAdjustmentFieldLabels();
  const [minutes, setMinutes] = useState(String(TODAY_DEFAULT_MINUTES));
  const [focus, setFocus] = useState<TodayFocus | typeof AUTO_FOCUS>(AUTO_FOCUS);
  const [planning, setPlanning] = useState(false);
  const [starting, setStarting] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = planning || starting;

  async function plan() {
    setPlanning(true);
    setError(null);
    const plannedMinutes = Number(minutes);
    try {
      const res = await fetch('/api/coach/today', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minutes: plannedMinutes,
          gymId,
          focus: focus === AUTO_FOCUS ? null : focus,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as AiErrorFields;
        if (res.status === 429) throw new Error(t('planToday.rateLimited'));
        if (body.code === 'no_available_exercise') {
          throw new Error(t('planToday.noAvailableExercise'));
        }
        // A provider failure carries a stable code: show its translation.
        throw new Error(aiErrorMessage(common, body) ?? t('planToday.error'));
      }
      const body = (await res.json()) as Omit<Draft, 'minutes' | 'gymId'>;
      setDraft({ ...body, minutes: plannedMinutes, gymId });
    } catch (e) {
      setError(e instanceof Error ? e.message : t('planToday.error'));
    } finally {
      setPlanning(false);
    }
  }

  async function start() {
    if (!draft) return;
    setStarting(true);
    setError(null);
    try {
      const res = await fetch('/api/coach/today/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftId: draft.draftId,
          minutes: draft.minutes,
          gymId: draft.gymId,
          workout: draft.workout,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { code?: string };
        if (res.status === 429) throw new Error(t('planToday.rateLimited'));
        if (body.code === 'not_in_gym') throw new Error(t('planToday.notInGym'));
        throw new Error(t('startError'));
      }
      const started = (await res.json()) as { sessionId: string };
      router.push(`/session/${started.sessionId}`);
      router.refresh();
    } catch (e) {
      // The draft stays: Start can be retried with the same draft id.
      setError(e instanceof Error ? e.message : t('startError'));
      setStarting(false);
    }
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Sparkles className="size-4" />
          {t('planToday.title')}
        </CardTitle>
        <CardDescription className="text-xs">{t('planToday.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 pt-0">
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="plan-today-minutes">{t('planToday.minutes')}</Label>
            <Select value={minutes} onValueChange={setMinutes} disabled={busy}>
              <SelectTrigger id="plan-today-minutes">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {TODAY_MINUTES_OPTIONS.map((option) => (
                  <SelectItem key={option} value={String(option)}>
                    {t('planToday.minutesOption', { minutes: option })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="plan-today-focus">{t('planToday.focus')}</Label>
            <Select
              value={focus}
              onValueChange={(value) => setFocus(value as TodayFocus | typeof AUTO_FOCUS)}
              disabled={busy}
            >
              <SelectTrigger id="plan-today-focus">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={AUTO_FOCUS}>{t('planToday.focusAuto')}</SelectItem>
                {TODAY_FOCUS_VALUES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`planToday.focusOptions.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {draft && (
          <section
            aria-label={draft.workout.name}
            className="flex flex-col gap-2 rounded-md border p-3"
          >
            <div>
              <h3 className="text-sm font-semibold">{draft.workout.name}</h3>
              <p className="text-xs text-muted-foreground">{t('planToday.previewDescription')}</p>
            </div>
            <ol className="flex flex-col gap-1 text-sm">
              {draft.workout.exercises.map((exercise, index) => (
                <li key={index} className="flex justify-between gap-3">
                  <span>{exerciseName(exercise.name)}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {exercise.category === 'CARDIO' && exercise.targetDurationMin != null
                      ? t('planToday.exerciseCardio', { minutes: exercise.targetDurationMin })
                      : t('planToday.exerciseSets', {
                          sets: exercise.targetSets,
                          min: exercise.targetRepsMin,
                          max: exercise.targetRepsMax,
                        })}
                  </span>
                </li>
              ))}
            </ol>
            {draft.adjustments.length > 0 && (
              <div
                role="status"
                className="rounded-md border border-amber-500/50 bg-amber-500/5 p-3 text-sm"
              >
                <p className="font-medium">
                  {t('planToday.adjustedTitle', { count: draft.adjustments.length })}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t('planToday.adjustedDescription')}
                </p>
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs">
                  {draft.adjustments.map((a) => (
                    <li key={`${a.exerciseIndex}-${a.field}`}>
                      {t('planToday.adjustedItem', {
                        exercise: exerciseName(
                          draft.workout.exercises[a.exerciseIndex]?.name ?? '',
                        ),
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
          </section>
        )}

        {error && (
          <p role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        )}

        {draft ? (
          <div className="grid grid-cols-2 gap-3">
            <Button
              onClick={plan}
              disabled={busy}
              variant="outline"
              className="min-h-tap w-full text-base"
            >
              {planning ? (
                <Loader2 className="size-5 animate-spin" />
              ) : (
                <RefreshCw className="size-5" />
              )}
              <span className="ml-2">{t('planToday.regenerate')}</span>
            </Button>
            <Button onClick={start} disabled={busy} className="min-h-tap w-full text-base">
              {starting ? <Loader2 className="size-5 animate-spin" /> : <Play className="size-5" />}
              <span className="ml-2">{starting ? t('starting') : t('planToday.start')}</span>
            </Button>
          </div>
        ) : (
          <Button
            onClick={plan}
            disabled={busy}
            variant="outline"
            className="min-h-tap w-full text-base"
          >
            {planning ? (
              <Loader2 className="size-5 animate-spin" />
            ) : (
              <Sparkles className="size-5" />
            )}
            <span className="ml-2">
              {planning ? t('planToday.planning') : t('planToday.action')}
            </span>
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
