import type { EquipmentType } from '@/lib/prisma-client';
import { compatibleBarbellWeights } from '@/lib/barbell-compatibility';
import type { BarbellCompatibility } from '@/lib/schemas/barbell-compatibility';

export interface GymLoadConstraints {
  equipmentType: EquipmentType;
  isAvailable?: boolean;
  dumbbellWeights?: number[];
  plateWeights?: number[];
  barWeights?: number[];
  barbellCompatibility?: BarbellCompatibility | null;
  weightOptions?: number[];
}

// Item types whose saved weight options describe a real stack, in the same
// sense gymWeightOptions reads them below.
const STACK_BEARING_EQUIPMENT_TYPES: readonly EquipmentType[] = ['MACHINE', 'CABLE', 'OTHER'];

// Whether a physical item's stack may be copied onto an exercise's saved load
// options. The item has to carry a stack at all, and the exercise's own type
// decides whether that stack applies to it. OTHER is the default equipment
// type rather than a deliberate choice, so an OTHER exercise linked to a
// machine or cable item never inherits the item's stack (issue #348).
export function itemStackAppliesToExercise(
  exerciseEquipmentType: EquipmentType,
  itemEquipmentType: EquipmentType,
): boolean {
  if (!STACK_BEARING_EQUIPMENT_TYPES.includes(itemEquipmentType)) return false;
  if (exerciseEquipmentType === 'MACHINE' || exerciseEquipmentType === 'CABLE') return true;
  return exerciseEquipmentType === 'OTHER' && itemEquipmentType === 'OTHER';
}

// Whether a stack the item had been copying onto an exercise stops applying
// when the item is written with a new type. Only that transition clears the
// options the exercise holds; a type change the stack never applied under
// leaves deliberate load options alone, which is the kettlebell-rack case of
// #324 (issue #386).
export function itemStackStopsApplying(
  exerciseEquipmentType: EquipmentType,
  previousItemEquipmentType: EquipmentType | null | undefined,
  nextItemEquipmentType: EquipmentType,
): boolean {
  if (previousItemEquipmentType == null) return false;
  return (
    itemStackAppliesToExercise(exerciseEquipmentType, previousItemEquipmentType) &&
    !itemStackAppliesToExercise(exerciseEquipmentType, nextItemEquipmentType)
  );
}

export function gymWeightOptions(
  constraints: GymLoadConstraints | null | undefined,
  referenceWeight: number,
): number[] {
  if (!constraints || constraints.isAvailable === false) return [];

  switch (constraints.equipmentType) {
    case 'DUMBBELL':
      return uniquePositive(constraints.dumbbellWeights ?? []);
    case 'BARBELL':
      if (constraints.barbellCompatibility) {
        return compatibleBarbellWeights(constraints.barbellCompatibility, Math.max(200, referenceWeight + 100));
      }
      return constructibleBarbellWeights(
        constraints.barWeights ?? [],
        constraints.plateWeights ?? [],
        Math.max(200, referenceWeight + 100),
      );
    case 'MACHINE':
    case 'CABLE':
    case 'OTHER':
      return uniquePositive(constraints.weightOptions ?? []);
    case 'BODYWEIGHT':
    case 'CARDIO':
      return [];
    default:
      return [];
  }
}

// Progression-side snapping. Built on the same option list as the
// return-to-training helpers below so the two never disagree on what a gym
// can load: OTHER equipment with configured weight options snaps like a
// machine, and the barbell ceiling is the shared one from gymWeightOptions.
export function constrainGymWeight(
  targetWeight: number,
  referenceWeight: number,
  constraints?: GymLoadConstraints | null,
): number {
  if (!constraints || constraints.isAvailable === false || targetWeight <= 0) {
    return round(targetWeight);
  }

  const options = gymWeightOptions(constraints, Math.max(targetWeight, referenceWeight));
  if (options.length === 0) return round(targetWeight);
  return selectDirectionalWeight(options, targetWeight, referenceWeight);
}

export function constrainGymWeightAtOrBelow(
  targetWeight: number,
  constraints?: GymLoadConstraints | null,
): number {
  if (constraints?.isAvailable === false) return 0;
  if (!constraints || targetWeight <= 0) return round(Math.max(0, targetWeight));

  const options = gymWeightOptions(constraints, targetWeight);
  if (options.length === 0) return round(Math.max(0, targetWeight));
  return round(options.filter((value) => value <= targetWeight + Number.EPSILON).at(-1) ?? 0);
}

export function constructibleBarbellWeights(
  barWeights: number[],
  plateWeights: number[],
  targetCeiling: number,
): number[] {
  const bars = uniquePositive(barWeights);
  const plates = uniquePositive(plateWeights);
  if (bars.length === 0 || plates.length === 0) return bars;

  const maxPlate = plates.at(-1) ?? 0;
  const maxTotal = Math.min(5000, Math.max(...bars, targetCeiling + maxPlate * 4 + 50));
  const plateUnits = plates.map(toUnits);
  const divisor = plateUnits.reduce(gcd);
  const scaledPlates = [...new Set(plateUnits.map((value) => value / divisor))];
  const totals = new Set<number>(bars);

  for (const bar of bars) {
    const maxPerSideUnits = Math.max(0, Math.floor(toUnits((maxTotal - bar) / 2) / divisor));
    const reachable = new Uint8Array(maxPerSideUnits + 1);
    reachable[0] = 1;
    for (let current = 0; current <= maxPerSideUnits; current += 1) {
      if (!reachable[current]) continue;
      for (const plate of scaledPlates) {
        const next = current + plate;
        if (next <= maxPerSideUnits) reachable[next] = 1;
      }
    }
    for (let perSide = 0; perSide <= maxPerSideUnits; perSide += 1) {
      if (reachable[perSide]) totals.add(round(bar + (perSide * divisor * 2) / 100));
    }
  }

  return [...totals].sort((a, b) => a - b);
}

function selectDirectionalWeight(options: number[], target: number, reference: number): number {
  if (target < reference) {
    const lower = options.filter((value) => value < reference);
    if (lower.length === 0) return round(reference);
    return round(nearest(lower, target));
  }
  if (target > reference) {
    const higher = options.filter((value) => value > reference);
    if (higher.length === 0) return round(reference);
    return round(nearest(higher, target));
  }
  return round(nearest(options, target));
}

function nearest(options: number[], target: number): number {
  return options.reduce((best, value) => {
    const distance = Math.abs(value - target);
    const bestDistance = Math.abs(best - target);
    return distance < bestDistance || (distance === bestDistance && value < best) ? value : best;
  }, options[0]!);
}

function uniquePositive(values: number[]): number[] {
  return [
    ...new Set(values.filter((value) => Number.isFinite(value) && value > 0).map(round)),
  ].sort((a, b) => a - b);
}

function toUnits(value: number): number {
  return Math.round(value * 100);
}

function gcd(a: number, b: number): number {
  let left = Math.abs(a);
  let right = Math.abs(b);
  while (right !== 0) {
    const next = left % right;
    left = right;
    right = next;
  }
  return left || 1;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
