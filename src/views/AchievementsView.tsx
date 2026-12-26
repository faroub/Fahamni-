import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Flame,
  Lock,
  Play,
  RefreshCw,
  Target,
  Trophy,
} from 'lucide-react';
import {
  AchievementCategory,
  fetchStudentAchievements,
  StudentAchievementsResponse,
} from '../services/achievementsClientService';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { PageId, UiLang } from '../types';
import { BadgeEmblem } from '../components/BadgeEmblem';

interface AchievementsViewProps {
  uiLang?: UiLang;
  onNavigate: (page: PageId) => void;
}

type CategoryFilter = 'ALL' | AchievementCategory;
type StatusFilter = 'ALL' | 'UNLOCKED' | 'IN_PROGRESS';

const COPY = {
  ar: {
    dashboard: 'الرئيسية',
    breadcrumb: 'الإنجازات والأوسمة',
    title: 'الإنجازات الدراسية',
    description: 'اكسب أوسمة رقمية من نشاطك الدراسي، بما في ذلك جلسات الصباح، وفترات التركيز، وسلاسل الدراسة، والأهداف اليومية.',
    practice: 'تدرّب لفتح الأوسمة',
    unlocked: 'الأوسمة المكتسبة',
    points: 'نقاط الإنجاز',
    tiers: 'برونزي · فضي · ذهبي · بلاتيني',
    streak: 'سلسلة الدراسة الحالية',
    bestRun: 'أفضل سلسلة خلال 30 يوماً:',
    days: 'يوم',
    goals: 'الأهداف المحققة خلال 30 يوماً',
    logged: 'دراسة مسجلة',
    exercises: 'تمرين',
    categoryFilter: 'تصفية الأوسمة حسب الفئة',
    statusFilter: 'تصفية الأوسمة حسب الحالة',
    noMatches: 'لا توجد أوسمة تطابق هذا التصفية حالياً',
    noMatchesDescription: 'غيّر عوامل التصفية لعرض الإنجازات القادمة، أو أكمل هدف الدراسة اليومي لفتح وسامك التالي.',
    reset: 'إعادة ضبط عوامل التصفية',
    all: 'الكل',
    inProgress: 'قيد التقدم',
    bronze: 'برونزي',
    silver: 'فضي',
    gold: 'ذهبي',
    platinum: 'بلاتيني',
    studyHabits: 'عادات الدراسة',
    dailyGoals: 'الأهداف اليومية',
    streaks: 'سلاسل الدراسة',
    mastery: 'الإتقان والإنجاز',
    retry: 'إعادة المحاولة',
    unlockedStatus: 'مكتسب',
  },
  fr: {
    dashboard: 'Tableau de bord',
    breadcrumb: 'Réussites et badges',
    title: 'Réussites scolaires',
    description: 'Gagnez des badges grâce à votre activité d’étude : séances matinales, périodes de concentration, séries de jours et objectifs quotidiens.',
    practice: 'S’entraîner pour débloquer',
    unlocked: 'Badges débloqués',
    points: 'Points de réussite',
    tiers: 'Bronze · Argent · Or · Platine',
    streak: 'Série d’étude actuelle',
    bestRun: 'Meilleure série sur 30 jours :',
    days: 'jours',
    goals: 'Objectifs atteints en 30 jours',
    logged: 'étudiées',
    exercises: 'exercices',
    categoryFilter: 'Filtrer les badges par catégorie',
    statusFilter: 'Filtrer les badges par statut',
    noMatches: 'Aucun badge ne correspond à ce filtre pour le moment',
    noMatchesDescription: 'Changez les filtres pour voir les prochains jalons ou terminez votre objectif d’étude quotidien pour débloquer un badge.',
    reset: 'Réinitialiser les filtres',
    all: 'Tout',
    inProgress: 'En cours',
    bronze: 'Bronze',
    silver: 'Argent',
    gold: 'Or',
    platinum: 'Platine',
    studyHabits: 'Habitudes d’étude',
    dailyGoals: 'Objectifs quotidiens',
    streaks: 'Séries d’étude',
    mastery: 'Maîtrise et volume',
    retry: 'Réessayer',
    unlockedStatus: 'Débloqué',
  },
  en: {
    dashboard: 'Dashboard',
    breadcrumb: 'Achievements & Badges',
    title: 'Academic Achievements',
    description: 'Earn digital badges from your study activity, including morning sessions, focus blocks, study streaks, and daily goals.',
    practice: 'Practice to Unlock',
    unlocked: 'Badges Unlocked',
    points: 'Achievement Points',
    tiers: 'Bronze · Silver · Gold · Platinum tiers',
    streak: 'Current Study Streak',
    bestRun: 'Best 30-day run:',
    days: 'days',
    goals: '30-Day Goals Met',
    logged: 'm logged',
    exercises: 'exercises',
    categoryFilter: 'Filter badges by category',
    statusFilter: 'Filter badges by status',
    noMatches: 'No badges match this filter yet',
    noMatchesDescription: 'Switch filters to inspect upcoming milestones or complete today’s study goal to unlock your next badge.',
    reset: 'Reset Filters',
    all: 'All',
    inProgress: 'In Progress',
    bronze: 'Bronze',
    silver: 'Silver',
    gold: 'Gold',
    platinum: 'Platinum',
    studyHabits: 'Study Habits',
    dailyGoals: 'Daily Goals',
    streaks: 'Study Streaks',
    mastery: 'Mastery & Volume',
    retry: 'Retry',
    unlockedStatus: 'Unlocked',
  },
} as const;

export const AchievementsView: React.FC<AchievementsViewProps> = ({ uiLang = 'ar', onNavigate }) => {
  const copy = COPY[uiLang];
  const categoryTabs: { id: CategoryFilter; label: string }[] = [
    { id: 'ALL', label: copy.all },
    { id: 'STUDY_HABITS', label: copy.studyHabits },
    { id: 'DAILY_GOALS', label: copy.dailyGoals },
    { id: 'STREAKS', label: copy.streaks },
    { id: 'CONSISTENCY', label: copy.mastery },
  ];
  const categoryLabels: Record<AchievementCategory, string> = {
    STUDY_HABITS: copy.studyHabits,
    DAILY_GOALS: copy.dailyGoals,
    STREAKS: copy.streaks,
    CONSISTENCY: copy.mastery,
  };
  const tierLabels: Record<string, string> = {
    BRONZE: copy.bronze,
    SILVER: copy.silver,
    GOLD: copy.gold,
    PLATINUM: copy.platinum,
  };
  const [data, setData] = useState<StudentAchievementsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');

  const loadAchievements = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const payload = await fetchStudentAchievements();
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load your achievements.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAchievements();
  }, [loadAchievements]);

  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated(() => {
      void loadAchievements();
    });
    return unsubscribe;
  }, [loadAchievements]);

  const filteredBadges = useMemo(() => {
    const list = data?.badges ?? [];
    return list.filter((badge) => {
      if (categoryFilter !== 'ALL' && badge.category !== categoryFilter) return false;
      if (statusFilter === 'UNLOCKED' && !badge.unlocked) return false;
      if (statusFilter === 'IN_PROGRESS' && badge.unlocked) return false;
      return true;
    });
  }, [data, categoryFilter, statusFilter]);

  const summary = data?.summary;

  return (
    <div className="px-6 lg:px-12 py-8 flex flex-col gap-8 max-w-[1520px] mx-auto w-full">
      {error && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-error-container text-on-error-container text-xs font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={loadAchievements}
            className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{copy.retry}</span>
          </button>
        </div>
      )}

      {/* Hero Header Banner */}
      <section className="rounded-2xl bg-surface-container-lowest shadow-sm p-6 lg:p-8 flex flex-col gap-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2 text-xs text-on-surface-variant">
              <button
                type="button"
                onClick={() => onNavigate('dashboard')}
                className="inline-flex items-center gap-1 text-primary font-semibold hover:underline cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 rtl:rotate-180" />
                <span>{copy.dashboard}</span>
              </button>
              <span aria-hidden="true">/</span>
              <span className="font-medium text-on-surface">{copy.breadcrumb}</span>
            </div>

            <div className="flex flex-wrap items-baseline gap-2.5 mt-1">
              <h1 className="font-display-heading text-2xl sm:text-3xl font-bold text-on-surface tracking-tight text-balance">
                {copy.title}
              </h1>
              <span className="text-base font-arabic font-bold text-primary" dir="rtl">
                الإنجازات والأوسمة الدراسية
              </span>
            </div>
            <p className="text-sm text-on-surface-variant max-w-2xl leading-relaxed">
              {copy.description}
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('practice-center')}
              className="py-2.5 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors inline-flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{copy.practice}</span>
            </button>
          </div>
        </div>

        {/* 4-Column Achievement Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">{copy.unlocked}</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold text-on-surface font-code-formula tabular-nums">
                {loading && !summary ? '—' : summary?.unlockedCount ?? 0}
              </span>
              <span className="text-xs text-on-surface-variant font-code-formula tabular-nums">
                / {summary?.totalCount ?? 18} ({summary?.completionPercent ?? 0}%)
              </span>
            </div>
            <div className="w-full h-1.5 rounded-full bg-surface-container-highest overflow-hidden mt-1">
              <div
                className="h-full rounded-full bg-secondary transition-all duration-500"
                style={{ width: `${summary?.completionPercent ?? 0}%` }}
              />
            </div>
          </div>

          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">{copy.points}</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold text-primary font-code-formula tabular-nums">
                {loading && !summary ? '—' : summary?.totalPoints ?? 0}
              </span>
              <span className="text-xs text-on-surface-variant font-code-formula tabular-nums">
                / {summary?.maxPoints ?? 2300} pts
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant">
              {copy.tiers}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">{copy.streak}</span>
            <div className="flex items-center gap-1.5">
              <Flame className="w-5 h-5 text-tertiary-container shrink-0" />
              <span className="text-2xl font-bold text-on-surface font-code-formula tabular-nums">
                {loading && !summary ? '—' : `${summary?.currentStreakDays ?? 0}d`}
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant font-code-formula tabular-nums">
              {copy.bestRun} {summary?.bestStreakInPeriod ?? 0} {copy.days}
            </span>
          </div>

          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">{copy.goals}</span>
            <div className="flex items-center gap-1.5">
              <Target className="w-5 h-5 text-secondary shrink-0" />
              <span className="text-2xl font-bold text-secondary font-code-formula tabular-nums">
                {loading && !summary ? '—' : `${summary?.goalsMetLast30Days ?? 0}/30`}
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant font-code-formula tabular-nums">
              {summary?.totalMinutesLogged ?? 0} {copy.logged} · {summary?.totalExercisesCompleted ?? 0}{' '}
              {copy.exercises}
            </span>
          </div>
        </div>
      </section>

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          role="group"
          aria-label={copy.categoryFilter}
          className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-surface-container-low w-fit"
        >
          {categoryTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setCategoryFilter(tab.id)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                categoryFilter === tab.id
                  ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div
          role="group"
          aria-label={copy.statusFilter}
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-surface-container-low w-fit"
        >
          {(
            [
              { id: 'ALL', label: copy.all },
              { id: 'UNLOCKED', label: copy.unlockedStatus },
              { id: 'IN_PROGRESS', label: copy.inProgress },
            ] as { id: StatusFilter; label: string }[]
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                statusFilter === tab.id
                  ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Badges Grid */}
      {loading && !data ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="h-44 rounded-2xl bg-surface-container-lowest shadow-sm p-5 animate-pulse"
            />
          ))}
        </div>
      ) : filteredBadges.length === 0 ? (
        <div className="rounded-2xl bg-surface-container-lowest shadow-sm p-10 flex flex-col items-center justify-center text-center gap-3">
          <Trophy className="w-8 h-8 text-on-surface-variant/60" />
          <p className="text-sm font-bold text-on-surface">
            {copy.noMatches}
          </p>
          <p className="text-xs text-on-surface-variant max-w-md">
            {copy.noMatchesDescription}
          </p>
          <button
            type="button"
            onClick={() => {
              setCategoryFilter('ALL');
              setStatusFilter('ALL');
            }}
            className="mt-1 py-2 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors cursor-pointer"
          >
            {copy.reset}
          </button>
        </div>
      ) : (
        <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredBadges.map((badge) => (
            <article
              key={badge.id}
              className={`rounded-2xl p-5 flex flex-col justify-between gap-4 transition-all ${
                badge.unlocked
                  ? 'bg-surface-container-lowest shadow-sm border border-secondary/25'
                  : 'bg-surface-container-lowest/85 shadow-xs border border-outline-variant/30'
              }`}
            >
              <div className="flex items-start gap-4">
                <BadgeEmblem
                  tier={badge.tier}
                  iconKey={badge.iconKey}
                  unlocked={badge.unlocked}
                  size="lg"
                />

                <div className="flex flex-col gap-1 min-w-0 flex-1">
                  {/* Quiet unboxed metadata line */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-on-surface-variant">
                    <span className="font-semibold text-on-surface">
                      {tierLabels[badge.tier] ?? badge.tier}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{categoryLabels[badge.category]}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-code-formula tabular-nums font-bold text-primary">
                      +{badge.points} pts
                    </span>
                  </div>

                  <h2 className="text-base font-bold text-on-surface leading-snug">
                    {badge.title}
                  </h2>
                  <span className="text-xs font-arabic font-semibold text-primary" dir="rtl">
                    {badge.arabicTitle}
                  </span>
                  <p className="text-xs text-on-surface-variant leading-relaxed mt-1">
                    {badge.description}
                  </p>
                </div>
              </div>

              {/* Dual-coded status + progress bar */}
              <div className="flex flex-col gap-1.5 pt-3 border-t border-outline-variant/20">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span
                    className={`inline-flex items-center gap-1.5 font-semibold ${
                      badge.unlocked ? 'text-secondary' : 'text-on-surface-variant'
                    }`}
                  >
                    {badge.unlocked ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-secondary shrink-0" />
                        <span>
                          {copy.unlockedStatus}
                          {badge.unlockedDateLabel && badge.unlockedDateLabel !== 'Earned'
                            ? ` · ${badge.unlockedDateLabel}`
                            : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5 text-on-surface-variant shrink-0" />
                        <span>{copy.inProgress}</span>
                      </>
                    )}
                  </span>

                  <span className="font-code-formula tabular-nums font-bold text-on-surface">
                    {badge.currentValue} / {badge.targetValue} {badge.unitLabel}
                  </span>
                </div>

                <div
                  role="progressbar"
                  aria-label={`${badge.title} progress`}
                  aria-valuemin={0}
                  aria-valuemax={badge.targetValue}
                  aria-valuenow={badge.currentValue}
                  className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden"
                >
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      badge.unlocked ? 'bg-secondary' : 'bg-primary-container'
                    }`}
                    style={{ width: `${Math.max(badge.unlocked ? 100 : 4, badge.progressPercent)}%` }}
                  />
                </div>
              </div>
            </article>
          ))}
        </section>
      )}
    </div>
  );
};
