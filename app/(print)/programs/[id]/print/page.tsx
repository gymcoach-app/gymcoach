import { notFound } from 'next/navigation';
import { z } from 'zod';
import { getLocale, getTranslations } from 'next-intl/server';
import { db } from '@/lib/db';
import { requireSession } from '@/lib/auth';
import { unitLabel } from '@/lib/units';
import { formatEffort } from '@/lib/effort';
import { cardioDistanceUnit } from '@/lib/cardio';
import { getExerciseDisplayName } from '@/i18n/exercise-names';
import { getTrainingDisplayName } from '@/i18n/training-names';
import { programDisplayName } from '@/lib/generated-sessions';
import { PrintSheet, type PrintSheetLabels } from '@/components/programs/print-sheet';
import { PrintSheetToolbar } from '@/components/programs/print-sheet-toolbar';

// Printable A4 workout sheet (issue #333). One page per workout; `?workout=<id>`
// narrows the sheet to a single session of the program.

const workoutParamSchema = z.string().trim().min(1);

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ workout?: string | string[] }>;
}

export default async function ProgramPrintPage(props: Props) {
  const [params, searchParams, session, t, common, locale] = await Promise.all([
    props.params,
    props.searchParams,
    requireSession(),
    getTranslations('programs.print'),
    getTranslations('common'),
    getLocale(),
  ]);

  const [program, user] = await Promise.all([
    db.program.findFirst({
      where: { id: params.id, userId: session.userId },
      include: {
        workouts: {
          orderBy: { order: 'asc' },
          include: {
            exercises: {
              orderBy: { order: 'asc' },
              include: { exercise: { select: { name: true, category: true } } },
            },
          },
        },
      },
    }),
    db.user.findUnique({
      where: { id: session.userId },
      select: { unit: true, distanceUnit: true, effortScale: true },
    }),
  ]);
  if (!program || !user) notFound();

  // `?workout=<id>` narrows the sheet to one workout. Anything that is not a
  // non-empty id (including an empty `?workout=`) is a 404, same as an unknown id.
  const raw = Array.isArray(searchParams.workout) ? searchParams.workout[0] : searchParams.workout;
  const requested = raw === undefined ? undefined : workoutParamSchema.safeParse(raw);
  if (requested && !requested.success) notFound();
  const workouts = requested
    ? program.workouts.filter((w) => w.id === requested.data)
    : program.workouts;
  if (requested && workouts.length === 0) notFound();

  const labels: PrintSheetLabels = {
    date: t('date'),
    exercise: t('exercise'),
    plan: t('plan'),
    set: (n) => t('set', { n }),
    weight: unitLabel(user.unit),
    reps: t('reps'),
    // The effort column and the plan line follow the user's scale (issue #390).
    rir: user.effortScale === 'RPE' ? 'RPE' : t('rir'),
    duration: t('duration'),
    distance: t('distance'),
    notes: t('notes'),
    planLine: ({ sets, min, max, rir }) =>
      t('planLine', { sets, min, max, effort: formatEffort(user.effortScale, rir) }),
    rest: (seconds) => t('rest', { seconds }),
    tempo: (tempo) => t('tempo', { tempo }),
    cardio: t('cardio'),
    empty: t('empty'),
  };
  const programName = programDisplayName(program, common('generatedSessionsProgram'), (name) =>
    getTrainingDisplayName(name, locale),
  );

  return (
    <main className="mx-auto flex max-w-[210mm] flex-col gap-4 px-4 py-6 print:max-w-none print:gap-0 print:p-0">
      <PrintSheetToolbar programId={program.id} />
      {workouts.length === 0 ? (
        <p className="text-sm">{t('noWorkouts')}</p>
      ) : (
        workouts.map((workout, index) => (
          <PrintSheet
            key={workout.id}
            programName={programName}
            workout={{
              id: workout.id,
              name: getTrainingDisplayName(workout.name, locale),
              exercises: workout.exercises,
            }}
            labels={labels}
            exerciseName={(name) => getExerciseDisplayName(name, locale)}
            format={{
              locale,
              distanceUnit: cardioDistanceUnit(user),
              // Heart rate target of a cardio row (issue #558, slice 2).
              bpm: (value) => common('units.bpm', { value }),
              // Machine settings of a cardio row (issue #558, slice 3).
              incline: (value) => common('units.incline', { value }),
              level: (value) => common('units.level', { value }),
            }}
            breakAfter={index < workouts.length - 1}
          />
        ))
      )}
    </main>
  );
}
