import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../../../_shared.ts';
import { lessons, learningActivityEvents } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const lessonId = Number(context.params?.lessonId);
    if (!Number.isInteger(lessonId) || lessonId <= 0) {
      return errorResponse('Invalid lesson id.', 400, 'INVALID_LESSON_ID');
    }

    const body = await parseJsonBody<{ status?: string; studyMinutesDelta?: number }>(context.request);

    // Validate status
    const validStatuses = ['NOT_STARTED', 'IN_PROGRESS', 'COMPLETED', 'MASTERED'];
    const status = validStatuses.includes(body.status || '') ? body.status! : 'IN_PROGRESS';

    // Validate study minutes delta
    const studyMinutesDelta = typeof body.studyMinutesDelta === 'number' && Number.isFinite(body.studyMinutesDelta)
      ? Math.max(0, Math.min(60, Math.floor(body.studyMinutesDelta)))
      : 0;

    const [existing] = await db
      .select()
      .from(lessons)
      .where(eq(lessons.id, lessonId))
      .limit(1);

    if (!existing) {
      return errorResponse('Lesson not found.', 404, 'LESSON_NOT_FOUND');
    }

    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    // Persist progress as a learning activity event
    if (studyMinutesDelta > 0) {
      await db.insert(learningActivityEvents).values({
        profileUid: token.uid,
        activityType: 'LESSON_PROGRESS',
        sourceTable: 'lessons',
        sourceId: String(lessonId),
        subjectId: null,
        examId: null,
        lessonId,
        durationMinutes: studyMinutesDelta,
        exerciseCountDelta: 0,
        label: `Lesson ${lessonId}: ${status}`,
        idempotencyKey: `${token.uid}:LESSON_PROGRESS:${lessonId}:${status}:${today}`,
        occurredAt: now,
        activityDateUtc: today,
      });
    }

    return jsonResponse({ progress: { lessonId, status, studyMinutesDelta } });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};