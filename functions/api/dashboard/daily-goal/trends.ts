import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../_shared.ts';
import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';
import {
  dailyGoalSchedules,
  dailyStudyTasks,
  learningActivityEvents,
  studentProfiles,
} from '../../../../src/db/schema.d1.ts';

const DEFAULT_GOAL_MINUTES = 90;
const DEFAULT_GOAL_EXERCISES = 5;

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const url = new URL(context.request.url);
    const parsedDays = Number(url.searchParams.get('days') ?? 30);
    const days = Math.max(7, Math.min(90, Number.isFinite(parsedDays) ? Math.round(parsedDays) : 30));

    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const windowStart = new Date(now);
    windowStart.setUTCDate(windowStart.getUTCDate() - (days - 1));
    const windowStartKey = windowStart.toISOString().slice(0, 10);

    const [profile] = await db
      .select({ dailyGoalMinutes: studentProfiles.dailyGoalMinutes })
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    const schedules = await db
      .select()
      .from(dailyGoalSchedules)
      .where(eq(dailyGoalSchedules.profileUid, token.uid))
      .orderBy(asc(dailyGoalSchedules.effectiveFromDateUtc));

    const goalFor = (dateKey: string) => {
      const applicable = schedules.filter((s: any) => s.effectiveFromDateUtc <= dateKey);
      const s = applicable.length ? applicable[applicable.length - 1] : null;
      return {
        goalType: s?.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
        targetMinutes: Math.max(15, s?.targetMinutes ?? profile?.dailyGoalMinutes ?? DEFAULT_GOAL_MINUTES),
        targetExercises: Math.max(1, s?.targetExercises ?? DEFAULT_GOAL_EXERCISES),
      };
    };

    const activities = await db
      .select({
        activityDateUtc: learningActivityEvents.activityDateUtc,
        durationMinutes: learningActivityEvents.durationMinutes,
        exerciseCountDelta: learningActivityEvents.exerciseCountDelta,
      })
      .from(learningActivityEvents)
      .where(and(eq(learningActivityEvents.profileUid, token.uid), gte(learningActivityEvents.activityDateUtc, windowStartKey), lte(learningActivityEvents.activityDateUtc, today)));

    const tasks = await db
      .select({ taskDate: dailyStudyTasks.taskDate, creditedMinutes: dailyStudyTasks.creditedMinutes, creditedExerciseDelta: dailyStudyTasks.creditedExerciseDelta, isCompleted: dailyStudyTasks.isCompleted })
      .from(dailyStudyTasks)
      .where(and(eq(dailyStudyTasks.profileUid, token.uid), eq(dailyStudyTasks.isCompleted, true), gte(dailyStudyTasks.taskDate, windowStartKey), lte(dailyStudyTasks.taskDate, today)));

    const byDate = new Map<string, { minutes: number; exercises: number }>();
    for (const a of activities as any[]) {
      const b = byDate.get(a.activityDateUtc) ?? { minutes: 0, exercises: 0 };
      b.minutes += Number(a.durationMinutes ?? 0);
      b.exercises += Number(a.exerciseCountDelta ?? 0);
      byDate.set(a.activityDateUtc, b);
    }
    for (const t of tasks as any[]) {
      const b = byDate.get(t.taskDate) ?? { minutes: 0, exercises: 0 };
      b.minutes += Number(t.creditedMinutes ?? 0);
      b.exercises += Number(t.creditedExerciseDelta ?? 0);
      byDate.set(t.taskDate, b);
    }

    const points: any[] = [];
    const cursor = new Date(windowStart);
    for (let i = 0; i < days; i++) {
      const dateKey = cursor.toISOString().slice(0, 10);
      const goal = goalFor(dateKey);
      const b = byDate.get(dateKey) ?? { minutes: 0, exercises: 0 };
      const raw = goal.goalType === 'EXERCISES'
        ? (b.exercises / goal.targetExercises) * 100
        : (b.minutes / goal.targetMinutes) * 100;
      const completionRate = Math.max(0, Math.min(100, Math.round(raw)));
      points.push({
        dateKey,
        shortLabel: cursor.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
        minutesLogged: b.minutes,
        exercisesCompleted: b.exercises,
        completionRate,
        rawCompletionRate: raw,
        goalReached: raw >= 100,
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    const rates = points.map((p) => p.completionRate);
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const recent7 = rates.slice(-7);
    const previous7 = rates.slice(-14, -7);
    const recent7AvgRate = avg(recent7);
    const previous7AvgRate = avg(previous7);
    const trendDeltaPercent = previous7AvgRate > 0 ? Math.round(((recent7AvgRate - previous7AvgRate) / previous7AvgRate) * 100) : 0;

    let bestStreak = 0;
    let running = 0;
    let prevReached = false;
    for (const p of points) {
      if (p.goalReached) { running += 1; bestStreak = Math.max(bestStreak, running); }
      else running = 0;
      prevReached = p.goalReached;
    }

    return jsonResponse({
      goalType: schedules.length ? (schedules[schedules.length - 1].goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME') : 'TIME',
      dailyGoalMinutes: Math.max(15, schedules.length ? schedules[schedules.length - 1].targetMinutes : profile?.dailyGoalMinutes ?? DEFAULT_GOAL_MINUTES),
      dailyGoalExercises: Math.max(1, schedules.length ? schedules[schedules.length - 1].targetExercises : DEFAULT_GOAL_EXERCISES),
      daysCount: days,
      points,
      summary: {
        averageCompletionRate: Math.round(avg(rates)),
        daysGoalMet: points.filter((p) => p.goalReached).length,
        activeDaysCount: points.filter((p) => p.minutesLogged > 0 || p.exercisesCompleted > 0).length,
        bestStreakInPeriod: bestStreak,
        totalMinutesLogged: points.reduce((s, p) => s + p.minutesLogged, 0),
        totalExercisesCompleted: points.reduce((s, p) => s + p.exercisesCompleted, 0),
        recent7AvgRate: Math.round(recent7AvgRate),
        previous7AvgRate: Math.round(previous7AvgRate),
        trendDeltaPercent,
      },
      generatedAt: now.toISOString(),
    });
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
