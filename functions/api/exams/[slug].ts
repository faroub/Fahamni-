import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { exams } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    // 1. Authenticate
    await authenticateRequest(context.request);

    // 2. Get slug from path param
    const slug = context.params?.slug;
    if (!slug || typeof slug !== 'string' || slug.length > 120) {
      return errorResponse('Invalid exam identifier.', 400, 'INVALID_EXAM_ID');
    }

    // 3. Get D1 database
    const db = await createD1Db(context.env);

    // 4. Fetch exam by slug
    const exam = await db
      .select()
      .from(exams)
      .where(eq(exams.slug, slug))
      .limit(1);

    if (exam.length === 0) {
      return errorResponse('Exam not found.', 404, 'EXAM_NOT_FOUND');
    }

    return jsonResponse({ exam: exam[0] });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
