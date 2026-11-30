import { and, count, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  dailyStudyTasks,
  quizAttempts,
  studentProfiles,
  studentProgress,
} from './schema.ts';
import { DAILY_GOAL_CONFIG_TAG, getDailyStudyGoalTrends } from './dashboard.ts';
import { sanitizeTzOffsetMinutes } from '../services/peakStudyReminderService.ts';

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
  bestStreak30d: number;
  goalsMet30d: number;
  goalsMetDatesDesc: string[];
  goalsMetIsoDesc: string[];
  totalStudyMinutes: number;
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
  latestProgressIso: string | null;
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

function getLocalClockInfo(ts: Date, tzOffsetMinutes: number): {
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
  // Study Habits & Historical Patterns (from student_progress)
  {
    id: 'early-bird',
    title: 'Early Bird',
    arabicTitle: 'طائر البكور',
    description: 'Log study activity in student_progress during morning focus hours (05:00–09:59).',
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
    description: 'Log at least 60 focused minutes in a single session or day in student_progress.',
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
    description: 'Complete a late-evening revision session in student_progress (21:00–02:59).',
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
    description: 'Stay ahead of the syllabus by studying on Friday or Saturday in student_progress.',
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
    description: 'Build active mastery records across at least 3 distinct subjects in student_progress.',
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
    description: 'Study or master 3 official exam papers tracked inside student_progress.',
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
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestProgressIso,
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
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestProgressIso,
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
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestProgressIso,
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
    getUnlockedAtIso: (m) => m.goalsMetIsoDesc[0] ?? m.latestProgressIso,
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
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreak30d),
    getUnlockedAtIso: (m) => m.latestProgressIso,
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
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreak30d),
    getUnlockedAtIso: (m) => m.latestProgressIso,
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
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreak30d),
    getUnlockedAtIso: (m) => m.latestProgressIso,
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
    getCurrentValue: (m) => Math.max(m.streakDays, m.bestStreak30d),
    getUnlockedAtIso: (m) => m.latestProgressIso,
  },

  // Academic Consistency & Volume Badges
  {
    id: 'first-focus-hour',
    title: 'First Focus Hour',
    arabicTitle: 'ساعة التركيز الأولى',
    description: 'Log 60 cumulative minutes of focused study sessions, lessons, or drills.',
    category: 'CONSISTENCY',
    tier: 'BRONZE',
    iconKey: 'clock',
    points: 50,
    targetValue: 60,
    unitLabel: 'min logged',
    getCurrentValue: (m) => m.totalStudyMinutes,
    getUnlockedAtIso: (m) => m.latestProgressIso,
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
    getUnlockedAtIso: (m) => m.latestProgressIso,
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
    getCurrentValue: (m) => m.totalExercisesCompleted,
    getUnlockedAtIso: (m) => m.latestProgressIso,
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
    getUnlockedAtIso: (m) => m.latestProgressIso,
  },
];

export async function getStudentAchievements(
  uid: string,
  rawTzOffsetMinutes?: number
): Promise<StudentAchievementsPayload> {
  try {
    const tzOffsetMinutes = sanitizeTzOffsetMinutes(rawTzOffsetMinutes);

    const [profileRows, trends30d, allProgressRows, allAttemptCountRows, completedTasksRows] =
      await Promise.all([
        db
          .select({
            studyStreakDays: studentProfiles.studyStreakDays,
          })
          .from(studentProfiles)
          .where(eq(studentProfiles.profileUid, uid))
          .limit(1),
        getDailyStudyGoalTrends(uid, 30),
        db
          .select({
            subjectId: studentProgress.subjectId,
            examId: studentProgress.examId,
            lessonId: studentProgress.lessonId,
            studyMinutes: studentProgress.studyMinutes,
            weakTopicTag: studentProgress.weakTopicTag,
            lastAccessedAt: studentProgress.lastAccessedAt,
            updatedAt: studentProgress.updatedAt,
          })
          .from(studentProgress)
          .where(eq(studentProgress.profileUid, uid))
          .orderBy(desc(studentProgress.updatedAt)),
        db
          .select({
            total: count(),
          })
          .from(quizAttempts)
          .where(eq(quizAttempts.profileUid, uid)),
        db
          .select({
            category: dailyStudyTasks.category,
            estimatedMinutes: dailyStudyTasks.estimatedMinutes,
          })
          .from(dailyStudyTasks)
          .where(and(eq(dailyStudyTasks.profileUid, uid), eq(dailyStudyTasks.isCompleted, true))),
      ]);

    const streakDays = Math.max(0, profileRows[0]?.studyStreakDays ?? 0);
    const goalsMetPoints = trends30d.points.filter((pt) => pt.goalReached);
    const goalsMetDatesDesc = goalsMetPoints.map((pt) => pt.shortLabel).reverse();
    const goalsMetIsoDesc = goalsMetPoints
      .map((pt) => `${pt.dateKey}T23:59:00.000Z`)
      .reverse();

    let progressMinutesAllTime = 0;
    let morningSessionsCount = 0;
    let latestMorningIso: string | null = null;
    let nightSessionsCount = 0;
    let latestNightIso: string | null = null;
    let weekendSessionsCount = 0;
    let latestWeekendIso: string | null = null;
    let maxSingleRowMinutes = 0;
    let latestMarathonRowIso: string | null = null;
    let latestProgressIso: string | null = null;
    let latestSubjectIso: string | null = null;
    let latestExamIso: string | null = null;

    const distinctSubjects = new Set<number>();
    const distinctExams = new Set<number>();

    for (const row of allProgressRows) {
      if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;

      const mins = Math.max(0, row.studyMinutes || 0);
      progressMinutesAllTime += mins;

      const eventTs = row.updatedAt ?? row.lastAccessedAt;
      const eventIso = eventTs ? eventTs.toISOString() : null;
      if (!latestProgressIso && eventIso) {
        latestProgressIso = eventIso;
      }

      if (row.subjectId !== null) {
        distinctSubjects.add(row.subjectId);
        if (!latestSubjectIso && eventIso) {
          latestSubjectIso = eventIso;
        }
      }

      if (row.examId !== null) {
        distinctExams.add(row.examId);
        if (!latestExamIso && eventIso) {
          latestExamIso = eventIso;
        }
      }

      if (mins > maxSingleRowMinutes) {
        maxSingleRowMinutes = mins;
        if (mins >= 60 && eventIso) {
          latestMarathonRowIso = eventIso;
        }
      }

      const hasStudySignal =
        mins > 0 || row.lessonId !== null || row.examId !== null || row.subjectId !== null;
      if (hasStudySignal && eventTs) {
        const local = getLocalClockInfo(eventTs, tzOffsetMinutes);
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

    const bestDayInTrends = trends30d.points.reduce(
      (best, pt) => (pt.minutesLogged > best.minutesLogged ? pt : best),
      { dateKey: '', minutesLogged: 0 }
    );
    const maxSessionOrDayMinutes = Math.max(maxSingleRowMinutes, bestDayInTrends.minutesLogged);
    const latestMarathonIso =
      latestMarathonRowIso ??
      (bestDayInTrends.minutesLogged >= 60 && bestDayInTrends.dateKey
        ? `${bestDayInTrends.dateKey}T20:00:00.000Z`
        : null);

    const taskMinutesAllTime = completedTasksRows.reduce(
      (sum, t) => sum + Math.max(0, t.estimatedMinutes || 0),
      0
    );
    const exerciseTasksCount = completedTasksRows.filter((t) => t.category === 'EXERCISE').length;

    const totalStudyMinutes = Math.max(
      trends30d.summary.totalMinutesLogged,
      progressMinutesAllTime + taskMinutesAllTime
    );
    const totalExercisesCompleted = Math.max(
      trends30d.summary.totalExercisesCompleted,
      Number(allAttemptCountRows[0]?.total ?? 0) + exerciseTasksCount
    );

    const metrics: StudentBadgeMetrics = {
      streakDays,
      bestStreak30d: trends30d.summary.bestStreakInPeriod,
      goalsMet30d: trends30d.summary.daysGoalMet,
      goalsMetDatesDesc,
      goalsMetIsoDesc,
      totalStudyMinutes,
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
      distinctExamsStudiedCount: distinctExams.size,
      latestExamIso,
      latestProgressIso,
    };

    const badges: AchievementBadgeItem[] = BADGE_CATALOG.map((bp) => {
      const currentValue = Math.max(0, bp.getCurrentValue(metrics));
      const unlocked = currentValue >= bp.targetValue;
      const progressPercent = Math.min(
        100,
        Math.round((currentValue / Math.max(1, bp.targetValue)) * 100)
      );
      const unlockedAtIso = unlocked ? bp.getUnlockedAtIso?.(metrics) ?? latestProgressIso : null;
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
        currentStreakDays: streakDays,
        bestStreakInPeriod: trends30d.summary.bestStreakInPeriod,
        goalsMetLast30Days: trends30d.summary.daysGoalMet,
        totalMinutesLogged: totalStudyMinutes,
        totalExercisesCompleted,
        nextBadgeToUnlock: lockedBadges[0] ?? null,
        featuredBadges,
        recentBadges,
      },
      badges,
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Database error in getStudentAchievements:', error);
    throw new Error('Unable to load student achievements.', { cause: error });
  }
}
