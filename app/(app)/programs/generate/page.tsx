import { Wand2 } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { db } from '@/lib/db';
import { requireSession } from '@/lib/auth';
import { cardioDistanceUnit } from '@/lib/cardio';
import { DistanceUnitProvider } from '@/components/shared/distance-unit-provider';
import { EffortScaleProvider } from '@/components/shared/effort-scale-provider';
import { ProgramGenerator } from '@/components/programs/program-generator';

export default async function GenerateProgramPage() {
  const t = await getTranslations('programs');
  const session = await requireSession();
  // The draft's effort targets follow the user's scale (issue #390), and the
  // distance and speed of a cardio exercise their distance unit (issue #558).
  const user = await db.user.findUnique({
    where: { id: session.userId },
    select: { effortScale: true, unit: true, distanceUnit: true },
  });

  return (
    <main className="flex-1 px-4 py-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-6">
        <div className="flex items-center gap-3">
          <Wand2 className="size-6" />
          <h1 className="text-2xl font-bold tracking-tight">{t('aiProgram')}</h1>
        </div>
        <EffortScaleProvider scale={user?.effortScale ?? 'RIR'}>
          <DistanceUnitProvider unit={cardioDistanceUnit(user)}>
            <ProgramGenerator />
          </DistanceUnitProvider>
        </EffortScaleProvider>
      </div>
    </main>
  );
}
