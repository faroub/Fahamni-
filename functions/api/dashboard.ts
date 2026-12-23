import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from './_shared.ts';
import { profiles, studentProfiles, exams, aiConversations } from '../../src/db/schema.d1.ts';
import { eq, count } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);

    const profile = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, token.uid))
      .limit(1);

    if (profile.length === 0) {
      return errorResponse('Account not found.', 404, 'ACCOUNT_NOT_FOUND');
    }

    const studentProfile = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    const examCount = await db
      .select({ count: count() })
      .from(exams)
      .where(eq(exams.publicationStatus, 'PUBLISHED'));

    const conversationCount = await db
      .select({ count: count() })
      .from(aiConversations)
      .where(eq(aiConversations.profileUid, token.uid));

    return jsonResponse({
      profile: profile[0],
      studentProfile: studentProfile[0] || null,
      stats: {
        totalExams: examCount[0]?.count || 0,
        totalConversations: conversationCount[0]?.count || 0,
        creditsDzd: studentProfile[0]?.creditsDzd || 0,
        planTier: studentProfile[0]?.planTier || 'FREE',
      },
      aiConfigured: true,
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
