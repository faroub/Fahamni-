import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../_shared.ts';
import { studentProgress } from '../../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const examId = Number(context.params?.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return errorResponse('Invalid exam ID.', 400, 'INVALID_EXAM_ID');
    }

    const [existing] = await db
      .select()
      .from(studentProgress)
      .where(and(eq(studentProgress.profileUid, token.uid), eq(studentProgress.examId, examId)))
      .limit(1);

    if (existing) {
      await db
        .update(studentProgress)
        .set({ status: 'MASTERED', masteryPercent: 100, updatedAt: new Date().toISOString() })
        .where(and(eq(studentProgress.profileUid, token.uid), eq(studentProgress.examId, examId)));
      return jsonResponse({ examId, isMastered: true });
    }

    await db.insert(studentProgress).values({
      profileUid: token.uid,
      examId,
      masteryPercent: 100,
      studyMinutes: 0,
      status: 'MASTERED',
    });
    return jsonResponse({ examId, isMastered: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
