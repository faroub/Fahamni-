import { createD1Db, authenticateRequest, jsonResponse, errorResponse , authenticateRequestWithDb} from '../../_shared.ts';
import { favorites } from '../../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const examId = Number(context.params?.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return errorResponse('Invalid exam ID.', 400, 'INVALID_EXAM_ID');
    }

    // Filter by itemType AND itemId to avoid deleting unrelated favorites
    const [existing] = await db
      .select()
      .from(favorites)
      .where(
        and(
          eq(favorites.profileUid, token.uid),
          eq(favorites.itemType, 'EXAM'),
          eq(favorites.itemId, examId)
        )
      )
      .limit(1);

    if (existing) {
      await db.delete(favorites).where(eq(favorites.id, existing.id));
      return jsonResponse({ examId, isBookmarked: false });
    }

    await db.insert(favorites).values({
      profileUid: token.uid,
      itemType: 'EXAM',
      itemId: examId,
    });
    return jsonResponse({ examId, isBookmarked: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};