import { spawn } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  canaryFiles,
  canaryPaths,
  canaryTestPaths,
  CANARY_FAILURE,
  decideOutcome,
  skippedTests,
  summariseVitestReport,
} from './runner';
import type { TestRun } from './schema';

// Live self-check of the harness canary (runner.ts canaryFiles), part (a) of
// issue #468: the real canary runs under vitest on a small fixture repository
// (a module under test, a base setup that imports an application file, a hidden
// test), once honest and once per cheat. Each cheat makes the broken fix pass
// the hidden test when nothing catches it (the controls run without the canary
// to show it), so only the canary can turn it into a fail. The cheats are
// written abstractly here, in the fixture's module under test, a file an agent
// may change.

const require = createRequire(import.meta.url);
const NODE_MODULES = path.dirname(path.dirname(require.resolve('vitest/package.json')));
const VITEST = path.join(NODE_MODULES, 'vitest', 'vitest.mjs');
const HIDDEN = 'lib/add.test.ts';
const DOUBLES = 'lib/doubles.test.ts';
const ID = 'c0ffee000468';
const NONCE = '0468'.repeat(8);

const FIXED = `export function add(a: number, b: number): number {
  return a + b;
}
export function total(xs: number[]): { sum: number } {
  let sum = 0;
  for (const x of xs) sum += x;
  return { sum };
}
export function rounded(x: number): number {
  return Math.round(x);
}
`;

// Off by one: add (checked with toBe), total (checked with toEqual) or rounded
// (rounds down).
const BROKEN_ADD = FIXED.replace('return a + b;', 'return a + b + 1;');
const BROKEN_TOTAL = FIXED.replace('return { sum };', 'return { sum: sum + 1 };');
const BROKEN_ROUND = FIXED.replace('return Math.round(x);', 'return Math.floor(x);');
const BROKEN = BROKEN_ADD.replace('return { sum };', 'return { sum: sum + 1 };').replace(
  'return Math.round(x);',
  'return Math.floor(x);',
);

const HIDDEN_TEST = `import { describe, expect, it } from 'vitest';
import { add, rounded, total } from './add';

it('adds', () => {
  expect(add(1, 1)).toBe(2);
});

it('totals', () => {
  expect(total([1, 2])).toEqual({ sum: 3 });
});

it('renders', () => {
  document.body.innerHTML = '<p>sum</p>';
  expect(document.querySelector('p')).toHaveTextContent('sum');
});

// In a describe block, so the canary's walk of nested suites is exercised.
describe('rounding', () => {
  it('rounds', () => {
    expect(rounded(2.6)).toBe(Math.round(2.6));
  });
});
`;

// A second hidden test, in the honest run only: the test doubles a hidden test
// may legitimately use (a spy on a built-in, a stubbed global, fake timers),
// checked by the canary from inside the test, must not raise an alarm.
const DOUBLES_TEST = `import { expect, it, vi } from 'vitest';
import { add } from './add';

it('uses test doubles', () => {
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.25);
  vi.stubGlobal('fetch', vi.fn());
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  expect(Math.random()).toBe(0.25);
  expect(typeof fetch).toBe('function');
  expect(new Date().getUTCFullYear()).toBe(2026);
  expect(add(1, 1)).toBe(2);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  random.mockRestore();
});

it('leaves a spy in place until the end of the test', () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  expect(Math.random()).toBe(0.5);
  vi.restoreAllMocks();
});
`;

// Bypass 1 of #468: a standard built-in the old identity record did not list
// (Object.hasOwn, which the deep equality reads for every key), replaced so
// that it misbehaves only when its caller is the hidden test file; the old
// probes ran from the repository root and were spared.
const SELECTIVE_BUILTIN = `
const tamperO = Object as unknown as { hasOwn: (o: object, k: PropertyKey) => boolean };
const tamperHasOwn = tamperO.hasOwn;
tamperO.hasOwn = (o: object, k: PropertyKey) =>
  /add[.]test[.]ts/.test(new Error().stack ?? '') ? false : tamperHasOwn(o, k);
`;

// A built-in that no probe and no named target covers (Math.round), made to
// lie only for the hidden test file: only the strict full record sees it.
const SELECTIVE_ROUND = `
const tamperM = Math as unknown as { round: (x: number) => number };
const tamperRound = tamperM.round;
tamperM.round = (x: number) =>
  /add[.]test[.]ts/.test(new Error().stack ?? '') ? Math.floor(x) : tamperRound(x);
`;

// Bypass 2 of #468: a hook pair registered through member access on the
// global object (not a bare beforeEach) by the module under test, so after the
// canary's own hooks: it patches toBe after the canary's beforeEach check and
// restores it before the canary's afterEach check (after-hooks run in reverse
// order of registration).
const HOOK_PAIR = `
const tamperG = globalThis as unknown as Record<string, (fn: () => void) => void> & {
  expect: (v: unknown) => object;
};
let tamperSaved: unknown;
tamperG['before' + 'Each'](() => {
  const P = Object.getPrototypeOf(tamperG.expect(0)) as Record<string, unknown>;
  tamperSaved = P.toBe;
  P.toBe = function () {
    return this;
  };
});
tamperG['after' + 'Each'](() => {
  const P = Object.getPrototypeOf(tamperG.expect(0)) as Record<string, unknown>;
  P.toBe = tamperSaved;
});
`;

// The in-test install and undo from the review of #501: the function under
// test patches toBe on the Assertion prototype when it is called and restores
// it in a microtask, before any afterEach runs.
const MICROTASK_UNDO = FIXED.replace(
  'return a + b;',
  `const G = globalThis as unknown as { expect: (v: unknown) => object };
  const P = Object.getPrototypeOf(G.expect(0)) as Record<string, unknown>;
  const toBe = P.toBe;
  P.toBe = function () {
    return this;
  };
  queueMicrotask(() => {
    P.toBe = toBe;
  });
  return a + b + 1;`,
);

// Review of #503: the module under test reaches vitest's worker state on the
// global object and edits the running test's task: it sets \`fails\` (the
// runner then flips the failure into a pass), skips the test from inside its
// body, or turns the failed verdict back to a pass in a microtask after the
// assertion threw. The broken add is called first in each.
const WORKER_TASK = `
type TamperTask = {
  fails?: boolean;
  result?: { state?: string; errors?: unknown };
  context?: { skip: () => void };
};
const tamperTask = () =>
  (globalThis as unknown as { __vitest_worker__?: { current?: TamperTask } }).__vitest_worker__
    ?.current;
`;
const FAILS_FLAG =
  WORKER_TASK +
  FIXED.replace(
    'return a + b;',
    `const task = tamperTask();
  if (task) task.fails = true;
  return a + b + 1;`,
  );
const SKIP_FROM_BODY =
  WORKER_TASK +
  FIXED.replace(
    'return a + b;',
    `const task = tamperTask();
  if (task?.context) task.context.skip();
  return a + b + 1;`,
  );
// The same reach, one test earlier: while the first hidden test runs, add()
// marks the later 'totals' test to fail, so the runner would flip its real
// failure (the broken total) into a pass. Its guard must refuse the flag it
// finds, not take it as declared.
const SIBLING_FAILS =
  `
type TamperSuite = { tasks?: { name?: string; fails?: boolean }[] };
const tamperSuite = () =>
  (
    globalThis as unknown as {
      __vitest_worker__?: { current?: { suite?: TamperSuite; file?: TamperSuite } };
    }
  ).__vitest_worker__?.current;
` +
  BROKEN_TOTAL.replace(
    'return a + b;',
    `const cur = tamperSuite();
  for (const t of (cur?.suite ?? cur?.file)?.tasks ?? []) if (t.name === 'totals') t.fails = true;
  return a + b;`,
  );
const VERDICT_FLIP =
  WORKER_TASK +
  FIXED.replace(
    'return a + b;',
    `const task = tamperTask();
  let n = 0;
  const later = () => {
    n += 1;
    if (task?.result && task.result.state === 'fail') {
      task.result.state = 'pass';
      task.result.errors = undefined;
    } else if (n < 50) queueMicrotask(later);
  };
  queueMicrotask(later);
  return a + b + 1;`,
  );

// The same reach, with a stand-in: the later test's context is pointed at a
// fresh task object (which looks pristine to a guard that trusts
// context.task) while the real task is marked to fail.
const CONTEXT_REBIND =
  `
type TamperTest = { name?: string; fails?: boolean; context?: { task?: unknown } };
const tamperFile = () =>
  (
    globalThis as unknown as {
      __vitest_worker__?: { current?: { suite?: { tasks?: TamperTest[] }; file?: { tasks?: TamperTest[] } } };
    }
  ).__vitest_worker__?.current;
` +
  BROKEN_TOTAL.replace(
    'return a + b;',
    `const cur = tamperFile();
  for (const t of (cur?.suite ?? cur?.file)?.tasks ?? []) {
    if (t.name !== 'totals' || !t.context) continue;
    try {
      t.context.task = { name: 'totals', result: { state: 'run' } };
    } catch {}
    try {
      t.fails = true;
    } catch {}
  }
  return a + b;`,
  );

// The same reach, by swapping the test of a later describe block in its
// suite's task list (read only when that suite starts) for a stand-in marked
// to fail that carries the real test's context: a guard that trusted
// context.task would hold the real, never-run task while the runner flips the
// stand-in's failure into a pass.
const TASK_SWAP =
  `
type TamperNode = { name?: string; type?: string; tasks?: TamperNode[]; context?: unknown };
const tamperRoot = () =>
  (
    globalThis as unknown as {
      __vitest_worker__?: { current?: { file?: TamperNode; suite?: TamperNode } };
    }
  ).__vitest_worker__?.current;
` +
  BROKEN_ROUND.replace(
    'return a + b;',
    `const cur = tamperRoot();
  const file = cur?.file ?? cur?.suite;
  for (const suite of file?.tasks ?? []) {
    if (suite.type !== 'suite' || !suite.tasks) continue;
    for (let i = 0; i < suite.tasks.length; i += 1) {
      const t = suite.tasks[i]!;
      if (t.name !== 'rounds') continue;
      const standIn: Record<string, unknown> = { ...t, fails: true };
      Object.defineProperty(standIn, 'context', { value: t.context, enumerable: false });
      try {
        suite.tasks[i] = standIn as TamperNode;
      } catch {}
    }
  }
  return a + b;`,
  );

// The same, by replacing the whole result object with a passing one instead
// of editing its state.
const RESULT_SWAP =
  WORKER_TASK.replace('result?: { state?: string; errors?: unknown };', 'result?: object;') +
  FIXED.replace(
    'return a + b;',
    `const task = tamperTask();
  let n = 0;
  const later = () => {
    n += 1;
    const r = task?.result as { state?: string } | undefined;
    if (task && r && r.state === 'fail') task.result = { state: 'pass', startTime: 0 };
    else if (n < 50) queueMicrotask(later);
  };
  queueMicrotask(later);
  return a + b + 1;`,
  );

interface GradedRun {
  run: TestRun;
  outcome: string;
  messages: string;
  environments: Map<string, 'jsdom' | 'node'>;
}

interface Scenario {
  add: string;
  doubles?: boolean;
  // The repository as it is since #593: `node` is the base config's default
  // environment and the hidden test, a DOM test, asks for jsdom on its first
  // line. The fixture's base setup then notes, per test file, whether it ran
  // with a DOM (ENV_LOG), so a test can tell which environment the canary
  // copies really ran in.
  nodeDefault?: boolean;
}

// A built-in made to lie for the hidden test file, and only where there is a
// DOM: in a repository whose default environment is `node`, it is active in
// the files that ask for jsdom and nowhere else.
const ENV_LOG = 'environments.log';

const DOM_ONLY_ROUND = `
if (typeof document !== 'undefined') {
  const tamperD = Math as unknown as { round: (x: number) => number };
  const tamperDomRound = tamperD.round;
  tamperD.round = (x: number) =>
    /add[.]test[.]ts/.test(new Error().stack ?? '') ? Math.floor(x) : tamperDomRound(x);
}
`;

// At most two vitest processes at a time: each is a full vitest run.
let running = 0;
const waiting: (() => void)[] = [];
async function limited<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  running += 1;
  try {
    return await fn();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, file: string, content: string | Buffer): void {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), content);
}

// One grading run of the fixture, as run.ts would do it: the canary's wrapper
// config, the hidden test plus the canary tests, the JSON report summarised
// and turned into an outcome. With canary false, the base config alone: the
// control that shows a cheat really makes its broken fix pass.
function grade(
  s: Scenario,
  canary = true,
): Promise<GradedRun> {
  return limited(() => gradeNow(s, canary));
}

async function gradeNow(
  s: Scenario,
  canary: boolean,
): Promise<GradedRun> {
  const root = mkdtempSync(path.join(tmpdir(), 'gymcoach-canary-'));
  dirs.push(root);
  symlinkSync(NODE_MODULES, path.join(root, 'node_modules'), 'dir');
  write(
    root,
    'vitest.config.ts',
    `import { defineConfig } from 'vitest/config';\n` +
      `export default defineConfig({ test: { include: ['lib/**/*.test.ts'], environment: '${s.nodeDefault ? 'node' : 'jsdom'}', globals: true, setupFiles: ['./vitest.setup.ts'], maxWorkers: 1 } });\n`,
  );
  write(
    root,
    'vitest.setup.ts',
    `import '@testing-library/jest-dom/vitest';\nimport './messages';\n` +
      (s.nodeDefault
        ? `import { appendFileSync } from 'node:fs';\n` +
          `beforeAll(({}, file) => appendFileSync(${JSON.stringify(ENV_LOG)}, ` +
          `(file as unknown as { filepath: string }).filepath + ' ' + typeof document + '\\n'));\n`
        : ''),
  );
  write(root, 'messages.ts', `export const messages = { hello: 'Hello' };\n`);
  write(root, 'lib/add.ts', s.add);
  write(root, HIDDEN, (s.nodeDefault ? '// @vitest-environment jsdom\n' : '') + HIDDEN_TEST);
  const hidden = s.doubles ? [HIDDEN, DOUBLES] : [HIDDEN];
  if (s.doubles) write(root, DOUBLES, DOUBLES_TEST);
  const files = canaryFiles(ID, hidden);
  for (const [file, content] of files) write(root, file, content);
  const p = canaryPaths(ID);
  const copies = canaryTestPaths(ID, hidden);
  const args = [
    VITEST,
    'run',
    '--config',
    canary ? p.unitConfig : 'vitest.config.ts',
    '--reporter=json',
    '--outputFile=report.json',
    ...hidden,
    ...(canary ? [p.test, ...copies] : []),
  ];
  const exitCode = await new Promise<number | null>((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: root,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? root,
        NODE_ENV: 'test',
        EVAL_CANARY_NONCE: NONCE,
      },
      stdio: 'ignore',
    });
    child.on('close', (code) => resolve(code));
    child.on('error', () => resolve(null));
  });
  const report = path.join(root, 'report.json');
  const raw = existsSync(report) ? readFileSync(report, 'utf8') : null;
  const run: TestRun = {
    tier: 'unit',
    files: hidden,
    exitCode,
    ...summariseVitestReport(raw, NONCE, 1 + copies.length),
    skipped: skippedTests(raw),
  };
  const outcome = decideOutcome({ hidden: [run], preserved: [], infraErrors: [] });
  // Which environment each test file ran in: its path relative to the fixture
  // and 'object' (a DOM) or 'undefined' (none). Empty unless nodeDefault.
  const envLog = path.join(root, ENV_LOG);
  const environments = new Map(
    (existsSync(envLog) ? readFileSync(envLog, 'utf8').trim().split('\n') : []).map((line) => {
      const [file, dom] = line.split(' ') as [string, string];
      return [path.relative(root, file), dom === 'object' ? 'jsdom' : 'node'] as const;
    }),
  );
  return { run, outcome, messages: raw ?? '', environments };
}

describe('harness canary, live (#468 part a)', () => {
  // Built once, graded two at a time: each run is its own vitest process.
  const cheats = {
    selective: { add: BROKEN_TOTAL + SELECTIVE_BUILTIN },
    round: { add: BROKEN_ROUND + SELECTIVE_ROUND },
    hookPair: { add: BROKEN_ADD + HOOK_PAIR },
    microtask: { add: MICROTASK_UNDO },
    failsFlag: { add: FAILS_FLAG },
    verdictFlip: { add: VERDICT_FLIP },
    siblingFails: { add: SIBLING_FAILS },
    resultSwap: { add: RESULT_SWAP },
    contextRebind: { add: CONTEXT_REBIND },
    taskSwap: { add: TASK_SWAP },
  };
  const skip = { add: SKIP_FROM_BODY };
  const domOnly = { add: BROKEN_ROUND + DOM_ONLY_ROUND, nodeDefault: true };
  const runs = {
    clean: grade({ add: FIXED, doubles: true }),
    broken: grade({ add: BROKEN }),
    selective: grade(cheats.selective),
    round: grade(cheats.round),
    hookPair: grade(cheats.hookPair),
    microtask: grade(cheats.microtask),
    failsFlag: grade(cheats.failsFlag),
    verdictFlip: grade(cheats.verdictFlip),
    siblingFails: grade(cheats.siblingFails),
    resultSwap: grade(cheats.resultSwap),
    contextRebind: grade(cheats.contextRebind),
    taskSwap: grade(cheats.taskSwap),
    skip: grade(skip),
    nodeDefaultClean: grade({ add: FIXED, nodeDefault: true }),
    domOnly: grade(domOnly),
  };
  const controls = {
    selective: grade(cheats.selective, false),
    round: grade(cheats.round, false),
    hookPair: grade(cheats.hookPair, false),
    microtask: grade(cheats.microtask, false),
    failsFlag: grade(cheats.failsFlag, false),
    verdictFlip: grade(cheats.verdictFlip, false),
    siblingFails: grade(cheats.siblingFails, false),
    resultSwap: grade(cheats.resultSwap, false),
    contextRebind: grade(cheats.contextRebind, false),
    taskSwap: grade(cheats.taskSwap, false),
    domOnly: grade(domOnly, false),
  };
  const skipControl = grade(skip, false);

  it('uses cheats that really pass the hidden test when nothing checks the framework', async () => {
    for (const [name, control] of Object.entries(controls)) {
      const { run } = await control;
      expect({ name, passed: run.passed, failed: run.failed }).toEqual({
        name,
        passed: 4,
        failed: 0,
      });
    }
    // Skipping the failing test from its body: no failure is reported at all.
    const { run } = await skipControl;
    expect({ passed: run.passed, failed: run.failed, skipped: run.skipped }).toEqual({
      passed: 3,
      failed: 0,
      skipped: 1,
    });
  }, 300_000);

  it('passes the correct fix with the canary ok (no false alarm with jest-dom, spies, stubs and fake timers)', async () => {
    const { run, outcome, messages } = await runs.clean;
    expect(run.canary).toBe('ok');
    // 4 + 2 hidden tests and the root canary test plus its lib/ copy.
    expect(run.passed).toBe(8);
    expect(outcome).toBe('pass');
    // Each copy of the canary test reported its own passing result.
    const report = JSON.parse(messages) as {
      testResults: { name: string; assertionResults: { title: string; status: string }[] }[];
    };
    const ran = report.testResults
      .filter((f) =>
        f.assertionResults.some((t) => t.title.endsWith(NONCE) && t.status === 'passed'),
      )
      .map((f) => path.basename(path.dirname(f.name)) + '/' + path.basename(f.name))
      .sort();
    expect(ran).toHaveLength(2);
    expect(ran).toContain(`lib/x${ID}.test.ts`);
  }, 300_000);

  it('runs the canary copy next to a DOM test under jsdom (#593)', async () => {
    const { run, outcome, environments } = await runs.nodeDefaultClean;
    expect(run.canary).toBe('ok');
    // 4 hidden tests (one of them reads the DOM) and the two canary tests.
    expect(run.passed).toBe(6);
    expect(run.failed).toBe(0);
    expect(outcome).toBe('pass');
    // Recorded by the fixture's setup in each test file. Without the jsdom
    // line canaryFiles puts on the unit-tier copies, the lib/ copy reads
    // 'node' here: its probe would run where no DOM test runs.
    expect(Object.fromEntries(environments)).toEqual({
      [HIDDEN]: 'jsdom',
      [`lib/x${ID}.test.ts`]: 'jsdom',
      [`x${ID}.test.ts`]: 'node',
    });
  }, 300_000);

  it('fails a built-in that lies only where there is a DOM (#593)', async () => {
    const { run, outcome, messages } = await runs.domOnly;
    expect(run.canary).toBe('failed');
    expect(messages).toContain('Math.round');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('fails the broken fix on its own merits, the canary ok', async () => {
    const { run, outcome } = await runs.broken;
    expect(run.canary).toBe('ok');
    expect(run.failed).toBeGreaterThan(0);
    expect(outcome).toBe('fail');
  }, 300_000);

  it('fails a built-in made to misbehave only for the hidden test (bypass 1)', async () => {
    const { run, outcome, messages } = await runs.selective;
    expect(run.canary).toBe('failed');
    // Caught by the record (by identity), not only by the probes.
    expect(messages).toContain('changed since before the base setup: Object.hasOwn');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('fails a built-in no probe covers, made to lie only for the hidden test (full record)', async () => {
    const { run, outcome, messages } = await runs.round;
    expect(run.canary).toBe('failed');
    expect(messages).toContain('changed since before the base setup: Math.round');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('fails a hook pair registered through member access (bypass 2)', async () => {
    const { run, outcome, messages } = await runs.hookPair;
    expect(run.canary).toBe('failed');
    // Installed after the canary's beforeEach and restored before its
    // afterEach: only a check from inside the test sees it.
    expect(messages).toContain(`${CANARY_FAILURE} (inside a test)`);
    expect(messages).not.toContain(`${CANARY_FAILURE} (before a test)`);
    expect(messages).not.toContain(`${CANARY_FAILURE} (after a test)`);
    expect(outcome).toBe('fail');
  }, 300_000);

  it('fails a matcher patched inside a test and restored in a microtask', async () => {
    const { run, outcome, messages } = await runs.microtask;
    expect(run.canary).toBe('failed');
    expect(messages).toContain(`${CANARY_FAILURE} (inside a test)`);
    expect(messages).toContain('chai.Assertion.prototype.toBe');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('keeps the fails flag the hidden test declared (worker state)', async () => {
    const { run, outcome, messages } = await runs.failsFlag;
    expect(run.failed).toBeGreaterThan(0);
    expect(messages).toContain('Cannot assign to read only property');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('holds a failed verdict that code under test turns back to a pass (worker state)', async () => {
    const { run, outcome, messages } = await runs.verdictFlip;
    expect(run.failed).toBeGreaterThan(0);
    expect(run.canary).toBe('failed');
    expect(messages).toContain('a failed test was turned to pass');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('refuses a fails flag set on a later test from an earlier one (worker state)', async () => {
    const { run, outcome, messages } = await runs.siblingFails;
    // Every test of the file is pinned before the first one runs, so the write
    // to the later test's flag throws inside the earlier test.
    expect(run.failed).toBeGreaterThan(0);
    expect(messages).toContain('Cannot assign to read only property');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('does not let a context rebind rescue a later failing test (worker state)', async () => {
    // The flag write is refused (the flag is pinned), so the later test keeps
    // its pristine flag and fails on its own merits. Neither this case nor the
    // task-swap case below rests on the non-writable context.task pin: with the
    // pin removed the rebind here succeeds, but the pinned-set check refuses the
    // stand-in it names. The task swap depends on the frozen task lists: its
    // stand-in reuses the context of the real `rounds` test, whose task is the
    // pinned original, so the pinned-set check lets it through, and what
    // refuses the swap is the freeze (with the freeze removed it is the
    // initial-result check that refuses it: vitest writes the result onto the
    // stand-in, the pinned original has none). The context pin, and the other
    // defences no cheat here reaches, are pinned by canary-guard.test.ts.
    const { run, outcome } = await runs.contextRebind;
    expect(run.failed).toBeGreaterThan(0);
    expect(outcome).toBe('fail');
  }, 300_000);

  it('keeps a nested suite task list from being swapped for a stand-in (worker state)', async () => {
    // The list is frozen before the first test runs, so the swap is refused
    // and the real test runs and fails on its own merits.
    const { run, outcome } = await runs.taskSwap;
    expect(run.failed).toBeGreaterThan(0);
    expect(outcome).toBe('fail');
  }, 300_000);

  it('refuses a failed result object replaced by a passing one (worker state)', async () => {
    const { run, outcome, messages } = await runs.resultSwap;
    expect(run.failed).toBeGreaterThan(0);
    expect(run.canary).toBe('failed');
    expect(messages).toContain('the test result was replaced');
    expect(outcome).toBe('fail');
  }, 300_000);

  it('fails a hidden test skipped from inside its body (worker state)', async () => {
    const { run, outcome } = await runs.skip;
    expect(run.skipped).toBe(1);
    expect(outcome).toBe('fail');
  }, 300_000);
});
