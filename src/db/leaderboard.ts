import { and, eq, gte } from 'drizzle-orm';
import { db } from './index.ts';
import {
  dailyStudyTasks,
  profiles,
  quizAttempts,
  studentProfiles,
  studentProgress,
} from './schema.ts';
import { DAILY_GOAL_CONFIG_TAG } from './dashboard.ts';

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

export interface WeeklyLeaderboardPayload {
  weekLabel: string;
  scope: LeaderboardScope;
  sortBy: LeaderboardSortBy;
  userLevel: string;
  totalParticipants: number;
  topEntries: WeeklyLeaderboardEntry[];
  currentUserEntry: WeeklyLeaderboardEntry | null;
  generatedAt: string;
}

function getCurrentWeekStartUtc(): Date {
  const now = new Date();
  const day = now.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMonday = day === 0 ? 6 : day - 1;
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - diffToMonday, 0, 0, 0, 0)
  );
}

function formatWeekLabel(start: Date): string {
  const end = new Date(start.getTime() + 6 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${fmt(start)} – ${fmt(end)}`;
}

function formatPrivacySafeDisplayName(fullName: string, isCurrentUser: boolean): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return isCurrentUser ? 'You' : 'Student';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

function getInitials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
}

export async function getWeeklyTopStudentsLeaderboard(params: {
  uid: string;
  scope?: LeaderboardScope;
  sortBy?: LeaderboardSortBy;
}): Promise<WeeklyLeaderboardPayload> {
  const scope: LeaderboardScope = params.scope === 'LEVEL' ? 'LEVEL' : 'ALL';
  const sortBy: LeaderboardSortBy =
    params.sortBy === 'HOURS' || params.sortBy === 'QUIZZES' ? params.sortBy : 'OVERALL';

  const weekStart = getCurrentWeekStartUtc();
  const weekStartKey = weekStart.toISOString().slice(0, 10);

  try {
    const [studentRows, weekAttempts, weekProgress, weekTasks] = await Promise.all([
      db
        .select({
          uid: profiles.uid,
          fullName: profiles.fullName,
          educationLevel: studentProfiles.educationLevel,
          branch: studentProfiles.branch,
          wilaya: studentProfiles.wilaya,
          studyStreakDays: studentProfiles.studyStreakDays,
        })
        .from(profiles)
        .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
        .where(eq(profiles.isActive, true)),
      db
        .select({
          profileUid: quizAttempts.profileUid,
          accuracyPercent: quizAttempts.accuracyPercent,
          durationSeconds: quizAttempts.durationSeconds,
        })
        .from(quizAttempts)
        .where(gte(quizAttempts.completedAt, weekStart)),
      db
        .select({
          profileUid: studentProgress.profileUid,
          studyMinutes: studentProgress.studyMinutes,
          weakTopicTag: studentProgress.weakTopicTag,
          lessonId: studentProgress.lessonId,
          examId: studentProgress.examId,
        })
        .from(studentProgress)
        .where(gte(studentProgress.updatedAt, weekStart)),
      db
        .select({
          profileUid: dailyStudyTasks.profileUid,
          estimatedMinutes: dailyStudyTasks.estimatedMinutes,
        })
        .from(dailyStudyTasks)
        .where(
          and(gte(dailyStudyTasks.taskDate, weekStartKey), eq(dailyStudyTasks.isCompleted, true))
        ),
    ]);

    const currentStudent = studentRows.find((r) => r.uid === params.uid);
    const userLevel = currentStudent?.educationLevel ?? 'BAC';

    const scopedStudents =
      scope === 'LEVEL'
        ? studentRows.filter((r) => r.educationLevel === userLevel)
        : studentRows;

    const metricsByUid = new Map<
      string,
      { minutes: number; quizzesCount: number; accuracySum: number }
    >();

    for (const s of scopedStudents) {
      metricsByUid.set(s.uid, { minutes: 0, quizzesCount: 0, accuracySum: 0 });
    }

    for (const att of weekAttempts) {
      const m = metricsByUid.get(att.profileUid);
      if (!m) continue;
      m.minutes += Math.max(1, Math.round((att.durationSeconds || 60) / 60));
      m.quizzesCount += 1;
      m.accuracySum += Math.max(0, Math.min(100, att.accuracyPercent || 0));
    }

    for (const row of weekProgress) {
      if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;
      const mins = Math.max(0, row.studyMinutes || 0);
      if (mins <= 0) continue;
      if (
        row.lessonId === null &&
        row.examId === null &&
        !row.weakTopicTag.startsWith('STUDY_SESSION:')
      ) {
        continue;
      }
      const m = metricsByUid.get(row.profileUid);
      if (!m) continue;
      m.minutes += mins;
    }

    for (const task of weekTasks) {
      const m = metricsByUid.get(task.profileUid);
      if (!m) continue;
      m.minutes += Math.max(1, task.estimatedMinutes || 15);
    }

    const unsorted = scopedStudents.map((s) => {
      const m = metricsByUid.get(s.uid) ?? { minutes: 0, quizzesCount: 0, accuracySum: 0 };
      const avgAcc =
        m.quizzesCount > 0 ? Math.round(m.accuracySum / m.quizzesCount) : 0;
      const weeklyHours = Number((m.minutes / 60).toFixed(1));
      // Transparent composite score: 2 pts per study minute + quiz accuracy bonus per completed quiz
      const scorePoints = Math.round(m.minutes * 2 + m.quizzesCount * avgAcc);
      const isCurrentUser = s.uid === params.uid;

      return {
        isCurrentUser,
        displayName: formatPrivacySafeDisplayName(s.fullName, isCurrentUser),
        avatarInitials: getInitials(s.fullName),
        educationLevel: s.educationLevel,
        branch: s.branch,
        wilaya: s.wilaya,
        streakDays: Math.max(0, s.studyStreakDays || 0),
        weeklyStudyMinutes: m.minutes,
        weeklyStudyHours: weeklyHours,
        weeklyQuizzesCount: m.quizzesCount,
        weeklyAvgAccuracyPercent: avgAcc,
        weeklyScorePoints: scorePoints,
      };
    });

    unsorted.sort((a, b) => {
      if (sortBy === 'HOURS') {
        return (
          b.weeklyStudyMinutes - a.weeklyStudyMinutes ||
          b.weeklyAvgAccuracyPercent - a.weeklyAvgAccuracyPercent ||
          b.weeklyScorePoints - a.weeklyScorePoints ||
          (a.isCurrentUser ? -1 : b.isCurrentUser ? 1 : 0)
        );
      }
      if (sortBy === 'QUIZZES') {
        return (
          b.weeklyAvgAccuracyPercent - a.weeklyAvgAccuracyPercent ||
          b.weeklyQuizzesCount - a.weeklyQuizzesCount ||
          b.weeklyStudyMinutes - a.weeklyStudyMinutes ||
          (a.isCurrentUser ? -1 : b.isCurrentUser ? 1 : 0)
        );
      }
      return (
        b.weeklyScorePoints - a.weeklyScorePoints ||
        b.weeklyStudyMinutes - a.weeklyStudyMinutes ||
        b.weeklyAvgAccuracyPercent - a.weeklyAvgAccuracyPercent ||
        b.streakDays - a.streakDays ||
        (a.isCurrentUser ? -1 : b.isCurrentUser ? 1 : 0)
      );
    });

    const ranked: WeeklyLeaderboardEntry[] = unsorted.map((entry, idx) => ({
      ...entry,
      rank: idx + 1,
      anonymizedId: `rank-${idx + 1}-${entry.isCurrentUser ? 'self' : 'peer'}`,
    }));

    const topEntries = ranked.slice(0, 8);
    const currentUserEntry = ranked.find((r) => r.isCurrentUser) ?? null;

    return {
      weekLabel: formatWeekLabel(weekStart),
      scope,
      sortBy,
      userLevel,
      totalParticipants: ranked.length,
      topEntries,
      currentUserEntry,
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Database error in getWeeklyTopStudentsLeaderboard:', error);
    throw new Error('Unable to compute weekly top students leaderboard.', { cause: error });
  }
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

export interface GlobalStreaksPayload {
  totalParticipants: number;
  topStreaks: GlobalStreakEntry[];
  currentUserEntry: GlobalStreakEntry | null;
  generatedAt: string;
}

export async function getGlobalLearningStreaksLeaderboard(
  uid: string
): Promise<GlobalStreaksPayload> {
  try {
    const studentRows = await db
      .select({
        uid: profiles.uid,
        fullName: profiles.fullName,
        educationLevel: studentProfiles.educationLevel,
        wilaya: studentProfiles.wilaya,
        studyStreakDays: studentProfiles.studyStreakDays,
        dailyGoalMinutes: studentProfiles.dailyGoalMinutes,
        updatedAt: studentProfiles.updatedAt,
      })
      .from(profiles)
      .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
      .where(eq(profiles.isActive, true));

    const sorted = [...studentRows].sort((a, b) => {
      const streakDiff = (b.studyStreakDays || 0) - (a.studyStreakDays || 0);
      if (streakDiff !== 0) return streakDiff;
      const goalDiff = (b.dailyGoalMinutes || 0) - (a.dailyGoalMinutes || 0);
      if (goalDiff !== 0) return goalDiff;
      if (a.uid === uid) return -1;
      if (b.uid === uid) return 1;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });

    const ranked: GlobalStreakEntry[] = sorted.map((row, idx) => {
      const isCurrentUser = row.uid === uid;
      return {
        rank: idx + 1,
        anonymizedId: `streak-rank-${idx + 1}-${isCurrentUser ? 'self' : 'peer'}`,
        displayName: formatPrivacySafeDisplayName(row.fullName, isCurrentUser),
        avatarInitials: getInitials(row.fullName),
        educationLevel: row.educationLevel,
        wilaya: row.wilaya,
        streakDays: Math.max(0, row.studyStreakDays || 0),
        dailyGoalMinutes: Math.max(15, row.dailyGoalMinutes || 90),
        isCurrentUser,
      };
    });

    const topStreaks = ranked.slice(0, 5);
    const currentUserEntry = ranked.find((entry) => entry.isCurrentUser) ?? null;

    return {
      totalParticipants: ranked.length,
      topStreaks,
      currentUserEntry,
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    console.error('Database error in getGlobalLearningStreaksLeaderboard:', error);
    throw new Error('Unable to load global learning streaks.', { cause: error });
  }
}
