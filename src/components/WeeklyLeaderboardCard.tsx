import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Award,
  Clock,
  Crown,
  Flame,
  Medal,
  Play,
  RefreshCw,
  Trophy,
} from 'lucide-react';
import {
  fetchWeeklyLeaderboard,
  LeaderboardScope,
  LeaderboardSortBy,
  WeeklyLeaderboardEntry,
  WeeklyLeaderboardResponse,
} from '../services/leaderboardClientService';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { t as translate } from '../lib/i18n';
import type { UiLang } from '../types';

interface WeeklyLeaderboardCardProps {
  refreshSignal?: string;
  onStartPractice: () => void;
  uiLang?: UiLang;
}

function formatStudyDuration(minutes: number): string {
  if (minutes < 60) return `${minutes}m`;
  const hrs = (minutes / 60).toFixed(1);
  return `${hrs}h`;
}

function renderRankIndicator(rank: number, uiLang: UiLang) {
  if (rank === 1) {
    return (
      <span
        aria-label={translate(uiLang, 'components.weeklyleaderboard.rank1')}
        className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-tertiary-fixed text-on-tertiary-fixed shrink-0"
      >
        <Crown className="w-4 h-4" />
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span
        aria-label={translate(uiLang, 'components.weeklyleaderboard.rank2')}
        className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-surface-container-high text-primary shrink-0"
      >
        <Medal className="w-4 h-4" />
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span
        aria-label={translate(uiLang, 'components.weeklyleaderboard.rank3')}
        className="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-secondary-container/50 text-on-secondary-container shrink-0"
      >
        <Award className="w-4 h-4" />
      </span>
    );
  }
  return (
    <span className="inline-flex items-center justify-center w-7 h-7 text-xs font-bold font-code-formula tabular-nums text-on-surface-variant shrink-0">
      #{rank}
    </span>
  );
}

export const WeeklyLeaderboardCard: React.FC<WeeklyLeaderboardCardProps> = ({
  refreshSignal,
  onStartPractice,
  uiLang = 'ar',
}) => {
  const [scope, setScope] = useState<LeaderboardScope>('ALL');
  const [sortBy, setSortBy] = useState<LeaderboardSortBy>('OVERALL');
  const [data, setData] = useState<WeeklyLeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLeaderboard = useCallback(async () => {
    setError(null);
    try {
      const payload = await fetchWeeklyLeaderboard({ scope, sortBy });
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : translate(uiLang, 'components.weeklyleaderboard.loadError'));
    } finally {
      setLoading(false);
    }
  }, [scope, sortBy]);

  useEffect(() => {
    setLoading(true);
    void loadLeaderboard();
  }, [loadLeaderboard, refreshSignal]);

  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated(() => {
      void loadLeaderboard();
    });
    return unsubscribe;
  }, [loadLeaderboard]);

  const currentUser = data?.currentUserEntry ?? null;
  const topEntries = data?.topEntries ?? [];
  const currentUserInTop = topEntries.some((entry) => entry.isCurrentUser);

  const renderEntryRow = (entry: WeeklyLeaderboardEntry) => {
    const wilayaShort = entry.wilaya.includes('—')
      ? entry.wilaya.split('—')[1].trim()
      : entry.wilaya;

    return (
      <div
        key={entry.anonymizedId}
        className={`grid grid-cols-12 items-center gap-2 px-3 py-2.5 rounded-xl transition-colors ${
          entry.isCurrentUser
            ? 'bg-primary-fixed/30'
            : 'hover:bg-surface-container-low/75'
        }`}
      >
        {/* Rank + Student Identity */}
        <div className="col-span-6 sm:col-span-5 flex items-center gap-2.5 min-w-0">
          {renderRankIndicator(entry.rank, uiLang)}
          <div
            aria-hidden="true"
            className={`w-8 h-8 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 ${
              entry.isCurrentUser
                ? 'bg-primary-container text-on-primary'
                : 'bg-surface-container-high text-on-surface'
            }`}
          >
            {entry.avatarInitials}
          </div>
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-xs font-bold text-on-surface truncate">
                {entry.displayName}
              </span>
              {entry.isCurrentUser && (
                <span className="text-[11px] font-bold text-primary shrink-0">
                  · You
                </span>
              )}
            </div>
            <span className="text-[11px] text-on-surface-variant truncate">
              {entry.educationLevel} · {wilayaShort}
            </span>
          </div>
        </div>

        {/* Weekly Study Hours */}
        <div className="col-span-3 sm:col-span-2 flex flex-col items-end">
          <span className="text-xs font-bold text-on-surface font-code-formula tabular-nums">
            {formatStudyDuration(entry.weeklyStudyMinutes)}
          </span>
          <span className="text-[10px] text-on-surface-variant font-code-formula tabular-nums inline-flex items-center gap-0.5">
            <Flame className="w-2.5 h-2.5 text-tertiary-container" />
            {entry.streakDays}d streak
          </span>
        </div>

        {/* Quiz Performance */}
        <div className="hidden sm:flex sm:col-span-3 flex-col items-end">
          <span className="text-xs font-bold text-secondary font-code-formula tabular-nums">
            {entry.weeklyQuizzesCount > 0 ? `${entry.weeklyAvgAccuracyPercent}%` : '—'}
          </span>
          <span className="text-[10px] text-on-surface-variant font-code-formula tabular-nums">
            {entry.weeklyQuizzesCount}{' '}
            {entry.weeklyQuizzesCount === 1 ? translate(uiLang, 'components.weeklyleaderboard.quizOne') : translate(uiLang, 'components.weeklyleaderboard.quizMany')}
          </span>
        </div>

        {/* Composite Score */}
        <div className="col-span-3 sm:col-span-2 flex flex-col items-end">
          <span className="text-xs font-bold text-primary font-code-formula tabular-nums">
            {entry.weeklyScorePoints} pts
          </span>
          <span className="text-[10px] text-on-surface-variant sm:hidden font-code-formula tabular-nums">
            {entry.weeklyQuizzesCount > 0 ? `${entry.weeklyAvgAccuracyPercent}%` : translate(uiLang, 'components.weeklyleaderboard.zeroQuizzes')}
          </span>
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label={translate(uiLang, 'components.weeklyleaderboard.sectionLabel')}
      className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <Trophy className="w-4 h-4 text-primary shrink-0" />
            <h2 className="text-lg font-bold text-on-surface tracking-tight">
              Top Students
            </h2>
            <span className="text-xs font-arabic font-semibold text-primary" dir="rtl">
              {translate(uiLang, 'components.weeklyleaderboard.arabicTitle')}
            </span>
          </div>
          <p className="text-xs text-on-surface-variant font-code-formula tabular-nums">
            <span>{data?.weekLabel ?? translate(uiLang, 'components.weeklyleaderboard.weekLabel')}</span>
            <span aria-hidden="true" className="mx-1.5">
              ·
            </span>
            <span>
              {data ? `${data.totalParticipants} active` : translate(uiLang, 'components.weeklyleaderboard.rankedBy')}
            </span>
            {currentUser && (
              <>
                <span aria-hidden="true" className="mx-1.5">
                  ·
                </span>
                <span className="font-semibold text-primary">
                  {translate(uiLang, 'components.weeklyleaderboard.yourRank', { rank: currentUser.rank })}
                </span>
              </>
            )}
          </p>
        </div>

        {/* Scope & Metric Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label={translate(uiLang, 'components.weeklyleaderboard.scopeAria')}
            className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container-low"
          >
            <button
              type="button"
              onClick={() => setScope('ALL')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                scope === 'ALL'
                  ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              All
            </button>
            <button
              type="button"
              onClick={() => setScope('LEVEL')}
              className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                scope === 'LEVEL'
                  ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {data?.userLevel ?? translate(uiLang, 'components.weeklyleaderboard.myLevel')}
            </button>
          </div>

          <div
            role="group"
            aria-label={translate(uiLang, 'components.weeklyleaderboard.sortAria')}
            className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container-low"
          >
            {(
              [
                { id: 'OVERALL', label: translate(uiLang, 'components.weeklyleaderboard.score') },
                { id: 'HOURS', label: translate(uiLang, 'components.weeklyleaderboard.hours') },
                { id: 'QUIZZES', label: translate(uiLang, 'components.weeklyleaderboard.quizzes') },
              ] as { id: LeaderboardSortBy; label: string }[]
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSortBy(opt.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  sortBy === opt.id
                    ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Column Headings */}
      {!loading && !error && topEntries.length > 0 && (
        <div className="grid grid-cols-12 items-center gap-2 px-3 pb-1.5 border-b border-outline-variant/25 text-[11px] font-semibold text-on-surface-variant">
          <span className="col-span-6 sm:col-span-5">{translate(uiLang, 'components.weeklyleaderboard.colStudent')}</span>
          <span className="col-span-3 sm:col-span-2 text-end">{translate(uiLang, 'components.weeklyleaderboard.colStudy')}</span>
          <span className="hidden sm:block sm:col-span-3 text-end">{translate(uiLang, 'components.weeklyleaderboard.colQuizAvg')}</span>
          <span className="col-span-3 sm:col-span-2 text-end">{translate(uiLang, 'components.weeklyleaderboard.colWeeklyPts')}</span>
        </div>
      )}

      {/* Body States */}
      {loading && !data ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-12 rounded-xl bg-surface-container-low animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="p-4 rounded-xl bg-error-container/50 text-on-error-container text-xs flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={loadLeaderboard}
            className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{translate(uiLang, 'components.weeklyleaderboard.retry')}</span>
          </button>
        </div>
      ) : topEntries.length === 0 ? (
        <div className="p-6 rounded-xl bg-surface-container-low/70 flex flex-col items-center text-center gap-2">
          <Clock className="w-5 h-5 text-primary" />
          <p className="text-xs font-bold text-on-surface">
            {translate(uiLang, 'components.weeklyleaderboard.emptyTitle')}
          </p>
          <p className="text-xs text-on-surface-variant max-w-md">
            {translate(uiLang, 'components.weeklyleaderboard.emptyBody')}
          </p>
          <button
            type="button"
            onClick={onStartPractice}
            className="mt-1 py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>{translate(uiLang, 'components.weeklyleaderboard.startFirstDrill')}</span>
          </button>
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-outline-variant/15">
          {topEntries.map((entry) => renderEntryRow(entry))}

          {!currentUserInTop && currentUser && (
            <div className="pt-2 mt-1 border-t border-dashed border-outline-variant/50">
              {renderEntryRow(currentUser)}
            </div>
          )}
        </div>
      )}

      {/* Footer Tip */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline-variant/20 text-[11px] text-on-surface-variant">
        <span>
          {translate(uiLang, 'components.weeklyleaderboard.scoreFormula')}
        </span>
        <button
          type="button"
          onClick={onStartPractice}
          className="text-primary font-semibold hover:underline cursor-pointer whitespace-nowrap shrink-0"
        >
          Earn Points in Practice Center
        </button>
      </div>
    </section>
  );
};
