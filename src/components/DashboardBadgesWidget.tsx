import React, { useCallback, useEffect, useState } from 'react';
import { t as translate } from '../lib/i18n';
import { AlertCircle, Award, CheckCircle2, ChevronRight, Lock, RefreshCw, Trophy } from 'lucide-react';
import { UiLang } from '../types';
import {
  fetchStudentAchievements,
  StudentAchievementsResponse,
} from '../services/achievementsClientService';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { BadgeEmblem } from './BadgeEmblem';

interface DashboardBadgesWidgetProps {
  onOpenAchievements: () => void;
  refreshSignal?: string;
  uiLang?: UiLang;
}

export const DashboardBadgesWidget: React.FC<DashboardBadgesWidgetProps> = ({
  onOpenAchievements,
  refreshSignal,
  uiLang = 'ar',
}) => {
  const [data, setData] = useState<StudentAchievementsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadBadges = useCallback(async () => {
    setError(null);
    try {
      const payload = await fetchStudentAchievements();
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load badges.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBadges();
  }, [loadBadges, refreshSignal]);

  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated(() => {
      void loadBadges();
    });
    return unsubscribe;
  }, [loadBadges]);

  const summary = data?.summary;
  const recentUnlocked = summary?.recentBadges ?? [];
  const displayedBadges =
    recentUnlocked.length > 0 ? recentUnlocked : summary?.featuredBadges ?? [];
  const nextBadge = summary?.nextBadgeToUnlock ?? null;

  return (
    <section
      aria-label={translate(uiLang, 'components.dashboardbadgeswidget.text.recentBadges')}
      className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-primary shrink-0" />
          <div className="flex flex-col">
            <h2 className="text-base font-bold text-on-surface leading-tight">
              {translate(uiLang, 'components.dashboardbadgeswidget.text.recentBadges')}
            </h2>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenAchievements}
          className="text-xs text-primary font-semibold hover:underline cursor-pointer inline-flex items-center gap-0.5 whitespace-nowrap shrink-0"
        >
          <span>{translate(uiLang, 'components.dashboardbadgeswidget.text.viewAll')}</span>
          <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
        </button>
      </div>

      {/* Summary Metric Strip */}
      <div className="flex items-baseline justify-between gap-2 text-xs text-on-surface-variant">
        <div className="flex items-baseline gap-1.5">
          <span className="text-xl font-bold text-on-surface font-code-formula tabular-nums">
            {loading && !summary ? '—' : summary?.unlockedCount ?? 0}
          </span>
          <span className="font-code-formula tabular-nums">
            / {summary?.totalCount ?? 18} {translate(uiLang, 'components.dashboardbadgeswidget.text.earned')}
          </span>
        </div>
        <span className="font-code-formula tabular-nums font-semibold text-secondary">
          {loading && !summary ? '—' : `${summary?.totalPoints ?? 0} pts`}
        </span>
      </div>

      {/* Recent Unlocked Badges */}
      {loading && !summary ? (
        <div className="grid grid-cols-2 gap-2.5 py-1">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-16 rounded-xl bg-surface-container-low animate-pulse"
            />
          ))}
        </div>
      ) : error && !summary ? (
        <div
          role="alert"
          className="p-3 rounded-xl bg-error-container/60 text-on-error-container text-xs flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="truncate">{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadBadges()}
            className="px-2.5 py-1 rounded-lg bg-surface-container-lowest text-on-surface font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>{translate(uiLang, 'components.dashboardbadgeswidget.text.retry')}</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2.5">
          {displayedBadges.map((badge) => (
            <button
              key={badge.id}
              type="button"
              onClick={onOpenAchievements}
              title={`${badge.title} — ${badge.unlocked ? (translate(uiLang, 'components.dashboardbadgeswidget.text.unlocked')) : `${badge.progressPercent}%`}`}
              className={`p-2.5 rounded-xl flex items-center gap-2.5 transition-colors cursor-pointer text-start ${
                badge.unlocked
                  ? 'bg-surface-container-low/85 hover:bg-surface-container'
                  : 'bg-surface-container-low/45 hover:bg-surface-container-low opacity-85'
              }`}
            >
              <BadgeEmblem
                tier={badge.tier}
                iconKey={badge.iconKey}
                unlocked={badge.unlocked}
                size="sm"
              />
              <div className="flex flex-col min-w-0 flex-1">
                <span className="text-xs font-bold text-on-surface leading-tight truncate">
                  {badge.title}
                </span>
                <span
                  className={`text-[10px] font-code-formula tabular-nums inline-flex items-center gap-1 mt-0.5 ${
                    badge.unlocked ? 'text-secondary font-semibold' : 'text-on-surface-variant'
                  }`}
                >
                  {badge.unlocked ? (
                    <>
                      <CheckCircle2 className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {badge.unlockedDateLabel || (translate(uiLang, 'components.dashboardbadgeswidget.text.unlocked'))}
                      </span>
                    </>
                  ) : (
                    <>
                      <Lock className="w-3 h-3 shrink-0" />
                      <span>{badge.progressPercent}%</span>
                    </>
                  )}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Next Badge Progress Callout */}
      {nextBadge ? (
        <div className="p-3 rounded-xl bg-surface-container-low/75 flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface truncate">
              <Lock className="w-3.5 h-3.5 text-primary shrink-0" />
              <span className="truncate">
                {translate(uiLang, 'components.dashboardbadgeswidget.text.nextValue', { value1: nextBadge.title })}
              </span>
            </span>
            <span className="font-code-formula tabular-nums font-bold text-primary shrink-0">
              {nextBadge.progressPercent}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-surface-container-highest overflow-hidden">
            <div
              className="h-full rounded-full bg-primary-container transition-all duration-500"
              style={{ width: `${Math.max(4, nextBadge.progressPercent)}%` }}
            />
          </div>
          <span className="text-[11px] font-code-formula tabular-nums text-on-surface-variant">
            {nextBadge.currentValue} / {nextBadge.targetValue} {nextBadge.unitLabel} · +
            {nextBadge.points} pts
          </span>
        </div>
      ) : summary && summary.unlockedCount === summary.totalCount ? (
        <div className="p-3 rounded-xl bg-secondary-container/30 flex items-center gap-2 text-xs font-semibold text-on-secondary-container">
          <Award className="w-4 h-4 shrink-0" />
          <span>{translate(uiLang, 'components.dashboardbadgeswidget.text.tousLesValueBadgesDebloques', { value1: summary.totalCount })}</span>
        </div>
      ) : null}

      <button
        type="button"
        onClick={onOpenAchievements}
        className="w-full py-2 px-3 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
      >
        <Award className="w-4 h-4 text-primary" />
        <span>{translate(uiLang, 'components.dashboardbadgeswidget.text.exploreAchievements')}</span>
      </button>
    </section>
  );
};
