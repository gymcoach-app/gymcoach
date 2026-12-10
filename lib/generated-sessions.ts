import type { ProgramKind } from '@/lib/prisma-client';

// The program "Plan today for me" saves its sessions in (issues #539, #611).
// Pure module (no DB import), so client components can use the label rule.
//
// The program is found by Program.kind, never by its name: a user's own
// program called "Generated sessions" is an ordinary program, and the
// generated one keeps working when the user renames it.

// Name and phase it is created with. The name is stored in English and shown
// under a translated label while the user keeps it (programDisplayName).
export const GENERATED_SESSIONS_PROGRAM_NAME = 'Generated sessions';
export const GENERATED_SESSIONS_PROGRAM_PHASE = 'General';

// How many generated workouts the program keeps. Older ones are pruned when a
// new one is saved, except a workout with a session still in progress
// (lib/program-generation.ts, pruneGeneratedSessions).
export const GENERATED_SESSIONS_KEEP = 30;

export interface ProgramNameFields {
  name: string;
  kind?: ProgramKind | null;
}

// True for the generated sessions program while it still has its default
// name: that name is the app's, so it is shown translated. A name the user
// typed is theirs and is shown as typed.
export function hasDefaultGeneratedName(program: ProgramNameFields): boolean {
  return program.kind === 'GENERATED_SESSIONS' && program.name === GENERATED_SESSIONS_PROGRAM_NAME;
}

// The name to show for a program: the translated label for the generated
// sessions program under its default name, otherwise `localize(name)` (the
// display rules of i18n/training-names.ts, or the name itself).
export function programDisplayName(
  program: ProgramNameFields,
  generatedLabel: string,
  localize: (name: string) => string = (name) => name,
): string {
  return hasDefaultGeneratedName(program) ? generatedLabel : localize(program.name);
}
