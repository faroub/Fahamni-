import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { learningActivityEvents } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const body = await parseJsonBody<{ durationMinutes?: number; label?: string; idempotencyKey?: string }>(context.request);

    // Validate duration (1-1440 minutes)
    const durationMinutes = body.durationMinutes;
    if (typeof durationMinutes !== 'number' || !Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      return errorResponse('durationMinutes must be between 1 and 1440.', 400, 'INVALID_DURATION');
    }

    // Validate label
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 200) : '';
    if (!label) {
      return errorResponse('label is required.', 400, 'MISSING_LABEL');
    }

    const db = await createD1Db(context.env);
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    // Idempotency key: use provided or generate from content
    const idempotencyKey = body.idempotencyKey || `${token.uid}:STUDY_SESSION:${label}:${durationMinutes}:${today}`;

    // Check for duplicate
    const existing = await db
      .select()
      .from(learningActivityEvents)
      .where(eq(learningActivityEvents.idempotencyKey, idempotencyKey))
      .limit(1);

    if (existing.length > 0) {
      return jsonResponse({ ok: true, idempotentReplay: true }, 200);
    }

    await db.insert(learningActivityEvents).values({
      profileUid: token.uid,
      activityType: 'STUDY_SESSION',
      sourceTable: 'daily_study_tasks',
      sourceId: idempotencyKey,
      subjectId: null,
      examId: null,
      lessonId: null,
      durationMinutes: Math.floor(durationMinutes),
      exerciseCountDelta: 0,
      label,
      idempotencyKey,
      occurredAt: now,
      activityDateUtc: today,
    });

    return jsonResponse({ ok: true }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};