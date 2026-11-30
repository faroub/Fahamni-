import { apiFetch, parseApiJson } from '../lib/api';

export type LeaderboardScope = 'ALL' | 'LEVEL';
export type LeaderboardSortBy = 'OVERALL' | 'HOURS' | 'QUIZZES';

export interface WeeklyLeaderboardEntry {
  rank: number;
  anonymizedId: string;
  displayName: string;
  avatarInitials: string;
  educationLevel: string;
  branch: string;
  wilaya: string;
  streakDays: number;
  weeklyStudyMinutes: number;
  weeklyStudyHours: number;
  weeklyQuizzesCount: number;
  weeklyAvgAccuracyPercent: number;
  weeklyScorePoints: number;
  isCurrentUser: boolean;
}

export interface WeeklyLeaderboardResponse {
  weekLabel: string;
  scope: LeaderboardScope;
  sortBy: LeaderboardSortBy;
  userLevel: string;
  totalParticipants: number;
  topEntries: WeeklyLeaderboardEntry[];
  currentUserEntry: WeeklyLeaderboardEntry | null;
  generatedAt: string;
}

export async function fetchWeeklyLeaderboard(params?: {
  scope?: LeaderboardScope;
  sortBy?: LeaderboardSortBy;
}): Promise<WeeklyLeaderboardResponse> {
  const scope = params?.scope === 'LEVEL' ? 'LEVEL' : 'ALL';
  const sortBy =
    params?.sortBy === 'HOURS' || params?.sortBy === 'QUIZZES' ? params.sortBy : 'OVERALL';

  const search = new URLSearchParams({ scope, sortBy });
  const res = await apiFetch(`/api/dashboard/leaderboard?${search.toString()}`);
  const { data: json, errorMessage } = await parseApiJson<WeeklyLeaderboardResponse>(
    res,
    'Unable to load weekly leaderboard.'
  );
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to load weekly leaderboard.');
  }
  return json;
}

export interface GlobalStreakEntry {
  rank: number;
  anonymizedId: string;
  displayName: string;
  avatarInitials: string;
  educationLevel: string;
  wilaya: string;
  streakDays: number;
  dailyGoalMinutes: number;
  isCurrentUser: boolean;
}

export interface GlobalStreaksResponse {
  totalParticipants: number;
  topStreaks: GlobalStreakEntry[];
  currentUserEntry: GlobalStreakEntry | null;
  generatedAt: string;
}

export async function fetchGlobalStreaksLeaderboard(): Promise<GlobalStreaksResponse> {
  const res = await apiFetch('/api/dashboard/streaks-leaderboard');
  const { data: json, errorMessage } = await parseApiJson<GlobalStreaksResponse>(
    res,
    'Unable to load global learning streaks.'
  );
  if (errorMessage || !json) {
    throw new Error(errorMessage || 'Unable to load global learning streaks.');
  }
  return json;
}
