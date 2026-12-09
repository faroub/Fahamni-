import { and, asc, count, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  aiConversations,
  courses,
  dailyGoalMilestones,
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
import {
  DAILY_GOAL_CONFIG_TAG,
  DailyGoalScheduleEntry,
  DailyGoalTargetDefinition,
  MANUAL_EXERCISE_TAG_PREFIX,
  STUDY_SESSION_TAG_PREFIX,
  VERIFIED_GRADED_ATTEMPT_TYPES,
  addUtcDays,
  aggregateActivitiesByUtcDate,
  computeSubjectMasteryAndGrade,
  findPendingDailyGoalChange,
  getAccurateStreaksForUser,
  getInclusiveUtcWindowStart,
  getUtcDateKey,
  getUtcDayStart,
  loadDailyGoalSchedulesForUser,
  loadUnifiedStudyActivitiesForUser,
  recordLearningActivityEventInTx,
  resolveEffectiveDailyGoalForDate,
} from '../services/learningAnalyticsService.ts';

export type DailyStudyTaskCategory = 'EXERCISE' | 'LESSON' | 'STUDY_SESSION' | 'EXAM_REVIEW';
export type DailyStudyGoalType = 'TIME' | 'EXERCISES';
export { DAILY_GOAL_CONFIG_TAG };
export const MANUAL_EXERCISE_PREFIX = MANUAL_EXERCISE_TAG_PREFIX;

export interface DailyStudyTaskItem {
  id: number;
  title: string;
  category: DailyStudyTaskCategory;
  estimatedMinutes: number;
  creditedMinutes: number;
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
  pendingGoalChange?: DailyGoalScheduleEntry | null;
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

export function getTodayUtcDateKey(now: Date = new Date()): string {
  return getUtcDateKey(now);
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
  dailyGoalMinutesOverride?: number,
  nowOverride?: Date
): Promise<DailyStudyGoalSnapshot> {
  try {
    const now = nowOverride ?? new Date();
    const startOfToday = getUtcDayStart(now);
    const endOfToday = new Date(addUtcDays(startOfToday, 1).getTime() - 1);
    const todayDateKey = getUtcDateKey(now);

    const [profileRows, goalConfigRows, goalSchedules, todayUnifiedActivities, existingTasks] =
      await Promise.all([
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
        loadDailyGoalSchedulesForUser(uid),
        loadUnifiedStudyActivitiesForUser(uid, {
          sinceDate: startOfToday,
          untilDate: endOfToday,
        }),
        db
          .select()
          .from(dailyStudyTasks)
          .where(
            and(eq(dailyStudyTasks.profileUid, uid), eq(dailyStudyTasks.taskDate, todayDateKey))
          )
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
            creditedMinutes: 0,
            creditedExerciseDelta: 0,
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
    const fallbackGoal: DailyGoalTargetDefinition = {
      goalType: goalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
      targetMinutes: Math.max(
        15,
        goalConfig?.dailyGoalTargetMinutes ??
          dailyGoalMinutesOverride ??
          profileRows[0]?.dailyGoalMinutes ??
          90
      ),
      targetExercises: Math.max(1, goalConfig?.dailyGoalTargetExercises ?? 5),
    };
    const effectiveToday = resolveEffectiveDailyGoalForDate(
      goalSchedules,
      todayDateKey,
      fallbackGoal
    );
    const pendingGoalChange = findPendingDailyGoalChange(
      goalSchedules,
      todayDateKey,
      effectiveToday
    );
    const goalType: DailyStudyGoalType = effectiveToday.goalType;
    const dailyGoalMinutes = effectiveToday.targetMinutes;
    const dailyGoalExercises = effectiveToday.targetExercises;

    const taskCategoryById = new Map<string, DailyStudyTaskCategory>();
    const tasksToday: DailyStudyTaskItem[] = taskRows.map((t) => {
      const category: DailyStudyTaskCategory =
        t.category === 'EXERCISE' ||
        t.category === 'LESSON' ||
        t.category === 'EXAM_REVIEW' ||
        t.category === 'STUDY_SESSION'
          ? t.category
          : 'STUDY_SESSION';
      taskCategoryById.set(String(t.id), category);
      return {
        id: t.id,
        title: t.title,
        category,
        estimatedMinutes: t.estimatedMinutes,
        creditedMinutes: t.creditedMinutes ?? 0,
        isCompleted: t.isCompleted,
        completedAt: t.completedAt ? t.completedAt.toISOString() : null,
      };
    });

    let exercisesMinutes = 0;
    let exercisesCount = 0;
    let lessonsMinutes = 0;
    let lessonsCount = 0;
    let sessionsMinutes = 0;
    let sessionsCount = 0;
    let completedTaskMinutes = 0;

    const activities: DailyStudyActivityItem[] = [];

    for (const act of todayUnifiedActivities) {
      if (act.activityDateUtc !== todayDateKey) continue;
      const mins = act.durationMinutes;

      if (act.activityType === 'EXERCISE_ATTEMPT' || act.activityType === 'MOCK_EXAM') {
        exercisesMinutes += mins;
        exercisesCount += act.exerciseCountDelta;
        activities.push({
          id: `attempt-${act.sourceId}`,
          type: act.activityType === 'MOCK_EXAM' ? 'MOCK_EXAM' : 'EXERCISE',
          label:
            act.activityType === 'MOCK_EXAM'
              ? `Timed Mock · ${act.label || 'BAC'}`
              : `Exercise · ${act.label || 'Pratique'}`,
          minutes: mins,
          completedAt: act.occurredAt.toISOString(),
        });
      } else if (act.activityType === 'MANUAL_EXERCISE') {
        exercisesMinutes += mins;
        exercisesCount += act.exerciseCountDelta;
        activities.push({
          id: `manual-ex-${act.sourceId}`,
          type: 'EXERCISE',
          label: `Exercise · ${act.label || 'Practice Exercise'}`,
          minutes: mins,
          completedAt: act.occurredAt.toISOString(),
        });
      } else if (act.activityType === 'LESSON_STUDY') {
        lessonsMinutes += mins;
        lessonsCount += 1;
        activities.push({
          id: `lesson-${act.sourceId}-${act.occurredAt.getTime()}`,
          type: 'LESSON',
          label: act.label ? `Lesson · ${act.label}` : 'Digital Lesson',
          minutes: mins,
          completedAt: act.occurredAt.toISOString(),
        });
      } else if (act.activityType === 'DAILY_TASK') {
        completedTaskMinutes += mins;
        const cat = taskCategoryById.get(act.sourceId) ?? 'STUDY_SESSION';
        if (cat === 'EXERCISE' || act.exerciseCountDelta === 1) {
          exercisesMinutes += mins;
          exercisesCount += 1;
        } else if (cat === 'LESSON') {
          lessonsMinutes += mins;
          lessonsCount += 1;
        } else {
          sessionsMinutes += mins;
          sessionsCount += 1;
        }
        activities.push({
          id: `task-${act.sourceId}`,
          type: cat === 'EXERCISE' ? 'EXERCISE' : cat === 'LESSON' ? 'LESSON' : 'STUDY_SESSION',
          label: `Task · ${act.label}`,
          minutes: mins,
          completedAt: act.occurredAt.toISOString(),
        });
      } else {
        sessionsMinutes += mins;
        sessionsCount += 1;
        activities.push({
          id: `session-${act.sourceId}-${act.occurredAt.getTime()}`,
          type: 'STUDY_SESSION',
          label:
            act.activityType === 'EXAM_REVIEW'
              ? `Exam Review · ${act.label || 'Official Exam'}`
              : act.label || 'Focused Study Session',
          minutes: mins,
          completedAt: act.occurredAt.toISOString(),
        });
      }
    }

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
      pendingGoalChange,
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
      updatedAt: now.toISOString(),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getDailyStudyGoalSnapshot', error });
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
  days = 30,
  nowOverride?: Date
): Promise<DailyStudyGoalTrendsPayload> {
  try {
    const now = nowOverride ?? new Date();
    const safeDays = Math.max(7, Math.min(90, Math.round(days)));
    const windowStart = getInclusiveUtcWindowStart(safeDays, now);
    const endOfToday = new Date(addUtcDays(getUtcDayStart(now), 1).getTime() - 1);

    const [profileRows, goalConfigRows, goalSchedules, unifiedActivities, milestones] =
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
        loadDailyGoalSchedulesForUser(uid),
        loadUnifiedStudyActivitiesForUser(uid, {
          sinceDate: windowStart,
          untilDate: endOfToday,
        }),
        db
          .select({
            milestoneDateUtc: dailyGoalMilestones.milestoneDateUtc,
          })
          .from(dailyGoalMilestones)
          .where(eq(dailyGoalMilestones.profileUid, uid)),
      ]);

    const todayDateKey = getUtcDateKey(now);
    const goalConfig = goalConfigRows[0];
    const fallbackGoal: DailyGoalTargetDefinition = {
      goalType: goalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
      targetMinutes: Math.max(
        15,
        goalConfig?.dailyGoalTargetMinutes ?? profileRows[0]?.dailyGoalMinutes ?? 90
      ),
      targetExercises: Math.max(1, goalConfig?.dailyGoalTargetExercises ?? 5),
    };
    const effectiveToday = resolveEffectiveDailyGoalForDate(
      goalSchedules,
      todayDateKey,
      fallbackGoal
    );
    const goalType: DailyStudyGoalType = effectiveToday.goalType;
    const dailyGoalMinutes = effectiveToday.targetMinutes;
    const dailyGoalExercises = effectiveToday.targetExercises;

    const milestoneDateSet = new Set(milestones.map((m) => m.milestoneDateUtc));
    const dailyBuckets = aggregateActivitiesByUtcDate(unifiedActivities);

    const orderedDates: { dateKey: string; shortLabel: string }[] = [];
    for (let i = 0; i < safeDays; i++) {
      const dt = addUtcDays(windowStart, i);
      orderedDates.push({ dateKey: getUtcDateKey(dt), shortLabel: formatUtcShortDate(dt) });
    }

    let totalCompletionRate = 0;
    let daysGoalMet = 0;
    let activeDaysCount = 0;
    let bestStreakInPeriod = 0;
    let runningStreak = 0;
    let totalMinutesLogged = 0;
    let totalExercisesCompleted = 0;

    const points: DailyStudyGoalTrendPoint[] = orderedDates.map(({ dateKey, shortLabel }) => {
      const bucket = dailyBuckets.get(dateKey);
      const minutes = bucket?.actualMinutes ?? 0;
      const exercises = bucket?.exercisesCompleted ?? 0;
      const dayGoal = resolveEffectiveDailyGoalForDate(goalSchedules, dateKey, fallbackGoal);

      const rawCompletionRate =
        dayGoal.goalType === 'EXERCISES'
          ? Math.round((exercises / Math.max(1, dayGoal.targetExercises)) * 100)
          : Math.round((minutes / Math.max(1, dayGoal.targetMinutes)) * 100);
      const completionRate = Math.min(100, rawCompletionRate);
      const goalReached =
        milestoneDateSet.has(dateKey) ||
        (dayGoal.goalType === 'EXERCISES'
          ? exercises >= dayGoal.targetExercises
          : minutes >= dayGoal.targetMinutes);

      totalCompletionRate += completionRate;
      totalMinutesLogged += minutes;
      totalExercisesCompleted += exercises;

      if (minutes > 0 || exercises > 0) {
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
        minutesLogged: minutes,
        exercisesCompleted: exercises,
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
      generatedAt: now.toISOString(),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getDailyStudyGoalTrends', error });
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
    const now = new Date();

    await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(studentProgress)
        .values({
          profileUid: params.uid,
          subjectId: null,
          lessonId: null,
          examId: null,
          masteryPercent: 0,
          studyMinutes: safeMinutes,
          status: 'COMPLETED',
          weakTopicTag: `${STUDY_SESSION_TAG_PREFIX}${safeLabel}`,
          lastAccessedAt: now,
          updatedAt: now,
        })
        .returning({ id: studentProgress.id });

      if (inserted?.id) {
        await recordLearningActivityEventInTx(tx, {
          profileUid: params.uid,
          activityType: 'STUDY_SESSION',
          sourceTable: 'student_progress',
          sourceId: inserted.id,
          durationMinutes: safeMinutes,
          exerciseCountDelta: 0,
          label: safeLabel,
          idempotencyKey: `progress:${inserted.id}`,
          occurredAt: now,
        });
      }
    });

    return await getDailyStudyGoalSnapshot(params.uid);
  } catch (error) {
    logger.error('db_error', { operation: 'logDailyStudySession', error });
    throw new Error('Unable to save study session.', { cause: error });
  }
}

export async function getStudentDashboardData(
  account: HydratedUserAccount,
  nowOverride?: Date
) {
  try {
    const now = nowOverride ?? new Date();
    const uid = account.uid;
    const levelCode = account.studentProfile.educationLevel;

    const [
      [favCountRow],
      [convCountRow],
      [examTotalRow],
      progressRows,
      allAttemptRows,
      levelRowList,
      allSubjects,
      publishedExamRows,
      publishedLessonRows,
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
        .where(
          and(
            eq(quizAttempts.profileUid, uid),
            inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES])
          )
        )
        .orderBy(desc(quizAttempts.completedAt)),
      db
        .select()
        .from(educationLevels)
        .where(eq(educationLevels.code, levelCode))
        .limit(1),
      db
        .select({
          id: subjects.id,
          code: subjects.code,
          name: subjects.name,
          arabicName: subjects.arabicName,
          coefficient: subjects.coefficient,
          colorToken: subjects.colorToken,
        })
        .from(subjects)
        .orderBy(desc(subjects.coefficient), asc(subjects.id)),
      db
        .select({ id: exams.id })
        .from(exams)
        .where(eq(exams.publicationStatus, 'PUBLISHED')),
      db
        .select({ id: lessons.id, subjectId: courses.subjectId })
        .from(lessons)
        .innerJoin(courses, eq(lessons.courseId, courses.id))
        .where(and(eq(lessons.isPublished, true), eq(courses.isPublished, true))),
    ]);

    const publishedExamIds = new Set(publishedExamRows.map((e) => e.id));
    const publishedLessonMap = new Map(publishedLessonRows.map((l) => [l.id, l.subjectId]));
    const levelId = levelRowList[0]?.id ?? null;

    // Single source of truth activities & streaks
    const [allTimeActivities, dailyGoalProgress] = await Promise.all([
      loadUnifiedStudyActivitiesForUser(uid, { untilDate: now, subjectList: allSubjects }),
      getDailyStudyGoalSnapshot(uid, account.studentProfile.dailyGoalMinutes, now),
    ]);

    const streaks = await getAccurateStreaksForUser(uid, {
      goalType: dailyGoalProgress.goalType,
      targetMinutes: dailyGoalProgress.dailyGoalMinutes,
      targetExercises: dailyGoalProgress.dailyGoalExercises,
      now,
      preloadedActivities: allTimeActivities,
    });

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

    // Recently viewed published exams from student_progress, or latest exams for their level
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
      .where(
        and(
          eq(studentProgress.profileUid, uid),
          isNotNull(studentProgress.examId),
          eq(exams.publicationStatus, 'PUBLISHED')
        )
      )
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

    // Deduplicated all-time study minutes from single source of truth
    const totalStudyMinutes = allTimeActivities.reduce((sum, a) => sum + a.durationMinutes, 0);
    const examsMasteredCount = progressRows.filter(
      (p) => p.examId !== null && publishedExamIds.has(p.examId) && p.status === 'MASTERED'
    ).length;
    const examsViewedCount = progressRows.filter(
      (p) => p.examId !== null && publishedExamIds.has(p.examId)
    ).length;

    const totalPublishedLessonsBySubject = new Map<number, number>();
    for (const l of publishedLessonRows) {
      if (l.subjectId !== null) {
        totalPublishedLessonsBySubject.set(
          l.subjectId,
          (totalPublishedLessonsBySubject.get(l.subjectId) ?? 0) + 1
        );
      }
    }
    const completedLessonIdsBySubject = new Map<number, number>();
    for (const p of progressRows) {
      if (
        p.lessonId !== null &&
        publishedLessonMap.has(p.lessonId) &&
        (p.status === 'COMPLETED' || p.status === 'MASTERED')
      ) {
        const subId = p.subjectId ?? publishedLessonMap.get(p.lessonId) ?? null;
        if (subId !== null) {
          completedLessonIdsBySubject.set(subId, (completedLessonIdsBySubject.get(subId) ?? 0) + 1);
        }
      }
    }

    // Consistent point-weighted subject mastery & overall accuracy matching ProgressAnalyticsView
    const { subjectPerformance: computedSubjects, gradeSummary } = computeSubjectMasteryAndGrade({
      subjectsList: allSubjects,
      verifiedAttempts: allAttemptRows,
      activities: allTimeActivities,
      completedLessonIdsBySubject,
      totalPublishedLessonsBySubject,
      masteredPublishedExamsCount: examsMasteredCount,
    });

    const subjectMastery = computedSubjects.slice(0, 6).map((s) => ({
      subjectId: s.id,
      name: s.name,
      arabicName: s.arabicName,
      coefficient: s.coeff,
      masteryPercent: s.masteryPercent,
      colorToken: s.colorToken,
    }));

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
        .filter((p) => p.examId !== null && publishedExamIds.has(p.examId) && p.status === 'MASTERED')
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

    return {
      stats: {
        studyStreakDays: streaks.currentStreakDays,
        longestStreakDays: streaks.longestStreakDays,
        dailyGoalMinutes: dailyGoalProgress.dailyGoalMinutes,
        studyMinutesLogged: dailyGoalProgress.loggedMinutesToday,
        totalStudyMinutesAllTime: totalStudyMinutes,
        examsPublishedTotal: Number(examTotalRow?.total ?? 0),
        examsViewedCount,
        examsMasteredCount,
        favoritesCount: Number(favCountRow?.total ?? 0),
        aiConversationsCount: Number(convCountRow?.total ?? 0),
        quizAttemptsCount: allAttemptRows.length,
        avgAccuracyPercent: gradeSummary.overallAccuracyPercent,
      },
      dailyGoalProgress,
      recommendedLessons,
      recentlyViewedExams,
      savedForLaterExams,
      subjectMastery,
      upcomingExams,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getStudentDashboardData', error });
    throw new Error('Unable to load student dashboard metrics.', { cause: error });
  }
}
