'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Loader2, Sparkles } from 'lucide-react';
import { aiErrorMessage, type AiErrorFields } from '@/lib/ai-error-message';
import {
  TODAY_DEFAULT_MINUTES,
  TODAY_FOCUS_VALUES,
  TODAY_MINUTES_OPTIONS,
  type TodayFocus,
} from '@/lib/schemas/today-workout-options';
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

const AUTO_FOCUS = 'AUTO';

// "Plan today for me" (issue #539): asks the coach for one session sized to
// the time available, built from the recovered muscles and the gym selected
// above, then starts it like any workout. The generated workout is saved in
// the "Generated sessions" program before the session starts.
export function PlanTodayCard({ gymId }: { gymId: string | null }) {
  const t = useTranslations('session');
  const common = useTranslations('common');
  const router = useRouter();
  const [minutes, setMinutes] = useState(String(TODAY_DEFAULT_MINUTES));
  const [focus, setFocus] = useState<TodayFocus | typeof AUTO_FOCUS>(AUTO_FOCUS);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function plan() {
    setPending(true);
    setError(null);
    try {
      const planRes = await fetch('/api/coach/today', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minutes: Number(minutes),
          gymId,
          focus: focus === AUTO_FOCUS ? null : focus,
        }),
      });
      if (!planRes.ok) {
        const body = (await planRes.json().catch(() => ({}))) as AiErrorFields;
        if (planRes.status === 429) throw new Error(t('planToday.rateLimited'));
        if (body.code === 'no_available_exercise') {
          throw new Error(t('planToday.noAvailableExercise'));
        }
        // A provider failure carries a stable code: show its translation.
        throw new Error(aiErrorMessage(common, body) ?? t('planToday.error'));
      }
      const planned = (await planRes.json()) as { workoutId: string };

      const startRes = await fetch('/api/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workoutId: planned.workoutId, gymId }),
      });
      if (!startRes.ok) throw new Error(t('startError'));
      const session = (await startRes.json()) as { id: string };
      router.push(`/session/${session.id}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('planToday.error'));
      setPending(false);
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
            <Select value={minutes} onValueChange={setMinutes} disabled={pending}>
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
              disabled={pending}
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
        {error && (
          <p role="alert" className="text-sm text-rose-600">
            {error}
          </p>
        )}
        <Button
          onClick={plan}
          disabled={pending}
          variant="outline"
          className="min-h-tap w-full text-base"
        >
          {pending ? <Loader2 className="size-5 animate-spin" /> : <Sparkles className="size-5" />}
          <span className="ml-2">{pending ? t('planToday.planning') : t('planToday.action')}</span>
        </Button>
      </CardContent>
    </Card>
  );
}
