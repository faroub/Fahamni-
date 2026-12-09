import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  courses,
  educationLevels,
  lessons,
  notifications,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
} from './schema.ts';
import { HydratedUserAccount } from './users.ts';
import { DAILY_GOAL_CONFIG_TAG } from './dashboard.ts';
import {
  DailyGoalTargetDefinition,
  recordLearningActivityEventInTx,
  scheduleDailyGoalChangeInTx,
} from '../services/learningAnalyticsService.ts';

export type LessonProgressStatus = 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'MASTERED';

export async function getLearningWorkspace(account: HydratedUserAccount) {
  try {
    const [allSubjects, allLevels, allCourses, allLessons, userProgressRows, recentAttempts] =
      await Promise.all([
        db.select().from(subjects).orderBy(desc(subjects.coefficient), asc(subjects.name)),
        db.select().from(educationLevels),
        db
          .select()
          .from(courses)
          .where(eq(courses.isPublished, true))
          .orderBy(asc(courses.sortOrder), asc(courses.id)),
        db
          .select()
          .from(lessons)
          .where(eq(lessons.isPublished, true))
          .orderBy(asc(lessons.sortOrder), asc(lessons.id)),
        db
          .select()
          .from(studentProgress)
          .where(eq(studentProgress.profileUid, account.uid)),
        db
          .select()
          .from(quizAttempts)
          .where(eq(quizAttempts.profileUid, account.uid))
          .orderBy(desc(quizAttempts.completedAt))
          .limit(15),
      ]);

    const levelById = new Map(allLevels.map((l) => [l.id, l]));
    const progressByLessonId = new Map<number, typeof userProgressRows[number]>();
    for (const p of userProgressRows) {
      if (p.lessonId !== null) {
        progressByLessonId.set(p.lessonId, p);
      }
    }

    // Detect weak subjects from quiz attempts
    const weakSubjectCounts = new Map<string, number>();
    const detectedWeakTopics: { topic: string; subject: string }[] = [];
    for (const att of recentAttempts) {
      if (att.accuracyPercent < 70) {
        const key = att.subjectName.toLowerCase();
        weakSubjectCounts.set(key, (weakSubjectCounts.get(key) ?? 0) + 1);
      }
      if (Array.isArray(att.weakTopicsJson)) {
        for (const wt of att.weakTopicsJson) {
          if (wt && !detectedWeakTopics.some((d) => d.topic === wt)) {
            detectedWeakTopics.push({ topic: wt, subject: att.subjectName });
          }
        }
      }
    }

    const lessonsByCourseId = new Map<number, typeof allLessons>();
    for (const l of allLessons) {
      const arr = lessonsByCourseId.get(l.courseId) ?? [];
      arr.push(l);
      lessonsByCourseId.set(l.courseId, arr);
    }

    // Build structured courses with lesson progress
    const hydratedCourses = allCourses.map((c) => {
      const courseLessons = (lessonsByCourseId.get(c.id) ?? []).map((l) => {
        const prog = progressByLessonId.get(l.id);
        const status = (prog?.status as LessonProgressStatus) || 'NOT_STARTED';
        return {
          id: l.id,
          courseId: l.courseId,
          title: l.title,
          arabicTitle: l.arabicTitle,
          contentMarkdown: l.contentMarkdown,
          keyFormulas: Array.isArray(l.keyFormulasJson) ? l.keyFormulasJson : [],
          estimatedMinutes: l.estimatedMinutes,
          sortOrder: l.sortOrder,
          status,
          masteryPercent: prog?.masteryPercent ?? 0,
          studyMinutes: prog?.studyMinutes ?? 0,
          lastAccessedAt: prog?.lastAccessedAt ?? null,
        };
      });

      const completedCount = courseLessons.filter(
        (l) => l.status === 'COMPLETED' || l.status === 'MASTERED'
      ).length;
      const progressPercent =
        courseLessons.length > 0 ? Math.round((completedCount / courseLessons.length) * 100) : 0;
      const level = c.levelId ? levelById.get(c.levelId) : null;

      return {
        id: c.id,
        slug: c.slug,
        subjectId: c.subjectId,
        levelCode: level?.code ?? 'BAC',
        title: c.title,
        arabicTitle: c.arabicTitle,
        description: c.description,
        estimatedMinutes: c.estimatedMinutes,
        lessons: courseLessons,
        completedLessonsCount: completedCount,
        totalLessonsCount: courseLessons.length,
        progressPercent,
      };
    });

    // Group courses by subject (only include subjects that have at least 1 course)
    const subjectGroups = allSubjects
      .map((sub) => {
        const subCourses = hydratedCourses.filter((c) => c.subjectId === sub.id);
        const totalLessons = subCourses.reduce((sum, c) => sum + c.totalLessonsCount, 0);
        const completedLessons = subCourses.reduce((sum, c) => sum + c.completedLessonsCount, 0);
        const progressPercent =
          totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;
        const isWeakPriority = (weakSubjectCounts.get(sub.name.toLowerCase()) ?? 0) > 0;

        return {
          subjectId: sub.id,
          code: sub.code,
          name: sub.name,
          arabicName: sub.arabicName,
          coefficient: sub.coefficient,
          colorToken: sub.colorToken,
          isWeakPriority,
          totalCourses: subCourses.length,
          totalLessons,
          completedLessons,
          progressPercent,
          courses: subCourses,
        };
      })
      .filter((sg) => sg.totalCourses > 0);

    const allHydratedLessons = hydratedCourses.flatMap((c) =>
      c.lessons.map((l) => ({
        ...l,
        courseTitle: c.title,
        levelCode: c.levelCode,
        subjectId: c.subjectId,
        subjectName: allSubjects.find((s) => s.id === c.subjectId)?.name ?? 'Général',
        coefficient: allSubjects.find((s) => s.id === c.subjectId)?.coefficient ?? 3,
      }))
    );

    const totalLessons = allHydratedLessons.length;
    const completedLessons = allHydratedLessons.filter(
      (l) => l.status === 'COMPLETED' || l.status === 'MASTERED'
    ).length;
    const overallCompletionPercent =
      totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 100) : 0;
    const totalLessonStudyMinutes = allHydratedLessons.reduce((sum, l) => sum + l.studyMinutes, 0);

    // Recommend uncompleted lessons matching student level or weak subjects first
    const recommendedLessons = allHydratedLessons
      .filter((l) => l.status !== 'COMPLETED' && l.status !== 'MASTERED')
      .sort((a, b) => {
        const aLevelMatch = a.levelCode === account.studentProfile.educationLevel ? 1 : 0;
        const bLevelMatch = b.levelCode === account.studentProfile.educationLevel ? 1 : 0;
        if (bLevelMatch !== aLevelMatch) return bLevelMatch - aLevelMatch;
        const aWeak = weakSubjectCounts.get(a.subjectName.toLowerCase()) ?? 0;
        const bWeak = weakSubjectCounts.get(b.subjectName.toLowerCase()) ?? 0;
        if (bWeak !== aWeak) return bWeak - aWeak;
        return b.coefficient - a.coefficient;
      })
      .slice(0, 4);

    // Ebbinghaus Revision Schedule built from real lessons + detected weak topics
    const revisionSchedule = [
      ...detectedWeakTopics.slice(0, 2).map((wt, idx) => ({
        id: `weak-${idx}`,
        title: wt.topic,
        subjectName: wt.subject,
        dueLabel: 'Rappel Prioritaire IA (Point Faible)',
        lessonId: null as number | null,
        completed: false,
      })),
      ...allHydratedLessons.slice(0, 4).map((l, idx) => ({
        id: `lesson-${l.id}`,
        title: l.title,
        subjectName: `${l.subjectName} • Coeff ${l.coefficient}`,
        dueLabel:
          l.status === 'COMPLETED' || l.status === 'MASTERED'
            ? 'Rappel Espacé J+7 (Ebbinghaus)'
            : idx === 0
              ? 'Session du Jour'
              : 'Planifié cette semaine',
        lessonId: l.id,
        completed: l.status === 'COMPLETED' || l.status === 'MASTERED',
      })),
    ].slice(0, 6);

    return {
      student: {
        educationLevel: account.studentProfile.educationLevel,
        academicYear: account.studentProfile.academicYear,
        branch: account.studentProfile.branch,
        dailyGoalMinutes: account.studentProfile.dailyGoalMinutes,
        targetGrade: account.studentProfile.targetGrade,
        studyStreakDays: account.studentProfile.studyStreakDays,
      },
      overallStats: {
        totalCourses: hydratedCourses.length,
        totalLessons,
        completedLessons,
        overallCompletionPercent,
        totalLessonStudyMinutes,
      },
      subjectGroups,
      recommendedLessons,
      revisionSchedule,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getLearningWorkspace', error });
    throw new Error('Unable to load learning roadmap.', { cause: error });
  }
}

export async function updateLessonProgress(input: {
  uid: string;
  lessonId: number;
  status: LessonProgressStatus;
  studyMinutesDelta?: number;
}) {
  try {
    return await db.transaction(async (tx) => {
      const [lessonRow] = await tx
        .select({
          lesson: lessons,
          course: courses,
        })
        .from(lessons)
        .innerJoin(courses, eq(lessons.courseId, courses.id))
        .where(
          and(
            eq(lessons.id, input.lessonId),
            eq(lessons.isPublished, true),
            eq(courses.isPublished, true)
          )
        )
        .limit(1);

      if (!lessonRow) {
        return null;
      }

      const masteryPercent =
        input.status === 'MASTERED' || input.status === 'COMPLETED'
          ? 100
          : input.status === 'IN_PROGRESS'
            ? 50
            : 0;
      const addedMinutes =
        typeof input.studyMinutesDelta === 'number' && Number.isFinite(input.studyMinutesDelta) && input.studyMinutesDelta >= 0
          ? Math.min(60, Math.round(input.studyMinutesDelta))
          : input.status === 'COMPLETED' || input.status === 'MASTERED'
            ? Math.min(60, Math.max(5, lessonRow.lesson.estimatedMinutes))
            : 5;
      const maxLessonStudyMinutes = Math.max(120, lessonRow.lesson.estimatedMinutes * 4);

      // Read prior status & cumulative minutes under lock so first-time completion
      // notifications and incremental ledger events are emitted accurately without duplication.
      const [existing] = await tx
        .select({
          id: studentProgress.id,
          status: studentProgress.status,
          studyMinutes: studentProgress.studyMinutes,
        })
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, input.uid),
            eq(studentProgress.lessonId, input.lessonId)
          )
        )
        .for('update');

      const wasAlreadyCompleted =
        existing?.status === 'COMPLETED' || existing?.status === 'MASTERED';
      const previousMinutes = existing?.studyMinutes ?? 0;

      const now = new Date();
      const [updatedRow] = await tx
        .insert(studentProgress)
        .values({
          profileUid: input.uid,
          subjectId: lessonRow.course.subjectId,
          lessonId: input.lessonId,
          examId: null,
          masteryPercent,
          studyMinutes: addedMinutes,
          status: input.status,
          lastAccessedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentProgress.profileUid, studentProgress.lessonId],
          targetWhere: sql`${studentProgress.lessonId} IS NOT NULL`,
          set: {
            status: input.status,
            masteryPercent,
            studyMinutes: sql`CASE WHEN ${studentProgress.status} IN ('COMPLETED', 'MASTERED') AND ${input.status} IN ('COMPLETED', 'MASTERED') THEN ${studentProgress.studyMinutes} ELSE LEAST(${maxLessonStudyMinutes}, ${studentProgress.studyMinutes} + ${addedMinutes}) END`,
            lastAccessedAt: now,
            updatedAt: now,
          },
        })
        .returning();

      // Record ONLY the actual incremental study minutes earned in this transition
      const actualDeltaMinutes = Math.max(0, (updatedRow?.studyMinutes ?? 0) - previousMinutes);
      if (updatedRow && actualDeltaMinutes > 0) {
        await recordLearningActivityEventInTx(tx, {
          profileUid: input.uid,
          activityType: 'LESSON_STUDY',
          sourceTable: 'student_progress',
          sourceId: updatedRow.id,
          subjectId: lessonRow.course.subjectId ?? null,
          lessonId: input.lessonId,
          durationMinutes: actualDeltaMinutes,
          exerciseCountDelta: 0,
          label: lessonRow.lesson.title,
          idempotencyKey: `lesson:${input.lessonId}:cum:${updatedRow.studyMinutes}`,
          occurredAt: now,
        });
      }

      // Create milestone notification atomically inside the same transaction
      if ((input.status === 'COMPLETED' || input.status === 'MASTERED') && !wasAlreadyCompleted) {
        await tx.insert(notifications).values({
          profileUid: input.uid,
          category: 'STUDY',
          title: `Leçon validée : ${lessonRow.lesson.title}`,
          body: `Bravo ! Vous avez complété « ${lessonRow.lesson.title} » (${lessonRow.course.title}). Votre progression globale a été mise à jour.`,
          linkPage: 'my-learning',
          isRead: false,
        });
      }

      return updatedRow;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'updateLessonProgress', error });
    throw new Error('Unable to update lesson progress.', { cause: error });
  }
}

export async function updateLearningGoals(
  input: {
    uid: string;
    dailyGoalMinutes: number;
    targetGrade: number;
  },
  internalOptions?: { nowOverride?: Date }
) {
  try {
    const safeMinutes = Math.max(15, Math.min(480, Math.round(input.dailyGoalMinutes)));
    const now = internalOptions?.nowOverride ?? new Date();
    return await db.transaction(async (tx) => {
      const [lockedProfile] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      if (!lockedProfile) {
        return null;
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
            eq(studentProgress.profileUid, input.uid),
            eq(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
          )
        )
        .limit(1);

      const priorBaseline: DailyGoalTargetDefinition = {
        goalType: existingGoalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
        targetMinutes: Math.max(
          15,
          existingGoalConfig?.dailyGoalTargetMinutes ?? lockedProfile.dailyGoalMinutes ?? 90
        ),
        targetExercises: Math.max(1, existingGoalConfig?.dailyGoalTargetExercises ?? 5),
      };

      await scheduleDailyGoalChangeInTx(tx, {
        uid: input.uid,
        priorBaseline,
        nextGoal: {
          goalType: priorBaseline.goalType,
          targetMinutes: safeMinutes,
          targetExercises: priorBaseline.targetExercises,
        },
        now,
      });

      const [updated] = await tx
        .update(studentProfiles)
        .set({
          dailyGoalMinutes: safeMinutes,
          targetGrade: input.targetGrade,
          updatedAt: now,
        })
        .where(eq(studentProfiles.profileUid, input.uid))
        .returning();

      if (!updated) {
        return null;
      }

      // Keep student_progress DAILY_GOAL_CONFIG synchronized atomically
      await tx
        .insert(studentProgress)
        .values({
          profileUid: input.uid,
          subjectId: null,
          lessonId: null,
          examId: null,
          masteryPercent: 0,
          studyMinutes: 0,
          dailyGoalType: priorBaseline.goalType,
          dailyGoalTargetMinutes: safeMinutes,
          dailyGoalTargetExercises: priorBaseline.targetExercises,
          status: 'IN_PROGRESS',
          weakTopicTag: DAILY_GOAL_CONFIG_TAG,
          lastAccessedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentProgress.profileUid],
          targetWhere: sql`${studentProgress.weakTopicTag} = 'DAILY_GOAL_CONFIG'`,
          set: {
            dailyGoalTargetMinutes: safeMinutes,
            lastAccessedAt: now,
            updatedAt: now,
          },
        });

      return updated;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'updateLearningGoals', error });
    throw new Error('Unable to update learning goals.', { cause: error });
  }
}
