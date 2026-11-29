import React, { useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Check,
  CheckCircle2,
  Clock,
  Filter,
  GitBranch,
  History,
  Play,
  RefreshCw,
  Scale,
  Sparkles,
  Verified,
  Wand2,
} from 'lucide-react';
import { SUBJECT_ROADMAPS } from '../data/curriculumData';
import { PageId } from '../types';
import { MathText } from '../components/MathText';

interface LearningRoadmapViewProps {
  onAskTutorTopic: (prompt: string, subject: string) => void;
  onNavigate: (page: PageId) => void;
}

export const LearningRoadmapView: React.FC<LearningRoadmapViewProps> = ({
  onAskTutorTopic,
  onNavigate,
}) => {
  const [viewMode, setViewMode] = useState<'tree' | 'timeline' | 'queue' | 'coeffs'>('tree');
  const [selectedSubjectKey, setSelectedSubjectKey] = useState('maths');
  const [onlyPending, setOnlyPending] = useState(false);
  const [rebalancingNote, setRebalancingNote] = useState<string | null>(null);
  const [queueItems, setQueueItems] = useState([
    {
      id: 'eb1',
      title: 'Croissances Comparées ln(x) / x^n',
      subject: 'Maths • Coeff 7',
      due: 'Rappel J+7 (Ebbinghaus)',
      done: false,
    },
    {
      id: 'eb2',
      title: 'Équation différentielle dipôle RC',
      subject: 'Physique • Coeff 5',
      due: 'Rappel J+3 Urgent',
      done: false,
    },
    {
      id: 'eb3',
      title: 'Transcription & Maturation ARNm',
      subject: 'Sciences Nat. • Coeff 6',
      due: 'Rappel J+14',
      done: true,
    },
  ]);

  const activeSubject =
    SUBJECT_ROADMAPS.find((s) => s.key === selectedSubjectKey) ?? SUBJECT_ROADMAPS[0];

  const displayedUnits = onlyPending
    ? activeSubject.units.filter((u) => u.status !== 'mastered')
    : activeSubject.units;

  const handleRebalanceAi = () => {
    setRebalancingNote(
      `Arbre réajusté : +45 min allouées à "${activeSubject.fullName}" (Coeff ${activeSubject.coeff}) et priorité placée sur les unités en cours avant le BAC Blanc de Mai.`
    );
  };

  return (
    <div className="px-6 lg:px-12 py-8 flex flex-col gap-8 max-w-[1600px] mx-auto w-full">
      {/* TOP COGNITIVE ENGINE HEADER */}
      <div className="relative overflow-hidden rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm">
        <div className="absolute -right-24 -top-24 w-96 h-96 rounded-full bg-surface-variant opacity-40 blur-3xl pointer-events-none" />
        <div className="absolute left-1/3 -bottom-20 w-80 h-80 rounded-full bg-secondary-container opacity-25 blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6 pb-6">
          <div className="flex flex-col gap-2 max-w-3xl">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-inverse-surface text-inverse-on-surface text-xs font-semibold">
                <span className="w-2 h-2 rounded-full bg-secondary-fixed animate-pulse" />
                FAHAMNI NEURAL CORE v4.2
              </span>
              <span className="px-3 py-1 rounded-full bg-surface-container text-primary text-xs font-bold tracking-wide">
                3AS • SCIENCES EXPÉRIMENTALES
              </span>
              <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-semibold">
                OFFICIEL MINISTÈRE &amp; ONEC
              </span>
            </div>

            <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface tracking-tight mt-1">
              My Learning Path &amp; Personalized BAC Roadmap
              <span className="block text-xl sm:text-2xl text-primary font-bold mt-1 font-arabic">
                مساري التعليمي وخريطة طريق البكالوريا الذكية
              </span>
            </h1>

            <p className="text-sm text-on-surface-variant leading-relaxed">
              AI Autonomous Planner has sequenced <span className="text-on-surface font-semibold">142 curricular units</span> across 7 subjects with high computational weighting on{' '}
              <span className="text-primary font-semibold">Coeff 7 (Maths)</span> and{' '}
              <span className="text-secondary font-semibold">Coeff 6 (Sciences Naturelles)</span>.
            </p>
          </div>

          <div className="flex sm:flex-row lg:flex-col items-start lg:items-end justify-between gap-4 shrink-0 bg-surface-container-low p-5 rounded-2xl">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shadow-sm shrink-0">
                <Verified className="w-6 h-6" />
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-on-surface-variant uppercase font-semibold">
                  Objectif Algorithmique
                </span>
                <span className="text-base text-on-surface font-bold">Mention Très Bien</span>
                <span className="font-code-formula text-xs text-primary font-bold">Cible: ≥ 16.50 / 20</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-on-surface-variant">Session Juin 2025:</span>
              <span className="text-xs px-2.5 py-1 rounded-lg bg-surface-container-highest text-on-surface font-bold font-code-formula">
                84 Jours Restants
              </span>
            </div>
          </div>
        </div>

        {/* Segmented Modes */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-surface-container-low/60 -mx-6 -mb-6 lg:-mx-8 lg:-mb-8 px-6 lg:px-8 py-3.5 relative z-10">
          <div className="inline-flex p-1 rounded-xl bg-surface-container-lowest shadow-sm gap-1 overflow-x-auto max-w-full no-scrollbar">
            {[
              { id: 'tree' as const, label: 'Visual Syllabus Tree (شجرة المنهاج)', icon: GitBranch },
              { id: 'timeline' as const, label: 'Milestone Timeline (الخط الزمني)', icon: Clock },
              { id: 'queue' as const, label: 'Daily Revision Queue (قائمة المهام)', icon: CheckCircle2 },
              { id: 'coeffs' as const, label: 'Coefficient Planner (المعاملات)', icon: Scale },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setViewMode(tab.id)}
                  className={`px-4 py-2 rounded-lg text-xs flex items-center gap-2 whitespace-nowrap transition-all cursor-pointer ${
                    viewMode === tab.id
                      ? 'bg-primary-container text-on-primary font-semibold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-low font-medium'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {tab.label}
                </button>
              );
            })}
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="text-on-surface-variant">Dernière synchronisation IA:</span>
            <span className="font-code-formula text-secondary font-bold">Il y a 4 min</span>
          </div>
        </div>
      </div>

      {/* MAIN TWO-COLUMN WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-8 flex flex-col gap-8">
          {/* ACTIVE SPRINT CARD */}
          <div className="rounded-3xl bg-gradient-to-br from-primary-container via-primary to-inverse-surface text-on-primary p-7 lg:p-8 shadow-lg relative overflow-hidden">
            <div className="relative z-10 flex flex-col gap-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-3 py-1 rounded-full bg-on-primary/20 text-on-primary text-xs font-bold uppercase tracking-wider">
                    Sprint Actif • Semaine 12 / 24
                  </span>
                  <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold">
                    <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-ping" />
                    Pace: +2 Jours d&apos;avance ONEC
                  </span>
                </div>
                <span className="font-code-formula text-xs text-on-primary-container font-semibold">
                  Taux d&apos;accomplissement: 68%
                </span>
              </div>

              <div className="flex flex-col gap-2">
                <span className="text-secondary-container uppercase tracking-widest text-[11px] font-bold">
                  Double Objectif Prioritaire BAC
                </span>
                <h2 className="text-xl sm:text-2xl text-on-primary font-bold tracking-tight">
                  Fonctions Numériques &amp; T.V.I (Maths) + Synthèse Protéique &amp; Traduction (Sciences)
                </h2>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex justify-between items-center text-xs text-on-primary-container">
                  <span>Progression du Sprint</span>
                  <span className="font-bold text-on-primary">5 de 8 Jalons Validés par Fahamni AI</span>
                </div>
                <div className="w-full h-2.5 bg-on-primary/15 rounded-full overflow-hidden p-0.5">
                  <div className="h-full bg-secondary-fixed rounded-full w-[68%]" />
                </div>
              </div>

              <div className="bg-surface-container-lowest/10 backdrop-blur-xl rounded-2xl p-4 lg:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="w-10 h-10 rounded-xl bg-on-primary text-primary flex items-center justify-center shrink-0 font-code-formula font-bold">
                    U4
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[11px] text-on-primary-container uppercase tracking-wide">
                      Module Actif en Cours • Cours &amp; Résolution Algorithmique
                    </span>
                    <span className="text-sm sm:text-base text-on-primary font-bold">
                      Théorème des Valeurs Intermédiaires (T.V.I) &amp; Dérivation
                    </span>
                    <span className="text-on-primary/80 text-xs mt-0.5">
                      Estimation IA: 35 min • Détection automatique d&apos;erreur de signe
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onAskTutorTopic(
                      'Reprenons le module Théorème des Valeurs Intermédiaires (T.V.I.) avec un exercice progressif type BAC.',
                      'Maths (رياضيات)'
                    )
                  }
                  className="px-5 py-2.5 rounded-xl bg-secondary-fixed text-on-secondary-fixed hover:bg-secondary-fixed-dim transition-all text-xs font-bold flex items-center justify-center gap-2 shadow-sm shrink-0 cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  Reprendre avec l&apos;IA
                </button>
              </div>
            </div>
          </div>

          {viewMode === 'coeffs' ? (
            <div className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-5">
              <h3 className="text-lg font-bold text-on-surface">
                Planificateur par Coefficients Officiels (Total Coeff = 31)
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {SUBJECT_ROADMAPS.map((s) => {
                  const hoursPerWeek = Math.max(2, Math.round(s.coeff * 1.1));
                  return (
                    <div key={s.key} className="p-4 rounded-2xl bg-surface-container-low flex items-center justify-between">
                      <div>
                        <span className="text-xs font-bold text-primary">COEFF {s.coeff}</span>
                        <h4 className="text-sm font-bold text-on-surface">{s.fullName}</h4>
                        <span className="text-xs text-on-surface-variant">
                          Allocation IA : <strong>{hoursPerWeek}h / semaine</strong>
                        </span>
                      </div>
                      <span className="font-code-formula text-lg font-bold text-secondary">{s.progress}%</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : viewMode === 'timeline' ? (
            <div className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-5">
              <h3 className="text-lg font-bold text-on-surface">
                Calendrier Stratégique Vers le BAC Juin 2025
              </h3>
              <div className="flex flex-col gap-4">
                {[
                  { phase: 'Phase 1 • Mars — Avril', title: 'Clôture du programme & Intégrales / Immunologie', status: 'En Cours (68%)' },
                  { phase: 'Phase 2 • Mai 2025', title: 'Série BAC Blanc Inter-Wilayas (Alger, Sétif, Oran)', status: 'À Venir • J-32' },
                  { phase: 'Phase 3 • 1–14 Juin 2025', title: 'Sprint Final Annales 2018–2024 & Répétition Espacée', status: 'Planifié ONEC' },
                ].map((m) => (
                  <div key={m.phase} className="p-4 rounded-2xl bg-surface-container-low flex items-center justify-between gap-4">
                    <div>
                      <span className="text-xs font-bold text-primary">{m.phase}</span>
                      <p className="text-sm font-bold text-on-surface mt-0.5">{m.title}</p>
                    </div>
                    <span className="px-3 py-1 rounded-full bg-surface-container-lowest text-xs font-bold text-secondary shrink-0">
                      {m.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <>
              {/* Horizontal Subjects Selector */}
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold text-on-surface tracking-tight">
                      Curricular Trackers by Subject
                    </h3>
                    <p className="text-xs text-on-surface-variant">
                      Hiérarchisation officielle selon les coefficients du baccalauréat algérien.
                    </p>
                  </div>
                  <span className="text-xs font-bold text-primary bg-surface-container px-2.5 py-1 rounded-md">
                    3AS Sci. Expérimentales
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
                  {SUBJECT_ROADMAPS.map((subj) => {
                    const active = subj.key === selectedSubjectKey;
                    const badgeStyle =
                      subj.accentColor === 'secondary'
                        ? 'bg-secondary-container text-on-secondary-container'
                        : subj.accentColor === 'error'
                          ? 'bg-error-container text-on-error-container'
                          : 'bg-primary-fixed text-on-primary-fixed';
                    const barStyle =
                      subj.accentColor === 'secondary'
                        ? 'bg-secondary'
                        : subj.accentColor === 'error'
                          ? 'bg-error'
                          : 'bg-primary';
                    return (
                      <button
                        key={subj.key}
                        type="button"
                        onClick={() => setSelectedSubjectKey(subj.key)}
                        className={`flex flex-col items-start p-3.5 rounded-2xl bg-surface-container-lowest shadow-xs text-left transition-all cursor-pointer ${
                          active ? 'ring-2 ring-primary' : 'hover:bg-surface-container-low'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full mb-1">
                          <span className={`font-code-formula text-[10px] font-bold px-1.5 py-0.5 rounded ${badgeStyle}`}>
                            COEFF {subj.coeff}
                          </span>
                          <span className="font-code-formula text-xs text-primary font-bold">{subj.progress}%</span>
                        </div>
                        <span
                          dir={subj.arabicName ? 'rtl' : 'ltr'}
                          className="text-xs font-bold text-on-surface truncate w-full"
                        >
                          {subj.shortName}
                        </span>
                        <span className="text-[10px] text-on-surface-variant mt-0.5">{subj.chaptersLabel}</span>
                        <div className="w-full h-1 bg-surface-container-highest rounded-full mt-2 overflow-hidden">
                          <div className={`h-full rounded-full ${barStyle}`} style={{ width: `${subj.progress}%` }} />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* DETAILED STEPPER TREE */}
              <div className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-6">
                <div className="flex flex-wrap items-center justify-between gap-4 bg-surface-container-low -mx-6 -mt-6 lg:-mx-8 lg:-mt-8 p-6 lg:p-8 rounded-t-3xl">
                  <div className="flex items-center gap-3">
                    <div className="w-12 h-12 rounded-2xl bg-primary text-on-primary flex items-center justify-center font-bold text-lg shadow-sm shrink-0">
                      <span className="font-code-formula">{activeSubject.iconSymbol}</span>
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-lg font-bold text-on-surface">{activeSubject.fullName}</h4>
                        <span className="text-xs px-2 py-0.5 rounded bg-surface-container-highest text-on-surface font-bold font-code-formula">
                          Coeff: {activeSubject.coeff}
                        </span>
                      </div>
                      <span className="text-xs text-on-surface-variant">
                        Syllabus National Algérien • {activeSubject.units.length} Unités Thématiques Majeures
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => setOnlyPending((p) => !p)}
                      className="px-3.5 py-2 rounded-xl bg-surface-container text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors flex items-center gap-1.5 cursor-pointer"
                    >
                      <Filter className="w-3.5 h-3.5" />
                      {onlyPending ? 'Toutes les Unités' : 'Unités Prioritaires'}
                    </button>
                    <button
                      type="button"
                      onClick={handleRebalanceAi}
                      className="px-3.5 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      Réajuster l&apos;Arbre avec l&apos;IA
                    </button>
                  </div>
                </div>

                {rebalancingNote && (
                  <div className="p-3.5 rounded-xl bg-secondary-container/40 text-xs text-on-surface flex items-center justify-between gap-3">
                    <span className="font-semibold text-secondary">{rebalancingNote}</span>
                    <button
                      type="button"
                      onClick={() => setRebalancingNote(null)}
                      className="text-xs underline cursor-pointer"
                    >
                      OK
                    </button>
                  </div>
                )}

                <div className="relative flex flex-col gap-5 pl-2 lg:pl-4">
                  {displayedUnits.map((unit) => {
                    const isMastered = unit.status === 'mastered';
                    const isRemed = unit.status === 'remediation';
                    return (
                      <div key={unit.id} className="relative flex items-start gap-4">
                        <div
                          className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 z-10 shadow-xs font-bold ${
                            isMastered
                              ? 'bg-secondary-fixed text-on-secondary-fixed'
                              : isRemed
                                ? 'bg-error-container text-on-error-container'
                                : 'bg-primary-container text-on-primary'
                          }`}
                        >
                          {isMastered ? (
                            <Check className="w-5 h-5" />
                          ) : isRemed ? (
                            <AlertTriangle className="w-4 h-4" />
                          ) : (
                            <RefreshCw className="w-4 h-4" />
                          )}
                        </div>

                        <div className="flex-1 bg-surface-container-low p-5 rounded-2xl flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-surface-container transition-all">
                          <div className="flex flex-col gap-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded ${
                                  isMastered
                                    ? 'bg-secondary-container text-on-secondary-container'
                                    : isRemed
                                      ? 'bg-error-container text-on-error-container'
                                      : 'bg-primary-fixed text-on-primary-fixed'
                                }`}
                              >
                                {unit.statusBadge}
                              </span>
                              <span className="text-[11px] text-on-surface-variant font-medium">
                                {unit.metaNote}
                              </span>
                              <span className="text-[11px] text-primary font-code-formula font-semibold">
                                ~{unit.estimatedMinutes} min
                              </span>
                            </div>
                            <h5 className="text-sm sm:text-base text-on-surface font-bold">{unit.title}</h5>
                            <p className="text-xs text-on-surface-variant leading-relaxed">
                              <MathText text={unit.description} />
                            </p>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              isMastered
                                ? onNavigate('exam-archive')
                                : onAskTutorTopic(
                                    `Prépare-moi une session ciblée sur "${unit.title}" (${activeSubject.fullName}) avec rappel de cours et exercice BAC.`,
                                    activeSubject.shortName
                                  )
                            }
                            className="px-3.5 py-2 rounded-xl bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors shrink-0 flex items-center gap-1.5 cursor-pointer shadow-xs"
                          >
                            {isMastered ? (
                              <>
                                <History className="w-3.5 h-3.5" />
                                Revoir Annales
                              </>
                            ) : (
                              <>
                                <Wand2 className="w-3.5 h-3.5 text-primary" />
                                Étudier avec IA
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        {/* RIGHT COGNITIVE RAIL */}
        <aside className="lg:col-span-4 flex flex-col gap-6">
          {/* Prerequisite Verification */}
          <div className="rounded-2xl bg-surface-container-lowest p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <Brain className="w-5 h-5 text-primary" />
              <h3 className="text-base font-bold text-on-surface">Prerequisite Verification</h3>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Vérification des prérequis 2AS avant d&apos;aborder le Calcul Intégral et les Équations Différentielles :
            </p>
            <div className="flex flex-col gap-2.5 text-xs">
              {[
                { label: 'Tableaux de dérivées usuelles', ok: true },
                { label: 'Limites & Asymptotes obliques', ok: true },
                { label: 'Primitives des fonctions composées', ok: false },
              ].map((p) => (
                <div key={p.label} className="p-3 rounded-xl bg-surface-container-low flex items-center justify-between">
                  <span className="font-semibold text-on-surface">{p.label}</span>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                      p.ok ? 'bg-secondary-container text-on-secondary-container' : 'bg-tertiary-fixed text-on-tertiary-fixed'
                    }`}
                  >
                    {p.ok ? 'Validé' : 'À revoir'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Ebbinghaus Spaced Repetition Queue */}
          <div className="rounded-2xl bg-surface-container-lowest p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-on-surface">Spaced Repetition (Ebbinghaus)</h3>
              <span className="text-[11px] font-bold text-secondary">Courbe Rétention</span>
            </div>
            <div className="flex flex-col gap-2.5">
              {queueItems.map((q) => (
                <div
                  key={q.id}
                  className="p-3.5 rounded-xl bg-surface-container-low flex items-start justify-between gap-3"
                >
                  <div>
                    <span className="text-[10px] font-bold text-primary uppercase">{q.subject}</span>
                    <p className={`text-xs font-bold mt-0.5 ${q.done ? 'line-through text-on-surface-variant' : 'text-on-surface'}`}>
                      {q.title}
                    </p>
                    <span className="text-[11px] text-tertiary font-semibold">{q.due}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setQueueItems((items) =>
                        items.map((it) => (it.id === q.id ? { ...it, done: !it.done } : it))
                      )
                    }
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer shrink-0 ${
                      q.done
                        ? 'bg-secondary-container text-on-secondary-container'
                        : 'bg-primary-container text-on-primary'
                    }`}
                  >
                    {q.done ? 'Fait ✓' : 'Réviser'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
