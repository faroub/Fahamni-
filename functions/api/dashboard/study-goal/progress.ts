import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../_shared.ts';
import { learningActivityEvents } from '../../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    let body: { activityType?: string; durationMinutes?: number; label?: string; subjectName?: string };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.activityType || !body.durationMinutes || !body.label) {
      return errorResponse('activityType, durationMinutes, and label are required.', 400, 'MISSING_FIELDS');
    }

    const validActivityTypes = ['STUDY_SESSION', 'LESSON_PROGRESS', 'EXERCISE_COMPLETED', 'EXAM_REVIEW'];
    if (!validActivityTypes.includes(body.activityType)) {
      return errorResponse('Invalid activityType.', 400, 'INVALID_ACTIVITY_TYPE');
    }
    if (
      typeof body.durationMinutes !== 'number' ||
      !Number.isFinite(body.durationMinutes) ||
      body.durationMinutes < 1 ||
      body.durationMinutes > 1440 ||
      !Number.isInteger(body.durationMinutes)
    ) {
      return errorResponse('durationMinutes must be an integer between 1 and 1440.', 400, 'INVALID_DURATION');
    }

    const db = await createD1Db(context.env);
    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const idempotencyKey = `${token.uid}:${body.activityType}:${body.label}:${now}`;

    await db.insert(learningActivityEvents).values({
      profileUid: token.uid,
      activityType: body.activityType,
      sourceTable: 'daily_study_tasks',
      sourceId: idempotencyKey,
      subjectId: null,
      examId: null,
      lessonId: null,
      durationMinutes: body.durationMinutes,
      exerciseCountDelta: 0,
      label: body.label,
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
