import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { quizAttempts } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{
      subjectName?: string;
      attemptType?: string;
      score?: number;
      maxScore?: number;
      accuracyPercent?: number;
      durationSeconds?: number;
      weakTopics?: unknown[];
      idempotencyKey?: string;
    }>(context.request);

    const subjectName = typeof body.subjectName === 'string' && body.subjectName.trim().length > 0
      ? body.subjectName.trim().slice(0, 200)
      : 'Mathématiques';

    const attemptType = body.attemptType === 'PRACTICE' || body.attemptType === 'MOCK_EXAM'
      ? body.attemptType
      : 'PRACTICE';

    const score = typeof body.score === 'number' && Number.isFinite(body.score) && body.score >= 0
      ? Math.floor(body.score)
      : 0;

    const maxScore = typeof body.maxScore === 'number' && Number.isFinite(body.maxScore) && body.maxScore > 0
      ? Math.floor(body.maxScore)
      : 20;

    if (score > maxScore) {
      return errorResponse('Score cannot exceed max score.', 400, 'INVALID_SCORE');
    }

    const accuracyPercent = typeof body.accuracyPercent === 'number' && Number.isFinite(body.accuracyPercent)
      ? Math.max(0, Math.min(100, Math.round(body.accuracyPercent)))
      : Math.round((score / maxScore) * 100);

    const durationSeconds = typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds) && body.durationSeconds >= 0
      ? Math.floor(body.durationSeconds)
      : 0;

    const weakTopics = Array.isArray(body.weakTopics)
  ? body.weakTopics.filter((t): t is string => typeof t === 'string').map(t => t.slice(0, 100)).slice(0, 50)
  : [];

    // Idempotency check
    if (body.idempotencyKey) {
      const existing = await db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.idempotencyKey, body.idempotencyKey))
        .limit(1);
      if (existing.length > 0) {
        return jsonResponse({ attempt: existing[0], idempotentReplay: true }, 200);
      }
    }

    const [attempt] = await db
      .insert(quizAttempts)
      .values({
        profileUid: token.uid,
        subjectName,
        attemptType,
        score,
        maxScore,
        accuracyPercent,
        durationSeconds,
        weakTopicsJson: weakTopics,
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