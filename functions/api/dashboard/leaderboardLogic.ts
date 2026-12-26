import { and, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import {
  learningActivityEvents,
  profiles,
  quizAttempts,
  studentProfiles,
} from '../../../src/db/schema.d1.ts';

const VERIFIED_GRADED_ATTEMPT_TYPES = ['MCQ', 'TRUE_FALSE', 'PROBLEM_SOLVING', 'TIMED_MOCK', 'PRACTICE'] as const;

export interface WeeklyEntry {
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

export interface WeeklyPayload {
  weekLabel: string;
  scope: 'ALL' | 'LEVEL';
  sortBy: 'OVERALL' | 'HOURS' | 'QUIZZES';
  userLevel: string;
  totalParticipants: number;
  topEntries: WeeklyEntry[];
  currentUserEntry: WeeklyEntry | null;
  generatedAt: string;
}

export interface StreakEntry {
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

export interface StreaksPayload {
  totalParticipants: number;
  topStreaks: StreakEntry[];
  currentUserEntry: StreakEntry | null;
  generatedAt: string;
}

export function isoWeekStartUtc(now: Date): Date {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const offset = (dayStart.getUTCDay() + 6) % 7;
  return new Date(dayStart.getTime() - offset * 86400000);
}

function formatWeekLabel(start: Date): string {
  const end = new Date(start.getTime() + 6 * 86400000);
  return `${start.toISOString().slice(0, 10)} – ${end.toISOString().slice(0, 10)}`;
}

function displayName(fullName: string, isSelf: boolean): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return isSelf ? 'You' : 'Student';
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1].charAt(0).toUpperCase()}.`;
}

function initials(fullName: string): string {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0].charAt(0)}${parts[parts.length - 1].charAt(0)}`.toUpperCase();
}

async function streakMapFor(db: any, uids: string[], now: Date): Promise<Map<string, number>> {
  if (uids.length === 0) return new Map();
  const from = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const rows = await db
    .select({ profileUid: learningActivityEvents.profileUid, d: sql<string>`distinct ${learningActivityEvents.activityDateUtc}` })
    .from(learningActivityEvents)
    .where(and(inArray(learningActivityEvents.profileUid, uids), sql`${learningActivityEvents.activityDateUtc} >= ${from}`));

  const byUser = new Map<string, Set<string>>();
  for (const r of rows as any[]) {
    if (!byUser.has(r.profileUid)) byUser.set(r.profileUid, new Set());
    byUser.get(r.profileUid)!.add(r.d);
  }
  const today = now.toISOString().slice(0, 10);
  const out = new Map<string, number>();
  for (const uid of uids) {
    const dates = byUser.get(uid) ?? new Set<string>();
    if (!dates.has(today)) { out.set(uid, 0); continue; }
    let streak = 0;
    const d = new Date(today + 'T00:00:00Z');
    while (dates.has(d.toISOString().slice(0, 10))) { streak += 1; d.setUTCDate(d.getUTCDate() - 1); }
    out.set(uid, streak);
  }
  return out;
}

export async function getWeeklyLeaderboardD1(
  db: any, uid: string, scope: 'ALL' | 'LEVEL', sortBy: 'OVERALL' | 'HOURS' | 'QUIZZES', now: Date = new Date()
): Promise<WeeklyPayload> {
  const weekStartIso = isoWeekStartUtc(now).toISOString();
  const nowIso = now.toISOString();

  const students = await db
    .select({
      uid: profiles.uid, fullName: profiles.fullName,
      educationLevel: studentProfiles.educationLevel,
      branch: studentProfiles.branch, wilaya: studentProfiles.wilaya,
    })
    .from(profiles)
    .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
    .where(eq(profiles.isActive, true));

  const current = (students as any[]).find((s) => s.uid === uid);
  const userLevel = current?.educationLevel ?? 'BAC';
  const scoped = (scope === 'LEVEL' ? (students as any[]).filter((s) => s.educationLevel === userLevel) : students as any[]);
  const uids = scoped.map((s) => s.uid);

  const [activities, attempts] = await Promise.all([
    uids.length ? db.select({ profileUid: learningActivityEvents.profileUid, durationMinutes: learningActivityEvents.durationMinutes })
      .from(learningActivityEvents)
      .where(and(inArray(learningActivityEvents.profileUid, uids), gte(learningActivityEvents.occurredAt, weekStartIso), lte(learningActivityEvents.occurredAt, nowIso)))
      : Promise.resolve([]),
    uids.length ? db.select({ profileUid: quizAttempts.profileUid, score: quizAttempts.score, maxScore: quizAttempts.maxScore })
      .from(quizAttempts)
      .where(and(inArray(quizAttempts.profileUid, uids), inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES]), gte(quizAttempts.completedAt, weekStartIso), lte(quizAttempts.completedAt, nowIso)))
      : Promise.resolve([]),
  ]);

  const minutesByUid = new Map<string, number>();
  for (const a of activities as any[]) minutesByUid.set(a.profileUid, (minutesByUid.get(a.profileUid) ?? 0) + Number(a.durationMinutes ?? 0));

  const quizByUid = new Map<string, { count: number; earned: number; max: number }>();
  for (const u of uids) quizByUid.set(u, { count: 0, earned: 0, max: 0 });
  for (const a of attempts as any[]) {
    const m = quizByUid.get(a.profileUid);
    if (!m) continue;
    m.count += 1; m.earned += Math.max(0, Number(a.score ?? 0)); m.max += Math.max(0, Number(a.maxScore ?? 0));
  }

  const streaks = await streakMapFor(db, uids, now);

  const entries = scoped.map((s: any) => {
    const weeklyMinutes = minutesByUid.get(s.uid) ?? 0;
    const qm = quizByUid.get(s.uid) ?? { count: 0, earned: 0, max: 0 };
    const avgAcc = qm.max > 0 ? Math.max(0, Math.min(100, Math.round((qm.earned / qm.max) * 100))) : 0;
    const score = Math.round(weeklyMinutes * 2 + qm.count * avgAcc);
    return {
      isCurrentUser: s.uid === uid,
      displayName: displayName(s.fullName, s.uid === uid),
      avatarInitials: initials(s.fullName),
      educationLevel: s.educationLevel, branch: s.branch, wilaya: s.wilaya,
      streakDays: streaks.get(s.uid) ?? 0,
      weeklyStudyMinutes: weeklyMinutes,
      weeklyStudyHours: Math.round((weeklyMinutes / 60) * 10) / 10,
      weeklyQuizzesCount: qm.count,
      weeklyAvgAccuracyPercent: avgAcc,
      weeklyScorePoints: score,
    };
  });

  entries.sort((a: any, b: any) => {
    if (sortBy === 'HOURS') return b.weeklyStudyMinutes - a.weeklyStudyMinutes || b.weeklyAvgAccuracyPercent - a.weeklyAvgAccuracyPercent || b.weeklyScorePoints - a.weeklyScorePoints || Number(a.isCurrentUser) - Number(b.isCurrentUser);
    if (sortBy === 'QUIZZES') return b.weeklyAvgAccuracyPercent - a.weeklyAvgAccuracyPercent || b.weeklyQuizzesCount - a.weeklyQuizzesCount || b.weeklyStudyMinutes - a.weeklyStudyMinutes || Number(a.isCurrentUser) - Number(b.isCurrentUser);
    return b.weeklyScorePoints - a.weeklyScorePoints || b.weeklyStudyMinutes - a.weeklyStudyMinutes || b.weeklyAvgAccuracyPercent - a.weeklyAvgAccuracyPercent || b.streakDays - a.streakDays || Number(a.isCurrentUser) - Number(b.isCurrentUser);
  });

  const ranked = entries.map((e, idx) => ({ ...e, rank: idx + 1, anonymizedId: `rank-${idx + 1}-${e.isCurrentUser ? 'self' : 'peer'}` }));
  return {
    weekLabel: formatWeekLabel(isoWeekStartUtc(now)),
    scope, sortBy, userLevel,
    totalParticipants: ranked.length,
    topEntries: ranked.slice(0, 8),
    currentUserEntry: ranked.find((r) => r.isCurrentUser) ?? null,
    generatedAt: now.toISOString(),
  };
}

export async function getStreaksLeaderboardD1(db: any, uid: string, now: Date = new Date()): Promise<StreaksPayload> {
  const students = (await db
    .select({
      uid: profiles.uid, fullName: profiles.fullName,
      educationLevel: studentProfiles.educationLevel,
      wilaya: studentProfiles.wilaya, dailyGoalMinutes: studentProfiles.dailyGoalMinutes,
    })
    .from(profiles)
    .innerJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
    .where(eq(profiles.isActive, true))) as any[];

  const uids = students.map((s) => s.uid);
  const streaks = await streakMapFor(db, uids, now);

  const entries = students.map((s) => ({
    isCurrentUser: s.uid === uid,
    displayName: displayName(s.fullName, s.uid === uid),
    avatarInitials: initials(s.fullName),
    educationLevel: s.educationLevel, wilaya: s.wilaya,
    streakDays: streaks.get(s.uid) ?? 0,
    dailyGoalMinutes: s.dailyGoalMinutes ?? 90,
  }));

  entries.sort((a: any, b: any) => b.streakDays - a.streakDays || b.dailyGoalMinutes - a.dailyGoalMinutes || Number(a.isCurrentUser) - Number(b.isCurrentUser));
  const ranked = entries.map((e, idx) => ({ ...e, rank: idx + 1, anonymizedId: `rank-${idx + 1}-${e.isCurrentUser ? 'self' : 'peer'}` }));

  return {
    totalParticipants: ranked.length,
    topStreaks: ranked.slice(0, 8),
    currentUserEntry: ranked.find((r) => r.isCurrentUser) ?? null,
    generatedAt: now.toISOString(),
  };
}
