import { NextResponse } from 'next/server';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { LlmError } from '@/lib/llm';
import { aiErrorResponse } from '@/lib/ai-error-response';
import { rateLimit } from '@/lib/rate-limit';
import { todayWorkoutRequestSchema } from '@/lib/schemas/today-workout';
import { draftTodayWorkout, TodayWorkoutError } from '@/lib/today-workout';

// POST /api/coach/today: "Plan today for me" (issue #539). Drafts ONE
// workout from the time available, the muscles that are recovered and, when a
// gym is given, what that gym can offer, and returns it with the values the
// repair step adjusted and a draft id. Nothing is saved (issue #611): the card
// shows the draft, and POST /api/coach/today/start saves and starts it.
// Regenerate is another call to this route and counts against the same caps.
// `gymId` must be one of the caller's gyms (404 otherwise). The model's answer
// is Zod-validated and, with a gym, checked against the exercises available
// there.
// Each call spends the instance's AI budget, so it is rate-limited per user,
// by the minute and by the day (as the debrief is in app/api/coach/route.ts):
// a session a day needs a few calls at most.
const TODAY_PER_MINUTE = 10;
const TODAY_PER_DAY = 20;

export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    const rl = rateLimit(`coach-today:${userId}`, TODAY_PER_MINUTE, 60_000);
    const daily = rl.ok
      ? rateLimit(`coach-today-day:${userId}`, TODAY_PER_DAY, 24 * 60 * 60_000)
      : rl;
    if (!daily.ok) {
      return NextResponse.json(
        { error: 'Too many generations. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(daily.retryAfterSec) } },
      );
    }
    const request = await parseJsonBody(req, todayWorkoutRequestSchema);
    const draft = await draftTodayWorkout(userId, request);
    return NextResponse.json(draft, { status: 200 });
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
