import type { Response } from 'express';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  dailyGoalMilestones,
  dailyStudyTasks,
  learningActivityEvents,
  notifications,
  quizAttempts,
  studentProfiles,
  studentProgress,
} from '../db/schema.ts';
import {
  DAILY_GOAL_CONFIG_TAG,
  DailyStudyGoalSnapshot,
  DailyStudyGoalType,
  DailyStudyTaskCategory,
  getDailyStudyGoalSnapshot,
  getTodayUtcDateKey,
  MANUAL_EXERCISE_PREFIX,
} from '../db/dashboard.ts';
import type { DbTransaction } from '../db/users.ts';
import {
  AssessmentError,
  VERIFIED_GRADED_ATTEMPT_TYPES,
} from './gradingValidation.ts';
import {
  addUtcDays,
  deleteLearningActivityEventInTx,
  durationSecondsToRecordedMinutes,
  getUtcDateKey,
  getUtcDayStart,
  parseUtcDateKey,
  recordLearningActivityEventInTx,
} from './learningAnalyticsService.ts';

export type StudyGoalActivityType = 'EXERCISE' | 'STUDY_SESSION' | 'MOCK_EXAM' | 'LESSON';

export interface PersistStudyGoalProgressInput {
  uid: string;
  activityType: StudyGoalActivityType;
  durationMinutes: number;
  label: string;
  subjectName?: string;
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
export const MAX_MANUAL_STUDY_MINUTES_PER_DAY = 720; // 12h/day ceiling on self-logged entries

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

export function getActiveDailyGoalStreamCount(): number {
  let count = 0;
  for (const listeners of dailyGoalStreams.values()) {
    count += listeners.size;
  }
  return count;
}

export function closeAllDailyGoalStreams(): number {
  let closed = 0;
  for (const listeners of dailyGoalStreams.values()) {
    for (const res of Array.from(listeners)) {
      closed += 1;
      try {
        if (!res.writableEnded && !res.destroyed) {
          res.end();
        }
      } catch {
        // Ignore already closed SSE streams during shutdown
      }
    }
    listeners.clear();
  }
  dailyGoalStreams.clear();
  return closed;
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
  lockedProfile: typeof studentProfiles.$inferSelect | undefined,
  nowOverride?: Date
): Promise<{
  newlyReachedGoal: boolean;
  streakDays: number;
}> {
  const now = nowOverride ?? new Date();
  const startOfToday = getUtcDayStart(now);
  const todayDateKey = getUtcDateKey(now);
  const yesterdayDateKey = getUtcDateKey(addUtcDays(now, -1));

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

  // Authoritative single-source-of-truth ledger events for today UTC
  const todayLedgerEvents = await tx
    .select({
      sourceTable: learningActivityEvents.sourceTable,
      sourceId: learningActivityEvents.sourceId,
      durationMinutes: learningActivityEvents.durationMinutes,
      exerciseCountDelta: learningActivityEvents.exerciseCountDelta,
    })
    .from(learningActivityEvents)
    .where(
      and(
        eq(learningActivityEvents.profileUid, uid),
        eq(learningActivityEvents.activityDateUtc, todayDateKey)
      )
    );

  // Also check all user ledger source keys to reconcile any pre-ledger today rows without duplicating
  const allLedgerSourceKeys = await tx
    .select({
      sourceTable: learningActivityEvents.sourceTable,
      sourceId: learningActivityEvents.sourceId,
      activityDateUtc: learningActivityEvents.activityDateUtc,
    })
    .from(learningActivityEvents)
    .where(eq(learningActivityEvents.profileUid, uid));

  const coveredSources = new Set(
    allLedgerSourceKeys.map((k) => `${k.sourceTable}:${k.sourceId}`)
  );

  const todayAttempts = await tx
    .select({
      id: quizAttempts.id,
      durationSeconds: quizAttempts.durationSeconds,
    })
    .from(quizAttempts)
    .where(
      and(
        eq(quizAttempts.profileUid, uid),
        inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES]),
        gte(quizAttempts.completedAt, startOfToday)
      )
    );

  const todayProgress = await tx
    .select({
      id: studentProgress.id,
      subjectId: studentProgress.subjectId,
      lessonId: studentProgress.lessonId,
      examId: studentProgress.examId,
      studyMinutes: studentProgress.studyMinutes,
      weakTopicTag: studentProgress.weakTopicTag,
    })
    .from(studentProgress)
    .where(and(eq(studentProgress.profileUid, uid), gte(studentProgress.updatedAt, startOfToday)));

  const completedTasks = await tx
    .select({
      id: dailyStudyTasks.id,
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

  for (const ev of todayLedgerEvents) {
    loggedMinutesToday += Math.max(0, ev.durationMinutes || 0);
    completedExercisesToday += ev.exerciseCountDelta === 1 ? 1 : 0;
  }

  for (const att of todayAttempts) {
    if (coveredSources.has(`quiz_attempts:${att.id}`)) continue;
    loggedMinutesToday += durationSecondsToRecordedMinutes(att.durationSeconds);
    completedExercisesToday += 1;
  }

  for (const row of todayProgress) {
    if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;
    // Never count subject-level aggregate cache rows (prevents 2x counting of quiz_attempts)
    if (row.subjectId !== null && row.lessonId === null && row.examId === null) continue;
    if (coveredSources.has(`student_progress:${row.id}`)) continue;

    const mins = Math.max(0, row.studyMinutes || 0);
    if (row.weakTopicTag.startsWith(MANUAL_EXERCISE_PREFIX)) {
      loggedMinutesToday += mins;
      completedExercisesToday += 1;
    } else if (
      mins > 0 &&
      (row.lessonId !== null ||
        row.examId !== null ||
        row.weakTopicTag.startsWith(STUDY_SESSION_PREFIX))
    ) {
      loggedMinutesToday += mins;
    }
  }

  for (const task of completedTasks) {
    if (coveredSources.has(`daily_study_tasks:${task.id}`)) continue;
    loggedMinutesToday += Math.max(0, task.estimatedMinutes || 0);
    if (task.category === 'EXERCISE') {
      completedExercisesToday += 1;
    }
  }

  const goalReached =
    goalType === 'EXERCISES'
      ? completedExercisesToday >= dailyGoalExercises
      : loggedMinutesToday >= dailyGoalMinutes;

  // Query existing milestones to compute true gap-aware streak
  const existingMilestones = await tx
    .select({
      milestoneDateUtc: dailyGoalMilestones.milestoneDateUtc,
      streakAfter: dailyGoalMilestones.streakAfter,
    })
    .from(dailyGoalMilestones)
    .where(eq(dailyGoalMilestones.profileUid, uid));

  const milestoneDates = new Set(existingMilestones.map((m) => m.milestoneDateUtc));
  const hasPriorLedgerActivityBeforeToday = allLedgerSourceKeys.some(
    (k) => k.activityDateUtc < todayDateKey
  );

  // Compute current consecutive chain ending yesterday UTC from milestones
  let chainEndingYesterday = 0;
  if (milestoneDates.has(yesterdayDateKey)) {
    let cursor = parseUtcDateKey(yesterdayDateKey);
    while (milestoneDates.has(getUtcDateKey(cursor))) {
      chainEndingYesterday += 1;
      cursor = addUtcDays(cursor, -1);
    }
    // Preserve legacy baseline if yesterday itself was the sole first milestone with higher streakAfter
    const yestMilestone = existingMilestones.find((m) => m.milestoneDateUtc === yesterdayDateKey);
    const hasBeforeYesterday = existingMilestones.some((m) => m.milestoneDateUtc < yesterdayDateKey);
    if (!hasBeforeYesterday && yestMilestone && yestMilestone.streakAfter > chainEndingYesterday) {
      chainEndingYesterday = yestMilestone.streakAfter;
    }
  }

  let streakDays = milestoneDates.has(todayDateKey)
    ? existingMilestones.find((m) => m.milestoneDateUtc === todayDateKey)?.streakAfter ??
      chainEndingYesterday + 1
    : chainEndingYesterday;
  let newlyReachedGoal = false;

  if (goalReached && lockedProfile) {
    // Gap-aware next streak:
    // 1. If yesterday had a milestone, extend chainEndingYesterday + 1.
    // 2. If zero milestones AND zero prior-day ledger events exist yet AND legacy stored streak > 0,
    //    preserve legacy continuity (lockedProfile.studyStreakDays + 1).
    // 3. Otherwise (missed day or brand-new 0-streak student), streak starts cleanly at 1.
    const nextStreak =
      chainEndingYesterday > 0
        ? chainEndingYesterday + 1
        : existingMilestones.length === 0 &&
            !hasPriorLedgerActivityBeforeToday &&
            lockedProfile.studyStreakDays > 0
          ? lockedProfile.studyStreakDays + 1
          : 1;

    const targetValue = goalType === 'EXERCISES' ? dailyGoalExercises : dailyGoalMinutes;
    const achievedValue = goalType === 'EXERCISES' ? completedExercisesToday : loggedMinutesToday;

    // Atomic milestone claim: only the winning transaction for (profile_uid, milestone_date_utc)
    // inserts a row and proceeds to update the student's streak and create the notification.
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
          studyStreakDays: nextStreak,
          updatedAt: now,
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
  const safeMinutes = Math.max(1, Math.min(120, Math.round(input.durationMinutes)));
  const safeLabel = input.label.trim().slice(0, 120) || 'Focused Study Session';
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
          // Enforce a sane daily ceiling on manually logged study/exercise minutes
          // so self-reported dashboard entries cannot fabricate extreme metrics.
          const startOfToday = getStartOfTodayUtc();
          const todayManualRows = await tx
            .select({
              studyMinutes: studentProgress.studyMinutes,
              weakTopicTag: studentProgress.weakTopicTag,
            })
            .from(studentProgress)
            .where(
              and(
                eq(studentProgress.profileUid, input.uid),
                gte(studentProgress.updatedAt, startOfToday)
              )
            );

          const manualMinutesToday = todayManualRows.reduce((sum, r) => {
            if (
              r.weakTopicTag.startsWith(STUDY_SESSION_PREFIX) ||
              r.weakTopicTag.startsWith(MANUAL_EXERCISE_PREFIX)
            ) {
              return sum + Math.max(0, r.studyMinutes || 0);
            }
            return sum;
          }, 0);

          if (manualMinutesToday + safeMinutes > MAX_MANUAL_STUDY_MINUTES_PER_DAY) {
            throw new AssessmentError(
              400,
              'DAILY_MANUAL_STUDY_LIMIT_EXCEEDED',
              `Manual study logging is capped at ${MAX_MANUAL_STUDY_MINUTES_PER_DAY} minutes per day.`
            );
          }

          // Store manual dashboard logs strictly in student_progress (never in quiz_attempts)
          // so ungraded self-reported logs can never fabricate accuracy or exam scores.
          const tagPrefix =
            input.activityType === 'EXERCISE' ? MANUAL_EXERCISE_PREFIX : STUDY_SESSION_PREFIX;
          const now = new Date();
          const [inserted] = await tx
            .insert(studentProgress)
            .values({
              profileUid: input.uid,
              subjectId: null,
              lessonId: null,
              examId: null,
              masteryPercent: 0,
              studyMinutes: safeMinutes,
              status: 'COMPLETED',
              weakTopicTag: `${tagPrefix}${safeLabel}`,
              idempotencyKey,
              lastAccessedAt: now,
              updatedAt: now,
            })
            .returning({ id: studentProgress.id });

          persistedRecordId = inserted?.id ?? null;

          if (inserted?.id) {
            await recordLearningActivityEventInTx(tx, {
              profileUid: input.uid,
              activityType:
                input.activityType === 'EXERCISE' ? 'MANUAL_EXERCISE' : 'STUDY_SESSION',
              sourceTable: 'student_progress',
              sourceId: inserted.id,
              durationMinutes: safeMinutes,
              exerciseCountDelta: input.activityType === 'EXERCISE' ? 1 : 0,
              label: safeLabel,
              idempotencyKey: `progress:${inserted.id}`,
              occurredAt: now,
            });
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
    if (error instanceof AssessmentError) {
      throw error;
    }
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

      const now = new Date();
      const [updated] = await tx
        .update(dailyStudyTasks)
        .set({
          isCompleted: input.isCompleted,
          completedAt: input.isCompleted ? now : null,
          updatedAt: now,
        })
        .where(and(eq(dailyStudyTasks.id, input.taskId), eq(dailyStudyTasks.profileUid, input.uid)))
        .returning();

      if (!updated) {
        return null;
      }

      const taskEventKey = `task:${updated.id}`;
      if (input.isCompleted) {
        await recordLearningActivityEventInTx(tx, {
          profileUid: input.uid,
          activityType: 'DAILY_TASK',
          sourceTable: 'daily_study_tasks',
          sourceId: updated.id,
          durationMinutes: Math.max(1, updated.estimatedMinutes || 15),
          exerciseCountDelta: updated.category === 'EXERCISE' ? 1 : 0,
          label: updated.title,
          idempotencyKey: taskEventKey,
          occurredAt: now,
        });
      } else {
        await deleteLearningActivityEventInTx(tx, input.uid, taskEventKey);
      }

      const milestone = await syncDailyGoalMilestoneInTx(tx, input.uid, lockedProfile, now);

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
    const deleted = await db.transaction(async (tx) => {
      const [row] = await tx
        .delete(dailyStudyTasks)
        .where(and(eq(dailyStudyTasks.id, input.taskId), eq(dailyStudyTasks.profileUid, input.uid)))
        .returning({ id: dailyStudyTasks.id });

      if (!row) return null;
      await deleteLearningActivityEventInTx(tx, input.uid, `task:${row.id}`);
      return row;
    });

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
