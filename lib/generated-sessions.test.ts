import { describe, it, expect } from 'vitest';
import {
  GENERATED_SESSIONS_PROGRAM_NAME,
  hasDefaultGeneratedName,
  programDisplayName,
} from './generated-sessions';

// The generated sessions program is shown under a translated label while it
// keeps its default name, and is told apart by its kind, never by its name
// (issue #611).
describe('programDisplayName', () => {
  const label = 'Séances générées';
  const localize = (name: string) => `<${name}>`;

  it('shows the translated label for the generated program under its default name', () => {
    const program = { name: GENERATED_SESSIONS_PROGRAM_NAME, kind: 'GENERATED_SESSIONS' as const };
    expect(hasDefaultGeneratedName(program)).toBe(true);
    expect(programDisplayName(program, label, localize)).toBe(label);
  });

  it("shows a user's own program of the same name as typed", () => {
    for (const kind of ['STANDARD' as const, null, undefined]) {
      const program = { name: GENERATED_SESSIONS_PROGRAM_NAME, kind };
      expect(hasDefaultGeneratedName(program)).toBe(false);
      expect(programDisplayName(program, label, localize)).toBe(
        `<${GENERATED_SESSIONS_PROGRAM_NAME}>`,
      );
    }
  });

  it('shows the name the user gave the generated program', () => {
    const program = { name: 'My AI days', kind: 'GENERATED_SESSIONS' as const };
    expect(hasDefaultGeneratedName(program)).toBe(false);
    expect(programDisplayName(program, label, localize)).toBe('<My AI days>');
  });

  it('returns the name itself without a localizer', () => {
    expect(programDisplayName({ name: 'Upper', kind: 'STANDARD' }, label)).toBe('Upper');
  });
});
