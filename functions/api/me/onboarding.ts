import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { profiles, studentProfiles } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPut = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    let body: {
      fullName?: string;
      arabicName?: string;
      preferredLang?: string;
      educationLevel?: string;
      academicYear?: string;
      branch?: string;
      wilaya?: string;
      lycee?: string;
      dailyGoalMinutes?: number;
      targetGrade?: number;
      preferredDialect?: string;
      pedagogicStyle?: string;
    };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    const db = await createD1Db(context.env);

    const profile = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, token.uid))
      .limit(1);

    if (profile.length === 0) {
      return errorResponse('Account not found.', 404, 'ACCOUNT_NOT_FOUND');
    }

    const profileUpdates: Record<string, unknown> = {};
    if (body.fullName !== undefined) profileUpdates.fullName = body.fullName;
    if (body.arabicName !== undefined) profileUpdates.arabicName = body.arabicName;
    if (body.preferredLang !== undefined) profileUpdates.preferredLang = body.preferredLang;

    if (Object.keys(profileUpdates).length > 0) {
      await db
        .update(profiles)
        .set(profileUpdates)
        .where(eq(profiles.uid, token.uid));
    }

    let studentProfile = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    const spUpdates: Record<string, unknown> = {};
    if (body.educationLevel !== undefined) spUpdates.educationLevel = body.educationLevel;
    if (body.academicYear !== undefined) spUpdates.academicYear = body.academicYear;
    if (body.branch !== undefined) spUpdates.branch = body.branch;
    if (body.wilaya !== undefined) spUpdates.wilaya = body.wilaya;
    if (body.lycee !== undefined) spUpdates.lycee = body.lycee;
    if (body.dailyGoalMinutes !== undefined) spUpdates.dailyGoalMinutes = body.dailyGoalMinutes;
    if (body.targetGrade !== undefined) spUpdates.targetGrade = body.targetGrade;
    if (body.preferredDialect !== undefined) spUpdates.preferredDialect = body.preferredDialect;
    if (body.pedagogicStyle !== undefined) spUpdates.pedagogicStyle = body.pedagogicStyle;

    if (studentProfile.length === 0) {
      await db.insert(studentProfiles).values({
        profileUid: token.uid,
        educationLevel: body.educationLevel ?? 'BAC',
        academicYear: body.academicYear ?? '3AS',
        branch: body.branch ?? 'Sciences Expérimentales',
        wilaya: body.wilaya ?? '16 — Alger Centre',
        lycee: body.lycee ?? '',
        dailyGoalMinutes: body.dailyGoalMinutes ?? 90,
        targetGrade: body.targetGrade ?? 16.5,
        preferredDialect: body.preferredDialect ?? 'mixte',
        pedagogicStyle: body.pedagogicStyle ?? 'rigorous',
        onboardingCompleted: true,
      });
    } else {
      if (Object.keys(spUpdates).length > 0) {
        spUpdates.onboardingCompleted = true;
        await db
          .update(studentProfiles)
          .set(spUpdates)
          .where(eq(studentProfiles.profileUid, token.uid));
      } else {
        await db
          .update(studentProfiles)
          .set({ onboardingCompleted: true })
          .where(eq(studentProfiles.profileUid, token.uid));
      }
    }

    return jsonResponse({ account: { ...profile[0], onboardingCompleted: true } });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
