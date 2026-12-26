import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  LineChart,
  ListChecks,
  Loader2,
  Pause,
  Play,
  Plus,
  SlidersHorizontal,
  Square,
  Target,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  createDashboardDailyTask,
  DashboardActivityType,
  deleteDashboardDailyTask,
  persistDashboardStudyProgress,
  toggleDashboardDailyTask,
} from '../services/studyGoalClientService';
import { DefineDailyGoalModal } from './DefineDailyGoalModal';
import { DailyGoalTrendsModal } from './DailyGoalTrendsModal';

export type DailyStudyGoalType = 'TIME' | 'EXERCISES';
export type DailyStudyTaskCategory = 'EXERCISE' | 'LESSON' | 'STUDY_SESSION' | 'EXAM_REVIEW';

export interface DailyStudyTaskItem {
  id: number;
  title: string;
  category: DailyStudyTaskCategory;
  estimatedMinutes: number;
  isCompleted: boolean;
  completedAt: string | null;
}

export interface DailyStudyActivityItem {
  id: string;
  type: 'EXERCISE' | 'MOCK_EXAM' | 'LESSON' | 'STUDY_SESSION';
  label: string;
  minutes: number;
  completedAt: string;
}

export interface DailyStudyGoalSnapshot {
  goalType: DailyStudyGoalType;
  dailyGoalMinutes: number;
  dailyGoalExercises: number;
  loggedMinutesToday: number;
  remainingMinutes: number;
  completedExercisesToday: number;
  remainingExercises: number;
  progressPercent: number;
  goalReached: boolean;
  tasksToday: DailyStudyTaskItem[];
  tasksCompletedCount: number;
  tasksTotalCount: number;
  completedTaskMinutes: number;
  breakdown: {
    exercisesMinutes: number;
    exercisesCount: number;
    lessonsMinutes: number;
    lessonsCount: number;
    sessionsMinutes: number;
    sessionsCount: number;
  };
  recentSessionsToday: DailyStudyActivityItem[];
  updatedAt: string;
}

import { UiLang } from '../types';

interface DailyStudyGoalBarProps {
  snapshot: DailyStudyGoalSnapshot;
  targetGrade?: number;
  recentDeltaMinutes: number | null;
  externalStartSignal?: number;
  onSnapshotUpdated: (next: DailyStudyGoalSnapshot) => void;
  onStreakUpdated?: (nextStreakDays: number) => void;
  onGoalUpdated?: () => Promise<void> | void;
  uiLang?: UiLang;
}

const SESSION_PRESETS = [10, 15, 25, 45];

function formatTimer(totalSeconds: number): string {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatActivityTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export const DailyStudyGoalBar: React.FC<DailyStudyGoalBarProps> = ({
  snapshot,
  recentDeltaMinutes,
  externalStartSignal = 0,
  onSnapshotUpdated,
  onStreakUpdated,
  onGoalUpdated,
  uiLang = 'ar',
}) => {
  const [timerRunning, setTimerRunning] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [timerLabel, setTimerLabel] = useState('Focused Study Session');

  const [showLogPanel, setShowLogPanel] = useState(false);
  const [logActivityType, setLogActivityType] = useState<DashboardActivityType>('STUDY_SESSION');
  const [logMinutes, setLogMinutes] = useState(25);
  const [logLabel, setLogLabel] = useState('Revision & Exercises');
  const [savingSession, setSavingSession] = useState(false);

  const [goalModalOpen, setGoalModalOpen] = useState(false);
  const [trendsModalOpen, setTrendsModalOpen] = useState(false);

  const [showAddTask, setShowAddTask] = useState(false);
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskCategory, setNewTaskCategory] = useState<DailyStudyTaskCategory>('EXERCISE');
  const [newTaskMinutes, setNewTaskMinutes] = useState(20);
  const [addingTask, setAddingTask] = useState(false);
  const [togglingTaskId, setTogglingTaskId] = useState<number | null>(null);
  const [deletingTaskId, setDeletingTaskId] = useState<number | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const lastStartedRef = useRef<number | null>(null);

  useEffect(() => {
    if (!timerRunning) {
      lastStartedRef.current = null;
      return;
    }
    lastStartedRef.current = Date.now();
    const interval = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [timerRunning]);

  useEffect(() => {
    if (externalStartSignal > 0) {
      setShowLogPanel(false);
      setTimerLabel('Evening Catch-Up Session');
      setTimerRunning(true);
    }
  }, [externalStartSignal]);

  const goalType: DailyStudyGoalType = snapshot.goalType ?? 'TIME';
  const isExerciseMode = goalType === 'EXERCISES';

  const activePreviewMinutes = elapsedSeconds > 0 ? elapsedSeconds / 60 : 0;
  const effectiveMinutes = snapshot.loggedMinutesToday + activePreviewMinutes;
  const dailyGoal = Math.max(15, snapshot.dailyGoalMinutes || 90);
  const remainingMinutes = Math.max(0, Math.ceil(dailyGoal - effectiveMinutes));

  const targetExercises = Math.max(1, snapshot.dailyGoalExercises || 5);
  const completedExercises =
    snapshot.completedExercisesToday ?? snapshot.breakdown.exercisesCount;
  const remainingExercises = Math.max(0, targetExercises - completedExercises);

  const displayPct = isExerciseMode
    ? Math.min(100, Math.round((completedExercises / targetExercises) * 100))
    : Math.min(100, Math.round((effectiveMinutes / dailyGoal) * 100));
  const isGoalReached = isExerciseMode
    ? completedExercises >= targetExercises
    : effectiveMinutes >= dailyGoal;

  const exerciseGoalPct = Math.min(100, (completedExercises / targetExercises) * 100);
  const exercisesPct = Math.min(100, (snapshot.breakdown.exercisesMinutes / dailyGoal) * 100);
  const lessonsPct = Math.min(
    Math.max(0, 100 - exercisesPct),
    (snapshot.breakdown.lessonsMinutes / dailyGoal) * 100
  );
  const sessionsPct = Math.min(
    Math.max(0, 100 - exercisesPct - lessonsPct),
    (snapshot.breakdown.sessionsMinutes / dailyGoal) * 100
  );
  const activeSessionPct = Math.min(
    Math.max(0, 100 - exercisesPct - lessonsPct - sessionsPct),
    (activePreviewMinutes / dailyGoal) * 100
  );

  const statusMeta = isGoalReached
    ? {
        label: 'Daily Goal Achieved',
        arabic: 'الهدف اليومي محقق',
        textClass: 'text-secondary',
        icon: <CheckCircle2 className="w-4 h-4 text-secondary shrink-0" />,
      }
    : displayPct >= 50
      ? {
          label: 'On Track',
          arabic: 'تقدم ممتاز',
          textClass: 'text-primary',
          icon: <TrendingUp className="w-4 h-4 text-primary shrink-0" />,
        }
      : {
          label: 'In Progress',
          arabic: 'قيد الإنجاز',
          textClass: 'text-on-surface-variant',
          icon: <Target className="w-4 h-4 text-primary shrink-0" />,
        };

  const persistProgress = async (
    activityType: DashboardActivityType,
    minutes: number,
    label: string
  ) => {
    setSavingSession(true);
    setActionError(null);
    try {
      const result = await persistDashboardStudyProgress({
        activityType,
        durationMinutes: minutes,
        label,
        subjectName: activityType === 'EXERCISE' ? label : undefined,
      });
      onSnapshotUpdated(result.dailyGoalProgress);
      if (result.newlyReachedGoal) {
        onStreakUpdated?.(result.streakDays);
      }
      return true;
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to save study progress.');
      return false;
    } finally {
      setSavingSession(false);
    }
  };

  const handleFinishTimerSession = async () => {
    const minutesToLog = Math.max(1, Math.round(elapsedSeconds / 60));
    setTimerRunning(false);
    const ok = await persistProgress('STUDY_SESSION', minutesToLog, timerLabel);
    if (ok) {
      setElapsedSeconds(0);
    }
  };

  const handleManualLogSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await persistProgress(logActivityType, logMinutes, logLabel);
    if (ok) {
      setShowLogPanel(false);
    }
  };

  const handleToggleTask = async (task: DailyStudyTaskItem) => {
    setTogglingTaskId(task.id);
    setActionError(null);
    try {
      const result = await toggleDashboardDailyTask({
        taskId: task.id,
        isCompleted: !task.isCompleted,
      });
      onSnapshotUpdated(result.dailyGoalProgress);
      if (result.newlyReachedGoal) {
        onStreakUpdated?.(result.streakDays);
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to update study task.');
    } finally {
      setTogglingTaskId(null);
    }
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newTaskTitle.trim();
    if (trimmed.length < 2) return;
    setAddingTask(true);
    setActionError(null);
    try {
      const result = await createDashboardDailyTask({
        title: trimmed,
        category: newTaskCategory,
        estimatedMinutes: newTaskMinutes,
      });
      onSnapshotUpdated(result.dailyGoalProgress);
      setNewTaskTitle('');
      setShowAddTask(false);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to add study task.');
    } finally {
      setAddingTask(false);
    }
  };

  const handleDeleteTask = async (taskId: number) => {
    setDeletingTaskId(taskId);
    setActionError(null);
    try {
      const result = await deleteDashboardDailyTask(taskId);
      onSnapshotUpdated(result.dailyGoalProgress);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Unable to delete study task.');
    } finally {
      setDeletingTaskId(null);
    }
  };

  const tasksToday = snapshot.tasksToday ?? [];
  const tasksCompletedCount = snapshot.tasksCompletedCount ?? tasksToday.filter((t) => t.isCompleted).length;
  const tasksTotalCount = snapshot.tasksTotalCount ?? tasksToday.length;

  const quarterMark = Math.round((isExerciseMode ? targetExercises : dailyGoal) * 0.25);
  const halfMark = Math.round((isExerciseMode ? targetExercises : dailyGoal) * 0.5);
  const threeQuarterMark = Math.round((isExerciseMode ? targetExercises : dailyGoal) * 0.75);

  return (
    <div
      id="daily-study-goal-card"
      className="rounded-xl bg-surface-container-low/80 p-5 flex flex-col gap-4 relative z-10 scroll-mt-24"
    >
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            {statusMeta.icon}
            <h2 className="text-sm sm:text-base font-bold text-on-surface">
              {uiLang === 'ar' ? 'الهدف الدراسي اليومي' : uiLang === 'fr' ? 'Objectif d\'Étude Quotidien' : 'Daily Study Goal'}
            </h2>
            <span aria-hidden="true" className="text-on-surface-variant text-xs">
              ·
            </span>
            <span className={`text-xs font-semibold ${statusMeta.textClass}`}>
              {uiLang === 'ar' ? statusMeta.arabic : uiLang === 'fr' ? (isGoalReached ? 'Objectif Atteint' : displayPct >= 50 ? 'En Bonne Voie' : 'En Cours') : statusMeta.label}
            </span>
            {recentDeltaMinutes !== null && recentDeltaMinutes > 0 && (
              <>
                <span aria-hidden="true" className="text-on-surface-variant text-xs">
                  ·
                </span>
                <span className="text-xs font-bold text-secondary font-code-formula tabular-nums animate-streak-banner">
                  +{recentDeltaMinutes}{uiLang === 'ar' ? 'د تمت مزامنتها' : uiLang === 'fr' ? ' min synchronisées' : 'm synced'}
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-baseline gap-2 text-xs text-on-surface-variant">
            {isExerciseMode ? (
              <>
                <span className="text-xl sm:text-2xl font-bold text-on-surface font-code-formula tabular-nums">
                  {completedExercises}
                </span>
                <span className="font-code-formula tabular-nums">
                  / {targetExercises} {uiLang === 'ar' ? 'تمارين' : uiLang === 'fr' ? 'exercices' : 'exercises'} ({displayPct}%)
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-code-formula tabular-nums font-semibold text-secondary">
                  {isGoalReached
                    ? (uiLang === 'ar' ? 'تم تحقيق الهدف اليوم' : uiLang === 'fr' ? 'Objectif atteint aujourd\'hui' : 'Target reached today')
                    : (uiLang === 'ar' ? `متبقي ${remainingExercises} تمارين` : uiLang === 'fr' ? `${remainingExercises} exercices restants` : `${remainingExercises} exercises remaining`)}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-code-formula tabular-nums">
                  {uiLang === 'ar' ? `تم دراسة ${Math.floor(effectiveMinutes)}د اليوم` : uiLang === 'fr' ? `${Math.floor(effectiveMinutes)}m étudiées aujourd'hui` : `${Math.floor(effectiveMinutes)}m studied today`}
                </span>
              </>
            ) : (
              <>
                <span className="text-xl sm:text-2xl font-bold text-on-surface font-code-formula tabular-nums">
                  {Math.floor(effectiveMinutes)}{uiLang === 'ar' ? 'د' : 'm'}
                </span>
                <span className="font-code-formula tabular-nums">
                  / {dailyGoal}{uiLang === 'ar' ? 'د الهدف' : uiLang === 'fr' ? ' min objectif' : 'm target'} ({displayPct}%)
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-code-formula tabular-nums font-semibold text-secondary">
                  {isGoalReached
                    ? (uiLang === 'ar' ? 'الهدف اليومي محقق' : uiLang === 'fr' ? 'Objectif atteint aujourd\'hui' : 'Target reached today')
                    : (uiLang === 'ar' ? `متبقي ${remainingMinutes}د` : uiLang === 'fr' ? `${remainingMinutes}m restants` : `${remainingMinutes}m remaining`)}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Interactive Controls */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {elapsedSeconds > 0 || timerRunning ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-container-lowest text-primary font-code-formula tabular-nums text-xs font-bold shadow-xs">
                <Clock className="w-3.5 h-3.5" />
                <span>{formatTimer(elapsedSeconds)}</span>
              </span>
              <button
                type="button"
                onClick={() => setTimerRunning((r) => !r)}
                className="py-2 px-3 rounded-lg bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                {timerRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                <span>{timerRunning ? 'Pause' : 'Resume'}</span>
              </button>
              <button
                type="button"
                disabled={savingSession}
                onClick={handleFinishTimerSession}
                className="py-2 px-3.5 rounded-lg bg-secondary text-on-secondary text-xs font-semibold hover:opacity-95 transition-opacity flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {savingSession ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Square className="w-3.5 h-3.5 fill-current" />
                )}
                <span>Finish &amp; Log</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setShowLogPanel(false);
                setTimerLabel('Focused Study Session');
                setTimerRunning(true);
              }}
              className="py-2 px-3.5 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{uiLang === 'ar' ? 'بدء جلسة دراسة' : uiLang === 'fr' ? 'Lancer une Session' : 'Start Study Session'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setShowLogPanel((open) => !open);
            }}
            aria-expanded={showLogPanel}
            className={`py-2 px-3 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              showLogPanel
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container-lowest text-on-surface hover:bg-surface-container'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{uiLang === 'ar' ? 'تسجيل جلسة' : uiLang === 'fr' ? 'Saisir une Session' : 'Log Session'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowLogPanel(false);
              setTrendsModalOpen(true);
            }}
            aria-haspopup="dialog"
            className="py-2 px-3 rounded-lg bg-surface-container-lowest text-on-surface hover:bg-surface-container text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <LineChart className="w-3.5 h-3.5 text-primary" />
            <span>{uiLang === 'ar' ? 'عرض الإحصائيات' : uiLang === 'fr' ? 'Voir Tendances' : 'View Trends'}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowLogPanel(false);
              setGoalModalOpen(true);
            }}
            aria-haspopup="dialog"
            className="py-2 px-3 rounded-lg bg-surface-container-lowest text-on-surface hover:bg-surface-container text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{uiLang === 'ar' ? 'تعديل الهدف اليومي' : uiLang === 'fr' ? 'Ajuster l\'Objectif' : 'Define Daily Goal'}</span>
          </button>
        </div>
      </div>

      {/* Main Segmented Progress Bar */}
      <div className="flex flex-col gap-1.5">
        <div
          role="progressbar"
          aria-label={
            isExerciseMode
              ? 'Daily study goal progress in exercises'
              : 'Daily study goal progress in minutes'
          }
          aria-valuemin={0}
          aria-valuemax={isExerciseMode ? targetExercises : dailyGoal}
          aria-valuenow={
            isExerciseMode
              ? Math.min(targetExercises, completedExercises)
              : Math.min(dailyGoal, Math.round(effectiveMinutes))
          }
          className="relative w-full h-3.5 rounded-full bg-surface-container-highest overflow-hidden flex"
        >
          {isExerciseMode ? (
            exerciseGoalPct > 0 && (
              <div
                className={`h-full transition-all duration-500 ease-out ${
                  isGoalReached ? 'bg-secondary' : 'bg-primary-container'
                }`}
                style={{ width: `${exerciseGoalPct}%` }}
                title={`Completed exercises: ${completedExercises} / ${targetExercises}`}
              />
            )
          ) : (
            <>
              {exercisesPct > 0 && (
                <div
                  className="h-full bg-primary-container transition-all duration-500 ease-out"
                  style={{ width: `${exercisesPct}%` }}
                  title={`Exercises & Mocks: ${snapshot.breakdown.exercisesMinutes}m`}
                />
              )}
              {lessonsPct > 0 && (
                <div
                  className="h-full bg-secondary transition-all duration-500 ease-out"
                  style={{ width: `${lessonsPct}%` }}
                  title={`Digital Lessons: ${snapshot.breakdown.lessonsMinutes}m`}
                />
              )}
              {sessionsPct > 0 && (
                <div
                  className="h-full bg-tertiary-fixed-dim transition-all duration-500 ease-out"
                  style={{ width: `${sessionsPct}%` }}
                  title={`Study Sessions: ${snapshot.breakdown.sessionsMinutes}m`}
                />
              )}
              {activeSessionPct > 0 && (
                <div
                  className="h-full bg-primary/45 transition-all duration-300 ease-linear"
                  style={{ width: `${activeSessionPct}%` }}
                  title="Active session in progress"
                />
              )}
            </>
          )}

          {/* Subtle Milestone Tick Dividers (25%, 50%, 75%) */}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 start-1/4 w-px bg-surface-container-lowest/70"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 start-1/2 w-px bg-surface-container-lowest/70"
          />
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 start-3/4 w-px bg-surface-container-lowest/70"
          />
        </div>

        {/* Scale Tick Labels */}
        <div className="flex items-center justify-between text-[11px] font-code-formula tabular-nums text-on-surface-variant">
          <span>{isExerciseMode ? '0' : '0m'}</span>
          <span>{isExerciseMode ? quarterMark : `${quarterMark}m`}</span>
          <span>{isExerciseMode ? halfMark : `${halfMark}m`}</span>
          <span>{isExerciseMode ? threeQuarterMark : `${threeQuarterMark}m`}</span>
          <span className={isGoalReached ? 'text-secondary font-bold' : 'text-on-surface font-semibold'}>
            {isExerciseMode
              ? `${targetExercises} ${uiLang === 'ar' ? 'تمرين هدف' : uiLang === 'fr' ? 'ex. objectif' : 'ex Goal'}`
              : `${dailyGoal}${uiLang === 'ar' ? 'د هدف' : uiLang === 'fr' ? ' min objectif' : 'm Goal'}`}
          </span>
        </div>
      </div>

      {/* Inline Quick Log Study Session / Exercise Form */}
      {showLogPanel && (
        <form
          onSubmit={handleManualLogSubmit}
          className="p-4 rounded-xl bg-surface-container-lowest flex flex-col gap-3 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-surface-container-low">
              <button
                type="button"
                onClick={() => {
                  setLogActivityType('STUDY_SESSION');
                  if (logLabel === 'Mathématiques — Exercice BAC') {
                    setLogLabel('Revision & Exercises');
                  }
                }}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  logActivityType === 'STUDY_SESSION'
                    ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Study Session
              </button>
              <button
                type="button"
                onClick={() => {
                  setLogActivityType('EXERCISE');
                  if (logLabel === 'Revision & Exercises') {
                    setLogLabel('Mathématiques — Exercice BAC');
                  }
                }}
                className={`px-3 py-1 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  logActivityType === 'EXERCISE'
                    ? 'bg-surface-container-lowest text-on-surface shadow-xs'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Completed Exercise
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              {SESSION_PRESETS.map((mins) => (
                <button
                  key={mins}
                  type="button"
                  onClick={() => setLogMinutes(mins)}
                  className={`px-2.5 py-1 rounded-md text-xs font-code-formula tabular-nums font-semibold transition-colors cursor-pointer ${
                    logMinutes === mins
                      ? 'bg-primary-container text-on-primary'
                      : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                  }`}
                >
                  +{mins}m
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
            <input
              type="text"
              aria-label={
                logActivityType === 'EXERCISE'
                  ? 'Subject or exercise studied'
                  : 'Topic studied'
              }
              value={logLabel}
              onChange={(e) => setLogLabel(e.target.value)}
              maxLength={120}
              required
              placeholder={
                logActivityType === 'EXERCISE'
                  ? 'Subject or exercise (e.g., Mathématiques — Suites Numériques)'
                  : 'Topic studied (e.g., Fonctions Exponentielles, Sujet BAC 2024)'
              }
              className="sm:col-span-7 px-3 py-2 rounded-lg bg-surface-container-low text-xs text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
            <div className="sm:col-span-2 flex items-center gap-1.5">
              <input
                type="number"
                min={1}
                max={240}
                value={logMinutes}
                onChange={(e) => setLogMinutes(Math.max(1, Math.min(240, Number(e.target.value) || 1)))}
                aria-label="Session duration in minutes"
                className="w-full px-3 py-2 rounded-lg bg-surface-container-low text-xs font-code-formula tabular-nums font-bold text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <span className="text-xs text-on-surface-variant shrink-0">min</span>
            </div>
            <button
              type="submit"
              disabled={savingSession}
              className="sm:col-span-3 py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap"
            >
              {savingSession ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>Add to Today</span>
            </button>
          </div>
        </form>
      )}


      {actionError && (
        <p role="alert" className="text-xs font-medium text-error">
          {actionError}
        </p>
      )}

      {/* Breakdown & Recent Activity Strip */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1 border-t border-outline-variant/25 text-xs text-on-surface-variant">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-primary-container shrink-0" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'التمارين' : uiLang === 'fr' ? 'Exercices' : 'Exercises'}</span>
            <strong className="font-code-formula tabular-nums text-on-surface">
              {snapshot.breakdown.exercisesMinutes}m
            </strong>
            <span className="font-code-formula tabular-nums">
              ({snapshot.breakdown.exercisesCount})
            </span>
          </span>

          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-secondary shrink-0" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'الدروس' : uiLang === 'fr' ? 'Leçons' : 'Lessons'}</span>
            <strong className="font-code-formula tabular-nums text-on-surface">
              {snapshot.breakdown.lessonsMinutes}m
            </strong>
            <span className="font-code-formula tabular-nums">
              ({snapshot.breakdown.lessonsCount})
            </span>
          </span>

          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-tertiary-fixed-dim shrink-0" aria-hidden="true" />
            <span>{uiLang === 'ar' ? 'جلسات الدراسة' : uiLang === 'fr' ? 'Sessions d\'Étude' : 'Study Sessions'}</span>
            <strong className="font-code-formula tabular-nums text-on-surface">
              {snapshot.breakdown.sessionsMinutes}m
            </strong>
            <span className="font-code-formula tabular-nums">
              ({snapshot.breakdown.sessionsCount})
            </span>
          </span>
        </div>

        {snapshot.recentSessionsToday.length > 0 ? (
          <div className="text-[11px] text-on-surface-variant truncate max-w-full sm:max-w-[340px]">
            {uiLang === 'ar' ? 'آخر نشاط:' : uiLang === 'fr' ? 'Dernier:' : 'Latest:'}{' '}
            <strong className="text-on-surface font-medium">
              {snapshot.recentSessionsToday[0].label}
            </strong>{' '}
            <span className="font-code-formula tabular-nums text-secondary font-semibold">
              +{snapshot.recentSessionsToday[0].minutes}m
            </span>{' '}
            <span className="font-code-formula tabular-nums">
              ({formatActivityTime(snapshot.recentSessionsToday[0].completedAt)})
            </span>
          </div>
        ) : (
          <span className="text-[11px] text-on-surface-variant">
            {uiLang === 'ar'
              ? 'حدد مهمة أدناه أو أكمل تمريناً لتحديث شريط التقدم اليومي مباشرة.'
              : uiLang === 'fr'
                ? 'Cochez une tâche ci-dessous ou complétez un exercice pour mettre à jour la barre.'
                : 'Check off a task below or finish an exercise to update today\'s progress bar live.'}
          </span>
        )}
      </div>

      {/* Persistent Today's Study Tasks Checklist */}
      <div className="flex flex-col gap-3 pt-2 border-t border-outline-variant/25">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <ListChecks className="w-4 h-4 text-primary shrink-0" />
            <span className="font-bold text-on-surface">
              {uiLang === 'ar' ? 'مهام اليوم الدراسية' : uiLang === 'fr' ? 'Tâches d\'Étude du Jour' : 'Today\'s Study Tasks'}
            </span>
            <span aria-hidden="true" className="text-on-surface-variant">
              ·
            </span>
            <span className="font-code-formula tabular-nums font-semibold text-secondary">
              {tasksCompletedCount}/{tasksTotalCount} {uiLang === 'ar' ? 'مكتملة' : uiLang === 'fr' ? 'réalisées' : 'completed'}
            </span>
          </div>

          <button
            type="button"
            onClick={() => setShowAddTask((open) => !open)}
            aria-expanded={showAddTask}
            className={`py-1.5 px-3 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              showAddTask
                ? 'bg-primary text-on-primary'
                : 'bg-surface-container-lowest text-on-surface hover:bg-surface-container'
            }`}
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{uiLang === 'ar' ? 'إضافة مهمة' : uiLang === 'fr' ? 'Ajouter Tâche' : 'Add Task'}</span>
          </button>
        </div>

        {showAddTask && (
          <form
            onSubmit={handleCreateTask}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setShowAddTask(false);
                setNewTaskTitle('');
              }
            }}
            className="p-3.5 rounded-xl bg-surface-container-lowest grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center shadow-xs"
          >
            <input
              type="text"
              aria-label="New study task title"
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
              maxLength={140}
              required
              placeholder={
                uiLang === 'ar'
                  ? 'مهمة جديدة (مثال: حل التمرين 3 بكالوريا فيزياء 2024)'
                  : uiLang === 'fr'
                    ? 'Nouvelle tâche (ex: Résoudre Exercice 3 BAC Physique 2024)'
                    : 'New study task (e.g., Résoudre Exercice 3 BAC Physique 2024)'
              }
              className="sm:col-span-5 px-3 py-2 rounded-lg bg-surface-container-low text-xs text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
            <select
              value={newTaskCategory}
              onChange={(e) => setNewTaskCategory(e.target.value as DailyStudyTaskCategory)}
              aria-label="Study task category"
              className="sm:col-span-2 px-2.5 py-2 rounded-lg bg-surface-container-low text-xs font-medium text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <option value="EXERCISE">{uiLang === 'ar' ? 'تمرين' : uiLang === 'fr' ? 'Exercice' : 'Exercise'}</option>
              <option value="LESSON">{uiLang === 'ar' ? 'درس' : uiLang === 'fr' ? 'Leçon' : 'Lesson'}</option>
              <option value="EXAM_REVIEW">{uiLang === 'ar' ? 'مراجعة إختبار' : uiLang === 'fr' ? 'Révision Épreuve' : 'Exam Review'}</option>
              <option value="STUDY_SESSION">{uiLang === 'ar' ? 'جلسة دراسة' : uiLang === 'fr' ? 'Session d\'Étude' : 'Study Session'}</option>
            </select>
            <div className="sm:col-span-2 flex items-center gap-1.5">
              <input
                type="number"
                min={5}
                max={180}
                value={newTaskMinutes}
                onChange={(e) =>
                  setNewTaskMinutes(Math.max(5, Math.min(180, Number(e.target.value) || 5)))
                }
                aria-label="Estimated minutes"
                className="w-full px-2.5 py-2 rounded-lg bg-surface-container-low text-xs font-code-formula tabular-nums font-bold text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
              <span className="text-xs text-on-surface-variant shrink-0">{uiLang === 'ar' ? 'د' : 'min'}</span>
            </div>
            <div className="sm:col-span-3 flex items-center gap-1.5">
              <button
                type="submit"
                disabled={addingTask}
                className="flex-1 py-2 px-2.5 rounded-lg bg-primary text-on-primary text-xs font-semibold hover:bg-primary/90 transition-colors flex items-center justify-center gap-1 cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                {addingTask ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Check className="w-3.5 h-3.5" />
                )}
                <span>{uiLang === 'ar' ? 'إضافة' : uiLang === 'fr' ? 'Ajouter' : 'Add'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setShowAddTask(false);
                  setNewTaskTitle('');
                }}
                title="Cancel adding task (Esc)"
                aria-label="Cancel adding task"
                className="py-2 px-2.5 rounded-lg bg-surface-container-high text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface text-xs font-semibold transition-colors flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                <span>{uiLang === 'ar' ? 'إلغاء' : uiLang === 'fr' ? 'Annuler' : 'Cancel'}</span>
              </button>
            </div>
          </form>
        )}

        {tasksToday.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {tasksToday.map((task) => {
              const isBusy = togglingTaskId === task.id || deletingTaskId === task.id;
              const categoryMeta =
                task.category === 'EXERCISE'
                  ? { label: 'Exercise', swatch: 'bg-primary-container' }
                  : task.category === 'LESSON'
                    ? { label: 'Lesson', swatch: 'bg-secondary' }
                    : task.category === 'EXAM_REVIEW'
                      ? { label: 'Exam Review', swatch: 'bg-tertiary-fixed-dim' }
                      : { label: 'Study Session', swatch: 'bg-tertiary-fixed-dim' };

              return (
                <div
                  key={task.id}
                  className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl transition-colors ${
                    task.isCompleted
                      ? 'bg-secondary-container/25'
                      : 'bg-surface-container-lowest hover:bg-surface-container-lowest/90'
                  }`}
                >
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={task.isCompleted}
                    disabled={isBusy}
                    onClick={() => handleToggleTask(task)}
                    className="flex items-center gap-3 flex-1 min-w-0 text-start cursor-pointer disabled:opacity-60 py-1"
                  >
                    <span
                      className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 transition-colors ${
                        task.isCompleted
                          ? 'bg-secondary text-on-secondary'
                          : 'border border-outline-variant bg-surface-container-low text-transparent'
                      }`}
                    >
                      {togglingTaskId === task.id ? (
                        <Loader2 className="w-3 h-3 animate-spin text-primary" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                    </span>

                    <div className="flex flex-col min-w-0">
                      <span
                        className={`text-xs leading-snug truncate ${
                          task.isCompleted
                            ? 'line-through text-on-surface-variant'
                            : 'text-on-surface font-medium'
                        }`}
                      >
                        {task.title}
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] text-on-surface-variant">
                        <span
                          aria-hidden="true"
                          className={`w-2 h-2 rounded-xs ${categoryMeta.swatch} shrink-0`}
                        />
                        <span>{categoryMeta.label}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-code-formula tabular-nums font-semibold text-on-surface">
                          +{task.estimatedMinutes}m
                        </span>
                      </span>
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleDeleteTask(task.id)}
                    aria-label={`Remove task "${task.title}"`}
                    className="p-2 rounded-lg text-on-surface-variant hover:text-error hover:bg-error-container/30 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
                  >
                    {deletingTaskId === task.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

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
    </div>
  );
};
