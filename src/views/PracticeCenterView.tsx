import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BarChart2,
  Bolt,
  CheckCircle2,
  Edit3,
  FileCheck2,
  Flag,
  Gauge,
  History,
  Hourglass,
  Layers,
  Lightbulb,
  Loader2,
  PenTool,
  Play,
  RotateCw,
  Sliders,
  Sparkles,
  Target,
  Timer,
  TrendingUp,
  Verified,
  XCircle,
} from 'lucide-react';
import { FLASHCARDS_DATA } from '../data/curriculumData';
import { MathText } from '../components/MathText';
import { apiFetch, parseApiJson } from '../lib/api';
import { t } from '../lib/i18n';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';
import { UiLang } from '../types';

interface PracticeCenterViewProps {
  uiLang?: UiLang;
  onLaunchSimulatorModal: () => void;
  onAskTutorTopic: (prompt: string, subject: string) => void;
}

interface PracticeExerciseItem {
  id: number;
  subjectId: number | null;
  subjectName: string;
  subjectArabicName: string;
  exerciseType: 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING';
  difficulty: string;
  sourceTag: string;
  promptText: string;
  formulaLatex: string;
  options: { label: string; text: string; latex?: string }[];
  points: number;
}

interface SubmissionOutcome {
  attemptId: number;
  exerciseId: number;
  exerciseType: 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING';
  isCorrect: boolean;
  earnedPoints: number;
  maxPoints: number;
  accuracyPercent: number;
  correctAnswer: string;
  explanation: {
    summary?: string;
    steps?: { title: string; badge: string; explanation: string; formula?: string }[];
  };
  trapTip: string;
  aiFeedback: string | null;
}

interface RecentAttemptRow {
  id: number;
  subjectName: string;
  attemptType: string;
  score: number;
  maxScore: number;
  accuracyPercent: number;
  durationSeconds: number;
  weakTopicsJson: string[];
  completedAt: string;
}

export const PracticeCenterView: React.FC<PracticeCenterViewProps> = ({
  uiLang = 'ar',
  onLaunchSimulatorModal,
  onAskTutorTopic,
}) => {
  const copy = {
    title: t(uiLang, 'practice.title'),
    engine: t(uiLang, 'practice.engine'),
    history: (count: number) => t(uiLang, 'practice.history', { count }),
    simulator: t(uiLang, 'practice.simulator'),
    quizzes: (count: number) => t(uiLang, 'practice.quizzes', { count }),
    flashcards: t(uiLang, 'practice.flashcards'),
    flip: t(uiLang, 'practice.flip'),
    method: t(uiLang, 'practice.method'),
    previous: t(uiLang, 'practice.previous'),
    flipButton: t(uiLang, 'practice.flipButton'),
    next: t(uiLang, 'practice.next'),
    weakPoints: t(uiLang, 'practice.weakPoints'),
    noWeakPoints: t(uiLang, 'practice.noWeakPoints'),
    remediate: t(uiLang, 'practice.remediate'),
    recentHistory: t(uiLang, 'practice.recentHistory'),
    loading: t(uiLang, 'practice.loading'),
    noExercises: t(uiLang, 'practice.noExercises'),
    officialPrompt: t(uiLang, 'practice.officialPrompt'),
    answerPrompt: t(uiLang, 'practice.answerPrompt'),
    aiHint: t(uiLang, 'practice.aiHint'),
    draft: t(uiLang, 'practice.draft'),
    socraticHint: t(uiLang, 'practice.socraticHint'),
    avoid: t(uiLang, 'practice.avoid'),
    quickDraft: t(uiLang, 'practice.quickDraft'),
    detailedReview: t(uiLang, 'practice.detailedReview'),
    score: t(uiLang, 'practice.score'),
    aiReview: t(uiLang, 'practice.aiReview'),
    accuracy: t(uiLang, 'practice.accuracy'),
    startExam: t(uiLang, 'practice.startExam'),
    recommendations: t(uiLang, 'practice.recommendations'),
    coach: t(uiLang, 'practice.coach'),
  };
  const [activeTab, setActiveTab] = useState<'diagnostic' | 'weakpoints' | 'flashcards'>('diagnostic');
  const [exerciseTypeFilter, setExerciseTypeFilter] = useState<'ALL' | 'MCQ' | 'TRUE_FALSE' | 'PROBLEM_SOLVING'>('ALL');

  const [exercises, setExercises] = useState<PracticeExerciseItem[]>([]);
  const [recentAttempts, setRecentAttempts] = useState<RecentAttemptRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [currentIdx, setCurrentIdx] = useState(0);
  const [draftAnswers, setDraftAnswers] = useState<Record<number, string>>({});
  const [outcomes, setOutcomes] = useState<Record<number, SubmissionOutcome>>({});
  const [flaggedIds, setFlaggedIds] = useState<Record<number, boolean>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [scratchpadText, setScratchpadText] = useState('');
  const [secondsElapsed, setSecondsElapsed] = useState(0);
  const questionStartRef = useRef<number>(Date.now());
  const submissionKeyRef = useRef<{ exerciseId: number; answer: string; key: string } | null>(null);

  // Hint API state
  const [hintLoading, setHintLoading] = useState(false);
  const [hintData, setHintData] = useState<{ hint: string; keyConcept: string; trapToAvoid: string } | null>(null);
  const [hintError, setHintError] = useState<string | null>(null);

  // Flashcards state
  const [cardIndex, setCardIndex] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);

  const loadPracticeCatalog = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setHintData(null);
    setHintError(null);
    setSubmitError(null);
    try {
      const qs = exerciseTypeFilter !== 'ALL' ? `?type=${encodeURIComponent(exerciseTypeFilter)}` : '';
      const res = await apiFetch(`/api/practice/exercises${qs}`);
      const { data, errorMessage } = await parseApiJson<{
        exercises?: PracticeExerciseItem[];
        recentAttempts?: RecentAttemptRow[];
      }>(res, `Unable to load exercises (${res.status}).`);
      if (errorMessage || !data) {
        throw new Error(errorMessage || `Unable to load exercises (${res.status}).`);
      }
      setExercises(Array.isArray(data.exercises) ? data.exercises : []);
      setRecentAttempts(Array.isArray(data.recentAttempts) ? data.recentAttempts : []);
      setCurrentIdx(0);
      setSecondsElapsed(0);
      questionStartRef.current = Date.now();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to load practice exercises.');
    } finally {
      setLoading(false);
    }
  }, [exerciseTypeFilter]);

  useEffect(() => {
    void loadPracticeCatalog();
  }, [loadPracticeCatalog]);

  const activeExerciseId = exercises[currentIdx]?.id ?? null;
  const isExerciseSolved = activeExerciseId !== null && Boolean(outcomes[activeExerciseId]);

  useEffect(() => {
    if (activeTab !== 'diagnostic' || loading || activeExerciseId === null || isExerciseSolved) {
      return;
    }
    const id = window.setInterval(() => {
      setSecondsElapsed((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeTab, loading, activeExerciseId, isExerciseSolved]);

  const formatChrono = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} elapsed`;
  };

  const currentExercise = exercises[currentIdx] ?? null;
  const currentDraft = currentExercise ? draftAnswers[currentExercise.id] ?? '' : '';
  const currentOutcome = currentExercise ? outcomes[currentExercise.id] ?? null : null;

  const sessionStats = useMemo(() => {
    const completed = Object.values(outcomes);
    const fromHistory = recentAttempts.slice(0, 10);
    if (completed.length > 0) {
      const avg = Math.round(
        completed.reduce((sum, o) => sum + o.accuracyPercent, 0) / completed.length
      );
      return {
        accuracy: avg,
        score20: ((avg / 100) * 20).toFixed(1),
        count: completed.length,
      };
    }
    if (fromHistory.length > 0) {
      const avg = Math.round(
        fromHistory.reduce((sum, a) => sum + a.accuracyPercent, 0) / fromHistory.length
      );
      return {
        accuracy: avg,
        score20: ((avg / 100) * 20).toFixed(1),
        count: fromHistory.length,
      };
    }
    return { accuracy: 0, score20: '—', count: 0 };
  }, [outcomes, recentAttempts]);

  const detectedWeakTopics = useMemo(() => {
    const map = new Map<string, { topic: string; subject: string; misses: number }>();
    for (const att of recentAttempts) {
      if (Array.isArray(att.weakTopicsJson)) {
        for (const t of att.weakTopicsJson) {
          if (!t) continue;
          const prev = map.get(t);
          if (prev) prev.misses += 1;
          else map.set(t, { topic: t, subject: att.subjectName, misses: 1 });
        }
      }
    }
    return Array.from(map.values());
  }, [recentAttempts]);

  const handleRequestHint = async () => {
    if (!currentExercise) return;
    setHintLoading(true);
    setHintError(null);
    setHintData(null);

    try {
      const res = await apiFetch('/api/practice/hint', {
        method: 'POST',
        body: JSON.stringify({
          exerciseId: currentExercise.id,
          questionPrompt: `${currentExercise.promptText} ${currentExercise.formulaLatex}`,
          subject: currentExercise.subjectName,
          userAttempt: currentExercise.exerciseType === 'PROBLEM_SOLVING' ? currentDraft : scratchpadText,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{
        hint: string;
        keyConcept: string;
        trapToAvoid: string;
        usage?: { usedToday?: number; dailyLimit?: number; remaining?: number; isUnlimited?: boolean };
      }>(res, `Server error (${res.status})`);
      if (errorMessage || !data) {
        throw new Error(errorMessage || `Server error (${res.status})`);
      }
      setHintData({
        hint: data.hint,
        keyConcept: data.keyConcept,
        trapToAvoid: data.trapToAvoid,
      });
      notifyStudyProgressUpdated('ai_quota', undefined, data.usage);
    } catch (err) {
      setHintError(err instanceof Error ? err.message : "Impossible d'obtenir un indice IA.");
    } finally {
      setHintLoading(false);
    }
  };

  const handleSubmitAnswer = async () => {
    if (!currentExercise || !currentDraft.trim()) return;
    setSubmitting(true);
    setSubmitError(null);
    setHintData(null);
    setHintError(null);

    const spentSec = Math.max(3, Math.round((Date.now() - questionStartRef.current) / 1000));
    const trimmedDraft = currentDraft.trim();

    if (
      !submissionKeyRef.current ||
      submissionKeyRef.current.exerciseId !== currentExercise.id ||
      submissionKeyRef.current.answer !== trimmedDraft
    ) {
      const rand =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      submissionKeyRef.current = {
        exerciseId: currentExercise.id,
        answer: trimmedDraft,
        key: `practice-${currentExercise.id}-${rand}`,
      };
    }
    const idempotencyKey = submissionKeyRef.current.key;

    try {
      const res = await apiFetch('/api/practice/submit-answer', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          exerciseId: currentExercise.id,
          answer: trimmedDraft,
          timeSpentSeconds: spentSec,
        }),
      });
      const { data, errorMessage } = await parseApiJson<
        SubmissionOutcome & {
          usage?: { usedToday?: number; dailyLimit?: number; remaining?: number; isUnlimited?: boolean };
        }
      >(res, `Submission failed (${res.status}).`);
      if (errorMessage || !data) {
        throw new Error(errorMessage || `Submission failed (${res.status}).`);
      }

      submissionKeyRef.current = null;
      setOutcomes((prev) => ({ ...prev, [currentExercise.id]: data }));
      notifyStudyProgressUpdated('exercise', Math.max(1, Math.round(spentSec / 60)), data.usage);

      // Refresh recent attempts snapshot
      const listRes = await apiFetch(
        `/api/practice/exercises${exerciseTypeFilter !== 'ALL' ? `?type=${exerciseTypeFilter}` : ''}`
      );
      const { data: listData, errorMessage: listErr } = await parseApiJson<{
        recentAttempts?: RecentAttemptRow[];
      }>(listRes);
      if (!listErr && Array.isArray(listData?.recentAttempts)) {
        setRecentAttempts(listData.recentAttempts);
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to grade answer right now.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="p-6 lg:p-10 max-w-[1520px] mx-auto w-full flex flex-col gap-8">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-6 pb-2">
        <div className="flex flex-col gap-2 max-w-3xl">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="px-3 py-1 rounded-full bg-primary-container text-on-primary text-xs font-bold uppercase tracking-wider shadow-sm flex items-center gap-1.5">
              <Bolt className="w-3.5 h-3.5" aria-hidden="true" />
              {copy.engine}
            </span>
            <span className="text-xs text-on-surface-variant font-semibold">
              QCM · Vrai/Faux · Rédaction · Examens Blancs
            </span>
            <span className="w-1.5 h-1.5 rounded-full bg-secondary" />
            <span className="text-xs text-secondary font-bold">Auto-Correction &amp; Barème ONEC</span>
          </div>
          <h1 className="font-display-heading text-3xl font-extrabold text-on-surface tracking-tight">
            {copy.title}{' '}
            <span className="text-primary font-arabic font-semibold text-2xl lg:text-3xl">
              (مركز التدريب الذكي)
            </span>
          </h1>
          <p className="text-sm text-on-surface-variant leading-relaxed">
            Multiple-choice, True/False, written problem-solving graded by FAHAMNI AI, and timed Wilaya mock exams—every attempt is saved directly to your personal progress profile.
          </p>
        </div>

        <div className="flex items-center gap-3 self-start xl:self-auto bg-surface-container-low p-1.5 rounded-xl">
          <button
            type="button"
            onClick={() => setActiveTab('weakpoints')}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-on-surface-variant hover:text-on-surface text-xs font-semibold transition-colors cursor-pointer"
          >
            <History className="w-4 h-4" aria-hidden="true" />
            {copy.history(recentAttempts.length)}
          </button>
          <button
            type="button"
            onClick={onLaunchSimulatorModal}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold shadow-sm transition-all cursor-pointer"
          >
            <Sliders className="w-4 h-4 text-secondary" aria-hidden="true" />
            {copy.simulator}
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div
        role="group"
        aria-label="Modes d'entraînement"
        className="flex items-center gap-2 overflow-x-auto bg-surface-container-low p-1.5 rounded-xl shadow-sm no-scrollbar"
      >
        <button
          type="button"
          aria-pressed={activeTab === 'diagnostic'}
          onClick={() => setActiveTab('diagnostic')}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'diagnostic'
              ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
              : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container font-semibold'
          }`}
        >
          <BarChart2 className="w-4 h-4 text-primary" aria-hidden="true" />
          <span>{copy.quizzes(exercises.length)}</span>
        </button>

        <button
          type="button"
          onClick={onLaunchSimulatorModal}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container text-xs font-semibold whitespace-nowrap transition-all cursor-pointer"
        >
          <Timer className="w-4 h-4 text-tertiary" aria-hidden="true" />
          <span>BAC Timed Simulation (محاكاة البكالوريا)</span>
        </button>

        <button
          type="button"
          aria-pressed={activeTab === 'weakpoints'}
          onClick={() => setActiveTab('weakpoints')}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'weakpoints'
              ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
              : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container font-semibold'
          }`}
        >
          <Target className="w-4 h-4" aria-hidden="true" />
          <span>Historique &amp; Points Faibles</span>
          {detectedWeakTopics.length > 0 && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-error-container text-on-error-container font-bold">
              {detectedWeakTopics.length}
            </span>
          )}
        </button>

        <button
          type="button"
          aria-pressed={activeTab === 'flashcards'}
          onClick={() => setActiveTab('flashcards')}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'flashcards'
              ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
              : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container font-semibold'
          }`}
        >
          <Layers className="w-4 h-4" aria-hidden="true" />
          <span>{copy.flashcards}</span>
        </button>
      </div>

      {/* Main Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* LEFT 8 COLS */}
        <div className="lg:col-span-8 flex flex-col gap-6">
          {activeTab === 'flashcards' ? (
            <div className="bg-surface-container-lowest rounded-2xl p-8 shadow-sm flex flex-col gap-6">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs font-bold uppercase tracking-wider text-primary">
                    {FLASHCARDS_DATA[cardIndex].subject} • {FLASHCARDS_DATA[cardIndex].chapter}
                  </span>
                  <h2 className="text-xl font-bold text-on-surface mt-1">
                    {FLASHCARDS_DATA[cardIndex].frontTitle}
                  </h2>
                </div>
                <span className="font-code-formula text-xs font-bold px-3 py-1 rounded-full bg-surface-container">
                  {cardIndex + 1} / {FLASHCARDS_DATA.length}
                </span>
              </div>

              <button
                type="button"
                aria-pressed={cardFlipped}
                onClick={() => setCardFlipped((f) => !f)}
                className="min-h-[240px] w-full rounded-2xl bg-surface-container-low hover:bg-surface-container p-8 flex flex-col items-center justify-center text-center gap-4 transition-all cursor-pointer shadow-inner"
              >
                {!cardFlipped ? (
                  <>
                    <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                      {copy.flip}
                    </span>
                    <div className="text-2xl font-bold text-primary">
                      <MathText text={FLASHCARDS_DATA[cardIndex].frontLatex} pureLatex displayMode />
                    </div>
                  </>
                ) : (
                  <>
                    <span className="text-[11px] uppercase tracking-wider text-secondary font-bold">
                      {copy.method}
                    </span>
                    <p className="text-sm sm:text-base text-on-surface max-w-xl leading-relaxed">
                      <MathText text={FLASHCARDS_DATA[cardIndex].backExplanation} />
                    </p>
                    <p className="text-xs font-arabic text-primary font-bold bg-surface-container-lowest px-4 py-2 rounded-xl">
                      {FLASHCARDS_DATA[cardIndex].arabicMnemonic}
                    </p>
                  </>
                )}
              </button>

              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setCardIndex((i) => (i - 1 + FLASHCARDS_DATA.length) % FLASHCARDS_DATA.length);
                    setCardFlipped(false);
                  }}
                  className="px-4 py-2 rounded-lg bg-surface-container-low text-xs font-semibold hover:bg-surface-container cursor-pointer"
                >
                  {copy.previous}
                </button>
                <button
                  type="button"
                  aria-pressed={cardFlipped}
                  onClick={() => setCardFlipped((f) => !f)}
                  className="px-4 py-2 rounded-lg bg-primary-fixed text-primary text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                  {copy.flipButton}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCardIndex((i) => (i + 1) % FLASHCARDS_DATA.length);
                    setCardFlipped(false);
                  }}
                  className="px-4 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary cursor-pointer"
                >
                  {copy.next}
                </button>
              </div>
            </div>
          ) : activeTab === 'weakpoints' ? (
            <div className="flex flex-col gap-6">
              {/* Detected Weak Points from PostgreSQL */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div>
                    <h2 className="text-lg font-bold text-on-surface">
                      {copy.weakPoints}
                    </h2>
                    <p className="text-xs text-on-surface-variant mt-0.5">
                      Notions issues de vos erreurs enregistrées dans PostgreSQL.
                    </p>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-error-container text-on-error-container text-xs font-bold">
                    {detectedWeakTopics.length} détectés
                  </span>
                </div>

                {detectedWeakTopics.length === 0 ? (
                  <div className="p-5 rounded-xl bg-surface-container-low text-xs text-on-surface-variant">
                    {copy.noWeakPoints}
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {detectedWeakTopics.map((item) => (
                      <div
                        key={item.topic}
                        className="p-4 rounded-xl bg-surface-container-low flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div>
                          <span className="text-[11px] font-bold text-primary uppercase">
                            {item.subject}
                          </span>
                          <h3 className="text-sm font-bold text-on-surface mt-0.5">{item.topic}</h3>
                          <span className="text-xs text-error font-semibold">
                            {item.misses} erreur(s) enregistrée(s)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            onAskTutorTopic(
                              `Explique-moi étape par étape le chapitre "${item.topic}" et donne-moi un exercice corrigé de niveau examen algérien.`,
                              item.subject
                            )
                          }
                          className="px-4 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <Play className="w-3.5 h-3.5" aria-hidden="true" />
                          {copy.remediate}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Persisted Attempt History */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
                <h2 className="text-lg font-bold text-on-surface flex items-center gap-2">
                  <History className="w-4 h-4 text-primary" aria-hidden="true" />
                  {copy.recentHistory}
                </h2>
                {recentAttempts.length === 0 ? (
                  <p className="text-xs text-on-surface-variant">
                    Aucune tentative enregistrée pour le moment.
                  </p>
                ) : (
                  <div className="divide-y divide-outline-variant/30">
                    {recentAttempts.map((att) => (
                      <div
                        key={att.id}
                        className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <span className="font-bold text-on-surface">{att.subjectName}</span>
                          <span className="ms-2 px-2 py-0.5 rounded bg-surface-container text-[10px] font-bold text-primary">
                            {att.attemptType}
                          </span>
                          <span className="block text-[11px] text-on-surface-variant mt-0.5">
                            {new Date(att.completedAt).toLocaleString('fr-FR')} ·{' '}
                            {Math.max(1, Math.round(att.durationSeconds / 60))} min
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-code-formula font-bold text-on-surface">
                            {att.score} / {att.maxScore}
                          </span>
                          <span
                            className={`px-2.5 py-0.5 rounded-full font-code-formula text-[11px] font-bold ${
                              att.accuracyPercent >= 70
                                ? 'bg-secondary-container text-on-secondary-container'
                                : 'bg-error-container text-on-error-container'
                            }`}
                          >
                            {att.accuracyPercent}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Exercise Type Filter Bar */}
              <div className="bg-surface-container-lowest rounded-2xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
                <div
                  role="group"
                  aria-label="Filtrer les exercices par format"
                  className="flex items-center gap-1.5 flex-wrap"
                >
                  {(
                    [
                      { id: 'ALL', label: 'Tous les Formats' },
                      { id: 'MCQ', label: 'QCM (Choix Multiples)' },
                      { id: 'TRUE_FALSE', label: 'Vrai / Faux' },
                      { id: 'PROBLEM_SOLVING', label: 'Rédaction & Barème IA' },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={exerciseTypeFilter === f.id}
                      onClick={() => setExerciseTypeFilter(f.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all cursor-pointer ${
                        exerciseTypeFilter === f.id
                          ? 'bg-primary text-on-primary shadow-xs'
                          : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-surface-container-low text-on-surface">
                  <Hourglass className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  <span className="font-code-formula text-xs font-bold">{formatChrono(secondsElapsed)}</span>
                </div>
              </div>

              {loadError && (
                <div
                  role="alert"
                  className="p-4 rounded-2xl bg-error-container text-on-error-container text-xs flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{loadError}</span>
                </div>
              )}

              {loading ? (
                <div
                  role="status"
                  aria-live="polite"
                  className="bg-surface-container-lowest rounded-2xl p-12 flex items-center justify-center gap-2 text-sm text-on-surface-variant"
                >
                  <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
                  <span>{copy.loading}</span>
                </div>
              ) : !currentExercise ? (
                <div className="bg-surface-container-lowest rounded-2xl p-10 text-center text-sm text-on-surface-variant">
                  {copy.noExercises}
                </div>
              ) : (
                <>
                  {/* Question Navigator Header */}
                  <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-sm flex flex-col gap-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <span className="w-10 h-10 rounded-xl bg-surface-container-high flex items-center justify-center text-primary font-code-formula font-bold text-lg">
                          {currentExercise.exerciseType === 'PROBLEM_SOLVING' ? '✍' : '∑'}
                        </span>
                        <div>
                          <span className="text-[11px] uppercase tracking-wider text-primary font-bold block">
                            {currentExercise.exerciseType} · {currentExercise.points} pts
                          </span>
                          <span className="text-sm font-bold text-on-surface">
                            {currentExercise.subjectName}
                          </span>
                        </div>
                      </div>

                      <span className="px-3 py-1.5 rounded-xl bg-tertiary-fixed text-on-tertiary-fixed text-xs font-bold flex items-center gap-1.5">
                        <Gauge className="w-4 h-4" aria-hidden="true" />
                        {currentExercise.difficulty}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 bg-surface-container-low/60 p-3.5 rounded-xl">
                      <span className="text-xs font-bold text-on-surface">
                        Exercice {currentIdx + 1} sur {exercises.length}
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {exercises.map((ex, idx) => {
                          const out = outcomes[ex.id];
                          const flagged = flaggedIds[ex.id];
                          const isCurrent = idx === currentIdx;
                          let dotClass =
                            'bg-surface-container-highest text-on-surface-variant hover:bg-surface-container-high';
                          if (isCurrent) {
                            dotClass = 'bg-primary-container text-on-primary shadow-md scale-105';
                          } else if (out && out.isCorrect) {
                            dotClass = 'bg-secondary-container text-on-secondary-container';
                          } else if (out && !out.isCorrect) {
                            dotClass = 'bg-error-container text-on-error-container';
                          } else if (flagged) {
                            dotClass = 'bg-tertiary-fixed-dim text-on-tertiary-fixed';
                          }
                          return (
                            <button
                              key={ex.id}
                              type="button"
                              aria-current={isCurrent ? 'true' : undefined}
                              aria-label={`Exercice ${idx + 1}${out ? (out.isCorrect ? ' (correct)' : ' (incorrect)') : ''}${flagged ? ' (signalé)' : ''}`}
                              onClick={() => {
                                setCurrentIdx(idx);
                                setHintData(null);
                                setHintError(null);
                                setSubmitError(null);
                                questionStartRef.current = Date.now();
                              }}
                              className={`w-7 h-7 rounded-lg font-code-formula text-xs font-bold flex items-center justify-center transition-all cursor-pointer ${dotClass}`}
                            >
                              {idx + 1}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Active Exercise Card */}
                  <div className="bg-surface-container-lowest rounded-2xl p-6 sm:p-7 shadow-sm flex flex-col gap-6">
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center justify-between flex-wrap gap-2">
                        <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">
                          {copy.officialPrompt}
                        </span>
                        <span className="text-xs font-code-formula text-secondary font-semibold bg-secondary-container/40 px-2.5 py-0.5 rounded-full">
                          {currentExercise.sourceTag}
                        </span>
                      </div>

                      <div className="bg-surface-container-low p-5 rounded-xl flex flex-col gap-3 leading-relaxed">
                        <p className="text-sm sm:text-base text-on-surface font-medium">
                          <MathText text={currentExercise.promptText} />
                        </p>
                        {currentExercise.formulaLatex && (
                          <div className="p-4 rounded-xl bg-surface-container-lowest flex items-center justify-center shadow-xs overflow-x-auto">
                            <MathText
                              text={currentExercise.formulaLatex}
                              pureLatex
                              displayMode
                              className="text-lg sm:text-xl text-primary font-bold"
                            />
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Input Area by Exercise Type */}
                    {currentExercise.exerciseType === 'PROBLEM_SOLVING' ? (
                      <div className="flex flex-col gap-2.5">
                        <label
                          htmlFor="practice-written-answer"
                          className="text-xs font-bold text-on-surface-variant uppercase tracking-wider flex items-center gap-1.5"
                        >
                          <PenTool className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                          {copy.answerPrompt}
                        </label>
                        <textarea
                          id="practice-written-answer"
                          rows={5}
                          value={currentDraft}
                          onChange={(e) =>
                            setDraftAnswers((prev) => ({
                              ...prev,
                              [currentExercise.id]: e.target.value,
                            }))
                          }
                          placeholder="Écrivez vos étapes de calcul, formules, théorèmes utilisés et conclusion finale..."
                          aria-invalid={Boolean(submitError) && !currentDraft.trim() ? true : undefined}
                          aria-describedby={
                            submitError ? 'practice-submit-error' : undefined
                          }
                          className="w-full p-4 rounded-xl bg-surface-container-low text-sm text-on-surface font-code-formula focus:outline-none focus:ring-2 focus:ring-primary/25"
                        />
                      </div>
                    ) : (
                      <div
                        role="group"
                        aria-label={
                          currentExercise.exerciseType === 'TRUE_FALSE'
                            ? 'Sélectionnez Vrai ou Faux'
                            : 'Sélectionnez la réponse correcte'
                        }
                        className="flex flex-col gap-3"
                      >
                        <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">
                          {currentExercise.exerciseType === 'TRUE_FALSE'
                            ? 'Sélectionnez Vrai ou Faux :'
                            : 'Sélectionnez la réponse correcte :'}
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          {currentExercise.options.map((opt) => {
                            const isSel = currentDraft === opt.label;
                            const showResult = Boolean(currentOutcome);
                            const isRightOpt =
                              showResult &&
                              opt.label.toUpperCase() === currentOutcome!.correctAnswer.toUpperCase();

                            let cardStyle =
                              'bg-surface-container-low hover:bg-surface-container-high text-on-surface';
                            if (showResult && isRightOpt) {
                              cardStyle = 'bg-secondary text-on-secondary shadow-sm';
                            } else if (showResult && isSel && !isRightOpt) {
                              cardStyle = 'bg-error text-on-error shadow-sm';
                            } else if (isSel) {
                              cardStyle = 'bg-primary-container text-on-primary shadow-sm';
                            }

                            return (
                              <button
                                key={opt.label}
                                type="button"
                                aria-pressed={isSel}
                                onClick={() =>
                                  setDraftAnswers((prev) => ({
                                    ...prev,
                                    [currentExercise.id]: opt.label,
                                  }))
                                }
                                className={`p-4 rounded-xl flex items-center justify-between cursor-pointer transition-all text-start ${cardStyle}`}
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  <span className="px-2.5 h-8 rounded-lg font-code-formula font-bold flex items-center justify-center text-xs shadow-xs shrink-0 bg-surface-container-lowest text-primary">
                                    {opt.label}
                                  </span>
                                  <div className="min-w-0">
                                    {opt.latex ? (
                                      <MathText text={opt.latex} pureLatex className="text-sm font-bold" />
                                    ) : (
                                      <span className="text-sm font-bold">{opt.text}</span>
                                    )}
                                  </div>
                                </div>
                                {showResult && isRightOpt ? (
                                  <CheckCircle2 className="w-5 h-5 shrink-0" aria-hidden="true" />
                                ) : showResult && isSel && !isRightOpt ? (
                                  <XCircle className="w-5 h-5 shrink-0" aria-hidden="true" />
                                ) : isSel ? (
                                  <CheckCircle2 className="w-5 h-5 shrink-0" aria-hidden="true" />
                                ) : (
                                  <span className="w-5 h-5 rounded-full bg-surface-container-highest shrink-0" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Controls */}
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          disabled={hintLoading}
                          onClick={handleRequestHint}
                          className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-surface-container-low hover:bg-surface-container-high text-primary text-xs font-bold transition-all cursor-pointer"
                        >
                          {hintLoading ? (
                            <Loader2 className="w-4 h-4 animate-spin text-secondary" aria-hidden="true" />
                          ) : (
                            <Lightbulb className="w-4 h-4 text-secondary" aria-hidden="true" />
                          )}
                          <span>{copy.aiHint}</span>
                        </button>

                        {currentExercise.exerciseType !== 'PROBLEM_SOLVING' && (
                          <button
                            type="button"
                            aria-pressed={scratchpadOpen}
                            onClick={() => setScratchpadOpen((o) => !o)}
                            className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface-variant text-xs font-semibold transition-all cursor-pointer"
                          >
                            <Edit3 className="w-4 h-4" aria-hidden="true" />
                            <span>{copy.draft}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          aria-pressed={Boolean(flaggedIds[currentExercise.id])}
                          onClick={() =>
                            setFlaggedIds((prev) => ({
                              ...prev,
                              [currentExercise.id]: !prev[currentExercise.id],
                            }))
                          }
                          className={`flex items-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                            flaggedIds[currentExercise.id]
                              ? 'bg-tertiary-fixed text-on-tertiary-fixed'
                              : 'bg-surface-container-low text-tertiary'
                          }`}
                        >
                          <Flag className="w-4 h-4" aria-hidden="true" />
                          <span>{flaggedIds[currentExercise.id] ? 'Signalé' : 'À revoir'}</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={submitting || !currentDraft.trim()}
                          onClick={handleSubmitAnswer}
                          className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-on-primary text-xs sm:text-sm font-bold shadow-md hover:bg-primary-container disabled:opacity-50 transition-all cursor-pointer"
                        >
                          {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                          <span>
                            {currentOutcome ? 'Resoumettre' : 'Valider & Corriger'}
                          </span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            setCurrentIdx((i) => (i + 1) % exercises.length);
                            setHintData(null);
                            setHintError(null);
                            setSubmitError(null);
                            setSecondsElapsed(0);
                            questionStartRef.current = Date.now();
                          }}
                          className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-surface-container-high text-on-surface text-xs sm:text-sm font-bold hover:bg-surface-container-highest transition-all cursor-pointer"
                        >
                          <span>Suivant</span>
                          <ArrowRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {submitError && (
                      <div
                        id="practice-submit-error"
                        role="alert"
                        className="p-3 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2"
                      >
                        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{submitError}</span>
                      </div>
                    )}

                    {hintData && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="p-4 rounded-xl bg-secondary-container/40 border border-secondary/30 flex flex-col gap-2 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-secondary flex items-center gap-1.5">
                            <Sparkles className="w-4 h-4" aria-hidden="true" />
                            {copy.socraticHint}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-surface-container-lowest text-primary font-bold">
                            {hintData.keyConcept}
                          </span>
                        </div>
                        <p className="text-on-surface leading-relaxed">
                          <MathText text={hintData.hint} />
                        </p>
                        <p className="text-tertiary font-semibold">
                          {copy.avoid} <MathText text={hintData.trapToAvoid} />
                        </p>
                      </div>
                    )}

                    {hintError && (
                      <div
                        role="alert"
                        className="p-3 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2"
                      >
                        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{hintError}</span>
                      </div>
                    )}

                    {scratchpadOpen && (
                      <div className="flex flex-col gap-2 p-4 rounded-xl bg-surface-container-low">
                        <label
                          htmlFor="practice-scratchpad"
                          className="text-xs font-bold text-on-surface"
                        >
                          {copy.quickDraft}
                        </label>
                        <textarea
                          id="practice-scratchpad"
                          rows={3}
                          value={scratchpadText}
                          onChange={(e) => setScratchpadText(e.target.value)}
                          placeholder="Notes de calcul intermédiaires..."
                          className="w-full p-3 rounded-lg bg-surface-container-lowest font-code-formula text-xs text-on-surface focus:outline-none"
                        />
                      </div>
                    )}
                  </div>

                  {/* Authoritative Server Correction & Step Breakdown (shown after submit!) */}
                  {currentOutcome && (
                    <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4 border border-outline-variant/30">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5">
                          <FileCheck2 className="w-5 h-5 text-secondary" aria-hidden="true" />
                          <div>
                            <h3 className="text-sm sm:text-base font-bold text-on-surface">
                              {copy.detailedReview}
                            </h3>
                            <span className="text-xs text-on-surface-variant">
                              {copy.score}{' '}
                              <strong className="font-code-formula text-primary">
                                {currentOutcome.earnedPoints} / {currentOutcome.maxPoints} pts ({currentOutcome.accuracyPercent}%)
                              </strong>
                            </span>
                          </div>
                        </div>
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-bold ${
                            currentOutcome.isCorrect
                              ? 'bg-secondary-container text-on-secondary-container'
                              : 'bg-error-container text-on-error-container'
                          }`}
                        >
                          {currentOutcome.isCorrect
                            ? 'Réponse Validée ✓'
                            : `Réponse attendue : ${currentOutcome.correctAnswer}`}
                        </span>
                      </div>

                      {currentOutcome.aiFeedback && (
                        <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-950 leading-relaxed">
                          <strong className="block mb-1 text-indigo-800">
                            {copy.aiReview}
                          </strong>
                          <MathText text={currentOutcome.aiFeedback} />
                        </div>
                      )}

                      {currentOutcome.explanation?.summary && (
                        <p className="text-xs sm:text-sm text-on-surface leading-relaxed">
                          <MathText text={currentOutcome.explanation.summary} />
                        </p>
                      )}

                      {Array.isArray(currentOutcome.explanation?.steps) &&
                        currentOutcome.explanation.steps.map((step, idx) => (
                          <div
                            key={idx}
                            className="flex items-start gap-3 p-4 rounded-xl bg-surface-container-low/70"
                          >
                            <div className="w-6 h-6 rounded-lg bg-primary-container text-on-primary font-code-formula text-xs font-bold flex items-center justify-center shrink-0">
                              {idx + 1}
                            </div>
                            <div className="flex flex-col gap-1 flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-bold text-on-surface">{step.title}</span>
                                <span className="text-[10px] text-secondary font-bold">{step.badge}</span>
                              </div>
                              <p className="text-xs text-on-surface-variant">
                                <MathText text={step.explanation} />
                              </p>
                              {step.formula && (
                                <div className="p-2.5 rounded-lg bg-surface-container-lowest overflow-x-auto">
                                  <MathText
                                    text={step.formula}
                                    pureLatex
                                    className="text-xs text-primary font-bold"
                                  />
                                </div>
                              )}
                            </div>
                          </div>
                        ))}

                      {currentOutcome.trapTip && (
                        <div className="p-3 rounded-xl bg-tertiary-fixed/70 text-on-tertiary-fixed text-xs font-medium">
                          <strong>Piège d&apos;examen :</strong> {currentOutcome.trapTip}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>

        {/* RIGHT 4 COLS: Live Session Telemetry Sidebar */}
        <aside
          aria-label="Télémétrie de session et recommandations"
          className="lg:col-span-4 flex flex-col gap-6"
        >
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                {copy.accuracy}
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                <Verified className="w-3 h-3" aria-hidden="true" /> Live
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-4xl font-extrabold text-primary">
                  {sessionStats.accuracy}%
                </span>
                <span className="font-code-formula text-base font-bold text-secondary">
                  ({sessionStats.score20}/20)
                </span>
              </div>
              <span className="text-xs font-bold text-on-surface-variant flex items-center gap-1">
                <TrendingUp className="w-4 h-4 text-secondary" aria-hidden="true" /> {sessionStats.count} essai(s)
              </span>
            </div>

            <div className="w-full h-2 rounded-full bg-surface-container-highest overflow-hidden">
              <div
                className="h-full bg-secondary rounded-full transition-all duration-500"
                style={{ width: `${sessionStats.accuracy}%` }}
              />
            </div>

            <button
              type="button"
              onClick={onLaunchSimulatorModal}
              className="w-full py-2.5 px-4 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <Timer className="w-4 h-4" aria-hidden="true" />
              {copy.startExam}
            </button>
          </div>

          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-3">
            <h3 className="text-sm font-bold text-on-surface">{copy.recommendations}</h3>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Alternez entre <strong>QCM rapides</strong>, <strong>Vrai/Faux</strong> pour sécuriser les définitions du cours, et <strong>Rédaction IA</strong> pour maîtriser le barème officiel au 0.25 pt.
            </p>
            <button
              type="button"
              onClick={() =>
                onAskTutorTopic(
                  `Prépare-moi un entraînement ciblé sur mes chapitres prioritaires avec correction au barème ONEC.`,
                  currentExercise?.subjectName ?? 'Mathématiques'
                )
              }
              className="w-full py-2.5 px-4 rounded-xl bg-surface-container-low hover:bg-primary-fixed text-primary text-xs font-bold transition-colors cursor-pointer"
            >
              {copy.coach}
            </button>
          </div>
        </aside>
      </div>
    </div>
  );
};
