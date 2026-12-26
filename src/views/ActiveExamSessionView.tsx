import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  Columns,
  FileCheck2,
  Hourglass,
  Loader2,
  Lock,
  Radio,
  Send,
  ShieldCheck,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { SimulationConfig, StudentProfile, UiLang } from '../types';
import { MathText } from '../components/MathText';
import { apiFetch, parseApiJson } from '../lib/api';
import { useBodyScrollLock, useModalFocusTrap } from '../lib/a11y';
import { createIdempotencyKey } from '../lib/i18n';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';

interface ActiveExamSessionViewProps {
  uiLang?: UiLang;
  config: SimulationConfig;
  profile?: StudentProfile | null;
  onExitSession: () => void;
}

const UI_COPY = {
  ar: {
    mode: 'وضع الامتحان الرسمي نشط',
    monitoring: 'مراقبة فهمني الذكية نشطة',
    subjectCode: 'رمز الموضوع:',
    chooseSubject: 'اختيار الموضوع حسب القواعد',
    timeRemaining: 'الوقت المتبقي',
    exit: 'خروج',
    submit: 'إرسال الإجابة',
    lockedSubject: 'الموضوع {number} مقفل رسمياً',
    lockSubject: 'تثبيت الموضوع {number}',
    compareTitle: 'مقارنة الموضوعين:',
    compareDescription: 'قارن توزيع المحاور ومعاملات التمارين قبل تثبيت اختيارك النهائي لهذه الدورة.',
    progress: 'تقدم الإجابة • الموضوع {number}',
    writtenExercises: 'تمارين مكتوبة',
    latexDraft: 'مسودة LaTeX / رياضيات',
    scan: 'مسح ورقة الإجابة (OCR)',
    rubric: 'سلم التنقيط:',
    ready: 'جاهز للتصحيح الرسمي',
    uploadPrompt: 'ارفع صورة لورقتك المكتوبة بخط اليد لتصحيحها آلياً باستخدام تحليل الصور بالذكاء الاصطناعي.',
    officialRubric: 'سلم التنقيط الرسمي (0.25 نقطة)',
    gradeWithAi: 'التصحيح بالذكاء الاصطناعي (سلم التنقيط الرسمي)',
    gradingGrid: 'شبكة التصحيح الرسمية —',
    report: 'محضر الامتحان التجريبي الرسمي',
    correctedScore: 'العلامة المصححة ({count} تمارين تم تصحيحها)',
    duration: 'المدة المسجلة:',
    confirmation: 'بتأكيدك، ستُحفظ هذه المحاكاة في سجل تقدمك الدراسي لتحديث علامتك المقدرة والمحاور ذات الأولوية.',
    continue: 'متابعة الامتحان',
  },
  fr: {
    mode: 'Mode officiel ONEC actif',
    monitoring: 'Surveillance Fahamni IA active',
    subjectCode: 'Code du sujet :',
    chooseSubject: 'Choix réglementaire du sujet',
    timeRemaining: 'Temps restant',
    exit: 'Quitter',
    submit: 'Soumettre l’épreuve',
    lockedSubject: 'Sujet {number} officiellement verrouillé',
    lockSubject: 'Verrouiller le sujet {number}',
    compareTitle: 'Comparaison des deux sujets :',
    compareDescription: 'Comparez la répartition des thèmes et les coefficients avant de verrouiller votre choix définitif.',
    progress: 'Avancement de la copie • Sujet {number}',
    writtenExercises: 'exercices rédigés',
    latexDraft: 'Brouillon LaTeX / Mathématiques',
    scan: 'Scanner la copie (OCR)',
    rubric: 'Barème :',
    ready: 'prête pour la correction ONEC',
    uploadPrompt: 'Importez une photo de votre copie manuscrite pour une correction automatique par analyse IA.',
    officialRubric: 'Barème officiel ONEC (0,25 pt)',
    gradeWithAi: 'Vérifier avec l’IA (barème ONEC)',
    gradingGrid: 'Grille d’évaluation ONEC —',
    report: 'Procès-verbal du BAC blanc ONEC',
    correctedScore: 'Note corrigée ({count} exercices évalués)',
    duration: 'Durée enregistrée :',
    confirmation: 'En confirmant, cette simulation sera enregistrée dans votre progression afin d’actualiser votre note estimée et vos thèmes prioritaires.',
    continue: 'Continuer l’épreuve',
  },
  en: {
    mode: 'Official ONEC mode active',
    monitoring: 'Fahamni AI monitoring active',
    subjectCode: 'Subject code:',
    chooseSubject: 'Official subject selection',
    timeRemaining: 'Time remaining',
    exit: 'Exit',
    submit: 'Submit exam',
    lockedSubject: 'Subject {number} officially locked',
    lockSubject: 'Lock subject {number}',
    compareTitle: 'Compare the two subjects:',
    compareDescription: 'Compare topic coverage and exercise coefficients before locking in your final choice.',
    progress: 'Answer progress • Subject {number}',
    writtenExercises: 'exercises written',
    latexDraft: 'LaTeX / Math draft',
    scan: 'Scan answer sheet (OCR)',
    rubric: 'Rubric:',
    ready: 'ready for ONEC grading',
    uploadPrompt: 'Upload a photo of your handwritten answer sheet for automatic AI image-analysis grading.',
    officialRubric: 'Official ONEC rubric (0.25 pt)',
    gradeWithAi: 'Grade with AI (ONEC rubric)',
    gradingGrid: 'ONEC grading rubric —',
    report: 'Official BAC mock exam report',
    correctedScore: 'Graded score ({count} exercises graded)',
    duration: 'Recorded duration:',
    confirmation: 'When confirmed, this mock exam is saved to your progress history to update your estimated grade and priority topics.',
    continue: 'Continue exam',
  },
} as const;

interface GradedResult {
  score: number;
  maxScore: number;
  criteria: { label: string; awarded: number; max: number; comment: string }[];
  feedbackDarijaFr: string;
  missingSteps: string[];
}

const SUJET_EXERCISES = {
  1: [
    {
      id: 'ex1',
      title: 'التمرين الأول — الاحتمالات والمتغيرات العشوائية',
      pts: 4,
      prompt:
        'يحتوي كيس على 5 كرات بيضاء و 3 كرات حمراء. نسحب عشوائياً 3 كرات في آن واحد. احسب احتمال الحصول على كرة حمراء على الأقل، ثم عين قانون احتمال المتغير العشوائي $X$.',
      defaultAnswer: 'Card(Ω) = C(8,3) = 56. P(au moins 1 rouge) = 1 - C(5,3)/56 = 1 - 10/56 = 23/28.',
    },
    {
      id: 'ex2',
      title: 'التمرين الثاني — الأعداد المركبة والتحويلات',
      pts: 4,
      prompt:
        'المستوي المركب منسوب إلى معلم متعامد ومتجانس. حل المعادلة $z^2 - 4z + 8 = 0$ ثم اكتب الحلين على الشكل الأسي.',
      defaultAnswer: 'Δ = 16 - 32 = -16 = (4i)². z₁ = 2 + 2i = 2√2 e^{iπ/4}, z₂ = 2 - 2i = 2√2 e^{-iπ/4}.',
    },
    {
      id: 'ex3',
      title: 'التمرين الثالث — المتتاليات العددية',
      pts: 5,
      prompt:
        'نعتبر المتتالية $(u_n)$ المعرفة بـ $u_0 = 2$ و $u_{n+1} = \\frac{1}{3}u_n + 2$. برهن بالتراجع أن $u_n < 3$ ثم استنتج اتجاه التغير.',
      defaultAnswer: '',
    },
    {
      id: 'ex4',
      title: 'التمرين الرابع — دراسة دالة أسية وحساب المساحة',
      pts: 7,
      prompt:
        'لتكن الدالة $f(x) = (x+1)e^{-x} + x$ على $\\mathbb{R}$. احسب النهايات وادرس تغيرات $f$ ثم بين وجود مقارب مائل $(D): y = x$.',
      defaultAnswer: '',
    },
  ],
  2: [
    {
      id: 's2-ex1',
      title: 'التمرين الأول — القواسم والموافقات / الاحتمالات الشرطية',
      pts: 4,
      prompt:
        'في تجربة عشوائية لدينا $P(A) = 0.4$ و $P_A(B) = 0.75$. احسب $P(A \\cap B)$ واستنتج احتمال $B$ إذا كان $P_{\\bar{A}}(B) = 0.2$.',
      defaultAnswer: '',
    },
    {
      id: 's2-ex2',
      title: 'التمرين الثاني — الهندسة في الفضاء',
      pts: 5,
      prompt:
        'نعتبر النقط $A(1;0;2)$, $B(2;1;0)$, $C(0;2;1)$. عين معادلة المستوي $(ABC)$ والمسافة بين $O$ والمستوي.',
      defaultAnswer: '',
    },
    {
      id: 's2-ex3',
      title: 'التمرين الثالث — المتتاليات والتكامل',
      pts: 4,
      prompt:
        'نضع $I_n = \\int_0^1 x^n e^x\\,dx$. احسب $I_0$ ثم أثبت علاقة التراجع $I_{n+1} = e - (n+1)I_n$.',
      defaultAnswer: '',
    },
    {
      id: 's2-ex4',
      title: 'التمرين الرابع — الدوال اللوغاريتمية',
      pts: 7,
      prompt:
        'لتكن $f(x) = x - 1 + \\frac{\\ln x}{x}$ على $]0,+\\infty[$. ادرس النهايات والمقاربات ثم عين معادلة المماس عند $x_0 = 1$.',
      defaultAnswer: '',
    },
  ],
};

const MATH_KEYS = ['∀', '∃', '∈', '⇒', '⇔', '√', '∫', '∑', 'π', '∞', 'Δ', '≤', '≥', '≠'];

export const ActiveExamSessionView: React.FC<ActiveExamSessionViewProps> = ({
  uiLang = 'ar',
  config,
  profile,
  onExitSession,
}) => {
  const copy = UI_COPY[uiLang];
  const initialDuration = config.durationSeconds || 3 * 3600 + 30 * 60;
  const [choiceSeconds, setChoiceSeconds] = useState(15 * 60);
  const [examSeconds, setExamSeconds] = useState(initialDuration);
  const [sujetTab, setSujetTab] = useState<1 | 2 | 'compare'>(1);
  const [lockedSujet, setLockedSujet] = useState<1 | 2 | null>(null);
  const [activeExerciseIdx, setActiveExerciseIdx] = useState(0);
  const [inputMode, setInputMode] = useState<'latex' | 'ocr' | 'HANDWRITTEN_OCR' | 'DIGITAL_TYPED'>(config.inputMethod);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [ocrImages, setOcrImages] = useState<Record<string, { dataUrl: string; mimeType: string; name: string }>>({});
  const [gradingResults, setGradingResults] = useState<Record<string, GradedResult>>({});
  const [gradingLoading, setGradingLoading] = useState(false);
  const [gradingError, setGradingError] = useState<string | null>(null);
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submittingAttempt, setSubmittingAttempt] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [mockSessionId, setMockSessionId] = useState<number | null>(null);
  const mockSessionIdRef = useRef<number | null>(null);
  const ocrInputRef = useRef<HTMLInputElement | null>(null);
  const submitModalRef = useRef<HTMLDivElement | null>(null);

  const ensureMockSession = async (sujetChoice: 1 | 2): Promise<number> => {
    if (mockSessionIdRef.current) {
      return mockSessionIdRef.current;
    }
    const res = await apiFetch('/api/practice/mock-sessions', {
      method: 'POST',
      body: JSON.stringify({
        subjectName: config.subject,
        sujetChoice,
        wilayaLabel: config.wilaya.name,
        plannedDurationSeconds: initialDuration,
      }),
    });
    const { data, errorMessage } = await parseApiJson<{ session?: { id?: number } }>(
      res,
      'Impossible de démarrer la session officielle sur le serveur.'
    );
    if (errorMessage || !data?.session?.id) {
      throw new Error(errorMessage || 'Impossible de démarrer la session officielle sur le serveur.');
    }
    mockSessionIdRef.current = data.session.id;
    setMockSessionId(data.session.id);
    return data.session.id as number;
  };

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!mockSessionIdRef.current && active) {
          await ensureMockSession(1);
        }
      } catch (err) {
        if (active) {
          setGradingError(
            err instanceof Error
              ? err.message
              : 'Impossible d’initialiser la session d’examen sécurisée.'
          );
        }
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => {
      setChoiceSeconds((s) => (s > 0 ? s - 1 : 0));
      setExamSeconds((s) => (s > 0 ? s - 1 : 0));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Traps focus inside the confirmation dialog, closes it with Escape (unless
  // a submission is in flight) and restores focus to the trigger on dismiss.
  useModalFocusTrap(
    submitModalRef,
    showSubmitModal,
    () => {
      if (submittingAttempt) return;
      setSubmitError(null);
      setShowSubmitModal(false);
    }
  );
  useBodyScrollLock(showSubmitModal);

  const formatHMS = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const formatMS = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  };

  const activeSujetNum: 1 | 2 = lockedSujet ?? (sujetTab === 2 ? 2 : 1);
  const exercises = SUJET_EXERCISES[activeSujetNum];
  const activeEx = exercises[activeExerciseIdx] ?? exercises[0];

  const totalEarnedScore = Object.values(gradingResults).reduce((acc, g) => acc + g.score, 0);
  const completedCount = exercises.filter(
    (ex) => (answers[ex.id] && answers[ex.id].trim().length > 10) || ocrImages[ex.id]
  ).length;

  const handleInsertSymbol = (sym: string) => {
    setAnswers((prev) => ({
      ...prev,
      [activeEx.id]: `${prev[activeEx.id] ?? ''}${sym}`,
    }));
  };

  const handleUploadOcr = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setGradingError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setOcrImages((prev) => ({
          ...prev,
          [activeEx.id]: {
            dataUrl: reader.result as string,
            mimeType: file.type || 'image/jpeg',
            name: file.name,
          },
        }));
      }
    };
    reader.onerror = () => {
      setGradingError('Impossible de lire la photo sélectionnée. Vérifiez le format du fichier.');
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const syncSujetChoiceWithServer = async (chosen: 1 | 2): Promise<boolean> => {
    if (!mockSessionIdRef.current) {
      try {
        await ensureMockSession(chosen);
        return true;
      } catch (err) {
        setGradingError(err instanceof Error ? err.message : 'Erreur lors du choix du sujet.');
        return false;
      }
    }
    try {
      const res = await apiFetch(`/api/practice/mock-sessions/${mockSessionIdRef.current}/sujet`, {
        method: 'PATCH',
        body: JSON.stringify({ sujetChoice: chosen }),
      });
      const { errorMessage } = await parseApiJson(
        res,
        'Impossible de changer de sujet après le début de la correction.'
      );
      if (errorMessage) {
        setGradingError(errorMessage);
        return false;
      }
      setGradingError(null);
      return true;
    } catch (err) {
      setGradingError(err instanceof Error ? err.message : 'Erreur lors du changement de sujet.');
      return false;
    }
  };

  const handleGradeWithAi = async () => {
    setGradingLoading(true);
    setGradingError(null);

    try {
      const sessionId = await ensureMockSession(activeSujetNum);

      const res = await apiFetch('/api/exam/grade', {
        method: 'POST',
        headers: {
          'Idempotency-Key': createIdempotencyKey(`mock-grade-${sessionId}-${activeEx.id}`),
        },
        body: JSON.stringify({
          mockSessionId: sessionId,
          exerciseId: activeEx.id,
          studentAnswer: answers[activeEx.id] ?? '',
          ...(ocrImages[activeEx.id]
            ? {
                imageBase64: ocrImages[activeEx.id].dataUrl,
                imageMimeType: ocrImages[activeEx.id].mimeType,
              }
            : {}),
        }),
      });
      const { data, errorMessage } = await parseApiJson<
        GradedResult & {
          usage?: {
            usedToday?: number;
            dailyLimit?: number;
            remaining?: number;
            isUnlimited?: boolean;
          };
        }
      >(res, 'Erreur lors de la correction ONEC.');
      if (errorMessage || !data) {
        throw new Error(errorMessage || `Server error (${res.status})`);
      }
      // Lock the active sujet locally once any exercise has been graded, matching server policy
      if (lockedSujet === null) {
        setLockedSujet(activeSujetNum);
      }
      setGradingResults((prev) => ({ ...prev, [activeEx.id]: data as GradedResult }));
      if (data.usage) {
        notifyStudyProgressUpdated('ai_quota', undefined, data.usage);
      }
    } catch (err) {
      setGradingError(err instanceof Error ? err.message : 'Erreur lors de la correction ONEC.');
    } finally {
      setGradingLoading(false);
    }
  };

  const gradedCount = exercises.filter((ex) => Boolean(gradingResults[ex.id])).length;
  const elapsedSeconds = Math.max(30, initialDuration - examSeconds);

  const handleFinishAndRecord = async () => {
    setSubmittingAttempt(true);
    setSubmitError(null);
    try {
      const sessionId = mockSessionId ?? (await ensureMockSession(activeSujetNum));

      const res = await apiFetch('/api/practice/mock-attempts', {
        method: 'POST',
        headers: {
          'Idempotency-Key': `mock-submit-${sessionId}`,
        },
        body: JSON.stringify({
          sessionId,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{ attempt?: { durationSeconds?: number } }>(
        res,
        `Erreur serveur (${res.status})`
      );
      if (errorMessage) {
        throw new Error(errorMessage);
      }
      const recordedDurationSec = Number(data?.attempt?.durationSeconds ?? elapsedSeconds);
      notifyStudyProgressUpdated('mock_exam', Math.max(1, Math.round(recordedDurationSec / 60)));
      onExitSession();
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Impossible d’enregistrer le résultat dans votre dossier.'
      );
    } finally {
      setSubmittingAttempt(false);
    }
  };

  return (
    <div className="flex flex-col w-full p-4 lg:p-6 max-w-[1680px] mx-auto gap-6">
      {/* OFFICIAL ONEC LIVE BANNER & DUAL CHRONO HUD */}
      <div className="w-full bg-surface-container-lowest shadow-md rounded-2xl overflow-hidden">
        <div className="bg-primary text-on-primary px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-surface-container-lowest text-primary text-xs font-bold font-code-formula shrink-0">
              DZ
            </span>
            <div className="flex flex-col">
              <p className="text-[11px] tracking-wide text-primary-fixed font-semibold font-arabic">
                الجمهورية الجزائرية الديمقراطية الشعبية — وزارة التربية الوطنية / الديوان الوطني للامتحانات والمسابقات (ONEC)
              </p>
              <span className="text-xs text-surface-container-lowest opacity-90">
                Session BAC Blanc Officielle en Direct — {config.wilaya.name} / {config.wilaya.lycee}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-error text-on-error text-[11px] font-bold uppercase tracking-wider animate-pulse">
              <Radio className="w-3.5 h-3.5" aria-hidden="true" />
              {copy.mode}
            </span>
            <div className="flex items-center gap-1.5 text-secondary-fixed text-xs font-semibold">
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              <span>{copy.monitoring}</span>
            </div>
          </div>
        </div>

        {/* Live Telemetry & Dual Timer Deck */}
        <div className="px-6 py-4 flex flex-wrap items-center justify-between gap-4 bg-surface-container-low">
          <div className="flex items-center gap-4 min-w-0">
            <div className="w-12 h-12 rounded-xl bg-primary-container text-on-primary flex items-center justify-center font-bold text-lg shadow-sm shrink-0">
              {profile?.academicYear || '3AS'}
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-base sm:text-lg text-on-surface font-extrabold tracking-tight">
                  {config.subject}
                  {profile?.branch ? ` • ${profile.academicYear} ${profile.branch}` : ` • ${config.wilaya.sessionTag}`}
                </h1>
                <span className="px-2 py-0.5 rounded-full bg-surface-container-high text-primary text-xs font-bold">
                  Coeff {config.coeff}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold">
                  {config.wilaya.sessionTag}
                </span>
              </div>
              <p className="text-xs text-on-surface-variant flex flex-wrap items-center gap-2 mt-0.5">
                <span className="font-code-formula">{copy.subjectCode} {config.wilaya.sujetCode}</span>
                <span>•</span>
                <span>{config.wilaya.lycee}</span>
                <span>•</span>
                <span className="text-secondary font-semibold">Notation Officielle au 0.25 pt</span>
              </p>
            </div>
          </div>

          {/* Dual Timers */}
          <div className="flex flex-wrap items-center gap-4">
            <div className="bg-surface-container-lowest px-4 py-2 rounded-xl shadow-xs flex items-center gap-3">
              <div className="p-2 rounded-lg bg-tertiary-fixed text-on-tertiary-fixed">
                <Hourglass className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[10px] uppercase text-on-surface-variant tracking-wider font-bold">
                    {copy.chooseSubject}
                  </span>
                  <span className="text-error font-code-formula text-xs font-bold">
                    {lockedSujet ? 'Verrouillé' : formatMS(choiceSeconds)}
                  </span>
                </div>
                <div
                  role="progressbar"
                  aria-label="Temps restant pour choisir le sujet réglementaire"
                  aria-valuemin={0}
                  aria-valuemax={900}
                  aria-valuenow={Math.max(0, 900 - choiceSeconds)}
                  aria-valuetext={
                    lockedSujet
                      ? 'Sujet verrouillé'
                      : `${formatMS(choiceSeconds)} restantes pour choisir le sujet`
                  }
                  className="w-36 bg-surface-container h-1.5 rounded-full mt-1 overflow-hidden"
                >
                  <div
                    className="bg-tertiary-container h-full rounded-full transition-all"
                    style={{ width: `${Math.min(100, Math.round((choiceSeconds / 900) * 100))}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="bg-inverse-surface text-inverse-on-surface px-5 py-2.5 rounded-xl shadow-lg flex items-center gap-4">
              <div className="text-end">
                <span className="block text-[10px] text-secondary-fixed uppercase tracking-wider font-semibold">
                  {copy.timeRemaining}
                </span>
                <span
                  role="timer"
                  aria-live="off"
                  aria-label={`Temps restant pour l'épreuve : ${formatHMS(examSeconds)}`}
                  className="font-code-formula text-2xl sm:text-3xl font-bold tracking-tight text-surface-container-lowest leading-none"
                >
                  {formatHMS(examSeconds)}
                </span>
              </div>
              <div className="flex flex-col gap-0.5">
                <span className="text-[10px] font-bold bg-secondary text-on-secondary px-1.5 py-0.5 rounded text-center">
                  {Math.round((initialDuration / 3600) * 10) / 10}H TOTAL
                </span>
                <span className="text-[10px] text-outline-variant font-code-formula text-center">
                  {config.durationLabel.split('(')[0].trim()}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExitSession}
              className="px-3.5 py-2.5 rounded-xl bg-surface-container-highest hover:bg-surface-container-high text-on-surface text-xs font-semibold cursor-pointer"
            >
              {copy.exit}
            </button>
            <button
              type="button"
              onClick={() => setShowSubmitModal(true)}
              className="px-4 py-2.5 rounded-xl bg-secondary text-on-secondary hover:bg-secondary/90 text-xs font-bold flex items-center gap-2 shadow-sm cursor-pointer"
            >
              <Send className="w-4 h-4" aria-hidden="true" />
              <span>{copy.submit}</span>
            </button>
          </div>
        </div>
      </div>

      {/* SPLIT EXAM WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* LEFT: SUJET 1 / SUJET 2 / COMPARATEUR */}
        <section className="lg:col-span-6 bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-surface-container pb-4">
            <div
              role="group"
              aria-label="Choix du sujet réglementaire"
              className="inline-flex bg-surface-container-low p-1 rounded-xl gap-1"
            >
              {[
                { id: 1 as const, label: 'الموضوع الأول (Sujet 1)' },
                { id: 2 as const, label: 'الموضوع الثاني (Sujet 2)' },
                { id: 'compare' as const, label: 'Comparateur IA' },
              ].map((t) => (
                <button
                  key={String(t.id)}
                  type="button"
                  aria-pressed={sujetTab === t.id}
                  disabled={lockedSujet !== null && t.id !== lockedSujet && t.id !== 'compare'}
                  onClick={() => {
                    if (t.id === 1 || t.id === 2) {
                      void (async () => {
                        const ok = await syncSujetChoiceWithServer(t.id);
                        if (ok) {
                          setSujetTab(t.id);
                          setActiveExerciseIdx(0);
                        }
                      })();
                    } else {
                      setSujetTab(t.id);
                    }
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs transition-all cursor-pointer disabled:opacity-45 ${
                    sujetTab === t.id
                      ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {lockedSujet ? (
              <span className="px-3 py-1.5 rounded-lg bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                {copy.lockedSubject.replace('{number}', String(lockedSujet))}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const chosen = sujetTab === 2 ? 2 : 1;
                  void (async () => {
                    const ok = await syncSujetChoiceWithServer(chosen);
                    if (ok) {
                      setLockedSujet(chosen);
                      setSujetTab(chosen);
                      setActiveExerciseIdx(0);
                    }
                  })();
                }}
                className="px-3.5 py-1.5 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary flex items-center gap-1.5 cursor-pointer"
              >
                <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                {copy.lockSubject.replace('{number}', String(sujetTab === 2 ? '2' : '1'))}
              </button>
            )}
          </div>

          {sujetTab === 'compare' ? (
            <div className="flex flex-col gap-4">
              <div className="p-4 rounded-xl bg-primary-fixed/30 text-xs text-on-surface flex items-start gap-2.5">
                <Sparkles className="w-4 h-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <strong className="block mb-1">{copy.compareTitle}</strong>
                  {copy.compareDescription}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-2">
                  <span className="text-xs font-bold text-primary">Sujet 1 — Structure Classique</span>
                  <ul className="text-xs text-on-surface-variant space-y-1">
                    <li>• Ex 1: Probabilités simples (4 pts)</li>
                    <li>• Ex 2: Nombres complexes classiques (4 pts)</li>
                    <li>• Ex 3: Suites récurrentes (5 pts)</li>
                    <li>• Ex 4: Fonction exponentielle (7 pts)</li>
                  </ul>
                </div>
                <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-2">
                  <span className="text-xs font-bold text-tertiary">Sujet 2 — Structure Synthèse</span>
                  <ul className="text-xs text-on-surface-variant space-y-1">
                    <li>• Ex 1: Probabilités conditionnelles (4 pts)</li>
                    <li>• Ex 2: Géométrie dans l&apos;espace (5 pts)</li>
                    <li>• Ex 3: Intégration par récurrence (4 pts)</li>
                    <li>• Ex 4: Fonction ln(x)/x (7 pts)</li>
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              {exercises.map((ex, idx) => {
                const selected = idx === activeExerciseIdx;
                const graded = gradingResults[ex.id];
                return (
                  <button
                    key={ex.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setActiveExerciseIdx(idx)}
                    className={`p-4 rounded-2xl text-start transition-all cursor-pointer ${
                      selected
                        ? 'bg-surface-container-high/70 ring-2 ring-primary shadow-xs'
                        : 'bg-surface-container-low hover:bg-surface-container'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                      <span className="text-xs font-bold text-primary font-arabic">{ex.title}</span>
                      <div className="flex items-center gap-2">
                        {graded && (
                          <span className="px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container font-code-formula text-[11px] font-bold">
                            {graded.score}/{graded.maxScore} pts
                          </span>
                        )}
                        <span className="px-2 py-0.5 rounded bg-surface-container-lowest text-on-surface font-code-formula text-[11px] font-bold">
                          {ex.pts} pts
                        </span>
                      </div>
                    </div>
                    <p className="text-xs sm:text-sm text-on-surface font-arabic leading-relaxed text-right" dir="rtl">
                      <MathText text={ex.prompt} />
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* RIGHT: STUDENT COPY & LIVE ONEC AI GRADING */}
        <section className="lg:col-span-6 bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                {copy.progress.replace('{number}', String(activeSujetNum))}
              </span>
              <div className="flex items-baseline gap-3 mt-0.5">
                <span className="font-code-formula text-2xl font-extrabold text-primary">
                  {totalEarnedScore.toFixed(2)} <span className="text-sm text-on-surface-variant font-normal">/ 20.00 pts</span>
                </span>
                <span className="text-xs text-secondary font-semibold">
                  {completedCount}/{exercises.length} {copy.writtenExercises}
                </span>
              </div>
            </div>

            <div
              role="group"
              aria-label="Mode de saisie de la réponse"
              className="flex items-center bg-surface-container-low p-1 rounded-xl gap-1"
            >
              <button
                type="button"
                aria-pressed={inputMode === 'latex'}
                onClick={() => setInputMode('latex')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  inputMode === 'latex'
                    ? 'bg-surface-container-lowest text-primary shadow-xs font-bold'
                    : 'text-on-surface-variant'
                }`}
              >
                {copy.latexDraft}
              </button>
              <button
                type="button"
                aria-pressed={inputMode === 'ocr'}
                onClick={() => setInputMode('ocr')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer flex items-center gap-1 ${
                  inputMode === 'ocr'
                    ? 'bg-surface-container-lowest text-primary shadow-xs font-bold'
                    : 'text-on-surface-variant'
                }`}
              >
                <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                {copy.scan}
              </button>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-on-surface font-arabic">{activeEx.title}</span>
              <span className="font-code-formula text-xs font-bold text-primary">{copy.rubric} {activeEx.pts}.00 pts</span>
            </div>

            {inputMode === 'latex' ? (
              <>
                <div className="flex items-center gap-1 flex-wrap">
                  {MATH_KEYS.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => handleInsertSymbol(k)}
                      className="px-2 py-1 rounded bg-surface-container-lowest hover:bg-primary-fixed text-xs font-code-formula font-bold text-on-surface cursor-pointer"
                    >
                      {k}
                    </button>
                  ))}
                </div>
                <label htmlFor="exam-answer-input" className="sr-only">
                  Votre réponse rédigée pour {activeEx.title}
                </label>
                <textarea
                  id="exam-answer-input"
                  rows={6}
                  value={answers[activeEx.id] ?? ''}
                  onChange={(e) =>
                    setAnswers((prev) => ({ ...prev, [activeEx.id]: e.target.value }))
                  }
                  placeholder="Rédigez votre démonstration étape par étape pour obtenir tous les 0.25 pt du barème ONEC..."
                  className="w-full p-3.5 rounded-xl bg-surface-container-lowest font-code-formula text-xs sm:text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </>
            ) : (
              <div className="flex flex-col items-center justify-center p-6 rounded-xl bg-surface-container-lowest border-2 border-dashed border-outline-variant gap-3">
                <input
                  ref={ocrInputRef}
                  type="file"
                  accept="image/*"
                  aria-label="Photo de la copie manuscrite à analyser"
                  onChange={handleUploadOcr}
                  className="hidden"
                />
                {ocrImages[activeEx.id] ? (
                  <div className="w-full flex flex-col items-center gap-2">
                    <img
                      src={ocrImages[activeEx.id].dataUrl}
                      alt="Handwritten sheet"
                      className="max-h-48 rounded-lg object-contain"
                    />
                    <span className="text-xs font-semibold text-secondary">
                      {ocrImages[activeEx.id].name} {copy.ready}
                    </span>
                  </div>
                ) : (
                  <p className="text-xs text-on-surface-variant text-center">
                    {copy.uploadPrompt}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => ocrInputRef.current?.click()}
                  className="px-4 py-2 rounded-lg bg-primary-fixed text-primary text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>{ocrImages[activeEx.id] ? 'Remplacer la photo' : 'Importer photo copie'}</span>
                </button>
              </div>
            )}

            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-on-surface-variant">
                {copy.officialRubric}
              </span>
              <button
                type="button"
                disabled={gradingLoading}
                onClick={handleGradeWithAi}
                className="px-4 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary disabled:opacity-50 flex items-center gap-2 cursor-pointer"
              >
                {gradingLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-4 h-4" aria-hidden="true" />
                )}
                <span>{copy.gradeWithAi}</span>
              </button>
            </div>
          </div>

          {gradingError && (
            <div
              role="alert"
              className="p-3.5 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{gradingError}</span>
            </div>
          )}

          {gradingResults[activeEx.id] && (
            <div className="p-4 rounded-xl bg-secondary-container/30 border border-secondary/30 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-secondary flex items-center gap-1.5">
                  <FileCheck2 className="w-4 h-4" aria-hidden="true" />
                  {copy.gradingGrid} {activeEx.title.split('—')[0]}
                </span>
                <span className="font-code-formula text-sm font-extrabold text-primary">
                  {gradingResults[activeEx.id].score.toFixed(2)} / {gradingResults[activeEx.id].maxScore.toFixed(2)} pts
                </span>
              </div>
              <p className="text-xs text-on-surface leading-relaxed">
                <MathText text={gradingResults[activeEx.id].feedbackDarijaFr} />
              </p>
              <div className="flex flex-col gap-1.5">
                {gradingResults[activeEx.id].criteria.map((c, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-lg bg-surface-container-lowest flex items-center justify-between text-xs gap-2"
                  >
                    <div>
                      <span className="font-bold text-on-surface">{c.label}</span>
                      <span className="text-on-surface-variant block text-[11px]">{c.comment}</span>
                    </div>
                    <span className="font-code-formula font-bold text-secondary shrink-0">
                      +{c.awarded}/{c.max}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* FINAL SUBMISSION MODAL */}
      {showSubmitModal && (
        <div
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget && !submittingAttempt) {
              setSubmitError(null);
              setShowSubmitModal(false);
            }
          }}
          className="fixed inset-0 bg-on-surface/50 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div
            ref={submitModalRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="onec-submit-modal-title"
            aria-describedby="onec-submit-modal-desc"
            tabIndex={-1}
            className="bg-surface-container-lowest rounded-3xl p-6 sm:p-8 max-w-lg w-full shadow-2xl flex flex-col gap-5 focus:outline-none"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-6 h-6 text-secondary" aria-hidden="true" />
                <h2 id="onec-submit-modal-title" className="text-lg font-bold text-on-surface">
                  {copy.report}
                </h2>
              </div>
              <button
                type="button"
                aria-label="Fermer la fenêtre de soumission"
                disabled={submittingAttempt}
                onClick={() => {
                  setSubmitError(null);
                  setShowSubmitModal(false);
                }}
                className="p-1.5 rounded-lg hover:bg-surface-container cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
            <div className="p-4 rounded-2xl bg-surface-container-low flex items-center justify-between gap-3">
              <div>
                <span className="text-xs text-on-surface-variant block">
                  {copy.correctedScore.replace('{count}', String(gradedCount))} / {exercises.length}
                </span>
                <span className="font-code-formula text-3xl font-extrabold text-primary">
                  {totalEarnedScore.toFixed(2)} / 20.00
                </span>
                <span className="block text-[11px] text-on-surface-variant font-code-formula mt-1">
                  {copy.duration} {formatHMS(elapsedSeconds)}
                </span>
              </div>
              <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold shrink-0">
                {config.wilaya.code}
              </span>
            </div>
            <p id="onec-submit-modal-desc" className="text-xs text-on-surface-variant leading-relaxed">
              {copy.confirmation}
            </p>
            {submitError && (
              <div className="p-3 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>{submitError}</span>
              </div>
            )}
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                disabled={submittingAttempt}
                onClick={() => {
                  setSubmitError(null);
                  setShowSubmitModal(false);
                }}
                className="px-4 py-2 rounded-xl bg-surface-container-low text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {copy.continue}
              </button>
              <button
                type="button"
                disabled={submittingAttempt}
                onClick={handleFinishAndRecord}
                className="px-5 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer disabled:opacity-50 flex items-center gap-2"
              >
                {submittingAttempt && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                <span>{submittingAttempt ? 'Enregistrement...' : 'Terminer & Enregistrer'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
