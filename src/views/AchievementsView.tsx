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
import { PageId } from '../types';
import { BadgeEmblem } from '../components/BadgeEmblem';

interface AchievementsViewProps {
  onNavigate: (page: PageId) => void;
}

type CategoryFilter = 'ALL' | AchievementCategory;
type StatusFilter = 'ALL' | 'UNLOCKED' | 'IN_PROGRESS';

const CATEGORY_TABS: { id: CategoryFilter; label: string }[] = [
  { id: 'ALL', label: 'All Badges' },
  { id: 'STUDY_HABITS', label: 'Study Habits' },
  { id: 'DAILY_GOALS', label: 'Daily Goals' },
  { id: 'STREAKS', label: 'Study Streaks' },
  { id: 'CONSISTENCY', label: 'Mastery & Volume' },
];

const TIER_LABEL: Record<string, string> = {
  BRONZE: 'Bronze',
  SILVER: 'Silver',
  GOLD: 'Gold',
  PLATINUM: 'Platinum',
};

const CATEGORY_LABEL: Record<AchievementCategory, string> = {
  STUDY_HABITS: 'Study Habits',
  DAILY_GOALS: 'Daily Goals',
  STREAKS: 'Study Streaks',
  CONSISTENCY: 'Mastery & Volume',
};

export const AchievementsView: React.FC<AchievementsViewProps> = ({ onNavigate }) => {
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
            <span>Retry</span>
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
                <span>Dashboard</span>
              </button>
              <span aria-hidden="true">/</span>
              <span className="font-medium text-on-surface">Achievements &amp; Badges</span>
            </div>

            <div className="flex flex-wrap items-baseline gap-2.5 mt-1">
              <h1 className="font-display-heading text-2xl sm:text-3xl font-bold text-on-surface tracking-tight text-balance">
                Academic Achievements
              </h1>
              <span className="text-base font-arabic font-bold text-primary" dir="rtl">
                الإنجازات والأوسمة الدراسية
              </span>
            </div>
            <p className="text-sm text-on-surface-variant max-w-2xl leading-relaxed">
              Earn digital badges from your historical study activity in{' '}
              <span className="font-code-formula font-semibold text-on-surface">student_progress</span>
              — including Early Bird morning sessions, Marathon focus blocks, multi-day streaks, and daily goals.
            </p>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('practice-center')}
              className="py-2.5 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors inline-flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Practice to Unlock</span>
            </button>
          </div>
        </div>

        {/* 4-Column Achievement Metrics Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">Badges Unlocked</span>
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
            <span className="text-xs text-on-surface-variant font-medium">Achievement Points</span>
            <div className="flex items-baseline gap-1.5">
              <span className="text-2xl font-bold text-primary font-code-formula tabular-nums">
                {loading && !summary ? '—' : summary?.totalPoints ?? 0}
              </span>
              <span className="text-xs text-on-surface-variant font-code-formula tabular-nums">
                / {summary?.maxPoints ?? 2300} pts
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant">
              Bronze · Silver · Gold · Platinum tiers
            </span>
          </div>

          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">Current Study Streak</span>
            <div className="flex items-center gap-1.5">
              <Flame className="w-5 h-5 text-tertiary-container shrink-0" />
              <span className="text-2xl font-bold text-on-surface font-code-formula tabular-nums">
                {loading && !summary ? '—' : `${summary?.currentStreakDays ?? 0}d`}
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant font-code-formula tabular-nums">
              Best 30d run: {summary?.bestStreakInPeriod ?? 0} days
            </span>
          </div>

          <div className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-1">
            <span className="text-xs text-on-surface-variant font-medium">30-Day Goals Met</span>
            <div className="flex items-center gap-1.5">
              <Target className="w-5 h-5 text-secondary shrink-0" />
              <span className="text-2xl font-bold text-secondary font-code-formula tabular-nums">
                {loading && !summary ? '—' : `${summary?.goalsMetLast30Days ?? 0}/30`}
              </span>
            </div>
            <span className="text-[11px] text-on-surface-variant font-code-formula tabular-nums">
              {summary?.totalMinutesLogged ?? 0}m logged · {summary?.totalExercisesCompleted ?? 0}{' '}
              exercises
            </span>
          </div>
        </div>
      </section>

      {/* Filter Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Filter badges by category"
          className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-surface-container-low w-fit"
        >
          {CATEGORY_TABS.map((tab) => (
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
          aria-label="Filter badges by status"
          className="inline-flex items-center gap-1 p-1 rounded-xl bg-surface-container-low w-fit"
        >
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'UNLOCKED', label: 'Unlocked' },
              { id: 'IN_PROGRESS', label: 'In Progress' },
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
            No badges match this filter yet
          </p>
          <p className="text-xs text-on-surface-variant max-w-md">
            Switch filters to inspect upcoming milestones or complete today&apos;s daily study goal
            on the Dashboard to unlock your next badge.
          </p>
          <button
            type="button"
            onClick={() => {
              setCategoryFilter('ALL');
              setStatusFilter('ALL');
            }}
            className="mt-1 py-2 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors cursor-pointer"
          >
            Reset Filters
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
                      {TIER_LABEL[badge.tier] ?? badge.tier}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{CATEGORY_LABEL[badge.category]}</span>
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
                          Unlocked
                          {badge.unlockedDateLabel && badge.unlockedDateLabel !== 'Earned'
                            ? ` · ${badge.unlockedDateLabel}`
                            : ''}
                        </span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-3.5 h-3.5 text-on-surface-variant shrink-0" />
                        <span>In Progress</span>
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
