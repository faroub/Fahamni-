import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Calculator,
  Camera,
  CheckCircle2,
  Cpu,
  FileUp,
  History,
  ImagePlus,
  Languages,
  LineChart,
  Loader2,
  Mic,
  MicOff,
  PlusCircle,
  SendHorizontal,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import {
  PedagogicDialect,
  PedagogicTone,
  TutorMessage,
  TutorSession,
  TutorStructuredResponse,
} from '../types';
import { MathText } from '../components/MathText';

interface SpeechRecognitionResultLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionResultLike) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
}

interface AITutorViewProps {
  sessions: TutorSession[];
  activeSessionId: string;
  onSelectSession: (id: string) => void;
  onCreateSession: (initialPrompt?: string, subject?: string) => void;
  onUpdateSession: (updated: TutorSession) => void;
  onOpenExamArchive: () => void;
}

const SUBJECT_PILLS = [
  'Tous les modules',
  'Maths (رياضيات)',
  'Physique-Chimie',
  'Sciences Naturelles',
  'Philosophie',
  'Histoire-Géo & Arabe',
];

const MATH_SHORTCUTS = [
  { label: '∫', insert: '\\int_{a}^{b} f(x)\\,dx' },
  { label: '∑', insert: '\\sum_{k=0}^{n} u_k' },
  { label: '√', insert: '\\sqrt{x}' },
  { label: 'π', insert: '\\pi' },
  { label: '∞', insert: '+\\infty' },
  { label: 'lim', insert: '\\lim_{x \\to +\\infty} ' },
  { label: 'eˣ', insert: 'e^{x}' },
  { label: 'ln', insert: '\\ln(x)' },
];

export const AITutorView: React.FC<AITutorViewProps> = ({
  sessions,
  activeSessionId,
  onSelectSession,
  onCreateSession,
  onUpdateSession,
  onOpenExamArchive,
}) => {
  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0];
  const [subjectFilter, setSubjectFilter] = useState('Tous les modules');
  const [inputText, setInputText] = useState('');
  const [pendingImage, setPendingImage] = useState<{ dataUrl: string; mimeType: string; name: string } | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [isListening, setIsListening] = useState(false);
  const [showCurveMap, setShowCurveMap] = useState<Record<string, boolean>>({});
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeSession?.messages.length, isLoading]);

  const filteredSessions =
    subjectFilter === 'Tous les modules'
      ? sessions
      : sessions.filter((s) => s.subjectFilter === subjectFilter);

  const handleSetDialect = (dialect: PedagogicDialect) => {
    onUpdateSession({ ...activeSession, dialect });
  };

  const handleSetTone = (tone: PedagogicTone) => {
    onUpdateSession({ ...activeSession, tone });
  };

  const handleInsertMath = (snippet: string) => {
    setInputText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}$${snippet}$ `);
  };

  const handleImagePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPendingImage({
          dataUrl: reader.result,
          mimeType: file.type || 'image/jpeg',
          name: file.name,
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleVoiceDictation = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;

    if (!SpeechRec) {
      setApiError('La dictée vocale navigateur (Web Speech API) n’est pas supportée dans cet environnement.');
      return;
    }

    if (isListening) {
      setIsListening(false);
      return;
    }

    const recognition = new SpeechRec();
    recognition.lang = activeSession.dialect === 'ar' ? 'ar-DZ' : activeSession.dialect === 'fr' ? 'fr-FR' : 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setIsListening(true);
    setApiError(null);

    recognition.onresult = (ev: SpeechRecognitionResultLike) => {
      const transcript = ev.results?.[0]?.[0]?.transcript ?? '';
      if (transcript) {
        setInputText((prev) => `${prev}${prev ? ' ' : ''}${transcript}`);
      }
      setIsListening(false);
    };
    recognition.onerror = () => {
      setIsListening(false);
      setApiError('Microphone inaccessible ou autorisation refusée.');
    };
    recognition.onend = () => setIsListening(false);
    recognition.start();
  };

  const sendMessage = async (overrideText?: string) => {
    const textToSend = (overrideText ?? inputText).trim();
    if (!textToSend && !pendingImage) return;

    setApiError(null);
    const nowTime = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const isArabic = /[\u0600-\u06FF]/.test(textToSend);

    const userMsg: TutorMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      timestamp: nowTime,
      dir: isArabic ? 'rtl' : 'ltr',
      text: textToSend || `Analyse de l'image : ${pendingImage?.name ?? 'Exercice BAC'}`,
      imagePreview: pendingImage?.dataUrl,
    };

    const imageSnapshot = pendingImage;
    const updatedWithUser: TutorSession = {
      ...activeSession,
      messages: [...activeSession.messages, userMsg],
      preview: userMsg.text.slice(0, 68),
    };
    onUpdateSession(updatedWithUser);

    if (!overrideText) setInputText('');
    setPendingImage(null);
    setIsLoading(true);

    const startMs = performance.now();

    try {
      const response = await fetch('/api/tutor/solve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: textToSend,
          subject: activeSession.subjectFilter,
          dialect: activeSession.dialect,
          tone: activeSession.tone,
          history: updatedWithUser.messages.map((m) => ({
            role: m.role,
            text: m.structured
              ? `${m.structured.intro} ${m.structured.expressionLatex}`
              : m.text,
          })),
          imageBase64: imageSnapshot?.dataUrl,
          imageMimeType: imageSnapshot?.mimeType,
        }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || `Server error (${response.status})`);
      }

      const elapsedSec = ((performance.now() - startMs) / 1000).toFixed(1);
      const structured = data as TutorStructuredResponse;

      const aiMsg: TutorMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
        latencyLabel: `Gemini 4 Hydrogen • ${elapsedSec}s`,
        text: '',
        structured,
      };

      onUpdateSession({
        ...updatedWithUser,
        messages: [...updatedWithUser.messages, aiMsg],
      });
    } catch (err) {
      setApiError(err instanceof Error ? err.message : 'Erreur lors de la résolution IA.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="grid grid-cols-12 min-h-[calc(100vh-4rem)] p-4 md:p-6 gap-6 max-w-[1720px] mx-auto w-full">
      {/* LEFT PANEL: Session Navigator */}
      <aside className="col-span-12 lg:col-span-4 xl:col-span-3 flex flex-col gap-4">
        <button
          type="button"
          onClick={() => onCreateSession()}
          className="w-full flex items-center justify-between px-5 py-4 rounded-xl bg-primary-container text-on-primary hover:bg-primary transition-all shadow-[0_4px_16px_rgba(36,89,211,0.24)] group active:scale-[0.99] cursor-pointer"
        >
          <div className="flex items-center gap-3">
            <PlusCircle className="w-6 h-6 group-hover:rotate-12 transition-transform" />
            <span className="text-base font-bold">New AI Session</span>
          </div>
          <span className="text-[11px] bg-surface-container-lowest/20 px-2 py-0.5 rounded-full text-on-primary font-semibold flex items-center gap-1.5">
            <span className="w-1.5 h-1.5 rounded-full bg-secondary-container animate-ping" />
            v4.2 Core
          </span>
        </button>

        {/* Pedagogical Filter Console */}
        <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-on-surface-variant px-1">
              <span className="text-[11px] uppercase tracking-wider font-bold flex items-center gap-1.5">
                <Languages className="w-4 h-4 text-primary" />
                Pedagogic Dialect
              </span>
              <span className="text-[11px] text-secondary font-bold">Native Algerian NLP</span>
            </div>
            <div className="grid grid-cols-3 gap-1 bg-surface-container-low p-1 rounded-xl">
              {[
                { id: 'ar' as const, label: 'العربية', sub: 'Darja / Fusha' },
                { id: 'fr' as const, label: 'Français', sub: 'Officiel BAC' },
                { id: 'en' as const, label: 'English', sub: 'STEM Terms' },
              ].map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => handleSetDialect(d.id)}
                  className={`py-1.5 px-2 rounded-lg text-xs transition-all flex flex-col items-center cursor-pointer ${
                    activeSession.dialect === d.id
                      ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <span>{d.label}</span>
                  <span className="text-[9px] font-normal text-on-surface-variant">{d.sub}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold px-1">
              Disciplinary Fields
            </span>
            <div className="flex flex-wrap gap-1.5">
              {SUBJECT_PILLS.map((pill) => (
                <button
                  key={pill}
                  type="button"
                  onClick={() => setSubjectFilter(pill)}
                  className={`px-3 py-1.5 rounded-full text-[11px] transition-all cursor-pointer ${
                    subjectFilter === pill
                      ? 'bg-primary-container text-on-primary font-semibold shadow-xs'
                      : 'bg-surface-container-low hover:bg-surface-container text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  {pill}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Archived Solutions */}
        <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col flex-1 gap-3">
          <div className="flex items-center justify-between px-1">
            <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold flex items-center gap-1.5">
              <History className="w-4 h-4" />
              Archived Solutions
            </span>
            <span className="text-[11px] text-on-surface-variant">{filteredSessions.length} Sessions</span>
          </div>

          <div className="flex flex-col gap-2 overflow-y-auto max-h-[380px] pr-1">
            {filteredSessions.map((sess) => {
              const isSelected = sess.id === activeSession.id;
              return (
                <button
                  key={sess.id}
                  type="button"
                  onClick={() => onSelectSession(sess.id)}
                  className={`w-full text-left p-3 rounded-xl transition-all cursor-pointer relative shadow-xs ${
                    isSelected
                      ? 'bg-surface-container-low ring-1 ring-primary/30'
                      : 'bg-surface-bright hover:bg-surface-container-low'
                  }`}
                >
                  {isSelected && <div className="w-1 absolute left-1 top-3 bottom-3 rounded-full bg-primary" />}
                  <div className={isSelected ? 'pl-2' : ''}>
                    <div className="flex items-center justify-between gap-1 mb-1">
                      <span className="text-[10px] text-primary uppercase font-bold tracking-wider">
                        {sess.subjectTag}
                      </span>
                      <span className="text-[10px] text-on-surface-variant">{sess.dateLabel}</span>
                    </div>
                    <h4 className="text-sm font-bold text-on-surface line-clamp-1 leading-snug">{sess.title}</h4>
                    {sess.scorePill || sess.badgeText ? (
                      <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                        {sess.scorePill && (
                          <span className="font-code-formula text-[10px] px-1.5 py-0.5 rounded bg-surface-container font-semibold text-on-surface">
                            {sess.scorePill}
                          </span>
                        )}
                        {sess.badgeText && (
                          <span className="text-[10px] text-secondary font-bold">{sess.badgeText}</span>
                        )}
                      </div>
                    ) : (
                      <p className="text-xs text-on-surface-variant mt-1 line-clamp-1">{sess.preview}</p>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="mt-auto p-3.5 rounded-xl bg-surface-container-high text-on-surface flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Cpu className="w-4 h-4 text-primary" />
                <span className="text-xs font-bold text-primary">Algorithmic Model</span>
              </div>
              <span className="text-[10px] bg-surface-container-lowest px-2 py-0.5 rounded text-on-surface font-semibold">
                ONEC Syllabus v2025
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant leading-relaxed">
              Direct symbolic solver powered by Gemini 4 Hydrogen &amp; calibrated with past BAC benchmarks (2008–2024).
            </p>
          </div>
        </div>
      </aside>

      {/* CENTER & RIGHT: Interactive AI Pedagogic Canvas */}
      <section className="col-span-12 lg:col-span-8 xl:col-span-9 flex flex-col gap-4">
        {/* Session Header & Tone Switcher */}
        <div className="bg-surface-container-lowest p-4 md:p-5 rounded-2xl shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-primary-container text-on-primary text-xs font-bold">
                <Brain className="w-3.5 h-3.5" />
                FAHAMNI AI Tutor v4.2
              </div>
              <span className="text-xs text-secondary font-bold uppercase tracking-wider flex items-center gap-1">
                <span className="w-2 h-2 rounded-full bg-secondary inline-block" />
                Autonomous Pedagogical Assistant
              </span>
            </div>
            <h1 className="text-lg md:text-xl font-bold text-on-surface">{activeSession.title}</h1>
          </div>

          <div className="flex flex-col gap-1 shrink-0">
            <span className="text-[10px] uppercase tracking-wider text-on-surface-variant font-bold">
              Pedagogical Tone
            </span>
            <div className="inline-flex bg-surface-container-low p-1 rounded-xl gap-1">
              {[
                { id: 'socratic' as const, label: 'Socratique' },
                { id: 'direct' as const, label: 'Direct & Détaillé' },
                { id: 'darija' as const, label: 'Darija Algérienne' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => handleSetTone(t.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                    activeSession.tone === t.id
                      ? 'font-bold bg-surface-container-lowest text-primary shadow-xs'
                      : 'font-semibold text-on-surface-variant hover:text-on-surface hover:bg-surface-container'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Conversation Stream */}
        <div className="bg-surface-container-lowest p-4 md:p-6 rounded-2xl shadow-sm flex flex-col gap-6 flex-1 overflow-y-auto max-h-[650px]">
          {activeSession.messages.map((msg) =>
            msg.role === 'user' ? (
              <div key={msg.id} className="flex items-start justify-end gap-3 max-w-4xl ml-auto w-full">
                <div className="flex flex-col items-end gap-1.5 max-w-2xl">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-on-surface-variant">Amine • 3AS Sciences Expérimentales</span>
                    <span className="text-[10px] bg-surface-container px-2 py-0.5 rounded-full text-on-surface font-semibold font-code-formula">
                      {msg.timestamp}
                    </span>
                  </div>
                  <div
                    dir={msg.dir ?? 'ltr'}
                    className={`bg-surface-container-high text-on-surface p-4 rounded-2xl rounded-tr-xs shadow-xs leading-relaxed text-sm md:text-[15px] ${
                      msg.dir === 'rtl' ? 'text-right font-arabic' : 'text-left'
                    }`}
                  >
                    {msg.imagePreview && (
                      <img
                        src={msg.imagePreview}
                        alt="Exercise uploaded"
                        className="max-h-44 rounded-xl mb-3 object-contain bg-surface-container-lowest p-1"
                      />
                    )}
                    <MathText text={msg.text} />
                  </div>
                </div>
                <div className="w-9 h-9 rounded-xl bg-primary text-on-primary flex items-center justify-center font-bold text-xs shrink-0 shadow-xs">
                  AB
                </div>
              </div>
            ) : (
              <div key={msg.id} className="flex items-start gap-3.5 max-w-4xl mr-auto w-full">
                <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shrink-0 shadow-md">
                  <Brain className="w-5 h-5" />
                </div>
                <div className="flex flex-col gap-3 flex-1 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-primary">FAHAMNI AI Engine</span>
                      <span className="px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container text-[10px] font-bold tracking-wide uppercase">
                        Solution Validée Bac
                      </span>
                    </div>
                    <span className="text-xs text-on-surface-variant font-code-formula">
                      {msg.timestamp} • {msg.latencyLabel ?? 'Calcul Symbolique'}
                    </span>
                  </div>

                  {msg.structured ? (
                    <div className="bg-surface-bright p-5 md:p-6 rounded-2xl rounded-tl-xs shadow-sm flex flex-col gap-5">
                      <p className="text-sm md:text-[15px] text-on-surface leading-relaxed">
                        <MathText text={msg.structured.intro} />
                      </p>

                      {msg.structured.expressionLatex && (
                        <div className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col items-center justify-center gap-2 text-center">
                          <span className="text-[11px] text-on-surface-variant font-bold uppercase tracking-wider">
                            Expression Analytique Ciblée
                          </span>
                          <div className="text-lg md:text-xl text-primary font-bold overflow-x-auto max-w-full">
                            <MathText text={msg.structured.expressionLatex} pureLatex displayMode />
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3.5">
                        {msg.structured.steps.map((step, sIdx) => (
                          <div
                            key={sIdx}
                            className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-2.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-xs font-bold text-primary flex items-center gap-2">
                                <span className="w-5 h-5 rounded-full bg-primary-container text-on-primary flex items-center justify-center text-[11px] font-bold shrink-0">
                                  {sIdx + 1}
                                </span>
                                {step.title}
                              </span>
                              <span className="text-[10px] px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container font-bold">
                                {step.badge}
                              </span>
                            </div>
                            <p className="text-xs sm:text-[13px] text-on-surface-variant leading-relaxed">
                              <MathText text={step.explanation} />
                            </p>
                            {step.formulaLatex && (
                              <div className="p-3 rounded-lg bg-surface-container-low overflow-x-auto">
                                <MathText
                                  text={step.formulaLatex}
                                  pureLatex
                                  className="text-sm font-bold text-primary"
                                />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      {/* Geometric / Analytical Curve SVG toggleable or displayed for graph messages */}
                      {(msg.hasGraph || showCurveMap[msg.id]) && (
                        <div className="p-4 rounded-xl bg-surface-container-lowest shadow-xs flex flex-col gap-3">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                              <LineChart className="w-4 h-4 text-primary" />
                              Interprétation Graphique &amp; Comportement Asymptotique
                            </span>
                            <span className="text-[11px] text-secondary font-code-formula font-semibold">
                              (C_f) croissante vers +∞
                            </span>
                          </div>
                          <svg viewBox="0 0 420 150" className="w-full h-36 bg-surface-container-low/60 rounded-lg">
                            <line x1="30" y1="120" x2="395" y2="120" stroke="#737685" strokeWidth="1" />
                            <line x1="90" y1="15" x2="90" y2="140" stroke="#737685" strokeWidth="1" />
                            <line
                              x1="30"
                              y1="128"
                              x2="240"
                              y2="128"
                              stroke="#006b58"
                              strokeDasharray="4 4"
                              strokeWidth="1.2"
                            />
                            <path
                              d="M 35 127 C 70 126, 95 122, 130 112 C 190 95, 250 68, 355 20"
                              fill="none"
                              stroke="#2459d3"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                            />
                            <circle cx="90" cy="120" r="3.5" fill="#006b58" />
                            <text x="270" y="34" fill="#0041b1" fontSize="11" fontWeight="bold">
                              f(x) → +∞
                            </text>
                            <text x="100" y="138" fill="#006b58" fontSize="10">
                              Asymptote y = 0 (en -∞)
                            </text>
                          </svg>
                        </div>
                      )}

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="p-3 rounded-xl bg-surface-container-low text-xs text-on-surface-variant leading-relaxed">
                          <span className="font-bold text-primary block mb-1">Interprétation ONEC</span>
                          <MathText text={msg.structured.geometricNote} />
                        </div>
                        <div className="p-3 rounded-xl bg-error-container/40 text-xs text-on-error-container leading-relaxed">
                          <span className="font-bold block mb-1">Piège BAC à éviter</span>
                          <MathText text={msg.structured.trapWarning} />
                        </div>
                      </div>

                      {/* Interactive Follow-Up Buttons */}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => sendMessage(msg.structured!.followUpPrompt)}
                            className="px-3 py-1.5 rounded-lg bg-primary-fixed text-on-primary-fixed text-xs font-semibold hover:bg-primary-fixed-dim transition-colors flex items-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{msg.structured.followUpPrompt}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setShowCurveMap((prev) => ({ ...prev, [msg.id]: !prev[msg.id] }))
                            }
                            className="px-3 py-1.5 rounded-lg bg-surface-container text-on-surface text-xs font-semibold hover:bg-surface-container-high transition-colors flex items-center gap-1.5 cursor-pointer"
                          >
                            <LineChart className="w-3.5 h-3.5 text-primary" />
                            <span>{showCurveMap[msg.id] ? 'Masquer Courbe' : 'Tracer Courbe'}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-surface-bright p-4 rounded-2xl text-sm text-on-surface">
                      <MathText text={msg.text} />
                    </div>
                  )}
                </div>
              </div>
            )
          )}

          {isLoading && (
            <div className="flex items-center gap-3 p-4 rounded-2xl bg-surface-container-low text-primary text-xs font-semibold max-w-md">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>FAHAMNI AI (Gemini 4 Hydrogen) analyse votre exercice selon le barème ONEC...</span>
            </div>
          )}

          {apiError && (
            <div className="p-4 rounded-xl bg-error-container text-on-error-container text-xs flex items-start justify-between gap-3">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold block">Erreur du moteur IA</span>
                  <span>{apiError}</span>
                </div>
              </div>
              <button type="button" onClick={() => setApiError(null)} className="hover:opacity-75 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div ref={messagesEndRef} />
        </div>

        {/* Quick Actions & Multi-modal Input Composer */}
        <div className="bg-surface-container-lowest p-4 rounded-2xl shadow-sm flex flex-col gap-3">
          {/* Quick Actions Bar */}
          <div className="flex flex-wrap items-center gap-2">
            {[
              { label: 'Expliquer en Darija 🇩🇿', prompt: 'Réexplique-moi la dernière étape en Darija algérienne simple avec un exemple concret.' },
              { label: 'Vérifier mon calcul', prompt: 'Peux-tu vérifier étape par étape si ma dérivée et mon tableau de variation sont justes selon le barème BAC ?' },
              { label: 'Donner un exercice BAC similaire', prompt: 'Propose-moi un exercice court similaire tiré des annales BAC algériennes 2018-2024 avec sa question principale.' },
            ].map((qa) => (
              <button
                key={qa.label}
                type="button"
                onClick={() => sendMessage(qa.prompt)}
                className="px-3 py-1.5 rounded-full bg-surface-container-low hover:bg-surface-container text-on-surface text-xs font-semibold transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Wand2 className="w-3.5 h-3.5 text-primary" />
                <span>{qa.label}</span>
              </button>
            ))}
            <button
              type="button"
              onClick={onOpenExamArchive}
              className="px-3 py-1.5 rounded-full bg-secondary-container/50 hover:bg-secondary-container text-on-secondary-container text-xs font-bold transition-colors flex items-center gap-1.5 cursor-pointer ml-auto"
            >
              <FileUp className="w-3.5 h-3.5" />
              <span>Importer Sujet BAC</span>
            </button>
          </div>

          {/* Math Shortcuts Bar */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            <span className="text-[10px] uppercase tracking-wider text-on-surface-variant font-bold mr-1 flex items-center gap-1 shrink-0">
              <Calculator className="w-3.5 h-3.5 text-primary" />
              Math Keys:
            </span>
            {MATH_SHORTCUTS.map((m) => (
              <button
                key={m.label}
                type="button"
                onClick={() => handleInsertMath(m.insert)}
                className="px-2.5 py-1 rounded-lg bg-surface-container-low hover:bg-surface-container-high text-on-surface font-code-formula text-xs font-bold transition-colors cursor-pointer shrink-0"
              >
                {m.label}
              </button>
            ))}
          </div>

          {pendingImage && (
            <div className="flex items-center justify-between p-2.5 rounded-xl bg-surface-container-low">
              <div className="flex items-center gap-3">
                <img
                  src={pendingImage.dataUrl}
                  alt="Preview"
                  className="w-12 h-12 rounded-lg object-cover bg-surface-container-lowest"
                />
                <div className="flex flex-col">
                  <span className="text-xs font-bold text-on-surface">{pendingImage.name}</span>
                  <span className="text-[11px] text-secondary font-semibold">
                    Prêt pour lecture OCR Gemini Vision
                  </span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingImage(null)}
                className="p-1.5 rounded-lg text-error hover:bg-error-container cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Input Box */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleImagePick}
              className="hidden"
            />
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Scanner photo exercice (OCR)"
                className="p-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container-high text-primary transition-colors cursor-pointer"
              >
                <Camera className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Joindre image"
                className="p-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container-high text-on-surface-variant hover:text-primary transition-colors cursor-pointer"
              >
                <ImagePlus className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={handleVoiceDictation}
                title="Dictée vocale (AR/FR)"
                className={`p-2.5 rounded-xl transition-colors cursor-pointer ${
                  isListening
                    ? 'bg-error text-on-error animate-pulse'
                    : 'bg-surface-container-low hover:bg-surface-container-high text-on-surface-variant hover:text-primary'
                }`}
              >
                {isListening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
              </button>
            </div>

            <textarea
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendMessage();
                }
              }}
              placeholder="Posez votre question BAC (ex: اكتب تمرين الدالة، أو ارفع صورة من ورقة الامتحان...)"
              className="flex-1 p-3 rounded-xl bg-surface-container-low text-on-surface text-sm placeholder:text-on-surface-variant focus:outline-none focus:bg-surface-container-lowest focus:ring-2 focus:ring-primary/20 resize-none"
            />

            <button
              type="button"
              disabled={isLoading || (!inputText.trim() && !pendingImage)}
              onClick={() => sendMessage()}
              className="px-5 py-3 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary disabled:opacity-50 disabled:cursor-not-allowed transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
            >
              {isLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              <span>Résoudre</span>
              <SendHorizontal className="w-4 h-4" />
            </button>
          </div>
        </div>
      </section>
    </div>
  );
};
