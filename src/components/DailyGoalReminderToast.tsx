import React, { useEffect, useMemo, useState } from 'react';
import { z } from 'zod';
import { Clock, Play, Target, X } from 'lucide-react';
import type { DailyStudyGoalSnapshot } from './DailyStudyGoalBar';
import { getParsedStorageItem, setParsedStorageItem } from '../lib/browserStorage';
import { t as translate } from '../lib/i18n';
import type { UiLang } from '../types';

export type GoalPaceUrgency = 'none' | 'afternoon' | 'evening' | 'final-hours';

export interface DailyGoalPaceAssessment {
  shouldNotify: boolean;
  urgency: GoalPaceUrgency;
  progressPercent: number;
  expectedPacePercent: number;
  remainingLabel: string;
  targetLabel: string;
  timeLeftLabel: string;
  isExerciseMode: boolean;
}

function getLocalDateKey(now: Date): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatTimeLeftInDay(minutesLeft: number): string {
  const clamped = Math.max(1, minutesLeft);
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  if (hours === 0) return `${mins}m left today`;
  if (mins === 0) return `${hours}h left today`;
  return `${hours}h ${mins}m left today`;
}

export function evaluateDailyGoalPace(
  snapshot: DailyStudyGoalSnapshot,
  now: Date
): DailyGoalPaceAssessment {
  const isExerciseMode = (snapshot.goalType ?? 'TIME') === 'EXERCISES';
  const target = isExerciseMode
    ? Math.max(1, snapshot.dailyGoalExercises || 5)
    : Math.max(15, snapshot.dailyGoalMinutes || 90);
  const completed = isExerciseMode
    ? (snapshot.completedExercisesToday ?? snapshot.breakdown.exercisesCount)
    : snapshot.loggedMinutesToday;
  const remaining = Math.max(
    0,
    isExerciseMode ? target - completed : Math.ceil(target - completed)
  );
  const progressPercent = Math.min(100, Math.round((completed / target) * 100));

  const minutesIntoDay = now.getHours() * 60 + now.getMinutes();
  const minutesLeftInDay = Math.max(1, 24 * 60 - minutesIntoDay);
  const hours = now.getHours();

  const remainingLabel = isExerciseMode
    ? `${remaining} ${remaining === 1 ? 'exercise' : 'exercises'} left`
    : `${remaining}m left`;
  const targetLabel = isExerciseMode
    ? `${completed}/${target} exercises`
    : `${Math.floor(completed)}m/${target}m`;
  const timeLeftLabel = formatTimeLeftInDay(minutesLeftInDay);

  if (snapshot.goalReached || remaining <= 0 || progressPercent >= 100) {
    return {
      shouldNotify: false,
      urgency: 'none',
      progressPercent: 100,
      expectedPacePercent: 100,
      remainingLabel,
      targetLabel,
      timeLeftLabel,
      isExerciseMode,
    };
  }

  // Final hours of the day (20:00–23:59): significantly behind if below 70% or heavy time deficit
  if (hours >= 20) {
    const timeCrunch = !isExerciseMode && remaining > minutesLeftInDay * 0.45;
    const shouldNotify = progressPercent < 70 || timeCrunch;
    return {
      shouldNotify,
      urgency: shouldNotify ? 'final-hours' : 'none',
      progressPercent,
      expectedPacePercent: 85,
      remainingLabel,
      targetLabel,
      timeLeftLabel,
      isExerciseMode,
    };
  }

  // Evening approaching (17:00–19:59): significantly behind if below 50% or remaining exceeds 40% of day left
  if (hours >= 17) {
    const expectedPacePercent = Math.min(80, Math.round(55 + (hours - 17) * 8));
    const timeCrunch = !isExerciseMode && remaining > minutesLeftInDay * 0.4;
    const shouldNotify = progressPercent < 50 || timeCrunch;
    return {
      shouldNotify,
      urgency: shouldNotify ? 'evening' : 'none',
      progressPercent,
      expectedPacePercent,
      remainingLabel,
      targetLabel,
      timeLeftLabel,
      isExerciseMode,
    };
  }

  // Late afternoon heads-up (15:00–16:59) only when virtually unstarted on a substantial goal
  if (hours >= 15) {
    const substantialRemaining = isExerciseMode ? remaining >= 4 : remaining >= 60;
    const shouldNotify = progressPercent < 20 && substantialRemaining;
    return {
      shouldNotify,
      urgency: shouldNotify ? 'afternoon' : 'none',
      progressPercent,
      expectedPacePercent: 45,
      remainingLabel,
      targetLabel,
      timeLeftLabel,
      isExerciseMode,
    };
  }

  return {
    shouldNotify: false,
    urgency: 'none',
    progressPercent,
    expectedPacePercent: 30,
    remainingLabel,
    targetLabel,
    timeLeftLabel,
    isExerciseMode,
  };
}

interface DailyGoalReminderToastProps {
  snapshot: DailyStudyGoalSnapshot;
  studentKey: string;
  loading: boolean;
  onStartStudySession: () => void;
  onStartExercisePractice: () => void;
  uiLang?: UiLang;
}

const toastDismissedSchema = z.string().max(20);
const toastSnoozedSchema = z.number().min(0);

export const DailyGoalReminderToast: React.FC<DailyGoalReminderToastProps> = ({
  snapshot,
  studentKey,
  loading,
  onStartStudySession,
  onStartExercisePractice,
  uiLang = 'ar',
}) => {
  const [now, setNow] = useState<Date>(() => new Date());
  const [settled, setSettled] = useState(false);
  const [dismissedDate, setDismissedDate] = useState<string | null>(() =>
    getParsedStorageItem('sessionStorage', `fahamni_goal_toast_dismissed_${studentKey}`, toastDismissedSchema)
  );
  const [snoozedUntil, setSnoozedUntil] = useState<number>(() =>
    getParsedStorageItem('sessionStorage', `fahamni_goal_toast_snoozed_${studentKey}`, toastSnoozedSchema) ?? 0
  );

  useEffect(() => {
    setDismissedDate(
      getParsedStorageItem('sessionStorage', `fahamni_goal_toast_dismissed_${studentKey}`, toastDismissedSchema)
    );
    setSnoozedUntil(
      getParsedStorageItem('sessionStorage', `fahamni_goal_toast_snoozed_${studentKey}`, toastSnoozedSchema) ?? 0
    );
  }, [studentKey]);

  useEffect(() => {
    if (loading) return;
    const timer = window.setTimeout(() => setSettled(true), 600);
    return () => window.clearTimeout(timer);
  }, [loading]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      setNow(new Date());
    }, 60_000);
    return () => window.clearInterval(interval);
  }, []);

  const assessment = useMemo(() => evaluateDailyGoalPace(snapshot, now), [snapshot, now]);
  const todayKey = getLocalDateKey(now);
  const isDismissedToday = dismissedDate === todayKey;
  const isSnoozed = snoozedUntil > now.getTime();

  if (loading || !settled || !assessment.shouldNotify || isDismissedToday || isSnoozed) {
    return null;
  }

  const handleDismiss = () => {
    setDismissedDate(todayKey);
    setParsedStorageItem(
      'sessionStorage',
      `fahamni_goal_toast_dismissed_${studentKey}`,
      toastDismissedSchema,
      todayKey
    );
  };

  const handleSnooze = () => {
    const nextWake = Date.now() + 30 * 60 * 1000;
    setSnoozedUntil(nextWake);
    setParsedStorageItem(
      'sessionStorage',
      `fahamni_goal_toast_snoozed_${studentKey}`,
      toastSnoozedSchema,
      nextWake
    );
  };

  const handlePrimaryAction = () => {
    handleDismiss();
    if (assessment.isExerciseMode) {
      onStartExercisePractice();
    } else {
      onStartStudySession();
    }
  };

  const isFinalHours = assessment.urgency === 'final-hours';
  const heading = isFinalHours ? 'Final Hours for Daily Goal' : 'Daily Study Goal Pace';
  const arabicCue = isFinalHours ? 'الساعات الأخيرة اليوم' : 'تذكير بالهدف اليومي';
  const bodyCopy = assessment.isExerciseMode
    ? `You are at ${assessment.progressPercent}% of today's target with ${assessment.remainingLabel}. A quick exercise drill will keep your streak alive.`
    : `You are at ${assessment.progressPercent}% of today's study goal with ${assessment.remainingLabel}. Even a short focused session moves you forward.`;

  return (
    <aside
      role="status"
      aria-live="polite"
      aria-label={heading}
      className="fixed bottom-5 end-5 z-40 w-[calc(100vw-2.5rem)] max-w-sm rounded-2xl bg-surface-container-lowest/95 backdrop-blur-md border border-outline-variant/60 shadow-[0_12px_32px_rgba(2,25,67,0.12)] p-4 flex flex-col gap-3 animate-toast-enter"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
              isFinalHours
                ? 'bg-tertiary-fixed text-on-tertiary-fixed'
                : 'bg-primary-fixed text-on-primary-fixed'
            }`}
          >
            {isFinalHours ? <Clock className="w-4 h-4" /> : <Target className="w-4 h-4" />}
          </div>
          <div className="flex flex-col gap-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
              <h3 className="text-xs font-bold text-on-surface">{heading}</h3>
              <span aria-hidden="true" className="text-on-surface-variant text-[11px]">
                ·
              </span>
              <span className="text-[11px] font-arabic font-semibold text-primary" dir="rtl">
                {arabicCue}
              </span>
            </div>
            <p className="text-[11px] font-code-formula tabular-nums text-on-surface-variant">
              <span>{assessment.targetLabel}</span>
              <span aria-hidden="true" className="mx-1.5">
                ·
              </span>
              <span className="font-semibold text-on-tertiary-fixed-variant">
                {assessment.timeLeftLabel}
              </span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleDismiss}
          aria-label={translate(uiLang, 'components.dailygoalremindertoast.text.dismissDailyGoalReminder')}
          className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      <p className="text-xs text-on-surface-variant leading-relaxed">{bodyCopy}</p>

      {/* Slim Pace Comparison Bar */}
      <div dir="ltr" className="relative h-1.5 w-full rounded-full bg-surface-container-high overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${
            isFinalHours ? 'bg-tertiary-fixed-dim' : 'bg-primary-container'
          }`}
          style={{ width: `${Math.max(4, assessment.progressPercent)}%` }}
        />
        <span
          aria-hidden="true"
          title={`Expected evening pace: ${assessment.expectedPacePercent}%`}
          className="absolute top-0 bottom-0 w-0.5 bg-on-surface/40"
          style={{ left: `${assessment.expectedPacePercent}%` }}
        />
      </div>

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={handleSnooze}
          className="text-[11px] font-semibold text-on-surface-variant hover:text-on-surface transition-colors cursor-pointer py-1 px-1.5 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary whitespace-nowrap shrink-0"
        >
          Remind in 30m
        </button>

        <button
          type="button"
          onClick={handlePrimaryAction}
          className="py-1.5 px-3.5 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Play className="w-3 h-3 fill-current" />
          <span>{assessment.isExerciseMode ? 'Practice Exercises' : 'Start Session'}</span>
        </button>
      </div>
    </aside>
  );
};
