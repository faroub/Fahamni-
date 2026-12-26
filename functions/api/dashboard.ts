import { createD1Db, authenticateRequest, jsonResponse, errorResponse , authenticateRequestWithDb} from './_shared.ts';
import { profiles, studentProfiles, exams, aiConversations } from '../../src/db/schema.d1.ts';
import { eq, count } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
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

    const student = studentProfile[0];
    return jsonResponse({
      stats: {
        studyStreakDays: student?.studyStreakDays || 0,
        dailyGoalMinutes: student?.dailyGoalMinutes || 90,
        studyMinutesLogged: 0,
        examsPublishedTotal: examCount[0]?.count || 0,
        examsViewedCount: 0,
        examsMasteredCount: 0,
        favoritesCount: 0,
        aiConversationsCount: conversationCount[0]?.count || 0,
        quizAttemptsCount: 0,
        avgAccuracyPercent: 0,
      },
      recommendedLessons: [],
      recentlyViewedExams: [],
      savedForLaterExams: [],
      subjectMastery: [],
      upcomingExams: [],
      aiConfigured: true,
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
