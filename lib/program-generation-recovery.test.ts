import { describe, it, expect, beforeEach, vi } from 'vitest';

// Issue #601: POST /api/programs/generate with a model answer that needs the
// bounded repair, or that the strict schema still refuses. The provider and
// the database are mocked; the parsing, the repair and the route are real.

const { completeMock, dbMock, userIds } = vi.hoisted(() => ({
  completeMock: vi.fn(),
  dbMock: {
    user: { findUnique: vi.fn() },
    exercise: { findMany: vi.fn() },
  },
  userIds: { next: 0 },
}));

vi.mock('@/lib/db', () => ({ db: dbMock }));

vi.mock('@/lib/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/llm')>()),
  getLlmProvider: () => ({
    id: 'openai-compatible',
    label: 'OpenAI-compatible',
    apiKeyEnvVar: 'OPENAI_COMPATIBLE_API_KEY',
    model: 'local/model',
    isConfigured: () => true,
    complete: completeMock,
    stream: vi.fn(),
  }),
}));

// A fresh user per request keeps the per-user generation rate limit out of
// the way.
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  requireApiUserId: async () => `user-${++userIds.next}`,
}));

import { POST } from '@/app/api/programs/generate/route';

const exercise = {
  name: 'Barbell bench press',
  muscleGroup: 'CHEST',
  category: 'COMPOUND',
  targetSets: 4,
  targetRepsMin: 6,
  targetRepsMax: 10,
  targetRIR: 2,
  restSec: 120,
};

function program(patch: Record<string, unknown>) {
  return {
    name: 'Upper / Lower',
    phase: 'Hypertrophy',
    workouts: [{ name: 'Upper', exercises: [{ ...exercise }, { ...exercise, ...patch }] }],
  };
}

function reply(body: unknown) {
  completeMock.mockResolvedValue({ text: JSON.stringify(body), modelUsed: 'local/model' });
}

function generate(goal = 'Hypertrophy, four sessions a week') {
  return POST(
    new Request('http://test.local/api/programs/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ goal }),
    }),
  );
}

beforeEach(() => {
  completeMock.mockReset();
  dbMock.user.findUnique.mockResolvedValue(null);
  dbMock.exercise.findMany.mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('POST /api/programs/generate with a repairable program', () => {
  it('returns the program with restSec 0 moved to 15 and the adjustment listed', async () => {
    reply(program({ restSec: 0 }));
    const res = await generate();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      program: { workouts: { exercises: { restSec: number }[] }[] };
      adjustments: unknown[];
    };
    expect(body.program.workouts[0]!.exercises.map((e) => e.restSec)).toEqual([120, 15]);
    expect(body.adjustments).toEqual([
      {
        path: 'workouts.0.exercises.1.restSec',
        workoutIndex: 0,
        exerciseIndex: 1,
        field: 'restSec',
        received: 0,
        used: 15,
      },
    ]);
  });

  it('returns an empty adjustments list for a valid program', async () => {
    reply(program({}));
    const res = await generate();
    expect(res.status).toBe(200);
    expect(((await res.json()) as { adjustments: unknown[] }).adjustments).toEqual([]);
  });
});

describe('POST /api/programs/generate with a program the schema refuses', () => {
  it('names the field path and the rule of an unknown muscle group', async () => {
    reply(program({ muscleGroup: 'WINGS' }));
    const res = await generate();
    expect(res.status).toBe(502);
    const body = (await res.json()) as {
      code: string;
      error: string;
      issues: { path: string; message: string }[];
    };
    expect(body.code).toBe('ai_invalid_program');
    expect(body.issues).toHaveLength(1);
    expect(body.issues[0]!.path).toBe('workouts.0.exercises.1.muscleGroup');
    expect(body.issues[0]!.message).toMatch(/Invalid enum value/);
    expect(body.error).toContain('workouts.0.exercises.1.muscleGroup');
  });

  it('does not invent a set: targetSets 0 is refused with its path', async () => {
    reply(program({ targetSets: 0 }));
    const res = await generate();
    expect(res.status).toBe(502);
    const body = (await res.json()) as { issues: { path: string }[] };
    expect(body.issues.map((i) => i.path)).toEqual(['workouts.0.exercises.1.targetSets']);
  });

  it('answers with the same code and no issues when there is no JSON at all', async () => {
    completeMock.mockResolvedValue({ text: 'Sorry, I cannot help.', modelUsed: 'local/model' });
    const res = await generate();
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: 'The generated program could not be parsed: No JSON object found in the model response.',
      code: 'ai_invalid_program',
      issues: [],
    });
  });
});

describe('POST /api/programs/generate goal length', () => {
  it('accepts a 5000-character goal and sends it whole', async () => {
    reply(program({}));
    const goal = 'x'.repeat(5000);
    const res = await generate(goal);
    expect(res.status).toBe(200);
    const request = completeMock.mock.calls[0]![0] as { messages: { content: string }[] };
    expect(request.messages[0]!.content).toContain(goal);
  });

  it('refuses a goal over 5000 characters before calling the model', async () => {
    const res = await generate('x'.repeat(5001));
    expect(res.status).toBe(400);
    expect(completeMock).not.toHaveBeenCalled();
  });
});
