import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  auditLogs,
  DEFAULT_NOTIFICATION_PREFS,
  NotificationPrefs,
  profiles,
  studentProfiles,
} from './schema.ts';

const INITIAL_ADMIN_EMAIL = (process.env.INITIAL_ADMIN_EMAIL || 'oubbati@gmail.com').trim().toLowerCase();

export type UserRole = 'STUDENT' | 'ADMIN';

export interface HydratedUserAccount {
  uid: string;
  email: string;
  fullName: string;
  arabicName: string;
  avatarUrl: string | null;
  role: UserRole;
  preferredLang: 'ar' | 'fr' | 'en';
  isActive: boolean;
  studentProfile: {
    id: number;
    educationLevel: 'BEM' | 'BAC' | 'UNIVERSITY';
    academicYear: string;
    branch: string;
    wilaya: string;
    lycee: string;
    examCenter: string;
    matricule: string;
    phone: string;
    dailyGoalMinutes: number;
    studyStreakDays: number;
    targetGrade: number;
    preferredDialect: 'mixte' | 'french' | 'arabic';
    pedagogicStyle: 'rigorous' | 'socratic' | 'concise';
    autoOcrBareme: boolean;
    darkFormulaMode: boolean;
    notifications: NotificationPrefs;
    creditsDzd: number;
    planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
    onboardingCompleted: boolean;
  };
}

function generateMatricule(uid: string): string {
  const hash = uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase() || '8492';
  return `ALG-3AS-${hash}`;
}

export async function recordAuditLog(params: {
  actorUid?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
}) {
  try {
    await db.insert(auditLogs).values({
      actorUid: params.actorUid ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      metadata: params.metadata ?? {},
    });
  } catch (error) {
    console.error('Failed to write audit log:', error);
  }
}

function mapAccount(
  profileRow: typeof profiles.$inferSelect,
  studentRow: typeof studentProfiles.$inferSelect
): HydratedUserAccount {
  const normalizedRole: UserRole = profileRow.role === 'ADMIN' ? 'ADMIN' : 'STUDENT';
  const normalizedLang =
    profileRow.preferredLang === 'fr' || profileRow.preferredLang === 'en'
      ? profileRow.preferredLang
      : 'ar';
  const normalizedLevel =
    studentRow.educationLevel === 'BEM' || studentRow.educationLevel === 'UNIVERSITY'
      ? studentRow.educationLevel
      : 'BAC';
  const normalizedDialect =
    studentRow.preferredDialect === 'french' || studentRow.preferredDialect === 'arabic'
      ? studentRow.preferredDialect
      : 'mixte';
  const normalizedStyle =
    studentRow.pedagogicStyle === 'socratic' || studentRow.pedagogicStyle === 'concise'
      ? studentRow.pedagogicStyle
      : 'rigorous';
  const normalizedPlan =
    studentRow.planTier === 'STUDENT_PRO' || studentRow.planTier === 'PREMIUM'
      ? studentRow.planTier
      : 'FREE';

  return {
    uid: profileRow.uid,
    email: profileRow.email,
    fullName: profileRow.fullName,
    arabicName: profileRow.arabicName,
    avatarUrl: profileRow.avatarUrl,
    role: normalizedRole,
    preferredLang: normalizedLang,
    isActive: profileRow.isActive,
    studentProfile: {
      id: studentRow.id,
      educationLevel: normalizedLevel,
      academicYear: studentRow.academicYear,
      branch: studentRow.branch,
      wilaya: studentRow.wilaya,
      lycee: studentRow.lycee,
      examCenter: studentRow.examCenter,
      matricule: studentRow.matricule,
      phone: studentRow.phone,
      dailyGoalMinutes: studentRow.dailyGoalMinutes,
      studyStreakDays: studentRow.studyStreakDays,
      targetGrade: studentRow.targetGrade,
      preferredDialect: normalizedDialect,
      pedagogicStyle: normalizedStyle,
      autoOcrBareme: studentRow.autoOcrBareme,
      darkFormulaMode: studentRow.darkFormulaMode,
      notifications: studentRow.notificationsJson ?? DEFAULT_NOTIFICATION_PREFS,
      creditsDzd: studentRow.creditsDzd,
      planTier: normalizedPlan,
      onboardingCompleted: studentRow.onboardingCompleted,
    },
  };
}

/**
 * Concurrency-safe upsert of authenticated Firebase user into PostgreSQL.
 * Automatically grants ADMIN role only to the configured owner email.
 */
export async function getOrCreateUserAccount(input: {
  uid: string;
  email: string;
  displayName?: string;
  photoURL?: string;
}): Promise<HydratedUserAccount> {
  try {
    const cleanEmail = input.email.trim().toLowerCase();
    const shouldBeAdmin = cleanEmail === INITIAL_ADMIN_EMAIL;
    const defaultName = input.displayName?.trim() || cleanEmail.split('@')[0] || 'Étudiant FAHAMNI';

    const existing = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, input.uid))
      .limit(1);

    let profileRow: typeof profiles.$inferSelect;

    if (existing.length > 0) {
      const updated = await db
        .update(profiles)
        .set({
          email: cleanEmail,
          avatarUrl: input.photoURL ?? existing[0].avatarUrl,
          role: shouldBeAdmin ? 'ADMIN' : existing[0].role,
          updatedAt: new Date(),
        })
        .where(eq(profiles.uid, input.uid))
        .returning();
      profileRow = updated[0];
    } else {
      const inserted = await db
        .insert(profiles)
        .values({
          uid: input.uid,
          email: cleanEmail,
          fullName: defaultName,
          arabicName: '',
          avatarUrl: input.photoURL ?? null,
          role: shouldBeAdmin ? 'ADMIN' : 'STUDENT',
          preferredLang: 'ar',
          isActive: true,
        })
        .onConflictDoUpdate({
          target: profiles.uid,
          set: {
            email: cleanEmail,
            avatarUrl: input.photoURL ?? null,
            updatedAt: new Date(),
          },
        })
        .returning();
      profileRow = inserted[0];
    }

    await db
      .insert(studentProfiles)
      .values({
        profileUid: input.uid,
        matricule: generateMatricule(input.uid),
        notificationsJson: DEFAULT_NOTIFICATION_PREFS,
        onboardingCompleted: false,
      })
      .onConflictDoNothing({
        target: studentProfiles.profileUid,
      });

    const studentRows = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, input.uid))
      .limit(1);

    return mapAccount(profileRow, studentRows[0]);
  } catch (error) {
    console.error('Database error in getOrCreateUserAccount:', error);
    throw new Error('Unable to load user account right now. Please try again shortly.', {
      cause: error,
    });
  }
}

export async function completeStudentOnboarding(
  uid: string,
  payload: {
    fullName: string;
    arabicName: string;
    preferredLang: 'ar' | 'fr' | 'en';
    educationLevel: 'BEM' | 'BAC' | 'UNIVERSITY';
    academicYear: string;
    branch: string;
    wilaya: string;
    lycee: string;
    dailyGoalMinutes: number;
    targetGrade: number;
    preferredDialect: 'mixte' | 'french' | 'arabic';
    pedagogicStyle: 'rigorous' | 'socratic' | 'concise';
  }
): Promise<HydratedUserAccount> {
  try {
    const [updatedProfile] = await db
      .update(profiles)
      .set({
        fullName: payload.fullName,
        arabicName: payload.arabicName,
        preferredLang: payload.preferredLang,
        updatedAt: new Date(),
      })
      .where(eq(profiles.uid, uid))
      .returning();

    const [updatedStudent] = await db
      .update(studentProfiles)
      .set({
        educationLevel: payload.educationLevel,
        academicYear: payload.academicYear,
        branch: payload.branch,
        wilaya: payload.wilaya,
        lycee: payload.lycee,
        dailyGoalMinutes: payload.dailyGoalMinutes,
        targetGrade: payload.targetGrade,
        preferredDialect: payload.preferredDialect,
        pedagogicStyle: payload.pedagogicStyle,
        onboardingCompleted: true,
        updatedAt: new Date(),
      })
      .where(eq(studentProfiles.profileUid, uid))
      .returning();

    await recordAuditLog({
      actorUid: uid,
      action: 'STUDENT_ONBOARDING_COMPLETED',
      entityType: 'student_profile',
      entityId: String(updatedStudent.id),
      metadata: {
        educationLevel: payload.educationLevel,
        branch: payload.branch,
        wilaya: payload.wilaya,
      },
    });

    return mapAccount(updatedProfile, updatedStudent);
  } catch (error) {
    console.error('Database error in completeStudentOnboarding:', error);
    throw new Error('Failed to save onboarding preferences. Please try again.', { cause: error });
  }
}

export async function updateStudentProfileData(
  uid: string,
  payload: {
    fullName?: string;
    arabicName?: string;
    preferredLang?: 'ar' | 'fr' | 'en';
    educationLevel?: 'BEM' | 'BAC' | 'UNIVERSITY';
    academicYear?: string;
    branch?: string;
    wilaya?: string;
    lycee?: string;
    examCenter?: string;
    matricule?: string;
    phone?: string;
    dailyGoalMinutes?: number;
    targetGrade?: number;
    preferredDialect?: 'mixte' | 'french' | 'arabic';
    pedagogicStyle?: 'rigorous' | 'socratic' | 'concise';
    autoOcrBareme?: boolean;
    darkFormulaMode?: boolean;
    notifications?: NotificationPrefs;
  }
): Promise<HydratedUserAccount> {
  try {
    const profilePatch: Partial<typeof profiles.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (payload.fullName !== undefined) profilePatch.fullName = payload.fullName;
    if (payload.arabicName !== undefined) profilePatch.arabicName = payload.arabicName;
    if (payload.preferredLang !== undefined) profilePatch.preferredLang = payload.preferredLang;

    const [updatedProfile] = await db
      .update(profiles)
      .set(profilePatch)
      .where(eq(profiles.uid, uid))
      .returning();

    const studentPatch: Partial<typeof studentProfiles.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (payload.educationLevel !== undefined) studentPatch.educationLevel = payload.educationLevel;
    if (payload.academicYear !== undefined) studentPatch.academicYear = payload.academicYear;
    if (payload.branch !== undefined) studentPatch.branch = payload.branch;
    if (payload.wilaya !== undefined) studentPatch.wilaya = payload.wilaya;
    if (payload.lycee !== undefined) studentPatch.lycee = payload.lycee;
    if (payload.examCenter !== undefined) studentPatch.examCenter = payload.examCenter;
    if (payload.matricule !== undefined) studentPatch.matricule = payload.matricule;
    if (payload.phone !== undefined) studentPatch.phone = payload.phone;
    if (payload.dailyGoalMinutes !== undefined) studentPatch.dailyGoalMinutes = payload.dailyGoalMinutes;
    if (payload.targetGrade !== undefined) studentPatch.targetGrade = payload.targetGrade;
    if (payload.preferredDialect !== undefined) studentPatch.preferredDialect = payload.preferredDialect;
    if (payload.pedagogicStyle !== undefined) studentPatch.pedagogicStyle = payload.pedagogicStyle;
    if (payload.autoOcrBareme !== undefined) studentPatch.autoOcrBareme = payload.autoOcrBareme;
    if (payload.darkFormulaMode !== undefined) studentPatch.darkFormulaMode = payload.darkFormulaMode;
    if (payload.notifications !== undefined) studentPatch.notificationsJson = payload.notifications;

    const [updatedStudent] = await db
      .update(studentProfiles)
      .set(studentPatch)
      .where(eq(studentProfiles.profileUid, uid))
      .returning();

    return mapAccount(updatedProfile, updatedStudent);
  } catch (error) {
    console.error('Database error in updateStudentProfileData:', error);
    throw new Error('Failed to update student profile. Please try again.', { cause: error });
  }
}
