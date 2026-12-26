import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  Clock,
  History,
  LineChart,
  ListChecks,
  Loader2,
  RefreshCw,
  SlidersHorizontal,
  Target,
  TrendingUp,
} from 'lucide-react';
import type {
  DailyStudyGoalSnapshot,
  DailyStudyGoalType,
} from './DailyStudyGoalBar';
import { DefineDailyGoalModal } from './DefineDailyGoalModal';
import { DailyGoalTrendsModal } from './DailyGoalTrendsModal';
import {
  DailyStudyGoalTrendsResponse,
  fetchDailyStudyGoalTrends,
} from '../services/studyGoalClientService';

import { UiLang } from '../types';

interface DailyGoalsWidgetProps {
  snapshot: DailyStudyGoalSnapshot;
  loading?: boolean;
  uiLang?: UiLang;
  onSnapshotUpdated: (next: DailyStudyGoalSnapshot) => void;
  onStreakUpdated?: (nextStreakDays: number) => void;
  onGoalUpdated?: () => Promise<void> | void;
}

const RING_SIZE = 148;
const STROKE_WIDTH = 12;
const RADIUS = (RING_SIZE - STROKE_WIDTH) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function formatWeekdayShort(dateKey: string): string {
  try {
    const dt = new Date(`${dateKey}T12:00:00Z`);
    return dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).slice(0, 3);
  } catch {
    return dateKey.slice(-2);
  }
}

export const DailyGoalsWidget: React.FC<DailyGoalsWidgetProps> = ({
  snapshot,
  loading = false,
  uiLang = 'ar',
  onSnapshotUpdated,
  onStreakUpdated,
  onGoalUpdated,
}) => {
  const activeGoalType: DailyStudyGoalType = snapshot.goalType ?? 'TIME';
  const [inspectMode, setInspectMode] = useState<DailyStudyGoalType>(activeGoalType);
  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [trendsModalOpen, setTrendsModalOpen] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyData, setHistoryData] = useState<DailyStudyGoalTrendsResponse | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [selectedBarIndex, setSelectedBarIndex] = useState<number | null>(null);

  useEffect(() => {
    setInspectMode(activeGoalType);
  }, [activeGoalType]);

  const loadSevenDayHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const payload = await fetchDailyStudyGoalTrends(7);
      setHistoryData(payload);
      if (payload.points.length > 0) {
        setSelectedBarIndex(payload.points.length - 1);
      }
    } catch (err) {
      setHistoryError(
        err instanceof Error ? err.message : 'Unable to load 7-day goal history.'
      );
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!historyOpen) return;
    void loadSevenDayHistory();
  }, [historyOpen, snapshot.updatedAt, loadSevenDayHistory]);

  const targetMinutes = Math.max(15, snapshot.dailyGoalMinutes || 90);
  const loggedMinutes = Math.max(0, Math.round(snapshot.loggedMinutesToday || 0));
  const remainingMinutes = Math.max(0, targetMinutes - loggedMinutes);

  const targetExercises = Math.max(1, snapshot.dailyGoalExercises || 5);
  const completedExercises = Math.max(
    0,
    snapshot.completedExercisesToday ?? snapshot.breakdown.exercisesCount ?? 0
  );
  const remainingExercises = Math.max(0, targetExercises - completedExercises);

  const isExercisesView = inspectMode === 'EXERCISES';
  const currentVal = isExercisesView ? completedExercises : loggedMinutes;
  const targetVal = isExercisesView ? targetExercises : targetMinutes;
  const rawPercent = Math.round((currentVal / Math.max(1, targetVal)) * 100);
  const clampedPercent = Math.max(0, Math.min(100, rawPercent));
  const goalReached = currentVal >= targetVal;
  const dashOffset = CIRCUMFERENCE * (1 - clampedPercent / 100);

  const tasksCompleted = snapshot.tasksCompletedCount ?? 0;
  const tasksTotal = snapshot.tasksTotalCount ?? (snapshot.tasksToday?.length ?? 0);

  const ringStroke = goalReached ? '#006b58' : '#2459d3';

  const historyBars = useMemo(() => {
    const pts = historyData?.points ?? [];
    return pts.map((pt, idx) => {
      const rateRaw = isExercisesView
        ? Math.round((pt.exercisesCompleted / targetExercises) * 100)
        : Math.round((pt.minutesLogged / targetMinutes) * 100);
      const rate = Math.max(0, Math.min(100, rateRaw));
      const met = isExercisesView
        ? pt.exercisesCompleted >= targetExercises
        : pt.minutesLogged >= targetMinutes;
      return {
        ...pt,
        idx,
        weekday: formatWeekdayShort(pt.dateKey),
        rate,
        rateRaw,
        met,
        isToday: idx === pts.length - 1,
      };
    });
  }, [historyData, isExercisesView, targetExercises, targetMinutes]);

  const activeBar =
    selectedBarIndex !== null && historyBars[selectedBarIndex]
      ? historyBars[selectedBarIndex]
      : historyBars[historyBars.length - 1] ?? null;

  const sevenDayMetCount = historyBars.filter((b) => b.met).length;
  const sevenDayAvg =
    historyBars.length > 0
      ? Math.round(historyBars.reduce((sum, b) => sum + b.rate, 0) / historyBars.length)
      : 0;

  return (
    <section
      aria-label="Daily Goals"
      className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <Target className="w-4 h-4 text-primary shrink-0" />
          <div className="flex flex-col">
            <h2 className="text-base font-bold text-on-surface leading-tight">
              {uiLang === 'ar' ? 'الهدف اليومي' : uiLang === 'fr' ? 'Objectif Quotidien' : 'Daily Goals'}
            </h2>
          </div>
        </div>

        {/* Mode Inspect Segmented Control */}
        <div
          role="group"
          aria-label="Inspect daily goal metric"
          className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-surface-container-low shrink-0"
        >
          <button
            type="button"
            onClick={() => setInspectMode('TIME')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              inspectMode === 'TIME'
                ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                : 'text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {uiLang === 'ar' ? 'الوقت' : uiLang === 'fr' ? 'Temps' : 'Time'}
          </button>
          <button
            type="button"
            onClick={() => setInspectMode('EXERCISES')}
            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              inspectMode === 'EXERCISES'
                ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                : 'text-on-surface-variant hover:text-on-surface'
            }`}
          >
            {uiLang === 'ar' ? 'التمارين' : uiLang === 'fr' ? 'Exercices' : 'Exercises'}
          </button>
        </div>
      </div>

      {/* Circular Progress Indicator */}
      <div className="flex flex-col items-center justify-center py-2 gap-3">
        <div className="relative flex items-center justify-center w-[148px] h-[148px]">
          <svg
            width={RING_SIZE}
            height={RING_SIZE}
            viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
            role="progressbar"
            aria-label={
              isExercisesView
                ? 'Daily exercise goal circular progress'
                : 'Daily study time goal circular progress'
            }
            aria-valuemin={0}
            aria-valuemax={targetVal}
            aria-valuenow={Math.min(targetVal, currentVal)}
            className="-rotate-90"
          >
            {/* Background Track */}
            <circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RADIUS}
              fill="none"
              stroke="#eaedff"
              strokeWidth={STROKE_WIDTH}
            />

            {/* Progress Arc */}
            <circle
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RADIUS}
              fill="none"
              stroke={ringStroke}
              strokeWidth={STROKE_WIDTH}
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={loading ? CIRCUMFERENCE : dashOffset}
              className="transition-[stroke-dashoffset,stroke] duration-500 ease-out"
            />
          </svg>

          {/* Center Readout */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-3">
            <span
              className={`text-2xl font-bold font-code-formula tabular-nums leading-none ${
                goalReached ? 'text-secondary' : 'text-on-surface'
              }`}
            >
              {loading ? '—' : `${clampedPercent}%`}
            </span>
            <span className="text-xs font-bold font-code-formula tabular-nums text-on-surface mt-1">
              {isExercisesView
                ? `${completedExercises} / ${targetExercises} ${uiLang === 'ar' ? 'تمرين' : 'ex'}`
                : `${loggedMinutes}${uiLang === 'ar' ? 'د' : 'm'} / ${targetMinutes}${uiLang === 'ar' ? 'د' : 'm'}`}
            </span>
            <span className="text-[10px] text-on-surface-variant mt-0.5">
              {activeGoalType === inspectMode
                ? (uiLang === 'ar' ? 'الهدف المستهدف' : uiLang === 'fr' ? 'Objectif Actif' : 'Active target')
                : (uiLang === 'ar' ? 'مؤشر ثانوي' : uiLang === 'fr' ? 'Indicateur Sec.' : 'Secondary metric')}
            </span>
          </div>
        </div>

        {/* Dual-Coded Goal Status Line */}
        <div className="flex items-center justify-center gap-1.5 text-xs text-center">
          {goalReached ? (
            <>
              <CheckCircle2 className="w-4 h-4 text-secondary shrink-0" />
              <span className="font-semibold text-secondary">
                {isExercisesView
                  ? (uiLang === 'ar' ? `تم إنجاز جميع التمارين اليومية (${targetExercises})!` : uiLang === 'fr' ? `Tous les ${targetExercises} exercices réalisés !` : `All ${targetExercises} daily exercises completed!`)
                  : (uiLang === 'ar' ? `تم تحقيق الهدف اليومي (${targetMinutes}د)!` : uiLang === 'fr' ? `Objectif de ${targetMinutes}m atteint !` : `Daily ${targetMinutes}m target achieved!`)}
              </span>
            </>
          ) : (
            <>
              <TrendingUp className="w-4 h-4 text-primary shrink-0" />
              <span className="text-on-surface-variant font-code-formula tabular-nums">
                {isExercisesView
                  ? (uiLang === 'ar' ? `متبقي ${remainingExercises} تمارين اليوم` : uiLang === 'fr' ? `${remainingExercises} exercices restants` : `${remainingExercises} exercises left today`)
                  : (uiLang === 'ar' ? `متبقي ${remainingMinutes}د للوصول للهدف` : uiLang === 'fr' ? `${remainingMinutes}m restants pour l'objectif` : `${remainingMinutes}m left to reach target`)}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Compact Breakdown Rows */}
      <div className="grid grid-cols-3 gap-2 pt-3 border-t border-outline-variant/25 text-center">
        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] text-on-surface-variant inline-flex items-center justify-center gap-1">
            <Clock className="w-3 h-3 text-primary" />
            <span>{uiLang === 'ar' ? 'التركيز' : uiLang === 'fr' ? 'Concentration' : 'Focus'}</span>
          </span>
          <span className="text-xs font-bold text-on-surface font-code-formula tabular-nums">
            {loggedMinutes}{uiLang === 'ar' ? 'د' : 'm'}
          </span>
        </div>

        <div className="flex flex-col gap-0.5 border-x border-outline-variant/20">
          <span className="text-[10px] text-on-surface-variant inline-flex items-center justify-center gap-1">
            <Target className="w-3 h-3 text-secondary" />
            <span>{uiLang === 'ar' ? 'التمارين' : uiLang === 'fr' ? 'Exercices' : 'Exercises'}</span>
          </span>
          <span className="text-xs font-bold text-on-surface font-code-formula tabular-nums">
            {completedExercises}/{targetExercises}
          </span>
        </div>

        <div className="flex flex-col gap-0.5">
          <span className="text-[10px] text-on-surface-variant inline-flex items-center justify-center gap-1">
            <ListChecks className="w-3 h-3 text-primary" />
            <span>{uiLang === 'ar' ? 'المهام' : uiLang === 'fr' ? 'Tâches' : 'Tasks'}</span>
          </span>
          <span className="text-xs font-bold text-on-surface font-code-formula tabular-nums">
            {tasksCompleted}/{tasksTotal}
          </span>
        </div>
      </div>

      {/* Interactive Footer Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => setGoalModalOpen(true)}
          aria-haspopup="dialog"
          className="flex-1 py-2 px-3 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>{uiLang === 'ar' ? 'تعديل الهدف اليومي' : uiLang === 'fr' ? 'Ajuster l\'Objectif' : 'Define Daily Goal'}</span>
        </button>

        <button
          type="button"
          onClick={() => setHistoryOpen((open) => !open)}
          aria-expanded={historyOpen}
          aria-controls="daily-goals-history-panel"
          className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
            historyOpen
              ? 'bg-primary text-on-primary'
              : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>{uiLang === 'ar' ? 'السجل التاريخي' : uiLang === 'fr' ? 'Historique' : 'View History'}</span>
          <ChevronDown
            className={`w-3.5 h-3.5 transition-transform duration-200 ${
              historyOpen ? 'rotate-180' : ''
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => setTrendsModalOpen(true)}
          aria-haspopup="dialog"
          title="Open 30-day completion trends"
          className="p-2 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container transition-colors flex items-center justify-center cursor-pointer shrink-0"
          aria-label="Open 30-day completion trends modal"
        >
          <LineChart className="w-3.5 h-3.5 text-primary" />
        </button>
      </div>

      {/* Collapsible 7-Day Goal Completion Bar Chart Dropdown */}
      {historyOpen && (
        <div
          id="daily-goals-history-panel"
          className="pt-3 border-t border-outline-variant/25 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-bold text-on-surface">Past 7 Days</span>
            <span className="font-code-formula tabular-nums text-[11px] text-on-surface-variant">
              {historyLoading && !historyData
                ? 'Loading...'
                : `${sevenDayMetCount}/7 met · ${sevenDayAvg}% avg`}
            </span>
          </div>

          {historyLoading && !historyData ? (
            <div className="h-28 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
              <Loader2 className="w-4 h-4 animate-spin text-primary" />
              <span>Fetching 7-day progress...</span>
            </div>
          ) : historyError ? (
            <div
              role="alert"
              className="p-3 rounded-xl bg-error-container/50 text-on-error-container text-xs flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{historyError}</span>
              </div>
              <button
                type="button"
                onClick={loadSevenDayHistory}
                className="px-2.5 py-1 rounded bg-surface-container-lowest text-on-surface font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Retry</span>
              </button>
            </div>
          ) : (
            <>
              {/* 7-Day Vertical Bar Chart */}
              <div
                role="img"
                aria-label={`Bar chart showing daily goal completion over the past 7 days (${sevenDayMetCount} of 7 days reached)`}
                className="relative grid grid-cols-7 gap-2 items-end pt-4 pb-1"
              >
                {historyBars.map((bar) => {
                  const isSelected = activeBar?.idx === bar.idx;
                  const fillHeightPct = bar.rate > 0 ? Math.max(8, bar.rate) : 0;

                  return (
                    <button
                      key={bar.dateKey}
                      type="button"
                      onClick={() => setSelectedBarIndex(bar.idx)}
                      onMouseEnter={() => setSelectedBarIndex(bar.idx)}
                      aria-label={`${bar.shortLabel}: ${bar.rateRaw}% goal completion (${bar.minutesLogged}m, ${bar.exercisesCompleted} exercises)`}
                      className="flex flex-col items-center gap-1.5 group cursor-pointer focus-visible:outline-none"
                    >
                      <span
                        className={`text-[10px] font-code-formula tabular-nums transition-colors ${
                          bar.met
                            ? 'text-secondary font-bold'
                            : isSelected
                              ? 'text-primary font-bold'
                              : 'text-on-surface-variant'
                        }`}
                      >
                        {bar.rate}%
                      </span>

                      <div
                        className={`relative w-full max-w-[26px] h-20 rounded-md bg-surface-container overflow-hidden flex items-end transition-all ${
                          isSelected ? 'ring-2 ring-primary/40' : ''
                        }`}
                      >
                        {fillHeightPct > 0 && (
                          <div
                            className={`w-full rounded-t-sm transition-all duration-300 ${
                              bar.met ? 'bg-secondary' : 'bg-primary-container'
                            }`}
                            style={{ height: `${fillHeightPct}%` }}
                          />
                        )}
                      </div>

                      <span
                        className={`text-[10px] font-code-formula tabular-nums ${
                          bar.isToday
                            ? 'text-primary font-bold'
                            : isSelected
                              ? 'text-on-surface font-semibold'
                              : 'text-on-surface-variant'
                        }`}
                      >
                        {bar.isToday ? 'Today' : bar.weekday}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Selected Day Readout */}
              {activeBar && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline-variant/20 text-[11px] text-on-surface-variant font-code-formula tabular-nums">
                  <span className="font-semibold text-on-surface">
                    {activeBar.shortLabel}
                    {activeBar.isToday ? ' (Today)' : ''}
                  </span>
                  <span>
                    {activeBar.minutesLogged}m · {activeBar.exercisesCompleted}{' '}
                    {activeBar.exercisesCompleted === 1 ? 'exercise' : 'exercises'} ·{' '}
                    <strong className={activeBar.met ? 'text-secondary' : 'text-primary'}>
                      {activeBar.rateRaw}%
                    </strong>
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <DefineDailyGoalModal
        open={goalModalOpen}
        snapshot={snapshot}
        onClose={() => setGoalModalOpen(false)}
        onSaved={(result) => {
          onSnapshotUpdated(result.dailyGoalProgress);
          if (result.newlyReachedGoal) {
            onStreakUpdated?.(result.streakDays);
          }
          void Promise.resolve(onGoalUpdated?.());
        }}
      />

      <DailyGoalTrendsModal
        open={trendsModalOpen}
        snapshot={snapshot}
        onClose={() => setTrendsModalOpen(false)}
      />
    </section>
  );
};
