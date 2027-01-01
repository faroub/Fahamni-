import crypto from 'crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  auditLogs,
  dailyGoalSchedules,
  DEFAULT_NOTIFICATION_PREFS,
  NotificationPrefs,
  profiles,
  studentProfiles,
  studentProgress,
} from './schema.ts';
import {
  BASELINE_GOAL_EFFECTIVE_DATE_UTC,
  DailyGoalTargetDefinition,
  loadDailyGoalSchedulesForUser,
  scheduleDailyGoalChangeInTx,
} from '../services/learningAnalyticsService.ts';

export type UserRole = 'STUDENT' | 'ADMIN';
export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type DbExecutor = typeof db | DbTransaction;

// NOTE (D1 transaction audit): this module uses the PostgreSQL pool
// (src/db/index.ts, drizzle-orm/node-postgres), where BEGIN/COMMIT transactions
// are natively supported. Its db.transaction calls (e.g. admin membership
// serialization via ADMIN_MEMBERSHIP_LOCK_KEY) remain as-is; they are not
// affected by the D1 limitation that applies to functions/ (createD1Db /
// drizzle-d1, which exposes db.batch instead of serializable transactions).

/**
 * Shared PostgreSQL transaction advisory lock key for serializing all
 * administrator membership mutations (first-admin bootstrap, admin promotions,
 * demotions, and deactivations) so the "at least one active admin" invariant
 * can never be violated under concurrency.
 */
export const ADMIN_MEMBERSHIP_LOCK_KEY = 746168617;

const MIN_BOOTSTRAP_TOKEN_LENGTH = 24;
const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class IdentityError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IdentityError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface HydratedUserAccount {
  uid: string;
  email: string;
  fullName: string;
  arabicName: string;
  avatarUrl: string | null;
  role: UserRole;
  preferredLang: 'ar' | 'fr' | 'en';
  isActive: boolean;
  tokensRevokedAt: string | null;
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

function timingSafeSecretEqual(provided: string, expected: string): boolean {
  const providedDigest = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Reads explicit server-side first-admin bootstrap configuration from environment
 * variables. Never falls back to any hardcoded administrator email or secret.
 * Returns `null` when configuration is missing or malformed (fail closed).
 */
export function getAdminBootstrapConfig(): { email: string; token: string } | null {
  const rawEmail = (process.env.ADMIN_BOOTSTRAP_EMAIL ?? '').trim().toLowerCase();
  const rawToken = (process.env.ADMIN_BOOTSTRAP_TOKEN ?? '').trim();

  if (!rawEmail || !SIMPLE_EMAIL_RE.test(rawEmail)) {
    return null;
  }
  if (!rawToken || rawToken.length < MIN_BOOTSTRAP_TOKEN_LENGTH) {
    return null;
  }

  return {
    email: rawEmail,
    token: rawToken,
  };
}

/**
 * Returns non-sensitive bootstrap readiness diagnostics for operations/UI without
 * ever exposing configured bootstrap credentials or emails.
 */
export async function getAdminBootstrapStatus(): Promise<{
  hasActiveAdmin: boolean;
  bootstrapConfigured: boolean;
}> {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(profiles)
    .where(and(eq(profiles.role, 'ADMIN'), eq(profiles.isActive, true)));

  return {
    hasActiveAdmin: Number(row?.total ?? 0) > 0,
    bootstrapConfigured: getAdminBootstrapConfig() !== null,
  };
}

/**
 * Records an audit log entry.
 * When a transaction `tx` is supplied, errors propagate so the enclosing
 * business transaction rolls back if the audit record cannot be persisted.
 */
export async function recordAuditLog(
  params: {
    actorUid?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    metadata?: Record<string, unknown>;
  },
  tx?: DbTransaction
) {
  const values = {
    actorUid: params.actorUid ?? null,
    action: params.action,
    entityType: params.entityType,
    entityId: params.entityId ?? null,
    metadata: params.metadata ?? {},
  };

  if (tx) {
    await tx.insert(auditLogs).values(values);
    return;
  }

  try {
    await db.insert(auditLogs).values(values);
  } catch (error) {
    logger.error('audit_log_error', { operation: 'recordAuditLog', error });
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
    tokensRevokedAt: profileRow.tokensRevokedAt ? profileRow.tokensRevokedAt.toISOString() : null,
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
 * Atomically synchronizes an authenticated Firebase identity with its PostgreSQL
 * `profiles` + `student_profiles` rows inside a short transaction.
 *
 * Security invariants:
 * - Requires a verified email address (`emailVerified === true`); fails closed otherwise.
 * - Never grants `ADMIN` privileges automatically or based on email; all newly
 *   provisioned accounts start as `STUDENT`.
 * - Never transfers or overwrites an existing account's ownership if a different
 *   Firebase UID attempts to claim an already-registered email address
 *   (`409 IDENTITY_EMAIL_CONFLICT`).
 * - Preserves authoritative `role`, `isActive`, and `tokensRevokedAt` fields.
 * - Serializes concurrent first-time sign-ins via per-email advisory lock so
 *   duplicate accounts can never be created.
 */
export async function getOrCreateUserAccount(
  input: {
    uid: string;
    email: string;
    emailVerified: boolean;
    displayName?: string;
    photoURL?: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<HydratedUserAccount> {
  const cleanUid = String(input.uid || '').trim();
  const cleanEmail = String(input.email || '').trim().toLowerCase();

  if (!cleanUid || cleanUid.length > 128) {
    throw new IdentityError(401, 'INVALID_IDENTITY', 'Invalid authentication subject identifier.');
  }
  if (!cleanEmail || !SIMPLE_EMAIL_RE.test(cleanEmail)) {
    throw new IdentityError(403, 'EMAIL_REQUIRED', 'A valid email address is required.');
  }
  if (input.emailVerified !== true) {
    throw new IdentityError(
      403,
      'EMAIL_NOT_VERIFIED',
      'A verified email address is required to access FAHAMNI.'
    );
  }

  const conflictState: { details: { existingUid: string; email: string } | null } = {
    details: null,
  };

  try {
    const defaultName =
      input.displayName?.trim().slice(0, 120) || cleanEmail.split('@')[0] || 'Étudiant FAHAMNI';
    const now = new Date();

    return await db.transaction(async (tx) => {
      // Serialize concurrent account creation / email sync for this email address
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${cleanEmail}))`);

      // Check existing mapping by authoritative Firebase UID first
      const [existingByUid] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.uid, cleanUid))
        .for('update');

      // Check whether another Firebase UID already owns this email (case-insensitive)
      const [existingByEmail] = await tx
        .select()
        .from(profiles)
        .where(sql`lower(${profiles.email}) = ${cleanEmail}`)
        .for('update');

      if (existingByEmail && existingByEmail.uid !== cleanUid) {
        conflictState.details = { existingUid: existingByEmail.uid, email: cleanEmail };
        throw new IdentityError(
          409,
          'IDENTITY_EMAIL_CONFLICT',
          'This email address is already linked to a different account identity. Please sign in with your original account or contact support.'
        );
      }

      let profileRow: typeof profiles.$inferSelect;

      if (existingByUid) {
        // Sync verified email/avatar without EVER modifying authoritative role, isActive, or tokensRevokedAt
        const [updated] = await tx
          .update(profiles)
          .set({
            email: cleanEmail,
            avatarUrl:
              input.photoURL !== undefined ? input.photoURL : existingByUid.avatarUrl,
            updatedAt: now,
          })
          .where(eq(profiles.uid, cleanUid))
          .returning();
        profileRow = updated;
      } else {
        // Brand-new identity: ALWAYS provisioned as STUDENT (never auto-ADMIN)
        const [inserted] = await tx
          .insert(profiles)
          .values({
            uid: cleanUid,
            email: cleanEmail,
            fullName: defaultName,
            arabicName: '',
            avatarUrl: input.photoURL ?? null,
            role: 'STUDENT',
            preferredLang: 'ar',
            isActive: true,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        profileRow = inserted;
      }

      await tx
        .insert(studentProfiles)
        .values({
          profileUid: cleanUid,
          matricule: generateMatricule(cleanUid),
          notificationsJson: DEFAULT_NOTIFICATION_PREFS,
          onboardingCompleted: false,
        })
        .onConflictDoNothing({
          target: studentProfiles.profileUid,
        });

      const [studentRow] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, cleanUid))
        .limit(1);

      if (!profileRow || !studentRow) {
        throw new Error('Account provisioning invariant failed: missing profile or student profile.');
      }

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return mapAccount(profileRow, studentRow);
    });
  } catch (error) {
    if (conflictState.details) {
      const conflict = conflictState.details;
      await recordAuditLog({
        actorUid: null,
        action: 'IDENTITY_EMAIL_CONFLICT',
        entityType: 'profile',
        entityId: conflict.existingUid,
        metadata: {
          attemptedUid: cleanUid,
          existingOwnerUid: conflict.existingUid,
          emailDomain: cleanEmail.split('@')[1] ?? '',
        },
      });
    }
    if (error instanceof IdentityError) {
      throw error;
    }
    logger.error('db_error', { operation: 'getOrCreateUserAccount', error });
    throw new Error('Unable to load user account right now. Please try again shortly.', {
      cause: error,
    });
  }
}

/**
 * Explicit, one-time, auditable first-administrator provisioning procedure.
 *
 * Fails closed unless ALL conditions hold:
 * 1. Both `ADMIN_BOOTSTRAP_EMAIL` and `ADMIN_BOOTSTRAP_TOKEN` (>= 24 chars) are
 *    explicitly configured in server environment variables.
 * 2. Caller supplies a matching `bootstrapToken` (constant-time SHA-256 comparison).
 * 3. Caller is an active, email-verified user whose email exactly matches
 *    `ADMIN_BOOTSTRAP_EMAIL`.
 * 4. ZERO active administrators currently exist in PostgreSQL (strictly one-time,
 *    serialized under `ADMIN_MEMBERSHIP_LOCK_KEY`).
 */
export async function bootstrapFirstAdministrator(
  input: {
    actorUid: string;
    actorEmail: string;
    emailVerified: boolean;
    bootstrapToken: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<HydratedUserAccount> {
  const config = getAdminBootstrapConfig();
  const cleanEmail = String(input.actorEmail || '').trim().toLowerCase();

  if (!config) {
    await recordAuditLog({
      actorUid: input.actorUid,
      action: 'ADMIN_BOOTSTRAP_REJECTED',
      entityType: 'profile',
      entityId: input.actorUid,
      metadata: { reason: 'BOOTSTRAP_NOT_CONFIGURED' },
    });
    throw new IdentityError(
      503,
      'ADMIN_BOOTSTRAP_NOT_CONFIGURED',
      'Administrator bootstrap is not configured on this server.'
    );
  }

  if (input.emailVerified !== true) {
    await recordAuditLog({
      actorUid: input.actorUid,
      action: 'ADMIN_BOOTSTRAP_REJECTED',
      entityType: 'profile',
      entityId: input.actorUid,
      metadata: { reason: 'EMAIL_NOT_VERIFIED' },
    });
    throw new IdentityError(
      403,
      'EMAIL_NOT_VERIFIED',
      'Verified email address is required to bootstrap an administrator account.'
    );
  }

  const providedToken = String(input.bootstrapToken || '').trim();
  if (!providedToken || !timingSafeSecretEqual(providedToken, config.token)) {
    await recordAuditLog({
      actorUid: input.actorUid,
      action: 'ADMIN_BOOTSTRAP_REJECTED',
      entityType: 'profile',
      entityId: input.actorUid,
      metadata: { reason: 'INVALID_BOOTSTRAP_TOKEN' },
    });
    throw new IdentityError(
      403,
      'INVALID_BOOTSTRAP_TOKEN',
      'Invalid administrator bootstrap authorization token.'
    );
  }

  if (cleanEmail !== config.email) {
    await recordAuditLog({
      actorUid: input.actorUid,
      action: 'ADMIN_BOOTSTRAP_REJECTED',
      entityType: 'profile',
      entityId: input.actorUid,
      metadata: { reason: 'BOOTSTRAP_EMAIL_MISMATCH' },
    });
    throw new IdentityError(
      403,
      'BOOTSTRAP_EMAIL_MISMATCH',
      'Authenticated account is not authorized for initial administrator bootstrap.'
    );
  }

  let alreadyProvisioned = false;
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${ADMIN_MEMBERSHIP_LOCK_KEY})`);

      const [adminCountRow] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(profiles)
        .where(and(eq(profiles.role, 'ADMIN'), eq(profiles.isActive, true)));

      if (Number(adminCountRow?.total ?? 0) > 0) {
        alreadyProvisioned = true;
        throw new IdentityError(
          409,
          'ADMIN_ALREADY_PROVISIONED',
          'An active administrator already exists. Subsequent administrators must be promoted by an active administrator.'
        );
      }

      const [targetProfile] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.uid, input.actorUid))
        .for('update');

      if (!targetProfile) {
        throw new IdentityError(404, 'ACCOUNT_NOT_FOUND', 'User account not found.');
      }

      if (!targetProfile.isActive) {
        throw new IdentityError(
          403,
          'ACCOUNT_DEACTIVATED',
          'Cannot bootstrap a deactivated account as administrator.'
        );
      }

      if (targetProfile.email.trim().toLowerCase() !== config.email) {
        throw new IdentityError(
          403,
          'BOOTSTRAP_EMAIL_MISMATCH',
          'Stored account email does not match administrator bootstrap configuration.'
        );
      }

      const now = new Date();
      const [promoted] = await tx
        .update(profiles)
        .set({
          role: 'ADMIN',
          updatedAt: now,
        })
        .where(eq(profiles.uid, input.actorUid))
        .returning();

      const [studentRow] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.actorUid))
        .limit(1);

      if (!promoted || !studentRow) {
        throw new Error('Failed to hydrate bootstrapped administrator account.');
      }

      await recordAuditLog(
        {
          actorUid: input.actorUid,
          action: 'ADMIN_BOOTSTRAP_PROVISIONED',
          entityType: 'profile',
          entityId: input.actorUid,
          metadata: {
            email: promoted.email,
            provisionedAt: now.toISOString(),
          },
        },
        tx
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return mapAccount(promoted, studentRow);
    });
  } catch (error) {
    if (alreadyProvisioned) {
      await recordAuditLog({
        actorUid: input.actorUid,
        action: 'ADMIN_BOOTSTRAP_REJECTED',
        entityType: 'profile',
        entityId: input.actorUid,
        metadata: { reason: 'ADMIN_ALREADY_PROVISIONED' },
      });
    }
    if (error instanceof IdentityError) {
      throw error;
    }
    logger.error('db_error', { operation: 'bootstrapFirstAdministrator', error });
    throw new Error('Unable to complete administrator bootstrap.', { cause: error });
  }
}

/**
 * Authoritative fresh DB lookup used by sensitive administrator authorization
 * middleware to confirm the caller is still an active ADMIN and check server-side
 * session revocation timestamps.
 */
export async function verifyActiveAdminAccount(uid: string): Promise<{
  isActiveAdmin: boolean;
  tokensRevokedAt: Date | null;
}> {
  const [row] = await db
    .select({
      role: profiles.role,
      isActive: profiles.isActive,
      tokensRevokedAt: profiles.tokensRevokedAt,
    })
    .from(profiles)
    .where(eq(profiles.uid, uid))
    .limit(1);

  if (!row || row.role !== 'ADMIN' || !row.isActive) {
    return { isActiveAdmin: false, tokensRevokedAt: row?.tokensRevokedAt ?? null };
  }

  return {
    isActiveAdmin: true,
    tokensRevokedAt: row.tokensRevokedAt ?? null,
  };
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
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<HydratedUserAccount> {
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();

      // Strictly allowlisted non-privileged profile fields only (role/isActive/email untouched)
      const [updatedProfile] = await tx
        .update(profiles)
        .set({
          fullName: payload.fullName,
          arabicName: payload.arabicName,
          preferredLang: payload.preferredLang,
          updatedAt: now,
        })
        .where(and(eq(profiles.uid, uid), eq(profiles.isActive, true)))
        .returning();

      if (!updatedProfile) {
        throw new IdentityError(403, 'ACCOUNT_DEACTIVATED', 'Active user profile not found.');
      }

      const [lockedStudent] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid))
        .for('update');

      if (!lockedStudent) {
        throw new Error('Student profile not found.');
      }

      const [existingGoalConfig] = await tx
        .select({
          dailyGoalType: studentProgress.dailyGoalType,
          dailyGoalTargetMinutes: studentProgress.dailyGoalTargetMinutes,
          dailyGoalTargetExercises: studentProgress.dailyGoalTargetExercises,
        })
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, uid),
            eq(studentProgress.weakTopicTag, 'DAILY_GOAL_CONFIG')
          )
        )
        .limit(1);

      const existingSchedules = await loadDailyGoalSchedulesForUser(uid, tx);
      if (existingSchedules.length === 0 && !lockedStudent.onboardingCompleted) {
        // First-time onboarding establishes the initial effective baseline cleanly.
        await tx
          .insert(dailyGoalSchedules)
          .values({
            profileUid: uid,
            effectiveFromDateUtc: BASELINE_GOAL_EFFECTIVE_DATE_UTC,
            goalType: existingGoalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
            targetMinutes: Math.max(15, Math.min(480, Math.round(payload.dailyGoalMinutes))),
            targetExercises: Math.max(1, existingGoalConfig?.dailyGoalTargetExercises ?? 5),
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoNothing({
            target: [dailyGoalSchedules.profileUid, dailyGoalSchedules.effectiveFromDateUtc],
          });
      } else if (payload.dailyGoalMinutes !== lockedStudent.dailyGoalMinutes) {
        const priorBaseline: DailyGoalTargetDefinition = {
          goalType: existingGoalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
          targetMinutes: Math.max(
            15,
            existingGoalConfig?.dailyGoalTargetMinutes ?? lockedStudent.dailyGoalMinutes ?? 90
          ),
          targetExercises: Math.max(1, existingGoalConfig?.dailyGoalTargetExercises ?? 5),
        };
        await scheduleDailyGoalChangeInTx(tx, {
          uid,
          priorBaseline,
          nextGoal: {
            goalType: priorBaseline.goalType,
            targetMinutes: payload.dailyGoalMinutes,
            targetExercises: priorBaseline.targetExercises,
          },
          now,
        });
      }

      const [updatedStudent] = await tx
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
          updatedAt: now,
        })
        .where(eq(studentProfiles.profileUid, uid))
        .returning();

      if (!updatedStudent) {
        throw new Error('Student profile not found.');
      }

      // Keep any existing DAILY_GOAL_CONFIG row synchronized atomically
      await tx
        .update(studentProgress)
        .set({
          dailyGoalTargetMinutes: payload.dailyGoalMinutes,
          updatedAt: now,
        })
        .where(
          and(
            eq(studentProgress.profileUid, uid),
            eq(studentProgress.weakTopicTag, 'DAILY_GOAL_CONFIG')
          )
        );

      await recordAuditLog(
        {
          actorUid: uid,
          action: 'STUDENT_ONBOARDING_COMPLETED',
          entityType: 'student_profile',
          entityId: String(updatedStudent.id),
          metadata: {
            educationLevel: payload.educationLevel,
            branch: payload.branch,
            wilaya: payload.wilaya,
          },
        },
        tx
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return mapAccount(updatedProfile, updatedStudent);
    });
  } catch (error) {
    if (error instanceof IdentityError) {
      throw error;
    }
    logger.error('db_error', { operation: 'completeStudentOnboarding', error });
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
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void>; nowOverride?: Date }
): Promise<HydratedUserAccount> {
  try {
    return await db.transaction(async (tx) => {
      const now = internalOptions?.nowOverride ?? new Date();
      // Strictly allowlisted non-privileged fields; role/isActive/email/tokensRevokedAt can never be modified here
      const profilePatch: Partial<typeof profiles.$inferInsert> = {
        updatedAt: now,
      };
      if (payload.fullName !== undefined) profilePatch.fullName = payload.fullName;
      if (payload.arabicName !== undefined) profilePatch.arabicName = payload.arabicName;
      if (payload.preferredLang !== undefined) profilePatch.preferredLang = payload.preferredLang;

      const [updatedProfile] = await tx
        .update(profiles)
        .set(profilePatch)
        .where(and(eq(profiles.uid, uid), eq(profiles.isActive, true)))
        .returning();

      if (!updatedProfile) {
        throw new IdentityError(403, 'ACCOUNT_DEACTIVATED', 'Active user profile not found.');
      }

      const [lockedStudent] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid))
        .for('update');

      if (!lockedStudent) {
        throw new Error('Student profile not found.');
      }

      if (payload.dailyGoalMinutes !== undefined) {
        const [existingGoalConfig] = await tx
          .select({
            dailyGoalType: studentProgress.dailyGoalType,
            dailyGoalTargetMinutes: studentProgress.dailyGoalTargetMinutes,
            dailyGoalTargetExercises: studentProgress.dailyGoalTargetExercises,
          })
          .from(studentProgress)
          .where(
            and(
              eq(studentProgress.profileUid, uid),
              eq(studentProgress.weakTopicTag, 'DAILY_GOAL_CONFIG')
            )
          )
          .limit(1);

        const priorBaseline: DailyGoalTargetDefinition = {
          goalType: existingGoalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
          targetMinutes: Math.max(
            15,
            existingGoalConfig?.dailyGoalTargetMinutes ?? lockedStudent.dailyGoalMinutes ?? 90
          ),
          targetExercises: Math.max(1, existingGoalConfig?.dailyGoalTargetExercises ?? 5),
        };

        await scheduleDailyGoalChangeInTx(tx, {
          uid,
          priorBaseline,
          nextGoal: {
            goalType: priorBaseline.goalType,
            targetMinutes: payload.dailyGoalMinutes,
            targetExercises: priorBaseline.targetExercises,
          },
          now,
        });
      }

      // Strictly allowlisted non-privileged student fields; planTier/creditsDzd can never be modified here
      const studentPatch: Partial<typeof studentProfiles.$inferInsert> = {
        updatedAt: now,
      };
      if (payload.educationLevel !== undefined) studentPatch.educationLevel = payload.educationLevel;
      if (payload.academicYear !== undefined) studentPatch.academicYear = payload.academicYear;
      if (payload.branch !== undefined) studentPatch.branch = payload.branch;
      if (payload.wilaya !== undefined) studentPatch.wilaya = payload.wilaya;
      if (payload.lycee !== undefined) studentPatch.lycee = payload.lycee;
      if (payload.examCenter !== undefined) studentPatch.examCenter = payload.examCenter;
      if (payload.matricule !== undefined) studentPatch.matricule = payload.matricule;
      if (payload.phone !== undefined) studentPatch.phone = payload.phone;
      if (payload.dailyGoalMinutes !== undefined)
        studentPatch.dailyGoalMinutes = payload.dailyGoalMinutes;
      if (payload.targetGrade !== undefined) studentPatch.targetGrade = payload.targetGrade;
      if (payload.preferredDialect !== undefined)
        studentPatch.preferredDialect = payload.preferredDialect;
      if (payload.pedagogicStyle !== undefined)
        studentPatch.pedagogicStyle = payload.pedagogicStyle;
      if (payload.autoOcrBareme !== undefined) studentPatch.autoOcrBareme = payload.autoOcrBareme;
      if (payload.darkFormulaMode !== undefined)
        studentPatch.darkFormulaMode = payload.darkFormulaMode;
      if (payload.notifications !== undefined)
        studentPatch.notificationsJson = payload.notifications;

      const [updatedStudent] = await tx
        .update(studentProfiles)
        .set(studentPatch)
        .where(eq(studentProfiles.profileUid, uid))
        .returning();

      if (!updatedStudent) {
        throw new Error('Student profile not found.');
      }

      if (payload.dailyGoalMinutes !== undefined) {
        await tx
          .update(studentProgress)
          .set({
            dailyGoalTargetMinutes: payload.dailyGoalMinutes,
            updatedAt: now,
          })
          .where(
            and(
              eq(studentProgress.profileUid, uid),
              eq(studentProgress.weakTopicTag, 'DAILY_GOAL_CONFIG')
            )
          );
      }

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return mapAccount(updatedProfile, updatedStudent);
    });
  } catch (error) {
    if (error instanceof IdentityError) {
      throw error;
    }
    logger.error('db_error', { operation: 'updateStudentProfileData', error });
    throw new Error('Failed to update student profile. Please try again.', { cause: error });
  }
}
