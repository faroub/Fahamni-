import { apiFetch } from '../lib/api';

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

export interface StudentAchievementsResponse {
  summary: StudentAchievementsSummary;
  badges: AchievementBadgeItem[];
  generatedAt: string;
}

export async function fetchStudentAchievements(): Promise<StudentAchievementsResponse> {
  const res = await apiFetch('/api/achievements');
  const json = await res.json();
  if (!res.ok) {
    throw new Error(json.error || 'Unable to load student achievements.');
  }
  return json as StudentAchievementsResponse;
}
