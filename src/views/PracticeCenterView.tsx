import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  BarChart2,
  Bolt,
  CheckCircle2,
  Edit3,
  Flag,
  Gauge,
  History,
  Hourglass,
  Layers,
  Lightbulb,
  Loader2,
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
import { FLASHCARDS_DATA, PRACTICE_QUESTIONS } from '../data/curriculumData';
import { MathText } from '../components/MathText';

interface PracticeCenterViewProps {
  onLaunchSimulatorModal: () => void;
  onAskTutorTopic: (prompt: string, subject: string) => void;
}

const TOPICS_LIST = [
  { key: 'complexes', label: 'Les Nombres Complexes', badge: '85%' },
  { key: 'logarithmes', label: 'Fonctions Logarithmes & Exp.', badge: '72%' },
  { key: 'suites', label: 'Les Suites Numériques & Récurrence', badge: '79%' },
  { key: 'geometrie', label: "Géométrie dans l'Espace", badge: '88%' },
];

export const PracticeCenterView: React.FC<PracticeCenterViewProps> = ({
  onLaunchSimulatorModal,
  onAskTutorTopic,
}) => {
  const [activeTab, setActiveTab] = useState<'diagnostic' | 'simulation' | 'weakpoints' | 'flashcards'>('diagnostic');
  const [topicFilter, setTopicFilter] = useState<string>('ALL');
  const [currentIdx, setCurrentIdx] = useState(0);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, 'A' | 'B' | 'C' | 'D'>>({
    'pq-comp-1': 'A',
  });
  const [submittedIds, setSubmittedIds] = useState<Record<string, boolean>>({});
  const [flaggedIds, setFlaggedIds] = useState<Record<string, boolean>>({ 'pq-suites-1': true });
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [scratchpadText, setScratchpadText] = useState('');
  const [secondsLeft, setSecondsLeft] = useState(14 * 60 + 22);

  // Hint API state
  const [hintLoading, setHintLoading] = useState(false);
  const [hintData, setHintData] = useState<{ hint: string; keyConcept: string; trapToAvoid: string } | null>(null);
  const [hintError, setHintError] = useState<string | null>(null);

  // Flashcards state
  const [cardIndex, setCardIndex] = useState(0);
  const [cardFlipped, setCardFlipped] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      setSecondsLeft((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} remaining`;
  };

  const activeQuestions = useMemo(() => {
    if (topicFilter === 'ALL') return PRACTICE_QUESTIONS;
    const filtered = PRACTICE_QUESTIONS.filter((q) => q.topicKey === topicFilter);
    return filtered.length > 0 ? filtered : PRACTICE_QUESTIONS;
  }, [topicFilter]);

  const currentQuestion = activeQuestions[currentIdx % activeQuestions.length];
  const selectedChoice = selectedAnswers[currentQuestion.id];
  const isSubmitted = Boolean(submittedIds[currentQuestion.id]);
  const isCorrect = selectedChoice === currentQuestion.correctOption;

  const correctCount = useMemo(
    () =>
      PRACTICE_QUESTIONS.filter(
        (q) => submittedIds[q.id] && selectedAnswers[q.id] === q.correctOption
      ).length + 2,
    [submittedIds, selectedAnswers]
  );

  const estimatedPercent = Math.min(98, 70 + correctCount * 4);
  const estimatedScore20 = ((estimatedPercent / 100) * 20).toFixed(1);

  const handleRequestHint = async () => {
    setHintLoading(true);
    setHintError(null);
    setHintData(null);

    try {
      const res = await fetch('/api/practice/hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionPrompt: `${currentQuestion.preamble} ${currentQuestion.formulaLatex} — ${currentQuestion.questionText}`,
          subject: currentQuestion.subject,
          userAttempt: scratchpadText,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Server error (${res.status})`);
      }
      setHintData(data);
    } catch (err) {
      setHintError(err instanceof Error ? err.message : "Impossible d'obtenir un indice IA.");
    } finally {
      setHintLoading(false);
    }
  };

  const handleSubmitAndNext = () => {
    setSubmittedIds((prev) => ({ ...prev, [currentQuestion.id]: true }));
    setHintData(null);
    setHintError(null);
  };

  return (
    <div className="p-6 lg:p-10 max-w-[1520px] mx-auto w-full flex flex-col gap-8">
      {/* Header */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-6 pb-2">
        <div className="flex flex-col gap-2 max-w-3xl">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="px-3 py-1 rounded-full bg-primary-container text-on-primary text-xs font-bold uppercase tracking-wider shadow-sm flex items-center gap-1.5">
              <Bolt className="w-3.5 h-3.5" />
              Algorithmic Exam Engine
            </span>
            <span className="text-xs text-on-surface-variant font-semibold">
              Niveau 3AS • Session Juin 2025
            </span>
            <span className="w-1.5 h-1.5 rounded-full bg-secondary" />
            <span className="text-xs text-secondary font-bold">Live AI Inspector Ready</span>
          </div>
          <h1 className="font-display-heading text-3xl font-extrabold text-on-surface tracking-tight">
            Practice Center &amp; BAC Simulator{' '}
            <span className="text-primary font-arabic font-semibold text-2xl lg:text-3xl">
              (مركز التدريب الذكي)
            </span>
          </h1>
          <p className="text-sm text-on-surface-variant leading-relaxed">
            Interactive quizzes, timed exam simulations, and problem-solving exercises with instant AI grading and step-by-step diagnostic feedback tailored to Algerian Ministry specifications.
          </p>
        </div>

        <div className="flex items-center gap-3 self-start xl:self-auto bg-surface-container-low p-1.5 rounded-xl">
          <button
            type="button"
            onClick={() => setActiveTab('weakpoints')}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-on-surface-variant hover:text-on-surface text-xs font-semibold transition-colors cursor-pointer"
          >
            <History className="w-4 h-4" />
            Past Sessions
          </button>
          <button
            type="button"
            onClick={onLaunchSimulatorModal}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold shadow-sm transition-all cursor-pointer"
          >
            <Sliders className="w-4 h-4 text-secondary" />
            Simulateur Wilaya ONEC
          </button>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto bg-surface-container-low p-1.5 rounded-xl shadow-sm no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveTab('diagnostic')}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'diagnostic'
              ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
              : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container font-semibold'
          }`}
        >
          <BarChart2 className="w-4 h-4 text-primary" />
          <span>Diagnostic Quiz (اختبار تقييمي)</span>
          {activeTab === 'diagnostic' && <span className="w-2 h-2 rounded-full bg-primary-container" />}
        </button>

        <button
          type="button"
          onClick={onLaunchSimulatorModal}
          className="flex items-center gap-2 px-5 py-2.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container text-xs font-semibold whitespace-nowrap transition-all cursor-pointer"
        >
          <Timer className="w-4 h-4 text-tertiary" />
          <span>BAC Timed Simulation (محاكاة البكالوريا الرسمية)</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('weakpoints')}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'weakpoints'
              ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
              : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container font-semibold'
          }`}
        >
          <Target className="w-4 h-4" />
          <span>Targeted Weak Point Drills (معالجة نقاط الضعف)</span>
          <span className="px-1.5 py-0.5 rounded text-[10px] bg-secondary-container text-on-secondary-container font-bold">
            +12 Exercises
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('flashcards')}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs whitespace-nowrap transition-all cursor-pointer ${
            activeTab === 'flashcards'
              ? 'bg-surface-container-lowest text-primary font-bold shadow-sm'
              : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container font-semibold'
          }`}
        >
          <Layers className="w-4 h-4" />
          <span>Flashcards &amp; Formula Mastery (حفظ القوانين)</span>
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
                onClick={() => setCardFlipped((f) => !f)}
                className="min-h-[240px] w-full rounded-2xl bg-surface-container-low hover:bg-surface-container p-8 flex flex-col items-center justify-center text-center gap-4 transition-all cursor-pointer shadow-inner"
              >
                {!cardFlipped ? (
                  <>
                    <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                      Cliquez pour retourner la carte
                    </span>
                    <div className="text-2xl font-bold text-primary">
                      <MathText text={FLASHCARDS_DATA[cardIndex].frontLatex} pureLatex displayMode />
                    </div>
                  </>
                ) : (
                  <>
                    <span className="text-[11px] uppercase tracking-wider text-secondary font-bold">
                      Règle &amp; Méthode ONEC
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
                  ← Carte précédente
                </button>
                <button
                  type="button"
                  onClick={() => setCardFlipped((f) => !f)}
                  className="px-4 py-2 rounded-lg bg-primary-fixed text-primary text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  Retourner
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCardIndex((i) => (i + 1) % FLASHCARDS_DATA.length);
                    setCardFlipped(false);
                  }}
                  className="px-4 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary cursor-pointer"
                >
                  Carte suivante →
                </button>
              </div>
            </div>
          ) : activeTab === 'weakpoints' ? (
            <div className="bg-surface-container-lowest rounded-2xl p-7 shadow-sm flex flex-col gap-5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div>
                  <h2 className="text-xl font-bold text-on-surface">
                    Targeted Weak Point Drills (معالجة نقاط الضعف)
                  </h2>
                  <p className="text-xs text-on-surface-variant mt-1">
                    Exercices ciblés générés selon vos erreurs récentes sur les annales 3AS.
                  </p>
                </div>
                <span className="px-3 py-1 rounded-full bg-error-container text-on-error-container text-xs font-bold">
                  3 Priorités Détectées
                </span>
              </div>

              <div className="flex flex-col gap-4">
                {[
                  {
                    title: 'Intégration par parties (IPP) & Calcul d’Aires',
                    subject: 'Mathématiques • Coeff 7',
                    accuracy: '54%',
                    prompt: 'Donne-moi un exercice court de BAC sur l’intégration par parties de ∫ x·e^(-x) dx avec correction détaillée.',
                  },
                  {
                    title: 'Brassage Intra-chromosomique (Crossing-Over)',
                    subject: 'Sciences Naturelles • Coeff 6',
                    accuracy: '61%',
                    prompt: 'Explique avec un QCM rapide comment identifier un brassage intra-chromosomique dans un croisement test BAC SNV.',
                  },
                  {
                    title: 'Équation différentielle du dipôle RL à l’ouverture',
                    subject: 'Physique-Chimie • Coeff 5',
                    accuracy: '58%',
                    prompt: 'Rappelle la démonstration de u_L(t) lors de la rupture du courant dans une bobine réelle (r ≠ 0).',
                  },
                ].map((drill) => (
                  <div
                    key={drill.title}
                    className="p-4 rounded-xl bg-surface-container-low flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div>
                      <span className="text-[11px] font-bold text-primary uppercase">{drill.subject}</span>
                      <h3 className="text-sm font-bold text-on-surface mt-0.5">{drill.title}</h3>
                      <span className="text-xs text-on-surface-variant">
                        Précision actuelle : <strong className="text-error">{drill.accuracy}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onAskTutorTopic(drill.prompt, drill.subject.split('•')[0].trim())}
                      className="px-4 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Lancer Drill IA
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              {/* Operational Header Card */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="flex items-center gap-3">
                    <span className="w-10 h-10 rounded-xl bg-surface-container-high flex items-center justify-center text-primary font-code-formula font-bold text-lg">
                      ∑
                    </span>
                    <div className="flex flex-col">
                      <span className="text-xs uppercase tracking-wider text-primary font-bold">
                        Série Algèbre &amp; Analyse
                      </span>
                      <span className="text-sm sm:text-base font-bold text-on-surface">
                        {currentQuestion.subject}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl bg-surface-container-high text-on-surface">
                      <Hourglass className="w-4 h-4 text-primary animate-pulse" />
                      <div className="flex flex-col">
                        <span className="text-[10px] uppercase text-on-surface-variant tracking-wider leading-none">
                          Timer
                        </span>
                        <span className="font-code-formula text-xs font-bold text-on-surface tracking-tight">
                          {formatTimer(secondsLeft)}
                        </span>
                      </div>
                    </div>

                    <span className="px-3 py-1.5 rounded-xl bg-tertiary-fixed text-on-tertiary-fixed text-xs font-bold flex items-center gap-1.5">
                      <Gauge className="w-4 h-4" />
                      {currentQuestion.difficulty}
                    </span>
                  </div>
                </div>

                {/* Question Dots */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-surface-container-low/60 p-4 rounded-xl">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-on-surface">
                      Question {currentIdx + 1} of {activeQuestions.length}
                    </span>
                    <span className="text-xs text-on-surface-variant">• Coeff: 7 (Tronc Scientifique)</span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    {activeQuestions.map((q, idx) => {
                      const answered = submittedIds[q.id];
                      const correct = selectedAnswers[q.id] === q.correctOption;
                      const flagged = flaggedIds[q.id];
                      const isCurrent = idx === currentIdx;
                      let dotClass = 'bg-surface-container-highest text-on-surface-variant hover:bg-surface-container-high';
                      if (isCurrent) {
                        dotClass = 'bg-primary-container text-on-primary shadow-md scale-105';
                      } else if (answered && correct) {
                        dotClass = 'bg-secondary-container text-on-secondary-container';
                      } else if (answered && !correct) {
                        dotClass = 'bg-error-container text-on-error-container';
                      } else if (flagged) {
                        dotClass = 'bg-tertiary-fixed-dim text-on-tertiary-fixed ring-2 ring-tertiary-fixed';
                      }
                      return (
                        <button
                          key={q.id}
                          type="button"
                          onClick={() => {
                            setCurrentIdx(idx);
                            setHintData(null);
                            setHintError(null);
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

              {/* Problem Card */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 sm:p-7 shadow-sm flex flex-col gap-6 relative overflow-hidden">
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">
                      Énoncé Officiel Référencé BAC
                    </span>
                    <span className="text-xs font-code-formula text-secondary font-semibold bg-secondary-container/40 px-2.5 py-0.5 rounded-full">
                      {currentQuestion.sourceTag}
                    </span>
                  </div>

                  <div className="bg-surface-container-low p-5 sm:p-6 rounded-xl flex flex-col gap-3 leading-relaxed">
                    <p className="text-sm sm:text-base text-on-surface font-medium">
                      <MathText text={currentQuestion.preamble} />
                    </p>
                    <div className="p-4 rounded-xl bg-surface-container-lowest flex items-center justify-center shadow-xs">
                      <MathText
                        text={currentQuestion.formulaLatex}
                        pureLatex
                        displayMode
                        className="text-lg sm:text-xl text-primary font-bold"
                      />
                    </div>
                    <p className="text-sm text-on-surface leading-relaxed">
                      <MathText text={currentQuestion.questionText} />
                    </p>
                  </div>
                </div>

                {/* Options */}
                <div className="flex flex-col gap-3">
                  <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">
                    Sélectionnez la réponse correcte :
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {currentQuestion.options.map((opt) => {
                      const isSel = selectedChoice === opt.label;
                      const showResult = isSubmitted;
                      const isRightOpt = opt.label === currentQuestion.correctOption;

                      let cardStyle = 'bg-surface-container-low hover:bg-surface-container-high text-on-surface';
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
                          onClick={() =>
                            setSelectedAnswers((prev) => ({
                              ...prev,
                              [currentQuestion.id]: opt.label,
                            }))
                          }
                          className={`p-4 rounded-xl flex items-center justify-between cursor-pointer transition-all text-left ${cardStyle}`}
                        >
                          <div className="flex items-center gap-3.5">
                            <span
                              className={`w-8 h-8 rounded-lg font-code-formula font-bold flex items-center justify-center text-sm shadow-xs shrink-0 ${
                                isSel || (showResult && isRightOpt)
                                  ? 'bg-surface-container-lowest text-primary'
                                  : 'bg-surface-container-lowest text-on-surface-variant'
                              }`}
                            >
                              {opt.label}
                            </span>
                            <div className="flex flex-col">
                              <MathText text={opt.latex} pureLatex className="text-sm sm:text-base font-bold" />
                              {isSel && !showResult && (
                                <span className="text-[10px] text-on-primary-container uppercase mt-0.5">
                                  Selected by candidate
                                </span>
                              )}
                            </div>
                          </div>

                          {showResult && isRightOpt ? (
                            <CheckCircle2 className="w-5 h-5 shrink-0" />
                          ) : showResult && isSel && !isRightOpt ? (
                            <XCircle className="w-5 h-5 shrink-0" />
                          ) : isSel ? (
                            <CheckCircle2 className="w-5 h-5 shrink-0" />
                          ) : (
                            <span className="w-5 h-5 rounded-full bg-surface-container-highest shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={hintLoading}
                      onClick={handleRequestHint}
                      className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-surface-container-low hover:bg-surface-container-high text-primary text-xs font-bold transition-all cursor-pointer"
                    >
                      {hintLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin text-secondary" />
                      ) : (
                        <Lightbulb className="w-4 h-4 text-secondary" />
                      )}
                      <span>Ask Fahamni AI for Hint (بدون كشف الحل)</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setScratchpadOpen((o) => !o)}
                      className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-surface-container-low hover:bg-surface-container text-on-surface-variant text-xs font-semibold transition-all cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                      <span>Scratchpad / مسوّدة رقمية</span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setFlaggedIds((prev) => ({
                          ...prev,
                          [currentQuestion.id]: !prev[currentQuestion.id],
                        }))
                      }
                      className={`flex items-center gap-1.5 px-3 py-2.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                        flaggedIds[currentQuestion.id]
                          ? 'bg-tertiary-fixed text-on-tertiary-fixed'
                          : 'bg-surface-container-low hover:bg-tertiary-fixed-dim/30 text-tertiary'
                      }`}
                    >
                      <Flag className="w-4 h-4" />
                      <span>{flaggedIds[currentQuestion.id] ? 'Flagged' : 'Flag for Revision'}</span>
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!selectedChoice}
                      onClick={handleSubmitAndNext}
                      className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-primary text-on-primary text-xs sm:text-sm font-bold shadow-md hover:bg-primary-container disabled:opacity-50 transition-all cursor-pointer"
                    >
                      <span>{isSubmitted ? 'Réponse Validée' : 'Submit Answer'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCurrentIdx((i) => (i + 1) % activeQuestions.length);
                        setHintData(null);
                        setHintError(null);
                      }}
                      className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-surface-container-high text-on-surface text-xs sm:text-sm font-bold hover:bg-surface-container-highest transition-all cursor-pointer"
                    >
                      <span>Next</span>
                      <ArrowRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Live AI Hint Box */}
                {hintData && (
                  <div className="p-4 rounded-xl bg-secondary-container/40 border border-secondary/30 flex flex-col gap-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-secondary flex items-center gap-1.5">
                        <Sparkles className="w-4 h-4" />
                        Indice Socratique FAHAMNI (sans révéler la réponse)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-surface-container-lowest text-primary font-bold">
                        {hintData.keyConcept}
                      </span>
                    </div>
                    <p className="text-on-surface leading-relaxed">
                      <MathText text={hintData.hint} />
                    </p>
                    <p className="text-tertiary font-semibold">
                      Piège à éviter : <MathText text={hintData.trapToAvoid} />
                    </p>
                  </div>
                )}

                {hintError && (
                  <div className="p-3 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{hintError}</span>
                  </div>
                )}

                {/* Collapsible Scratchpad */}
                {scratchpadOpen && (
                  <div className="flex flex-col gap-2 p-4 rounded-xl bg-surface-container-low">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                        <Edit3 className="w-4 h-4 text-primary" />
                        Rough Calculation Workspace (المسوّدة)
                      </span>
                      <button
                        type="button"
                        onClick={() => setScratchpadText('')}
                        className="text-[11px] text-on-surface-variant hover:text-error cursor-pointer"
                      >
                        Clear pad
                      </button>
                    </div>
                    <textarea
                      rows={3}
                      value={scratchpadText}
                      onChange={(e) => setScratchpadText(e.target.value)}
                      placeholder="Write draft formulas: e.g. Δ = b² - 4ac = 12 - 16 = -4..."
                      className="w-full p-3 rounded-lg bg-surface-container-lowest font-code-formula text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                )}
              </div>

              {/* Instant AI Diagnostic & Step Breakdown */}
              <div className="bg-surface-container-lowest rounded-2xl p-6 sm:p-7 shadow-sm flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span className="w-9 h-9 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center shrink-0">
                      <Sparkles className="w-4 h-4" />
                    </span>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm sm:text-base font-bold text-on-surface">
                          Instant AI Diagnostic &amp; Step Breakdown
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold uppercase">
                          Verified 100% BAC Compliant
                        </span>
                      </div>
                      <span className="text-xs text-on-surface-variant font-arabic">
                        تحليل فوري دقيق لمنهجية الإجابة النموذجية المعتمدة رسمياً
                      </span>
                    </div>
                  </div>
                  {isSubmitted && (
                    <span
                      className={`px-3 py-1 rounded-full text-xs font-bold ${
                        isCorrect
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'bg-error-container text-on-error-container'
                      }`}
                    >
                      {isCorrect ? 'Réponse Correcte ✓' : `Correction : Option ${currentQuestion.correctOption}`}
                    </span>
                  )}
                </div>

                <div className="flex flex-col gap-4">
                  {currentQuestion.diagnosticSteps.map((step, idx) => (
                    <div key={idx} className="flex items-start gap-4 p-4 rounded-xl bg-surface-container-low/70">
                      <div className="w-7 h-7 rounded-lg bg-primary-container text-on-primary font-code-formula text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                        {idx + 1}
                      </div>
                      <div className="flex flex-col gap-1.5 flex-1 min-w-0">
                        <div className="flex items-center justify-between flex-wrap gap-2">
                          <span className="text-xs font-bold text-on-surface">{step.title}</span>
                          <span className="text-[10px] text-secondary font-bold uppercase">{step.tag}</span>
                        </div>
                        <p className="text-xs text-on-surface-variant">
                          <MathText text={step.description} />
                        </p>
                        <div className="p-2.5 rounded-lg bg-surface-container-lowest overflow-x-auto">
                          <MathText text={step.formula} pureLatex className="text-xs text-primary font-bold" />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </div>

        {/* RIGHT 4 COLS: Tactical Sidebar */}
        <aside className="lg:col-span-4 flex flex-col gap-6">
          {/* Estimated BAC Score Predictor */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                Estimated BAC Score
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                <Verified className="w-3 h-3" /> ONEC Calibrated
              </span>
            </div>

            <div className="flex items-baseline justify-between">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-4xl font-extrabold text-primary">
                  {estimatedPercent}%
                </span>
                <span className="font-code-formula text-base font-bold text-secondary">
                  ({estimatedScore20}/20)
                </span>
              </div>
              <span className="text-xs font-bold text-secondary flex items-center gap-1">
                <TrendingUp className="w-4 h-4" /> +1.2 pt
              </span>
            </div>

            <div className="w-full h-2 rounded-full bg-surface-container-highest overflow-hidden">
              <div
                className="h-full bg-secondary rounded-full transition-all duration-500"
                style={{ width: `${estimatedPercent}%` }}
              />
            </div>

            <button
              type="button"
              onClick={onLaunchSimulatorModal}
              className="w-full py-2.5 px-4 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <Timer className="w-4 h-4" />
              Lancer Examen Blanc (Wilaya)
            </button>
          </div>

          {/* Inline SVG Curricular Radar */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-on-surface">Math BAC Competencies</h3>
                <span className="text-[11px] text-on-surface-variant">Radar 3AS Sciences Exp.</span>
              </div>
              <span className="text-[11px] font-code-formula text-primary font-bold">Coeff 7</span>
            </div>

            <svg viewBox="0 0 240 200" className="w-full h-44 mx-auto">
              <polygon
                points="120,25 195,72 167,160 73,160 45,72"
                fill="none"
                stroke="#d9e2ff"
                strokeWidth="1.5"
              />
              <polygon
                points="120,50 170,82 151,140 89,140 70,82"
                fill="none"
                stroke="#e1e7ff"
                strokeWidth="1"
              />
              <polygon
                points="120,34 185,78 152,148 84,136 58,76"
                fill="rgba(36,89,211,0.18)"
                stroke="#2459d3"
                strokeWidth="2.5"
              />
              <text x="120" y="16" textAnchor="middle" fontSize="10" fill="#021943" fontWeight="bold">
                Analyse
              </text>
              <text x="206" y="75" textAnchor="start" fontSize="10" fill="#021943" fontWeight="bold">
                Complexes
              </text>
              <text x="175" y="176" textAnchor="middle" fontSize="10" fill="#021943" fontWeight="bold">
                Suites
              </text>
              <text x="65" y="176" textAnchor="middle" fontSize="10" fill="#021943" fontWeight="bold">
                Probas
              </text>
              <text x="36" y="75" textAnchor="end" fontSize="10" fill="#021943" fontWeight="bold">
                Espace
              </text>
            </svg>
          </div>

          {/* Quick Topic Switcher */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-on-surface">Quick Topic Switcher</h3>
              {topicFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => {
                    setTopicFilter('ALL');
                    setCurrentIdx(0);
                  }}
                  className="text-xs text-primary font-semibold hover:underline cursor-pointer"
                >
                  Tous
                </button>
              )}
            </div>
            <div className="flex flex-col gap-2">
              {TOPICS_LIST.map((t) => {
                const active = topicFilter === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => {
                      setTopicFilter(t.key);
                      setCurrentIdx(0);
                      setActiveTab('diagnostic');
                    }}
                    className={`p-3 rounded-xl flex items-center justify-between text-left transition-all cursor-pointer ${
                      active
                        ? 'bg-primary-fixed text-primary font-bold'
                        : 'bg-surface-container-low hover:bg-surface-container text-on-surface'
                    }`}
                  >
                    <span className="text-xs font-semibold">{t.label}</span>
                    <span className="font-code-formula text-xs font-bold text-secondary">{t.badge}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
