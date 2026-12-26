import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from './_shared.ts';
import { profiles, studentProfiles } from '../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    // 1. Authenticate
    const token = await authenticateRequestWithDb(context.request, context.env);

    // 2. Get D1 database
    const db = await createD1Db(context.env);

    // 3. Fetch profile + student profile
    const profile = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, token.uid))
      .limit(1);

    if (profile.length === 0) {
      return errorResponse('Account not found.', 404, 'ACCOUNT_NOT_FOUND');
    }

    const studentProfileRows = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    const studentProfile = studentProfileRows[0] ?? {
      id: 0,
      profileUid: token.uid,
      educationLevel: 'BAC',
      academicYear: '3AS',
      branch: 'Sciences Expérimentales',
      wilaya: '16 — Alger Centre',
      lycee: 'Lycée Frantz Fanon',
      examCenter: 'Centre ONEC Alger-Est',
      matricule: '',
      phone: '',
      dailyGoalMinutes: 90,
      studyStreakDays: 0,
      targetGrade: 16.5,
      preferredDialect: 'mixte',
      pedagogicStyle: 'rigorous',
      autoOcrBareme: true,
      darkFormulaMode: false,
      notificationsJson: '{}',
      creditsDzd: 1250,
      planTier: 'FREE',
      onboardingCompleted: 0,
      createdAt: '',
      updatedAt: '',
    };

    return jsonResponse({
      account: {
        ...profile[0],
        studentProfile,
      },
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
