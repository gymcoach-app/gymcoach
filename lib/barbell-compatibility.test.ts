import { describe, expect, it } from 'vitest';
import { compatibleBarbellWeights, computeCompatiblePlateLoad } from './barbell-compatibility';
import { gymWeightOptions } from './gym-loads';
import { barbellCompatibilitySchema } from './schemas/barbell-compatibility';

const inventory = {
  large: { barsKg: [20], plates: [{ kg: 5, quantity: 3 }, { kg: 2.5, quantity: 0 }] },
  small: { barsKg: [10], plates: [{ kg: 2.5, quantity: 4 }] },
};

describe('split barbell compatibility', () => {
  it('does not borrow another family or use an unpaired physical plate', () => {
    expect(compatibleBarbellWeights(inventory, 100)).toEqual([10, 15, 20, 30]);
    expect(computeCompatiblePlateLoad(30, inventory)).toMatchObject({
      family: 'large', barWeight: 20, exact: true, perSide: [{ plate: 5, count: 1 }],
    });
    expect(computeCompatiblePlateLoad(15, inventory)).toMatchObject({
      family: 'small', barWeight: 10, exact: true, perSide: [{ plate: 2.5, count: 1 }],
    });
    expect(computeCompatiblePlateLoad(35, inventory)).toMatchObject({ exact: false, achievedWeight: 30 });
    expect(gymWeightOptions({
      equipmentType: 'BARBELL', barWeights: [5], plateWeights: [1], barbellCompatibility: inventory,
    }, 40)).toEqual([10, 15, 20, 30]);
    expect(gymWeightOptions({ equipmentType: 'BARBELL', barWeights: [5], plateWeights: [1] }, 40))
      .toContain(7);
  });

  it('finds a valid combination when the heaviest plate alone would be a dead end', () => {
    expect(computeCompatiblePlateLoad(24, {
      large: { barsKg: [12], plates: [{ kg: 4, quantity: 2 }, { kg: 3, quantity: 4 }] },
      small: { barsKg: [], plates: [] },
    })).toMatchObject({ exact: true, perSide: [{ plate: 3, count: 2 }] });
  });

  it('keeps unknown stock separate from explicit zero and rejects duplicate weights', () => {
    expect(barbellCompatibilitySchema.safeParse({ ...inventory, small: {
      barsKg: [10], plates: [{ kg: 2.5, quantity: null }, { kg: 2.5, quantity: 0 }],
    } }).success).toBe(false);
    expect(computeCompatiblePlateLoad(50, {
      large: { barsKg: [20], plates: [{ kg: 5, quantity: null }] },
      small: { barsKg: [], plates: [] },
    })).toMatchObject({ exact: true, perSide: [{ plate: 5, count: 3 }] });
  });
});

it('matches enumeration across bounded quantities and never exceeds a family stock', () => {
  for (let count = 0; count <= 7; count += 1) {
    const family = {
      barsKg: [10, 11],
      plates: [{ kg: 5, quantity: count }, { kg: 2, quantity: 5 }, { kg: 1.25, quantity: 3 }],
    };
    const exacts = new Set<number>();
    for (const bar of family.barsKg) {
      for (let a = 0; a <= Math.floor(count / 2); a += 1) {
        for (let b = 0; b <= 2; b += 1) {
          for (let c = 0; c <= 1; c += 1) {
            exacts.add(bar + 2 * (a * 5 + b * 2 + c * 1.25));
          }
        }
      }
    }
    const candidate = { small: family, large: { barsKg: [], plates: [] } };
    expect(compatibleBarbellWeights(candidate, 100)).toEqual([...exacts].sort((a, b) => a - b));
    for (const weight of exacts) {
      const load = computeCompatiblePlateLoad(weight, candidate);
      expect(load).toMatchObject({ exact: true, achievedWeight: weight });
      for (const pair of load!.perSide) {
        expect(2 * pair.count).toBeLessThanOrEqual(family.plates.find(({ kg }) => kg === pair.plate)!.quantity);
      }
    }
  }
});
