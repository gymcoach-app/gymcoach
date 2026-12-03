import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_REQUEST_TIMEOUT_MS,
  MIN_REQUEST_TIMEOUT_MS,
  resetRequestTimeoutWarningsForTests,
  resolveRequestTimeoutMs,
} from './timeout';

afterEach(() => {
  vi.restoreAllMocks();
  resetRequestTimeoutWarningsForTests();
});

describe('resolveRequestTimeoutMs (issue #601)', () => {
  it('uses the default when the variable is unset or blank', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', undefined, 120_000)).toBe(120_000);
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', '', 120_000)).toBe(120_000);
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', '   ', 120_000)).toBe(120_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it('accepts a whole number of milliseconds within the bounds', () => {
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', '180000', 120_000)).toBe(180_000);
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', ' 30000 ', 120_000)).toBe(30_000);
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', String(MIN_REQUEST_TIMEOUT_MS), 1)).toBe(
      MIN_REQUEST_TIMEOUT_MS,
    );
    expect(resolveRequestTimeoutMs('X_TIMEOUT_MS', String(MAX_REQUEST_TIMEOUT_MS), 1)).toBe(
      MAX_REQUEST_TIMEOUT_MS,
    );
  });

  it('falls back to the default for anything else, warning once per variable', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const invalid = [
      'abc',
      '0',
      '-1',
      '999',
      '300001',
      '900000',
      '12.5',
      '1e5',
      '0x1000',
      '120s',
      '99999999999999999999',
    ];
    for (const value of invalid) {
      expect(resolveRequestTimeoutMs('A_TIMEOUT_MS', value, 120_000), value).toBe(120_000);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0]![0]);
    expect(line).toContain('A_TIMEOUT_MS');
    expect(line).toContain('120000');
    // The typed value is not echoed.
    expect(line).not.toContain('abc');

    resolveRequestTimeoutMs('B_TIMEOUT_MS', 'nope', 300_000);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('caps at the 300 s Node fetch itself waits for response headers', () => {
    expect(MAX_REQUEST_TIMEOUT_MS).toBe(300_000);
  });
});
