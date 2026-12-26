import React, { useRef, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  LineChart,
  Loader2,
  RefreshCw,
  Target,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  DailyStudyGoalTrendPoint,
  DailyStudyGoalTrendsResponse,
  fetchDailyStudyGoalTrends,
} from '../services/studyGoalClientService';
import type { DailyStudyGoalSnapshot } from './DailyStudyGoalBar';
import { useBodyScrollLock, useModalFocusTrap } from '../lib/a11y';
import { getLocaleSection, t } from '../lib/i18n';
import { UiLang } from '../types';

interface DailyGoalTrendsModalProps {
  uiLang: UiLang;
  open: boolean;
  snapshot: DailyStudyGoalSnapshot;
  onClose: () => void;
}

type TrendWindowDays = 7 | 14 | 30;

const CHART_WIDTH = 720;
const CHART_HEIGHT = 248;
const PAD_LEFT = 46;
const PAD_RIGHT = 20;
const PAD_TOP = 20;
const PAD_BOTTOM = 34;

function computeWindowSummary(points: DailyStudyGoalTrendPoint[]) {
  if (points.length === 0) {
    return {
      averageCompletionRate: 0,
      daysGoalMet: 0,
      activeDaysCount: 0,
      bestStreak: 0,
      totalMinutes: 0,
      totalExercises: 0,
    };
  }

  let rateSum = 0;
  let daysGoalMet = 0;
  let activeDaysCount = 0;
  let bestStreak = 0;
  let currentRun = 0;
  let totalMinutes = 0;
  let totalExercises = 0;

  for (const pt of points) {
    rateSum += pt.completionRate;
    totalMinutes += pt.minutesLogged;
    totalExercises += pt.exercisesCompleted;
    if (pt.minutesLogged > 0 || pt.exercisesCompleted > 0) {
      activeDaysCount += 1;
    }
    if (pt.goalReached) {
      daysGoalMet += 1;
      currentRun += 1;
      if (currentRun > bestStreak) bestStreak = currentRun;
    } else {
      currentRun = 0;
    }
  }

  return {
    averageCompletionRate: Math.round(rateSum / points.length),
    daysGoalMet,
    activeDaysCount,
    bestStreak,
    totalMinutes,
    totalExercises,
  };
}

export const DailyGoalTrendsModal: React.FC<DailyGoalTrendsModalProps> = ({
  uiLang,
  open,
  snapshot,
  onClose,
}) => {
  const text = getLocaleSection(uiLang, 'dailyGoalTrends');
  const [trends, setTrends] = useState<DailyStudyGoalTrendsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [windowDays, setWindowDays] = useState<TrendWindowDays>(30);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  const loadTrends = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await fetchDailyStudyGoalTrends(30);
      setTrends(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : text.loadError);
    } finally {
      setLoading(false);
    }
  }, [uiLang]);

  useEffect(() => {
    if (!open) return;
    void loadTrends();
  }, [open, snapshot.updatedAt, loadTrends]);

  // Traps focus inside the dialog, closes it with Escape and restores focus
  // to the element that opened it once the modal is dismissed.
  useModalFocusTrap(dialogRef, open, onClose);
  useBodyScrollLock(open);

  const visiblePoints = useMemo(() => {
    const all = trends?.points ?? [];
    if (all.length === 0) return [];
    return all.slice(-windowDays);
  }, [trends, windowDays]);

  useEffect(() => {
    if (visiblePoints.length > 0) {
      setSelectedIndex(visiblePoints.length - 1);
    } else {
      setSelectedIndex(null);
    }
  }, [visiblePoints]);

  const windowStats = useMemo(() => computeWindowSummary(visiblePoints), [visiblePoints]);

  if (!open) return null;

  const isExerciseMode = (trends?.goalType ?? snapshot.goalType ?? 'TIME') === 'EXERCISES';
  const targetMinutes = trends?.dailyGoalMinutes ?? snapshot.dailyGoalMinutes ?? 90;
  const targetExercises = trends?.dailyGoalExercises ?? snapshot.dailyGoalExercises ?? 5;

  const plotWidth = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const coords = visiblePoints.map((pt, idx) => {
    const x =
      visiblePoints.length > 1
        ? PAD_LEFT + (idx / (visiblePoints.length - 1)) * plotWidth
        : PAD_LEFT + plotWidth / 2;
    const clampedRate = Math.max(0, Math.min(100, pt.completionRate));
    const y = PAD_TOP + plotHeight - (clampedRate / 100) * plotHeight;
    return { x, y, pt, idx };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(PAD_TOP + plotHeight).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(PAD_TOP + plotHeight).toFixed(1)} Z`
      : '';

  const activePoint =
    selectedIndex !== null && coords[selectedIndex]
      ? coords[selectedIndex]
      : coords[coords.length - 1] ?? null;

  const yTicks = [0, 25, 50, 75, 100];
  const xTickStep = windowDays === 7 ? 1 : windowDays === 14 ? 2 : 5;

  const delta = trends?.summary.trendDeltaPercent ?? 0;
  const deltaPositive = delta > 0;
  const deltaNegative = delta < 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-on-surface/45 backdrop-blur-xs"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-goal-trends-title"
        tabIndex={-1}
        className="w-full max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl bg-surface-container-lowest shadow-2xl border border-outline-variant/40 flex flex-col focus:outline-none"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-4 border-b border-outline-variant/25">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary-fixed text-on-primary-fixed flex items-center justify-center shrink-0">
              <LineChart className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="daily-goal-trends-title"
                  className="font-display-heading text-lg font-bold text-on-surface"
                >
                  {text.title}
                </h2>
                <span className="text-xs font-arabic font-semibold text-primary" dir="rtl">
                  {text.subtitle}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant font-code-formula tabular-nums">
                {isExerciseMode
                  ? t(uiLang, 'dailyGoalTrends.exerciseTarget', {
                      count: targetExercises,
                      unit: targetExercises === 1 ? text.exercise : text.exercises,
                    })
                  : t(uiLang, 'dailyGoalTrends.target', { value: `${targetMinutes}m` })}
                <span aria-hidden="true" className="mx-1.5">
                  ·
                </span>
                <span>{text.rollingHistory}</span>
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label={text.close}
            className="p-2 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 flex flex-col gap-5">
          {/* Range Switcher & Week-over-Week Trend */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label={text.timeWindow}
              className="inline-flex items-center gap-1 p-1 rounded-lg bg-surface-container-low"
            >
              {([7, 14, 30] as TrendWindowDays[]).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setWindowDays(days)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    windowDays === days
                      ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {t(uiLang, 'dailyGoalTrends.lastDays', { days })}
                </button>
              ))}
            </div>

            {trends && !loading && (
              <div className="flex items-center gap-1.5 text-xs">
                {deltaPositive ? (
                  <TrendingUp className="w-4 h-4 text-secondary shrink-0" aria-hidden="true" />
                ) : deltaNegative ? (
                  <TrendingDown className="w-4 h-4 text-on-tertiary-fixed-variant shrink-0" aria-hidden="true" />
                ) : (
                  <Target className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                )}
                <span className="text-on-surface-variant">{text.pace}</span>
                <span
                  className={`font-code-formula tabular-nums font-bold ${
                    deltaPositive
                      ? 'text-secondary'
                      : deltaNegative
                        ? 'text-on-tertiary-fixed-variant'
                        : 'text-on-surface'
                  }`}
                >
                  {deltaPositive ? `+${delta}%` : `${delta}%`} {text.vsPriorWeek}
                </span>
              </div>
            )}
          </div>

          {/* 4-Column Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-surface-container-low/75 flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-on-surface-variant">
                {text.avgCompletion}
              </span>
              <span className="text-xl font-bold text-on-surface font-code-formula tabular-nums">
                {loading && !trends ? '—' : `${windowStats.averageCompletionRate}%`}
              </span>
              <span className="text-[11px] text-on-surface-variant">
                {t(uiLang, 'dailyGoalTrends.acrossDays', { days: windowDays })}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-container-low/75 flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-on-surface-variant">
                {text.goalsReached}
              </span>
              <span className="text-xl font-bold text-secondary font-code-formula tabular-nums">
                {loading && !trends ? '—' : `${windowStats.daysGoalMet}/${windowDays}`}
              </span>
              <span className="text-[11px] text-on-surface-variant">
                {t(uiLang, 'dailyGoalTrends.activeStudyDays', {
                  count: windowStats.activeDaysCount,
                })}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-container-low/75 flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-on-surface-variant">
                {text.bestRun}
              </span>
              <span className="text-xl font-bold text-primary font-code-formula tabular-nums">
                {loading && !trends
                  ? '—'
                  : `${windowStats.bestStreak} ${windowStats.bestStreak === 1 ? text.day : text.days}`}
              </span>
              <span className="text-[11px] text-on-surface-variant">
                {text.consecutiveDays}
              </span>
            </div>

            <div className="p-3.5 rounded-xl bg-surface-container-low/75 flex flex-col gap-0.5">
              <span className="text-[11px] font-medium text-on-surface-variant">
                {isExerciseMode ? text.exercisesLogged : text.studyTimeLogged}
              </span>
              <span className="text-xl font-bold text-on-surface font-code-formula tabular-nums">
                {loading && !trends
                  ? '—'
                  : isExerciseMode
                    ? `${windowStats.totalExercises}`
                    : `${windowStats.totalMinutes}m`}
              </span>
              <span className="text-[11px] text-on-surface-variant font-code-formula tabular-nums">
                {isExerciseMode
                  ? t(uiLang, 'dailyGoalTrends.totalFocus', { minutes: windowStats.totalMinutes })
                  : t(uiLang, 'dailyGoalTrends.exercisesDone', {
                      count: windowStats.totalExercises,
                    })}
              </span>
            </div>
          </div>

          {/* Chart Card */}
          <div className="rounded-xl bg-surface-container-low/60 border border-outline-variant/30 p-4 flex flex-col gap-3">
            {/* Active Day Readout Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 min-h-[24px] text-xs">
              {activePoint ? (
                <div className="flex flex-wrap items-center gap-2">
                  {activePoint.pt.goalReached ? (
                    <CheckCircle2 className="w-4 h-4 text-secondary shrink-0" aria-hidden="true" />
                  ) : (
                    <Clock className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                  )}
                  <span className="font-bold text-on-surface font-code-formula tabular-nums">
                    {activePoint.pt.shortLabel}
                  </span>
                  <span aria-hidden="true" className="text-on-surface-variant">
                    ·
                  </span>
                  <span
                    className={`font-code-formula tabular-nums font-bold ${
                      activePoint.pt.goalReached ? 'text-secondary' : 'text-primary'
                    }`}
                  >
                    {activePoint.pt.rawCompletionRate}% {text.completion}
                  </span>
                  <span aria-hidden="true" className="text-on-surface-variant">
                    ·
                  </span>
                  <span className="text-on-surface-variant font-code-formula tabular-nums">
                    {activePoint.pt.minutesLogged}m {text.studied} · {activePoint.pt.exercisesCompleted}{' '}
                    {activePoint.pt.exercisesCompleted === 1 ? text.exercise : text.exercises}
                  </span>
                </div>
              ) : (
                <span className="text-on-surface-variant">
                  {text.emptyState}
                </span>
              )}

              <div className="flex items-center gap-3 text-[11px] text-on-surface-variant">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-secondary" aria-hidden="true" />
                  <span>{text.goalReached}</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span
                    className="w-2.5 h-2.5 rounded-full bg-primary-container"
                    aria-hidden="true"
                  />
                  <span>{text.inProgress}</span>
                </span>
              </div>
            </div>

            {/* Loading / Error / Chart Body */}
            {loading && !trends ? (
              <div className="h-[248px] flex flex-col items-center justify-center gap-2 text-xs text-on-surface-variant">
                <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
                <span>{text.loading}</span>
              </div>
            ) : error ? (
              <div
                role="alert"
                className="h-[248px] flex flex-col items-center justify-center gap-3 text-center px-4"
              >
                <AlertCircle className="w-5 h-5 text-error" aria-hidden="true" />
                <p className="text-xs text-on-surface-variant max-w-sm">{error}</p>
                <button
                  type="button"
                  onClick={loadTrends}
                  className="py-1.5 px-3.5 rounded-lg bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{text.retry}</span>
                </button>
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg
                  viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
                  role="img"
                  aria-label={t(uiLang, 'dailyGoalTrends.lineChartAria', { days: windowDays })}
                  className="w-full h-auto min-w-[520px] select-none"
                >
                  <defs>
                    <linearGradient id="goalTrendAreaFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#2459d3" stopOpacity="0.22" />
                      <stop offset="100%" stopColor="#2459d3" stopOpacity="0.01" />
                    </linearGradient>
                  </defs>

                  {/* Horizontal Y-Axis Gridlines & Labels */}
                  {yTicks.map((tick) => {
                    const y = PAD_TOP + plotHeight - (tick / 100) * plotHeight;
                    const isTargetLine = tick === 100;
                    return (
                      <g key={tick}>
                        <line
                          x1={PAD_LEFT}
                          x2={CHART_WIDTH - PAD_RIGHT}
                          y1={y}
                          y2={y}
                          stroke={isTargetLine ? '#006b58' : '#c3c6d6'}
                          strokeOpacity={isTargetLine ? 0.55 : 0.45}
                          strokeWidth={isTargetLine ? 1.25 : 1}
                          strokeDasharray={isTargetLine ? '5 4' : undefined}
                        />
                        <text
                          x={PAD_LEFT - 8}
                          y={y + 3.5}
                          textAnchor="end"
                          className="fill-on-surface-variant text-[10px] font-code-formula"
                        >
                          {tick}%
                        </text>
                      </g>
                    );
                  })}

                  {/* Gradient Area Under Line */}
                  {areaPath && <path d={areaPath} fill="url(#goalTrendAreaFill)" />}

                  {/* Main Completion Rate Polyline */}
                  {linePath && (
                    <path
                      d={linePath}
                      fill="none"
                      stroke="#2459d3"
                      strokeWidth={2.5}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />
                  )}

                  {/* Active Crosshair */}
                  {activePoint && (
                    <line
                      x1={activePoint.x}
                      x2={activePoint.x}
                      y1={PAD_TOP}
                      y2={PAD_TOP + plotHeight}
                      stroke="#0041b1"
                      strokeOpacity={0.28}
                      strokeWidth={1}
                      strokeDasharray="3 3"
                    />
                  )}

                  {/* Data Nodes & Interactive Hit Columns */}
                  {coords.map((c) => {
                    const isSelected = activePoint?.idx === c.idx;
                    const showXLabel =
                      c.idx === 0 ||
                      c.idx === coords.length - 1 ||
                      c.idx % xTickStep === 0;
                    const colWidth =
                      coords.length > 1 ? plotWidth / (coords.length - 1) : plotWidth;
                    const nodeFill = c.pt.goalReached ? '#006b58' : '#2459d3';

                    return (
                      <g key={c.pt.dateKey}>
                        {/* Invisible hover/click hit target */}
                        <rect
                          x={Math.max(PAD_LEFT, c.x - colWidth / 2)}
                          y={PAD_TOP}
                          width={colWidth}
                          height={plotHeight}
                          fill="transparent"
                          className="cursor-pointer"
                          tabIndex={0}
                          role="button"
                          aria-label={t(uiLang, 'dailyGoalTrends.pointAria', {
                            label: c.pt.shortLabel,
                            rate: c.pt.rawCompletionRate,
                            minutes: c.pt.minutesLogged,
                            exercises: c.pt.exercisesCompleted,
                          })}
                          onMouseEnter={() => setSelectedIndex(c.idx)}
                          onFocus={() => setSelectedIndex(c.idx)}
                          onClick={() => setSelectedIndex(c.idx)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedIndex(c.idx);
                            }
                          }}
                        />

                        {/* Data point circle */}
                        {(isSelected || c.pt.completionRate > 0 || windowDays <= 14) && (
                          <circle
                            cx={c.x}
                            cy={c.y}
                            r={isSelected ? 5.5 : 3.2}
                            fill={nodeFill}
                            stroke="#ffffff"
                            strokeWidth={isSelected ? 2.2 : 1.5}
                            className="pointer-events-none transition-all duration-150"
                          />
                        )}

                        {/* X-Axis Tick Label */}
                        {showXLabel && (
                          <text
                            x={c.x}
                            y={CHART_HEIGHT - 10}
                            textAnchor={
                              c.idx === 0
                                ? 'start'
                                : c.idx === coords.length - 1
                                  ? 'end'
                                  : 'middle'
                            }
                            className={`text-[10px] font-code-formula ${
                              isSelected
                                ? 'fill-on-surface font-bold'
                                : 'fill-on-surface-variant'
                            }`}
                          >
                            {c.pt.shortLabel}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            {!loading && !error && windowStats.activeDaysCount === 0 && (
              <p className="text-xs text-on-surface-variant text-center pt-1">
                {text.emptyState}
              </p>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-outline-variant/25 bg-surface-container-low/40 rounded-b-2xl">
          <span className="text-[11px] text-on-surface-variant">
            Synced directly from your daily sessions, lessons, tasks, and practice attempts.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
