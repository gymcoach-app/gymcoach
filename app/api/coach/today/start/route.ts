import { NextResponse } from 'next/server';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { rateLimit } from '@/lib/rate-limit';
import { todayStartRequestSchema } from '@/lib/schemas/today-workout';
import { startTodayWorkout, TodayWorkoutError } from '@/lib/today-workout';

// POST /api/coach/today/start: the Start step of "Plan today for me" (issue
// #611). Saves the draft the lifter saw in the generated sessions program and
// starts it, in one transaction, and returns the session id. A retry with the
// same draft id saves nothing new and answers 200 with the first Start's
// session; a first Start answers 201.
// The draft is checked again: the strict schema, the gym's exercises when a
// gym is given (`gymId` must be one of the caller's gyms, 404 otherwise; 422
// `not_in_gym` when an exercise is not available there), the draft step's
// repair for the `minutes` the draft was asked for (400 when it would change
// a value: the cardio plausibility rules of issue #617 included), and the
// catalog's cardio rule when it is written (400). A replayed draft id is
// answered before the gym is checked, so a retry still finds its session
// after the gym was deleted or emptied.
// No AI call is made, but each first Start writes a workout: limited per user
// and minute here, and to TODAY_STARTS_PER_DAY first Starts in 24 hours,
// counted in the database (429), so a script that skips the draft step
// cannot fill the database (lib/today-workout.ts, requireStartBudget).
const START_PER_MINUTE = 20;

export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    const rl = rateLimit(`coach-today-start:${userId}`, START_PER_MINUTE, 60_000);
    if (!rl.ok) {
      return NextResponse.json(
        { error: 'Too many requests. Please try again later.' },
        { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
      );
    }
    const request = await parseJsonBody(req, todayStartRequestSchema);
    const started = await startTodayWorkout(userId, request);
    return NextResponse.json(started, { status: started.replayed ? 200 : 201 });
  } catch (err) {
    if (err instanceof TodayWorkoutError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    return handleApiError(err);
  }
}
