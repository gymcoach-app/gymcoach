import { NextResponse } from 'next/server';
import { handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { buildProgramFromGenerated } from '@/lib/program-generation';
import { generatedProgramSchema } from '@/lib/schemas/program-generation';

export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    const program = await parseJsonBody(req, generatedProgramSchema);
    // The draft of the program generator: a name the model or the user wrote
    // another way than the catalog ("Push-ups" for "Push-up") reuses the
    // catalog exercise, as the draft step matched it (issue #611).
    const id = await buildProgramFromGenerated(userId, program, undefined, {
      matchCatalogNames: true,
    });
    return NextResponse.json({ id }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
