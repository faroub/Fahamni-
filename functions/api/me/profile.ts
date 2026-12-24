import { z } from 'zod';
import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { profiles, studentProfiles } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

const profileSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  arabicName: z.string().trim().max(120).optional(),
  preferredLang: z.enum(['ar', 'fr', 'en']).optional(),
  educationLevel: z.string().trim().max(60).optional(),
  academicYear: z.string().trim().max(20).optional(),
  branch: z.string().trim().max(80).optional(),
  wilaya: z.string().trim().max(80).optional(),
  lycee: z.string().trim().max(120).optional(),
  examCenter: z.string().trim().max(120).optional(),
  matricule: z.string().trim().max(40).optional(),
  phone: z.string().trim().max(30).optional(),
  dailyGoalMinutes: z.number().int().min(1).max(1440).optional(),
  targetGrade: z.number().min(0).max(20).optional(),
  preferredDialect: z.enum(['mixte', 'arabe', 'francais']).optional(),
  pedagogicStyle: z.enum(['rigorous', 'gentle', 'concise']).optional(),
  autoOcrBareme: z.boolean().optional(),
  darkFormulaMode: z.boolean().optional(),
}).strict();

export const onRequestPut = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    let raw: unknown;
    try {
      raw = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    const parsed = profileSchema.safeParse(raw);
    if (!parsed.success) {
      return errorResponse('Invalid request body.', 400, 'INVALID_INPUT');
    }
    const body = parsed.data;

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
