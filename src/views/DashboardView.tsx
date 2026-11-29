import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  Bot,
  Calendar,
  ChevronRight,
  Eye,
  FileText,
  Flame,
  FolderOpen,
  FunctionSquare,
  Hourglass,
  Landmark,
  Lightbulb,
  Loader2,
  Play,
  PlayCircle,
  RefreshCw,
  Route,
  SearchCheck,
  Sparkles,
  Terminal,
  Verified,
  Zap,
  Brain,
} from 'lucide-react';
import { PageId, StudentProfile } from '../types';
import { MathText } from '../components/MathText';
import { apiFetch } from '../lib/api';

interface DashboardViewProps {
  profile: StudentProfile;
  onNavigate: (page: PageId) => void;
  onOpenExam: (paperId: string, initialMode?: 'split' | 'pdf' | 'ai') => void;
  onAskTutorTopic: (prompt: string, subject: string) => void;
  onOpenUpgrade: () => void;
  onStartSimulator: () => void;
}

interface DashboardPayload {
  stats: {
    studyStreakDays: number;
    dailyGoalMinutes: number;
    studyMinutesLogged: number;
    examsPublishedTotal: number;
    examsViewedCount: number;
    examsMasteredCount: number;
    favoritesCount: number;
    aiConversationsCount: number;
    quizAttemptsCount: number;
    avgAccuracyPercent: number;
  };
  recommendedLessons: {
    courseId: number;
    slug: string;
    title: string;
    arabicTitle: string;
    description: string;
    subjectName: string;
    coefficient: number;
    estimatedMinutes: number;
    lessonsCount: number;
    completedCount: number;
    progressPercent: number;
    nextLessonTitle: string;
    sampleFormula: string;
  }[];
  recentlyViewedExams: {
    id: number;
    slug: string;
    title: string;
    program: string;
    year: number;
    subjectName: string;
    status: string;
    masteryPercent: number;
    isHistory: boolean;
  }[];
  subjectMastery: {
    subjectId: number;
    name: string;
    arabicName: string;
    coefficient: number;
    masteryPercent: number;
    colorToken: string;
  }[];
  upcomingExams: {
    title: string;
    dateLabel: string;
    daysLeft: number;
    badge: string;
  }[];
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  profile,
  onNavigate,
  onOpenExam,
  onAskTutorTopic,
  onOpenUpgrade,
  onStartSimulator,
}) => {
  const [data, setData] = useState<DashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/dashboard');
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || 'Unable to load dashboard telemetry.');
      }
      setData(json as DashboardPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  const firstName = profile.fullName.split(' ')[0] || 'Student';
  const arabicFirst = profile.arabicName ? profile.arabicName.split(' ')[0] : firstName;
  const levelLabel = profile.educationLevel || 'BAC';
  const dailyGoal = data?.stats.dailyGoalMinutes ?? profile.dailyGoalMinutes ?? 90;
  const loggedMinutes = data?.stats.studyMinutesLogged ?? 0;
  const goalPct = Math.min(100, Math.round((loggedMinutes / Math.max(1, dailyGoal)) * 100));
  const remainingMins = Math.max(0, dailyGoal - loggedMinutes);
  const nextMilestone = data?.upcomingExams[0] ?? {
    title: 'Baccalauréat Officiel (ONEC)',
    dateLabel: 'Juin 2026',
    daysLeft: 84,
    badge: levelLabel,
  };

  return (
    <div className="px-6 lg:px-12 py-8 flex flex-col gap-8 max-w-[1520px] mx-auto w-full">
      {error && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-error-container text-on-error-container text-xs font-medium flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={fetchDashboard}
            className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-bold flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* TOP SECTION: Welcome Banner & Diagnostic Metrics */}
      <section className="relative overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm p-6 lg:p-8 flex flex-col gap-6">
        <div className="absolute -end-24 -top-24 w-96 h-96 rounded-full bg-surface-container-high/40 blur-3xl pointer-events-none" />
        <div className="absolute end-1/3 -bottom-20 w-72 h-72 rounded-full bg-secondary-container/30 blur-2xl pointer-events-none" />

        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-6 relative z-10">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-on-surface-variant">
              <span className="font-bold text-primary uppercase tracking-wider">
                {levelLabel} · {profile.academicYear || '3AS'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-on-surface">
                <Landmark className="w-3.5 h-3.5 text-primary" />
                {profile.branch} · {profile.lycee.split('(')[0].trim()}
              </span>
              {profile.matricule && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-code-formula text-secondary font-bold">
                    {profile.matricule}
                  </span>
                </>
              )}
            </div>

            <h1 className="font-display-heading text-2xl sm:text-3xl font-bold text-on-surface tracking-tight mt-1 text-balance">
              <span className="font-arabic text-primary font-bold">مرحباً {arabicFirst}!</span>{' '}
              Bonjour {firstName} — Ready to reach {profile.targetGrade.toFixed(1)}/20?
            </h1>
            <p className="text-sm sm:text-[15px] text-on-surface-variant max-w-3xl leading-relaxed">
              Your AI-only academic studio is synced with your{' '}
              <strong className="text-on-surface font-semibold">{profile.branch}</strong> curriculum in{' '}
              <strong className="text-on-surface font-semibold">{profile.wilaya}</strong>. Study directly with Gemini AI, official exam papers, and adaptive drills.
            </p>
          </div>

          <div className="flex items-center gap-4 shrink-0 bg-surface-container-low px-5 py-4 rounded-xl shadow-inner">
            <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-primary-container text-on-primary shrink-0">
              <Hourglass className="w-6 h-6" />
            </div>
            <div className="flex flex-col">
              <span className="text-[11px] text-on-surface-variant uppercase tracking-wider font-semibold">
                {nextMilestone.title}
              </span>
              <div className="flex items-baseline gap-1.5">
                <span className="font-code-formula text-2xl font-bold text-primary">
                  {nextMilestone.daysLeft}
                </span>
                <span className="text-sm font-medium text-on-surface">Days Left</span>
                <span className="text-xs text-on-surface-variant">/ {nextMilestone.dateLabel}</span>
              </div>
              <span className="text-[11px] text-secondary font-semibold">
                Algerian Official Calendar · {nextMilestone.badge}
              </span>
            </div>
          </div>
        </div>

        {/* Live PostgreSQL Metrics Bar */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 relative z-10">
          <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low/70">
            <div className="flex items-center justify-center w-12 h-12 rounded-full bg-tertiary-fixed text-on-tertiary-fixed shadow-xs shrink-0">
              <Flame className="w-6 h-6 fill-current" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-on-surface font-code-formula">
                  {data?.stats.studyStreakDays ?? profile.studyStreakDays ?? 1} Days Streak
                </span>
              </div>
              <span className="text-xs text-on-surface-variant">
                {profile.wilaya} · Target {profile.targetGrade}/20
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between p-4 rounded-xl bg-surface-container-low/70">
            <div className="flex items-center gap-3.5">
              <div className="relative w-12 h-12 flex items-center justify-center shrink-0">
                <svg className="w-12 h-12 -rotate-90" viewBox="0 0 36 36">
                  <path
                    className="text-surface-container-highest"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3.5"
                  />
                  <path
                    className="text-primary-container"
                    d="M18 2.0845 a 15.9155 15.9155 0 0 1 0 31.831 a 15.9155 15.9155 0 0 1 0 -31.831"
                    fill="none"
                    stroke="currentColor"
                    strokeDasharray={`${goalPct}, 100`}
                    strokeLinecap="round"
                    strokeWidth="3.5"
                  />
                </svg>
                <span className="absolute font-code-formula text-[11px] font-bold text-primary">
                  {goalPct}%
                </span>
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-on-surface-variant uppercase font-semibold">
                  Daily Learning Goal
                </span>
                <span className="text-base font-bold text-on-surface font-code-formula">
                  {loggedMinutes}m{' '}
                  <span className="text-xs text-on-surface-variant font-normal">/ {dailyGoal}m</span>
                </span>
              </div>
            </div>
            <span className="text-xs text-secondary font-semibold whitespace-nowrap font-code-formula">
              {remainingMins === 0 ? 'Goal reached' : `${remainingMins}m left`}
            </span>
          </div>

          <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low/70">
            <div className="flex items-center justify-center w-12 h-12 rounded-full bg-secondary-container text-on-secondary-container shrink-0">
              <Verified className="w-6 h-6" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-on-surface font-code-formula">
                  {data?.stats.examsMasteredCount ?? 0} Mastered · {data?.stats.favoritesCount ?? 0} Saved
                </span>
              </div>
              <span className="text-xs text-on-surface-variant">
                {data?.stats.examsViewedCount ?? 0} exams opened · {data?.stats.quizAttemptsCount ?? 0} quizzes completed
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* 4 PILLARS OF FAHAMNI */}
      <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-5">
        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center">
                <Bot className="w-5 h-5" />
              </span>
              <span className="text-[11px] font-bold text-secondary">OCR &amp; Multilingual</span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">Ask AI Tutor</h2>
              <span className="text-xs text-primary font-bold font-arabic">أستاذك الذكي 24/7</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Step-by-step pedagogical explanations in Arabic, Algerian Darija, French, or English with image &amp; PDF parsing.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ai-tutor')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-2 shadow-[0_2px_8px_rgba(36,89,211,0.25)] cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4" />
            <span>Launch AI Tutor</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-surface-container-high text-primary flex items-center justify-center">
                <FolderOpen className="w-5 h-5" />
              </span>
              <span className="text-[11px] font-semibold font-code-formula text-on-surface-variant">
                {data?.stats.examsPublishedTotal ?? 10} Live Papers
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">BAC, BEM &amp; Univ Archive</h2>
              <span className="text-xs text-primary font-bold font-arabic">بنك الامتحانات الرسمية</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Official ministry &amp; Algerian university exams filterable by branch, faculty, semester, and year.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('exam-archive')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <SearchCheck className="w-4 h-4" />
            <span>Browse Exam Archive</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center">
                <Brain className="w-5 h-5" />
              </span>
              <span className="text-[11px] font-bold text-secondary">Timed Modes</span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">Practice Center</h2>
              <span className="text-xs text-primary font-bold font-arabic">مركز التدريب والتحديات</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Interactive quizzes, flashcards, and timed Wilaya BAC Blanc simulations with automatic AI grading.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('practice-center')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <PlayCircle className="w-4 h-4" />
            <span>Start Practice Drill</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-surface-container-high text-primary flex items-center justify-center">
                <Route className="w-5 h-5" />
              </span>
              <span className="text-[11px] font-semibold text-on-surface-variant">Digital Paths</span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">Learning Roadmap</h2>
              <span className="text-xs text-primary font-bold font-arabic">خطة المراجعة الذكية</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Structured digital lessons and revision schedules prioritized by official Algerian coefficients.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('my-learning')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <Calendar className="w-4 h-4" />
            <span>View Study Plan</span>
          </button>
        </div>
      </section>

      {/* MAIN TWO-COLUMN WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT COLUMN */}
        <div className="lg:col-span-8 flex flex-col gap-8">
          {/* Recommended Digital Lessons from PostgreSQL */}
          <section className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold text-on-surface tracking-tight">
                Recommended Digital Lessons{' '}
                <span className="text-on-surface-variant font-normal text-base font-arabic">
                  / دروس موصى بها لمستواك
                </span>
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('my-learning')}
                className="text-xs text-primary hover:underline font-semibold flex items-center gap-1 cursor-pointer"
              >
                Full Roadmap <ChevronRight className="w-4 h-4 rtl:rotate-180" />
              </button>
            </div>

            {loading ? (
              <div className="rounded-2xl bg-surface-container-lowest p-8 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
                <Loader2 className="w-4 h-4 animate-spin text-primary" />
                <span>Loading recommended courses from PostgreSQL...</span>
              </div>
            ) : (
              <div className="flex flex-col gap-3.5">
                {(data?.recommendedLessons ?? []).map((course) => (
                  <div
                    key={course.courseId}
                    className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className="w-11 h-11 rounded-xl bg-surface-container-high flex items-center justify-center text-primary font-code-formula font-bold text-sm shrink-0">
                          C{course.coefficient}
                        </div>
                        <div className="flex flex-col">
                          <div className="flex items-center gap-2 text-xs text-on-surface-variant">
                            <span className="font-bold text-primary">{course.subjectName}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-code-formula">Coeff {course.coefficient}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-code-formula text-secondary font-semibold">
                              {course.progressPercent}% Complete
                            </span>
                          </div>
                          <h3 className="text-base text-on-surface font-bold mt-0.5">
                            {course.title}
                          </h3>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          onAskTutorTopic(
                            `Explique-moi le cours "${course.title}" (${course.nextLessonTitle}) étape par étape avec un exercice type examen algérien.`,
                            course.subjectName
                          )
                        }
                        className="shrink-0 py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-2 shadow-xs cursor-pointer whitespace-nowrap"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>Study with AI</span>
                      </button>
                    </div>

                    <div className="flex flex-col gap-2">
                      <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                        <div
                          className="h-full bg-primary-container rounded-full transition-all"
                          style={{ width: `${Math.max(8, course.progressPercent)}%` }}
                        />
                      </div>
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between text-xs text-on-surface-variant gap-1">
                        <span>
                          Next Lesson:{' '}
                          <strong className="text-on-surface">{course.nextLessonTitle}</strong>
                        </span>
                        <span className="font-code-formula text-xs">
                          {course.completedCount}/{course.lessonsCount} lessons · {course.estimatedMinutes} min
                        </span>
                      </div>
                    </div>

                    {course.sampleFormula && (
                      <div className="p-3 rounded-xl bg-surface-container-low flex items-center gap-2 text-xs text-on-surface overflow-x-auto">
                        <FunctionSquare className="w-4 h-4 text-primary shrink-0" />
                        <MathText text={course.sampleFormula} pureLatex />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Daily AI Exam Simulation Card */}
          <section className="rounded-2xl bg-gradient-to-br from-primary-container to-primary text-on-primary p-6 sm:p-7 shadow-md relative overflow-hidden flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3 relative z-10">
              <span className="text-xs font-bold text-secondary-fixed uppercase tracking-wider">
                Timed Mock Exam Simulation · محاكاة رسمية
              </span>
              <span className="font-code-formula text-xs text-on-primary-container">
                ONEC 0.25-pt Rubric
              </span>
            </div>

            <div className="flex flex-col gap-1.5 relative z-10">
              <h3 className="text-xl font-bold text-on-primary leading-snug">
                Wilaya BAC Blanc Simulator &amp; Instant AI Grading
              </h3>
              <p className="text-xs sm:text-sm text-on-primary-container max-w-2xl leading-relaxed">
                Practice under authentic timed exam conditions with Sujet 1 / Sujet 2 selection, handwritten sheet upload, and immediate step-by-step AI grading.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 relative z-10">
              <span className="text-xs text-on-primary-container">
                Tailored to {profile.branch} ({levelLabel})
              </span>
              <button
                type="button"
                onClick={onStartSimulator}
                className="py-2.5 px-5 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold hover:bg-surface-container-low transition-all shadow-sm flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Terminal className="w-4 h-4" />
                <span>Launch Timed Simulator</span>
              </button>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN */}
        <div className="lg:col-span-4 flex flex-col gap-8">
          {/* Upcoming Algerian Exams */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-on-surface">Upcoming Exams</h2>
              <span className="text-xs font-bold text-primary">{levelLabel}</span>
            </div>
            <div className="flex flex-col gap-3">
              {(data?.upcomingExams ?? [nextMilestone]).map((item) => (
                <div
                  key={item.title}
                  className="p-3.5 rounded-xl bg-surface-container-low flex items-center justify-between gap-3"
                >
                  <div className="flex flex-col">
                    <span className="text-xs font-bold text-on-surface">{item.title}</span>
                    <span className="text-[11px] text-on-surface-variant">{item.dateLabel}</span>
                  </div>
                  <span className="font-code-formula text-xs font-bold text-primary whitespace-nowrap">
                    J-{item.daysLeft}
                  </span>
                </div>
              ))}
            </div>
          </section>

          {/* Recently Viewed Exams (from PostgreSQL) */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-on-surface">
                {data?.recentlyViewedExams?.[0]?.isHistory
                  ? 'Recently Viewed Exams'
                  : 'Recommended Exam Papers'}
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('exam-archive')}
                className="text-xs text-primary font-semibold hover:underline cursor-pointer"
              >
                Full Archive
              </button>
            </div>

            <div className="flex flex-col gap-3">
              {(data?.recentlyViewedExams ?? []).map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-xl bg-surface-container-low flex flex-col gap-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-on-surface leading-snug">
                        {item.title}
                      </span>
                      <span className="text-[11px] text-on-surface-variant">
                        {item.program} {item.year} · {item.subjectName}
                      </span>
                    </div>
                    <span className="font-code-formula text-[10px] font-bold text-secondary shrink-0">
                      {item.status === 'MASTERED' ? 'Mastered' : item.status === 'SUGGESTED' ? 'New' : 'Viewed'}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onOpenExam(item.slug, 'pdf')}
                      className="flex-1 py-1.5 px-2.5 rounded bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Preview</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenExam(item.slug, 'split')}
                      className="flex-1 py-1.5 px-2.5 rounded bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-1 shadow-xs cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>AI Breakdown</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Subject Mastery Index */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <h2 className="text-base font-bold text-on-surface">Subject Mastery</h2>
                <span className="text-xs text-on-surface-variant">Synced with your progress</span>
              </div>
              <span className="font-code-formula text-xs text-primary font-bold">
                {data?.stats.avgAccuracyPercent ?? 0}% Quiz Avg
              </span>
            </div>

            <div className="flex flex-col gap-3.5">
              {(data?.subjectMastery ?? []).map((row) => (
                <div key={row.subjectId} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-on-surface font-medium truncate">
                      {row.name} (C{row.coefficient})
                    </span>
                    <span className="font-code-formula font-bold text-primary">
                      {row.masteryPercent}%
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                    <div
                      className="h-full bg-primary-container rounded-full transition-all"
                      style={{ width: `${row.masteryPercent}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onNavigate('my-progress')}
              className="w-full py-2 px-3 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <BarChart3 className="w-4 h-4" />
              <span>Detailed Progress Analytics</span>
            </button>
          </section>

          {/* Subscription Plan Card */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-primary" />
                <h2 className="text-sm font-bold text-on-surface">{profile.planName}</h2>
              </div>
              <span className="font-code-formula text-xs font-bold text-secondary">
                {profile.planPrice}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-surface-container-low flex items-start gap-2.5">
              <Lightbulb className="w-4 h-4 text-secondary shrink-0 mt-0.5" />
              <p className="text-[11px] text-on-surface-variant leading-relaxed">
                Upload handwritten photos or exam PDFs to FAHAMNI AI for structured step-by-step teaching.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="w-full py-2 px-3 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors cursor-pointer"
            >
              Manage Subscription
            </button>
          </section>
        </div>
      </div>
    </div>
  );
};
