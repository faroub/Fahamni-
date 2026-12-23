import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../../../_shared.ts';
import { lessons } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ status?: string; studyMinutesDelta?: number }>(context.request);

    const lessonId = Number(context.params?.lessonId);
    if (!Number.isInteger(lessonId) || lessonId <= 0) {
      return errorResponse('Invalid lesson id.', 400, 'INVALID_LESSON_ID');
    }

    const [existing] = await db
      .select()
      .from(lessons)
      .where(eq(lessons.id, lessonId))
      .limit(1);

    if (!existing) {
      return errorResponse('Lesson not found.', 404, 'LESSON_NOT_FOUND');
    }

    return jsonResponse({ progress: { lessonId, status: body.status || 'IN_PROGRESS', studyMinutesDelta: body.studyMinutesDelta || 0 } });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
