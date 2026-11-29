import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  ListChecks,
  Loader2,
  Target,
  X,
} from 'lucide-react';
import { saveDailyStudyGoalConfig } from '../services/studyGoalClientService';
import type {
  DailyStudyGoalSnapshot,
  DailyStudyGoalType,
} from './DailyStudyGoalBar';

interface DailyStudyGoalModalProps {
  open: boolean;
  snapshot: DailyStudyGoalSnapshot;
  onClose: () => void;
  onSaved: (result: {
    dailyGoalProgress: DailyStudyGoalSnapshot;
    newlyReachedGoal: boolean;
    streakDays: number;
  }) => void;
}

const TIME_PRESETS = [
  { minutes: 30, label: '30m', note: 'Quick daily review' },
  { minutes: 60, label: '60m', note: 'Steady habit' },
  { minutes: 90, label: '90m', note: 'Recommended BAC pace' },
  { minutes: 120, label: '120m', note: 'Intensive exam prep' },
  { minutes: 180, label: '180m', note: 'Full mock sprint' },
];

const EXERCISE_PRESETS = [
  { count: 3, label: '3', note: 'Light daily drill' },
  { count: 5, label: '5', note: 'Recommended pace' },
  { count: 8, label: '8', note: 'Strong exam prep' },
  { count: 10, label: '10', note: 'High-volume mastery' },
  { count: 15, label: '15', note: 'Intensive sprint' },
];

function formatMinutesLabel(minutes: number): string {
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins} min`;
  if (mins === 0) return `${hrs}h`;
  return `${hrs}h ${mins}m`;
}

export const DailyStudyGoalModal: React.FC<DailyStudyGoalModalProps> = ({
  open,
  snapshot,
  onClose,
  onSaved,
}) => {
  const [goalType, setGoalType] = useState<DailyStudyGoalType>(snapshot.goalType ?? 'TIME');
  const [targetMinutes, setTargetMinutes] = useState<number>(snapshot.dailyGoalMinutes || 90);
  const [targetExercises, setTargetExercises] = useState<number>(snapshot.dailyGoalExercises || 5);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setGoalType(snapshot.goalType ?? 'TIME');
    setTargetMinutes(snapshot.dailyGoalMinutes || 90);
    setTargetExercises(snapshot.dailyGoalExercises || 5);
    setError(null);
  }, [open, snapshot.goalType, snapshot.dailyGoalMinutes, snapshot.dailyGoalExercises]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, saving, onClose]);

  if (!open) return null;

  const previewPct =
    goalType === 'EXERCISES'
      ? Math.min(
          100,
          Math.round(((snapshot.completedExercisesToday ?? 0) / Math.max(1, targetExercises)) * 100)
        )
      : Math.min(
          100,
          Math.round(((snapshot.loggedMinutesToday ?? 0) / Math.max(1, targetMinutes)) * 100)
        );

  const previewReached = previewPct >= 100;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const result = await saveDailyStudyGoalConfig({
        goalType,
        targetMinutes: Math.max(15, Math.min(480, Math.round(targetMinutes))),
        targetExercises: Math.max(1, Math.min(50, Math.round(targetExercises))),
      });
      onSaved(result);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save daily study goal.');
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
        role="dialog"
        aria-modal="true"
        aria-labelledby="daily-study-goal-modal-title"
        className="w-full max-w-lg rounded-2xl bg-surface-container-lowest shadow-xl overflow-hidden flex flex-col"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-outline-variant/25 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shrink-0">
              <Target className="w-5 h-5" />
            </span>
            <div className="flex flex-col gap-0.5">
              <h2
                id="daily-study-goal-modal-title"
                className="text-base sm:text-lg font-bold text-on-surface tracking-tight"
              >
                Define Daily Study Goal
              </h2>
              <p className="text-xs text-on-surface-variant">
                <span className="font-arabic text-primary font-semibold" dir="rtl">
                  تحديد الهدف اليومي للدراسة
                </span>{' '}
                · Choose whether to track your daily target by study time or completed exercises.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            aria-label="Close daily study goal modal"
            className="p-2 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 flex flex-col gap-6">
          {/* Mode Selector: Time vs Number of Exercises */}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-bold text-on-surface">Goal Tracking Mode</span>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setGoalType('TIME')}
                className={`p-4 rounded-xl text-start transition-all cursor-pointer flex flex-col gap-1.5 ${
                  goalType === 'TIME'
                    ? 'bg-primary-container/12 ring-2 ring-primary text-on-surface'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-bold text-on-surface">
                    <Clock className="w-4 h-4 text-primary shrink-0" />
                    <span>By Study Time</span>
                  </span>
                  {goalType === 'TIME' && <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />}
                </div>
                <span className="text-xs text-on-surface-variant leading-relaxed">
                  Track daily minutes across exercises, digital lessons, and focus sessions.
                </span>
              </button>

              <button
                type="button"
                onClick={() => setGoalType('EXERCISES')}
                className={`p-4 rounded-xl text-start transition-all cursor-pointer flex flex-col gap-1.5 ${
                  goalType === 'EXERCISES'
                    ? 'bg-primary-container/12 ring-2 ring-primary text-on-surface'
                    : 'bg-surface-container-low text-on-surface-variant hover:bg-surface-container'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-sm font-bold text-on-surface">
                    <ListChecks className="w-4 h-4 text-secondary shrink-0" />
                    <span>By Exercises</span>
                  </span>
                  {goalType === 'EXERCISES' && (
                    <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                  )}
                </div>
                <span className="text-xs text-on-surface-variant leading-relaxed">
                  Track a target number of practice exercises, drills, and mock problems per day.
                </span>
              </button>
            </div>
          </div>

          {/* Dynamic Target Configurator */}
          {goalType === 'TIME' ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="daily-goal-minutes-slider"
                  className="text-xs font-bold text-on-surface"
                >
                  Daily Study Time Target
                </label>
                <span className="text-sm font-bold text-primary font-code-formula tabular-nums">
                  {targetMinutes} min ({formatMinutesLabel(targetMinutes)} / day)
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {TIME_PRESETS.map((preset) => (
                  <button
                    key={preset.minutes}
                    type="button"
                    onClick={() => setTargetMinutes(preset.minutes)}
                    title={preset.note}
                    className={`px-3 py-2 rounded-lg text-xs font-code-formula tabular-nums font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      targetMinutes === preset.minutes
                        ? 'bg-primary-container text-on-primary shadow-xs'
                        : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-3">
                <input
                  id="daily-goal-minutes-slider"
                  type="range"
                  min={15}
                  max={300}
                  step={5}
                  value={Math.min(300, targetMinutes)}
                  onChange={(e) => setTargetMinutes(Number(e.target.value))}
                  className="flex-1 accent-primary cursor-pointer"
                />
                <div className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="number"
                    min={15}
                    max={480}
                    value={targetMinutes}
                    onChange={(e) =>
                      setTargetMinutes(Math.max(15, Math.min(480, Number(e.target.value) || 15)))
                    }
                    aria-label="Daily study minutes"
                    className="w-20 px-2.5 py-2 rounded-lg bg-surface-container-low text-xs font-code-formula tabular-nums font-bold text-on-surface text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="text-xs text-on-surface-variant">min</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex items-baseline justify-between gap-2">
                <label
                  htmlFor="daily-goal-exercises-slider"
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
                    className={`px-3.5 py-2 rounded-lg text-xs font-code-formula tabular-nums font-bold transition-colors cursor-pointer whitespace-nowrap ${
                      targetExercises === preset.count
                        ? 'bg-secondary text-on-secondary shadow-xs'
                        : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                    }`}
                  >
                    {preset.label} ex
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-3">
                <input
                  id="daily-goal-exercises-slider"
                  type="range"
                  min={1}
                  max={30}
                  step={1}
                  value={Math.min(30, targetExercises)}
                  onChange={(e) => setTargetExercises(Number(e.target.value))}
                  className="flex-1 accent-secondary cursor-pointer"
                />
                <div className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={targetExercises}
                    onChange={(e) =>
                      setTargetExercises(Math.max(1, Math.min(50, Number(e.target.value) || 1)))
                    }
                    aria-label="Daily exercises count"
                    className="w-20 px-2.5 py-2 rounded-lg bg-surface-container-low text-xs font-code-formula tabular-nums font-bold text-on-surface text-center focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="text-xs text-on-surface-variant">ex</span>
                </div>
              </div>
            </div>
          )}

          {/* Live Preview Against Today's Progress */}
          <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-on-surface-variant">
                Today&apos;s Live Preview
              </span>
              <span className="font-code-formula tabular-nums font-bold text-on-surface">
                {goalType === 'EXERCISES'
                  ? `${snapshot.completedExercisesToday ?? 0} / ${targetExercises} exercises (${previewPct}%)`
                  : `${snapshot.loggedMinutesToday ?? 0}m / ${targetMinutes}m (${previewPct}%)`}
              </span>
            </div>
            <div className="w-full h-2.5 rounded-full bg-surface-container-highest overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  previewReached
                    ? 'bg-secondary'
                    : goalType === 'EXERCISES'
                      ? 'bg-secondary'
                      : 'bg-primary-container'
                }`}
                style={{ width: `${Math.max(previewPct > 0 ? 4 : 0, previewPct)}%` }}
              />
            </div>
          </div>

          {error && (
            <p role="alert" className="text-xs font-medium text-error">
              {error}
            </p>
          )}

          {/* Footer Actions */}
          <div className="flex items-center justify-end gap-3 pt-2 border-t border-outline-variant/25">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="py-2.5 px-5 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors shadow-xs flex items-center gap-2 cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {saving ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4" />
              )}
              <span>Save Study Goal</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
