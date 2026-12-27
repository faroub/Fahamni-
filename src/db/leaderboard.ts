import { and, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  dailyGoalMilestones,
  dailyGoalSchedules,
  profiles,
  quizAttempts,
  studentProfiles,
  studentProgress,
} from './schema.ts';
import {
  DAILY_GOAL_CONFIG_TAG,
  type DailyGoalScheduleEntry,
  VERIFIED_GRADED_ATTEMPT_TYPES,
  aggregateActivitiesByUtcDate,
  computeAccurateStreaks,
  getIsoWeekStartUtc,
  loadUnifiedStudyActivitiesBatch,
  round1,
} from '../services/learningAnalyticsService.ts';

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

async function computeBatchLiveStreaks(
  students: Array<{ uid: string; dailyGoalMinutes: number }>,
  now: Date
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const uids = students.map((s) => s.uid);
  if (uids.length === 0) return result;

  const [allActivitiesMap, allMilestones, goalConfigs, allSchedules] = await Promise.all([
    loadUnifiedStudyActivitiesBatch(uids, { untilDate: now }),
    db
      .select({
        profileUid: dailyGoalMilestones.profileUid,
        milestoneDateUtc: dailyGoalMilestones.milestoneDateUtc,
        streakAfter: dailyGoalMilestones.streakAfter,
      })
      .from(dailyGoalMilestones)
      .where(inArray(dailyGoalMilestones.profileUid, uids)),
    db
      .select({
        profileUid: studentProgress.profileUid,
        dailyGoalType: studentProgress.dailyGoalType,
        dailyGoalTargetMinutes: studentProgress.dailyGoalTargetMinutes,
        dailyGoalTargetExercises: studentProgress.dailyGoalTargetExercises,
      })
      .from(studentProgress)
      .where(
        and(
          inArray(studentProgress.profileUid, uids),
          eq(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
        )
      ),
    db
      .select({
        profileUid: dailyGoalSchedules.profileUid,
        effectiveFromDateUtc: dailyGoalSchedules.effectiveFromDateUtc,
        goalType: dailyGoalSchedules.goalType,
        targetMinutes: dailyGoalSchedules.targetMinutes,
        targetExercises: dailyGoalSchedules.targetExercises,
      })
      .from(dailyGoalSchedules)
      .where(inArray(dailyGoalSchedules.profileUid, uids)),
  ]);

  const milestonesByUid = new Map<
    string,
    Array<{ milestoneDateUtc: string; streakAfter: number }>
  >();
  for (const m of allMilestones) {
    const arr = milestonesByUid.get(m.profileUid) ?? [];
    arr.push({ milestoneDateUtc: m.milestoneDateUtc, streakAfter: m.streakAfter });
    milestonesByUid.set(m.profileUid, arr);
  }

  const schedulesByUid = new Map<string, DailyGoalScheduleEntry[]>();
  for (const row of allSchedules) {
    const arr = schedulesByUid.get(row.profileUid) ?? [];
    arr.push({
      effectiveFromDateUtc: row.effectiveFromDateUtc,
      goalType: row.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
      targetMinutes: Math.max(15, row.targetMinutes),
      targetExercises: Math.max(1, row.targetExercises),
    });
    schedulesByUid.set(row.profileUid, arr);
  }
  for (const arr of schedulesByUid.values()) {
    arr.sort((a, b) => a.effectiveFromDateUtc.localeCompare(b.effectiveFromDateUtc));
  }

  const configByUid = new Map(goalConfigs.map((c) => [c.profileUid, c]));

  for (const s of students) {
    const cfg = configByUid.get(s.uid);
    const activities = allActivitiesMap.get(s.uid) ?? [];
    const streaks = computeAccurateStreaks({
      dailyBuckets: aggregateActivitiesByUtcDate(activities),
      goalType: cfg?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
      targetMinutes: Math.max(15, cfg?.dailyGoalTargetMinutes ?? s.dailyGoalMinutes ?? 90),
      targetExercises: Math.max(1, cfg?.dailyGoalTargetExercises ?? 5),
      goalSchedules: schedulesByUid.get(s.uid),
      milestones: milestonesByUid.get(s.uid) ?? [],
      now,
    });
    result.set(s.uid, streaks.currentStreakDays);
  }

  return result;
}

export async function getWeeklyTopStudentsLeaderboard(params: {
  uid: string;
  scope?: LeaderboardScope;
  sortBy?: LeaderboardSortBy;
  now?: Date;
}): Promise<WeeklyLeaderboardPayload> {
  const scope: LeaderboardScope = params.scope === 'LEVEL' ? 'LEVEL' : 'ALL';
  const sortBy: LeaderboardSortBy =
    params.sortBy === 'HOURS' || params.sortBy === 'QUIZZES' ? params.sortBy : 'OVERALL';

  const now = params.now ?? new Date();
  const weekStart = getIsoWeekStartUtc(now);

  try {
    const [studentRows, weekAttempts] = await Promise.all([
      db
        .select({
          uid: profiles.uid,
          fullName: profiles.fullName,
          educationLevel: studentProfiles.educationLevel,
          branch: studentProfiles.branch,
          wilaya: studentProfiles.wilaya,
          dailyGoalMinutes: studentProfiles.dailyGoalMinutes,
        })
        .from(profiles)
        .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
        .where(eq(profiles.isActive, true)),
      db
        .select({
          profileUid: quizAttempts.profileUid,
          score: quizAttempts.score,
          maxScore: quizAttempts.maxScore,
        })
        .from(quizAttempts)
        .where(
          and(
            inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES]),
            gte(quizAttempts.completedAt, weekStart),
            lte(quizAttempts.completedAt, now)
          )
        ),
    ]);

    const currentStudent = studentRows.find((r) => r.uid === params.uid);
    const userLevel = currentStudent?.educationLevel ?? 'BAC';

    const scopedStudents =
      scope === 'LEVEL'
        ? studentRows.filter((r) => r.educationLevel === userLevel)
        : studentRows;

    const scopedUids = scopedStudents.map((s) => s.uid);

    const [weekActivitiesMap, liveStreaksMap] = await Promise.all([
      loadUnifiedStudyActivitiesBatch(scopedUids, { sinceDate: weekStart, untilDate: now }),
      computeBatchLiveStreaks(
        scopedStudents.map((s) => ({ uid: s.uid, dailyGoalMinutes: s.dailyGoalMinutes })),
        now
      ),
    ]);

    const quizMetricsByUid = new Map<
      string,
      { quizzesCount: number; earnedPoints: number; maxPoints: number }
    >();

    for (const s of scopedStudents) {
      quizMetricsByUid.set(s.uid, { quizzesCount: 0, earnedPoints: 0, maxPoints: 0 });
    }

    for (const att of weekAttempts) {
      const m = quizMetricsByUid.get(att.profileUid);
      if (!m) continue;
      m.quizzesCount += 1;
      m.earnedPoints += Math.max(0, att.score || 0);
      m.maxPoints += Math.max(0, att.maxScore || 0);
    }

    const unsorted = scopedStudents.map((s) => {
      const activities = weekActivitiesMap.get(s.uid) ?? [];
      const weeklyMinutes = activities.reduce((sum, a) => sum + a.durationMinutes, 0);
      const qm = quizMetricsByUid.get(s.uid) ?? {
        quizzesCount: 0,
        earnedPoints: 0,
        maxPoints: 0,
      };
      const avgAcc =
        qm.maxPoints > 0
          ? Math.max(0, Math.min(100, Math.round((qm.earnedPoints / qm.maxPoints) * 100)))
          : 0;
      const weeklyHours = round1(weeklyMinutes / 60);
      const scorePoints = Math.round(weeklyMinutes * 2 + qm.quizzesCount * avgAcc);
      const isCurrentUser = s.uid === params.uid;

      return {
        isCurrentUser,
        displayName: formatPrivacySafeDisplayName(s.fullName, isCurrentUser),
        avatarInitials: getInitials(s.fullName),
        educationLevel: s.educationLevel,
        branch: s.branch,
        wilaya: s.wilaya,
        streakDays: liveStreaksMap.get(s.uid) ?? 0,
        weeklyStudyMinutes: weeklyMinutes,
        weeklyStudyHours: weeklyHours,
        weeklyQuizzesCount: qm.quizzesCount,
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
      generatedAt: now.toISOString(),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getWeeklyTopStudentsLeaderboard', error });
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
  uid: string,
  nowOverride?: Date
): Promise<GlobalStreaksPayload> {
  const now = nowOverride ?? new Date();
  try {
    const studentRows = await db
      .select({
        uid: profiles.uid,
        fullName: profiles.fullName,
        educationLevel: studentProfiles.educationLevel,
        wilaya: studentProfiles.wilaya,
        dailyGoalMinutes: studentProfiles.dailyGoalMinutes,
        updatedAt: studentProfiles.updatedAt,
      })
      .from(profiles)
      .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
      .where(eq(profiles.isActive, true));

    const liveStreaksMap = await computeBatchLiveStreaks(
      studentRows.map((r) => ({ uid: r.uid, dailyGoalMinutes: r.dailyGoalMinutes })),
      now
    );

    const enriched = studentRows.map((row) => ({
      ...row,
      liveStreakDays: liveStreaksMap.get(row.uid) ?? 0,
    }));

    enriched.sort((a, b) => {
      const streakDiff = b.liveStreakDays - a.liveStreakDays;
      if (streakDiff !== 0) return streakDiff;
      const goalDiff = (b.dailyGoalMinutes || 0) - (a.dailyGoalMinutes || 0);
      if (goalDiff !== 0) return goalDiff;
      if (a.uid === uid) return -1;
      if (b.uid === uid) return 1;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });

    const ranked: GlobalStreakEntry[] = enriched.map((row, idx) => {
      const isCurrentUser = row.uid === uid;
      return {
        rank: idx + 1,
        anonymizedId: `streak-rank-${idx + 1}-${isCurrentUser ? 'self' : 'peer'}`,
        displayName: formatPrivacySafeDisplayName(row.fullName, isCurrentUser),
        avatarInitials: getInitials(row.fullName),
        educationLevel: row.educationLevel,
        wilaya: row.wilaya,
        streakDays: row.liveStreakDays,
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
      generatedAt: now.toISOString(),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getGlobalLearningStreaksLeaderboard', error });
    throw new Error('Unable to load global learning streaks.', { cause: error });
  }
}
