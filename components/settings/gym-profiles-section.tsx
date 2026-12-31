'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Building2, Check, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { Exercise, Gym, GymExerciseConfig } from '@/lib/prisma-client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { useExerciseName } from '@/components/shared/use-exercise-name';
import { formatPlateList, parseWeightList } from '@/lib/plate-list';
import { matchesSearch } from '@/lib/search-fold';
import { BARBELL_FAMILIES, barbellCompatibilitySchema, readBarbellCompatibility, type BarbellCompatibility } from '@/lib/schemas/barbell-compatibility';

type GymWithConfigs = Omit<Gym, 'barbellCompatibility'> & {
  exerciseConfigs: GymExerciseConfig[];
  barbellCompatibility?: Gym['barbellCompatibility'];
};

interface Props {
  initialGyms: GymWithConfigs[];
  activeGymId: string | null;
  exercises: Exercise[];
}

interface Draft {
  id: string | null;
  name: string;
  dumbbellWeights: number[];
  plateWeights: number[];
  barWeights: number[];
  barbellCompatibility: BarbellCompatibility | null;
  configs: Map<string, { isAvailable: boolean; weightOptions: number[] }>;
}

export function GymProfilesSection({ initialGyms, activeGymId: initialActive, exercises }: Props) {
  const t = useTranslations('settings.gyms');
  const common = useTranslations('common');
  const exerciseName = useExerciseName();
  const locale = useLocale();
  const router = useRouter();
  const [gyms, setGyms] = useState(initialGyms);
  const [activeGymId, setActiveGymId] = useState(initialActive);
  const [selectedId, setSelectedId] = useState(initialActive ?? initialGyms[0]?.id ?? 'new');
  const [draft, setDraft] = useState<Draft>(() =>
    draftFromGym(initialGyms.find((g) => g.id === selectedId)),
  );
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);

  const filteredExercises = useMemo(() => {
    const query = search.trim();
    if (!query) return exercises;
    return exercises.filter((exercise) =>
      matchesSearch(exerciseName(exercise.name), query, locale),
    );
  }, [exerciseName, exercises, locale, search]);

  function selectGym(id: string) {
    setSelectedId(id);
    setDraft(draftFromGym(gyms.find((gym) => gym.id === id)));
  }

  function updateConfig(
    exerciseId: string,
    next: Partial<{ isAvailable: boolean; weightOptions: number[] }>,
  ) {
    setDraft((current) => {
      const configs = new Map(current.configs);
      const previous = configs.get(exerciseId) ?? { isAvailable: true, weightOptions: [] };
      configs.set(exerciseId, { ...previous, ...next });
      return { ...current, configs };
    });
  }

  async function save() {
    if (!draft.name.trim() || saving) return;
    const compatibility = barbellCompatibilitySchema.nullable().safeParse(draft.barbellCompatibility);
    if (!compatibility.success) {
      toast.error(t('invalidBarbellInventory'));
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: draft.name.trim(),
        dumbbellWeights: draft.dumbbellWeights,
        plateWeights: draft.plateWeights,
        barWeights: draft.barWeights,
        barbellCompatibility: compatibility.data,
        exerciseConfigs: [...draft.configs.entries()].flatMap(([exerciseId, config]) =>
          !config.isAvailable || config.weightOptions.length > 0 ? [{ exerciseId, ...config }] : [],
        ),
        ...(draft.id ? {} : { makeActive: true }),
      };
      const res = await fetch(draft.id ? `/api/gyms/${draft.id}` : '/api/gyms', {
        method: draft.id ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error();
      const saved = (await res.json()) as GymWithConfigs;
      setGyms((current) => [...current.filter((gym) => gym.id !== saved.id), saved].sort(byName));
      setSelectedId(saved.id);
      setDraft(draftFromGym(saved));
      if (!draft.id) setActiveGymId(saved.id);
      toast.success(t('saved'));
      router.refresh();
    } catch {
      toast.error(t('saveError'));
    } finally {
      setSaving(false);
    }
  }

  async function activate() {
    if (!draft.id || draft.id === activeGymId) return;
    const res = await fetch(`/api/gyms/${draft.id}/activate`, { method: 'POST' });
    if (!res.ok) {
      toast.error(t('activateError'));
      return;
    }
    setActiveGymId(draft.id);
    toast.success(t('activated'));
    router.refresh();
  }

  async function remove() {
    if (!draft.id) return;
    const deletedId = draft.id;
    const res = await fetch(`/api/gyms/${deletedId}`, { method: 'DELETE' });
    if (!res.ok) {
      toast.error(t('deleteError'));
      return;
    }
    const remaining = gyms.filter((gym) => gym.id !== deletedId);
    const next = remaining[0];
    setGyms(remaining);
    setActiveGymId(activeGymId === deletedId ? (next?.id ?? null) : activeGymId);
    setSelectedId(next?.id ?? 'new');
    setDraft(draftFromGym(next));
    toast.success(t('deleted'));
    router.refresh();
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Building2 className="size-4" />
          {t('title')}
        </h2>
        <p className="text-xs text-muted-foreground">{t('description')}</p>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-end gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <Label>{t('savedGyms')}</Label>
            <Select value={selectedId} onValueChange={selectGym}>
              <SelectTrigger>
                <SelectValue placeholder={t('newGym')} />
              </SelectTrigger>
              <SelectContent>
                {gyms.map((gym) => (
                  <SelectItem key={gym.id} value={gym.id}>
                    {gym.name}
                    {gym.id === activeGymId ? ` (${t('active')})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => selectGym('new')}
            title={t('newGym')}
          >
            <Plus className="size-4" />
          </Button>
        </div>

        <div className="space-y-1">
          <Label htmlFor="gym-name">{t('name')}</Label>
          <Input
            id="gym-name"
            value={draft.name}
            onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
            placeholder={t('namePlaceholder')}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <WeightListField
            id="gym-dumbbells"
            label={t('dumbbells')}
            values={draft.dumbbellWeights}
            placeholder={[10, 12, 14, 15, 16, 19]}
            onChange={(values) => setDraft((current) => ({ ...current, dumbbellWeights: values }))}
          />
          <WeightListField
            id="gym-plates"
            label={t('plates')}
            values={draft.plateWeights}
            placeholder={[1.25, 2.5, 5, 10, 15, 20]}
            onChange={(values) => setDraft((current) => ({ ...current, plateWeights: values }))}
          />
          <WeightListField
            id="gym-bars"
            label={t('bars')}
            values={draft.barWeights}
            placeholder={[20]}
            onChange={(values) => setDraft((current) => ({ ...current, barWeights: values }))}
          />
        </div>

        <div className="space-y-3 border-t pt-4">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="gym-barbell-compatibility">{t('separateBarbellInventory')}</Label>
            <Switch
              id="gym-barbell-compatibility"
              checked={draft.barbellCompatibility !== null}
              onCheckedChange={(checked) => setDraft((current) => ({
                ...current,
                barbellCompatibility: checked ? {
                  large: { barsKg: [], plates: [] }, small: { barsKg: [], plates: [] },
                } : null,
              }))}
            />
          </div>
          {draft.barbellCompatibility && (
            <>
              <p className="text-xs text-muted-foreground">{t('barbellInventoryDescription')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {BARBELL_FAMILIES.map((family) => (
                  <BarbellInventoryFields
                    key={family}
                    family={family}
                    value={draft.barbellCompatibility![family]}
                    onChange={(value) => setDraft((current) => current.barbellCompatibility ? ({
                      ...current, barbellCompatibility: { ...current.barbellCompatibility, [family]: value },
                    }) : current)}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        <div className="space-y-3 border-t pt-4">
          <div>
            <h3 className="text-sm font-semibold">{t('exerciseAvailability')}</h3>
            <p className="text-xs text-muted-foreground">{t('exerciseAvailabilityDescription')}</p>
          </div>
          <Input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t('searchExercises')}
          />
          <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
            {filteredExercises.map((exercise) => {
              const config = draft.configs.get(exercise.id) ?? {
                isAvailable: true,
                weightOptions: [],
              };
              const hasStack =
                exercise.equipmentType === 'MACHINE' || exercise.equipmentType === 'CABLE';
              return (
                <div key={exercise.id} className="rounded-md border p-3">
                  <div className="flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-sm font-medium">
                      {exerciseName(exercise.name)}
                    </span>
                    <label className="flex shrink-0 items-center gap-2 text-xs">
                      {t('available')}
                      <Switch
                        checked={config.isAvailable}
                        onCheckedChange={(isAvailable) =>
                          updateConfig(exercise.id, { isAvailable })
                        }
                      />
                    </label>
                  </div>
                  {hasStack && config.isAvailable && (
                    <div className="mt-2">
                      <WeightListField
                        id={`weights-${exercise.id}`}
                        label={t('machineWeights')}
                        values={config.weightOptions}
                        placeholder={[5, 10, 15, 20, 25]}
                        onChange={(weightOptions) => updateConfig(exercise.id, { weightOptions })}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        <div className="flex flex-wrap justify-between gap-2">
          <div>
            {draft.id && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button type="button" variant="outline" className="text-destructive">
                    <Trash2 className="size-4" />
                    <span className="ml-2">{common('actions.delete')}</span>
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>{t('deleteTitle')}</AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('deleteDescription', { name: draft.name })}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{common('actions.cancel')}</AlertDialogCancel>
                    <AlertDialogAction onClick={remove}>
                      {common('actions.delete')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>
          <div className="flex gap-2">
            {draft.id && draft.id !== activeGymId && (
              <Button type="button" variant="outline" onClick={activate}>
                <Check className="size-4" />
                <span className="ml-2">{t('makeActive')}</span>
              </Button>
            )}
            <Button type="button" onClick={save} disabled={!draft.name.trim() || saving}>
              <Save className="size-4" />
              <span className="ml-2">
                {saving ? common('actions.saving') : common('actions.save')}
              </span>
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function BarbellInventoryFields({
  family, value, onChange,
}: {
  family: (typeof BARBELL_FAMILIES)[number];
  value: BarbellCompatibility[typeof family];
  onChange: (value: BarbellCompatibility[typeof family]) => void;
}) {
  const t = useTranslations('settings.gyms');
  const name = t(family === 'large' ? 'largeBarbell' : 'smallBarbell');
  const changePlate = (index: number, patch: Partial<BarbellCompatibility[typeof family]['plates'][number]>) =>
    onChange({ ...value, plates: value.plates.map((plate, i) => i === index ? { ...plate, ...patch } : plate) });
  return (
    <fieldset className="space-y-2 rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">{name}</legend>
      <WeightListField
        id={'gym-bars-' + family}
        label={t('bars')}
        values={value.barsKg}
        placeholder={family === 'large' ? [20] : [10]}
        onChange={(barsKg) => onChange({ ...value, barsKg })}
      />
      {value.plates.map((plate, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
          <Label className="space-y-1">
            {t('plateWeight')}
            <Input type="number" min={0.1} max={500} step={0.01} key={plate.kg} defaultValue={plate.kg || ''}
              onBlur={(event) => changePlate(i, { kg: event.target.valueAsNumber || 0 })} />
          </Label>
          <Label className="space-y-1">
            {t('plateQuantity')}
            <Input type="number" min={0} max={100} step={1} value={plate.quantity ?? ''}
              onChange={(event) => changePlate(i, { quantity: event.target.value === '' ? null : event.target.valueAsNumber })} />
          </Label>
          <Button type="button" variant="ghost" size="icon" aria-label={t('removePlate')}
            onClick={() => onChange({ ...value, plates: value.plates.filter((_, n) => n !== i) })}>
            <Trash2 className="size-4" />
          </Button>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" disabled={value.plates.length >= 30}
        onClick={() => onChange({ ...value, plates: [...value.plates, { kg: 0, quantity: null }] })}>
        <Plus className="size-4" />
        {t('addPlate')}
      </Button>
    </fieldset>
  );
}

function WeightListField({
  id,
  label,
  values,
  placeholder,
  onChange,
}: {
  id: string;
  label: string;
  values: number[];
  placeholder: number[];
  onChange: (values: number[]) => void;
}) {
  // The list is written and read with the locale's decimal mark, so "2,5" is
  // one 2.5 kg weight in French (the same rules as the plate fallback, #514).
  const locale = useLocale();
  const text = formatPlateList(values, locale);
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Input
        key={`${id}-${text}`}
        id={id}
        defaultValue={text}
        placeholder={formatPlateList(placeholder, locale)}
        inputMode="decimal"
        onBlur={(event) => onChange(parseWeightList(event.target.value, locale))}
      />
    </div>
  );
}

function draftFromGym(gym?: GymWithConfigs): Draft {
  return {
    id: gym?.id ?? null,
    name: gym?.name ?? '',
    dumbbellWeights: gym?.dumbbellWeights ?? [],
    plateWeights: gym?.plateWeights ?? [],
    barWeights: gym?.barWeights ?? [],
    barbellCompatibility: readBarbellCompatibility(gym?.barbellCompatibility),
    configs: new Map(
      gym?.exerciseConfigs.map((config) => [
        config.exerciseId,
        { isAvailable: config.isAvailable, weightOptions: config.weightOptions },
      ]) ?? [],
    ),
  };
}

function byName(a: GymWithConfigs, b: GymWithConfigs) {
  return a.name.localeCompare(b.name);
}
