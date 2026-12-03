import { NextResponse } from 'next/server';
import { z } from 'zod';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { LlmError } from '@/lib/llm';
import { aiErrorResponse, describeAiFailure } from '@/lib/ai-error-response';
import { rateLimit } from '@/lib/rate-limit';
import { GeneratedProgramInvalidError, generateProgramDraft } from '@/lib/program-generation';
import { PROGRAM_GOAL_MAX_LENGTH, PROGRAM_GOAL_MIN_LENGTH } from '@/lib/schemas/program-goal';

const bodySchema = z.object({
  goal: z
    .string()
    .trim()
    .min(PROGRAM_GOAL_MIN_LENGTH, 'Describe your goal in a bit more detail.')
    .max(PROGRAM_GOAL_MAX_LENGTH),
});

// At most this many validation issues go back to the client, each path and
// rule cut to a bounded length.
const MAX_ISSUES = 20;
const MAX_ISSUE_TEXT = 200;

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
    // The model answered with a program the strict schema refused: name each
    // field path and rule (issue #601) instead of a bare provider error. A
    // failure with no issue (no JSON, invalid JSON) keeps the provider error
    // answer below: a translated code, never parser or model text.
    if (err instanceof GeneratedProgramInvalidError && err.issues.length > 0) {
      describeAiFailure('program generation', err);
      const issues = err.issues.slice(0, MAX_ISSUES).map((i) => ({
        path: i.path.slice(0, MAX_ISSUE_TEXT),
        message: i.message.slice(0, MAX_ISSUE_TEXT),
      }));
      return NextResponse.json(
        {
          error: `The generated program did not pass validation: ${issues
            .map((i) => `${i.path}: ${i.message}`)
            .join('; ')}`,
          code: 'ai_invalid_program',
          issues,
        },
        { status: 502, headers: { 'Cache-Control': 'no-store' } },
      );
    }
    if (err instanceof LlmError) {
      return aiErrorResponse('program generation', err);
    }
    return handleApiError(err);
  }
}
