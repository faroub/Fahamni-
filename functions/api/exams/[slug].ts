import { createD1Db, authenticateRequest, authenticateRequestWithDb, requireAdmin, jsonResponse, errorResponse } from '../_shared.ts';
import { exams } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    // 1. Authenticate (JWT verified, claims validated)
    const auth = await authenticateRequestWithDb(context.request, context.env);

    // 2. Get slug from path param
    const slug = context.params?.slug;
    if (!slug || typeof slug !== 'string' || slug.length > 120) {
      return errorResponse('Invalid exam identifier.', 400, 'INVALID_EXAM_ID');
    }

    // 3. Get D1 database
    const db = await createD1Db(context.env);

    // 4. Fetch exam by slug
    const rows = await db
      .select()
      .from(exams)
      .where(eq(exams.slug, slug))
      .limit(1);

    if (rows.length === 0) {
      return errorResponse('Exam not found.', 404, 'EXAM_NOT_FOUND');
    }

    const exam = rows[0];

    // 5. Publication gating: only PUBLISHED exams are visible to ordinary
    //    students. Unpublished (DRAFT/ARCHIVED) exams are accessible only to
    //    DB-verified administrators. Return 404 (not 403) for inaccessible
    //    unpublished exams to avoid disclosing their existence.
    let isAdmin = false;
    if (exam.publicationStatus !== 'PUBLISHED') {
      try {
        await requireAdmin(context, auth);
        isAdmin = true;
      } catch {
        return errorResponse('Exam not found.', 404, 'EXAM_NOT_FOUND');
      }
    } else {
      // Even published exams: check admin status to decide whether to expose
      // privileged correction material (contentJson). We do not trust JWT claims;
      // only a DB-verified admin may receive contentJson.
      try {
        await requireAdmin(context, auth);
        isAdmin = true;
      } catch {
        isAdmin = false;
      }
    }

    // Strip privileged correction material (answer keys, solutions, rubrics,
    // internal explanations) from student-facing responses. Only DB-verified
    // administrators receive contentJson.
    const { contentJson: _contentJson, ...safeExam } = exam as any;
    const responseExam = isAdmin ? exam : safeExam;

    return jsonResponse({ exam: responseExam });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
