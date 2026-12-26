import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Award,
  BarChart3,
  Bookmark,
  Bot,
  Calendar,
  ChevronRight,
  Eye,
  FileText,
  Flame,
  FolderOpen,
  FunctionSquare,
  Hourglass,
  Landmark,
  Lightbulb,
  Loader2,
  Play,
  PlayCircle,
  RefreshCw,
  Route,
  SearchCheck,
  ShieldCheck,
  Sparkles,
  Terminal,
  Verified,
  Zap,
  Brain,
} from 'lucide-react';
import { z } from 'zod';
import { PageId, StudentProfile, UiLang } from '../types';
import { getParsedStorageItem, setParsedStorageItem } from '../lib/browserStorage';
import { MathText } from '../components/MathText';
import {
  getStreakMilestoneState,
  StreakMilestone,
  StreakMilestoneCelebration,
} from '../components/StreakMilestoneCelebration';
import {
  DailyStudyGoalBar,
  DailyStudyGoalSnapshot,
} from '../components/DailyStudyGoalBar';
import { DailyGoalReminderToast } from '../components/DailyGoalReminderToast';
import { DashboardBadgesWidget } from '../components/DashboardBadgesWidget';
import { DailyGoalsWidget } from '../components/DailyGoalsWidget';
import { GlobalLearningStreaksWidget } from '../components/GlobalLearningStreaksWidget';
import { ProactiveStudyAssistant } from '../components/ProactiveStudyAssistant';
import { StudyCompanionWidget } from '../components/StudyCompanionWidget';
import { WeeklyLeaderboardCard } from '../components/WeeklyLeaderboardCard';
import {
  notifyStudyProgressUpdated,
  subscribeStudyProgressUpdated,
} from '../lib/studyProgressEvents';
import {
  fetchDailyStudyGoalSnapshot,
  subscribeDailyStudyGoalStream,
} from '../services/studyGoalClientService';
import { apiFetch, parseApiJson } from '../lib/api';

interface DashboardViewProps {
  profile: StudentProfile;
  uiLang?: UiLang;
  onNavigate: (page: PageId) => void;
  onOpenExam: (paperId: string, initialMode?: 'split' | 'pdf' | 'ai') => void;
  onAskTutorTopic: (prompt: string, subject: string) => void;
  onOpenUpgrade: () => void;
  onStartSimulator: () => void;
  onGoalUpdated?: () => Promise<void> | void;
}

interface DashboardPayload {
  stats: {
    studyStreakDays: number;
    dailyGoalMinutes: number;
    studyMinutesLogged: number;
    examsPublishedTotal: number;
    examsViewedCount: number;
    examsMasteredCount: number;
    favoritesCount: number;
    aiConversationsCount: number;
    quizAttemptsCount: number;
    avgAccuracyPercent: number;
  };
  dailyGoalProgress?: DailyStudyGoalSnapshot;
  aiConfigured?: boolean;
  recommendedLessons: {
    courseId: number;
    slug: string;
    title: string;
    arabicTitle: string;
    description: string;
    subjectName: string;
    coefficient: number;
    estimatedMinutes: number;
    lessonsCount: number;
    completedCount: number;
    progressPercent: number;
    nextLessonTitle: string;
    sampleFormula: string;
  }[];
  recentlyViewedExams: {
    id: number;
    slug: string;
    title: string;
    program: string;
    year: number;
    subjectName: string;
    status: string;
    masteryPercent: number;
    isHistory: boolean;
  }[];
  savedForLaterExams: {
    id: number;
    slug: string;
    title: string;
    arabicTitle: string;
    program: string;
    year: number;
    subjectName: string;
    coeff: number;
    durationMinutes: number;
    verificationStatus: string;
    isMastered: boolean;
    savedAt: string;
  }[];
  subjectMastery: {
    subjectId: number;
    name: string;
    arabicName: string;
    coefficient: number;
    masteryPercent: number;
    colorToken: string;
  }[];
  upcomingExams: {
    title: string;
    dateLabel: string;
    daysLeft: number;
    badge: string;
  }[];
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  profile,
  uiLang = 'fr',
  onNavigate,
  onOpenExam,
  onAskTutorTopic,
  onOpenUpgrade,
  onStartSimulator,
  onGoalUpdated,
}) => {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [dailyGoalSnapshot, setDailyGoalSnapshot] = useState<DailyStudyGoalSnapshot | null>(null);
  const [recentDeltaMinutes, setRecentDeltaMinutes] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [celebratingMilestone, setCelebratingMilestone] = useState<StreakMilestone | null>(null);
  const [celebrationKey, setCelebrationKey] = useState(0);
  const [removingBookmarkId, setRemovingBookmarkId] = useState<number | null>(null);

  const prevLoggedMinutesRef = useRef<number | null>(null);
  const deltaTimeoutRef = useRef<number | null>(null);

  const applyDailyGoalSnapshot = useCallback((next: DailyStudyGoalSnapshot) => {
    const prevMins = prevLoggedMinutesRef.current;
    if (prevMins !== null && next.loggedMinutesToday > prevMins) {
      const diff = next.loggedMinutesToday - prevMins;
      setRecentDeltaMinutes(diff);
      if (deltaTimeoutRef.current !== null) {
        window.clearTimeout(deltaTimeoutRef.current);
      }
      deltaTimeoutRef.current = window.setTimeout(() => {
        setRecentDeltaMinutes(null);
      }, 4500);
    }
    prevLoggedMinutesRef.current = next.loggedMinutesToday;
    setDailyGoalSnapshot(next);
  }, []);

  const refreshDailyGoalOnly = useCallback(async () => {
    try {
      const snapshot = await fetchDailyStudyGoalSnapshot();
      if (snapshot) {
        applyDailyGoalSnapshot(snapshot);
      }
    } catch {
      // Non-blocking background refresh
    }
  }, [applyDailyGoalSnapshot]);

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/dashboard');
      const { data: payload, errorMessage } = await parseApiJson<DashboardPayload>(
        res,
        'Unable to load dashboard telemetry.'
      );
      if (errorMessage || !payload) {
        throw new Error(errorMessage || 'Unable to load dashboard telemetry.');
      }
      setData(payload);
      if (payload.dailyGoalProgress) {
        applyDailyGoalSnapshot(payload.dailyGoalProgress);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, [applyDailyGoalSnapshot]);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  // Real-time authenticated SSE stream via client service layer
  useEffect(() => {
    return subscribeDailyStudyGoalStream(applyDailyGoalSnapshot);
  }, [applyDailyGoalSnapshot]);

  const refreshDashboardSilently = useCallback(async () => {
    try {
      const res = await apiFetch('/api/dashboard');
      const { data: payload, errorMessage } = await parseApiJson<DashboardPayload>(res);
      if (errorMessage || !payload) return;
      setData(payload);
      if (payload.dailyGoalProgress) {
        applyDailyGoalSnapshot(payload.dailyGoalProgress);
      }
    } catch {
      // Non-blocking background sync
    }
  }, [applyDailyGoalSnapshot]);

  const handleRemoveSavedExam = async (examId: number) => {
    setRemovingBookmarkId(examId);
    try {
      const res = await apiFetch(`/api/exams/${examId}/bookmark`, { method: 'POST' });
      const { data: json, errorMessage } = await parseApiJson<{ isBookmarked?: boolean }>(
        res,
        'Unable to remove saved exam.'
      );
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      if (!json?.isBookmarked) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                savedForLaterExams: prev.savedForLaterExams.filter((item) => item.id !== examId),
              }
            : prev
        );
        notifyStudyProgressUpdated('bookmark_update');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update saved exams.');
    } finally {
      setRemovingBookmarkId(null);
    }
  };

  // Instant sync on cross-tab / in-app exercise, lesson, bookmark, or session completions + window focus
  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated((detail) => {
      if (detail.source === 'bookmark_update') {
        void refreshDashboardSilently();
        return;
      }
      void refreshDailyGoalOnly();
    });

    const handleVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible') {
        void refreshDailyGoalOnly();
      }
    };

    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    return () => {
      unsubscribe();
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      if (deltaTimeoutRef.current !== null) {
        window.clearTimeout(deltaTimeoutRef.current);
      }
    };
  }, [refreshDailyGoalOnly, refreshDashboardSilently]);

  const firstName = profile.fullName.split(' ')[0] || 'Student';
  const arabicFirst = profile.arabicName ? profile.arabicName.split(' ')[0] : firstName;
  const levelLabel = profile.educationLevel || 'BAC';
  const streakDays = data?.stats.studyStreakDays ?? profile.studyStreakDays ?? 0;
  const {
    reached: reachedMilestone,
    next: nextStreakMilestone,
    progressToNextPct,
  } = getStreakMilestoneState(streakDays);
  const fallbackGoalMinutes = data?.stats.dailyGoalMinutes ?? profile.dailyGoalMinutes ?? 90;
  const activeDailyGoalSnapshot: DailyStudyGoalSnapshot = dailyGoalSnapshot ?? {
    goalType: 'TIME',
    dailyGoalMinutes: fallbackGoalMinutes,
    dailyGoalExercises: 5,
    loggedMinutesToday: data?.stats.studyMinutesLogged ?? 0,
    remainingMinutes: Math.max(0, fallbackGoalMinutes - (data?.stats.studyMinutesLogged ?? 0)),
    completedExercisesToday: 0,
    remainingExercises: 5,
    progressPercent: Math.min(
      100,
      Math.round(((data?.stats.studyMinutesLogged ?? 0) / Math.max(1, fallbackGoalMinutes)) * 100)
    ),
    goalReached: (data?.stats.studyMinutesLogged ?? 0) >= fallbackGoalMinutes,
    tasksToday: [],
    tasksCompletedCount: 0,
    tasksTotalCount: 0,
    completedTaskMinutes: 0,
    breakdown: {
      exercisesMinutes: 0,
      exercisesCount: 0,
      lessonsMinutes: 0,
      lessonsCount: 0,
      sessionsMinutes: data?.stats.studyMinutesLogged ?? 0,
      sessionsCount: 0,
    },
    recentSessionsToday: [],
    updatedAt: new Date().toISOString(),
  };
  const nextMilestone = data?.upcomingExams?.[0] ?? null;

  const streakMilestoneSchema = z.number().int().min(0);

  useEffect(() => {
    if (loading || !data || !reachedMilestone) return;
    const storageKey = `fahamni_celebrated_streak_milestone_${profile.email}`;
    const lastCelebrated = getParsedStorageItem('localStorage', storageKey, streakMilestoneSchema) ?? 0;
    if (reachedMilestone.days > lastCelebrated) {
      setParsedStorageItem('localStorage', storageKey, streakMilestoneSchema, reachedMilestone.days);
      setCelebratingMilestone(reachedMilestone);
      setCelebrationKey((prev) => prev + 1);
    }
  }, [loading, data, reachedMilestone, profile.email]);

  useEffect(() => {
    if (!celebratingMilestone) return;
    const timer = window.setTimeout(() => {
      setCelebratingMilestone(null);
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [celebratingMilestone, celebrationKey]);

  const [quickStartSessionSignal, setQuickStartSessionSignal] = useState(0);

  const handleStartQuickSessionFromToast = useCallback(() => {
    setQuickStartSessionSignal((prev) => prev + 1);
    const goalCard = document.getElementById('daily-study-goal-card');
    if (goalCard) {
      goalCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  const handleReplayCelebration = useCallback(() => {
    if (!reachedMilestone) return;
    setCelebratingMilestone(reachedMilestone);
    setCelebrationKey((prev) => prev + 1);
  }, [reachedMilestone]);

  return (
    <div className="px-4 sm:px-6 lg:px-12 py-6 sm:py-8 flex flex-col gap-6 sm:gap-8 max-w-[1520px] mx-auto w-full">
      {error && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-error-container text-on-error-container text-xs font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={fetchDashboard}
            className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* TOP SECTION: Welcome Banner & Diagnostic Metrics */}
      <section className="relative overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm p-6 lg:p-8 flex flex-col gap-6">
        <div className="absolute -end-24 -top-24 w-96 h-96 rounded-full bg-surface-container-high/40 blur-3xl pointer-events-none" />
        <div className="absolute end-1/3 -bottom-20 w-72 h-72 rounded-full bg-secondary-container/30 blur-2xl pointer-events-none" />

        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-6 relative z-10">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-on-surface-variant">
              <span className="font-bold text-primary uppercase tracking-wider">
                {levelLabel} · {profile.academicYear || '3AS'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface">
                <Landmark className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                {profile.branch} · {profile.lycee.split('(')[0].trim()}
              </span>
              {profile.matricule && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-code-formula text-secondary font-bold">
                    {profile.matricule}
                  </span>
                </>
              )}
            </div>

            <h1 className="font-display-heading text-2xl sm:text-3xl font-bold text-on-surface tracking-tight mt-1 text-balance">
              {uiLang === 'ar' ? (
                <>
                  <span className="font-arabic text-primary font-bold">مرحباً {arabicFirst}!</span>{' '}
                  هل أنت مستعد لبلوغ {profile.targetGrade.toFixed(1)}/20؟
                </>
              ) : uiLang === 'fr' ? (
                <>
                  <span className="font-arabic text-primary font-bold">مرحباً {arabicFirst}!</span>{' '}
                  Bonjour {firstName} — Prêt à viser {profile.targetGrade.toFixed(1)}/20 ?
                </>
              ) : (
                <>
                  <span className="font-arabic text-primary font-bold">مرحباً {arabicFirst}!</span>{' '}
                  Welcome {firstName} — Ready to reach {profile.targetGrade.toFixed(1)}/20?
                </>
              )}
            </h1>
            <p className="text-sm sm:text-[15px] text-on-surface-variant max-w-3xl leading-relaxed">
              {uiLang === 'ar' ? (
                <>
                  مساحتك الدراسية مضبوطة على منهج{' '}
                  <strong className="text-on-surface font-semibold">{profile.branch}</strong> في{' '}
                  <strong className="text-on-surface font-semibold">{profile.wilaya}</strong>. راجع مباشرة مع الأستاذ الذكي، المواضيع الرسمية، والتمارين التفاعلية.
                </>
              ) : uiLang === 'fr' ? (
                <>
                  Votre espace est synchronisé avec votre programme{' '}
                  <strong className="text-on-surface font-semibold">{profile.branch}</strong> à{' '}
                  <strong className="text-on-surface font-semibold">{profile.wilaya}</strong>. Travaillez avec le tuteur IA FAHAMNI, les annales officielles et les exercices adaptés.
                </>
              ) : (
                <>
                  Your academic workspace is synced with your{' '}
                  <strong className="text-on-surface font-semibold">{profile.branch}</strong> curriculum in{' '}
                  <strong className="text-on-surface font-semibold">{profile.wilaya}</strong>. Study directly with FAHAMNI AI tutoring, official exam papers, and adaptive drills.
                </>
              )}
            </p>
          </div>

          <div className="flex items-center gap-4 shrink-0 bg-surface-container-low px-5 py-4 rounded-xl shadow-inner min-w-[230px]">
            <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-primary-container text-on-primary shrink-0">
              {nextMilestone ? (
                <Hourglass className="w-6 h-6" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-6 h-6" aria-hidden="true" />
              )}
            </div>
            {nextMilestone ? (
              <div className="flex flex-col">
                <span className="text-[11px] text-on-surface-variant uppercase tracking-wider font-semibold">
                  {nextMilestone.title}
                </span>
                <div className="flex items-baseline gap-1.5">
                  <span className="font-code-formula text-2xl font-bold text-primary">
                    {nextMilestone.daysLeft}
                  </span>
                  <span className="text-sm font-medium text-on-surface">
                    {uiLang === 'ar' ? 'يوم متبقي' : uiLang === 'fr' ? 'jours restants' : 'Days Left'}
                  </span>
                  <span className="text-xs text-on-surface-variant">/ {nextMilestone.dateLabel}</span>
                </div>
                <span className="text-[11px] text-secondary font-semibold">
                  {uiLang === 'ar' ? 'الرزنامة الرسمية' : uiLang === 'fr' ? 'Calendrier officiel algérien' : 'Algerian Official Calendar'} · {nextMilestone.badge}
                </span>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                <span className="text-[11px] text-on-surface-variant uppercase tracking-wider font-semibold">
                  {uiLang === 'ar' ? 'فضاء دراسي موثق' : uiLang === 'fr' ? 'Espace Homologué' : 'Verified Academic Space'}
                </span>
                <span className="text-xs font-bold text-primary">
                  {levelLabel} · {profile.branch || 'Scolaire'}
                </span>
                <span className="text-[11px] text-secondary font-semibold">
                  {uiLang === 'ar' ? 'منهاج وزارة التربية الوطنية' : uiLang === 'fr' ? 'Ministère de l’Éducation' : 'Ministry of National Education'}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Study Streak Milestone Celebration Banner */}
        {celebratingMilestone && (
          <div className="relative z-10">
            <StreakMilestoneCelebration
              key={celebrationKey}
              milestone={celebratingMilestone}
              streakDays={streakDays}
              onDismiss={() => setCelebratingMilestone(null)}
            />
          </div>
        )}

        {/* Live PostgreSQL Metrics Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 relative z-10">
          <div
            className={`relative overflow-hidden flex items-center gap-4 p-4 rounded-xl transition-all ${
              celebratingMilestone
                ? 'bg-tertiary-fixed/35 ring-2 ring-tertiary-fixed-dim shadow-sm'
                : 'bg-surface-container-low/70'
            }`}
          >
            {celebratingMilestone && (
              <div
                aria-hidden="true"
                key={`shimmer-${celebrationKey}`}
                className="pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-surface-container-lowest/45 to-transparent -skew-x-12 animate-streak-shimmer"
              />
            )}
            <div className="relative flex items-center justify-center w-12 h-12 shrink-0">
              {celebratingMilestone && (
                <span
                  aria-hidden="true"
                  className="absolute inset-0 rounded-full bg-tertiary-fixed-dim/55 animate-streak-ring"
                />
              )}
              <div
                key={`flame-${celebrationKey}`}
                className={`relative z-10 flex items-center justify-center w-12 h-12 rounded-full bg-tertiary-fixed text-on-tertiary-fixed shadow-xs ${
                  celebratingMilestone ? 'animate-streak-flame' : ''
                }`}
              >
                <Flame className="w-6 h-6 fill-current" aria-hidden="true" />
              </div>
            </div>
            <div className="flex flex-col flex-1 min-w-0 gap-1 relative z-10">
              <div className="flex items-center justify-between gap-2">
                <span className="text-base font-bold text-on-surface font-code-formula tabular-nums truncate">
                  {streakDays} {streakDays === 1 ? 'Day' : 'Days'} Streak
                </span>
                {reachedMilestone && (
                  <button
                    type="button"
                    onClick={handleReplayCelebration}
                    title={`Replay "${reachedMilestone.title}" milestone celebration`}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-tertiary-fixed text-on-tertiary-fixed text-[11px] font-bold font-code-formula hover:bg-tertiary-fixed-dim transition-colors cursor-pointer shrink-0"
                  >
                    <Award className="w-3 h-3" aria-hidden="true" />
                    <span>{reachedMilestone.days}d</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                <div className="flex-1 h-1.5 rounded-full bg-surface-container-highest overflow-hidden">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-tertiary-fixed-dim to-primary-container transition-all duration-500"
                    style={{ width: `${Math.max(8, progressToNextPct)}%` }}
                  />
                </div>
                <span className="text-[11px] font-code-formula tabular-nums text-on-surface-variant shrink-0">
                  {nextStreakMilestone ? `Next ${nextStreakMilestone.days}d` : 'Max'}
                </span>
              </div>
              <span className="text-[11px] text-on-surface-variant truncate">
                {profile.wilaya} · Target {profile.targetGrade}/20
              </span>
            </div>
          </div>

          <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low/70">
            <div className="flex items-center justify-center w-12 h-12 rounded-full bg-secondary-container text-on-secondary-container shrink-0">
              <Verified className="w-6 h-6" aria-hidden="true" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-on-surface font-code-formula tabular-nums">
                  {data?.stats.examsMasteredCount ?? 0} Mastered · {data?.stats.favoritesCount ?? 0} Saved
                </span>
              </div>
              <span className="text-xs text-on-surface-variant">
                {data?.stats.examsViewedCount ?? 0} exams opened · {data?.stats.quizAttemptsCount ?? 0} quizzes completed · {data?.stats.avgAccuracyPercent ?? 0}% avg accuracy
              </span>
            </div>
          </div>
        </div>

        {/* Real-Time Daily Study Goal Visual Progress Bar */}
        <DailyStudyGoalBar
          snapshot={activeDailyGoalSnapshot}
          targetGrade={profile.targetGrade}
          recentDeltaMinutes={recentDeltaMinutes}
          externalStartSignal={quickStartSessionSignal}
          onSnapshotUpdated={applyDailyGoalSnapshot}
          onStreakUpdated={(nextStreakDays) => {
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    stats: {
                      ...prev.stats,
                      studyStreakDays: nextStreakDays,
                    },
                  }
                : prev
            );
            void Promise.resolve(onGoalUpdated?.());
          }}
          onGoalUpdated={onGoalUpdated}
          uiLang={uiLang}
        />

        {/* Proactive Study Assistant: Daily Pace Diagnosis & Actionable Micro-Tips */}
        <ProactiveStudyAssistant
          snapshot={activeDailyGoalSnapshot}
          profile={profile}
          streakDays={streakDays}
          subjectMastery={data?.subjectMastery}
          recommendedLessons={data?.recommendedLessons}
          loading={loading}
          uiLang={uiLang}
          onNavigate={onNavigate}
          onStartQuickSession={handleStartQuickSessionFromToast}
          onStartSimulator={onStartSimulator}
          onAskTutorTopic={onAskTutorTopic}
        />
      </section>

      {/* 4 PILLARS OF FAHAMNI */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center">
                <Bot className="w-5 h-5" aria-hidden="true" />
              </span>
              <span className="text-[11px] font-bold text-secondary">
                {uiLang === 'ar' ? 'ذكاء متعدد اللغات' : uiLang === 'fr' ? 'OCR & Multilingue' : 'OCR & Multilingual'}
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">
                {uiLang === 'ar' ? 'الأستاذ الذكي 24/7' : uiLang === 'fr' ? 'Tuteur IA FAHAMNI' : 'Ask AI Tutor'}
              </h2>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {uiLang === 'ar'
                ? 'شرح بيداغوجي مبسط خطوة بخطوة باللغات العربية، الدارجة الجزائرية، والفرنسية مع استخراج النصوص من الصور والملفات.'
                : uiLang === 'fr'
                  ? 'Explications pédagogiques étape par étape en arabe, darija, français ou anglais.'
                  : 'Step-by-step pedagogical explanations in Arabic, Algerian Darija, French, or English with image & PDF parsing.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ai-tutor')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-2 shadow-[0_2px_8px_rgba(36,89,211,0.25)] cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'طرح سؤال على الأستاذ الذكي' : uiLang === 'fr' ? 'Lancer le Tuteur IA' : 'Launch AI Tutor'}</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-surface-container-high text-primary flex items-center justify-center">
                <FolderOpen className="w-5 h-5" aria-hidden="true" />
              </span>
              <span className="text-[11px] font-semibold font-code-formula text-on-surface-variant">
                {typeof data?.stats.examsPublishedTotal === 'number'
                  ? data.stats.examsPublishedTotal
                  : '—'}{' '}
                {uiLang === 'ar' ? 'موضوع متاح' : uiLang === 'fr' ? 'sujets' : 'Live Papers'}
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">
                {levelLabel === 'BEM'
                  ? (uiLang === 'ar' ? 'أرشيف امتحانات البيام (BEM)' : uiLang === 'fr' ? 'Archives Épreuves BEM' : 'BEM Exam Archive')
                  : levelLabel === 'UNIVERSITY'
                    ? (uiLang === 'ar' ? 'أرشيف الامتحانات الجامعية' : uiLang === 'fr' ? 'Archives Universitaires' : 'University Exam Archive')
                    : (uiLang === 'ar' ? 'أرشيف البكالوريا والامتحانات' : uiLang === 'fr' ? 'Archives Examens BAC' : 'BAC & Exam Archive')}
              </h2>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {levelLabel === 'BEM'
                ? (uiLang === 'ar'
                    ? 'مواضيع وحلول شهادة التعليم المتوسط من سنة 2018 إلى 2026 مع التصحيح النموذجي.'
                    : uiLang === 'fr'
                      ? 'Sujets et corrigés officiels du BEM (4AM) de 2018 à 2026.'
                      : 'Official BEM middle school exam papers and official solutions from 2018 to 2026.')
                : (uiLang === 'ar'
                    ? 'مواضيع وحلول الامتحانات الرسمية من وزارة التربية والتعليم العالي مقسمة حسب السنوات والشعب.'
                    : uiLang === 'fr'
                      ? 'Sujets et corrigés officiels du Ministère et des universités algériennes.'
                      : 'Official ministry & Algerian university exams filterable by branch, faculty, semester, and year.')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('exam-archive')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <SearchCheck className="w-4 h-4" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'تصفح أرشيف الامتحانات' : uiLang === 'fr' ? 'Parcourir les Archives' : 'Browse Exam Archive'}</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center">
                <Brain className="w-5 h-5" aria-hidden="true" />
              </span>
              <span className="text-[11px] font-bold text-secondary">
                {uiLang === 'ar' ? 'تحديات مؤقتة' : uiLang === 'fr' ? 'Modes Chronométrés' : 'Timed Modes'}
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">
                {uiLang === 'ar' ? 'مركز التدريب والتحديات' : uiLang === 'fr' ? 'Centre d\'Entraînement' : 'Practice Center'}
              </h2>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {uiLang === 'ar'
                ? 'اختبارات كويز تفاعلية، بطاقات مراجعة، وتمارين محاكاة بالوقت مع تصحيح ذكي فوري.'
                : uiLang === 'fr'
                  ? 'Quizz interactifs, flashcards et simulations d\'examens chronométrés.'
                  : 'Interactive quizzes, flashcards, and timed Wilaya BAC Blanc simulations with automatic AI grading.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('practice-center')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <PlayCircle className="w-4 h-4" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'بدء التمارين والتحديات' : uiLang === 'fr' ? 'Commencer l\'Entraînement' : 'Start Practice Drill'}</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-surface-container-high text-primary flex items-center justify-center">
                <Route className="w-5 h-5" aria-hidden="true" />
              </span>
              <span className="text-[11px] font-semibold text-on-surface-variant">
                {uiLang === 'ar' ? 'مسارات رقمية' : uiLang === 'fr' ? 'Parcours Numériques' : 'Digital Paths'}
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">
                {uiLang === 'ar' ? 'خطة المراجعة الذكية' : uiLang === 'fr' ? 'Plan de Révision' : 'Learning Roadmap'}
              </h2>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {uiLang === 'ar'
                ? 'دروس ملخصة وجداول مراجعة مرتبة حسب المعاملات الرسمية لوزارة التربية الوطنية.'
                : uiLang === 'fr'
                  ? 'Leçons condensées et programmes de révision priorisés par les coefficients officiels.'
                  : 'Structured digital lessons and revision schedules prioritized by official Algerian coefficients.'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('my-learning')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <Calendar className="w-4 h-4" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'عرض خطة المراجعة' : uiLang === 'fr' ? 'Voir le Plan' : 'View Study Plan'}</span>
          </button>
        </div>
      </section>

      {/* MAIN TWO-COLUMN WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT COLUMN */}
        <div className="lg:col-span-8 flex flex-col gap-8">
          {/* AI Study Companion: High-Priority Sub-Topic Recommendation */}
          <StudyCompanionWidget
            refreshSignal={activeDailyGoalSnapshot.updatedAt}
            aiConfigured={data?.aiConfigured}
            waitingForConfig={loading && !data}
            onAskTutorTopic={onAskTutorTopic}
            onStartPractice={() => onNavigate('practice-center')}
          />

          {/* Recommended Digital Lessons from PostgreSQL */}
          <section className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold text-on-surface tracking-tight">
                {uiLang === 'ar'
                  ? 'دروس دراسية موصى بها لمستواك'
                  : uiLang === 'fr'
                    ? 'Leçons Numériques Recommandées'
                    : 'Recommended Digital Lessons'}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('my-learning')}
                className="text-xs text-primary hover:underline font-semibold flex items-center gap-1 cursor-pointer"
              >
                {uiLang === 'ar' ? 'الخطة الكاملة' : uiLang === 'fr' ? 'Parcours Complet' : 'Full Roadmap'} <ChevronRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
              </button>
            </div>

            {loading ? (
              <div className="rounded-2xl bg-surface-container-lowest p-8 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
                <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
                <span>{uiLang === 'ar' ? 'جاري تحميل الدروس الموصى بها...' : uiLang === 'fr' ? 'Chargement des leçons recommandées...' : 'Loading recommended courses from PostgreSQL...'}</span>
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                {(data?.recommendedLessons ?? []).map((course) => (
                  <div
                    key={course.courseId}
                    className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-xl bg-surface-container-high flex items-center justify-center text-primary font-code-formula font-bold text-sm shrink-0">
                          C{course.coefficient}
                        </div>
                        <div className="flex flex-col">
                          <div className="flex items-center gap-2 text-xs text-on-surface-variant">
                            <span className="font-bold text-primary">{course.subjectName}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-code-formula">Coeff {course.coefficient}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-code-formula text-secondary font-semibold">
                              {course.progressPercent}% {uiLang === 'ar' ? 'مكتمل' : uiLang === 'fr' ? 'terminé' : 'Complete'}
                            </span>
                          </div>
                          <h3 className="text-base text-on-surface font-bold mt-0.5">
                            {course.title}
                          </h3>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onAskTutorTopic(
                            `Explique-moi le cours "${course.title}" (${course.nextLessonTitle}) étape par étape avec un exercice type examen algérien.`,
                            course.subjectName
                          )
                        }
                        className="shrink-0 py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-2 shadow-xs cursor-pointer whitespace-nowrap"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span>{uiLang === 'ar' ? 'دراسة مع الأستاذ الذكي' : uiLang === 'fr' ? 'Étudier avec l\'IA' : 'Study with AI'}</span>
                      </button>
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                        <div
                          className="h-full bg-primary-container rounded-full transition-all"
                          style={{ width: `${Math.max(8, course.progressPercent)}%` }}
                        />
                      </div>
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between text-xs text-on-surface-variant gap-1">
                        <span>
                          {uiLang === 'ar' ? 'الدرس القادم:' : uiLang === 'fr' ? 'Prochaine leçon:' : 'Next Lesson:'}{' '}
                          <strong className="text-on-surface">{course.nextLessonTitle}</strong>
                        </span>
                        <span className="font-code-formula text-xs">
                          {course.completedCount}/{course.lessonsCount} {uiLang === 'ar' ? 'دروس' : 'lessons'} · {course.estimatedMinutes} min
                        </span>
                      </div>
                    </div>

                    {course.sampleFormula && (
                      <div className="p-3 rounded-xl bg-surface-container-low flex items-center gap-2 text-xs text-on-surface overflow-x-auto">
                        <FunctionSquare className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                        <MathText text={course.sampleFormula} pureLatex />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Weekly Top Students Leaderboard */}
          <WeeklyLeaderboardCard
            refreshSignal={activeDailyGoalSnapshot.updatedAt}
            onStartPractice={() => onNavigate('practice-center')}
          />

          {/* Daily AI Exam Simulation Card */}
          <section className="rounded-2xl bg-gradient-to-br from-primary-container to-primary text-on-primary p-6 sm:p-7 shadow-md relative overflow-hidden flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 relative z-10">
              <span className="text-xs font-bold text-secondary-fixed uppercase tracking-wider">
                {uiLang === 'ar' ? 'محاكاة رسمية بالوقت' : uiLang === 'fr' ? 'Simulation Chronométrée Officielle' : 'Timed Mock Exam Simulation'}
              </span>
              <span className="font-code-formula text-xs text-on-primary-container">
                ONEC 0.25-pt Rubric
              </span>
            </div>

            <div className="flex flex-col gap-1.5 relative z-10">
              <h3 className="text-xl font-bold text-on-primary leading-snug">
                {uiLang === 'ar'
                  ? `محاكاة امتحان ${levelLabel} التجريبي والتصحيح الفوري`
                  : uiLang === 'fr'
                    ? `Simulation d'Examen ${levelLabel} & Correction Instantanée`
                    : `Wilaya ${levelLabel} Blanc Simulator & Instant AI Grading`}
              </h3>
              <p className="text-xs sm:text-sm text-on-primary-container max-w-2xl leading-relaxed">
                {uiLang === 'ar'
                  ? 'تدرب في ظروف امتحان رسمية بالوقت المحدد مع اختيار الموضوع الأول أو الثاني والتصحيح الفوري بالذكاء الاصطناعي.'
                  : uiLang === 'fr'
                    ? 'Entraînez-vous dans les conditions officielles d\'examen chronométré avec correction IA instantanée.'
                    : 'Practice under authentic timed exam conditions with Sujet 1 / Sujet 2 selection and immediate step-by-step AI grading.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 relative z-10">
              <span className="text-xs text-on-primary-container">
                {uiLang === 'ar' ? `مخصص لـ ${profile.branch || levelLabel}` : `Tailored to ${profile.branch} (${levelLabel})`}
              </span>
              <button
                type="button"
                onClick={onStartSimulator}
                className="py-2.5 px-5 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold hover:bg-surface-container-low transition-all shadow-sm flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Terminal className="w-4 h-4" aria-hidden="true" />
                <span>{uiLang === 'ar' ? 'بدء محاكاة الامتحان' : uiLang === 'fr' ? 'Lancer la Simulation' : 'Launch Timed Simulator'}</span>
              </button>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN */}
        <div className="lg:col-span-4 flex flex-col gap-8">
          {/* Daily Goals Circular Progress Widget */}
          <DailyGoalsWidget
            snapshot={activeDailyGoalSnapshot}
            loading={loading}
            uiLang={uiLang}
            onSnapshotUpdated={applyDailyGoalSnapshot}
            onStreakUpdated={(nextStreakDays) => {
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      stats: {
                        ...prev.stats,
                        studyStreakDays: nextStreakDays,
                      },
                    }
                  : prev
              );
              void Promise.resolve(onGoalUpdated?.());
            }}
            onGoalUpdated={onGoalUpdated}
          />

          {/* Badges Summary Widget */}
          <DashboardBadgesWidget
            onOpenAchievements={() => onNavigate('achievements')}
            refreshSignal={activeDailyGoalSnapshot.updatedAt}
            uiLang={uiLang}
          />

          {/* Global Learning Streaks Top-5 Leaderboard Widget */}
          <GlobalLearningStreaksWidget
            refreshSignal={activeDailyGoalSnapshot.updatedAt}
            onViewAchievements={() => onNavigate('achievements')}
          />

          {/* Upcoming Algerian Exams */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-on-surface">Upcoming Exams</h2>
              <span className="text-xs font-bold text-primary">{levelLabel}</span>
            </div>
            <div className="flex flex-col gap-3">
              {(data?.upcomingExams ?? []).length === 0 ? (
                <div className="p-3.5 rounded-xl bg-surface-container-low text-xs text-on-surface-variant">
                  {loading
                    ? uiLang === 'ar'
                      ? 'جاري تحميل المواعيد...'
                      : uiLang === 'fr'
                        ? 'Chargement des examens...'
                        : 'Loading official dates...'
                    : uiLang === 'ar'
                      ? 'لا توجد امتحانات رسمية قادمة مسجلة حالياً.'
                      : uiLang === 'fr'
                        ? 'Aucune échéance officielle enregistrée.'
                        : 'No upcoming official exams scheduled.'}
                </div>
              ) : (
                (data?.upcomingExams ?? []).map((item) => (
                  <div
                    key={item.title}
                    className="p-3.5 rounded-xl bg-surface-container-low flex items-center justify-between gap-3"
                  >
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-on-surface">{item.title}</span>
                      <span className="text-[11px] text-on-surface-variant">{item.dateLabel}</span>
                    </div>
                    <span className="font-code-formula text-xs font-bold text-primary whitespace-nowrap">
                      J-{item.daysLeft}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Saved for Later (Quick-Bookmarked Exams) */}
          <section
            aria-label="Saved for Later exams"
            className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <Bookmark className="w-4 h-4 text-primary fill-current shrink-0" aria-hidden="true" />
                <h2 className="text-base font-bold text-on-surface truncate">Saved for Later</h2>
                {(data?.savedForLaterExams?.length ?? 0) > 0 && (
                  <span className="font-code-formula text-xs font-bold text-primary tabular-nums">
                    {data!.savedForLaterExams.length}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => onNavigate('exam-archive')}
                className="text-xs text-primary font-semibold hover:underline cursor-pointer whitespace-nowrap shrink-0"
              >
                Browse Archive
              </button>
            </div>

            {!data?.savedForLaterExams?.length ? (
              <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-3">
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  Pin exams using the Quick Bookmark icon in the archive to keep priority papers ready for your next revision block.
                </p>
                <button
                  type="button"
                  onClick={() => onNavigate('exam-archive')}
                  className="self-start py-1.5 px-3 rounded-lg bg-surface-container-lowest text-primary text-xs font-semibold hover:bg-surface-container transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Open Exam Archive</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {data.savedForLaterExams.map((item) => (
                  <div
                    key={item.id}
                    className="p-3.5 rounded-xl bg-surface-container-low flex flex-col gap-3"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex flex-col min-w-0">
                        <span className="text-xs font-bold text-on-surface leading-snug">
                          {item.title}
                        </span>
                        <span className="text-[11px] text-on-surface-variant font-code-formula tabular-nums">
                          {item.program} {item.year} · {item.subjectName} · C{item.coeff}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveSavedExam(item.id)}
                        disabled={removingBookmarkId === item.id}
                        aria-label={`Remove ${item.title} from Saved for Later`}
                        title="Unpin from Saved for Later"
                        className="p-1.5 rounded-lg text-primary bg-primary-fixed hover:bg-error-container/40 hover:text-error transition-colors cursor-pointer shrink-0"
                      >
                        {removingBookmarkId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <Bookmark className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenExam(item.slug, 'pdf')}
                        className="flex-1 py-1.5 px-2.5 rounded bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>Preview</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenExam(item.slug, 'split')}
                        className="flex-1 py-1.5 px-2.5 rounded bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-1 shadow-xs cursor-pointer whitespace-nowrap"
                      >
                        <Eye className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>AI Breakdown</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Recently Viewed Exams (from PostgreSQL) */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-on-surface">
                {data?.recentlyViewedExams?.[0]?.isHistory
                  ? 'Recently Viewed Exams'
                  : 'Recommended Exam Papers'}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('exam-archive')}
                className="text-xs text-primary font-semibold hover:underline cursor-pointer"
              >
                Full Archive
              </button>
            </div>

            <div className="flex flex-col gap-3">
              {(data?.recentlyViewedExams ?? []).map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-xl bg-surface-container-low flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-on-surface leading-snug">
                        {item.title}
                      </span>
                      <span className="text-[11px] text-on-surface-variant">
                        {item.program} {item.year} · {item.subjectName}
                      </span>
                    </div>
                    <span className="font-code-formula text-[10px] font-bold text-secondary shrink-0">
                      {item.status === 'MASTERED' ? 'Mastered' : item.status === 'SUGGESTED' ? 'New' : 'Viewed'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenExam(item.slug, 'pdf')}
                      className="flex-1 py-1.5 px-2.5 rounded bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenExam(item.slug, 'split')}
                      className="flex-1 py-1.5 px-2.5 rounded bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-1 shadow-xs cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>AI Breakdown</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Subject Mastery Index */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <h2 className="text-base font-bold text-on-surface">Subject Mastery</h2>
                <span className="text-xs text-on-surface-variant">Synced with your progress</span>
              </div>
              <span className="font-code-formula text-xs text-primary font-bold">
                {data?.stats.avgAccuracyPercent ?? 0}% Quiz Avg
              </span>
            </div>

            <div className="flex flex-col gap-3.5">
              {(data?.subjectMastery ?? []).map((row) => (
                <div key={row.subjectId} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-on-surface font-medium truncate">
                      {row.name} (C{row.coefficient})
                    </span>
                    <span className="font-code-formula font-bold text-primary">
                      {row.masteryPercent}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                    <div
                      className="h-full bg-primary-container rounded-full transition-all"
                      style={{ width: `${row.masteryPercent}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onNavigate('my-progress')}
              className="w-full py-2 px-3 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <BarChart3 className="w-4 h-4" aria-hidden="true" />
              <span>Detailed Progress Analytics</span>
            </button>
          </section>

          {/* Subscription Plan Card */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-primary" aria-hidden="true" />
                <h2 className="text-sm font-bold text-on-surface">{profile.planName}</h2>
              </div>
              <span className="font-code-formula text-xs font-bold text-secondary">
                {profile.planPrice}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-surface-container-low flex items-start gap-2.5">
              <Lightbulb className="w-4 h-4 text-secondary shrink-0 mt-0.5" aria-hidden="true" />
              <p className="text-[11px] text-on-surface-variant leading-relaxed">
                Upload handwritten photos or exam PDFs to FAHAMNI AI for structured step-by-step teaching.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="w-full py-2 px-3 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors cursor-pointer"
            >
              Manage Subscription
            </button>
          </section>
        </div>
      </div>

      {/* Subtle End-of-Day Daily Goal Pace Reminder Toast */}
      <DailyGoalReminderToast
        snapshot={activeDailyGoalSnapshot}
        studentKey={profile.email}
        loading={loading}
        onStartStudySession={handleStartQuickSessionFromToast}
        onStartExercisePractice={onStartSimulator}
      />
    </div>
  );
};
