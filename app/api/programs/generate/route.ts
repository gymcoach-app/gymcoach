import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { LlmError } from '@/lib/llm';
import { aiErrorResponse } from '@/lib/ai-error-response';
import { rateLimit } from '@/lib/rate-limit';
import { generateProgramDraft } from '@/lib/program-generation';
import { PROGRAM_GOAL_MAX_LENGTH, PROGRAM_GOAL_MIN_LENGTH } from '@/lib/schemas/program-goal';

const bodySchema = z.object({
  goal: z
    .string()
    .trim()
    .min(PROGRAM_GOAL_MIN_LENGTH, 'Describe your goal in a bit more detail.')
    .max(PROGRAM_GOAL_MAX_LENGTH),
});

// POST /api/programs/generate: returns a structured program draft for the
// user to preview and edit, with the values the repair step moved into range
// (`adjustments`, issue #601). Does not persist anything: saving goes through
// /api/programs/build, which validates the draft with the strict schema again.
export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    const rl = rateLimit(`generate:${userId}`, 10, 60_000);
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many generations. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
      );
    }
    const { goal } = await parseJsonBody(req, bodySchema);
    const { program, adjustments } = await generateProgramDraft(userId, goal);
    return NextResponse.json({ program, adjustments });
  } catch (err) {
    if (err instanceof LlmError) {
      return aiErrorResponse('program generation', err);
    }
    return handleApiError(err);
  }
}
