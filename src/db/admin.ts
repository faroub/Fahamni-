import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  aiConversations,
  aiMessages,
  auditLogs,
  branches,
  courses,
  documents,
  educationLevels,
  exams,
  examSolutions,
  exercises,
  lessons,
  payments,
  profiles,
  quizAttempts,
  studentProfiles,
  subjects,
  subscriptions,
  universities,
} from './schema.ts';
import { ADMIN_MEMBERSHIP_LOCK_KEY, recordAuditLog } from './users.ts';
import { revokeFirebaseUserSessions } from '../lib/firebase-admin.ts';
import { logger } from '../lib/logger.ts';

export async function getAdminAnalyticsOverview() {
  try {
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [
      allProfiles,
      allStudentProfiles,
      allExams,
      allCourses,
      allLessons,
      allExercises,
      allDocs,
      allConvs,
      allAiMsgs,
      allAttempts,
      allPayments,
      recentAudits,
    ] = await Promise.all([
      db.select().from(profiles).orderBy(desc(profiles.createdAt)),
      db.select().from(studentProfiles),
      db.select().from(exams).orderBy(desc(exams.year), desc(exams.id)),
      db.select().from(courses).orderBy(desc(courses.id)),
      db.select().from(lessons).orderBy(desc(lessons.id)),
      db.select().from(exercises).orderBy(desc(exercises.id)),
      db.select().from(documents),
      db.select().from(aiConversations),
      db
        .select({
          id: aiMessages.id,
          role: aiMessages.role,
          feedbackRating: aiMessages.feedbackRating,
          tokenEstimate: aiMessages.tokenEstimate,
          createdAt: aiMessages.createdAt,
        })
        .from(aiMessages),
      db.select().from(quizAttempts),
      db.select().from(payments).orderBy(desc(payments.createdAt)).limit(50),
      db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(40),
    ]);

    const spByUid = new Map(allStudentProfiles.map((sp) => [sp.profileUid, sp]));

    const planDistribution = { FREE: 0, STUDENT_PRO: 0, PREMIUM: 0 };
    for (const sp of allStudentProfiles) {
      if (sp.planTier === 'PREMIUM') planDistribution.PREMIUM += 1;
      else if (sp.planTier === 'STUDENT_PRO') planDistribution.STUDENT_PRO += 1;
      else planDistribution.FREE += 1;
    }

    const assistantMsgs = allAiMsgs.filter((m) => m.role === 'assistant');
    const last24hAiMsgs = assistantMsgs.filter((m) => m.createdAt >= twentyFourHoursAgo).length;
    const totalTokensEstimate = allAiMsgs.reduce((sum, m) => sum + (m.tokenEstimate || 0), 0);
    const positiveFeedback = assistantMsgs.filter((m) => m.feedbackRating === 1).length;
    const negativeFeedback = assistantMsgs.filter((m) => m.feedbackRating === -1).length;

    const subjectConvCounts = new Map<string, number>();
    for (const c of allConvs) {
      subjectConvCounts.set(c.subjectName, (subjectConvCounts.get(c.subjectName) ?? 0) + 1);
    }
    const topAiSubjects = Array.from(subjectConvCounts.entries())
      .map(([subject, count]) => ({ subject, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);

    const totalRevenueDzd = allPayments
      .filter((p) => p.status === 'COMPLETED')
      .reduce((sum, p) => sum + p.amountDzd, 0);

    const avgPracticeAccuracy =
      allAttempts.length > 0
        ? Math.round(
            allAttempts.reduce((sum, a) => sum + a.accuracyPercent, 0) / allAttempts.length
          )
        : 0;

    return {
      kpis: {
        totalUsers: allProfiles.length,
        adminCount: allProfiles.filter((p) => p.role === 'ADMIN').length,
        studentCount: allProfiles.filter((p) => p.role === 'STUDENT').length,
        activeUsers: allProfiles.filter((p) => p.isActive).length,
        totalExams: allExams.length,
        publishedExams: allExams.filter((e) => e.publicationStatus === 'PUBLISHED').length,
        totalDocuments: allDocs.length,
        totalCourses: allCourses.length,
        totalLessons: allLessons.length,
        totalExercises: allExercises.length,
        totalQuizAttempts: allAttempts.length,
        avgPracticeAccuracy,
        totalRevenueDzd,
        totalPayments: allPayments.length,
      },
      aiAnalytics: {
        totalConversations: allConvs.length,
        totalAssistantReplies: assistantMsgs.length,
        repliesLast24h: last24hAiMsgs,
        totalTokensEstimate,
        positiveFeedback,
        negativeFeedback,
        topAiSubjects,
      },
      planDistribution,
      students: allProfiles.map((p) => {
        const sp = spByUid.get(p.uid);
        return {
          uid: p.uid,
          email: p.email,
          fullName: p.fullName,
          arabicName: p.arabicName,
          role: p.role,
          isActive: p.isActive,
          educationLevel: sp?.educationLevel ?? 'BAC',
          branch: sp?.branch ?? '',
          wilaya: sp?.wilaya ?? '',
          planTier: sp?.planTier ?? 'FREE',
          creditsDzd: sp?.creditsDzd ?? 0,
          studyStreakDays: sp?.studyStreakDays ?? 0,
          createdAt: p.createdAt,
        };
      }),
      recentPayments: allPayments.map((pay) => {
        const user = allProfiles.find((p) => p.uid === pay.profileUid);
        return {
          ...pay,
          userEmail: user?.email ?? pay.profileUid,
          userName: user?.fullName ?? 'Utilisateur',
        };
      }),
      recentAudits,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getAdminAnalyticsOverview', error });
    throw new Error('Unable to load administrator overview.', { cause: error });
  }
}

function createAdminActionError(statusCode: number, code: string, message: string) {
  const err = new Error(message) as Error & { statusCode?: number; code?: string };
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

export async function updateStudentAccountByAdmin(
  input: {
    actorUid: string;
    targetUid: string;
    role?: 'STUDENT' | 'ADMIN';
    isActive?: boolean;
    planTier?: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
    reason?: string;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const lastAdminAuditState: {
    payload: {
      actorUid: string;
      targetUid: string;
      attemptedRole?: string;
      attemptedIsActive?: boolean;
    } | null;
  } = { payload: null };
  let shouldRevokeSessions = false;

  try {
    if (input.actorUid === input.targetUid) {
      if (input.role && input.role !== 'ADMIN') {
        throw createAdminActionError(
          400,
          'SELF_DEMOTION_FORBIDDEN',
          'You cannot remove your own ADMIN role.'
        );
      }
      if (input.isActive === false) {
        throw createAdminActionError(
          400,
          'SELF_DEACTIVATION_FORBIDDEN',
          'You cannot deactivate your own administrator account.'
        );
      }
    }

    const result = await db.transaction(async (tx) => {
      // Serialize ALL concurrent admin membership mutations (promotions, demotions,
      // deactivations, bootstrap) to guarantee the last active admin invariant under load.
      if (input.role !== undefined || input.isActive !== undefined) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${ADMIN_MEMBERSHIP_LOCK_KEY})`);
      }

      // Re-verify actor is still an active ADMIN inside the transaction (prevents demotion TOCTOU)
      const [actor] = await tx
        .select({ uid: profiles.uid, role: profiles.role, isActive: profiles.isActive })
        .from(profiles)
        .where(eq(profiles.uid, input.actorUid))
        .for('update');

      if (!actor || actor.role !== 'ADMIN' || !actor.isActive) {
        throw createAdminActionError(
          403,
          'ADMIN_REQUIRED',
          'Active administrator privileges are required.'
        );
      }

      // Consistent global lock order: profiles -> student_profiles -> subscriptions
      const [existing] = await tx
        .select()
        .from(profiles)
        .where(eq(profiles.uid, input.targetUid))
        .for('update');

      if (!existing) {
        return null;
      }

      const nextRole = input.role ?? existing.role;
      const nextIsActive = input.isActive ?? existing.isActive;
      const wasActiveAdmin = existing.role === 'ADMIN' && existing.isActive;
      const willRemainActiveAdmin = nextRole === 'ADMIN' && nextIsActive;

      // Prevent accidental or concurrent removal/deactivation of the last active administrator
      if (wasActiveAdmin && !willRemainActiveAdmin) {
        const [activeAdminCountRow] = await tx
          .select({ total: sql<number>`count(*)::int` })
          .from(profiles)
          .where(and(eq(profiles.role, 'ADMIN'), eq(profiles.isActive, true)));

        if (Number(activeAdminCountRow?.total ?? 0) <= 1) {
          lastAdminAuditState.payload = {
            actorUid: input.actorUid,
            targetUid: input.targetUid,
            attemptedRole: input.role,
            attemptedIsActive: input.isActive,
          };
          throw createAdminActionError(
            409,
            'LAST_ADMIN_PROTECTED',
            'Cannot demote or deactivate the last active administrator.'
          );
        }
      }

      const now = new Date();
      let previousPlanTier: string | null = null;
      const isDeactivating = existing.isActive && nextIsActive === false;
      const isDemotingAdmin = existing.role === 'ADMIN' && nextRole !== 'ADMIN';
      shouldRevokeSessions = isDeactivating || isDemotingAdmin;

      if (input.role !== undefined || input.isActive !== undefined) {
        await tx
          .update(profiles)
          .set({
            ...(input.role !== undefined ? { role: input.role } : {}),
            ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
            ...(shouldRevokeSessions ? { tokensRevokedAt: now } : {}),
            updatedAt: now,
          })
          .where(eq(profiles.uid, input.targetUid));
      }

      if (input.planTier !== undefined) {
        const [lockedStudent] = await tx
          .select()
          .from(studentProfiles)
          .where(eq(studentProfiles.profileUid, input.targetUid))
          .for('update');

        if (!lockedStudent) {
          throw createAdminActionError(
            404,
            'STUDENT_PROFILE_NOT_FOUND',
            'Student profile record not found for target user.'
          );
        }

        previousPlanTier = lockedStudent.planTier;

        await tx
          .update(subscriptions)
          .set({ status: 'CANCELLED', updatedAt: now })
          .where(
            and(
              eq(subscriptions.profileUid, input.targetUid),
              eq(subscriptions.status, 'ACTIVE')
            )
          );

        await tx
          .update(studentProfiles)
          .set({
            planTier: input.planTier,
            updatedAt: now,
          })
          .where(eq(studentProfiles.profileUid, input.targetUid));

        const aiLimit =
          input.planTier === 'PREMIUM' ? 500 : input.planTier === 'STUDENT_PRO' ? 100 : 15;
        await tx.insert(subscriptions).values({
          profileUid: input.targetUid,
          planTier: input.planTier,
          billingCycle: 'MONTHLY',
          priceDzd: 0,
          status: 'ACTIVE',
          aiDailyLimit: aiLimit,
          currentPeriodStart: now,
          currentPeriodEnd: null,
        });
      }

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_USER_UPDATED',
        entityType: 'profile',
        entityId: input.targetUid,
        metadata: {
          previousRole: existing.role,
          role: nextRole,
          previousIsActive: existing.isActive,
          isActive: nextIsActive,
          previousPlanTier,
          planTier: input.planTier ?? previousPlanTier,
          sessionsRevoked: shouldRevokeSessions,
          ...(input.reason ? { reason: input.reason.trim().slice(0, 240) } : {}),
        },
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return { ok: true, sessionsRevoked: shouldRevokeSessions };
    });

    // Revoke Firebase refresh tokens strictly AFTER DB commit succeeds
    if (result && shouldRevokeSessions) {
      void revokeFirebaseUserSessions(input.targetUid);
    }

    return result;
  } catch (error) {
    if (lastAdminAuditState.payload) {
      const blocked = lastAdminAuditState.payload;
      await recordAuditLog({
        actorUid: blocked.actorUid,
        action: 'ADMIN_LAST_ADMIN_PROTECTION_TRIGGERED',
        entityType: 'profile',
        entityId: blocked.targetUid,
        metadata: {
          attemptedRole: blocked.attemptedRole ?? null,
          attemptedIsActive: blocked.attemptedIsActive ?? null,
        },
      });
    }
    if (error instanceof Error && (error as Error & { statusCode?: number }).statusCode) {
      throw error;
    }
    logger.error('db_error', { operation: 'updateStudentAccountByAdmin', error });
    throw new Error('Unable to update user account.', { cause: error });
  }
}

export async function listAdminContentCatalog() {
  try {
    const [
      allLevels,
      allBranches,
      allSubjects,
      allUniversities,
      allExams,
      allCourses,
      allLessons,
      allExercises,
    ] = await Promise.all([
      db.select().from(educationLevels),
      db.select().from(branches),
      db.select().from(subjects),
      db.select().from(universities),
      db.select().from(exams).orderBy(desc(exams.year), desc(exams.id)),
      db.select().from(courses).orderBy(desc(courses.id)),
      db.select().from(lessons).orderBy(desc(lessons.id)),
      db.select().from(exercises).orderBy(desc(exercises.id)),
    ]);

    const subjectMap = new Map(allSubjects.map((s) => [s.id, s.name]));
    const lessonCountByCourse = new Map<number, number>();
    for (const l of allLessons) {
      lessonCountByCourse.set(l.courseId, (lessonCountByCourse.get(l.courseId) ?? 0) + 1);
    }

    return {
      levels: allLevels,
      branches: allBranches,
      subjects: allSubjects,
      universities: allUniversities,
      exams: allExams.map((e) => ({
        id: e.id,
        slug: e.slug,
        title: e.title,
        program: e.program,
        year: e.year,
        sessionLabel: e.sessionLabel,
        subjectName: e.subjectId ? subjectMap.get(e.subjectId) ?? '—' : '—',
        verificationStatus: e.verificationStatus,
        publicationStatus: e.publicationStatus,
        hasUploadedPdf: Boolean(e.originalDocumentId),
        viewCount: e.viewCount,
        downloadCount: e.downloadCount,
      })),
      courses: allCourses.map((c) => ({
        id: c.id,
        slug: c.slug,
        title: c.title,
        arabicTitle: c.arabicTitle,
        subjectName: c.subjectId ? subjectMap.get(c.subjectId) ?? '—' : '—',
        estimatedMinutes: c.estimatedMinutes,
        lessonCount: lessonCountByCourse.get(c.id) ?? 0,
        isPublished: c.isPublished,
      })),
      exercises: allExercises.map((ex) => ({
        id: ex.id,
        subjectName: ex.subjectId ? subjectMap.get(ex.subjectId) ?? '—' : '—',
        exerciseType: ex.exerciseType,
        difficulty: ex.difficulty,
        sourceTag: ex.sourceTag,
        promptPreview: ex.promptText.slice(0, 120),
        points: ex.points,
        isPublished: ex.isPublished,
      })),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'listAdminContentCatalog', error });
    throw new Error('Unable to load content catalog.', { cause: error });
  }
}

export async function createExamByAdmin(
  input: {
    actorUid: string;
    title: string;
    arabicTitle?: string;
    program: 'BAC' | 'BEM' | 'UNIVERSITY';
    year: number;
    sessionLabel: string;
    subjectId: number;
    branchId?: number | null;
    universityId?: number | null;
    coeff: number;
    durationMinutes: number;
    source: string;
    verificationStatus: 'VERIFIED' | 'PENDING' | 'AI_ASSISTED';
    publicationStatus: 'PUBLISHED' | 'DRAFT' | 'ARCHIVED';
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  try {
    const baseSlug = `${input.program.toLowerCase()}-${input.year}-${input.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40)}-${Date.now().toString(36).slice(-4)}`;

    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(exams)
        .values({
          slug: baseSlug,
          title: input.title,
          arabicTitle: input.arabicTitle ?? '',
          program: input.program,
          year: input.year,
          sessionLabel: input.sessionLabel,
          subjectId: input.subjectId,
          branchId: input.branchId ?? null,
          universityId: input.universityId ?? null,
          coeff: input.coeff,
          durationMinutes: input.durationMinutes,
          source: input.source,
          verificationStatus: input.verificationStatus,
          publicationStatus: input.publicationStatus,
          topicsJson: [input.program, String(input.year)],
        })
        .returning();

      // Atomically seed official solution placeholder row inside the same transaction
      await tx.insert(examSolutions).values({
        examId: created.id,
        solutionType: 'OFFICIAL_MINISTRY',
        isOfficial: true,
        verificationStatus: input.verificationStatus,
        summaryText: `Barème officiel pour ${created.title}.`,
        createdByUid: input.actorUid,
      });

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_EXAM_CREATED',
        entityType: 'exam',
        entityId: String(created.id),
        metadata: { slug: created.slug, program: created.program, year: created.year },
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createExamByAdmin', error });
    throw new Error('Unable to create exam.', { cause: error });
  }
}

export async function updateExamStatusByAdmin(input: {
  actorUid: string;
  examId: number;
  publicationStatus?: 'PUBLISHED' | 'DRAFT' | 'ARCHIVED';
  verificationStatus?: 'VERIFIED' | 'PENDING' | 'AI_ASSISTED';
}) {
  try {
    return await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(exams)
        .set({
          ...(input.publicationStatus ? { publicationStatus: input.publicationStatus } : {}),
          ...(input.verificationStatus ? { verificationStatus: input.verificationStatus } : {}),
          updatedAt: new Date(),
        })
        .where(eq(exams.id, input.examId))
        .returning();

      if (!updated) return null;

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_EXAM_UPDATED',
        entityType: 'exam',
        entityId: String(input.examId),
        metadata: {
          publicationStatus: updated.publicationStatus,
          verificationStatus: updated.verificationStatus,
        },
      });

      return updated;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'updateExamStatusByAdmin', error });
    throw new Error('Unable to update exam status.', { cause: error });
  }
}

export async function createCourseByAdmin(input: {
  actorUid: string;
  title: string;
  arabicTitle?: string;
  description: string;
  subjectId: number;
  levelId?: number | null;
  estimatedMinutes: number;
}) {
  try {
    const slug = `course-${input.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40)}-${Date.now().toString(36).slice(-4)}`;

    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(courses)
        .values({
          slug,
          title: input.title,
          arabicTitle: input.arabicTitle ?? '',
          description: input.description,
          subjectId: input.subjectId,
          levelId: input.levelId ?? null,
          estimatedMinutes: input.estimatedMinutes,
          isPublished: true,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_COURSE_CREATED',
        entityType: 'course',
        entityId: String(created.id),
        metadata: { title: created.title },
      });

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createCourseByAdmin', error });
    throw new Error('Unable to create course.', { cause: error });
  }
}

export async function createLessonByAdmin(input: {
  actorUid: string;
  courseId: number;
  title: string;
  arabicTitle?: string;
  contentMarkdown: string;
  keyFormulas: string[];
  estimatedMinutes: number;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(lessons)
        .values({
          courseId: input.courseId,
          title: input.title,
          arabicTitle: input.arabicTitle ?? '',
          contentMarkdown: input.contentMarkdown,
          keyFormulasJson: input.keyFormulas,
          estimatedMinutes: input.estimatedMinutes,
          isPublished: true,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_LESSON_CREATED',
        entityType: 'lesson',
        entityId: String(created.id),
        metadata: { courseId: input.courseId, title: created.title },
      });

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createLessonByAdmin', error });
    throw new Error('Unable to create lesson.', { cause: error });
  }
}

export async function createExerciseByAdmin(input: {
  actorUid: string;
  subjectId: number;
  exerciseType: 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING';
  difficulty: string;
  sourceTag: string;
  promptText: string;
  formulaLatex?: string;
  options: { label: string; text: string; latex?: string }[];
  correctAnswer: string;
  explanationSummary: string;
  trapTip?: string;
  points: number;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(exercises)
        .values({
          subjectId: input.subjectId,
          exerciseType: input.exerciseType,
          difficulty: input.difficulty,
          sourceTag: input.sourceTag,
          promptText: input.promptText,
          formulaLatex: input.formulaLatex ?? '',
          optionsJson: input.options,
          correctAnswer: input.correctAnswer,
          explanationJson: {
            summary: input.explanationSummary,
            steps: [],
          },
          trapTip: input.trapTip ?? '',
          points: input.points,
          isPublished: true,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_EXERCISE_CREATED',
        entityType: 'exercise',
        entityId: String(created.id),
        metadata: { type: created.exerciseType, sourceTag: created.sourceTag },
      });

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createExerciseByAdmin', error });
    throw new Error('Unable to create exercise.', { cause: error });
  }
}

export async function createSubjectByAdmin(input: {
  actorUid: string;
  code: string;
  name: string;
  arabicName: string;
  coefficient: number;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(subjects)
        .values({
          code: input.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
          name: input.name,
          arabicName: input.arabicName,
          coefficient: input.coefficient,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_SUBJECT_CREATED',
        entityType: 'subject',
        entityId: String(created.id),
        metadata: { code: created.code, name: created.name },
      });

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createSubjectByAdmin', error });
    throw new Error('Unable to create subject (code may already exist).', { cause: error });
  }
}

export async function createBranchByAdmin(input: {
  actorUid: string;
  levelId: number;
  code: string;
  name: string;
  arabicName: string;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(branches)
        .values({
          levelId: input.levelId,
          code: input.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
          name: input.name,
          arabicName: input.arabicName,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_BRANCH_CREATED',
        entityType: 'branch',
        entityId: String(created.id),
        metadata: { code: created.code, name: created.name },
      });

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createBranchByAdmin', error });
    throw new Error('Unable to create branch (code may already exist).', { cause: error });
  }
}

export async function createUniversityByAdmin(input: {
  actorUid: string;
  code: string;
  name: string;
  arabicName: string;
  wilaya: string;
  city: string;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(universities)
        .values({
          code: input.code.toUpperCase().replace(/[^A-Z0-9_]/g, '_'),
          name: input.name,
          arabicName: input.arabicName,
          wilaya: input.wilaya,
          city: input.city,
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.actorUid,
        action: 'ADMIN_UNIVERSITY_CREATED',
        entityType: 'university',
        entityId: String(created.id),
        metadata: { code: created.code, name: created.name },
      });

      return created;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'createUniversityByAdmin', error });
    throw new Error('Unable to create university (code may already exist).', { cause: error });
  }
}

// Keep unused imports clean
void gte;
void sql;
