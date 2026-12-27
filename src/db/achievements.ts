import { and, count, desc, eq, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  dailyStudyTasks,
  exams,
  quizAttempts,
  studentProgress,
  subjects,
} from './schema.ts';
import { getDailyStudyGoalTrends } from './dashboard.ts';
import { sanitizeTzOffsetMinutes } from '../services/peakStudyReminderService.ts';
import {
  VERIFIED_GRADED_ATTEMPT_TYPES,
  aggregateActivitiesByUtcDate,
  getAccurateStreaksForUser,
  loadUnifiedStudyActivitiesForUser,
  resolveCanonicalSubject,
} from '../services/learningAnalyticsService.ts';

export type AchievementCategory = 'DAILY_GOALS' | 'STREAKS' | 'CONSISTENCY' | 'STUDY_HABITS';
export type AchievementTier = 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM';
export type AchievementIconKey =
  | 'target'
  | 'flame'
  | 'trophy'
  | 'award'
  | 'zap'
  | 'star'
  | 'shield'
  | 'crown'
  | 'clock'
  | 'check-circle'
  | 'book-open'
  | 'compass'
  | 'sunrise'
  | 'moon'
  | 'timer'
  | 'layers'
  | 'file-check'
  | 'calendar';

export interface AchievementBadgeItem {
  id: string;
  title: string;
  arabicTitle: string;
  description: string;
  category: AchievementCategory;
  tier: AchievementTier;
  iconKey: AchievementIconKey;
  points: number;
  currentValue: number;
  targetValue: number;
  unitLabel: string;
  progressPercent: number;
  unlocked: boolean;
  unlockedDateLabel: string | null;
  unlockedAtIso: string | null;
}

export interface StudentAchievementsSummary {
  unlockedCount: number;
  totalCount: number;
  completionPercent: number;
  totalPoints: number;
  maxPoints: number;
  currentStreakDays: number;
  bestStreakInPeriod: number;
  goalsMetLast30Days: number;
  totalMinutesLogged: number;
  totalExercisesCompleted: number;
  nextBadgeToUnlock: AchievementBadgeItem | null;
  featuredBadges: AchievementBadgeItem[];
  recentBadges: AchievementBadgeItem[];
}

export interface StudentAchievementsPayload {
  summary: StudentAchievementsSummary;
  badges: AchievementBadgeItem[];
  generatedAt: string;
}

interface StudentBadgeMetrics {
  streakDays: number;
  bestStreakAllTime: number;
  goalsMet30d: number;
  goalsMetDatesDesc: string[];
  goalsMetIsoDesc: string[];
  totalStudyMinutes: number;
  verifiedGradedAttemptsCount: number;
  totalExercisesCompleted: number;
  completedTasksCount: number;
  morningSessionsCount: number;
  latestMorningIso: string | null;
  nightSessionsCount: number;
  latestNightIso: string | null;
  maxSessionOrDayMinutes: number;
  latestMarathonIso: string | null;
  distinctSubjectsCount: number;
  latestSubjectIso: string | null;
  weekendSessionsCount: number;
  latestWeekendIso: string | null;
  distinctExamsStudiedCount: number;
  latestExamIso: string | null;
  latestActivityIso: string | null;
}

interface BadgeBlueprint {
  id: string;
  title: string;
  arabicTitle: string;
  description: string;
  category: AchievementCategory;
  tier: AchievementTier;
  iconKey: AchievementIconKey;
  points: number;
  targetValue: number;
  unitLabel: string;
  getCurrentValue: (metrics: StudentBadgeMetrics) => number;
  getUnlockedDate?: (metrics: StudentBadgeMetrics) => string | null;
  getUnlockedAtIso?: (metrics: StudentBadgeMetrics) => string | null;
}

function formatShortUtcDateLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  try {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return null;
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  } catch {
    return null;
  }
}

function getLocalClockInfo(
  ts: Date,
  tzOffsetMinutes: number
): {
  hour: number;
  dayOfWeek: number;
  dateKey: string;
} {
  const shifted = new Date(ts.getTime() + tzOffsetMinutes * 60_000);
  return {
    hour: shifted.getUTCHours(),
    dayOfWeek: shifted.getUTCDay(), // 0 = Sun ... 5 = Fri, 6 = Sat
    dateKey: shifted.toISOString().slice(0, 10),
  };
}

const BADGE_CATALOG: BadgeBlueprint[] = [
  // Study Habits & Verified Activity Patterns
  {
    id: 'early-bird',
    title: 'Early Bird',
    arabicTitle: 'طائر البكور',
    description: 'Complete a timed study session, lesson, or exercise during morning focus hours (05:00–09:59).',
    category: 'STUDY_HABITS',
    tier: 'BRONZE',
    iconKey: 'sunrise',
    points: 75,
    targetValue: 1,
    unitLabel: 'morning session',
    getCurrentValue: (m) => m.morningSessionsCount,
    getUnlockedDate: (m) => formatShortUtcDateLabel(m.latestMorningIso) ?? 'Earned',
    getUnlockedAtIso: (m) => m.latestMorningIso,
  },
  {
    id: 'marathon-session',
    title: 'Marathon',
    arabicTitle: 'ماراثون المراجعة',
    description: 'Log at least 60 focused minutes in a single session or single UTC calendar day.',
    category: 'STUDY_HABITS',
    tier: 'GOLD',
    iconKey: 'timer',
    points: 150,
    targetValue: 60,
    unitLabel: 'min peak',
    getCurrentValue: (m) => m.maxSessionOrDayMinutes,
    getUnlockedDate: (m) => formatShortUtcDateLabel(m.latestMarathonIso) ?? 'Earned',
    getUnlockedAtIso: (m) => m.latestMarathonIso,
  },
  {
    id: 'night-owl',
    title: 'Night Owl',
    arabicTitle: 'ساهر التميز',
    description: 'Complete a late-evening revision activity during night hours (21:00–02:59).',
    category: 'STUDY_HABITS',
    tier: 'BRONZE',
    iconKey: 'moon',
    points: 75,
    targetValue: 1,
    unitLabel: 'evening session',
    getCurrentValue: (m) => m.nightSessionsCount,
    getUnlockedDate: (m) => formatShortUtcDateLabel(m.latestNightIso) ?? 'Earned',
    getUnlockedAtIso: (m) => m.latestNightIso,
  },
  {
    id: 'weekend-warrior',
    title: 'Weekend Warrior',
    arabicTitle: 'مثابرة نهاية الأسبوع',
    description: 'Stay ahead of the syllabus by completing recorded study activity on Friday or Saturday.',
    category: 'STUDY_HABITS',
    tier: 'SILVER',
    iconKey: 'calendar',
    points: 100,
    targetValue: 1,
    unitLabel: 'weekend session',
    getCurrentValue: (m) => m.weekendSessionsCount,
    getUnlockedDate: (m) => formatShortUtcDateLabel(m.latestWeekendIso) ?? 'Earned',
    getUnlockedAtIso: (m) => m.latestWeekendIso,
  },
  {
    id: 'subject-explorer',
    title: 'Multi-Subject Explorer',
    arabicTitle: 'مستكشف المواد',
    description: 'Record real learning activity across at least 3 distinct curriculum subjects.',
    category: 'STUDY_HABITS',
    tier: 'SILVER',
    iconKey: 'layers',
    points: 125,
    targetValue: 3,
    unitLabel: 'subjects',
    getCurrentValue: (m) => m.distinctSubjectsCount,
    getUnlockedDate: (m) => formatShortUtcDateLabel(m.latestSubjectIso) ?? 'Earned',
    getUnlockedAtIso: (m) => m.latestSubjectIso,
  },
  {
    id: 'exam-vault-scholar',
    title: 'ONEC Paper Scholar',
    arabicTitle: 'باحث المواضيع الرسمية',
    description: 'Study or master 3 published official exam papers from the ONEC archive.',
    category: 'STUDY_HABITS',
    tier: 'GOLD',
    iconKey: 'file-check',
    points: 150,
    targetValue: 3,
    unitLabel: 'exams studied',
    getCurrentValue: (m) => m.distinctExamsStudiedCount,
    getUnlockedDate: (m) => formatShortUtcDateLabel(m.latestExamIso) ?? 'Earned',
    getUnlockedAtIso: (m) => m.latestExamIso,
  },

  // Daily Goal Consistency Badges
  {
    id: 'first-daily-goal',
    title: 'First Daily Target',
    arabicTitle: 'أول هدف يومي',
    description: 'Reach 100% of your daily study goal for the first time.',
    category: 'DAILY_GOALS',
    tier: 'BRONZE',
    iconKey: 'target',
    points: 50,
    targetValue: 1,
    unitLabel: 'goal met',
    getCurrentValue: (m) => m.goalsMet30d,
    getUnlockedDate: (m) => m.goalsMetDatesDesc[m.goalsMetDatesDesc.length - 1] ?? null,
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestActivityIso,
  },
  {
    id: 'three-daily-goals',
    title: '3-Day Goal Hat-Trick',
    arabicTitle: 'ثلاثية الأهداف اليومية',
    description: 'Complete your daily study target on 3 separate days in a month.',
    category: 'DAILY_GOALS',
    tier: 'SILVER',
    iconKey: 'zap',
    points: 100,
    targetValue: 3,
    unitLabel: 'goals met',
    getCurrentValue: (m) => m.goalsMet30d,
    getUnlockedDate: (m) =>
      m.goalsMetDatesDesc.length >= 3
        ? m.goalsMetDatesDesc[m.goalsMetDatesDesc.length - 3]
        : null,
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestActivityIso,
  },
  {
    id: 'weekly-pace-setter',
    title: 'Weekly Pace Setter',
    arabicTitle: 'إيقاع أسبوعي ثابت',
    description: 'Hit your defined daily study goal on 7 days within 30 days.',
    category: 'DAILY_GOALS',
    tier: 'GOLD',
    iconKey: 'award',
    points: 150,
    targetValue: 7,
    unitLabel: 'goals met',
    getCurrentValue: (m) => m.goalsMet30d,
    getUnlockedDate: (m) =>
      m.goalsMetDatesDesc.length >= 7
        ? m.goalsMetDatesDesc[m.goalsMetDatesDesc.length - 7]
        : null,
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestActivityIso,
  },
  {
    id: 'monthly-discipline-master',
    title: 'BAC Discipline Master',
    arabicTitle: 'انضباط البكالوريا الذهبي',
    description: 'Achieve your daily study goal on 20 days within a 30-day period.',
    category: 'DAILY_GOALS',
    tier: 'PLATINUM',
    iconKey: 'crown',
    points: 250,
    targetValue: 20,
    unitLabel: 'goals met',
    getCurrentValue: (m) => m.goalsMet30d,
    getUnlockedDate: (m) =>
      m.goalsMetDatesDesc.length >= 20
        ? m.goalsMetDatesDesc[m.goalsMetDatesDesc.length - 20]
        : null,
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestActivityIso,
  },

  // Study Streak Milestone Badges
  {
    id: 'streak-3-days',
    title: 'Momentum Spark',
    arabicTitle: 'شرارة الاستمرار',
    description: 'Maintain an unbroken 3-day study streak on FAHAMNI.',
    category: 'STREAKS',
    tier: 'BRONZE',
    iconKey: 'flame',
    points: 50,
    targetValue: 3,
    unitLabel: 'day streak',
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreakAllTime),
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
  {
    id: 'streak-7-days',
    title: '7-Day Scholar',
    arabicTitle: 'مثابرة أسبوع كامل',
    description: 'Study consistently for 7 consecutive days without missing a beat.',
    category: 'STREAKS',
    tier: 'SILVER',
    iconKey: 'shield',
    points: 100,
    targetValue: 7,
    unitLabel: 'day streak',
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreakAllTime),
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
  {
    id: 'streak-14-days',
    title: 'Fortnight Champion',
    arabicTitle: 'بطل الأسبوعين',
    description: 'Sustain a 14-day consecutive study streak toward your exam target.',
    category: 'STREAKS',
    tier: 'GOLD',
    iconKey: 'star',
    points: 175,
    targetValue: 14,
    unitLabel: 'day streak',
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreakAllTime),
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
  {
    id: 'streak-30-days',
    title: '30-Day ONEC Legend',
    arabicTitle: 'أسطورة الشهر الدراسي',
    description: 'Complete an unbroken 30-day study streak with elite exam readiness.',
    category: 'STREAKS',
    tier: 'PLATINUM',
    iconKey: 'trophy',
    points: 300,
    targetValue: 30,
    unitLabel: 'day streak',
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreakAllTime),
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },

  // Academic Consistency & Volume Badges
  {
    id: 'first-focus-hour',
    title: 'First Focus Hour',
    arabicTitle: 'ساعة التركيز الأولى',
    description: 'Log 60 cumulative minutes of verified study sessions, lessons, or drills.',
    category: 'CONSISTENCY',
    tier: 'BRONZE',
    iconKey: 'clock',
    points: 50,
    targetValue: 60,
    unitLabel: 'min logged',
    getCurrentValue: (m) => m.totalStudyMinutes,
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
  {
    id: 'checklist-finisher',
    title: 'Checklist Finisher',
    arabicTitle: 'منجز المهام اليومية',
    description: 'Check off 5 planned daily study tasks from your Dashboard checklist.',
    category: 'CONSISTENCY',
    tier: 'SILVER',
    iconKey: 'check-circle',
    points: 100,
    targetValue: 5,
    unitLabel: 'tasks done',
    getCurrentValue: (m) => m.completedTasksCount,
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
  {
    id: 'exercise-sprinter',
    title: 'Exercise Sprinter',
    arabicTitle: 'عدّاء التمارين التطبيقية',
    description: 'Complete 10 graded practice exercises or timed exam drills.',
    category: 'CONSISTENCY',
    tier: 'GOLD',
    iconKey: 'compass',
    points: 150,
    targetValue: 10,
    unitLabel: 'exercises',
    getCurrentValue: (m) => m.verifiedGradedAttemptsCount,
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
  {
    id: 'deep-scholar-10h',
    title: '10-Hour Deep Scholar',
    arabicTitle: 'عشر ساعات من التميز',
    description: 'Accumulate 600+ minutes of dedicated curriculum study and revision.',
    category: 'CONSISTENCY',
    tier: 'PLATINUM',
    iconKey: 'book-open',
    points: 250,
    targetValue: 600,
    unitLabel: 'min logged',
    getCurrentValue: (m) => m.totalStudyMinutes,
    getUnlockedAtIso: (m) => m.latestActivityIso,
  },
];

export async function getStudentAchievements(
  uid: string,
  rawTzOffsetMinutes?: number,
  nowOverride?: Date
): Promise<StudentAchievementsPayload> {
  try {
    const now = nowOverride ?? new Date();
    const tzOffsetMinutes = sanitizeTzOffsetMinutes(rawTzOffsetMinutes);

    const [
      trends30d,
      allSubjects,
      publishedExamRows,
      examProgressRows,
      verifiedAttemptCountRows,
      completedTasksRows,
    ] = await Promise.all([
      getDailyStudyGoalTrends(uid, 30, now),
      db
        .select({
          id: subjects.id,
          code: subjects.code,
          name: subjects.name,
          arabicName: subjects.arabicName,
          coefficient: subjects.coefficient,
          colorToken: subjects.colorToken,
        })
        .from(subjects),
      db
        .select({ id: exams.id })
        .from(exams)
        .where(eq(exams.publicationStatus, 'PUBLISHED')),
      db
        .select({
          examId: studentProgress.examId,
          updatedAt: studentProgress.updatedAt,
          lastAccessedAt: studentProgress.lastAccessedAt,
        })
        .from(studentProgress)
        .where(eq(studentProgress.profileUid, uid))
        .orderBy(desc(studentProgress.updatedAt)),
      db
        .select({ total: count() })
        .from(quizAttempts)
        .where(
          and(
            eq(quizAttempts.profileUid, uid),
            inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES])
          )
        ),
      db
        .select({
          id: dailyStudyTasks.id,
          category: dailyStudyTasks.category,
        })
        .from(dailyStudyTasks)
        .where(and(eq(dailyStudyTasks.profileUid, uid), eq(dailyStudyTasks.isCompleted, true))),
    ]);

    const publishedExamIds = new Set(publishedExamRows.map((e) => e.id));

    // Authoritative deduplicated activity stream (excludes subject aggregate caches & estimated AI time)
    const allActivities = await loadUnifiedStudyActivitiesForUser(uid, {
      untilDate: now,
      subjectList: allSubjects,
    });

    const streaks = await getAccurateStreaksForUser(uid, {
      goalType: trends30d.goalType,
      targetMinutes: trends30d.dailyGoalMinutes,
      targetExercises: trends30d.dailyGoalExercises,
      now,
      preloadedActivities: allActivities,
    });

    const dailyBuckets = aggregateActivitiesByUtcDate(allActivities);

    const goalsMetPoints = trends30d.points.filter((pt) => pt.goalReached);
    const goalsMetDatesDesc = goalsMetPoints.map((pt) => pt.shortLabel).reverse();
    const goalsMetIsoDesc = goalsMetPoints
      .map((pt) => `${pt.dateKey}T23:59:00.000Z`)
      .reverse();

    let totalStudyMinutes = 0;
    let totalExercisesCompleted = 0;
    let morningSessionsCount = 0;
    let latestMorningIso: string | null = null;
    let nightSessionsCount = 0;
    let latestNightIso: string | null = null;
    let weekendSessionsCount = 0;
    let latestWeekendIso: string | null = null;
    let maxSingleEventMinutes = 0;
    let latestMarathonEventIso: string | null = null;
    let latestActivityIso: string | null = null;
    let latestSubjectIso: string | null = null;

    const distinctSubjects = new Set<number>();

    for (const act of allActivities) {
      totalStudyMinutes += act.durationMinutes;
      totalExercisesCompleted += act.exerciseCountDelta;

      const eventIso = act.occurredAt.toISOString();
      if (!latestActivityIso) {
        latestActivityIso = eventIso;
      }

      const resolvedSubId =
        act.subjectId ?? resolveCanonicalSubject(act.label, allSubjects)?.id ?? null;
      if (resolvedSubId !== null && (act.durationMinutes > 0 || act.exerciseCountDelta > 0)) {
        distinctSubjects.add(resolvedSubId);
        if (!latestSubjectIso) {
          latestSubjectIso = eventIso;
        }
      }

      if (act.durationMinutes > maxSingleEventMinutes) {
        maxSingleEventMinutes = act.durationMinutes;
        if (act.durationMinutes >= 60) {
          latestMarathonEventIso = eventIso;
        }
      }

      // Study-habit clock badges strictly require genuine recorded study duration > 0
      if (act.durationMinutes > 0) {
        const local = getLocalClockInfo(act.occurredAt, tzOffsetMinutes);
        if (local.hour >= 5 && local.hour < 10) {
          morningSessionsCount += 1;
          if (!latestMorningIso) latestMorningIso = eventIso;
        }
        if (local.hour >= 21 || local.hour < 3) {
          nightSessionsCount += 1;
          if (!latestNightIso) latestNightIso = eventIso;
        }
        if (local.dayOfWeek === 5 || local.dayOfWeek === 6) {
          weekendSessionsCount += 1;
          if (!latestWeekendIso) latestWeekendIso = eventIso;
        }
      }
    }

    // Peak single UTC calendar day across all-time deduplicated activity buckets
    let bestDayMinutes = 0;
    let bestDayKey = '';
    for (const [dateKey, bucket] of dailyBuckets.entries()) {
      if (bucket.actualMinutes > bestDayMinutes) {
        bestDayMinutes = bucket.actualMinutes;
        bestDayKey = dateKey;
      }
    }

    // Marathon unlocks ONLY from a true >= 60 min single event OR >= 60 min in one UTC calendar day
    const maxSessionOrDayMinutes = Math.max(maxSingleEventMinutes, bestDayMinutes);
    const latestMarathonIso =
      maxSessionOrDayMinutes >= 60
        ? latestMarathonEventIso ?? (bestDayKey ? `${bestDayKey}T20:00:00.000Z` : latestActivityIso)
        : null;

    // Official published exams studied (excludes DRAFT / ARCHIVED exams)
    const distinctPublishedExams = new Set<number>();
    let latestExamIso: string | null = null;
    for (const row of examProgressRows) {
      if (row.examId !== null && publishedExamIds.has(row.examId)) {
        distinctPublishedExams.add(row.examId);
        if (!latestExamIso) {
          const ts = row.updatedAt ?? row.lastAccessedAt;
          if (ts) latestExamIso = ts.toISOString();
        }
      }
    }

    const verifiedGradedAttemptsCount = Number(verifiedAttemptCountRows[0]?.total ?? 0);
    const bestStreakAllTime = Math.max(
      streaks.longestStreakDays,
      trends30d.summary.bestStreakInPeriod
    );

    const metrics: StudentBadgeMetrics = {
      streakDays: streaks.currentStreakDays,
      bestStreakAllTime,
      goalsMet30d: trends30d.summary.daysGoalMet,
      goalsMetDatesDesc,
      goalsMetIsoDesc,
      totalStudyMinutes,
      verifiedGradedAttemptsCount,
      totalExercisesCompleted,
      completedTasksCount: completedTasksRows.length,
      morningSessionsCount,
      latestMorningIso,
      nightSessionsCount,
      latestNightIso,
      maxSessionOrDayMinutes,
      latestMarathonIso,
      distinctSubjectsCount: distinctSubjects.size,
      latestSubjectIso,
      weekendSessionsCount,
      latestWeekendIso,
      distinctExamsStudiedCount: distinctPublishedExams.size,
      latestExamIso,
      latestActivityIso,
    };

    const badges: AchievementBadgeItem[] = BADGE_CATALOG.map((bp) => {
      const currentValue = Math.max(0, bp.getCurrentValue(metrics));
      const unlocked = currentValue >= bp.targetValue;
      const progressPercent = Math.min(
        100,
        Math.round((currentValue / Math.max(1, bp.targetValue)) * 100)
      );
      const unlockedAtIso = unlocked ? bp.getUnlockedAtIso?.(metrics) ?? latestActivityIso : null;
      const unlockedDateLabel = unlocked
        ? bp.getUnlockedDate?.(metrics) ?? formatShortUtcDateLabel(unlockedAtIso) ?? 'Earned'
        : null;

      return {
        id: bp.id,
        title: bp.title,
        arabicTitle: bp.arabicTitle,
        description: bp.description,
        category: bp.category,
        tier: bp.tier,
        iconKey: bp.iconKey,
        points: bp.points,
        currentValue: Math.min(currentValue, bp.targetValue),
        targetValue: bp.targetValue,
        unitLabel: bp.unitLabel,
        progressPercent,
        unlocked,
        unlockedDateLabel,
        unlockedAtIso,
      };
    });

    const unlockedBadges = badges
      .filter((b) => b.unlocked)
      .sort((a, b) => {
        const msA = a.unlockedAtIso ? new Date(a.unlockedAtIso).getTime() : 0;
        const msB = b.unlockedAtIso ? new Date(b.unlockedAtIso).getTime() : 0;
        if (msB !== msA) return msB - msA;
        return b.points - a.points;
      });

    const lockedBadges = badges
      .filter((b) => !b.unlocked)
      .sort((a, b) => b.progressPercent - a.progressPercent || a.targetValue - b.targetValue);

    const totalPoints = unlockedBadges.reduce((sum, b) => sum + b.points, 0);
    const maxPoints = badges.reduce((sum, b) => sum + b.points, 0);

    const recentBadges = unlockedBadges.slice(0, 4);
    const featuredBadges = [...recentBadges];
    if (featuredBadges.length < 4) {
      featuredBadges.push(...lockedBadges.slice(0, 4 - featuredBadges.length));
    }

    return {
      summary: {
        unlockedCount: unlockedBadges.length,
        totalCount: badges.length,
        completionPercent:
          badges.length > 0 ? Math.round((unlockedBadges.length / badges.length) * 100) : 0,
        totalPoints,
        maxPoints,
        currentStreakDays: streaks.currentStreakDays,
        bestStreakInPeriod: bestStreakAllTime,
        goalsMetLast30Days: trends30d.summary.daysGoalMet,
        totalMinutesLogged: totalStudyMinutes,
        totalExercisesCompleted,
        nextBadgeToUnlock: lockedBadges[0] ?? null,
        featuredBadges,
        recentBadges,
      },
      badges,
      generatedAt: now.toISOString(),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getStudentAchievements', error });
    throw new Error('Unable to load student achievements.', { cause: error });
  }
}
