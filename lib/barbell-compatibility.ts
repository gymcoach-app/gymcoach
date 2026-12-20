import type { PlateLoad } from '@/lib/plates';
import { BARBELL_FAMILIES, type BarbellCompatibility, type BarbellFamily } from '@/lib/schemas/barbell-compatibility';

type FamilyInventory = BarbellCompatibility[BarbellFamily];
type CompatiblePlateLoad = PlateLoad & { family: BarbellFamily };
const cents = (kg: number) => Math.round(100 * kg);
const mass = (units: number) => units / 100;

// 0/1 subset-sum. Binary groups let a bounded number of identical pairs be
// considered in logarithmically many passes; the descending pass cannot
// reuse a group. Record each sum the first time, for plate breakdowns.
function reachablePairs(plates: FamilyInventory['plates'], limit: number) {
  const reach = new Int32Array(limit + 1).fill(-1);
  reach[0] = 0;
  const groups: { size: number; count: number; units: number }[] = [];
  for (const { kg, quantity } of plates) {
    const units = cents(kg);
    if (units <= 0) continue;
    const capacity = Math.floor(limit / units);
    let remaining = Math.min(capacity, quantity == null ? capacity : Math.floor(quantity / 2));
    for (let power = 1; remaining > 0; power *= 2) {
      const count = Math.min(remaining, power);
      remaining -= count;
      const size = count * units;
      const index = groups.push({ size, count, units });
      for (let total = limit; total >= size; total -= 1) {
        if (reach[total]! < 0 && reach[total - size]! >= 0) reach[total] = index;
      }
    }
  }
  return { reach, groups };
}

export function compatibleBarbellWeights(inventory: BarbellCompatibility, ceilingKg: number): number[] {
  const results = new Set<number>();
  const ceiling = Math.min(500, ceilingKg);
  for (const family of BARBELL_FAMILIES) {
    const { barsKg, plates } = inventory[family];
    if (barsKg.length === 0) continue;
    const lightest = Math.min(...barsKg);
    const limit = Math.max(0, Math.floor((cents(ceiling) - cents(lightest)) / 2));
    const { reach } = reachablePairs(plates, limit);
    for (const bar of barsKg) {
      results.add(bar);
      for (let i = 1; i < reach.length && cents(bar) + 2 * i <= cents(ceiling); i += 1) {
        if (reach[i]! >= 0) results.add(mass(cents(bar) + 2 * i));
      }
    }
  }
  return [...results].sort((a, b) => a - b);
}

export function computeCompatiblePlateLoad(
  target: number,
  inventory: BarbellCompatibility,
  convert = (kg: number) => kg,
): CompatiblePlateLoad | null {
  if (!Number.isFinite(target)) return null;
  const targetUnits = cents(target);
  let best: CompatiblePlateLoad | null = null;
  let error = Infinity;
  for (const family of BARBELL_FAMILIES) {
    const { barsKg, plates } = inventory[family];
    if (barsKg.length === 0) continue;
    const bars = barsKg.map((kg) => cents(convert(kg)));
    const limit = Math.max(0, Math.min(100_000, Math.floor((targetUnits - Math.min(...bars)) / 2)));
    const { reach, groups } = reachablePairs(
      plates.map((plate) => ({ ...plate, kg: convert(plate.kg) })), limit,
    );
    for (const bar of bars) {
      let total = Math.max(0, Math.min(limit, Math.floor((targetUnits - bar) / 2)));
      while (reach[total]! < 0) total -= 1;
      const achieved = bar + 2 * total;
      const distance = Math.abs(achieved - targetUnits);
      if (distance >= error) continue;
      const counts = new Map<number, number>();
      while (total > 0) {
        const { units, count, size } = groups[reach[total]! - 1]!;
        counts.set(units, (counts.get(units) ?? 0) + count);
        total -= size;
      }
      best = {
        family,
        barWeight: mass(bar),
        achievedWeight: mass(achieved),
        remainder: mass(Math.max(0, targetUnits - achieved)),
        exact: distance === 0,
        perSide: [...counts].sort(([a], [b]) => b - a).map(([units, count]) => ({ plate: mass(units), count })),
      };
      error = distance;
    }
  }
  return best;
}
