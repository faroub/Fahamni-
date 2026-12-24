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
      examCenter?: string;
      matricule?: string;
      phone?: string;
      dailyGoalMinutes?: number;
      targetGrade?: number;
      preferredDialect?: string;
      pedagogicStyle?: string;
      autoOcrBareme?: boolean;
      darkFormulaMode?: boolean;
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

    const spUpdates: Record<string, unknown> = {};
    if (body.educationLevel !== undefined) spUpdates.educationLevel = body.educationLevel;
    if (body.academicYear !== undefined) spUpdates.academicYear = body.academicYear;
    if (body.branch !== undefined) spUpdates.branch = body.branch;
    if (body.wilaya !== undefined) spUpdates.wilaya = body.wilaya;
    if (body.lycee !== undefined) spUpdates.lycee = body.lycee;
    if (body.examCenter !== undefined) spUpdates.examCenter = body.examCenter;
    if (body.matricule !== undefined) spUpdates.matricule = body.matricule;
    if (body.phone !== undefined) spUpdates.phone = body.phone;
    if (body.dailyGoalMinutes !== undefined) spUpdates.dailyGoalMinutes = body.dailyGoalMinutes;
    if (body.targetGrade !== undefined) spUpdates.targetGrade = body.targetGrade;
    if (body.preferredDialect !== undefined) spUpdates.preferredDialect = body.preferredDialect;
    if (body.pedagogicStyle !== undefined) spUpdates.pedagogicStyle = body.pedagogicStyle;
    if (body.autoOcrBareme !== undefined) spUpdates.autoOcrBareme = body.autoOcrBareme;
    if (body.darkFormulaMode !== undefined) spUpdates.darkFormulaMode = body.darkFormulaMode;

    if (Object.keys(spUpdates).length > 0) {
      await db
        .update(studentProfiles)
        .set(spUpdates)
        .where(eq(studentProfiles.profileUid, token.uid));
    }

    return jsonResponse({ account: { ...profile[0] } });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
