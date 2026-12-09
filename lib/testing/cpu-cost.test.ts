import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cpuMs,
  describeCost,
  measureGrowth,
  referenceCost,
  referenceMs,
  repeatedReferenceCost,
  repeatedReferenceCosts,
} from './cpu-cost';

// Work whose cost is known: `passes` additions per element.
function sumPasses(values: Float64Array, passes: number): number {
  let sum = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < values.length; i++) sum += values[i]!;
  }
  return sum;
}

describe('measureGrowth', () => {
  const arrays = new Map([4000, 32_000].map((n) => [n, new Float64Array(n).fill(1)]));

  it('reports an exponent near 1 for work proportional to the size', () => {
    const growth = measureGrowth(
      (n) => {
        sumPasses(arrays.get(n)!, 400);
      },
      4000,
      32_000,
    );
    expect(growth.rounds).toBeGreaterThanOrEqual(2);
    expect(growth.rounds).toBeLessThanOrEqual(15);
    expect(growth.exponent).toBeCloseTo(Math.log(growth.ratio) / Math.log(8), 10);
    expect(growth.exponent).toBeGreaterThan(0.6);
    expect(growth.exponent).toBeLessThan(1.4);
  });

  it('reports an exponent near 2 for work that grows with the square of the size', () => {
    const growth = measureGrowth(
      (n) => {
        // One pass per 20 elements: n * n / 20 additions.
        sumPasses(arrays.get(n)!, n / 20);
      },
      4000,
      32_000,
    );
    expect(growth.exponent).toBeGreaterThan(1.6);
    expect(growth.exponent).toBeLessThan(2.4);
  });

  it('reports no growth for work that does not depend on the size', () => {
    const growth = measureGrowth(
      () => {
        sumPasses(arrays.get(4000)!, 400);
      },
      4000,
      32_000,
    );
    expect(Math.abs(growth.exponent)).toBeLessThan(0.5);
  });

  it('refuses sizes it cannot compare', () => {
    expect(() => measureGrowth(() => {}, 10, 10)).toThrow(/small < large/);
    expect(() => measureGrowth(() => {}, 0, 10)).toThrow(/small < large/);
    expect(() => measureGrowth(() => {}, 20, 10)).toThrow(/small < large/);
  });
});

describe('referenceCost', () => {
  const values = new Float64Array(100_000).fill(1);

  it('counts the CPU time of the work, in ms and in reference units', () => {
    const cost = referenceCost(() => {
      sumPasses(values, 200);
    });
    expect(cost.cpuMs).toBeGreaterThan(0);
    expect(cost.referenceMs).toBeGreaterThan(0);
    expect(cost.units).toBeCloseTo(cost.cpuMs / cost.referenceMs, 10);
  });

  // One measurement is good to a factor of two or so on a busy machine (the
  // reference and the work are slowed by different bursts), which is why the
  // tests that use it put their limit several times above what they measure,
  // sample the reference for longer around long work, or add up many
  // measurements. These two tests allow for that spread.
  it('gives about ten times the units for ten times the work', () => {
    const once = referenceCost(() => {
      sumPasses(values, 200);
    }, 100);
    const tenTimes = referenceCost(() => {
      sumPasses(values, 2000);
    }, 100);
    const ratio = tenTimes.units / once.units;
    expect(ratio).toBeGreaterThan(3);
    expect(ratio).toBeLessThan(30);
  });

  it('measures a reference that repeats within a factor of three', () => {
    const first = referenceMs(100);
    const second = referenceMs(100);
    expect(second / first).toBeGreaterThan(1 / 3);
    expect(second / first).toBeLessThan(3);
  });
});

describe('repeatedReferenceCost', () => {
  const values = new Float64Array(100_000).fill(1);

  it('runs the work once untimed and then once per round', () => {
    let runs = 0;
    const cost = repeatedReferenceCost(
      () => {
        runs += 1;
        sumPasses(values, 100);
      },
      { rounds: 2 },
    );
    expect(runs).toBe(3);
    expect(cost.units).toBeCloseTo(cost.cpuMs / cost.referenceMs, 10);
    expect(cost.units).toBeGreaterThan(0);
  });

  // A caller compares one measurement with a fixed limit, so a measurement
  // has to repeat on its own and not only beside another one. Two separate
  // measurements of the same 60 passes: 0.94 to 1.11 over 43 runs on a calm
  // machine, 0.68 to 1.39 over 100 runs with 12 busy loops (load up to 18)
  // and 0.79 to 2.26 over 100 runs with 24 (load 15 to 30), twice above 1.4.
  it('measures the same work again within a factor of three in a separate call', () => {
    const first = repeatedReferenceCost(() => {
      sumPasses(values, 60);
    });
    const second = repeatedReferenceCost(() => {
      sumPasses(values, 60);
    });
    const drift = second.units / first.units;
    const measured = `${second.units.toFixed(2)} units against ${first.units.toFixed(2)}`;
    expect(drift, measured).toBeGreaterThan(1 / 3);
    expect(drift, measured).toBeLessThan(3);
  });
});

describe('repeatedReferenceCosts', () => {
  const values = new Float64Array(100_000).fill(1);

  it('runs every piece of work once untimed, then once per round, in turn', () => {
    const calls: string[] = [];
    const costs = repeatedReferenceCosts(
      ['a', 'b'].map((name) => () => {
        calls.push(name);
        sumPasses(values, 20);
      }),
      { rounds: 3 },
    );
    // Each round goes the other way round from the one before.
    expect(calls.join('')).toBe('ab' + 'ab' + 'ba' + 'ab');
    expect(costs).toHaveLength(2);
    for (const cost of costs) {
      expect(cost.units).toBeCloseTo(cost.cpuMs / cost.referenceMs, 10);
      expect(cost.units).toBeGreaterThan(0);
    }
  });

  // The work is 60 and 180 passes, about 20 and 60 ms on a calm machine (300
  // and 900 cost 3.3 s of CPU time calm and timed out at load 30, issue
  // #593). Both are measured in the same rounds and against the same
  // reference (see repeatedReferenceCosts): measured one after the other, the
  // ratio went to 5.5 on CI and to 1.5 with 12 busy loops. Measured together:
  // 2.84 to 3.45 over 20 runs without busy loops, 2.61 to 4.21 over 50 with
  // 12 and 2.52 to 4.38 over 100 with 24 (load 15 to 34). Fewer passes with
  // more rounds, for the same time, spread wider: 2.1 to 4.0 at 30 passes and
  // seven rounds, up to 5.3 at 40 and five.
  it('gives about three times the units for three times the work', () => {
    const [once, threeTimes] = repeatedReferenceCosts([
      () => {
        sumPasses(values, 60);
      },
      () => {
        sumPasses(values, 180);
      },
    ]);
    const ratio = threeTimes!.units / once!.units;
    const measured = `${threeTimes!.units.toFixed(2)} units against ${once!.units.toFixed(2)}`;
    expect(ratio, measured).toBeGreaterThan(1.7);
    expect(ratio, measured).toBeLessThan(5.2);
  });
});

describe('describeCost', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('says what was measured against which limit', () => {
    vi.stubEnv('CI', '');
    vi.stubEnv('COST_UNITS_LOG', '');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    expect(describeCost('zip entry limit', 431.26, 800, '512 ms')).toBe(
      '[cost] zip entry limit: 431.3 reference units, limit 800 (512 ms)',
    );
    expect(describeCost('split', 3, 9)).toBe('[cost] split: 3.0 reference units, limit 9');
    expect(info).not.toHaveBeenCalled();
  });

  it('prints the line from a passing test on CI and on request', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.stubEnv('CI', 'true');
    vi.stubEnv('COST_UNITS_LOG', '');
    describeCost('a', 1, 2);
    vi.stubEnv('CI', '');
    vi.stubEnv('COST_UNITS_LOG', '1');
    describeCost('b', 1, 2);
    expect(info.mock.calls.map((call) => call[0])).toEqual([
      '[cost] a: 1.0 reference units, limit 2',
      '[cost] b: 1.0 reference units, limit 2',
    ]);
  });
});

describe('cpuMs', () => {
  it('counts work and not waiting', () => {
    // A wait costs the process next to nothing however long it lasts, which
    // is what makes these measurements blind to a machine that makes the
    // process wait for a core. Compared with real work of the same wall time,
    // never with a number of milliseconds.
    const waitMs = 50;
    const waited = cpuMs(() => {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    });
    const worked = cpuMs(() => {
      const until = performance.now() + waitMs;
      while (performance.now() < until) {
        // busy
      }
    });
    expect(worked).toBeGreaterThan(0);
    expect(waited).toBeLessThan(worked / 2);
  });
});
