import { apiFetch, parseApiJson } from '../lib/api';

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

export interface StudentAchievementsResponse {
  summary: StudentAchievementsSummary;
  badges: AchievementBadgeItem[];
  generatedAt: string;
}

export async function fetchStudentAchievements(): Promise<StudentAchievementsResponse> {
  const tzOffsetMinutes = -new Date().getTimezoneOffset();
  const res = await apiFetch(
    `/api/achievements?tzOffsetMinutes=${encodeURIComponent(String(tzOffsetMinutes))}`
  );
  const { data: json, errorMessage } = await parseApiJson<StudentAchievementsResponse>(
    res,
    'Unable to load student achievements.'
  );
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to load student achievements.');
  }
  return json;
}
