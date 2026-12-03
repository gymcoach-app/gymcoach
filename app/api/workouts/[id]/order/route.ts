import { NextResponse } from 'next/server';
import { workoutOrderInputSchema } from '@/lib/schemas/workout';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { assertOwnedWorkout, saveWorkoutOrder } from '@/lib/programs/workout-order';

interface Params {
  params: Promise<{ id: string }>;
}

// PUT /api/workouts/[id]/order (issue #557): saves a new order for the
// exercises of one workout. The body is the complete list of the workout's
// ProgramExercise ids, top to bottom; each row gets order 1..n.
//
// The list must be exactly a permutation of the workout's current rows. A
// missing, extra, duplicated or foreign id (another workout's, another
// user's, unknown) is a 400 and nothing is written, so a client holding a
// stale list cannot corrupt the order - it reloads and tries again. An order
// that splits a superset (its members not next to each other) is a 400 too
// (#602); the editor moves a superset as one block, so it never sends one.
// The rules live in lib/programs/workout-order.ts, shared with the
// reorder_workout_exercises MCP tool (issue #602).
export async function PUT(req: Request, props: Params) {
  const params = await props.params;
  try {
    const userId = await requireApiUserId();
    // Scoped existence probe (issue #317): a stranger's or unknown workout id
    // is a 404 before any 400 about the body.
    await assertOwnedWorkout(userId, params.id);

    const { programExerciseIds } = await parseJsonBody(req, workoutOrderInputSchema);

    await saveWorkoutOrder(userId, params.id, programExerciseIds);

    return NextResponse.json({ ok: true, programExerciseIds });
  } catch (err) {
    return handleApiError(err);
  }
}
