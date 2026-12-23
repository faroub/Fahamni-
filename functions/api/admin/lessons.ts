import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { lessons } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    let body: { courseId?: number; title?: string; arabicTitle?: string; contentMarkdown?: string; estimatedMinutes?: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.courseId || !body.title) {
      return errorResponse('courseId and title are required.', 400, 'MISSING_FIELDS');
    }

    const db = await createD1Db(context.env);

    const [created] = await db
      .insert(lessons)
      .values({
        courseId: body.courseId,
        title: body.title,
        arabicTitle: body.arabicTitle ?? '',
        contentMarkdown: body.contentMarkdown ?? '',
        estimatedMinutes: body.estimatedMinutes ?? 20,
      })
      .returning();

    return jsonResponse({ lesson: created }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
