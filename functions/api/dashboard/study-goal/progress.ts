import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { learningActivityEvents } from '../../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);

    let body: { activityType?: string; durationMinutes?: number; label?: string; subjectName?: string };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.activityType || !body.durationMinutes || !body.label) {
      return errorResponse('activityType, durationMinutes, and label are required.', 400, 'MISSING_FIELDS');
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
