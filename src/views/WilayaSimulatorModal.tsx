import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  FileCode2,
  HelpCircle,
  Landmark,
  Play,
  Search,
  Timer,
  Verified,
  X,
} from 'lucide-react';
import { WILAYA_CENTERS } from '../data/curriculumData';
import { SimulationConfig, UiLang, WilayaCenter } from '../types';
import { useBodyScrollLock, useModalFocusTrap } from '../lib/a11y';

interface WilayaSimulatorModalProps {
  uiLang?: UiLang;
  open: boolean;
  initialSubject?: string;
  onClose: () => void;
  onStartExam: (config: SimulationConfig) => void;
}

const SUBJECT_OPTIONS = [
  { name: 'Mathématiques', coeff: 7, durationLabel: '03h 30m (+30m)', durationSeconds: 4 * 3600 },
  { name: 'Sciences de la Nature et de la Vie', coeff: 6, durationLabel: '04h 30m (+30m)', durationSeconds: 5 * 3600 },
  { name: 'Physique - Chimie', coeff: 5, durationLabel: '03h 30m (+30m)', durationSeconds: 4 * 3600 },
  { name: 'Philosophie', coeff: 2, durationLabel: '03h 30m (+30m)', durationSeconds: 4 * 3600 },
];

export const WilayaSimulatorModal: React.FC<WilayaSimulatorModalProps> = ({
  uiLang = 'ar',
  open,
  initialSubject = 'Mathématiques',
  onClose,
  onStartExam,
}) => {
  const [wilayaSearch, setWilayaSearch] = useState('');
  const [selectedWilaya, setSelectedWilaya] = useState<WilayaCenter>(WILAYA_CENTERS[0]);
  const [selectedSubject, setSelectedSubject] = useState(
    SUBJECT_OPTIONS.find((s) => s.name.toLowerCase().includes(initialSubject.toLowerCase())) ??
      SUBJECT_OPTIONS[0]
  );
  const [mode, setMode] = useState<'strict' | 'guided'>('strict');
  const [inputMethod, setInputMethod] = useState<'ocr' | 'latex'>('latex');
  const [reportLang, setReportLang] = useState<'ar_fr' | 'fr' | 'ar'>('ar_fr');
  const [showGuide, setShowGuide] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const matched =
      SUBJECT_OPTIONS.find((s) => s.name.toLowerCase().includes(initialSubject.toLowerCase())) ??
      SUBJECT_OPTIONS[0];
    setSelectedSubject(matched);
  }, [open, initialSubject]);

  // Traps focus inside the dialog, closes it with Escape and restores focus
  // to the trigger when it closes (WCAG 2.1.2 No Keyboard Trap is satisfied
  // because Tab cycles *within* the dialog, never leaving it).
  useModalFocusTrap(dialogRef, open, onClose);
  useBodyScrollLock(open);

  const filteredWilayas = useMemo(() => {
    const q = wilayaSearch.trim().toLowerCase();
    if (!q) return WILAYA_CENTERS;
    return WILAYA_CENTERS.filter(
      (w) =>
        w.code.toLowerCase().includes(q) ||
        w.lycee.toLowerCase().includes(q) ||
        w.name.toLowerCase().includes(q)
    );
  }, [wilayaSearch]);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 bg-on-surface/45 backdrop-blur-md z-50 flex items-center justify-center p-4 lg:p-8 overflow-y-auto"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="wilaya-simulator-title"
        aria-describedby="wilaya-simulator-desc"
        tabIndex={-1}
        className="w-full max-w-5xl bg-surface-container-lowest rounded-3xl shadow-2xl flex flex-col overflow-hidden my-auto focus:outline-none"
      >
        {/* Header */}
        <div className="px-6 sm:px-8 pt-6 pb-5 bg-gradient-to-r from-surface-container-lowest via-surface-container-low to-surface-container-lowest flex flex-col gap-4 border-b border-surface-container">
          <div className="flex items-start justify-between gap-4">
            <div className="flex flex-col">
              <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                <span className="px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary text-[10px] tracking-wider uppercase font-bold flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-secondary-fixed animate-ping" />
                  ONEC Barème 2025
                </span>
                <span className="px-2.5 py-0.5 rounded-full bg-surface-container-high text-primary text-[10px] tracking-wider uppercase font-bold">
                  Épreuves Officielles Wilayas
                </span>
                <span className="px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container text-[10px] font-bold font-arabic">
                  محاكاة رسمية 100%
                </span>
              </div>
              <h2
                id="wilaya-simulator-title"
                className="text-xl sm:text-2xl font-bold text-on-surface tracking-tight flex flex-wrap items-center gap-2"
              >
                <span>Simulateur BAC Blanc par Wilaya</span>
                <span className="text-outline-variant font-normal">/</span>
                <span className="text-primary text-lg sm:text-xl font-semibold font-arabic" dir="rtl">
                  محاكي البكالوريا التجريبية لولايات الوطن
                </span>
              </h2>
              <p id="wilaya-simulator-desc" className="text-xs text-on-surface-variant mt-1">
                Étalonnage ministériel rigoureux • Chronomètre certifié, sujets pilotes originaux et correction cognitive au 0.25 pt.
              </p>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setShowGuide((g) => !g)}
                aria-label="Guide Méthodologique ONEC"
                aria-expanded={showGuide}
                title="Guide Méthodologique ONEC"
                className="p-2 rounded-xl text-on-surface-variant hover:bg-surface-container hover:text-on-surface transition-colors cursor-pointer"
              >
                <HelpCircle className="w-5 h-5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Fermer la fenêtre du simulateur"
                title="Fermer la fenêtre"
                className="p-2 rounded-xl text-on-surface-variant hover:bg-error-container hover:text-error transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {showGuide && (
            <div className="p-3.5 rounded-xl bg-primary-fixed/40 text-xs text-on-surface leading-relaxed">
              <strong>Règlement ONEC :</strong> Vous disposez de <strong>30 minutes réglementaires</strong> au début de l&apos;épreuve pour comparer et choisir entre le <em>Sujet 1</em> et le <em>Sujet 2</em>, puis de la durée officielle complète.
            </div>
          )}

          {/* 3-Step Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
            <div className="flex items-center gap-3 p-2.5 rounded-xl bg-surface-container-high text-on-surface">
              <span className="w-6 h-6 rounded-lg bg-primary-container text-on-primary flex items-center justify-center text-xs font-bold shrink-0">
                1
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-bold truncate">Wilaya &amp; Lycée Pilote</p>
                <p className="text-[10px] text-on-surface-variant truncate">
                  {selectedWilaya.code} • {selectedWilaya.lycee}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 p-2.5 rounded-xl bg-surface-container-low text-on-surface">
              <span className="w-6 h-6 rounded-lg bg-surface-container-highest text-primary flex items-center justify-center text-xs font-bold shrink-0">
                2
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-bold truncate">Filière &amp; Matière</p>
                <p className="text-[10px] text-on-surface-variant truncate">
                  {selectedSubject.name} • {selectedSubject.durationLabel}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 p-2.5 rounded-xl bg-surface-container-low text-on-surface">
              <span className="w-6 h-6 rounded-lg bg-surface-container-highest text-primary flex items-center justify-center text-xs font-bold shrink-0">
                3
              </span>
              <div className="min-w-0">
                <p className="text-[11px] font-bold truncate">Mode &amp; Barème IA</p>
                <p className="text-[10px] text-on-surface-variant truncate">
                  {mode === 'strict' ? 'Session Verrouillée ONEC' : 'Mode Guidé avec Indices'}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 sm:p-8 flex flex-col gap-7 max-h-[calc(85vh-220px)] overflow-y-auto">
          {/* Step 1: Wilayas */}
          <section className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-primary font-bold tracking-wider">01.</span>
                <h3 className="text-base font-bold text-on-surface">
                  Sélection de la Wilaya &amp; Établissement Pilote
                </h3>
              </div>
              <div className="relative w-full sm:w-64">
                <Search className="w-3.5 h-3.5 text-on-surface-variant absolute start-3 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  type="text"
                  aria-label="Filtrer par wilaya ou lycée"
                  value={wilayaSearch}
                  onChange={(e) => setWilayaSearch(e.target.value)}
                  placeholder="Filtrer par wilaya ou lycée..."
                  className="w-full h-9 ps-8 pe-3 rounded-lg bg-surface-container-low text-xs focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3">
              {filteredWilayas.map((w) => {
                const isSel = w.code === selectedWilaya.code;
                return (
                  <button
                    key={w.code}
                    type="button"
                    onClick={() => setSelectedWilaya(w)}
                    aria-pressed={isSel}
                    className={`p-3.5 rounded-2xl text-start flex flex-col justify-between transition-all cursor-pointer ${
                      isSel
                        ? 'bg-surface-container-high ring-2 ring-primary shadow-sm'
                        : 'bg-surface-container-low hover:bg-surface-container'
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-code-formula text-xs font-bold text-primary px-2 py-0.5 rounded-md bg-surface-container-lowest">
                        {w.code}
                      </span>
                      {isSel ? (
                        <CheckCircle2 className="w-4 h-4 text-primary" aria-hidden="true" />
                      ) : (
                        <span className="text-[10px] text-secondary font-bold">Dispo</span>
                      )}
                    </div>
                    <div>
                      <p className="text-xs font-bold text-on-surface leading-tight">{w.lycee}</p>
                      <p className="text-[11px] text-on-surface-variant mt-0.5">{w.subtitle}</p>
                    </div>
                    <div className="mt-2.5 pt-2 flex items-center justify-between text-[10px]">
                      <span className="text-tertiary font-semibold font-code-formula">Diff. {w.difficulty}/10</span>
                      <span className="text-on-surface-variant font-code-formula">{w.solvedCount}</span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Selected Wilaya Banner */}
            <div className="p-4 rounded-2xl bg-surface-container-low flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-surface-container-lowest shadow-xs flex items-center justify-center text-primary shrink-0">
                  <Landmark className="w-5 h-5" aria-hidden="true" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-on-surface">
                      Wilaya {selectedWilaya.code} • {selectedWilaya.lycee}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-tertiary-fixed text-on-tertiary-fixed text-[10px] font-bold">
                      {selectedWilaya.sessionTag}
                    </span>
                  </div>
                  <p className="text-xs text-on-surface-variant mt-0.5">{selectedWilaya.description}</p>
                </div>
              </div>
              <div className="flex items-center gap-3 bg-surface-container-lowest px-4 py-2 rounded-xl shrink-0 shadow-xs">
                <div className="text-end">
                  <span className="block text-[10px] uppercase text-on-surface-variant">Indice Difficulté</span>
                  <span className="font-code-formula text-xs font-bold text-tertiary">
                    {selectedWilaya.difficultyLabel}
                  </span>
                </div>
              </div>
            </div>
          </section>

          {/* Step 2: Subject & Mode */}
          <section className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <span className="text-primary font-bold">02.</span>
                <h3 className="text-sm font-bold text-on-surface">Matière &amp; Coefficient 3AS</h3>
              </div>
              <div className="grid grid-cols-1 gap-2">
                {SUBJECT_OPTIONS.map((subj) => {
                  const active = subj.name === selectedSubject.name;
                  return (
                    <button
                      key={subj.name}
                      type="button"
                      onClick={() => setSelectedSubject(subj)}
                      aria-pressed={active}
                      className={`p-3 rounded-xl flex items-center justify-between text-start transition-all cursor-pointer ${
                        active
                          ? 'bg-primary-fixed/60 ring-2 ring-primary text-on-surface'
                          : 'bg-surface-container-low hover:bg-surface-container text-on-surface'
                      }`}
                    >
                      <div>
                        <span className="text-xs font-bold block">{subj.name}</span>
                        <span className="text-[11px] text-on-surface-variant font-code-formula">
                          Durée ONEC : {subj.durationLabel}
                        </span>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-surface-container-lowest text-primary font-code-formula text-xs font-bold">
                        Coeff {subj.coeff}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-2">
                <span className="text-primary font-bold">03.</span>
                <h3 className="text-sm font-bold text-on-surface">Conditions &amp; Méthode de Saisie</h3>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setMode('strict')}
                  aria-pressed={mode === 'strict'}
                  className={`p-3.5 rounded-xl text-start transition-all cursor-pointer ${
                    mode === 'strict'
                      ? 'bg-primary-container text-on-primary shadow-sm'
                      : 'bg-surface-container-low text-on-surface'
                  }`}
                >
                  <Timer className="w-4 h-4 mb-1.5" aria-hidden="true" />
                  <span className="text-xs font-bold block">Mode Examen Réel</span>
                  <span className="text-[10px] opacity-85">Chrono strict + 30m choix sujet</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode('guided')}
                  aria-pressed={mode === 'guided'}
                  className={`p-3.5 rounded-xl text-start transition-all cursor-pointer ${
                    mode === 'guided'
                      ? 'bg-primary-container text-on-primary shadow-sm'
                      : 'bg-surface-container-low text-on-surface'
                  }`}
                >
                  <Verified className="w-4 h-4 mb-1.5" aria-hidden="true" />
                  <span className="text-xs font-bold block">Mode Entraînement</span>
                  <span className="text-[10px] opacity-85">Indices IA &amp; barème direct</span>
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setInputMethod('latex')}
                  aria-pressed={inputMethod === 'latex'}
                  className={`p-3 rounded-xl flex items-center gap-2 text-xs font-semibold cursor-pointer ${
                    inputMethod === 'latex'
                      ? 'bg-secondary-container text-on-secondary-container font-bold'
                      : 'bg-surface-container-low text-on-surface-variant'
                  }`}
                >
                  <FileCode2 className="w-4 h-4" aria-hidden="true" />
                  <span>Éditeur Math / LaTeX</span>
                </button>
                <button
                  type="button"
                  onClick={() => setInputMethod('ocr')}
                  aria-pressed={inputMethod === 'ocr'}
                  className={`p-3 rounded-xl flex items-center gap-2 text-xs font-semibold cursor-pointer ${
                    inputMethod === 'ocr'
                      ? 'bg-secondary-container text-on-secondary-container font-bold'
                      : 'bg-surface-container-low text-on-surface-variant'
                  }`}
                >
                  <Camera className="w-4 h-4" aria-hidden="true" />
                  <span>Photo Copie OCR</span>
                </button>
              </div>

              <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-low text-xs">
                <span className="font-semibold text-on-surface">Langue du rapport :</span>
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'ar_fr', label: 'Bilingue AR/FR' },
                      { id: 'fr', label: 'Français' },
                      { id: 'ar', label: 'العربية' },
                    ] as const
                  ).map((l) => (
                    <button
                      key={l.id}
                      type="button"
                      onClick={() => setReportLang(l.id)}
                      aria-pressed={reportLang === l.id}
                      className={`px-2.5 py-1 rounded-lg cursor-pointer ${
                        reportLang === l.id
                          ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                          : 'text-on-surface-variant'
                      }`}
                    >
                      {l.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* Footer CTA */}
        <div className="px-6 sm:px-8 py-4 bg-surface-container-low flex flex-wrap items-center justify-between gap-4 border-t border-surface-container">
          <div className="text-xs text-on-surface-variant">
            <strong className="text-on-surface">Fiche Synthèse :</strong> {selectedWilaya.code} •{' '}
            {selectedSubject.name} (Coeff {selectedSubject.coeff}) • Notation au 0.25 pt
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container cursor-pointer"
            >
              Annuler
            </button>
            <button
              type="button"
              onClick={() =>
                onStartExam({
                  wilaya: selectedWilaya,
                  subject: selectedSubject.name,
                  coeff: selectedSubject.coeff,
                  durationLabel: selectedSubject.durationLabel,
                  durationSeconds: selectedSubject.durationSeconds,
                  mode,
                  inputMethod,
                  reportLang,
                })
              }
              className="px-6 py-2.5 rounded-xl bg-primary-container text-on-primary text-xs sm:text-sm font-bold hover:bg-primary transition-all shadow-md flex items-center gap-2 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" aria-hidden="true" />
              <span>Lancer l&apos;Épreuve en Conditions Réelles</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
