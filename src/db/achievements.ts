import { and, count, eq } from 'drizzle-orm';
import { db } from './index.ts';
import {
  dailyStudyTasks,
  quizAttempts,
  studentProfiles,
  studentProgress,
} from './schema.ts';
import { DAILY_GOAL_CONFIG_TAG, getDailyStudyGoalTrends } from './dashboard.ts';

export type AchievementCategory = 'DAILY_GOALS' | 'STREAKS' | 'CONSISTENCY';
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
  | 'compass';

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
}

export interface StudentAchievementsPayload {
  summary: StudentAchievementsSummary;
  badges: AchievementBadgeItem[];
  generatedAt: string;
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
}

interface StudentBadgeMetrics {
  streakDays: number;
  bestStreak30d: number;
  goalsMet30d: number;
  goalsMetDatesDesc: string[];
  totalStudyMinutes: number;
  totalExercisesCompleted: number;
  completedTasksCount: number;
}

const BADGE_CATALOG: BadgeBlueprint[] = [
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
  },
];

export async function getStudentAchievements(uid: string): Promise<StudentAchievementsPayload> {
  try {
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
            studyMinutes: studentProgress.studyMinutes,
            weakTopicTag: studentProgress.weakTopicTag,
          })
          .from(studentProgress)
          .where(eq(studentProgress.profileUid, uid)),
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
    const goalsMetDatesDesc = trends30d.points
      .filter((pt) => pt.goalReached)
      .map((pt) => pt.shortLabel)
      .reverse();

    const progressMinutesAllTime = allProgressRows.reduce((sum, row) => {
      if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) return sum;
      return sum + Math.max(0, row.studyMinutes || 0);
    }, 0);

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
      totalStudyMinutes,
      totalExercisesCompleted,
      completedTasksCount: completedTasksRows.length,
    };

    const badges: AchievementBadgeItem[] = BADGE_CATALOG.map((bp) => {
      const currentValue = Math.max(0, bp.getCurrentValue(metrics));
      const unlocked = currentValue >= bp.targetValue;
      const progressPercent = Math.min(
        100,
        Math.round((currentValue / Math.max(1, bp.targetValue)) * 100)
      );
      const unlockedDateLabel = unlocked
        ? bp.getUnlockedDate?.(metrics) ?? 'Earned'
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
      };
    });

    const unlockedBadges = badges.filter((b) => b.unlocked);
    const lockedBadges = badges
      .filter((b) => !b.unlocked)
      .sort((a, b) => b.progressPercent - a.progressPercent || a.targetValue - b.targetValue);

    const totalPoints = unlockedBadges.reduce((sum, b) => sum + b.points, 0);
    const maxPoints = badges.reduce((sum, b) => sum + b.points, 0);

    // Showcase up to 4 badges on the Dashboard widget: prioritize unlocked badges, then closest locked ones
    const featuredBadges = [...unlockedBadges.slice(0, 4)];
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
      },
      badges,
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Database error in getStudentAchievements:', error);
    throw new Error('Unable to load student achievements.', { cause: error });
  }
}
