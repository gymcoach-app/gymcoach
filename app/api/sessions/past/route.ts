import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { pastSessionSchema } from '@/lib/schemas/session';
import { ApiError, handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { resolvePastSessionTarget } from '@/lib/past-session';
import { rateLimit } from '@/lib/rate-limit';

const PAST_SESSIONS_PER_MINUTE = 30;

// POST /api/sessions/past: logs a workout that already happened (issue #389),
// on one of the user's workouts or as a freestyle session.
//
// The session is created FINISHED, with the start and the duration the lifter
// gave, so it is never the "session in progress" of the home page and it never
// resumes, replaces or closes one: unlike POST /api/sessions, this route does
// not look at the unfinished sessions at all. Its sets are then entered
// through the history editor (`amend: true` on the set routes). The window and
// ownership rules live in lib/past-session.ts, shared with the MCP log_session
// tool.
export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    // Generous for a person entering old workouts one by one, small enough
    // that a script cannot fill a history with empty sessions.
    const rl = rateLimit(`past-session:${userId}`, PAST_SESSIONS_PER_MINUTE, 60_000);
    if (!rl.ok) {
      throw new ApiError(429, `Too many workouts logged. Retry in ${rl.retryAfterSec}s.`);
    }
    const data = await parseJsonBody(req, pastSessionSchema);
    const { workout, gymId, finishedAt } = await resolvePastSessionTarget(db, userId, data);

    const created = await db.session.create({
      data: {
        userId,
        workoutId: workout?.id ?? null,
        programId: workout?.programId ?? null,
        freestyle: !workout,
        gymId,
        startedAt: data.startedAt,
        finishedAt,
      },
    });
    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
