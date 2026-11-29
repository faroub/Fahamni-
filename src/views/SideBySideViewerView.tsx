import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Bookmark,
  Bot,
  CheckCircle,
  Columns,
  Download,
  FileText,
  Lightbulb,
  Loader2,
  Maximize2,
  Minus,
  Plus,
  SendHorizontal,
  Sliders,
  Sparkles,
  StickyNote,
  Timer,
  Verified,
  X,
} from 'lucide-react';
import { EXAM_ARCHIVE_PAPERS } from '../data/curriculumData';
import { TutorStructuredResponse } from '../types';
import { MathText } from '../components/MathText';

interface SideBySideViewerViewProps {
  paperId: string;
  initialMode?: 'split' | 'pdf' | 'ai';
  isMastered: boolean;
  onToggleMastered: (paperId: string) => void;
  onBackToArchive: () => void;
  onOpenSimulatorForSubject: (subject: string) => void;
}

export const SideBySideViewerView: React.FC<SideBySideViewerViewProps> = ({
  paperId,
  initialMode = 'split',
  isMastered,
  onToggleMastered,
  onBackToArchive,
  onOpenSimulatorForSubject,
}) => {
  const paper = useMemo(
    () => EXAM_ARCHIVE_PAPERS.find((p) => p.id === paperId) ?? EXAM_ARCHIVE_PAPERS[0],
    [paperId]
  );

  const [viewMode, setViewMode] = useState<'split' | 'pdf' | 'ai'>(initialMode);
  const [zoom, setZoom] = useState(100);
  const [activePage, setActivePage] = useState(1);
  const [bookmarked, setBookmarked] = useState(false);

  const allQuestions = useMemo(
    () => paper.exercises.flatMap((ex) => ex.questions.map((q) => ({ ex, q }))),
    [paper]
  );

  const defaultFocusId =
    allQuestions.find((item) => item.q.id === 'ex2-q2b')?.q.id ?? allQuestions[0]?.q.id ?? '';
  const [selectedQuestionId, setSelectedQuestionId] = useState<string>(defaultFocusId);

  const selectedEntry = useMemo(
    () => allQuestions.find((item) => item.q.id === selectedQuestionId) ?? allQuestions[0],
    [allQuestions, selectedQuestionId]
  );

  const [companionTab, setCompanionTab] = useState<'steps' | 'bareme' | 'traps'>('steps');
  const [stickyNote, setStickyNote] = useState(
    "Attention à la puissance 2024, utiliser la formule de Moivre ou forme exponentielle $(2e^{i\\frac{\\pi}{6}})^{2024}$. Réduire modulo $2\\pi$."
  );
  const [showStickyNote, setShowStickyNote] = useState(true);

  const [aiQuestionInput, setAiQuestionInput] = useState('');
  const [aiFollowUp, setAiFollowUp] = useState<TutorStructuredResponse | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const handleDownloadOpec = () => {
    const content = [
      `FAHAMNI — Dépôt Officiel ONEC`,
      `${paper.sujetLabel} | ${paper.branch} | Coeff ${paper.coeff} | ${paper.duration}`,
      `Centre: ${paper.wilayaCenter}`,
      '',
      ...paper.exercises.flatMap((ex) => [
        `=== ${ex.arabicLabel}: ${ex.title} (${ex.points}) ===`,
        ex.preambleArabic,
        ...ex.questions.map(
          (q) =>
            `  Q${q.number} [${q.points}]: ${q.arabicPrompt} / ${q.frenchPrompt}\n    Note inspecteur: ${q.inspectorNote}`
        ),
        '',
      ]),
    ].join('\n');

    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${paper.id}-ONEC-FAHAMNI.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleAskCompanion = async (customPrompt?: string) => {
    const prompt = (customPrompt ?? aiQuestionInput).trim();
    if (!prompt || !selectedEntry) return;
    setAiLoading(true);
    setAiError(null);
    if (!customPrompt) setAiQuestionInput('');

    try {
      const response = await fetch('/api/tutor/solve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: prompt,
          subject: paper.subjectKey,
          dialect: 'fr',
          tone: 'direct',
          examContext: `${paper.sujetLabel} — ${selectedEntry.ex.title} — Question ${selectedEntry.q.number}: ${selectedEntry.q.arabicPrompt} (${selectedEntry.q.frenchPrompt})`,
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `Server error (${response.status})`);
      }
      setAiFollowUp(data as TutorStructuredResponse);
      setCompanionTab('steps');
    } catch (err) {
      setAiError(err instanceof Error ? err.message : "Impossible d'interroger FAHAMNI AI.");
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="flex flex-col w-full">
      {/* Sticky Sub-Header Controller */}
      <div className="sticky top-16 z-30 bg-surface-container-lowest/95 backdrop-blur-md shadow-sm">
        <div className="px-6 py-2.5 flex flex-wrap items-center justify-between gap-4 border-b border-surface-container">
          <div className="flex items-center gap-2 text-xs text-on-surface-variant min-w-0">
            <button
              type="button"
              onClick={onBackToArchive}
              className="hover:text-primary transition-colors flex items-center gap-1 cursor-pointer font-medium"
            >
              <Archive className="w-3.5 h-3.5" />
              Archive
            </button>
            <span>/</span>
            <span className="font-semibold">{paper.program} {paper.year}</span>
            <span>/</span>
            <span className="text-on-surface font-semibold truncate">{paper.sujetLabel}</span>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <span className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-secondary" />
              ONEC Barème Certifié {paper.year}
            </span>
            <span className="px-2.5 py-1 rounded-full bg-surface-container text-on-surface text-[11px] font-semibold">
              {paper.wilayaCenter}
            </span>
          </div>
        </div>

        <div className="px-6 py-3 bg-surface-container-lowest flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center font-code-formula text-lg font-bold shadow-xs shrink-0">
              ∑
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base text-on-surface font-bold tracking-tight">{paper.sujetLabel}</h1>
                <span className="px-2 py-0.5 rounded-full bg-primary-fixed text-on-primary-fixed-variant text-[10px] font-bold tracking-wider uppercase">
                  3AS {paper.branch}
                </span>
              </div>
              <div className="flex items-center gap-3 text-xs text-on-surface-variant">
                <span className="flex items-center gap-1">
                  <Sliders className="w-3 h-3" /> Coeff: <strong>{paper.coeff}</strong>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1">
                  <Timer className="w-3 h-3" /> Durée: <strong>{paper.duration}</strong>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1 text-secondary font-semibold">
                  <Verified className="w-3 h-3" /> Barème Officiel 20/20
                </span>
              </div>
            </div>
          </div>

          {/* Layout Mode Toggle */}
          <div className="flex items-center gap-1 p-1 rounded-xl bg-surface-container-low shadow-inner">
            {(
              [
                { id: 'split', label: 'Side-by-Side', icon: Columns },
                { id: 'pdf', label: 'PDF Seul', icon: FileText },
                { id: 'ai', label: 'Mode Résolution AI', icon: Bot },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setViewMode(m.id)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                    viewMode === m.id
                      ? 'bg-surface-container-lowest text-primary font-semibold shadow-sm'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {/* Utilities */}
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center bg-surface-container-low rounded-lg p-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(80, z - 10))}
                title="Zoom Out"
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
              >
                <Minus className="w-4 h-4" />
              </button>
              <span className="font-code-formula text-xs font-semibold text-on-surface px-2">{zoom}%</span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(130, z + 10))}
                title="Zoom In"
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
              >
                <Plus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(100)}
                title="Reset Zoom"
                className="p-1.5 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => setBookmarked((b) => !b)}
              title="Bookmark Paper"
              className={`p-2 rounded-lg transition-all cursor-pointer ${
                bookmarked
                  ? 'bg-primary-fixed text-primary'
                  : 'bg-surface-container-low text-on-surface-variant hover:text-primary'
              }`}
            >
              <Bookmark className={`w-4 h-4 ${bookmarked ? 'fill-current' : ''}`} />
            </button>

            <button
              type="button"
              onClick={handleDownloadOpec}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4 text-primary" />
              <span>Télécharger (ONEC)</span>
            </button>

            <button
              type="button"
              onClick={() => onToggleMastered(paper.id)}
              className={`flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold transition-all shadow-xs cursor-pointer whitespace-nowrap ${
                isMastered
                  ? 'bg-secondary-container text-on-secondary-container'
                  : 'bg-secondary text-on-secondary hover:bg-secondary/90'
              }`}
            >
              <CheckCircle className="w-4 h-4" />
              <span>{isMastered ? 'Maîtrisé ✓' : 'Marquer Maîtrisé'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Canvas */}
      <div className="w-full px-4 lg:px-6 py-6 max-w-[1720px] mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* LEFT PANEL: Authentic Algerian ONEC Exam Sheet */}
          {viewMode !== 'ai' && (
            <section
              className={`${viewMode === 'pdf' ? 'lg:col-span-12 max-w-4xl mx-auto w-full' : 'lg:col-span-6'} flex flex-col gap-4`}
            >
              <div className="flex items-center justify-between px-4 py-2.5 rounded-xl bg-surface-container-lowest shadow-sm">
                <div className="flex items-center gap-2.5">
                  <FileText className="w-4 h-4 text-primary" />
                  <span className="text-xs font-bold text-on-surface">SUJET 1 / 2</span>
                  <span className="text-on-surface-variant">•</span>
                  <span className="text-xs text-on-surface-variant">
                    {paper.exercises.length} Exercices Interactifs (Cliquez sur une question)
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {[1, 2, 3, 4].map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setActivePage(p)}
                      className={`px-2 py-1 rounded text-xs font-code-formula transition-colors cursor-pointer ${
                        activePage === p
                          ? 'font-bold bg-primary text-on-primary shadow-xs'
                          : 'text-on-surface-variant hover:bg-surface-container'
                      }`}
                    >
                      P.{p}
                    </button>
                  ))}
                </div>
              </div>

              <div
                style={{ fontSize: `${zoom}%` }}
                className="relative bg-surface-container-lowest rounded-2xl p-6 sm:p-8 lg:p-10 shadow-[0_4px_24px_rgba(2,25,67,0.06)] min-h-[820px] transition-all overflow-hidden"
              >
                {/* Ministry Watermark */}
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-[0.035] select-none">
                  <div className="w-80 h-80 rounded-full border-[20px] border-on-surface flex items-center justify-center text-center text-2xl font-bold font-arabic">
                    الجمهورية الجزائرية
                    <br />
                    ONEC {paper.program} {paper.year}
                  </div>
                </div>

                {/* Official Header */}
                <header className="text-center pb-6 mb-6 relative z-10 border-b border-surface-container">
                  <p className="text-sm font-bold text-on-surface font-arabic">
                    الجمهورية الجزائرية الديمقراطية الشعبية
                  </p>
                  <p className="text-xs font-medium text-on-surface-variant mt-0.5 font-arabic">
                    وزارة التربية الوطنية — الديوان الوطني للامتحانات والمسابقات
                  </p>
                  <div className="mt-4 flex flex-col gap-1.5 bg-surface-container-low/70 p-3 rounded-xl text-xs">
                    <div className="flex items-center justify-between font-bold text-on-surface px-2">
                      <span className="font-arabic">امتحان {paper.program} • دورة {paper.year}</span>
                      <span>{paper.session}</span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between text-on-surface-variant px-2 pt-1 gap-2">
                      <span>
                        الشعبة: <strong>{paper.branch}</strong>
                      </span>
                      <span>
                        المادة: <strong>{paper.subjectKey}</strong>
                      </span>
                      <span>
                        المدة: <strong>{paper.duration}</strong>
                      </span>
                    </div>
                  </div>
                  <div className="mt-4 inline-block px-4 py-1 rounded-full bg-surface-container-high text-primary text-xs font-bold font-arabic">
                    الموضوع الأول (على المترشح أن يختار أحد الموضوعين)
                  </div>
                </header>

                {/* Interactive Exercises */}
                <div className="flex flex-col gap-6 relative z-10">
                  {paper.exercises.map((ex) => {
                    const exHasActive = ex.questions.some((q) => q.id === selectedQuestionId);
                    return (
                      <article
                        key={ex.id}
                        className={`relative p-5 rounded-2xl transition-all ${
                          exHasActive
                            ? 'bg-surface-bright shadow-[0_2px_16px_rgba(36,89,211,0.08)] ring-2 ring-primary/40'
                            : 'bg-surface-container-low/60'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                          <div className="flex items-center gap-2">
                            <span className="px-2.5 py-1 rounded-md bg-primary-container text-on-primary font-code-formula text-xs font-bold">
                              {ex.arabicLabel} ({ex.points})
                            </span>
                            <span className="text-sm text-on-surface font-bold">{ex.title}</span>
                          </div>
                          {exHasActive && (
                            <span className="px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold flex items-center gap-1">
                              <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
                              Focus Actif Fahamni
                            </span>
                          )}
                        </div>

                        <div className="text-sm text-on-surface leading-relaxed mb-4">
                          <p className="font-arabic text-right leading-relaxed" dir="rtl">
                            <MathText text={ex.preambleArabic} />
                          </p>
                          {ex.preambleFormulaLatex && (
                            <div className="p-3 my-2 bg-surface-container-low rounded-xl text-center font-bold text-primary">
                              <MathText text={ex.preambleFormulaLatex} pureLatex displayMode />
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col gap-2.5">
                          {ex.questions.map((q) => {
                            const isSelected = q.id === selectedQuestionId;
                            return (
                              <div
                                key={q.id}
                                role="button"
                                tabIndex={0}
                                onClick={() => {
                                  setSelectedQuestionId(q.id);
                                  setAiFollowUp(null);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    setSelectedQuestionId(q.id);
                                    setAiFollowUp(null);
                                  }
                                }}
                                className={`relative p-3.5 rounded-xl cursor-pointer transition-all ${
                                  isSelected
                                    ? 'bg-surface-container-high/70 shadow-xs'
                                    : 'hover:bg-surface-container-low'
                                }`}
                              >
                                {isSelected && (
                                  <div className="absolute left-0 top-3 bottom-3 w-1.5 bg-primary-container rounded-r-full" />
                                )}
                                <div className="flex items-start justify-between gap-3 pl-1">
                                  <div className="flex items-start gap-2.5">
                                    <span className="font-bold font-code-formula text-primary text-sm mt-0.5 shrink-0">
                                      {q.number}
                                    </span>
                                    <div className="flex flex-col">
                                      <span className="text-on-surface font-semibold text-sm font-arabic leading-relaxed">
                                        <MathText text={q.arabicPrompt} />
                                      </span>
                                      <span className="text-xs text-on-surface-variant mt-1">
                                        <MathText text={q.frenchPrompt} />
                                      </span>
                                    </div>
                                  </div>
                                  <div className="flex flex-col items-end gap-1 shrink-0">
                                    <span
                                      className={`font-code-formula text-xs font-bold px-2 py-0.5 rounded ${
                                        isSelected
                                          ? 'bg-primary text-on-primary'
                                          : 'bg-surface-container text-on-surface-variant'
                                      }`}
                                    >
                                      [{q.points}]
                                    </span>
                                    {isSelected && (
                                      <span className="text-[10px] text-primary font-bold">Sélectionné</span>
                                    )}
                                  </div>
                                </div>

                                {isSelected && showStickyNote && (
                                  <div
                                    onClick={(e) => e.stopPropagation()}
                                    className="mt-3 p-2.5 rounded-lg bg-tertiary-fixed text-on-tertiary-fixed flex items-start gap-2 shadow-xs text-xs"
                                  >
                                    <StickyNote className="w-4 h-4 text-tertiary mt-0.5 shrink-0" />
                                    <div className="flex-1 flex flex-col gap-1">
                                      <span className="font-bold">Ma Note de révision:</span>
                                      <textarea
                                        rows={2}
                                        value={stickyNote}
                                        onChange={(e) => setStickyNote(e.target.value)}
                                        className="w-full bg-surface-container-lowest/70 rounded p-1.5 text-xs text-on-tertiary-fixed focus:outline-none"
                                      />
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => setShowStickyNote(false)}
                                      className="text-tertiary hover:text-on-tertiary-fixed cursor-pointer"
                                    >
                                      <X className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            </section>
          )}

          {/* RIGHT PANEL: FAHAMNI AI Companion */}
          {viewMode !== 'pdf' && selectedEntry && (
            <aside
              className={`${viewMode === 'ai' ? 'lg:col-span-12 max-w-4xl mx-auto w-full' : 'lg:col-span-6'} flex flex-col gap-4 lg:sticky lg:top-44`}
            >
              <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-container pb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center shrink-0">
                      <Bot className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="text-base font-bold text-on-surface">
                        Inspecteur Pédagogique FAHAMNI
                      </h2>
                      <p className="text-xs text-on-surface-variant">
                        Focus :{' '}
                        <strong className="text-primary">
                          {selectedEntry.ex.arabicLabel} — Question {selectedEntry.q.number}
                        </strong>{' '}
                        ({selectedEntry.q.points})
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenSimulatorForSubject(paper.subjectKey)}
                    className="px-3 py-1.5 rounded-lg bg-primary-fixed text-primary text-xs font-bold hover:bg-primary-fixed-dim transition-colors cursor-pointer"
                  >
                    Simuler en BAC Blanc →
                  </button>
                </div>

                {/* Tabs */}
                <div className="flex items-center gap-1.5 bg-surface-container-low p-1 rounded-xl overflow-x-auto">
                  {[
                    { id: 'steps' as const, label: 'Résolution Neural Pas-à-Pas' },
                    { id: 'bareme' as const, label: 'سلم التنقيط الوزاري (Barème)' },
                    { id: 'traps' as const, label: 'فخاخ شائعة (Pièges BAC)' },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCompanionTab(tab.id)}
                      className={`px-3 py-2 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                        companionTab === tab.id
                          ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                          : 'text-on-surface-variant hover:text-on-surface font-medium'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {/* Tab Content */}
                {companionTab === 'steps' && (
                  <div className="flex flex-col gap-3.5 max-h-[540px] overflow-y-auto pr-1">
                    {aiFollowUp ? (
                      <div className="p-4 rounded-xl bg-primary-fixed/30 border border-primary/20 flex flex-col gap-3">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-bold text-primary flex items-center gap-1.5">
                            <Sparkles className="w-4 h-4" />
                            Réponse Live Gemini 4 Hydrogen
                          </span>
                          <button
                            type="button"
                            onClick={() => setAiFollowUp(null)}
                            className="text-xs text-primary font-semibold hover:underline cursor-pointer"
                          >
                            Revenir au corrigé ONEC
                          </button>
                        </div>
                        <p className="text-xs sm:text-sm text-on-surface leading-relaxed">
                          <MathText text={aiFollowUp.intro} />
                        </p>
                        {aiFollowUp.steps.map((st, idx) => (
                          <div key={idx} className="p-3 rounded-lg bg-surface-container-lowest shadow-xs flex flex-col gap-1.5">
                            <span className="text-xs font-bold text-primary">{st.title}</span>
                            <p className="text-xs text-on-surface-variant">
                              <MathText text={st.explanation} />
                            </p>
                            {st.formulaLatex && (
                              <div className="p-2 rounded bg-surface-container-low overflow-x-auto">
                                <MathText text={st.formulaLatex} pureLatex className="text-xs text-primary font-bold" />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      selectedEntry.q.steps.map((step, idx) => (
                        <div
                          key={idx}
                          className="p-4 rounded-xl bg-surface-container-low/80 flex flex-col gap-2"
                        >
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="text-xs font-bold text-on-surface">{step.title}</span>
                            <span className="px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                              {step.badge}
                            </span>
                          </div>
                          <p className="text-xs text-on-surface-variant leading-relaxed">
                            <MathText text={step.explanation} />
                          </p>
                          <div className="p-3 rounded-lg bg-surface-container-lowest overflow-x-auto shadow-xs">
                            <MathText
                              text={step.formulaLatex}
                              pureLatex
                              className="text-xs sm:text-sm font-bold text-primary"
                            />
                          </div>
                        </div>
                      ))
                    )}

                    <div className="p-3.5 rounded-xl bg-surface-container-low flex items-start gap-2.5 text-xs">
                      <Lightbulb className="w-4 h-4 text-secondary shrink-0 mt-0.5" />
                      <div className="text-on-surface-variant leading-relaxed">
                        <strong className="text-on-surface block mb-0.5">Note de l&apos;Inspecteur Pédagogique :</strong>
                        <MathText text={selectedEntry.q.inspectorNote} />
                      </div>
                    </div>
                  </div>
                )}

                {companionTab === 'bareme' && (
                  <div className="flex flex-col gap-3">
                    {selectedEntry.q.baremeBreakdown.map((b, i) => (
                      <div
                        key={i}
                        className="p-3.5 rounded-xl bg-surface-container-low flex items-center justify-between gap-3"
                      >
                        <div>
                          <p className="text-xs font-bold text-on-surface">{b.step}</p>
                          <p className="text-[11px] text-on-surface-variant">{b.note}</p>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-primary-fixed text-primary font-code-formula text-xs font-bold shrink-0">
                          {b.pts}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {companionTab === 'traps' && (
                  <div className="flex flex-col gap-3">
                    {selectedEntry.q.commonTraps.map((trap, i) => (
                      <div
                        key={i}
                        className="p-3.5 rounded-xl bg-error-container/40 text-on-error-container flex items-start gap-2.5 text-xs leading-relaxed"
                      >
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <MathText text={trap} />
                      </div>
                    ))}
                  </div>
                )}

                {/* Quick AI Triggers & Contextual Input */}
                <div className="flex flex-col gap-2.5 pt-2 border-t border-surface-container">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      'Expliquer cette question en Darija',
                      'Donner une méthode alternative plus rapide',
                      'Générer une question d’entraînement similaire',
                    ].map((quick) => (
                      <button
                        key={quick}
                        type="button"
                        disabled={aiLoading}
                        onClick={() => handleAskCompanion(quick)}
                        className="px-2.5 py-1 rounded-full bg-surface-container-low hover:bg-surface-container text-[11px] font-semibold text-primary transition-colors cursor-pointer"
                      >
                        {quick}
                      </button>
                    ))}
                  </div>

                  {aiError && (
                    <div className="p-2.5 rounded-lg bg-error-container text-on-error-container text-xs flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{aiError}</span>
                    </div>
                  )}

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={aiQuestionInput}
                      onChange={(e) => setAiQuestionInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAskCompanion();
                        }
                      }}
                      placeholder={`Posez une question sur Q${selectedEntry.q.number}...`}
                      className="flex-1 h-10 px-3.5 rounded-xl bg-surface-container-low text-xs text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                    <button
                      type="button"
                      disabled={aiLoading || !aiQuestionInput.trim()}
                      onClick={() => handleAskCompanion()}
                      className="h-10 px-4 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary disabled:opacity-50 flex items-center gap-1.5 cursor-pointer shrink-0"
                    >
                      {aiLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <SendHorizontal className="w-4 h-4" />}
                      <span>Analyser</span>
                    </button>
                  </div>
                </div>
              </div>
            </aside>
          )}
        </div>
      </div>
    </div>
  );
};
