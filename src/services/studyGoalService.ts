import type { Response } from 'express';
import { and, eq, gte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  dailyGoalMilestones,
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
import type { DbTransaction } from '../db/users.ts';

export type StudyGoalActivityType = 'EXERCISE' | 'STUDY_SESSION' | 'MOCK_EXAM' | 'LESSON';

export interface PersistStudyGoalProgressInput {
  uid: string;
  activityType: StudyGoalActivityType;
  durationMinutes: number;
  label: string;
  subjectName?: string;
  score?: number;
  maxScore?: number;
  idempotencyKey?: string | null;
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
  idempotentReplay?: boolean;
}

const STUDY_SESSION_PREFIX = 'STUDY_SESSION:';
const DAILY_GOAL_NOTIFICATION_TITLE = 'Objectif d’étude quotidien atteint';
const MAX_STREAMS_PER_USER = 10;

const dailyGoalStreams = new Map<string, Set<Response>>();

function getStartOfTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

function normalizeGoalIdempotencyKey(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 128);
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
 * Evaluates today's daily study goal progress inside an active PostgreSQL transaction
 * while holding a FOR UPDATE lock on the student's `student_profiles` row.
 *
 * Uses `daily_goal_milestones (profile_uid, milestone_date_utc)` UNIQUE constraint
 * with `ON CONFLICT DO NOTHING RETURNING id` so concurrent completions can NEVER
 * double-increment `study_streak_days` or duplicate milestone notifications.
 */
async function syncDailyGoalMilestoneInTx(
  tx: DbTransaction,
  uid: string,
  lockedProfile: typeof studentProfiles.$inferSelect | undefined
): Promise<{
  newlyReachedGoal: boolean;
  streakDays: number;
}> {
  const startOfToday = getStartOfTodayUtc();
  const todayDateKey = getTodayUtcDateKey();

  const [goalConfig] = await tx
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
    .limit(1);

  const todayAttempts = await tx
    .select({
      durationSeconds: quizAttempts.durationSeconds,
    })
    .from(quizAttempts)
    .where(and(eq(quizAttempts.profileUid, uid), gte(quizAttempts.completedAt, startOfToday)));

  const todayProgress = await tx
    .select({
      lessonId: studentProgress.lessonId,
      examId: studentProgress.examId,
      studyMinutes: studentProgress.studyMinutes,
      weakTopicTag: studentProgress.weakTopicTag,
    })
    .from(studentProgress)
    .where(and(eq(studentProgress.profileUid, uid), gte(studentProgress.updatedAt, startOfToday)));

  const completedTasks = await tx
    .select({
      category: dailyStudyTasks.category,
      estimatedMinutes: dailyStudyTasks.estimatedMinutes,
    })
    .from(dailyStudyTasks)
    .where(
      and(
        eq(dailyStudyTasks.profileUid, uid),
        eq(dailyStudyTasks.taskDate, todayDateKey),
        eq(dailyStudyTasks.isCompleted, true)
      )
    );

  const goalType: DailyStudyGoalType =
    goalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
  const dailyGoalMinutes = Math.max(
    15,
    goalConfig?.dailyGoalTargetMinutes ?? lockedProfile?.dailyGoalMinutes ?? 90
  );
  const dailyGoalExercises = Math.max(1, goalConfig?.dailyGoalTargetExercises ?? 5);

  let loggedMinutesToday = 0;
  let completedExercisesToday = 0;

  for (const att of todayAttempts) {
    loggedMinutesToday += Math.max(1, Math.round((att.durationSeconds || 60) / 60));
    completedExercisesToday += 1;
  }

  for (const row of todayProgress) {
    if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;
    const mins = Math.max(0, row.studyMinutes || 0);
    if (mins <= 0) continue;
    if (
      row.lessonId !== null ||
      row.examId !== null ||
      row.weakTopicTag.startsWith(STUDY_SESSION_PREFIX)
    ) {
      loggedMinutesToday += mins;
    }
  }

  for (const task of completedTasks) {
    loggedMinutesToday += Math.max(1, task.estimatedMinutes || 15);
    if (task.category === 'EXERCISE') {
      completedExercisesToday += 1;
    }
  }

  const goalReached =
    goalType === 'EXERCISES'
      ? completedExercisesToday >= dailyGoalExercises
      : loggedMinutesToday >= dailyGoalMinutes;

  let streakDays = lockedProfile?.studyStreakDays ?? 1;
  let newlyReachedGoal = false;

  if (goalReached && lockedProfile) {
    const nextStreak = lockedProfile.studyStreakDays + 1;
    const targetValue = goalType === 'EXERCISES' ? dailyGoalExercises : dailyGoalMinutes;
    const achievedValue = goalType === 'EXERCISES' ? completedExercisesToday : loggedMinutesToday;

    // Atomic milestone claim: only the winning transaction for (profile_uid, milestone_date_utc)
    // inserts a row and proceeds to increment the student's streak and create the notification.
    const [claimed] = await tx
      .insert(dailyGoalMilestones)
      .values({
        profileUid: uid,
        milestoneDateUtc: todayDateKey,
        goalType,
        targetValue,
        achievedValue,
        streakAfter: nextStreak,
      })
      .onConflictDoNothing({
        target: [dailyGoalMilestones.profileUid, dailyGoalMilestones.milestoneDateUtc],
      })
      .returning({ id: dailyGoalMilestones.id });

    if (claimed) {
      newlyReachedGoal = true;
      streakDays = nextStreak;

      await tx
        .update(studentProfiles)
        .set({
          studyStreakDays: sql`${studentProfiles.studyStreakDays} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(studentProfiles.profileUid, uid));

      await tx.insert(notifications).values({
        profileUid: uid,
        category: 'STUDY',
        title: DAILY_GOAL_NOTIFICATION_TITLE,
        body:
          goalType === 'EXERCISES'
            ? `Bravo ! Vous avez complété votre objectif quotidien de ${dailyGoalExercises} exercices (${completedExercisesToday} terminés). Série actuelle : ${streakDays} jours.`
            : `Bravo ! Vous avez atteint votre objectif quotidien de ${dailyGoalMinutes} minutes (${loggedMinutesToday} min enregistrées). Série actuelle : ${streakDays} jours.`,
        linkPage: 'dashboard',
        isRead: false,
      });
    }
  }

  return { newlyReachedGoal, streakDays };
}

/**
 * Service layer function that atomically persists study goal progress to PostgreSQL
 * whenever a user completes an exercise, mock exam, digital lesson, or study session,
 * atomically claims daily goal streak milestones inside the same transaction when 100%
 * is reached, and broadcasts the fresh snapshot to live Dashboard SSE subscribers strictly
 * after commit.
 */
export async function persistStudyGoalProgress(
  input: PersistStudyGoalProgressInput,
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
): Promise<PersistStudyGoalProgressResult> {
  const safeMinutes = Math.max(1, Math.min(240, Math.round(input.durationMinutes)));
  const safeLabel = input.label.trim().slice(0, 120) || 'Focused Study Session';
  const safeSubject = input.subjectName?.trim().slice(0, 80) || safeLabel.slice(0, 80);
  const idempotencyKey = normalizeGoalIdempotencyKey(input.idempotencyKey);

  try {
    const txOutcome = await db.transaction(async (tx) => {
      // Lock student_profiles first (consistent global lock ordering) to serialize
      // concurrent study progress writes & streak milestone claims for this student.
      const [lockedProfile] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      let persistedRecordId: number | null = null;
      let idempotentReplay = false;

      if (!input.skipRecordInsert) {
        if (input.activityType === 'EXERCISE') {
          if (idempotencyKey) {
            const [existingAttempt] = await tx
              .select({ id: quizAttempts.id })
              .from(quizAttempts)
              .where(
                and(
                  eq(quizAttempts.profileUid, input.uid),
                  eq(quizAttempts.idempotencyKey, idempotencyKey)
                )
              )
              .limit(1);
            if (existingAttempt) {
              persistedRecordId = existingAttempt.id;
              idempotentReplay = true;
            }
          }

          if (!idempotentReplay) {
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
                idempotencyKey,
                completedAt: new Date(),
              })
              .returning({ id: quizAttempts.id });

            persistedRecordId = attempt?.id ?? null;

            // Atomically update matching subject progress using PostgreSQL ON CONFLICT
            const subjectPrefix = safeSubject.slice(0, 6);
            if (subjectPrefix.length >= 3) {
              const matchingSubject = await tx
                .select({ id: subjects.id })
                .from(subjects)
                .where(sql`lower(${subjects.name}) LIKE lower(${'%' + subjectPrefix + '%'})`)
                .limit(1);

              if (matchingSubject.length > 0) {
                const subjectId = matchingSubject[0].id;
                const now = new Date();
                await tx
                  .insert(studentProgress)
                  .values({
                    profileUid: input.uid,
                    subjectId,
                    lessonId: null,
                    examId: null,
                    masteryPercent: 60,
                    studyMinutes: safeMinutes,
                    status: 'IN_PROGRESS',
                    weakTopicTag: '',
                    lastAccessedAt: now,
                    updatedAt: now,
                  })
                  .onConflictDoUpdate({
                    target: [studentProgress.profileUid, studentProgress.subjectId],
                    targetWhere: sql`${studentProgress.subjectId} IS NOT NULL AND ${studentProgress.examId} IS NULL AND ${studentProgress.lessonId} IS NULL`,
                    set: {
                      masteryPercent: sql`LEAST(100, GREATEST(${studentProgress.masteryPercent} + 2, 50))`,
                      studyMinutes: sql`${studentProgress.studyMinutes} + ${safeMinutes}`,
                      status: sql`CASE WHEN LEAST(100, GREATEST(${studentProgress.masteryPercent} + 2, 50)) >= 85 THEN 'MASTERED' ELSE 'IN_PROGRESS' END`,
                      lastAccessedAt: now,
                      updatedAt: now,
                    },
                  });
              }
            }
          }
        } else {
          // Default: STUDY_SESSION persisted into student_progress
          if (idempotencyKey) {
            const [existingSession] = await tx
              .select({ id: studentProgress.id })
              .from(studentProgress)
              .where(
                and(
                  eq(studentProgress.profileUid, input.uid),
                  eq(studentProgress.idempotencyKey, idempotencyKey)
                )
              )
              .limit(1);
            if (existingSession) {
              persistedRecordId = existingSession.id;
              idempotentReplay = true;
            }
          }

          if (!idempotentReplay) {
            const now = new Date();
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
                idempotencyKey,
                lastAccessedAt: now,
                updatedAt: now,
              })
              .returning({ id: studentProgress.id });

            persistedRecordId = inserted?.id ?? null;
          }
        }
      }

      const milestone = await syncDailyGoalMilestoneInTx(tx, input.uid, lockedProfile);

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        persistedRecordId,
        idempotentReplay,
        newlyReachedGoal: milestone.newlyReachedGoal,
        streakDays: milestone.streakDays,
      };
    });

    // Broadcast strictly AFTER PostgreSQL commit succeeds
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid);

    return {
      dailyGoalProgress,
      newlyReachedGoal: txOutcome.newlyReachedGoal,
      streakDays: txOutcome.streakDays,
      persistedRecordId: txOutcome.persistedRecordId,
      idempotentReplay: txOutcome.idempotentReplay,
    };
  } catch (error) {
    console.error('Database error in persistStudyGoalProgress:', error);
    throw new Error('Unable to persist study goal progress.', { cause: error });
  }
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

export async function toggleDailyStudyTask(
  input: {
    uid: string;
    taskId: number;
    isCompleted: boolean;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  try {
    const txOutcome = await db.transaction(async (tx) => {
      const [lockedProfile] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const [updated] = await tx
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

      const milestone = await syncDailyGoalMilestoneInTx(tx, input.uid, lockedProfile);

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        task: updated,
        newlyReachedGoal: milestone.newlyReachedGoal,
        streakDays: milestone.streakDays,
      };
    });

    if (!txOutcome) {
      return null;
    }

    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid);

    return {
      task: txOutcome.task,
      dailyGoalProgress,
      newlyReachedGoal: txOutcome.newlyReachedGoal,
      streakDays: txOutcome.streakDays,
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
 * Atomically persists a student's daily study goal definition (by study TIME in minutes or
 * by number of EXERCISES) inside `student_progress` via PostgreSQL `ON CONFLICT`, keeps
 * `student_profiles.daily_goal_minutes` synchronized, claims any newly crossed daily goal
 * streak milestone in the same transaction, and broadcasts live Dashboard SSE updates
 * strictly after commit.
 */
export async function saveDailyStudyGoalConfig(
  input: {
    uid: string;
    goalType: DailyStudyGoalType;
    targetMinutes: number;
    targetExercises: number;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const safeType: DailyStudyGoalType = input.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
  const safeMinutes = Math.max(15, Math.min(480, Math.round(input.targetMinutes)));
  const safeExercises = Math.max(1, Math.min(50, Math.round(input.targetExercises)));

  try {
    const txOutcome = await db.transaction(async (tx) => {
      const [lockedProfile] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const now = new Date();
      await tx
        .insert(studentProgress)
        .values({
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
          lastAccessedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentProgress.profileUid],
          targetWhere: sql`${studentProgress.weakTopicTag} = 'DAILY_GOAL_CONFIG'`,
          set: {
            dailyGoalType: safeType,
            dailyGoalTargetMinutes: safeMinutes,
            dailyGoalTargetExercises: safeExercises,
            lastAccessedAt: now,
            updatedAt: now,
          },
        });

      // Keep student_profiles.daily_goal_minutes in sync for Learning Roadmap & Profile views
      const [updatedProfile] = await tx
        .update(studentProfiles)
        .set({
          dailyGoalMinutes: safeMinutes,
          updatedAt: now,
        })
        .where(eq(studentProfiles.profileUid, input.uid))
        .returning();

      const milestone = await syncDailyGoalMilestoneInTx(
        tx,
        input.uid,
        updatedProfile ?? lockedProfile
      );

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return milestone;
    });

    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid);

    return {
      dailyGoalProgress,
      newlyReachedGoal: txOutcome.newlyReachedGoal,
      streakDays: txOutcome.streakDays,
    };
  } catch (error) {
    console.error('Database error in saveDailyStudyGoalConfig:', error);
    throw new Error('Unable to save daily study goal configuration.', { cause: error });
  }
}
