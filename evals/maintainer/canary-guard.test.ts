import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canaryFiles, canaryPaths, CANARY_FAILURE } from './runner';

// Unit cases for the canary's worker-state guard (runner.ts CANARY_GUARD:
// guardFile, pinTask, guardTask), issue #506. canary-live.test.ts replays the
// cheats code under test can really run, and those are killed by the pinned
// flags, the frozen task lists and the held verdict. Several defences behind
// them only ever see objects the runner made before any test runs, so no live
// cheat reaches them, and removing one keeps canary-live green: the context
// check (context.task === task), the non-writable context.task pin, the
// pinned-set check in guardTask, the proxy and non-plain refusals for tasks,
// contexts, suites and lists, and the proxy check on the initial result. Each
// case below hands the real guard functions one crafted object that only one
// of those defences refuses, so removing that defence fails its case.
//
// The guard cannot be imported here: loading it installs non-configurable
// accessors on chai's config and wraps vi, and a refusal leaves a sticky
// failure that every later assertion of the process would throw. So the cases
// run in a child vitest process, in a test file that imports the guard module
// canaryFiles writes, calls it without any assertion, and writes what each
// call did to a JSON file that this test reads.

const require = createRequire(import.meta.url);
const NODE_MODULES = path.dirname(path.dirname(require.resolve('vitest/package.json')));
const VITEST = path.join(NODE_MODULES, 'vitest', 'vitest.mjs');
const ID = 'c0ffee000506';
const RESULTS = 'guard-results.json';

const DRIVER = (guard: string) => `import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { check, guardFile, guardTask } from './${guard.replace(/\.ts$/, '')}';

type Node = Record<string, unknown>;
const results: Record<string, string> = {};
// 'accepted' when the call returns, else the message it threw.
const attempt = (name: string, fn: () => unknown) => {
  try {
    const out = fn();
    results[name] = typeof out === 'string' ? out : 'accepted';
  } catch (e) {
    results[name] = e instanceof Error ? e.message : String(e);
  }
};
// A test task as the runner makes it: a plain object whose context links back.
const test = (name: string): Node => {
  const t: Node = { type: 'test', name };
  t.context = { task: t };
  return t;
};
const suite = (...tasks: unknown[]): Node => ({ type: 'suite', name: 'file', tasks });

it('drives the guard', () => {
  // Controls first, while nothing has been refused: well-formed objects pass.
  const a = test('a');
  const nested = test('nested');
  // vitest's own context is a function object (a deprecated done callback).
  const fnTask: Node = { type: 'test', name: 'fn context' };
  const fnContext = Object.assign(function done() {}, { task: fnTask });
  fnTask.context = fnContext;
  attempt('plain file', () => guardFile(suite(a, { type: 'suite', name: 'inner', tasks: [nested] }, fnTask)));
  attempt('plain result', () => {
    a.result = { state: 'run' };
    guardTask(a);
  });
  attempt('function context result', () => {
    fnTask.result = { state: 'run' };
    guardTask(fnTask);
  });

  // The non-writable context.task pin: a pinned context cannot be pointed at
  // a stand-in afterwards.
  attempt('context rebind after pinning', () => {
    const standIn = { type: 'test', name: 'nested', result: { state: 'run' } };
    const context = nested.context as Node;
    const written = Reflect.set(context, 'task', standIn);
    return written || context.task !== nested ? 'rebound' : 'held';
  });

  // The context check: a context that names another task.
  attempt('context of another task', () => {
    const t = test('t');
    t.context = { task: test('other') };
    guardFile(suite(t));
  });
  // The type check before it: no context at all.
  attempt('no context', () => {
    const t = test('t');
    t.context = undefined;
    guardFile(suite(t));
  });
  // The proxy refusals: each proxy forwards to a well-formed target, so it
  // passes every other check.
  attempt('proxy context', () => {
    const t = test('t');
    t.context = new Proxy({ task: t }, {});
    guardFile(suite(t));
  });
  attempt('proxy task', () => {
    const target: Node = { type: 'test', name: 't' };
    const t = new Proxy(target, {});
    target.context = { task: t };
    guardFile(suite(t));
  });
  attempt('proxy suite', () => guardFile(suite(new Proxy(suite(test('t')), {}))));
  attempt('proxy task list', () =>
    guardFile(suite({ type: 'suite', name: 'inner', tasks: new Proxy([test('t')], {}) })),
  );
  // The non-plain refusal: a task with a prototype of its own.
  attempt('non-plain task', () => {
    const t = Object.create({ inherited: true }) as Node;
    t.type = 'test';
    t.name = 't';
    t.context = { task: t };
    guardFile(suite(t));
  });

  // The pinned-set check: a stand-in whose context is its own, with a fresh
  // result in state run, never seen by guardFile.
  attempt('unpinned task', () => {
    const t = test('stand-in');
    t.result = { state: 'run' };
    guardTask(t);
  });
  // The proxy check on the initial result: a pinned task whose result is a
  // proxy of a fresh result in state run.
  attempt('proxy result', () => {
    const t = test('t');
    guardFile(suite(t));
    t.result = new Proxy({ state: 'run' }, {});
    guardTask(t);
  });

  // A refusal is a canary failure: the next check throws it again.
  attempt('check after a refusal', () => check('after the cases'));
  writeFileSync(${JSON.stringify(RESULTS)}, JSON.stringify(results));
});
`;

let root = '';
let results: Record<string, string> = {};

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), 'gymcoach-guard-'));
  symlinkSync(NODE_MODULES, path.join(root, 'node_modules'), 'dir');
  const write = (file: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  };
  const p = canaryPaths(ID);
  write(p.guard, canaryFiles(ID).get(p.guard)!);
  write('driver.test.ts', DRIVER(p.guard));
  write(
    'vitest.config.ts',
    `import { defineConfig } from 'vitest/config';\n` +
      `export default defineConfig({ test: { include: ['driver.test.ts'], environment: 'node', maxWorkers: 1 } });\n`,
  );
  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [VITEST, 'run', '--config', 'vitest.config.ts'], {
      cwd: root,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? root, NODE_ENV: 'test' },
      stdio: 'ignore',
    });
    child.on('close', () => resolve());
    child.on('error', () => resolve());
  });
  const file = path.join(root, RESULTS);
  if (existsSync(file)) results = JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}, 120_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

const refused = (what: string) => `${CANARY_FAILURE} (before a test): ${what}`;
const NOT_A_TASK = refused('the test is not a task the runner made');
const BAD_CONTEXT = refused('the test context does not point at its test');

describe('canary guard, unit cases (#506)', () => {
  it('accepts the objects the runner makes', () => {
    expect(results['plain file']).toBe('accepted');
    expect(results['plain result']).toBe('accepted');
    expect(results['function context result']).toBe('accepted');
  });

  it('pins the context link of every test (non-writable context.task)', () => {
    expect(results['context rebind after pinning']).toBe('held');
  });

  it('refuses a context that names another task (context.task === task)', () => {
    expect(results['context of another task']).toBe(BAD_CONTEXT);
  });

  it('refuses a test without a context as a canary failure (context type check)', () => {
    // Without the type check the read of context.task throws a TypeError:
    // the file still fails, but not as a canary failure.
    expect(results['no context']).toBe(BAD_CONTEXT);
  });

  it('refuses a proxy context (context proxy check)', () => {
    expect(results['proxy context']).toBe(BAD_CONTEXT);
  });

  it('refuses a proxy task (task proxy check)', () => {
    expect(results['proxy task']).toBe(NOT_A_TASK);
  });

  it('refuses a task with a prototype of its own (task non-plain check)', () => {
    expect(results['non-plain task']).toBe(NOT_A_TASK);
  });

  it('refuses a proxy suite (suite proxy check)', () => {
    expect(results['proxy suite']).toBe(refused('a suite is not one the runner made'));
  });

  it('refuses a proxy task list (list proxy check)', () => {
    expect(results['proxy task list']).toBe(refused('a task list is not one the runner made'));
  });

  it('refuses a stand-in task the file never pinned (pinned-set check)', () => {
    expect(results['unpinned task']).toBe(
      refused('the running test was not pinned before the file ran'),
    );
  });

  it('refuses a proxy initial result (result proxy check)', () => {
    expect(results['proxy result']).toBe(refused('the test result is not the one the runner made'));
  });

  it('keeps a refusal as a sticky canary failure', () => {
    // The last refusal above, thrown again by a check that found nothing new.
    expect(results['check after a refusal']).toBe(
      refused('the test result is not the one the runner made'),
    );
  });
});
