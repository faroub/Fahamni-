import type { Response } from 'express';
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  dailyStudyTasks,
  notifications,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
} from '../db/schema.ts';
import {
  DAILY_GOAL_CONFIG_TAG,
  DailyStudyGoalSnapshot,
  DailyStudyGoalType,
  DailyStudyTaskCategory,
  getDailyStudyGoalSnapshot,
  getTodayUtcDateKey,
} from '../db/dashboard.ts';
import { createNotification } from '../db/notifications.ts';

export type StudyGoalActivityType = 'EXERCISE' | 'STUDY_SESSION' | 'MOCK_EXAM' | 'LESSON';

export interface PersistStudyGoalProgressInput {
  uid: string;
  activityType: StudyGoalActivityType;
  durationMinutes: number;
  label: string;
  subjectName?: string;
  score?: number;
  maxScore?: number;
  /**
   * Set to true when the caller already inserted the underlying quiz_attempts or
   * student_progress row (e.g. practice grading or lesson completion) and wants
   * the service layer to finalize goal tracking, streak updates, notifications,
   * and real-time SSE broadcasting.
   */
  skipRecordInsert?: boolean;
}

export interface PersistStudyGoalProgressResult {
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
  persistedRecordId: number | null;
}

const STUDY_SESSION_PREFIX = 'STUDY_SESSION:';
const DAILY_GOAL_NOTIFICATION_TITLE = 'Objectif d’étude quotidien atteint';
const MAX_STREAMS_PER_USER = 10;

const dailyGoalStreams = new Map<string, Set<Response>>();

function getStartOfTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

export function registerDailyGoalStream(uid: string, res: Response): () => void {
  let listeners = dailyGoalStreams.get(uid);
  if (!listeners) {
    listeners = new Set();
    dailyGoalStreams.set(uid, listeners);
  }

  if (listeners.size >= MAX_STREAMS_PER_USER) {
    const oldest = listeners.values().next().value;
    if (oldest) {
      listeners.delete(oldest);
      oldest.end();
    }
  }

  listeners.add(res);

  return () => {
    const set = dailyGoalStreams.get(uid);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) {
      dailyGoalStreams.delete(uid);
    }
  };
}

export async function broadcastDailyGoalUpdate(
  uid: string,
  snapshotOverride?: DailyStudyGoalSnapshot
): Promise<DailyStudyGoalSnapshot> {
  const snapshot = snapshotOverride ?? (await getDailyStudyGoalSnapshot(uid));
  const listeners = dailyGoalStreams.get(uid);
  if (!listeners || listeners.size === 0) {
    return snapshot;
  }

  const payload = `event: daily-goal\ndata: ${JSON.stringify(snapshot)}\n\n`;
  for (const res of Array.from(listeners)) {
    if (res.writableEnded || res.destroyed) {
      listeners.delete(res);
      continue;
    }
    try {
      res.write(payload);
    } catch {
      listeners.delete(res);
    }
  }

  if (listeners.size === 0) {
    dailyGoalStreams.delete(uid);
  }

  return snapshot;
}

/**
 * Service layer function that atomically persists study goal progress to PostgreSQL
 * whenever a user completes an exercise, mock exam, digital lesson, or study session,
 * updates daily goal streak milestones when 100% is reached, and broadcasts the fresh
 * snapshot to all live Dashboard SSE subscribers in real time.
 */
export async function persistStudyGoalProgress(
  input: PersistStudyGoalProgressInput
): Promise<PersistStudyGoalProgressResult> {
  const safeMinutes = Math.max(1, Math.min(240, Math.round(input.durationMinutes)));
  const safeLabel = input.label.trim().slice(0, 120) || 'Focused Study Session';
  const safeSubject = input.subjectName?.trim().slice(0, 80) || safeLabel.slice(0, 80);

  try {
    let persistedRecordId: number | null = null;

    if (!input.skipRecordInsert) {
      persistedRecordId = await db.transaction(async (tx) => {
        if (input.activityType === 'EXERCISE') {
          const safeMax = Math.max(1, Number(input.maxScore ?? 20));
          const safeScore = Math.max(0, Math.min(safeMax, Number(input.score ?? safeMax)));
          const accuracyPercent = Math.round((safeScore / safeMax) * 100);

          const [attempt] = await tx
            .insert(quizAttempts)
            .values({
              profileUid: input.uid,
              subjectName: safeSubject,
              attemptType: 'DASHBOARD_EXERCISE',
              score: Number(safeScore.toFixed(2)),
              maxScore: safeMax,
              accuracyPercent,
              durationSeconds: safeMinutes * 60,
              weakTopicsJson: [],
              completedAt: new Date(),
            })
            .returning({ id: quizAttempts.id });

          // Also reflect study time & mastery on matching subject row if found
          const subjectPrefix = safeSubject.slice(0, 6);
          if (subjectPrefix.length >= 3) {
            const matchingSubject = await tx
              .select({ id: subjects.id })
              .from(subjects)
              .where(sql`lower(${subjects.name}) LIKE lower(${'%' + subjectPrefix + '%'})`)
              .limit(1);

            if (matchingSubject.length > 0) {
              const subjectId = matchingSubject[0].id;
              const existingProg = await tx
                .select()
                .from(studentProgress)
                .where(
                  and(
                    eq(studentProgress.profileUid, input.uid),
                    eq(studentProgress.subjectId, subjectId),
                    sql`${studentProgress.examId} IS NULL`,
                    sql`${studentProgress.lessonId} IS NULL`
                  )
                )
                .limit(1);

              if (existingProg.length > 0) {
                const cur = existingProg[0];
                const nextMastery = Math.min(100, Math.max(cur.masteryPercent + 2, 50));
                await tx
                  .update(studentProgress)
                  .set({
                    masteryPercent: nextMastery,
                    studyMinutes: cur.studyMinutes + safeMinutes,
                    status: nextMastery >= 85 ? 'MASTERED' : 'IN_PROGRESS',
                    lastAccessedAt: new Date(),
                    updatedAt: new Date(),
                  })
                  .where(eq(studentProgress.id, cur.id));
              } else {
                await tx.insert(studentProgress).values({
                  profileUid: input.uid,
                  subjectId,
                  masteryPercent: 60,
                  studyMinutes: safeMinutes,
                  status: 'IN_PROGRESS',
                  weakTopicTag: '',
                  lastAccessedAt: new Date(),
                  updatedAt: new Date(),
                });
              }
            }
          }

          return attempt?.id ?? null;
        }

        // Default: STUDY_SESSION persisted into student_progress
        const [inserted] = await tx
          .insert(studentProgress)
          .values({
            profileUid: input.uid,
            subjectId: null,
            lessonId: null,
            examId: null,
            masteryPercent: 100,
            studyMinutes: safeMinutes,
            status: 'COMPLETED',
            weakTopicTag: `${STUDY_SESSION_PREFIX}${safeLabel}`,
            lastAccessedAt: new Date(),
            updatedAt: new Date(),
          })
          .returning({ id: studentProgress.id });

        return inserted?.id ?? null;
      });
    }

    const synced = await finalizeDailyGoalSync(input.uid);

    return {
      dailyGoalProgress: synced.dailyGoalProgress,
      newlyReachedGoal: synced.newlyReachedGoal,
      streakDays: synced.streakDays,
      persistedRecordId,
    };
  } catch (error) {
    console.error('Database error in persistStudyGoalProgress:', error);
    throw new Error('Unable to persist study goal progress.', { cause: error });
  }
}

async function finalizeDailyGoalSync(uid: string): Promise<{
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
}> {
  const startOfToday = getStartOfTodayUtc();
  const updatedSnapshot = await getDailyStudyGoalSnapshot(uid);

  const [studentRow] = await db
    .select({
      studyStreakDays: studentProfiles.studyStreakDays,
    })
    .from(studentProfiles)
    .where(eq(studentProfiles.profileUid, uid))
    .limit(1);

  let streakDays = studentRow?.studyStreakDays ?? 1;
  let newlyReachedGoal = false;

  if (updatedSnapshot.goalReached) {
    const existingGoalNotif = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.profileUid, uid),
          eq(notifications.title, DAILY_GOAL_NOTIFICATION_TITLE),
          gte(notifications.createdAt, startOfToday)
        )
      )
      .limit(1);

    if (existingGoalNotif.length === 0) {
      newlyReachedGoal = true;
      streakDays = streakDays + 1;

      await db
        .update(studentProfiles)
        .set({
          studyStreakDays: streakDays,
          updatedAt: new Date(),
        })
        .where(eq(studentProfiles.profileUid, uid));

      await createNotification({
        uid,
        category: 'STUDY',
        title: DAILY_GOAL_NOTIFICATION_TITLE,
        body:
          updatedSnapshot.goalType === 'EXERCISES'
            ? `Bravo ! Vous avez complété votre objectif quotidien de ${updatedSnapshot.dailyGoalExercises} exercices (${updatedSnapshot.completedExercisesToday} terminés). Série actuelle : ${streakDays} jours.`
            : `Bravo ! Vous avez atteint votre objectif quotidien de ${updatedSnapshot.dailyGoalMinutes} minutes (${updatedSnapshot.loggedMinutesToday} min enregistrées). Série actuelle : ${streakDays} jours.`,
        linkPage: 'dashboard',
      }).catch(() => {});
    }
  }

  await broadcastDailyGoalUpdate(uid, updatedSnapshot);

  return {
    dailyGoalProgress: updatedSnapshot,
    newlyReachedGoal,
    streakDays,
  };
}

export async function createDailyStudyTask(input: {
  uid: string;
  title: string;
  category: DailyStudyTaskCategory;
  estimatedMinutes: number;
}) {
  try {
    const todayDateKey = getTodayUtcDateKey();
    const safeTitle = input.title.trim().slice(0, 140);
    const safeMinutes = Math.max(5, Math.min(180, Math.round(input.estimatedMinutes)));

    const [created] = await db
      .insert(dailyStudyTasks)
      .values({
        profileUid: input.uid,
        taskDate: todayDateKey,
        title: safeTitle,
        category: input.category,
        estimatedMinutes: safeMinutes,
        isCompleted: false,
        sortOrder: 99,
      })
      .returning();

    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid);

    return {
      task: created,
      dailyGoalProgress,
    };
  } catch (error) {
    console.error('Database error in createDailyStudyTask:', error);
    throw new Error('Unable to create daily study task.', { cause: error });
  }
}

export async function toggleDailyStudyTask(input: {
  uid: string;
  taskId: number;
  isCompleted: boolean;
}) {
  try {
    const [updated] = await db
      .update(dailyStudyTasks)
      .set({
        isCompleted: input.isCompleted,
        completedAt: input.isCompleted ? new Date() : null,
        updatedAt: new Date(),
      })
      .where(and(eq(dailyStudyTasks.id, input.taskId), eq(dailyStudyTasks.profileUid, input.uid)))
      .returning();

    if (!updated) {
      return null;
    }

    const synced = await finalizeDailyGoalSync(input.uid);

    return {
      task: updated,
      dailyGoalProgress: synced.dailyGoalProgress,
      newlyReachedGoal: synced.newlyReachedGoal,
      streakDays: synced.streakDays,
    };
  } catch (error) {
    console.error('Database error in toggleDailyStudyTask:', error);
    throw new Error('Unable to update daily study task.', { cause: error });
  }
}

export async function deleteDailyStudyTask(input: { uid: string; taskId: number }) {
  try {
    const [deleted] = await db
      .delete(dailyStudyTasks)
      .where(and(eq(dailyStudyTasks.id, input.taskId), eq(dailyStudyTasks.profileUid, input.uid)))
      .returning({ id: dailyStudyTasks.id });

    if (!deleted) {
      return null;
    }

    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid);
    return {
      deletedId: deleted.id,
      dailyGoalProgress,
    };
  } catch (error) {
    console.error('Database error in deleteDailyStudyTask:', error);
    throw new Error('Unable to delete daily study task.', { cause: error });
  }
}

/**
 * Persists a student's daily study goal definition (by study TIME in minutes or
 * by number of EXERCISES) directly inside the `student_progress` table and syncs
 * live Dashboard SSE streams.
 */
export async function saveDailyStudyGoalConfig(input: {
  uid: string;
  goalType: DailyStudyGoalType;
  targetMinutes: number;
  targetExercises: number;
}) {
  const safeType: DailyStudyGoalType = input.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
  const safeMinutes = Math.max(15, Math.min(480, Math.round(input.targetMinutes)));
  const safeExercises = Math.max(1, Math.min(50, Math.round(input.targetExercises)));

  try {
    await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: studentProgress.id })
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, input.uid),
            eq(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
          )
        )
        .limit(1);

      if (existing.length > 0) {
        await tx
          .update(studentProgress)
          .set({
            dailyGoalType: safeType,
            dailyGoalTargetMinutes: safeMinutes,
            dailyGoalTargetExercises: safeExercises,
            lastAccessedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(studentProgress.id, existing[0].id));
      } else {
        await tx.insert(studentProgress).values({
          profileUid: input.uid,
          subjectId: null,
          lessonId: null,
          examId: null,
          masteryPercent: 0,
          studyMinutes: 0,
          dailyGoalType: safeType,
          dailyGoalTargetMinutes: safeMinutes,
          dailyGoalTargetExercises: safeExercises,
          status: 'IN_PROGRESS',
          weakTopicTag: DAILY_GOAL_CONFIG_TAG,
          lastAccessedAt: new Date(),
          updatedAt: new Date(),
        });
      }

      // Keep student_profiles.daily_goal_minutes in sync for Learning Roadmap & Profile views
      await tx
        .update(studentProfiles)
        .set({
          dailyGoalMinutes: safeMinutes,
          updatedAt: new Date(),
        })
        .where(eq(studentProfiles.profileUid, input.uid));
    });

    const synced = await finalizeDailyGoalSync(input.uid);

    return {
      dailyGoalProgress: synced.dailyGoalProgress,
      newlyReachedGoal: synced.newlyReachedGoal,
      streakDays: synced.streakDays,
    };
  } catch (error) {
    console.error('Database error in saveDailyStudyGoalConfig:', error);
    throw new Error('Unable to save daily study goal configuration.', { cause: error });
  }
}
