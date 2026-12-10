import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Flame,
  Lightbulb,
  Play,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import type { DailyStudyGoalSnapshot } from './DailyStudyGoalBar';
import type { PageId, StudentProfile, UiLang } from '../types';

export type AssistantPaceStatus = 'BEHIND' | 'SLIGHTLY_BEHIND' | 'ON_TRACK' | 'GOAL_MET';

export interface ProactiveMicroTip {
  id: string;
  tag: string;
  title: string;
  message: string;
  impactLabel: string;
  actionLabel: string;
  actionKind: 'practice' | 'timer' | 'tutor' | 'learning' | 'simulator';
  tutorPrompt?: string;
  tutorSubject?: string;
  icon: 'target' | 'brain' | 'flame' | 'book' | 'clock' | 'sparkles';
}

interface ProactiveStudyAssistantProps {
  snapshot: DailyStudyGoalSnapshot;
  profile: StudentProfile;
  streakDays: number;
  subjectMastery?: {
    subjectId: number;
    name: string;
    arabicName: string;
    coefficient: number;
    masteryPercent: number;
  }[];
  recommendedLessons?: {
    courseId: number;
    title: string;
    subjectName: string;
    coefficient: number;
    nextLessonTitle: string;
    progressPercent: number;
  }[];
  loading?: boolean;
  uiLang?: UiLang;
  onNavigate: (page: PageId) => void;
  onStartQuickSession: () => void;
  onStartSimulator: () => void;
  onAskTutorTopic: (prompt: string, subject: string) => void;
}

export interface PaceAnalysis {
  status: AssistantPaceStatus;
  statusLabel: string;
  arabicStatus: string;
  actualPercent: number;
  expectedPercent: number;
  deficitPercent: number;
  headline: string;
  tips: ProactiveMicroTip[];
}

function getExpectedDayPacePercent(now: Date): number {
  const hourFloat = now.getHours() + now.getMinutes() / 60;
  if (hourFloat < 9) return 10;
  if (hourFloat < 12) return 25;
  if (hourFloat < 15) return 45;
  if (hourFloat < 18) return 65;
  if (hourFloat < 21) return 82;
  return 92;
}

export function buildProactiveStudyAnalysis(params: {
  snapshot: DailyStudyGoalSnapshot;
  profile: StudentProfile;
  streakDays: number;
  subjectMastery?: ProactiveStudyAssistantProps['subjectMastery'];
  recommendedLessons?: ProactiveStudyAssistantProps['recommendedLessons'];
  now: Date;
  uiLang?: UiLang;
}): PaceAnalysis {
  const { snapshot, profile, streakDays, subjectMastery = [], recommendedLessons = [], now, uiLang = 'ar' } = params;
  const isExerciseMode = (snapshot.goalType ?? 'TIME') === 'EXERCISES';
  const target = isExerciseMode
    ? Math.max(1, snapshot.dailyGoalExercises || 5)
    : Math.max(15, snapshot.dailyGoalMinutes || 90);
  const completed = isExerciseMode
    ? snapshot.completedExercisesToday ?? snapshot.breakdown.exercisesCount
    : snapshot.loggedMinutesToday;
  const remaining = Math.max(
    0,
    isExerciseMode ? target - completed : Math.ceil(target - completed)
  );
  const actualPercent = Math.min(100, Math.round((completed / target) * 100));
  const expectedPercent = getExpectedDayPacePercent(now);
  const deficitPercent = Math.max(0, expectedPercent - actualPercent);

  const pendingTasks = (snapshot.tasksToday ?? []).filter((t) => !t.isCompleted);
  const nextPendingExerciseTask = pendingTasks.find((t) => t.category === 'EXERCISE');
  const nextPendingTask = nextPendingExerciseTask ?? pendingTasks[0] ?? null;

  const prioritySubject = [...subjectMastery].sort((a, b) => {
    const scoreA = (100 - a.masteryPercent) * Math.max(1, a.coefficient);
    const scoreB = (100 - b.masteryPercent) * Math.max(1, b.coefficient);
    return scoreB - scoreA;
  })[0];

  const topLesson = recommendedLessons[0];
  const focusSubjectName = prioritySubject?.name || topLesson?.subjectName || 'Mathématiques';
  const focusCoeff = prioritySubject?.coefficient ?? topLesson?.coefficient ?? 5;

  const tips: ProactiveMicroTip[] = [];

  if (snapshot.goalReached || remaining <= 0 || actualPercent >= 100) {
    tips.push({
      id: 'goal-met-bonus',
      tag: 'Bonus Mastery',
      title: 'Lock in today’s momentum with 1 timed mock drill',
      message: `You already hit 100% of today’s target. Tackling one extra ${focusSubjectName} exercise (Coeff ${focusCoeff}) builds buffer toward your ${profile.targetGrade.toFixed(1)}/20 objective.`,
      impactLabel: '+Bonus mastery',
      actionLabel: 'Open Practice Center',
      actionKind: 'practice',
      icon: 'sparkles',
    });

    if (topLesson) {
      tips.push({
        id: 'goal-met-lesson',
        tag: 'Next Curriculum Step',
        title: `Preview "${topLesson.nextLessonTitle}"`,
        message: `Ask FAHAMNI AI for a 5-minute summary of ${topLesson.title} before tomorrow’s study block starts.`,
        impactLabel: `${topLesson.progressPercent}% course progress`,
        actionLabel: 'Study with AI',
        actionKind: 'tutor',
        tutorPrompt: `Donne-moi un résumé rapide et une formule clé pour "${topLesson.nextLessonTitle}" (${topLesson.subjectName}) avec un mini-exercice.`,
        tutorSubject: topLesson.subjectName,
        icon: 'book',
      });
    }

    return {
      status: 'GOAL_MET',
      statusLabel: 'Daily Goal Completed',
      arabicStatus: 'هدف اليوم مكتمل',
      actualPercent: 100,
      expectedPercent,
      deficitPercent: 0,
      headline: isExerciseMode
        ? `All ${target} daily exercises completed — great consistency today.`
        : `All ${target}m of today’s study goal completed — strong discipline today.`,
      tips,
    };
  }

  // Determine pace status
  const isFallingBehind = deficitPercent >= 25 || (now.getHours() >= 18 && actualPercent < 60);
  const isSlightlyBehind = !isFallingBehind && deficitPercent >= 10;

  if (isExerciseMode) {
    if (remaining === 1) {
      tips.push({
        id: 'one-mcq-away',
        tag: 'Quick Win',
        title: 'Try solving one more MCQ to hit your goal!',
        message: `You have ${completed}/${target} exercises done today. A single quick ${focusSubjectName} MCQ in Practice Center completes 100% of your daily target.`,
        impactLabel: '1 exercise to 100%',
        actionLabel: 'Solve 1 MCQ Now',
        actionKind: 'practice',
        icon: 'brain',
      });
    } else if (remaining <= 3) {
      tips.push({
        id: 'few-mcqs-left',
        tag: 'Closing the Gap',
        title: `Complete ${remaining} quick MCQs to finish today’s target`,
        message: `Focus on ${focusSubjectName} (Coeff ${focusCoeff}) drills — each graded question raises your progress bar by ${Math.round(100 / target)}% immediately.`,
        impactLabel: `${remaining} exercises left`,
        actionLabel: 'Start Exercise Drill',
        actionKind: 'practice',
        icon: 'brain',
      });
    } else {
      tips.push({
        id: 'sprint-first-exercise',
        tag: 'Momentum Reset',
        title: 'Knock out 1 short MCQ right now to break inertia',
        message: `You still have ${remaining} exercises remaining today. Start with one 3-minute ${focusSubjectName} question instead of tackling the whole set at once.`,
        impactLabel: `+${Math.round(100 / target)}% per MCQ`,
        actionLabel: 'Solve First MCQ',
        actionKind: 'practice',
        icon: 'target',
      });
    }
  } else {
    if (remaining <= 15) {
      tips.push({
        id: 'final-minutes-sprint',
        tag: 'Quick Finish',
        title: `Just ${remaining}m left — solve 1–2 MCQs to reach 100%!`,
        message: `A quick ${remaining}-minute drill in ${focusSubjectName} or checking off one pending task will immediately close your remaining goal.`,
        impactLabel: `${remaining}m to 100%`,
        actionLabel: 'Solve Quick MCQ',
        actionKind: 'practice',
        icon: 'target',
      });
    } else if (remaining <= 35) {
      tips.push({
        id: 'focused-pomodoro-block',
        tag: '20-Min Focus Sprint',
        title: `Start a ${Math.min(25, remaining)}m study timer to catch up fast`,
        message: `You are ${remaining}m short of your ${target}m target. One focused timer block on ${focusSubjectName} gets you nearly all the way there.`,
        impactLabel: `Covers ${Math.min(100, Math.round((Math.min(25, remaining) / remaining) * 100))}% of gap`,
        actionLabel: 'Start Timer Session',
        actionKind: 'timer',
        icon: 'clock',
      });
    } else {
      tips.push({
        id: 'chunk-large-deficit',
        tag: 'Step-by-Step Catch-Up',
        title: `Try a 15m ${focusSubjectName} sprint + 1 MCQ drill`,
        message: `With ${remaining}m remaining today, splitting into one 15m session and one graded practice exercise keeps you moving without overwhelm.`,
        impactLabel: `${remaining}m remaining`,
        actionLabel: 'Start 15m Timer',
        actionKind: 'timer',
        icon: 'clock',
      });
    }
  }

  if (nextPendingTask) {
    tips.push({
      id: `pending-task-${nextPendingTask.id}`,
      tag: 'From Your Checklist',
      title: `Complete "${nextPendingTask.title}"`,
      message: `This planned task is waiting in Today’s Study Tasks and automatically adds +${nextPendingTask.estimatedMinutes}m toward your progress bar when checked off.`,
      impactLabel: `+${nextPendingTask.estimatedMinutes}m ready`,
      actionLabel: 'Launch Focus Timer',
      actionKind: 'timer',
      icon: 'target',
    });
  }

  if (prioritySubject && prioritySubject.masteryPercent < 75) {
    tips.push({
      id: `weak-subject-${prioritySubject.subjectId}`,
      tag: 'High-Coefficient Focus',
      title: `Boost ${prioritySubject.name} (${prioritySubject.masteryPercent}% mastery)`,
      message: `Since ${prioritySubject.name} carries Coefficient ${prioritySubject.coefficient}, asking FAHAMNI AI for a 10-minute guided problem counts toward today’s goal and lifts your exam readiness.`,
      impactLabel: `Coeff ${prioritySubject.coefficient}`,
      actionLabel: 'Ask AI Tutor',
      actionKind: 'tutor',
      tutorPrompt: `Je suis en retard sur mon objectif aujourd'hui. Donne-moi un exercice court et corrigé étape par étape en ${prioritySubject.name} pour réviser l'essentiel rapidement.`,
      tutorSubject: prioritySubject.name,
      icon: 'sparkles',
    });
  } else if (topLesson) {
    tips.push({
      id: `lesson-tip-${topLesson.courseId}`,
      tag: 'Guided Lesson',
      title: `Review "${topLesson.nextLessonTitle}" with AI`,
      message: `Completing one short lesson section in ${topLesson.subjectName} pushes both your daily progress bar and your ${topLesson.title} roadmap forward.`,
      impactLabel: `${topLesson.progressPercent}% done`,
      actionLabel: 'Study Lesson Now',
      actionKind: 'tutor',
      tutorPrompt: `Explique-moi rapidement la leçon "${topLesson.nextLessonTitle}" du cours "${topLesson.title}" avec 2 points clés et un mini-quiz.`,
      tutorSubject: topLesson.subjectName,
      icon: 'book',
    });
  }

  if (streakDays >= 2) {
    tips.push({
      id: 'streak-guard',
      tag: 'Streak Protection',
      title: `Protect your ${streakDays}-day study streak today`,
      message: `Reaching today’s daily goal before midnight keeps your ${streakDays}-day streak intact and moves you closer to your next badge milestone.`,
      impactLabel: `${streakDays}d streak active`,
      actionLabel: 'Go to Practice Center',
      actionKind: 'practice',
      icon: 'flame',
    });
  }

  const status: AssistantPaceStatus = isFallingBehind
    ? 'BEHIND'
    : isSlightlyBehind
      ? 'SLIGHTLY_BEHIND'
      : 'ON_TRACK';

  const statusLabel =
    status === 'BEHIND'
      ? 'Behind Daily Pace'
      : status === 'SLIGHTLY_BEHIND'
        ? 'Needs a Quick Push'
        : 'On Pace';

  const arabicStatus =
    status === 'BEHIND'
      ? 'تدارك الهدف اليومي'
      : status === 'SLIGHTLY_BEHIND'
        ? 'دفعة سريعة للإنجاز'
        : 'تقدم متوازن';

  const headline =
    status === 'BEHIND'
      ? (uiLang === 'ar'
          ? `أنت متأخر بنسبة ${deficitPercent}% عن معدل الإنجاز المتوقع عند الساعة ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — خطوة بسيطة تعيدك للمسار.`
          : uiLang === 'fr'
            ? `Vous êtes en retard de ${deficitPercent}% sur le rythme habituel de ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`
            : `You’re ${deficitPercent}% behind typical ${now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} pace — a small step gets you back on track.`)
      : status === 'SLIGHTLY_BEHIND'
        ? (uiLang === 'ar'
            ? `أقل بقليل من المعدل المستهدف (${actualPercent}% مقابل ${expectedPercent}%). مهمة واحدة مركزة تغلق الفجوة.`
            : uiLang === 'fr'
              ? `Légèrement en dessous du rythme (${actualPercent}% vs ${expectedPercent}%). Une micro-tâche comble le retard.`
              : `Just slightly below midday/evening pace (${actualPercent}% vs ${expectedPercent}% target). One focused micro-task closes the gap.`)
        : (uiLang === 'ar'
            ? `تقدم ممتاز ومتوازن بنسبة ${actualPercent}% من هدفك اليومي — حافظ على هذا النسق.`
            : uiLang === 'fr'
              ? `Progression constante à ${actualPercent}% de votre objectif quotidien — continuez sur ce rythme.`
              : `Steady progress at ${actualPercent}% of your daily goal — keep the rhythm going.`);

  return {
    status,
    statusLabel,
    arabicStatus,
    actualPercent,
    expectedPercent,
    deficitPercent,
    headline,
    tips,
  };
}

function renderTipIcon(icon: ProactiveMicroTip['icon']) {
  switch (icon) {
    case 'brain':
      return <Brain className="w-4 h-4 text-primary shrink-0" />;
    case 'flame':
      return <Flame className="w-4 h-4 text-tertiary-container shrink-0" />;
    case 'book':
      return <BookOpen className="w-4 h-4 text-secondary shrink-0" />;
    case 'clock':
      return <Clock className="w-4 h-4 text-primary shrink-0" />;
    case 'sparkles':
      return <Sparkles className="w-4 h-4 text-primary shrink-0" />;
    case 'target':
    default:
      return <Target className="w-4 h-4 text-primary shrink-0" />;
  }
}

export const ProactiveStudyAssistant: React.FC<ProactiveStudyAssistantProps> = ({
  snapshot,
  profile,
  streakDays,
  subjectMastery,
  recommendedLessons,
  loading = false,
  uiLang = 'ar',
  onNavigate,
  onStartQuickSession,
  onStartSimulator,
  onAskTutorTopic,
}) => {
  const [now, setNow] = useState<Date>(() => new Date());
  const [tipIndex, setTipIndex] = useState(0);

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const analysis = useMemo(
    () =>
      buildProactiveStudyAnalysis({
        snapshot,
        profile,
        streakDays,
        subjectMastery,
        recommendedLessons,
        now,
        uiLang,
      }),
    [snapshot, profile, streakDays, subjectMastery, recommendedLessons, now, uiLang]
  );

  useEffect(() => {
    setTipIndex(0);
  }, [analysis.status, snapshot.goalType, snapshot.progressPercent]);

  const activeTip = analysis.tips[tipIndex % Math.max(1, analysis.tips.length)];
  const totalTips = analysis.tips.length;

  const handleRunTipAction = (tip: ProactiveMicroTip) => {
    switch (tip.actionKind) {
      case 'practice':
        onNavigate('practice-center');
        break;
      case 'timer':
        onStartQuickSession();
        break;
      case 'tutor':
        if (tip.tutorPrompt) {
          onAskTutorTopic(tip.tutorPrompt, tip.tutorSubject || 'Mathématiques');
        } else {
          onNavigate('ai-tutor');
        }
        break;
      case 'learning':
        onNavigate('my-learning');
        break;
      case 'simulator':
        onStartSimulator();
        break;
    }
  };

  const statusMeta =
    analysis.status === 'GOAL_MET'
      ? {
          icon: <CheckCircle2 className="w-4 h-4 text-secondary shrink-0" />,
          textClass: 'text-secondary',
          surfaceClass: 'bg-secondary-container/20 border-secondary/30',
        }
      : analysis.status === 'BEHIND'
        ? {
            icon: <AlertTriangle className="w-4 h-4 text-on-tertiary-fixed-variant shrink-0" />,
            textClass: 'text-on-tertiary-fixed-variant',
            surfaceClass: 'bg-tertiary-fixed/25 border-tertiary-fixed-dim/55',
          }
        : analysis.status === 'SLIGHTLY_BEHIND'
          ? {
              icon: <Lightbulb className="w-4 h-4 text-primary shrink-0" />,
              textClass: 'text-primary',
              surfaceClass: 'bg-primary-fixed/30 border-primary/25',
            }
          : {
              icon: <TrendingUp className="w-4 h-4 text-primary shrink-0" />,
              textClass: 'text-primary',
              surfaceClass: 'bg-surface-container-low/80 border-outline-variant/40',
            };

  return (
    <section
      aria-label="Proactive Study Assistant"
      className={`rounded-xl border p-4 sm:p-5 flex flex-col gap-3.5 relative z-10 transition-colors ${statusMeta.surfaceClass}`}
    >
      {/* Top Diagnostic Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
        <div className="flex flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {statusMeta.icon}
            <h3 className="text-sm font-bold text-on-surface">
              {uiLang === 'ar' ? 'مساعد الدراسة الذكي' : uiLang === 'fr' ? 'Assistant d\'Études Proactif' : 'Proactive Study Assistant'}
            </h3>
            <span aria-hidden="true" className="text-on-surface-variant">
              ·
            </span>
            <span className={`font-semibold ${statusMeta.textClass}`}>
              {uiLang === 'ar' ? analysis.arabicStatus : uiLang === 'fr' ? (analysis.status === 'BEHIND' ? 'Rattrapage d\'Objectif' : analysis.status === 'SLIGHTLY_BEHIND' ? 'Poussée d\'Énergie' : 'Rythme Équilibré') : analysis.statusLabel}
            </span>
          </div>
          <p className="text-xs text-on-surface-variant leading-relaxed">
            {loading ? 'Analyzing your daily goal pace and study tasks...' : analysis.headline}
          </p>
        </div>

        {/* Tip Switcher Controls */}
        {totalTips > 1 && (
          <div className="flex items-center gap-1.5 self-start md:self-center shrink-0">
            <span className="text-[11px] font-code-formula tabular-nums text-on-surface-variant me-1">
              Tip {(tipIndex % totalTips) + 1}/{totalTips}
            </span>
            <button
              type="button"
              onClick={() => setTipIndex((prev) => (prev - 1 + totalTips) % totalTips)}
              aria-label="Previous study micro-tip"
              className="p-1.5 rounded-lg bg-surface-container-lowest text-on-surface hover:bg-surface-container transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-3.5 h-3.5 rtl:rotate-180" />
            </button>
            <button
              type="button"
              onClick={() => setTipIndex((prev) => (prev + 1) % totalTips)}
              aria-label="Next study micro-tip"
              className="p-1.5 rounded-lg bg-surface-container-lowest text-on-surface hover:bg-surface-container transition-colors cursor-pointer"
            >
              <ChevronRight className="w-3.5 h-3.5 rtl:rotate-180" />
            </button>
          </div>
        )}
      </div>

      {/* Active Actionable Micro-Tip Row */}
      {activeTip && (
        <div className="rounded-xl bg-surface-container-lowest p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-xs">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-surface-container-low flex items-center justify-center shrink-0 mt-0.5">
              {renderTipIcon(activeTip.icon)}
            </div>
            <div className="flex flex-col gap-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-on-surface-variant">
                <span className="font-semibold text-primary">{activeTip.tag}</span>
                <span aria-hidden="true">·</span>
                <span className="font-code-formula tabular-nums font-semibold text-secondary">
                  {activeTip.impactLabel}
                </span>
              </div>
              <p className="text-xs sm:text-sm font-bold text-on-surface leading-snug">
                {activeTip.title}
              </p>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                {activeTip.message}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => handleRunTipAction(activeTip)}
            className="py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors inline-flex items-center justify-center gap-1.5 shadow-xs cursor-pointer whitespace-nowrap shrink-0 self-start sm:self-center"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>{activeTip.actionLabel}</span>
            <ArrowRight className="w-3.5 h-3.5 rtl:rotate-180" />
          </button>
        </div>
      )}
    </section>
  );
};
