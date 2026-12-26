import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import {
  dailyGoalSchedules,
  dailyStudyTasks,
  learningActivityEvents,
  studentProfiles,
} from '../../../../src/db/schema.d1.ts';
import type { DailyStudyGoalSnapshot } from '../../../../src/db/dashboard.ts';

const ACTIVITY_MINUTES_TYPES = ['STUDY_SESSION', 'LESSON_PROGRESS', 'MANUAL_EXERCISE', 'EXAM_REVIEW', 'DAILY_TASK'];

/**
 * D1-native daily-goal snapshot. Computes metrics from persisted rows only
 * (no browser-supplied values) and keeps activity sources disjoint: manual
 * activity rows plus completed-task credits.
 */
export async function getDailyStudyGoalSnapshotD1(
  db: any,
  uid: string,
  now: Date = new Date()
): Promise<DailyStudyGoalSnapshot & { streakDays: number }> {
  const today = now.toISOString().slice(0, 10);

  const [profile] = await db
    .select({ dailyGoalMinutes: studentProfiles.dailyGoalMinutes, educationLevel: studentProfiles.educationLevel })
    .from(studentProfiles)
    .where(eq(studentProfiles.profileUid, uid))
    .limit(1);

  const [schedule] = await db
    .select()
    .from(dailyGoalSchedules)
    .where(and(eq(dailyGoalSchedules.profileUid, uid), sql`${dailyGoalSchedules.effectiveFromDateUtc} <= ${today}`))
    .orderBy(desc(dailyGoalSchedules.effectiveFromDateUtc))
    .limit(1);

  const goalType = schedule?.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
  const dailyGoalMinutes = Math.max(15, schedule?.targetMinutes ?? profile?.dailyGoalMinutes ?? 90);
  const dailyGoalExercises = Math.max(1, schedule?.targetExercises ?? 5);

  const activities = await db
    .select({
      durationMinutes: learningActivityEvents.durationMinutes,
      exerciseCountDelta: learningActivityEvents.exerciseCountDelta,
      activityType: learningActivityEvents.activityType,
      label: learningActivityEvents.label,
      occurredAt: learningActivityEvents.occurredAt,
    })
    .from(learningActivityEvents)
    .where(
      and(
        eq(learningActivityEvents.profileUid, uid),
        eq(learningActivityEvents.activityDateUtc, today)
      )
    )
    .orderBy(desc(learningActivityEvents.occurredAt));

  const tasks = await db
    .select()
    .from(dailyStudyTasks)
    .where(and(eq(dailyStudyTasks.profileUid, uid), eq(dailyStudyTasks.taskDate, today)))
    .orderBy(asc(dailyStudyTasks.sortOrder), asc(dailyStudyTasks.id));

  const breakdown = {
    exercisesMinutes: 0,
    exercisesCount: 0,
    lessonsMinutes: 0,
    lessonsCount: 0,
    sessionsMinutes: 0,
    sessionsCount: 0,
  };
  let activityMinutes = 0;
  let exerciseDelta = 0;
  for (const a of activities) {
    activityMinutes += Number(a.durationMinutes ?? 0);
    exerciseDelta += Number(a.exerciseCountDelta ?? 0);
    if (a.activityType === 'MANUAL_EXERCISE' || a.activityType === 'EXAM_REVIEW') {
      breakdown.exercisesMinutes += Number(a.durationMinutes ?? 0);
      breakdown.exercisesCount += Number(a.exerciseCountDelta ?? 0);
    } else if (a.activityType === 'LESSON_PROGRESS') {
      breakdown.lessonsMinutes += Number(a.durationMinutes ?? 0);
      breakdown.lessonsCount += 1;
    } else {
      breakdown.sessionsMinutes += Number(a.durationMinutes ?? 0);
      breakdown.sessionsCount += 1;
    }
  }

  const completedTasks = tasks.filter((t: any) => t.isCompleted);
  const taskMinutes = completedTasks.reduce((sum: number, t: any) => sum + Number(t.creditedMinutes ?? 0), 0);
  const taskExerciseDelta = completedTasks.reduce((sum: number, t: any) => sum + Number(t.creditedExerciseDelta ?? 0), 0);

  const loggedMinutesToday = activityMinutes + taskMinutes;
  const completedExercisesToday = exerciseDelta + taskExerciseDelta;

  const progressPercent =
    goalType === 'EXERCISES'
      ? dailyGoalExercises > 0
        ? Math.min(100, Math.round((completedExercisesToday / dailyGoalExercises) * 100))
        : 0
      : dailyGoalMinutes > 0
        ? Math.min(100, Math.round((loggedMinutesToday / dailyGoalMinutes) * 100))
        : 0;

  const goalReached =
    goalType === 'EXERCISES'
      ? completedExercisesToday >= dailyGoalExercises
      : loggedMinutesToday >= dailyGoalMinutes;

  // Streak from distinct activity dates (bounded to 90 days) computed in JS.
  const dateRows = await db
    .select({ d: sql<string>`distinct ${learningActivityEvents.activityDateUtc}` })
    .from(learningActivityEvents)
    .where(and(eq(learningActivityEvents.profileUid, uid), sql`${learningActivityEvents.activityDateUtc} >= ${todayOffset(now, -90)}`))
    .orderBy(desc(learningActivityEvents.activityDateUtc));

  const streakDays = computeStreak(new Set(dateRows.map((r: any) => r.d)), today);

  const recentSessionsToday = activities.map((a: any) => ({
    id: 0,
    activityType: a.activityType,
    durationMinutes: Number(a.durationMinutes ?? 0),
    label: a.label ?? '',
    occurredAt: a.occurredAt,
  }));

  return {
    goalType,
    dailyGoalMinutes,
    dailyGoalExercises,
    loggedMinutesToday,
    remainingMinutes: Math.max(0, dailyGoalMinutes - loggedMinutesToday),
    completedExercisesToday,
    remainingExercises: Math.max(0, dailyGoalExercises - completedExercisesToday),
    progressPercent,
    goalReached,
    tasksToday: tasks.map((t: any) => ({
      id: t.id,
      title: t.title,
      category: t.category,
      estimatedMinutes: t.estimatedMinutes,
      creditedMinutes: t.creditedMinutes ?? 0,
      isCompleted: t.isCompleted,
      completedAt: t.completedAt ? new Date(t.completedAt).toISOString() : null,
    })),
    tasksCompletedCount: completedTasks.length,
    tasksTotalCount: tasks.length,
    completedTaskMinutes: taskMinutes,
    breakdown,
    recentSessionsToday,
    streakDays,
    updatedAt: now.toISOString(),
  };
}

function todayOffset(now: Date, days: number): string {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function computeStreak(dates: Set<string>, today: string): number {
  if (!dates.has(today)) return 0;
  let streak = 0;
  const d = new Date(today + 'T00:00:00Z');
  while (dates.has(d.toISOString().slice(0, 10))) {
    streak += 1;
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return streak;
}
