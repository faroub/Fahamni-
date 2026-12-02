import type { Response } from 'express';
import { and, count, eq, gte, inArray, sql } from 'drizzle-orm';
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
  MANUAL_EXERCISE_PREFIX,
} from '../db/dashboard.ts';
import type { DbTransaction } from '../db/users.ts';
import {
  AssessmentError,
  VERIFIED_GRADED_ATTEMPT_TYPES,
} from './gradingValidation.ts';
import {
  addUtcDays,
  DailyGoalScheduleEntry,
  DailyGoalTargetDefinition,
  deleteLearningActivityEventInTx,
  durationSecondsToRecordedMinutes,
  getUtcDateKey,
  getUtcDayStart,
  loadDailyGoalSchedulesForUser,
  MAX_TASK_CREDITED_MINUTES,
  parseUtcDateKey,
  recordLearningActivityEventInTx,
  resolveEffectiveDailyGoalForDate,
  scheduleDailyGoalChangeInTx,
} from './learningAnalyticsService.ts';

export { MAX_TASK_CREDITED_MINUTES };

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
export const MAX_MANUAL_STUDY_MINUTES_PER_DAY = 720; // 12h/day unified ceiling across manual logs & daily tasks
export const MAX_DAILY_TASKS_PER_USER_PER_DAY = 12;

const dailyGoalStreams = new Map<string, Set<Response>>();

function normalizeGoalIdempotencyKey(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 128);
}

/**
 * Computes total self-reported study minutes credited on `dateKey` across BOTH manual
 * dashboard study/exercise logs AND completed daily study tasks so users cannot bypass
 * `MAX_MANUAL_STUDY_MINUTES_PER_DAY` by splitting credit between manual sessions and tasks.
 */
async function getSelfReportedMinutesOnDateInTx(
  tx: DbTransaction,
  uid: string,
  dateKey: string,
  dayStart: Date
): Promise<number> {
  const ledgerSelfRows = await tx
    .select({
      sourceTable: learningActivityEvents.sourceTable,
      sourceId: learningActivityEvents.sourceId,
      durationMinutes: learningActivityEvents.durationMinutes,
    })
    .from(learningActivityEvents)
    .where(
      and(
        eq(learningActivityEvents.profileUid, uid),
        eq(learningActivityEvents.activityDateUtc, dateKey),
        inArray(learningActivityEvents.activityType, [
          'STUDY_SESSION',
          'MANUAL_EXERCISE',
          'DAILY_TASK',
        ])
      )
    );

  const legacyProgressRows = await tx
    .select({
      id: studentProgress.id,
      studyMinutes: studentProgress.studyMinutes,
      weakTopicTag: studentProgress.weakTopicTag,
      updatedAt: studentProgress.updatedAt,
    })
    .from(studentProgress)
    .where(and(eq(studentProgress.profileUid, uid), gte(studentProgress.updatedAt, dayStart)));

  const legacyTaskRows = await tx
    .select({
      id: dailyStudyTasks.id,
      estimatedMinutes: dailyStudyTasks.estimatedMinutes,
      creditedMinutes: dailyStudyTasks.creditedMinutes,
    })
    .from(dailyStudyTasks)
    .where(
      and(
        eq(dailyStudyTasks.profileUid, uid),
        eq(dailyStudyTasks.taskDate, dateKey),
        eq(dailyStudyTasks.isCompleted, true)
      )
    );

  const coveredSources = new Set(
    ledgerSelfRows.map((row) => `${row.sourceTable}:${row.sourceId}`)
  );

  let totalMinutes = 0;
  for (const row of ledgerSelfRows) {
    totalMinutes += Math.max(0, row.durationMinutes || 0);
  }

  for (const row of legacyProgressRows) {
    if (getUtcDateKey(new Date(row.updatedAt)) !== dateKey) continue;
    if (coveredSources.has(`student_progress:${row.id}`)) continue;
    if (
      row.weakTopicTag.startsWith(STUDY_SESSION_PREFIX) ||
      row.weakTopicTag.startsWith(MANUAL_EXERCISE_PREFIX)
    ) {
      totalMinutes += Math.max(0, row.studyMinutes || 0);
    }
  }

  for (const task of legacyTaskRows) {
    if (coveredSources.has(`daily_study_tasks:${task.id}`)) continue;
    const credited =
      task.creditedMinutes > 0
        ? Math.min(MAX_TASK_CREDITED_MINUTES, task.creditedMinutes)
        : Math.min(MAX_TASK_CREDITED_MINUTES, Math.max(0, task.estimatedMinutes || 0));
    totalMinutes += credited;
  }

  return totalMinutes;
}

/**
 * Computes the student's current streak strictly from persisted milestones without
 * claiming any new milestone (used for read-only/idempotent paths and config updates).
 */
async function readCurrentMilestoneStreakInTx(
  tx: DbTransaction,
  uid: string,
  now: Date
): Promise<number> {
  const todayDateKey = getUtcDateKey(now);
  const yesterdayDateKey = getUtcDateKey(addUtcDays(now, -1));

  const existingMilestones = await tx
    .select({
      milestoneDateUtc: dailyGoalMilestones.milestoneDateUtc,
      streakAfter: dailyGoalMilestones.streakAfter,
    })
    .from(dailyGoalMilestones)
    .where(eq(dailyGoalMilestones.profileUid, uid));

  const milestoneDates = new Set(existingMilestones.map((m) => m.milestoneDateUtc));
  let chainEndingYesterday = 0;
  if (milestoneDates.has(yesterdayDateKey)) {
    let cursor = parseUtcDateKey(yesterdayDateKey);
    while (milestoneDates.has(getUtcDateKey(cursor))) {
      chainEndingYesterday += 1;
      cursor = addUtcDays(cursor, -1);
    }
    const yestMilestone = existingMilestones.find((m) => m.milestoneDateUtc === yesterdayDateKey);
    const hasBeforeYesterday = existingMilestones.some((m) => m.milestoneDateUtc < yesterdayDateKey);
    if (!hasBeforeYesterday && yestMilestone && yestMilestone.streakAfter > chainEndingYesterday) {
      chainEndingYesterday = yestMilestone.streakAfter;
    }
  }

  if (milestoneDates.has(todayDateKey)) {
    return (
      existingMilestones.find((m) => m.milestoneDateUtc === todayDateKey)?.streakAfter ??
      chainEndingYesterday + 1
    );
  }
  return chainEndingYesterday;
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
  let countVal = 0;
  for (const listeners of dailyGoalStreams.values()) {
    countVal += listeners.size;
  }
  return countVal;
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
 * Uses `daily_goal_schedules` to resolve today's frozen effective goal target and
 * `daily_goal_milestones (profile_uid, milestone_date_utc)` UNIQUE constraint with
 * `ON CONFLICT DO NOTHING RETURNING id` so concurrent completions can NEVER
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

  const goalSchedules = await loadDailyGoalSchedulesForUser(uid, tx);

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
      completedAt: quizAttempts.completedAt,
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
      updatedAt: studentProgress.updatedAt,
    })
    .from(studentProgress)
    .where(and(eq(studentProgress.profileUid, uid), gte(studentProgress.updatedAt, startOfToday)));

  const completedTasks = await tx
    .select({
      id: dailyStudyTasks.id,
      category: dailyStudyTasks.category,
      estimatedMinutes: dailyStudyTasks.estimatedMinutes,
      creditedMinutes: dailyStudyTasks.creditedMinutes,
      creditedExerciseDelta: dailyStudyTasks.creditedExerciseDelta,
    })
    .from(dailyStudyTasks)
    .where(
      and(
        eq(dailyStudyTasks.profileUid, uid),
        eq(dailyStudyTasks.taskDate, todayDateKey),
        eq(dailyStudyTasks.isCompleted, true)
      )
    );

  const fallbackGoal: DailyGoalTargetDefinition = {
    goalType: goalConfig?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
    targetMinutes: Math.max(
      15,
      goalConfig?.dailyGoalTargetMinutes ?? lockedProfile?.dailyGoalMinutes ?? 90
    ),
    targetExercises: Math.max(1, goalConfig?.dailyGoalTargetExercises ?? 5),
  };

  const effectiveGoal = resolveEffectiveDailyGoalForDate(
    goalSchedules,
    todayDateKey,
    fallbackGoal
  );
  const goalType: DailyStudyGoalType = effectiveGoal.goalType;
  const dailyGoalMinutes = effectiveGoal.targetMinutes;
  const dailyGoalExercises = effectiveGoal.targetExercises;

  let loggedMinutesToday = 0;
  let completedExercisesToday = 0;

  for (const ev of todayLedgerEvents) {
    loggedMinutesToday += Math.max(0, ev.durationMinutes || 0);
    completedExercisesToday += ev.exerciseCountDelta === 1 ? 1 : 0;
  }

  for (const att of todayAttempts) {
    if (getUtcDateKey(new Date(att.completedAt)) !== todayDateKey) continue;
    if (coveredSources.has(`quiz_attempts:${att.id}`)) continue;
    loggedMinutesToday += durationSecondsToRecordedMinutes(att.durationSeconds);
    completedExercisesToday += 1;
  }

  for (const row of todayProgress) {
    if (getUtcDateKey(new Date(row.updatedAt)) !== todayDateKey) continue;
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
    const creditedMins =
      task.creditedMinutes > 0
        ? Math.min(MAX_TASK_CREDITED_MINUTES, task.creditedMinutes)
        : Math.min(MAX_TASK_CREDITED_MINUTES, Math.max(0, task.estimatedMinutes || 0));
    const creditedExDelta =
      task.creditedExerciseDelta === 1 || (task.creditedMinutes === 0 && task.category === 'EXERCISE')
        ? 1
        : 0;
    loggedMinutesToday += creditedMins;
    completedExercisesToday += creditedExDelta;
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
  internalOptions?: { beforeCommitHook?: () => Promise<void>; nowOverride?: Date }
): Promise<PersistStudyGoalProgressResult> {
  const safeMinutes = Math.max(1, Math.min(120, Math.round(input.durationMinutes)));
  const safeLabel = input.label.trim().slice(0, 120) || 'Focused Study Session';
  const idempotencyKey = normalizeGoalIdempotencyKey(input.idempotencyKey);
  const now = internalOptions?.nowOverride ?? new Date();
  const startOfToday = getUtcDayStart(now);
  const todayDateKey = getUtcDateKey(now);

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
          // Enforce a unified daily ceiling across BOTH manual study sessions AND daily tasks
          // so self-reported dashboard entries cannot fabricate extreme metrics.
          const selfReportedMinutesToday = await getSelfReportedMinutesOnDateInTx(
            tx,
            input.uid,
            todayDateKey,
            startOfToday
          );

          if (selfReportedMinutesToday + safeMinutes > MAX_MANUAL_STUDY_MINUTES_PER_DAY) {
            throw new AssessmentError(
              400,
              'DAILY_MANUAL_STUDY_LIMIT_EXCEEDED',
              `Self-reported study credit (manual logs and daily tasks) is capped at ${MAX_MANUAL_STUDY_MINUTES_PER_DAY} minutes per day.`
            );
          }

          // Store manual dashboard logs strictly in student_progress (never in quiz_attempts)
          // so ungraded self-reported logs can never fabricate accuracy or exam scores.
          const tagPrefix =
            input.activityType === 'EXERCISE' ? MANUAL_EXERCISE_PREFIX : STUDY_SESSION_PREFIX;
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

      const milestone = await syncDailyGoalMilestoneInTx(tx, input.uid, lockedProfile, now);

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
    const snapshotOverride = internalOptions?.nowOverride
      ? await getDailyStudyGoalSnapshot(input.uid, undefined, now)
      : undefined;
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid, snapshotOverride);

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

export async function createDailyStudyTask(
  input: {
    uid: string;
    title: string;
    category: DailyStudyTaskCategory;
    estimatedMinutes: number;
  },
  internalOptions?: { nowOverride?: Date }
) {
  try {
    const now = internalOptions?.nowOverride ?? new Date();
    const todayDateKey = getUtcDateKey(now);
    const safeTitle = input.title.trim().slice(0, 140);
    const safeMinutes = Math.max(5, Math.min(180, Math.round(input.estimatedMinutes)));

    const created = await db.transaction(async (tx) => {
      // Lock student_profiles FOR UPDATE to serialize concurrent task creation and prevent
      // bursting past MAX_DAILY_TASKS_PER_USER_PER_DAY.
      await tx
        .select({ id: studentProfiles.id })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const [taskCountRow] = await tx
        .select({ total: count() })
        .from(dailyStudyTasks)
        .where(
          and(eq(dailyStudyTasks.profileUid, input.uid), eq(dailyStudyTasks.taskDate, todayDateKey))
        );

      const currentCount = Number(taskCountRow?.total ?? 0);
      if (currentCount >= MAX_DAILY_TASKS_PER_USER_PER_DAY) {
        throw new AssessmentError(
          400,
          'DAILY_TASK_LIMIT_EXCEEDED',
          `You can create at most ${MAX_DAILY_TASKS_PER_USER_PER_DAY} daily study tasks per UTC day.`
        );
      }

      const [inserted] = await tx
        .insert(dailyStudyTasks)
        .values({
          profileUid: input.uid,
          taskDate: todayDateKey,
          title: safeTitle,
          category: input.category,
          estimatedMinutes: safeMinutes,
          creditedMinutes: 0,
          creditedExerciseDelta: 0,
          isCompleted: false,
          sortOrder: 99,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      return inserted;
    });

    const snapshotOverride = internalOptions?.nowOverride
      ? await getDailyStudyGoalSnapshot(input.uid, undefined, now)
      : undefined;
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid, snapshotOverride);

    return {
      task: created,
      dailyGoalProgress,
    };
  } catch (error) {
    if (error instanceof AssessmentError) {
      throw error;
    }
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
  internalOptions?: { beforeCommitHook?: () => Promise<void>; nowOverride?: Date }
) {
  try {
    const now = internalOptions?.nowOverride ?? new Date();
    const todayDateKey = getUtcDateKey(now);

    const txOutcome = await db.transaction(async (tx) => {
      const [lockedProfile] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const [existingTask] = await tx
        .select()
        .from(dailyStudyTasks)
        .where(and(eq(dailyStudyTasks.id, input.taskId), eq(dailyStudyTasks.profileUid, input.uid)))
        .for('update');

      if (!existingTask) {
        return null;
      }

      // Strict idempotency: repeated or concurrent identical completion toggles are no-ops
      // and never duplicate activity ledger entries or study credits.
      if (existingTask.isCompleted === input.isCompleted) {
        const streakDays = await readCurrentMilestoneStreakInTx(tx, input.uid, now);
        return {
          task: existingTask,
          newlyReachedGoal: false,
          streakDays,
          idempotentReplay: true,
        };
      }

      const taskEventKey = `task:${existingTask.id}`;

      if (input.isCompleted) {
        // Cap per-task credited minutes independently of the task's planning estimate
        // and enforce the shared daily self-reported credit ceiling.
        const creditMinutes = Math.min(
          MAX_TASK_CREDITED_MINUTES,
          Math.max(1, existingTask.estimatedMinutes || 15)
        );
        const creditExerciseDelta: 0 | 1 = existingTask.category === 'EXERCISE' ? 1 : 0;
        const creditDateKey = todayDateKey;
        const creditDayStart = getUtcDayStart(now);

        const selfReportedMinutesToday = await getSelfReportedMinutesOnDateInTx(
          tx,
          input.uid,
          creditDateKey,
          creditDayStart
        );

        if (selfReportedMinutesToday + creditMinutes > MAX_MANUAL_STUDY_MINUTES_PER_DAY) {
          throw new AssessmentError(
            400,
            'DAILY_MANUAL_STUDY_LIMIT_EXCEEDED',
            `Self-reported study credit (manual logs and daily tasks) is capped at ${MAX_MANUAL_STUDY_MINUTES_PER_DAY} minutes per day.`
          );
        }

        const [updated] = await tx
          .update(dailyStudyTasks)
          .set({
            isCompleted: true,
            completedAt: now,
            creditedMinutes: creditMinutes,
            creditedExerciseDelta: creditExerciseDelta,
            updatedAt: now,
          })
          .where(
            and(eq(dailyStudyTasks.id, existingTask.id), eq(dailyStudyTasks.profileUid, input.uid))
          )
          .returning();

        await recordLearningActivityEventInTx(tx, {
          profileUid: input.uid,
          activityType: 'DAILY_TASK',
          sourceTable: 'daily_study_tasks',
          sourceId: updated.id,
          durationMinutes: creditMinutes,
          exerciseCountDelta: creditExerciseDelta,
          label: updated.title,
          idempotencyKey: taskEventKey,
          occurredAt: now,
        });

        const milestone = await syncDailyGoalMilestoneInTx(tx, input.uid, lockedProfile, now);

        if (internalOptions?.beforeCommitHook) {
          await internalOptions.beforeCommitHook();
        }

        return {
          task: updated,
          newlyReachedGoal: milestone.newlyReachedGoal,
          streakDays: milestone.streakDays,
          idempotentReplay: false,
        };
      }

      // Unchecking reverses ONLY this task's exact activity event and resets its credited snapshot.
      const [updated] = await tx
        .update(dailyStudyTasks)
        .set({
          isCompleted: false,
          completedAt: null,
          creditedMinutes: 0,
          creditedExerciseDelta: 0,
          updatedAt: now,
        })
        .where(
          and(eq(dailyStudyTasks.id, existingTask.id), eq(dailyStudyTasks.profileUid, input.uid))
        )
        .returning();

      await deleteLearningActivityEventInTx(tx, input.uid, taskEventKey);

      const streakDays = await readCurrentMilestoneStreakInTx(tx, input.uid, now);

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        task: updated,
        newlyReachedGoal: false,
        streakDays,
        idempotentReplay: false,
      };
    });

    if (!txOutcome) {
      return null;
    }

    const snapshotOverride = internalOptions?.nowOverride
      ? await getDailyStudyGoalSnapshot(input.uid, undefined, now)
      : undefined;
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid, snapshotOverride);

    return {
      task: txOutcome.task,
      dailyGoalProgress,
      newlyReachedGoal: txOutcome.newlyReachedGoal,
      streakDays: txOutcome.streakDays,
      idempotentReplay: txOutcome.idempotentReplay,
    };
  } catch (error) {
    if (error instanceof AssessmentError) {
      throw error;
    }
    console.error('Database error in toggleDailyStudyTask:', error);
    throw new Error('Unable to update daily study task.', { cause: error });
  }
}

/**
 * Updates metadata on a daily study task while strictly preventing retroactive inflation
 * of credited study activity on already-completed tasks.
 */
export async function updateDailyStudyTask(
  input: {
    uid: string;
    taskId: number;
    title?: string;
    category?: DailyStudyTaskCategory;
    estimatedMinutes?: number;
  },
  internalOptions?: { nowOverride?: Date }
) {
  try {
    const now = internalOptions?.nowOverride ?? new Date();

    const updatedTask = await db.transaction(async (tx) => {
      await tx
        .select({ id: studentProfiles.id })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const [existing] = await tx
        .select()
        .from(dailyStudyTasks)
        .where(and(eq(dailyStudyTasks.id, input.taskId), eq(dailyStudyTasks.profileUid, input.uid)))
        .for('update');

      if (!existing) {
        return null;
      }

      const nextMinutes =
        input.estimatedMinutes !== undefined
          ? Math.max(5, Math.min(180, Math.round(input.estimatedMinutes)))
          : existing.estimatedMinutes;
      const nextCategory = input.category ?? (existing.category as DailyStudyTaskCategory);

      if (
        existing.isCompleted &&
        (nextMinutes !== existing.estimatedMinutes || nextCategory !== existing.category)
      ) {
        throw new AssessmentError(
          409,
          'COMPLETED_TASK_ESTIMATE_LOCKED',
          'Cannot modify estimated minutes or category of a completed task.'
        );
      }

      const nextTitle =
        input.title !== undefined && input.title.trim().length > 0
          ? input.title.trim().slice(0, 140)
          : existing.title;

      const [saved] = await tx
        .update(dailyStudyTasks)
        .set({
          title: nextTitle,
          category: existing.isCompleted ? existing.category : nextCategory,
          estimatedMinutes: existing.isCompleted ? existing.estimatedMinutes : nextMinutes,
          updatedAt: now,
        })
        .where(and(eq(dailyStudyTasks.id, existing.id), eq(dailyStudyTasks.profileUid, input.uid)))
        .returning();

      return saved;
    });

    if (!updatedTask) {
      return null;
    }

    const snapshotOverride = internalOptions?.nowOverride
      ? await getDailyStudyGoalSnapshot(input.uid, undefined, now)
      : undefined;
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid, snapshotOverride);

    return {
      task: updatedTask,
      dailyGoalProgress,
    };
  } catch (error) {
    if (error instanceof AssessmentError) {
      throw error;
    }
    console.error('Database error in updateDailyStudyTask:', error);
    throw new Error('Unable to update daily study task.', { cause: error });
  }
}

export async function deleteDailyStudyTask(
  input: { uid: string; taskId: number },
  internalOptions?: { nowOverride?: Date }
) {
  try {
    const now = internalOptions?.nowOverride ?? new Date();
    const deleted = await db.transaction(async (tx) => {
      await tx
        .select({ id: studentProfiles.id })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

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

    const snapshotOverride = internalOptions?.nowOverride
      ? await getDailyStudyGoalSnapshot(input.uid, undefined, now)
      : undefined;
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid, snapshotOverride);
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
 * Atomically schedules a student's daily study goal update (`TIME` or `EXERCISES`) to take
 * effect starting on the next UTC day (`tomorrowUtc`).
 *
 * Security invariant:
 * - Freezes today's and historical targets in `daily_goal_schedules` before saving the new
 *   preference, so lowering a goal NEVER retroactively grants today's milestone/streak and
 *   raising a goal NEVER invalidates already-earned historical milestones.
 * - Keeps `student_progress (DAILY_GOAL_CONFIG)` and `student_profiles.daily_goal_minutes`
 *   synchronized with the student's saved preference for profile/roadmap views.
 */
export async function saveDailyStudyGoalConfig(
  input: {
    uid: string;
    goalType: DailyStudyGoalType;
    targetMinutes: number;
    targetExercises: number;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void>; nowOverride?: Date }
): Promise<{
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
  effectiveFromDateUtc: string;
  pendingGoalChange: DailyGoalScheduleEntry | null;
}> {
  const safeType: DailyStudyGoalType = input.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
  const safeMinutes = Math.max(15, Math.min(480, Math.round(input.targetMinutes)));
  const safeExercises = Math.max(1, Math.min(50, Math.round(input.targetExercises)));
  const now = internalOptions?.nowOverride ?? new Date();

  try {
    const txOutcome = await db.transaction(async (tx) => {
      const [lockedProfile] = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      // Read prior active config BEFORE writing the new preference so today's baseline is
      // preserved accurately when materializing the first daily_goal_schedules row.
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
          existingGoalConfig?.dailyGoalTargetMinutes ?? lockedProfile?.dailyGoalMinutes ?? 90
        ),
        targetExercises: Math.max(1, existingGoalConfig?.dailyGoalTargetExercises ?? 5),
      };

      const scheduleOutcome = await scheduleDailyGoalChangeInTx(tx, {
        uid: input.uid,
        priorBaseline,
        nextGoal: {
          goalType: safeType,
          targetMinutes: safeMinutes,
          targetExercises: safeExercises,
        },
        now,
      });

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
      await tx
        .update(studentProfiles)
        .set({
          dailyGoalMinutes: safeMinutes,
          updatedAt: now,
        })
        .where(eq(studentProfiles.profileUid, input.uid));

      // Do NOT claim today's milestone when changing goal config; return existing streak unchanged.
      const streakDays = await readCurrentMilestoneStreakInTx(tx, input.uid, now);

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        newlyReachedGoal: false,
        streakDays,
        effectiveFromDateUtc: scheduleOutcome.effectiveFromDateUtc,
        pendingGoalChange: scheduleOutcome.pendingGoalChange,
      };
    });

    const snapshotOverride = internalOptions?.nowOverride
      ? await getDailyStudyGoalSnapshot(input.uid, undefined, now)
      : undefined;
    const dailyGoalProgress = await broadcastDailyGoalUpdate(input.uid, snapshotOverride);

    return {
      dailyGoalProgress,
      newlyReachedGoal: txOutcome.newlyReachedGoal,
      streakDays: txOutcome.streakDays,
      effectiveFromDateUtc: txOutcome.effectiveFromDateUtc,
      pendingGoalChange: txOutcome.pendingGoalChange,
    };
  } catch (error) {
    console.error('Database error in saveDailyStudyGoalConfig:', error);
    throw new Error('Unable to save daily study goal configuration.', { cause: error });
  }
}
