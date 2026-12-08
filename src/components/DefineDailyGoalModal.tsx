import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  ListChecks,
  Loader2,
  Minus,
  Plus,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import { saveDailyStudyGoalConfig } from '../services/studyGoalClientService';
import { useBodyScrollLock, useModalFocusTrap } from '../lib/a11y';
import type {
  DailyStudyGoalSnapshot,
  DailyStudyGoalType,
} from './DailyStudyGoalBar';

export interface DefineDailyGoalResult {
  dailyGoalProgress: DailyStudyGoalSnapshot;
  newlyReachedGoal: boolean;
  streakDays: number;
}

export interface DefineDailyGoalModalProps {
  open: boolean;
  snapshot: DailyStudyGoalSnapshot;
  onClose: () => void;
  onSaved: (result: DefineDailyGoalResult) => void;
}

const MIN_MINUTES = 15;
const MAX_MINUTES = 480;
const SLIDER_MAX_MINUTES = 300;

const MIN_EXERCISES = 1;
const MAX_EXERCISES = 50;
const SLIDER_MAX_EXERCISES = 30;

const TIME_PRESETS = [
  { minutes: 30, label: '30m', note: 'Light daily momentum' },
  { minutes: 60, label: '60m', note: 'Steady weekday rhythm' },
  { minutes: 90, label: '90m', note: 'Recommended BAC / BEM pace' },
  { minutes: 120, label: '120m', note: 'Intensive exam preparation' },
  { minutes: 180, label: '180m', note: 'Deep revision sprint' },
];

const EXERCISE_PRESETS = [
  { count: 3, label: '3', note: 'Quick daily warm-up' },
  { count: 5, label: '5', note: 'Recommended daily drill' },
  { count: 8, label: '8', note: 'Strong mastery volume' },
  { count: 10, label: '10', note: 'High-volume practice' },
  { count: 15, label: '15', note: 'Intensive exam sprint' },
];

function formatMinutesReadable(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins} min`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export const DefineDailyGoalModal: React.FC<DefineDailyGoalModalProps> = ({
  open,
  snapshot,
  onClose,
  onSaved,
}) => {
  const [goalType, setGoalType] = useState<DailyStudyGoalType>(snapshot.goalType ?? 'TIME');
  const [targetMinutes, setTargetMinutes] = useState<number>(snapshot.dailyGoalMinutes || 90);
  const [targetExercises, setTargetExercises] = useState<number>(
    snapshot.dailyGoalExercises || 5
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setGoalType(snapshot.goalType ?? 'TIME');
    setTargetMinutes(
      Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, snapshot.dailyGoalMinutes || 90))
    );
    setTargetExercises(
      Math.max(MIN_EXERCISES, Math.min(MAX_EXERCISES, snapshot.dailyGoalExercises || 5))
    );
    setError(null);
  }, [open, snapshot.goalType, snapshot.dailyGoalMinutes, snapshot.dailyGoalExercises]);

  // Traps focus inside the dialog, closes it with Escape (unless a save is in
  // flight) and restores focus to the element that opened it on dismiss.
  useModalFocusTrap(dialogRef, open, () => {
    if (!saving) onClose();
  });
  useBodyScrollLock(open);

  const activePaceNote = useMemo(() => {
    if (goalType === 'TIME') {
      const exact = TIME_PRESETS.find((p) => p.minutes === targetMinutes);
      if (exact) return exact.note;
      if (targetMinutes < 45) return 'Light daily review';
      if (targetMinutes <= 105) return 'Balanced revision pace';
      return 'High-intensity preparation';
    }
    const exact = EXERCISE_PRESETS.find((p) => p.count === targetExercises);
    if (exact) return exact.note;
    if (targetExercises <= 4) return 'Focused problem warm-up';
    if (targetExercises <= 9) return 'Consistent daily practice';
    return 'High-volume drill target';
  }, [goalType, targetMinutes, targetExercises]);

  if (!open) return null;

  const isExercises = goalType === 'EXERCISES';
  const loggedToday = isExercises
    ? Math.max(0, snapshot.completedExercisesToday ?? snapshot.breakdown.exercisesCount ?? 0)
    : Math.max(0, Math.round(snapshot.loggedMinutesToday ?? 0));
  const activeTarget = isExercises ? targetExercises : targetMinutes;
  const remainingToday = Math.max(0, activeTarget - loggedToday);
  const previewPercent = Math.min(100, Math.round((loggedToday / Math.max(1, activeTarget)) * 100));
  const previewReached = loggedToday >= activeTarget;

  const weeklyProjection = isExercises
    ? `${targetExercises * 7} exercises / week`
    : `${((targetMinutes * 7) / 60).toFixed(1)}h / week`;

  const stepMinutes = (delta: number) => {
    setTargetMinutes((prev) => Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, prev + delta)));
  };

  const stepExercises = (delta: number) => {
    setTargetExercises((prev) =>
      Math.max(MIN_EXERCISES, Math.min(MAX_EXERCISES, prev + delta))
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clampedMinutes = Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, Math.round(targetMinutes)));
    const clampedExercises = Math.max(
      MIN_EXERCISES,
      Math.min(MAX_EXERCISES, Math.round(targetExercises))
    );

    setSaving(true);
    setError(null);
    try {
      const result = await saveDailyStudyGoalConfig({
        goalType,
        targetMinutes: clampedMinutes,
        targetExercises: clampedExercises,
      });
      onSaved(result);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to save your daily goal preference. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-on-surface/50 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !saving) {
          onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="define-daily-goal-modal-title"
        aria-describedby="define-daily-goal-modal-desc"
        tabIndex={-1}
        className="w-full max-w-lg rounded-2xl bg-surface-container-lowest shadow-xl overflow-hidden flex flex-col max-h-[92vh] focus:outline-none"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-outline-variant/25 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <span className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shrink-0">
              <Target className="w-5 h-5" aria-hidden="true" />
            </span>
            <div className="flex flex-col gap-0.5 min-w-0">
              <div className="flex items-baseline gap-2 flex-wrap">
                <h2
                  id="define-daily-goal-modal-title"
                  className="text-base sm:text-lg font-bold text-on-surface tracking-tight"
                >
                  Define Daily Goal
                </h2>
                <span className="text-xs font-arabic font-semibold text-primary" dir="rtl">
                  تحديد الهدف اليومي
                </span>
              </div>
              <p
                id="define-daily-goal-modal-desc"
                className="text-xs text-on-surface-variant leading-relaxed"
              >
                Choose your primary daily target by study time or completed exercises. Changes take
                effect starting the next UTC day so today&apos;s target and past streaks stay intact.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close Define Daily Goal dialog"
            className="w-10 h-10 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors flex items-center justify-center cursor-pointer disabled:opacity-50 shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-6 overflow-y-auto">
          {/* Tracking Metric Selector */}
          <div className="flex flex-col gap-2.5">
            <span className="text-xs font-bold text-on-surface">Tracking Metric</span>
            <div
              role="radiogroup"
              aria-label="Daily goal tracking metric"
              className="grid grid-cols-1 sm:grid-cols-2 gap-3"
            >
              <button
                type="button"
                role="radio"
                aria-checked={goalType === 'TIME'}
                onClick={() => setGoalType('TIME')}
                className={`p-4 rounded-xl text-start transition-all cursor-pointer flex flex-col gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  goalType === 'TIME'
                    ? 'bg-primary-container/12 ring-2 ring-primary text-on-surface'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-bold text-on-surface whitespace-nowrap">
                    <Clock className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                    <span>Study Time</span>
                  </span>
                  {goalType === 'TIME' && (
                    <CheckCircle2 className="w-4 h-4 text-primary shrink-0" aria-hidden="true" />
                  )}
                </div>
                <span className="text-xs text-on-surface-variant leading-relaxed">
                  Target daily focused minutes across lessons, drills, and sessions.
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={goalType === 'EXERCISES'}
                onClick={() => setGoalType('EXERCISES')}
                className={`p-4 rounded-xl text-start transition-all cursor-pointer flex flex-col gap-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  goalType === 'EXERCISES'
                    ? 'bg-secondary-container/40 ring-2 ring-secondary text-on-surface'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-bold text-on-surface whitespace-nowrap">
                    <ListChecks className="w-4 h-4 text-secondary shrink-0" aria-hidden="true" />
                    <span>Exercises</span>
                  </span>
                  {goalType === 'EXERCISES' && (
                    <CheckCircle2 className="w-4 h-4 text-secondary shrink-0" aria-hidden="true" />
                  )}
                </div>
                <span className="text-xs text-on-surface-variant leading-relaxed">
                  Target number of practice exercises, quizzes, and mock problems per day.
                </span>
              </button>
            </div>
          </div>

          {/* Target Value Configurator */}
          {!isExercises ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <label
                  htmlFor="define-goal-minutes-slider"
                  className="text-xs font-bold text-on-surface"
                >
                  Daily Study Time Target
                </label>
                <span className="text-sm font-bold text-primary font-code-formula tabular-nums">
                  {targetMinutes} min · {formatMinutesReadable(targetMinutes)} / day
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {TIME_PRESETS.map((preset) => (
                  <button
                    key={preset.minutes}
                    type="button"
                    onClick={() => setTargetMinutes(preset.minutes)}
                    title={preset.note}
                    className={`min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-code-formula tabular-nums font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      targetMinutes === preset.minutes
                        ? 'bg-primary-container text-on-primary shadow-xs'
                        : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-3">
                  <input
                    id="define-goal-minutes-slider"
                    type="range"
                    min={MIN_MINUTES}
                    max={SLIDER_MAX_MINUTES}
                    step={5}
                    value={Math.min(SLIDER_MAX_MINUTES, targetMinutes)}
                    onChange={(e) => setTargetMinutes(Number(e.target.value))}
                    className="flex-1 accent-primary cursor-pointer"
                  />

                  <div className="inline-flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => stepMinutes(-5)}
                      disabled={targetMinutes <= MIN_MINUTES}
                      aria-label="Decrease study time by 5 minutes"
                      className="w-9 h-9 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface flex items-center justify-center cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <input
                      type="number"
                      min={MIN_MINUTES}
                      max={MAX_MINUTES}
                      value={targetMinutes}
                      onChange={(e) =>
                        setTargetMinutes(
                          Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, Number(e.target.value) || MIN_MINUTES))
                        )
                      }
                      aria-label="Daily study target in minutes"
                      className="w-16 h-9 px-2 rounded-lg bg-surface-container-low text-xs font-code-formula tabular-nums font-bold text-on-surface text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    />
                    <button
                      type="button"
                      onClick={() => stepMinutes(5)}
                      disabled={targetMinutes >= MAX_MINUTES}
                      aria-label="Increase study time by 5 minutes"
                      className="w-9 h-9 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface flex items-center justify-center cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <span className="text-xs text-on-surface-variant ms-0.5">min</span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] text-on-surface-variant font-code-formula tabular-nums">
                  <span>15m min</span>
                  <span className="font-sans text-on-surface-variant">{activePaceNote}</span>
                  <span>300m+ max</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-baseline justify-between gap-2 flex-wrap">
                <label
                  htmlFor="define-goal-exercises-slider"
                  className="text-xs font-bold text-on-surface"
                >
                  Daily Exercises Target
                </label>
                <span className="text-sm font-bold text-secondary font-code-formula tabular-nums">
                  {targetExercises} {targetExercises === 1 ? 'exercise' : 'exercises'} / day
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {EXERCISE_PRESETS.map((preset) => (
                  <button
                    key={preset.count}
                    type="button"
                    onClick={() => setTargetExercises(preset.count)}
                    title={preset.note}
                    className={`min-h-[40px] px-3.5 py-2 rounded-lg text-xs font-code-formula tabular-nums font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                      targetExercises === preset.count
                        ? 'bg-secondary text-on-secondary shadow-xs'
                        : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {preset.label} ex
                  </button>
                ))}
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-3">
                  <input
                    id="define-goal-exercises-slider"
                    type="range"
                    min={MIN_EXERCISES}
                    max={SLIDER_MAX_EXERCISES}
                    step={1}
                    value={Math.min(SLIDER_MAX_EXERCISES, targetExercises)}
                    onChange={(e) => setTargetExercises(Number(e.target.value))}
                    className="flex-1 accent-secondary cursor-pointer"
                  />

                  <div className="inline-flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => stepExercises(-1)}
                      disabled={targetExercises <= MIN_EXERCISES}
                      aria-label="Decrease exercises target by 1"
                      className="w-9 h-9 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface flex items-center justify-center cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Minus className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <input
                      type="number"
                      min={MIN_EXERCISES}
                      max={MAX_EXERCISES}
                      value={targetExercises}
                      onChange={(e) =>
                        setTargetExercises(
                          Math.max(
                            MIN_EXERCISES,
                            Math.min(MAX_EXERCISES, Number(e.target.value) || MIN_EXERCISES)
                          )
                        )
                      }
                      aria-label="Daily exercises count target"
                      className="w-16 h-9 px-2 rounded-lg bg-surface-container-low text-xs font-code-formula tabular-nums font-bold text-on-surface text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    />
                    <button
                      type="button"
                      onClick={() => stepExercises(1)}
                      disabled={targetExercises >= MAX_EXERCISES}
                      aria-label="Increase exercises target by 1"
                      className="w-9 h-9 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface flex items-center justify-center cursor-pointer disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <span className="text-xs text-on-surface-variant ms-0.5">ex</span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] text-on-surface-variant font-code-formula tabular-nums">
                  <span>1 min</span>
                  <span className="font-sans text-on-surface-variant">{activePaceNote}</span>
                  <span>30+ max</span>
                </div>
              </div>
            </div>
          )}

          {/* Live Impact Preview */}
          <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-on-surface-variant">Today&apos;s Progress Preview</span>
              <span className="font-code-formula tabular-nums font-bold text-on-surface">
                {isExercises
                  ? `${loggedToday} / ${targetExercises} ex · ${previewPercent}%`
                  : `${loggedToday}m / ${targetMinutes}m · ${previewPercent}%`}
              </span>
            </div>

            <div className="w-full h-2.5 rounded-full bg-surface-container-highest overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  previewReached || isExercises ? 'bg-secondary' : 'bg-primary-container'
                }`}
                style={{ width: `${Math.max(previewPercent > 0 ? 4 : 0, previewPercent)}%` }}
              />
            </div>

            <div className="flex items-center justify-between gap-2 text-[11px] text-on-surface-variant">
              <span className="inline-flex items-center gap-1.5 font-medium">
                {previewReached ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-secondary shrink-0" aria-hidden="true" />
                    <span className="text-secondary font-semibold">Goal already reached today</span>
                  </>
                ) : (
                  <>
                    <TrendingUp className="w-3.5 h-3.5 text-primary shrink-0" aria-hidden="true" />
                    <span className="font-code-formula tabular-nums">
                      {isExercises
                        ? `${remainingToday} ${remainingToday === 1 ? 'exercise' : 'exercises'} left today`
                        : `${remainingToday}m remaining today`}
                    </span>
                  </>
                )}
              </span>
              <span className="font-code-formula tabular-nums whitespace-nowrap">
                {weeklyProjection}
              </span>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-error-container/60 text-on-error-container text-xs font-medium flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-2 border-t border-outline-variant/25">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="min-h-[40px] py-2 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="min-h-[40px] py-2 px-5 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors shadow-xs flex items-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="w-4 h-4" aria-hidden="true" />
              )}
              <span>{saving ? 'Saving...' : 'Save Daily Goal'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
