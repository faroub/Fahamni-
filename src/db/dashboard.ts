import { and, asc, count, desc, eq, gte, isNotNull } from 'drizzle-orm';
import { db } from './index.ts';
import {
  aiConversations,
  courses,
  dailyStudyTasks,
  educationLevels,
  exams,
  favorites,
  lessons,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
} from './schema.ts';
import { HydratedUserAccount } from './users.ts';

export type DailyStudyTaskCategory = 'EXERCISE' | 'LESSON' | 'STUDY_SESSION' | 'EXAM_REVIEW';
export type DailyStudyGoalType = 'TIME' | 'EXERCISES';
export const DAILY_GOAL_CONFIG_TAG = 'DAILY_GOAL_CONFIG';

export interface DailyStudyTaskItem {
  id: number;
  title: string;
  category: DailyStudyTaskCategory;
  estimatedMinutes: number;
  isCompleted: boolean;
  completedAt: string | null;
}

export interface DailyStudyActivityItem {
  id: string;
  type: 'EXERCISE' | 'MOCK_EXAM' | 'LESSON' | 'STUDY_SESSION';
  label: string;
  minutes: number;
  completedAt: string;
}

export interface DailyStudyGoalSnapshot {
  goalType: DailyStudyGoalType;
  dailyGoalMinutes: number;
  dailyGoalExercises: number;
  loggedMinutesToday: number;
  remainingMinutes: number;
  completedExercisesToday: number;
  remainingExercises: number;
  progressPercent: number;
  goalReached: boolean;
  tasksToday: DailyStudyTaskItem[];
  tasksCompletedCount: number;
  tasksTotalCount: number;
  completedTaskMinutes: number;
  breakdown: {
    exercisesMinutes: number;
    exercisesCount: number;
    lessonsMinutes: number;
    lessonsCount: number;
    sessionsMinutes: number;
    sessionsCount: number;
  };
  recentSessionsToday: DailyStudyActivityItem[];
  updatedAt: string;
}

const STUDY_SESSION_PREFIX = 'STUDY_SESSION:';

function getStartOfTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

export function getTodayUtcDateKey(): string {
  return getStartOfTodayUtc().toISOString().slice(0, 10);
}

function buildStarterTasksForStudent(levelCode: string, branch: string): {
  title: string;
  category: DailyStudyTaskCategory;
  estimatedMinutes: number;
}[] {
  if (levelCode === 'BEM') {
    return [
      {
        title: 'Réviser une leçon clé de Mathématiques (4AM)',
        category: 'LESSON',
        estimatedMinutes: 25,
      },
      {
        title: 'Résoudre 2 exercices corrigés BEM dans le Practice Center',
        category: 'EXERCISE',
        estimatedMinutes: 20,
      },
      {
        title: 'Parcourir un sujet officiel BEM (ONEC)',
        category: 'EXAM_REVIEW',
        estimatedMinutes: 25,
      },
      {
        title: 'Session de rappel actif & fiches de révision',
        category: 'STUDY_SESSION',
        estimatedMinutes: 20,
      },
    ];
  }

  if (levelCode === 'UNIVERSITY') {
    return [
      {
        title: `Réviser le cours principal (${branch})`,
        category: 'LESSON',
        estimatedMinutes: 25,
      },
      {
        title: 'Compléter une série d’exercices TD / TP',
        category: 'EXERCISE',
        estimatedMinutes: 25,
      },
      {
        title: 'Analyser un sujet d’examen semestriel LMD',
        category: 'EXAM_REVIEW',
        estimatedMinutes: 20,
      },
      {
        title: 'Session de synthèse et mémorisation active',
        category: 'STUDY_SESSION',
        estimatedMinutes: 20,
      },
    ];
  }

  return [
    {
      title: `Réviser les formules clés (${branch})`,
      category: 'LESSON',
      estimatedMinutes: 25,
    },
    {
      title: 'Compléter 2 exercices BAC dans le Practice Center',
      category: 'EXERCISE',
      estimatedMinutes: 20,
    },
    {
      title: 'Analyser un sujet officiel BAC (ONEC) côte à côte',
      category: 'EXAM_REVIEW',
      estimatedMinutes: 25,
    },
    {
      title: 'Session concentrée de répétition espacée',
      category: 'STUDY_SESSION',
      estimatedMinutes: 20,
    },
  ];
}

export async function getDailyStudyGoalSnapshot(
  uid: string,
  dailyGoalMinutesOverride?: number
): Promise<DailyStudyGoalSnapshot> {
  try {
    const startOfToday = getStartOfTodayUtc();
    const todayDateKey = getTodayUtcDateKey();

    const [profileRows, goalConfigRows, todayAttempts, todayProgress, existingTasks] = await Promise.all([
      db
        .select({
          dailyGoalMinutes: studentProfiles.dailyGoalMinutes,
          educationLevel: studentProfiles.educationLevel,
          branch: studentProfiles.branch,
        })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, uid))
        .limit(1),
      db
        .select({
          dailyGoalType: studentProgress.dailyGoalType,
          dailyGoalTargetMinutes: studentProgress.dailyGoalTargetMinutes,
          dailyGoalTargetExercises: studentProgress.dailyGoalTargetExercises,
        })
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, uid),
            eq(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
          )
        )
        .limit(1),
      db
        .select()
        .from(quizAttempts)
        .where(and(eq(quizAttempts.profileUid, uid), gte(quizAttempts.completedAt, startOfToday)))
        .orderBy(desc(quizAttempts.completedAt)),
      db
        .select({
          progress: studentProgress,
          lessonTitle: lessons.title,
          examTitle: exams.title,
        })
        .from(studentProgress)
        .leftJoin(lessons, eq(studentProgress.lessonId, lessons.id))
        .leftJoin(exams, eq(studentProgress.examId, exams.id))
        .where(and(eq(studentProgress.profileUid, uid), gte(studentProgress.updatedAt, startOfToday)))
        .orderBy(desc(studentProgress.updatedAt)),
      db
        .select()
        .from(dailyStudyTasks)
        .where(and(eq(dailyStudyTasks.profileUid, uid), eq(dailyStudyTasks.taskDate, todayDateKey)))
        .orderBy(asc(dailyStudyTasks.sortOrder), asc(dailyStudyTasks.id)),
    ]);

    let taskRows = existingTasks;
    if (taskRows.length === 0) {
      const starter = buildStarterTasksForStudent(
        profileRows[0]?.educationLevel ?? 'BAC',
        profileRows[0]?.branch ?? 'Sciences Expérimentales'
      );
      await db
        .insert(dailyStudyTasks)
        .values(
          starter.map((item, idx) => ({
            profileUid: uid,
            taskDate: todayDateKey,
            title: item.title,
            category: item.category,
            estimatedMinutes: item.estimatedMinutes,
            isCompleted: false,
            sortOrder: idx,
          }))
        )
        .onConflictDoNothing();

      taskRows = await db
        .select()
        .from(dailyStudyTasks)
        .where(and(eq(dailyStudyTasks.profileUid, uid), eq(dailyStudyTasks.taskDate, todayDateKey)))
        .orderBy(asc(dailyStudyTasks.sortOrder), asc(dailyStudyTasks.id));
    }

    const goalConfig = goalConfigRows[0];
    const goalType: DailyStudyGoalType =
      goalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
    const dailyGoalMinutes = Math.max(
      15,
      goalConfig?.dailyGoalTargetMinutes ??
        dailyGoalMinutesOverride ??
        profileRows[0]?.dailyGoalMinutes ??
        90
    );
    const dailyGoalExercises = Math.max(1, goalConfig?.dailyGoalTargetExercises ?? 5);

    let exercisesMinutes = 0;
    let exercisesCount = 0;
    let lessonsMinutes = 0;
    let lessonsCount = 0;
    let sessionsMinutes = 0;
    let sessionsCount = 0;
    let completedTaskMinutes = 0;

    const activities: DailyStudyActivityItem[] = [];

    for (const att of todayAttempts) {
      const mins = Math.max(1, Math.round((att.durationSeconds || 60) / 60));
      exercisesMinutes += mins;
      exercisesCount += 1;
      activities.push({
        id: `attempt-${att.id}`,
        type: att.attemptType === 'TIMED_MOCK' ? 'MOCK_EXAM' : 'EXERCISE',
        label:
          att.attemptType === 'TIMED_MOCK'
            ? `Timed Mock · ${att.subjectName}`
            : `Exercise · ${att.subjectName}`,
        minutes: mins,
        completedAt: att.completedAt.toISOString(),
      });
    }

    for (const row of todayProgress) {
      const p = row.progress;
      const mins = Math.max(0, p.studyMinutes || 0);
      if (mins <= 0) continue;

      if (p.lessonId !== null) {
        lessonsMinutes += mins;
        lessonsCount += 1;
        activities.push({
          id: `lesson-${p.id}`,
          type: 'LESSON',
          label: row.lessonTitle ? `Lesson · ${row.lessonTitle}` : 'Digital Lesson',
          minutes: mins,
          completedAt: p.updatedAt.toISOString(),
        });
      } else if (p.weakTopicTag.startsWith(STUDY_SESSION_PREFIX)) {
        const cleanLabel =
          p.weakTopicTag.slice(STUDY_SESSION_PREFIX.length).trim() || 'Focused Study Session';
        sessionsMinutes += mins;
        sessionsCount += 1;
        activities.push({
          id: `session-${p.id}`,
          type: 'STUDY_SESSION',
          label: cleanLabel,
          minutes: mins,
          completedAt: p.updatedAt.toISOString(),
        });
      } else if (p.examId !== null) {
        sessionsMinutes += mins;
        sessionsCount += 1;
        activities.push({
          id: `exam-${p.id}`,
          type: 'STUDY_SESSION',
          label: row.examTitle ? `Exam Review · ${row.examTitle}` : 'Official Exam Review',
          minutes: mins,
          completedAt: p.updatedAt.toISOString(),
        });
      }
    }

    const tasksToday: DailyStudyTaskItem[] = taskRows.map((t) => {
      const category: DailyStudyTaskCategory =
        t.category === 'EXERCISE' ||
        t.category === 'LESSON' ||
        t.category === 'EXAM_REVIEW' ||
        t.category === 'STUDY_SESSION'
          ? t.category
          : 'STUDY_SESSION';

      if (t.isCompleted) {
        const mins = Math.max(1, t.estimatedMinutes || 15);
        completedTaskMinutes += mins;
        if (category === 'EXERCISE') {
          exercisesMinutes += mins;
          exercisesCount += 1;
        } else if (category === 'LESSON') {
          lessonsMinutes += mins;
          lessonsCount += 1;
        } else {
          sessionsMinutes += mins;
          sessionsCount += 1;
        }
        activities.push({
          id: `task-${t.id}`,
          type:
            category === 'EXERCISE'
              ? 'EXERCISE'
              : category === 'LESSON'
                ? 'LESSON'
                : 'STUDY_SESSION',
          label: `Task · ${t.title}`,
          minutes: mins,
          completedAt: (t.completedAt ?? t.updatedAt).toISOString(),
        });
      }

      return {
        id: t.id,
        title: t.title,
        category,
        estimatedMinutes: t.estimatedMinutes,
        isCompleted: t.isCompleted,
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
      };
    });

    activities.sort((a, b) => Date.parse(b.completedAt) - Date.parse(a.completedAt));

    const tasksCompletedCount = tasksToday.filter((t) => t.isCompleted).length;
    const loggedMinutesToday = exercisesMinutes + lessonsMinutes + sessionsMinutes;
    const remainingMinutes = Math.max(0, dailyGoalMinutes - loggedMinutesToday);
    const completedExercisesToday = exercisesCount;
    const remainingExercises = Math.max(0, dailyGoalExercises - completedExercisesToday);

    const progressPercent =
      goalType === 'EXERCISES'
        ? Math.min(100, Math.round((completedExercisesToday / Math.max(1, dailyGoalExercises)) * 100))
        : Math.min(100, Math.round((loggedMinutesToday / Math.max(1, dailyGoalMinutes)) * 100));

    const goalReached =
      goalType === 'EXERCISES'
        ? completedExercisesToday >= dailyGoalExercises
        : loggedMinutesToday >= dailyGoalMinutes;

    return {
      goalType,
      dailyGoalMinutes,
      dailyGoalExercises,
      loggedMinutesToday,
      remainingMinutes,
      completedExercisesToday,
      remainingExercises,
      progressPercent,
      goalReached,
      tasksToday,
      tasksCompletedCount,
      tasksTotalCount: tasksToday.length,
      completedTaskMinutes,
      breakdown: {
        exercisesMinutes,
        exercisesCount,
        lessonsMinutes,
        lessonsCount,
        sessionsMinutes,
        sessionsCount,
      },
      recentSessionsToday: activities.slice(0, 6),
      updatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Database error in getDailyStudyGoalSnapshot:', error);
    throw new Error('Unable to compute daily study goal progress.', { cause: error });
  }
}

export interface DailyStudyGoalTrendPoint {
  dateKey: string;
  shortLabel: string;
  minutesLogged: number;
  exercisesCompleted: number;
  completionRate: number;
  rawCompletionRate: number;
  goalReached: boolean;
}

export interface DailyStudyGoalTrendsPayload {
  goalType: DailyStudyGoalType;
  dailyGoalMinutes: number;
  dailyGoalExercises: number;
  daysCount: number;
  points: DailyStudyGoalTrendPoint[];
  summary: {
    averageCompletionRate: number;
    daysGoalMet: number;
    activeDaysCount: number;
    bestStreakInPeriod: number;
    totalMinutesLogged: number;
    totalExercisesCompleted: number;
    recent7AvgRate: number;
    previous7AvgRate: number;
    trendDeltaPercent: number;
  };
  generatedAt: string;
}

function formatUtcShortDate(date: Date): string {
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export async function getDailyStudyGoalTrends(
  uid: string,
  days = 30
): Promise<DailyStudyGoalTrendsPayload> {
  try {
    const safeDays = Math.max(7, Math.min(90, Math.round(days)));
    const startOfToday = getStartOfTodayUtc();
    const windowStart = new Date(startOfToday.getTime() - (safeDays - 1) * 24 * 60 * 60 * 1000);
    const startDateKey = windowStart.toISOString().slice(0, 10);

    const [profileRows, goalConfigRows, periodAttempts, periodProgress, periodTasks] =
      await Promise.all([
        db
          .select({
            dailyGoalMinutes: studentProfiles.dailyGoalMinutes,
          })
          .from(studentProfiles)
          .where(eq(studentProfiles.profileUid, uid))
          .limit(1),
        db
          .select({
            dailyGoalType: studentProgress.dailyGoalType,
            dailyGoalTargetMinutes: studentProgress.dailyGoalTargetMinutes,
            dailyGoalTargetExercises: studentProgress.dailyGoalTargetExercises,
          })
          .from(studentProgress)
          .where(
            and(
              eq(studentProgress.profileUid, uid),
              eq(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
            )
          )
          .limit(1),
        db
          .select({
            durationSeconds: quizAttempts.durationSeconds,
            completedAt: quizAttempts.completedAt,
          })
          .from(quizAttempts)
          .where(and(eq(quizAttempts.profileUid, uid), gte(quizAttempts.completedAt, windowStart))),
        db
          .select({
            studyMinutes: studentProgress.studyMinutes,
            weakTopicTag: studentProgress.weakTopicTag,
            lessonId: studentProgress.lessonId,
            examId: studentProgress.examId,
            updatedAt: studentProgress.updatedAt,
          })
          .from(studentProgress)
          .where(and(eq(studentProgress.profileUid, uid), gte(studentProgress.updatedAt, windowStart))),
        db
          .select({
            taskDate: dailyStudyTasks.taskDate,
            category: dailyStudyTasks.category,
            estimatedMinutes: dailyStudyTasks.estimatedMinutes,
            isCompleted: dailyStudyTasks.isCompleted,
          })
          .from(dailyStudyTasks)
          .where(
            and(
              eq(dailyStudyTasks.profileUid, uid),
              gte(dailyStudyTasks.taskDate, startDateKey),
              eq(dailyStudyTasks.isCompleted, true)
            )
          ),
      ]);

    const goalConfig = goalConfigRows[0];
    const goalType: DailyStudyGoalType =
      goalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
    const dailyGoalMinutes = Math.max(
      15,
      goalConfig?.dailyGoalTargetMinutes ?? profileRows[0]?.dailyGoalMinutes ?? 90
    );
    const dailyGoalExercises = Math.max(1, goalConfig?.dailyGoalTargetExercises ?? 5);

    const buckets = new Map<string, { minutes: number; exercises: number }>();
    const orderedDates: { dateKey: string; shortLabel: string }[] = [];

    for (let i = 0; i < safeDays; i++) {
      const dt = new Date(windowStart.getTime() + i * 24 * 60 * 60 * 1000);
      const dateKey = dt.toISOString().slice(0, 10);
      buckets.set(dateKey, { minutes: 0, exercises: 0 });
      orderedDates.push({ dateKey, shortLabel: formatUtcShortDate(dt) });
    }

    for (const att of periodAttempts) {
      const dateKey = att.completedAt.toISOString().slice(0, 10);
      const bucket = buckets.get(dateKey);
      if (!bucket) continue;
      bucket.minutes += Math.max(1, Math.round((att.durationSeconds || 60) / 60));
      bucket.exercises += 1;
    }

    for (const row of periodProgress) {
      if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;
      const mins = Math.max(0, row.studyMinutes || 0);
      if (mins <= 0) continue;
      if (
        row.lessonId === null &&
        row.examId === null &&
        !row.weakTopicTag.startsWith(STUDY_SESSION_PREFIX)
      ) {
        continue;
      }
      const dateKey = row.updatedAt.toISOString().slice(0, 10);
      const bucket = buckets.get(dateKey);
      if (!bucket) continue;
      bucket.minutes += mins;
    }

    for (const task of periodTasks) {
      if (!task.isCompleted) continue;
      const bucket = buckets.get(task.taskDate);
      if (!bucket) continue;
      bucket.minutes += Math.max(1, task.estimatedMinutes || 15);
      if (task.category === 'EXERCISE') {
        bucket.exercises += 1;
      }
    }

    let totalCompletionRate = 0;
    let daysGoalMet = 0;
    let activeDaysCount = 0;
    let bestStreakInPeriod = 0;
    let runningStreak = 0;
    let totalMinutesLogged = 0;
    let totalExercisesCompleted = 0;

    const points: DailyStudyGoalTrendPoint[] = orderedDates.map(({ dateKey, shortLabel }) => {
      const bucket = buckets.get(dateKey) ?? { minutes: 0, exercises: 0 };
      const rawCompletionRate =
        goalType === 'EXERCISES'
          ? Math.round((bucket.exercises / dailyGoalExercises) * 100)
          : Math.round((bucket.minutes / dailyGoalMinutes) * 100);
      const completionRate = Math.min(100, rawCompletionRate);
      const goalReached =
        goalType === 'EXERCISES'
          ? bucket.exercises >= dailyGoalExercises
          : bucket.minutes >= dailyGoalMinutes;

      totalCompletionRate += completionRate;
      totalMinutesLogged += bucket.minutes;
      totalExercisesCompleted += bucket.exercises;

      if (bucket.minutes > 0 || bucket.exercises > 0) {
        activeDaysCount += 1;
      }

      if (goalReached) {
        daysGoalMet += 1;
        runningStreak += 1;
        if (runningStreak > bestStreakInPeriod) {
          bestStreakInPeriod = runningStreak;
        }
      } else {
        runningStreak = 0;
      }

      return {
        dateKey,
        shortLabel,
        minutesLogged: bucket.minutes,
        exercisesCompleted: bucket.exercises,
        completionRate,
        rawCompletionRate,
        goalReached,
      };
    });

    const recent7 = points.slice(-7);
    const previous7 = points.slice(-14, -7);
    const recent7AvgRate =
      recent7.length > 0
        ? Math.round(recent7.reduce((sum, p) => sum + p.completionRate, 0) / recent7.length)
        : 0;
    const previous7AvgRate =
      previous7.length > 0
        ? Math.round(previous7.reduce((sum, p) => sum + p.completionRate, 0) / previous7.length)
        : 0;

    return {
      goalType,
      dailyGoalMinutes,
      dailyGoalExercises,
      daysCount: safeDays,
      points,
      summary: {
        averageCompletionRate:
          points.length > 0 ? Math.round(totalCompletionRate / points.length) : 0,
        daysGoalMet,
        activeDaysCount,
        bestStreakInPeriod,
        totalMinutesLogged,
        totalExercisesCompleted,
        recent7AvgRate,
        previous7AvgRate,
        trendDeltaPercent: recent7AvgRate - previous7AvgRate,
      },
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Database error in getDailyStudyGoalTrends:', error);
    throw new Error('Unable to load 30-day daily study goal trends.', { cause: error });
  }
}

export async function logDailyStudySession(params: {
  uid: string;
  durationMinutes: number;
  label: string;
}): Promise<DailyStudyGoalSnapshot> {
  try {
    const safeMinutes = Math.max(1, Math.min(240, Math.round(params.durationMinutes)));
    const safeLabel = params.label.trim().slice(0, 120) || 'Focused Study Session';

    await db.insert(studentProgress).values({
      profileUid: params.uid,
      subjectId: null,
      lessonId: null,
      examId: null,
      masteryPercent: 100,
      studyMinutes: safeMinutes,
      status: 'COMPLETED',
      weakTopicTag: `${STUDY_SESSION_PREFIX}${safeLabel}`,
      lastAccessedAt: new Date(),
      updatedAt: new Date(),
    });

    return await getDailyStudyGoalSnapshot(params.uid);
  } catch (error) {
    console.error('Database error in logDailyStudySession:', error);
    throw new Error('Unable to save study session.', { cause: error });
  }
}

export async function getStudentDashboardData(account: HydratedUserAccount) {
  try {
    const uid = account.uid;
    const levelCode = account.studentProfile.educationLevel;

    const [
      [favCountRow],
      [convCountRow],
      [examTotalRow],
      progressRows,
      attemptRows,
      levelRowList,
      subjectRows,
    ] = await Promise.all([
      db.select({ total: count() }).from(favorites).where(eq(favorites.profileUid, uid)),
      db.select({ total: count() }).from(aiConversations).where(eq(aiConversations.profileUid, uid)),
      db
        .select({ total: count() })
        .from(exams)
        .where(eq(exams.publicationStatus, 'PUBLISHED')),
      db
        .select()
        .from(studentProgress)
        .where(eq(studentProgress.profileUid, uid))
        .orderBy(desc(studentProgress.lastAccessedAt)),
      db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.profileUid, uid))
        .orderBy(desc(quizAttempts.completedAt))
        .limit(10),
      db
        .select()
        .from(educationLevels)
        .where(eq(educationLevels.code, levelCode))
        .limit(1),
      db.select().from(subjects).orderBy(desc(subjects.coefficient)).limit(6),
    ]);

    const levelId = levelRowList[0]?.id ?? null;

    // Recommended digital lessons tailored to the student's level
    const courseQuery = levelId
      ? db
          .select({
            course: courses,
            subjectName: subjects.name,
            subjectCoeff: subjects.coefficient,
          })
          .from(courses)
          .leftJoin(subjects, eq(courses.subjectId, subjects.id))
          .where(and(eq(courses.isPublished, true), eq(courses.levelId, levelId)))
          .orderBy(asc(courses.sortOrder))
          .limit(3)
      : db
          .select({
            course: courses,
            subjectName: subjects.name,
            subjectCoeff: subjects.coefficient,
          })
          .from(courses)
          .leftJoin(subjects, eq(courses.subjectId, subjects.id))
          .where(eq(courses.isPublished, true))
          .orderBy(asc(courses.sortOrder))
          .limit(3);

    let recommendedCourses = await courseQuery;
    if (recommendedCourses.length === 0) {
      recommendedCourses = await db
        .select({
          course: courses,
          subjectName: subjects.name,
          subjectCoeff: subjects.coefficient,
        })
        .from(courses)
        .leftJoin(subjects, eq(courses.subjectId, subjects.id))
        .where(eq(courses.isPublished, true))
        .orderBy(asc(courses.sortOrder))
        .limit(3);
    }

    const recommendedLessons = await Promise.all(
      recommendedCourses.map(async (item) => {
        const courseLessons = await db
          .select()
          .from(lessons)
          .where(and(eq(lessons.courseId, item.course.id), eq(lessons.isPublished, true)))
          .orderBy(asc(lessons.sortOrder));

        const completedCount = courseLessons.filter((l) =>
          progressRows.some(
            (p) => p.lessonId === l.id && (p.status === 'COMPLETED' || p.status === 'MASTERED')
          )
        ).length;

        const progressPct =
          courseLessons.length > 0
            ? Math.round((completedCount / courseLessons.length) * 100)
            : 0;

        const nextLesson = courseLessons[completedCount] ?? courseLessons[0] ?? null;

        return {
          courseId: item.course.id,
          slug: item.course.slug,
          title: item.course.title,
          arabicTitle: item.course.arabicTitle,
          description: item.course.description,
          subjectName: item.subjectName ?? 'Programme National',
          coefficient: item.subjectCoeff ?? 4,
          estimatedMinutes: item.course.estimatedMinutes,
          lessonsCount: courseLessons.length,
          completedCount,
          progressPercent: progressPct,
          nextLessonTitle: nextLesson?.title ?? item.course.title,
          sampleFormula:
            Array.isArray(nextLesson?.keyFormulasJson) && nextLesson.keyFormulasJson.length > 0
              ? nextLesson.keyFormulasJson[0]
              : '',
        };
      })
    );

    // Recently viewed exams from student_progress, or latest exams for their level
    const recentExamProg = await db
      .select({
        exam: exams,
        status: studentProgress.status,
        masteryPercent: studentProgress.masteryPercent,
        lastAccessedAt: studentProgress.lastAccessedAt,
        subjectName: subjects.name,
      })
      .from(studentProgress)
      .innerJoin(exams, eq(studentProgress.examId, exams.id))
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .where(and(eq(studentProgress.profileUid, uid), isNotNull(studentProgress.examId)))
      .orderBy(desc(studentProgress.lastAccessedAt))
      .limit(4);

    let recentlyViewedExams = recentExamProg.map((r) => ({
      id: r.exam.id,
      slug: r.exam.slug,
      title: r.exam.title,
      program: r.exam.program,
      year: r.exam.year,
      subjectName: r.subjectName ?? 'Matière',
      status: r.status,
      masteryPercent: r.masteryPercent,
      isHistory: true,
    }));

    if (recentlyViewedExams.length === 0) {
      const suggestedExams = await db
        .select({
          exam: exams,
          subjectName: subjects.name,
        })
        .from(exams)
        .leftJoin(subjects, eq(exams.subjectId, subjects.id))
        .where(and(eq(exams.publicationStatus, 'PUBLISHED'), eq(exams.program, levelCode)))
        .orderBy(desc(exams.year))
        .limit(3);

      recentlyViewedExams = suggestedExams.map((r) => ({
        id: r.exam.id,
        slug: r.exam.slug,
        title: r.exam.title,
        program: r.exam.program,
        year: r.exam.year,
        subjectName: r.subjectName ?? 'Matière',
        status: 'SUGGESTED',
        masteryPercent: 0,
        isHistory: false,
      }));
    }

    const totalStudyMinutes = progressRows.reduce((sum, p) => sum + (p.studyMinutes || 0), 0);
    const examsMasteredCount = progressRows.filter(
      (p) => p.examId !== null && p.status === 'MASTERED'
    ).length;
    const examsViewedCount = progressRows.filter((p) => p.examId !== null).length;
    const avgAccuracy =
      attemptRows.length > 0
        ? Math.round(
            attemptRows.reduce((acc, a) => acc + a.accuracyPercent, 0) / attemptRows.length
          )
        : 0;

    // Subject mastery rows
    const subjectMastery = subjectRows.map((subj) => {
      const related = progressRows.filter((p) => p.subjectId === subj.id);
      const pct =
        related.length > 0
          ? Math.round(related.reduce((s, r) => s + r.masteryPercent, 0) / related.length)
          : 0;
      return {
        subjectId: subj.id,
        name: subj.name,
        arabicName: subj.arabicName,
        coefficient: subj.coefficient,
        masteryPercent: pct,
        colorToken: subj.colorToken,
      };
    });

    // Upcoming national/university exam schedule tailored to level
    const upcomingExams =
      levelCode === 'BEM'
        ? [
            { title: 'BEM Blanc Régional (4AM)', dateLabel: 'Mai 2026', daysLeft: 42, badge: 'BEM' },
            { title: 'Session Officielle BEM (ONEC)', dateLabel: 'Juin 2026', daysLeft: 76, badge: 'ONEC' },
          ]
        : levelCode === 'UNIVERSITY'
          ? [
              { title: 'Contrôles Continus & TP S1', dateLabel: 'Décembre 2026', daysLeft: 18, badge: 'LMD S1' },
              { title: 'Examens Finaux Semestre 1', dateLabel: 'Janvier 2027', daysLeft: 45, badge: 'LMD' },
            ]
          : [
              { title: 'BAC Blanc National (Wilaya)', dateLabel: 'Mai 2026', daysLeft: 48, badge: '3AS' },
              { title: 'Baccalauréat Officiel (ONEC)', dateLabel: 'Juin 2026', daysLeft: 84, badge: 'ONEC' },
            ];

    const masteredExamIdSet = new Set(
      progressRows
        .filter((p) => p.examId !== null && p.status === 'MASTERED')
        .map((p) => p.examId as number)
    );

    const savedExamRows = await db
      .select({
        exam: exams,
        subjectName: subjects.name,
        savedAt: favorites.createdAt,
      })
      .from(favorites)
      .innerJoin(exams, eq(favorites.itemId, exams.id))
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .where(
        and(
          eq(favorites.profileUid, uid),
          eq(favorites.itemType, 'SAVED_EXAM'),
          eq(exams.publicationStatus, 'PUBLISHED')
        )
      )
      .orderBy(desc(favorites.createdAt))
      .limit(8);

    const savedForLaterExams = savedExamRows.map((r) => ({
      id: r.exam.id,
      slug: r.exam.slug,
      title: r.exam.title,
      arabicTitle: r.exam.arabicTitle,
      program: r.exam.program,
      year: r.exam.year,
      subjectName: r.subjectName ?? 'Matière',
      coeff: r.exam.coeff,
      durationMinutes: r.exam.durationMinutes,
      verificationStatus: r.exam.verificationStatus,
      isMastered: masteredExamIdSet.has(r.exam.id),
      savedAt: r.savedAt.toISOString(),
    }));

    const dailyGoalProgress = await getDailyStudyGoalSnapshot(
      uid,
      account.studentProfile.dailyGoalMinutes
    );

    return {
      stats: {
        studyStreakDays: account.studentProfile.studyStreakDays,
        dailyGoalMinutes: dailyGoalProgress.dailyGoalMinutes,
        studyMinutesLogged: dailyGoalProgress.loggedMinutesToday,
        totalStudyMinutesAllTime: totalStudyMinutes,
        examsPublishedTotal: Number(examTotalRow?.total ?? 0),
        examsViewedCount,
        examsMasteredCount,
        favoritesCount: Number(favCountRow?.total ?? 0),
        aiConversationsCount: Number(convCountRow?.total ?? 0),
        quizAttemptsCount: attemptRows.length,
        avgAccuracyPercent: avgAccuracy,
      },
      dailyGoalProgress,
      recommendedLessons,
      recentlyViewedExams,
      savedForLaterExams,
      subjectMastery,
      upcomingExams,
    };
  } catch (error) {
    console.error('Database error in getStudentDashboardData:', error);
    throw new Error('Unable to load student dashboard metrics.', { cause: error });
  }
}
