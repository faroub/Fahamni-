import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Crown, Flame, Medal, RefreshCw, Award } from 'lucide-react';
import {
  fetchGlobalStreaksLeaderboard,
  GlobalStreakEntry,
  GlobalStreaksResponse,
} from '../services/leaderboardClientService';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { t as translate } from '../lib/i18n';
import type { UiLang } from '../types';

interface GlobalLearningStreaksWidgetProps {
  refreshSignal?: string;
  onViewAchievements?: () => void;
  uiLang?: UiLang;
}

function renderStreakRankBadge(rank: number, uiLang: UiLang) {
  if (rank === 1) {
    return (
      <span
        aria-label={translate(uiLang, 'components.weeklyleaderboard.rank1')}
        className="w-6 h-6 rounded-md bg-tertiary-fixed text-on-tertiary-fixed inline-flex items-center justify-center shrink-0"
      >
        <Crown className="w-3.5 h-3.5" />
      </span>
    );
  }
  if (rank === 2) {
    return (
      <span
        aria-label={translate(uiLang, 'components.weeklyleaderboard.rank2')}
        className="w-6 h-6 rounded-md bg-surface-container-high text-primary inline-flex items-center justify-center shrink-0"
      >
        <Medal className="w-3.5 h-3.5" />
      </span>
    );
  }
  if (rank === 3) {
    return (
      <span
        aria-label={translate(uiLang, 'components.weeklyleaderboard.rank3')}
        className="w-6 h-6 rounded-md bg-secondary-container/50 text-on-secondary-container inline-flex items-center justify-center shrink-0"
      >
        <Award className="w-3.5 h-3.5" />
      </span>
    );
  }
  return (
    <span className="w-6 h-6 text-xs font-bold font-code-formula tabular-nums text-on-surface-variant inline-flex items-center justify-center shrink-0">
      #{rank}
    </span>
  );
}

export const GlobalLearningStreaksWidget: React.FC<GlobalLearningStreaksWidgetProps> = ({
  refreshSignal,
  onViewAchievements,
  uiLang = 'ar',
}) => {
  const [data, setData] = useState<GlobalStreaksResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStreaks = useCallback(async () => {
    setError(null);
    try {
      const payload = await fetchGlobalStreaksLeaderboard();
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load learning streaks.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStreaks();
  }, [loadStreaks, refreshSignal]);

  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated(() => {
      void loadStreaks();
    });
    return unsubscribe;
  }, [loadStreaks]);

  const topStreaks = data?.topStreaks ?? [];
  const topStreakMax = Math.max(1, topStreaks[0]?.streakDays ?? 1);
  const currentUser = data?.currentUserEntry ?? null;
  const userInTop5 = topStreaks.some((e) => e.isCurrentUser);

  const renderStreakRow = (entry: GlobalStreakEntry) => {
    const wilayaShort = entry.wilaya.includes('—')
      ? entry.wilaya.split('—')[1].trim()
      : entry.wilaya;
    const barPercent = Math.max(8, Math.round((entry.streakDays / topStreakMax) * 100));

    return (
      <div
        key={entry.anonymizedId}
        className={`flex flex-col gap-1.5 px-3 py-2.5 rounded-xl transition-colors ${
          entry.isCurrentUser ? 'bg-tertiary-fixed/25' : 'bg-surface-container-low/65'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {renderStreakRankBadge(entry.rank, uiLang)}
            <div
              aria-hidden="true"
              className={`w-7 h-7 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0 ${
                entry.isCurrentUser
                  ? 'bg-primary-container text-on-primary'
                  : 'bg-surface-container-high text-on-surface'
              }`}
            >
              {entry.avatarInitials}
            </div>
            <div className="flex flex-col min-w-0">
              <div className="flex items-center gap-1 min-w-0">
                <span className="text-xs font-bold text-on-surface truncate">
                  {entry.displayName}
                </span>
                {entry.isCurrentUser && (
                  <span className="text-[11px] font-bold text-primary shrink-0">· You</span>
                )}
              </div>
              <span className="text-[10px] text-on-surface-variant truncate">
                {entry.educationLevel} · {wilayaShort}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1 text-xs font-bold font-code-formula tabular-nums text-on-surface shrink-0">
            <Flame className="w-3.5 h-3.5 text-tertiary-container fill-current shrink-0" />
            <span>
              {entry.streakDays} {entry.streakDays === 1 ? 'day' : 'days'}
            </span>
          </div>
        </div>

        <div className="w-full h-1 rounded-full bg-surface-container-highest overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              entry.isCurrentUser ? 'bg-primary-container' : 'bg-tertiary-fixed-dim'
            }`}
            style={{ width: `${barPercent}%` }}
          />
        </div>
      </div>
    );
  };

  return (
    <section
      aria-label={translate(uiLang, 'components.globallearningstreakswidget.text.top5')}
      className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Flame className="w-4 h-4 text-tertiary-container fill-current shrink-0" />
          <div className="flex flex-col">
            <h2 className="text-base font-bold text-on-surface leading-tight">
              Global Learning Streaks
            </h2>
            <span className="text-[11px] font-arabic font-semibold text-primary" dir="rtl">
              أطول سلاسل المثابرة
            </span>
          </div>
        </div>

        <span className="text-[11px] font-code-formula tabular-nums font-semibold text-on-surface-variant shrink-0">
          Top 5
        </span>
      </div>

      {/* Content */}
      {loading && !data ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3, 4].map((idx) => (
            <div key={idx} className="h-12 rounded-xl bg-surface-container-low animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-error-container/50 text-on-error-container text-xs flex items-center justify-between gap-2"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={loadStreaks}
            className="px-2.5 py-1 rounded-lg bg-surface-container-lowest text-on-surface font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Retry</span>
          </button>
        </div>
      ) : topStreaks.length === 0 ? (
        <p className="text-xs text-on-surface-variant py-2">
          Complete today&apos;s daily goal to start your continuous study streak and appear here.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {topStreaks.map((entry) => renderStreakRow(entry))}

          {!userInTop5 && currentUser && (
            <div className="pt-2 mt-1 border-t border-dashed border-outline-variant/50">
              {renderStreakRow(currentUser)}
            </div>
          )}
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-outline-variant/20 text-[11px] text-on-surface-variant">
        <span className="font-code-formula tabular-nums">
          {currentUser
            ? `Your rank #${currentUser.rank} of ${data?.totalParticipants ?? 1}`
            : 'Reach daily goals consecutively'}
        </span>
        {onViewAchievements && (
          <button
            type="button"
            onClick={onViewAchievements}
            className="text-primary font-semibold hover:underline cursor-pointer whitespace-nowrap shrink-0"
          >
            Streak Badges
          </button>
        )}
      </div>
    </section>
  );
};
