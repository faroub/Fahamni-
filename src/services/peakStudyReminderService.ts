import { and, desc, eq, gte, ilike, isNotNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import { logger } from '../lib/logger.ts';
import {
  aiConversations,
  aiMessages,
  dailyStudyTasks,
  notifications,
  profiles,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
} from '../db/schema.ts';
import {
  DAILY_GOAL_CONFIG_TAG,
  DailyStudyGoalSnapshot,
  getDailyStudyGoalSnapshot,
} from '../db/dashboard.ts';

export type PeakWindowSource = 'LEARNED_HISTORY' | 'DEFAULT_BASELINE';
export type PeakWindowConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface HourlyActivityBucket {
  hour: number;
  label: string;
  score: number;
  events: number;
}

export interface PeakStudyWindowInsight {
  windowStartHour: number;
  windowEndHour: number;
  windowLabel: string;
  source: PeakWindowSource;
  confidence: PeakWindowConfidence;
  totalEventsAnalyzed: number;
  activeDaysAnalyzed: number;
  currentLocalHour: number;
  minutesFromWindowStart: number;
  isWithinTriggerWindow: boolean;
  nextWindowCountdownLabel: string;
  remindersEnabled: boolean;
  nudgeSentToday: boolean;
  goalReachedToday: boolean;
  progressPercentToday: number;
  tzOffsetMinutes: number;
  hourlyDistribution: HourlyActivityBucket[];
}

export interface SmartReminderEvaluationResult {
  insight: PeakStudyWindowInsight;
  notificationCreated: boolean;
  notification: typeof notifications.$inferSelect | null;
  reason:
    | 'TRIGGERED'
    | 'GOAL_ALREADY_REACHED'
    | 'ALREADY_NOTIFIED_TODAY'
    | 'OUTSIDE_PEAK_WINDOW'
    | 'REMINDERS_DISABLED'
    | 'USER_NOT_FOUND';
}

const DEFAULT_ALGERIA_TZ_OFFSET_MINUTES = 60; // Africa/Algiers (UTC+1)
const DEFAULT_PEAK_START_HOUR = 18; // 18:00 - 20:00 prime evening study window
const WINDOW_DURATION_HOURS = 2;
const LEAD_TIME_MINUTES = 15; // Begin nudging up to 15 min before the peak window opens
const HISTORY_LOOKBACK_DAYS = 30;
const MIN_EVENTS_FOR_LEARNED_PATTERN = 3;

export function sanitizeTzOffsetMinutes(raw?: unknown): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.trunc(raw);
    if (rounded >= -720 && rounded <= 840) return rounded;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      const rounded = Math.trunc(parsed);
      if (rounded >= -720 && rounded <= 840) return rounded;
    }
  }
  return DEFAULT_ALGERIA_TZ_OFFSET_MINUTES;
}

function formatHour(hour: number): string {
  const normalized = ((hour % 24) + 24) % 24;
  return `${String(normalized).padStart(2, '0')}:00`;
}

function getLocalClock(now: Date, tzOffsetMinutes: number): {
  hour: number;
  minute: number;
  minutesOfDay: number;
  dateKey: string;
} {
  const shifted = new Date(now.getTime() + tzOffsetMinutes * 60_000);
  const hour = shifted.getUTCHours();
  const minute = shifted.getUTCMinutes();
  return {
    hour,
    minute,
    minutesOfDay: hour * 60 + minute,
    dateKey: shifted.toISOString().slice(0, 10),
  };
}

/**
 * Computes signed minute offset relative to the start of the 2-hour peak window.
 * Range normalized into [-720, +720) so midnight wraparound works seamlessly.
 */
function getMinutesFromWindowStart(currentMinutesOfDay: number, windowStartHour: number): number {
  const startMinutes = (((windowStartHour % 24) + 24) % 24) * 60;
  let diff = currentMinutesOfDay - startMinutes;
  while (diff >= 720) diff -= 1440;
  while (diff < -720) diff += 1440;
  return diff;
}

function formatCountdown(minutesUntilStart: number, lang: 'ar' | 'fr' | 'en'): string {
  if (minutesUntilStart <= 0 && minutesUntilStart >= -(WINDOW_DURATION_HOURS * 60)) {
    return lang === 'ar'
      ? 'نشط الآن'
      : lang === 'fr'
        ? 'Créneau actif'
        : 'Active now';
  }
  const positive = minutesUntilStart > 0 ? minutesUntilStart : minutesUntilStart + 1440;
  const hrs = Math.floor(positive / 60);
  const mins = positive % 60;
  if (lang === 'ar') {
    return hrs > 0 ? `خلال ${hrs} س ${mins} د` : `خلال ${mins} د`;
  }
  if (lang === 'fr') {
    return hrs > 0 ? `Dans ${hrs}h ${String(mins).padStart(2, '0')}m` : `Dans ${mins} min`;
  }
  return hrs > 0 ? `In ${hrs}h ${String(mins).padStart(2, '0')}m` : `In ${mins}m`;
}

function getStartOfTodayUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

function getPeakWindowPreferenceTieBreakerScore(startHour: number): number {
  // Slight deterministic tie-breaker favoring realistic student study blocks
  if (startHour >= 17 && startHour <= 20) return 0.4;
  if (startHour >= 8 && startHour <= 11) return 0.25;
  if (startHour >= 14 && startHour <= 16) return 0.15;
  return 0;
}

interface PeakWindowComputation {
  windowStartHour: number;
  windowEndHour: number;
  windowLabel: string;
  source: PeakWindowSource;
  confidence: PeakWindowConfidence;
  totalEventsAnalyzed: number;
  activeDaysAnalyzed: number;
  hourlyDistribution: HourlyActivityBucket[];
}

async function computePeakWindowFromHistory(
  uid: string,
  tzOffsetMinutes: number,
  now: Date
): Promise<PeakWindowComputation> {
  const lookbackStart = new Date(now.getTime() - HISTORY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000);

  const [attemptRows, progressRows, taskRows, aiMessageRows] = await Promise.all([
    db
      .select({ ts: quizAttempts.completedAt })
      .from(quizAttempts)
      .where(and(eq(quizAttempts.profileUid, uid), gte(quizAttempts.completedAt, lookbackStart))),
    db
      .select({ ts: studentProgress.updatedAt, studyMinutes: studentProgress.studyMinutes })
      .from(studentProgress)
      .where(
        and(
          eq(studentProgress.profileUid, uid),
          gte(studentProgress.updatedAt, lookbackStart),
          ne(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
        )
      ),
    db
      .select({ ts: dailyStudyTasks.completedAt })
      .from(dailyStudyTasks)
      .where(
        and(
          eq(dailyStudyTasks.profileUid, uid),
          eq(dailyStudyTasks.isCompleted, true),
          isNotNull(dailyStudyTasks.completedAt),
          gte(dailyStudyTasks.completedAt, lookbackStart)
        )
      ),
    db
      .select({ ts: aiMessages.createdAt })
      .from(aiMessages)
      .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
      .where(
        and(
          eq(aiConversations.profileUid, uid),
          eq(aiMessages.role, 'user'),
          gte(aiMessages.createdAt, lookbackStart)
        )
      ),
  ]);

  const hourlyScores = new Array<number>(24).fill(0);
  const hourlyCounts = new Array<number>(24).fill(0);
  const activeDayKeys = new Set<string>();
  let totalEvents = 0;

  const recordEvent = (ts: Date | null | undefined, weight: number) => {
    if (!ts) return;
    const local = getLocalClock(ts, tzOffsetMinutes);
    hourlyScores[local.hour] += weight;
    hourlyCounts[local.hour] += 1;
    activeDayKeys.add(local.dateKey);
    totalEvents += 1;
  };

  for (const row of attemptRows) {
    recordEvent(row.ts, 2);
  }
  for (const row of progressRows) {
    if (row.studyMinutes > 0) {
      recordEvent(row.ts, 2);
    }
  }
  for (const row of taskRows) {
    recordEvent(row.ts, 1);
  }
  for (const row of aiMessageRows) {
    recordEvent(row.ts, 1);
  }

  const hourlyDistribution: HourlyActivityBucket[] = hourlyScores.map((score, hour) => ({
    hour,
    label: formatHour(hour),
    score,
    events: hourlyCounts[hour],
  }));

  if (totalEvents < MIN_EVENTS_FOR_LEARNED_PATTERN) {
    return {
      windowStartHour: DEFAULT_PEAK_START_HOUR,
      windowEndHour: (DEFAULT_PEAK_START_HOUR + WINDOW_DURATION_HOURS) % 24,
      windowLabel: `${formatHour(DEFAULT_PEAK_START_HOUR)} – ${formatHour(
        DEFAULT_PEAK_START_HOUR + WINDOW_DURATION_HOURS
      )}`,
      source: 'DEFAULT_BASELINE',
      confidence: 'LOW',
      totalEventsAnalyzed: totalEvents,
      activeDaysAnalyzed: activeDayKeys.size,
      hourlyDistribution,
    };
  }

  let bestStartHour = DEFAULT_PEAK_START_HOUR;
  let bestWindowScore = -1;

  for (let start = 0; start < 24; start += 1) {
    let sum = 0;
    for (let offset = 0; offset < WINDOW_DURATION_HOURS; offset += 1) {
      sum += hourlyScores[(start + offset) % 24];
    }
    const tieAdjusted = sum + getPeakWindowPreferenceTieBreakerScore(start);
    if (tieAdjusted > bestWindowScore) {
      bestWindowScore = tieAdjusted;
      bestStartHour = start;
    }
  }

  const windowEndHour = (bestStartHour + WINDOW_DURATION_HOURS) % 24;
  return {
    windowStartHour: bestStartHour,
    windowEndHour,
    windowLabel: `${formatHour(bestStartHour)} – ${formatHour(windowEndHour)}`,
    source: 'LEARNED_HISTORY',
    confidence: totalEvents >= 15 && activeDayKeys.size >= 3 ? 'HIGH' : 'MEDIUM',
    totalEventsAnalyzed: totalEvents,
    activeDaysAnalyzed: activeDayKeys.size,
    hourlyDistribution,
  };
}

async function hasSentPeakReminderToday(
  uid: string,
  now: Date,
  executor: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  const startOfToday = getStartOfTodayUtc(now);
  const existing = await executor
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.profileUid, uid),
        gte(notifications.createdAt, startOfToday),
        or(
          ilike(notifications.title, 'Peak Study Window%'),
          ilike(notifications.title, 'Créneau optimal%'),
          ilike(notifications.title, 'ذروة المذاكرة%')
        )
      )
    )
    .limit(1);

  return existing.length > 0;
}

async function getNextPrioritySubject(uid: string): Promise<string | null> {
  const rows = await db
    .select({
      subjectName: subjects.name,
      masteryPercent: studentProgress.masteryPercent,
    })
    .from(studentProgress)
    .innerJoin(subjects, eq(studentProgress.subjectId, subjects.id))
    .where(
      and(
        eq(studentProgress.profileUid, uid),
        ne(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
      )
    )
    .orderBy(desc(studentProgress.updatedAt))
    .limit(12);

  if (rows.length === 0) return null;
  let weakest = rows[0];
  for (const row of rows) {
    if (row.masteryPercent < weakest.masteryPercent) {
      weakest = row;
    }
  }
  return weakest.subjectName;
}

function buildPeakReminderCopy(params: {
  lang: 'ar' | 'fr' | 'en';
  windowLabel: string;
  source: PeakWindowSource;
  snapshot: DailyStudyGoalSnapshot;
  streakDays: number;
  prioritySubject: string | null;
}): { title: string; body: string; linkPage: string } {
  const { lang, windowLabel, source, snapshot, streakDays, prioritySubject } = params;
  const pendingTask = snapshot.tasksToday.find((t) => !t.isCompleted) ?? null;

  const isExercises = snapshot.goalType === 'EXERCISES';
  const remainingCount = isExercises ? snapshot.remainingExercises : snapshot.remainingMinutes;
  const linkPage = isExercises
    ? 'practice-center'
    : pendingTask?.category === 'EXERCISE'
      ? 'practice-center'
      : pendingTask?.category === 'LESSON'
        ? 'my-learning'
        : 'dashboard';

  if (lang === 'ar') {
    const title = `ذروة المذاكرة · ${windowLabel}`;
    const remainingText = isExercises
      ? `يتبقى لك ${remainingCount} ${remainingCount === 1 ? 'تمرين' : 'تمارين'} لبلوغ هدفك اليومي (${snapshot.completedExercisesToday}/${snapshot.dailyGoalExercises}).`
      : `يتبقى لك ${remainingCount} دقيقة لبلوغ هدفك اليومي (${snapshot.loggedMinutesToday}/${snapshot.dailyGoalMinutes} د).`;
    const actionText = pendingTask
      ? `ابدأ بمهمتك التالية: "${pendingTask.title}".`
      : prioritySubject
        ? `ركّز الآن على مادة ${prioritySubject} لحماية سلسلتك (${streakDays} يوم).`
        : `حافظ على سلسلة التزامك (${streakDays} يوم) بجلسة سريعة الآن.`;
    const sourceText =
      source === 'LEARNED_HISTORY'
        ? 'هذا هو وقت نشاطك الأعلى حسب سجل دراستك.'
        : 'بدأت فترة المذاكرة المسائية المثالية لك.';
    return {
      title,
      body: `${sourceText} ${remainingText} ${actionText}`,
      linkPage,
    };
  }

  if (lang === 'fr') {
    const title = `Créneau optimal · ${windowLabel}`;
    const remainingText = isExercises
      ? `Il vous reste ${remainingCount} exercice${remainingCount > 1 ? 's' : ''} pour atteindre votre objectif du jour (${snapshot.completedExercisesToday}/${snapshot.dailyGoalExercises}).`
      : `Il vous reste ${remainingCount} min pour atteindre votre objectif du jour (${snapshot.loggedMinutesToday}/${snapshot.dailyGoalMinutes} min).`;
    const actionText = pendingTask
      ? `Commencez par : « ${pendingTask.title} ».`
      : prioritySubject
        ? `Priorisez ${prioritySubject} et protégez votre série de ${streakDays} jours.`
        : `Protégez votre série de ${streakDays} jours avec une session ciblée.`;
    const sourceText =
      source === 'LEARNED_HISTORY'
        ? 'Votre créneau de productivité maximale commence.'
        : 'Votre créneau d’étude du soir commence.';
    return {
      title,
      body: `${sourceText} ${remainingText} ${actionText}`,
      linkPage,
    };
  }

  const title = `Peak Study Window · ${windowLabel}`;
  const remainingText = isExercises
    ? `${remainingCount} exercise${remainingCount === 1 ? '' : 's'} left to hit today’s goal (${snapshot.completedExercisesToday}/${snapshot.dailyGoalExercises}).`
    : `${remainingCount} min left to hit today’s goal (${snapshot.loggedMinutesToday}/${snapshot.dailyGoalMinutes}m).`;
  const actionText = pendingTask
    ? `Start with "${pendingTask.title}".`
    : prioritySubject
      ? `Focus on ${prioritySubject} to keep your ${streakDays}-day streak alive.`
      : `Protect your ${streakDays}-day streak with a quick session now.`;
  const sourceText =
    source === 'LEARNED_HISTORY'
      ? 'Your peak study window is starting now.'
      : 'Your evening study window is starting now.';

  return {
    title,
    body: `${sourceText} ${remainingText} ${actionText}`,
    linkPage,
  };
}

export async function getUserPeakStudyWindowInsight(
  uid: string,
  options?: { tzOffsetMinutes?: number; now?: Date }
): Promise<PeakStudyWindowInsight | null> {
  const now = options?.now ?? new Date();
  const tzOffsetMinutes = sanitizeTzOffsetMinutes(options?.tzOffsetMinutes);

  const [accountRows, snapshot, peak, nudgeSentToday] = await Promise.all([
    db
      .select({
        preferredLang: profiles.preferredLang,
        notificationsJson: studentProfiles.notificationsJson,
      })
      .from(profiles)
      .leftJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
      .where(eq(profiles.uid, uid))
      .limit(1),
    getDailyStudyGoalSnapshot(uid),
    computePeakWindowFromHistory(uid, tzOffsetMinutes, now),
    hasSentPeakReminderToday(uid, now),
  ]);

  if (accountRows.length === 0) return null;

  const lang =
    accountRows[0].preferredLang === 'fr' || accountRows[0].preferredLang === 'en'
      ? accountRows[0].preferredLang
      : 'ar';
  const remindersEnabled = accountRows[0].notificationsJson?.ebbinghausReminders ?? true;
  const localClock = getLocalClock(now, tzOffsetMinutes);
  const minutesFromWindowStart = getMinutesFromWindowStart(
    localClock.minutesOfDay,
    peak.windowStartHour
  );
  const isWithinTriggerWindow =
    minutesFromWindowStart >= -LEAD_TIME_MINUTES &&
    minutesFromWindowStart <= WINDOW_DURATION_HOURS * 60;
  const minutesUntilWindowStart =
    minutesFromWindowStart <= 0 ? Math.abs(minutesFromWindowStart) : 1440 - minutesFromWindowStart;

  return {
    windowStartHour: peak.windowStartHour,
    windowEndHour: peak.windowEndHour,
    windowLabel: peak.windowLabel,
    source: peak.source,
    confidence: peak.confidence,
    totalEventsAnalyzed: peak.totalEventsAnalyzed,
    activeDaysAnalyzed: peak.activeDaysAnalyzed,
    currentLocalHour: localClock.hour,
    minutesFromWindowStart,
    isWithinTriggerWindow,
    nextWindowCountdownLabel: isWithinTriggerWindow
      ? formatCountdown(0, lang)
      : formatCountdown(minutesUntilWindowStart, lang),
    remindersEnabled,
    nudgeSentToday,
    goalReachedToday: snapshot.goalReached,
    progressPercentToday: snapshot.progressPercent,
    tzOffsetMinutes,
    hourlyDistribution: peak.hourlyDistribution,
  };
}

export async function evaluateAndTriggerPeakStudyReminder(
  uid: string,
  options?: {
    tzOffsetMinutes?: number;
    now?: Date;
    signal?: AbortSignal;
    beforeWrite?: () => Promise<void> | void;
  }
): Promise<SmartReminderEvaluationResult> {
  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Peak study reminder evaluation aborted.');
  }
  const now = options?.now ?? new Date();
  const tzOffsetMinutes = sanitizeTzOffsetMinutes(options?.tzOffsetMinutes);

  const [accountRows, snapshot, peak, alreadySentToday] = await Promise.all([
    db
      .select({
        preferredLang: profiles.preferredLang,
        isActive: profiles.isActive,
        studyStreakDays: studentProfiles.studyStreakDays,
        notificationsJson: studentProfiles.notificationsJson,
      })
      .from(profiles)
      .leftJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
      .where(eq(profiles.uid, uid))
      .limit(1),
    getDailyStudyGoalSnapshot(uid),
    computePeakWindowFromHistory(uid, tzOffsetMinutes, now),
    hasSentPeakReminderToday(uid, now),
  ]);

  const localClock = getLocalClock(now, tzOffsetMinutes);
  const minutesFromWindowStart = getMinutesFromWindowStart(
    localClock.minutesOfDay,
    peak.windowStartHour
  );
  const isWithinTriggerWindow =
    minutesFromWindowStart >= -LEAD_TIME_MINUTES &&
    minutesFromWindowStart <= WINDOW_DURATION_HOURS * 60;
  const minutesUntilWindowStart =
    minutesFromWindowStart <= 0 ? Math.abs(minutesFromWindowStart) : 1440 - minutesFromWindowStart;

  const account = accountRows[0];
  const lang: 'ar' | 'fr' | 'en' =
    account?.preferredLang === 'fr' || account?.preferredLang === 'en'
      ? account.preferredLang
      : 'ar';
  const remindersEnabled = account?.notificationsJson?.ebbinghausReminders ?? true;

  const insight: PeakStudyWindowInsight = {
    windowStartHour: peak.windowStartHour,
    windowEndHour: peak.windowEndHour,
    windowLabel: peak.windowLabel,
    source: peak.source,
    confidence: peak.confidence,
    totalEventsAnalyzed: peak.totalEventsAnalyzed,
    activeDaysAnalyzed: peak.activeDaysAnalyzed,
    currentLocalHour: localClock.hour,
    minutesFromWindowStart,
    isWithinTriggerWindow,
    nextWindowCountdownLabel: isWithinTriggerWindow
      ? formatCountdown(0, lang)
      : formatCountdown(minutesUntilWindowStart, lang),
    remindersEnabled,
    nudgeSentToday: alreadySentToday,
    goalReachedToday: snapshot.goalReached,
    progressPercentToday: snapshot.progressPercent,
    tzOffsetMinutes,
    hourlyDistribution: peak.hourlyDistribution,
  };

  if (!account || !account.isActive) {
    return {
      insight,
      notificationCreated: false,
      notification: null,
      reason: 'USER_NOT_FOUND',
    };
  }

  if (!remindersEnabled) {
    return {
      insight,
      notificationCreated: false,
      notification: null,
      reason: 'REMINDERS_DISABLED',
    };
  }

  if (snapshot.goalReached) {
    return {
      insight,
      notificationCreated: false,
      notification: null,
      reason: 'GOAL_ALREADY_REACHED',
    };
  }

  if (alreadySentToday) {
    return {
      insight,
      notificationCreated: false,
      notification: null,
      reason: 'ALREADY_NOTIFIED_TODAY',
    };
  }

  if (!isWithinTriggerWindow) {
    return {
      insight,
      notificationCreated: false,
      notification: null,
      reason: 'OUTSIDE_PEAK_WINDOW',
    };
  }

  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Peak study reminder aborted before notification write.');
  }
  if (options?.beforeWrite) {
    await options.beforeWrite();
  }

  const prioritySubject = await getNextPrioritySubject(uid);
  const copy = buildPeakReminderCopy({
    lang,
    windowLabel: peak.windowLabel,
    source: peak.source,
    snapshot,
    streakDays: account.studyStreakDays ?? 1,
    prioritySubject,
  });

  // Acquire per-user PostgreSQL advisory xact lock so concurrent scheduler replicas
  // or parallel triggers can never emit duplicate daily peak study reminders.
  const txOutcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`peak_reminder:${uid}`}))`);

    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Peak study reminder aborted inside transaction.');
    }

    const sentInsideLock = await hasSentPeakReminderToday(uid, now, tx);
    if (sentInsideLock) {
      return { created: null as typeof notifications.$inferSelect | null, alreadySent: true };
    }

    const [inserted] = await tx
      .insert(notifications)
      .values({
        profileUid: uid,
        category: 'STUDY',
        title: copy.title,
        body: copy.body,
        linkPage: copy.linkPage,
        isRead: false,
      })
      .returning();

    return { created: inserted ?? null, alreadySent: false };
  });

  if (txOutcome.alreadySent || !txOutcome.created) {
    return {
      insight: {
        ...insight,
        nudgeSentToday: true,
      },
      notificationCreated: false,
      notification: null,
      reason: 'ALREADY_NOTIFIED_TODAY',
    };
  }

  return {
    insight: {
      ...insight,
      nudgeSentToday: true,
    },
    notificationCreated: true,
    notification: txOutcome.created,
    reason: 'TRIGGERED',
  };
}

export async function runAutomatedPeakReminderSweep(options?: {
  signal?: AbortSignal;
  beforeEachStudent?: () => Promise<void> | void;
}): Promise<{
  evaluated: number;
  triggered: number;
}> {
  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Peak study reminder sweep aborted.');
  }

  const activeStudents = await db
    .select({ uid: profiles.uid })
    .from(profiles)
    .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
    .where(and(eq(profiles.isActive, true), eq(studentProfiles.onboardingCompleted, true)));

  let evaluated = 0;
  let triggered = 0;

  for (const student of activeStudents) {
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Peak study reminder sweep aborted.');
    }
    if (options?.beforeEachStudent) {
      await options.beforeEachStudent();
    }

    try {
      evaluated += 1;
      const result = await evaluateAndTriggerPeakStudyReminder(student.uid, {
        signal: options?.signal,
        beforeWrite: options?.beforeEachStudent,
      });
      if (result.notificationCreated) {
        triggered += 1;
      }
    } catch (error) {
      // Never swallow lease-loss, timeout, or shutdown cancellation errors
      if (
        options?.signal?.aborted ||
        (error instanceof Error &&
          (error.name === 'SchedulerLeaseLostError' ||
            error.name === 'SchedulerLeaseUncertainError' ||
            error.name === 'SchedulerJobTimeoutError' ||
            error.name === 'SchedulerShutdownError'))
      ) {
        throw error;
      }
      logger.error('peak_study_reminder_sweep_failed', { uid: student.uid, error });
    }
  }

  return { evaluated, triggered };
}
