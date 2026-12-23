import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { quizAttempts } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await context.request.json();

    const [attempt] = await db
      .insert(quizAttempts)
      .values({
        profileUid: token.uid,
        subjectName: body.subjectName || 'Mathématiques',
        attemptType: body.attemptType || 'PRACTICE',
        score: body.score ?? 0,
        maxScore: body.maxScore ?? 20,
        accuracyPercent: body.accuracyPercent ?? 0,
        durationSeconds: body.durationSeconds ?? 0,
        weakTopicsJson: body.weakTopics ?? [],
        idempotencyKey: body.idempotencyKey ?? null,
      })
      .returning();

    return jsonResponse({ attempt }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
