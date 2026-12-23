import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { courses } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    let body: { slug?: string; subjectId?: number; branchId?: number; levelId?: number; title?: string; arabicTitle?: string; description?: string; estimatedMinutes?: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.slug || !body.title) {
      return errorResponse('slug and title are required.', 400, 'MISSING_FIELDS');
    }

    const db = await createD1Db(context.env);

    const [created] = await db
      .insert(courses)
      .values({
        slug: body.slug,
        subjectId: body.subjectId ?? null,
        branchId: body.branchId ?? null,
        levelId: body.levelId ?? null,
        title: body.title,
        arabicTitle: body.arabicTitle ?? '',
        description: body.description ?? '',
        estimatedMinutes: body.estimatedMinutes ?? 45,
      })
      .returning();

    return jsonResponse({ course: created }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
