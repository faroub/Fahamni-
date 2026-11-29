import React, { useCallback, useEffect, useState } from 'react';
import { Award, ChevronRight, Lock, Trophy } from 'lucide-react';
import {
  fetchStudentAchievements,
  StudentAchievementsResponse,
} from '../services/achievementsClientService';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { BadgeEmblem } from './BadgeEmblem';

interface DashboardBadgesWidgetProps {
  onOpenAchievements: () => void;
  refreshSignal?: string;
}

export const DashboardBadgesWidget: React.FC<DashboardBadgesWidgetProps> = ({
  onOpenAchievements,
  refreshSignal,
}) => {
  const [data, setData] = useState<StudentAchievementsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadBadges = useCallback(async () => {
    try {
      const payload = await fetchStudentAchievements();
      setData(payload);
    } catch {
      // Non-blocking widget load; keep existing state if available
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
  const featured = summary?.featuredBadges ?? [];
  const nextBadge = summary?.nextBadgeToUnlock ?? null;

  return (
    <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="w-4 h-4 text-primary shrink-0" />
          <div className="flex flex-col">
            <h2 className="text-base font-bold text-on-surface leading-tight">Badges</h2>
            <span className="text-[11px] font-arabic font-semibold text-primary" dir="rtl">
              الإنجازات والأوسمة
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenAchievements}
          className="text-xs text-primary font-semibold hover:underline cursor-pointer inline-flex items-center gap-0.5 whitespace-nowrap shrink-0"
        >
          <span>View All</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Summary Metric Strip (Zero-Pill Clean Typography) */}
      <div className="flex items-baseline justify-between gap-2 text-xs text-on-surface-variant">
        <div className="flex items-baseline gap-1.5">
          <span className="text-xl font-bold text-on-surface font-code-formula tabular-nums">
            {loading && !summary ? '—' : summary?.unlockedCount ?? 0}
          </span>
          <span className="font-code-formula tabular-nums">
            / {summary?.totalCount ?? 12} earned
          </span>
        </div>
        <span className="font-code-formula tabular-nums font-semibold text-secondary">
          {loading && !summary ? '—' : `${summary?.totalPoints ?? 0} pts`}
        </span>
      </div>

      {/* Featured Badge Emblems */}
      {loading && !summary ? (
        <div className="grid grid-cols-4 gap-2 py-1">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-16 rounded-xl bg-surface-container-low animate-pulse"
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-2">
          {featured.map((badge) => (
            <button
              key={badge.id}
              type="button"
              onClick={onOpenAchievements}
              title={`${badge.title} — ${badge.unlocked ? 'Unlocked' : `${badge.progressPercent}% complete`}`}
              className={`p-2 rounded-xl flex flex-col items-center gap-1.5 transition-colors cursor-pointer text-center ${
                badge.unlocked
                  ? 'bg-surface-container-low/80 hover:bg-surface-container'
                  : 'bg-surface-container-low/40 hover:bg-surface-container-low opacity-85'
              }`}
            >
              <BadgeEmblem
                tier={badge.tier}
                iconKey={badge.iconKey}
                unlocked={badge.unlocked}
                size="sm"
              />
              <span className="text-[10px] font-semibold text-on-surface leading-tight line-clamp-1 w-full">
                {badge.title.split(' ')[0]}
              </span>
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
              <span className="truncate">Next: {nextBadge.title}</span>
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
          <span>All {summary.totalCount} academic badges unlocked!</span>
        </div>
      ) : null}

      <button
        type="button"
        onClick={onOpenAchievements}
        className="w-full py-2 px-3 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
      >
        <Award className="w-4 h-4 text-primary" />
        <span>Explore Achievements</span>
      </button>
    </section>
  );
};
