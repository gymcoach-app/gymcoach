import { NextResponse } from 'next/server';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { LlmError } from '@/lib/llm';
import { aiErrorResponse } from '@/lib/ai-error-response';
import { rateLimit } from '@/lib/rate-limit';
import { todayWorkoutRequestSchema } from '@/lib/schemas/today-workout';
import { generateTodayWorkout, TodayWorkoutError } from '@/lib/today-workout';

// POST /api/coach/today: "Plan today for me" (issue #539). Generates ONE
// workout from the time available, the muscles that are recovered and, when a
// gym is given, what that gym can offer, then saves it as an ordinary workout
// of the user's "Generated sessions" program and returns its id. The client
// starts it through POST /api/sessions like any other workout.
// `gymId` must be one of the caller's gyms (404 otherwise). The model's answer
// is Zod-validated and, with a gym, checked against the exercises available
// there; nothing is written when it fails either check.
export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    const rl = rateLimit(`coach-today:${userId}`, 10, 60_000);
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many generations. Please wait a moment.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
      );
    }
    const request = await parseJsonBody(req, todayWorkoutRequestSchema);
    const workout = await generateTodayWorkout(userId, request);
    return NextResponse.json(workout, { status: 201 });
  } catch (err) {
    if (err instanceof LlmError) {
      return aiErrorResponse('today session', err);
    }
    if (err instanceof TodayWorkoutError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    return handleApiError(err);
  }
}
