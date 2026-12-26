import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronDown,
  Clock,
  Download,
  Flame,
  GraduationCap,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  Target,
  Timer,
  TrendingUp,
  Trophy,
  Verified,
} from 'lucide-react';
import { apiFetch, parseApiJson } from '../lib/api';
import { triggerBlobDownload } from '../lib/i18n';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { UiLang } from '../types';

interface ProgressAnalyticsViewProps {
  uiLang?: UiLang;
  onNavigateToPractice: () => void;
}

type TimeframeKey = 'week' | 'month' | 'term2' | 'year';

interface ProgressAnalyticsResponse {
  timeframe: TimeframeKey;
  dateBoundary?: {
    timezone: 'UTC';
    timeframeStartUtc: string;
    timeframeEndUtc: string;
    algerianWeekStartUtc: string;
    algerianWeekEndUtc: string;
  };
  student: {
    fullName: string;
    educationLevel: string;
    branch: string;
    wilaya: string;
    lycee: string;
    targetGrade: number;
    dailyGoalMinutes: number;
    studyStreakDays: number;
    longestStreakDays?: number;
  };
  summary: {
    actualStudyMinutes?: number;
    actualStudyHours?: number;
    estimatedAiMinutes?: number;
    estimatedAiHours?: number;
    combinedStudyMinutes?: number;
    combinedStudyHours?: number;
    totalStudyMinutes: number;
    totalStudyHours: number;
    currentWeekActualMinutes?: number;
    currentWeekActualHours?: number;
    currentWeekEstimatedAiMinutes?: number;
    studyStreakDays: number;
    longestStreakDays?: number;
    weeklyActiveDays?: number;
    weeklyGoalMetDays?: number;
    totalAttempts: number;
    totalExercisesSolved: number;
    totalCorrectAnswers: number;
    accuracyPercent: number;
    mockExamsCompleted: number;
    mockExamStats?: {
      completedCount: number;
      averageScore20: number | null;
      bestScore20: number | null;
      latestScore20: number | null;
      totalMinutes: number;
    };
    examsViewedCount: number;
    examsMasteredCount: number;
    lessonsCompletedCount: number;
    aiExchangesCount: number;
    predictedGrade: number | null;
    weightedAverage20?: number | null;
    masteredExamsBonus?: number;
    hasPerformanceData: boolean;
  };
  weeklyBars: {
    day: string;
    ar: string;
    dateKey?: string;
    totalMinutes: number;
    totalHours: number;
    estimatedAiMinutes?: number;
    heightPct: number;
    mathPct: number;
    physPct: number;
    langPct: number;
  }[];
  subjectPerformance: {
    subjectId: number;
    subjectName: string;
    arabicName: string;
    coeff: number;
    attemptsCount: number;
    studyMinutes?: number;
    masteryPercent: number;
    gradedAccuracyPercent?: number | null;
    lessonCompletionPercent?: number | null;
    estimatedGrade: number | null;
    weakPoint: string;
    status: string;
  }[];
  weakTopics: {
    topic: string;
    subject: string;
    misses: number;
  }[];
  recentResults: {
    id: number;
    subjectName: string;
    attemptType: string;
    score: number;
    maxScore: number;
    accuracyPercent: number;
    durationSeconds: number;
    completedAt: string;
  }[];
  achievements: {
    id: string;
    title: string;
    description: string;
    unlocked: boolean;
    progressLabel: string;
  }[];
  metricFormulas?: {
    id: string;
    metric: string;
    formula: string;
    sourceOfTruth: string;
    dateBoundary: string;
  }[];
}

const UI_COPY = {
  ar: {
    loading: 'جارٍ تحميل إحصائيات تقدمك الدراسي...',
    error: 'تعذر تحميل إحصائيات التقدم',
    retry: 'إعادة المحاولة',
    analyzed: 'جلسات تم تحليلها',
    goal: 'الهدف:',
    dossier: 'ملف المترشح',
    engine: 'محرك التحليلات وإتقان المنهج',
    title: 'تقدمي وإحصائياتي',
    description: 'تابع وقت الدراسة ودقة التمارين ونتائج المحاكاة ومدى إتقان المواد من سجل تقدمك.',
    export: 'تصدير التقرير الرسمي',
    recalculate: 'إعادة حساب المؤشرات',
    lastSync: 'آخر مزامنة:',
    studyTime: 'وقت الدراسة الفعلي',
    estimatedAi: 'تقدير الذكاء الاصطناعي (منفصل):',
    streak: 'سلسلة الدراسة الحالية',
    consecutive: 'أيام متتالية',
    activeDays: 'أيام نشطة',
    record: 'الرقم القياسي:',
    exercises: 'التمارين والامتحانات التجريبية',
    graded: 'جلسات تم تصحيحها',
    mockExams: 'امتحانات تجريبية',
    estimatedGrade: 'العلامة المتوقعة',
    target: 'الهدف الشخصي:',
    papersViewed: 'مواضيع تمت مشاهدتها',
    weeklyActivity: 'نشاط الدراسة الأسبوعي',
    competency: 'مصفوفة الكفاءات الرسمية',
    weakTopics: 'المحاور التي تحتاج إلى مراجعة والتوصيات',
    practice: 'تدرّب الآن ←',
    remediate: 'ابدأ المعالجة',
    noWeakTopics: 'لم يتم اكتشاف نقاط ضعف بعد. حل تمارين أو امتحاناً تجريبياً لإنشاء تشخيصك.',
    recent: 'النتائج الأخيرة (التمارين والامتحانات التجريبية)',
    latest: 'الأحدث',
    noAttempts: 'لا توجد محاولات مسجلة في هذه الفترة.',
    startExercise: 'ابدأ تمريناً ←',
    subject: 'المادة',
    coefficient: 'المعامل',
    grade: 'العلامة',
    status: 'الحالة',
    score: 'النتيجة',
    duration: 'المدة',
    date: 'التاريخ',
    achievements: 'الإنجازات والمحطات',
    badges: 'أوسمة مكتسبة',
    formulas: 'المنهجية وصيغ الحساب (مصدر موحد بتوقيت UTC)',
    reference: 'المرجع:',
    week: 'هذا الأسبوع',
    month: 'هذا الشهر',
    term: 'الفصل الثاني (90 يوماً)',
    year: 'السنة كاملة',
    veryGood: 'امتياز',
    good: 'جيد جداً',
    fairlyGood: 'جيد',
    pass: 'مقبول',
    improve: 'بحاجة إلى تحسين',
  },
  fr: {
    loading: 'Calcul de vos statistiques de progression en direct...',
    error: 'Erreur de chargement des statistiques',
    retry: 'Réessayer',
    analyzed: 'session(s) analysée(s)',
    goal: 'Objectif :',
    dossier: 'Dossier candidat',
    engine: 'Moteur d’analyse et de maîtrise du programme',
    title: 'Mon progrès et mes statistiques',
    description: 'Suivez votre temps d’étude, vos résultats aux exercices et simulations BAC, ainsi que votre maîtrise par matière.',
    export: 'Exporter le rapport ONEC',
    recalculate: 'Recalculer les indicateurs',
    lastSync: 'Dernière synchronisation :',
    studyTime: 'Temps d’étude réel',
    estimatedAi: 'Estimation IA (séparée) :',
    streak: 'Série d’étude actuelle',
    consecutive: 'jours consécutifs',
    activeDays: 'jours actifs',
    record: 'Record :',
    exercises: 'Exercices et examens blancs',
    graded: 'sessions corrigées',
    mockExams: 'examen(s) blanc(s)',
    estimatedGrade: 'Note estimée',
    target: 'Objectif personnel :',
    papersViewed: 'sujet(s) consulté(s)',
    weeklyActivity: 'Activité d’étude hebdomadaire',
    competency: 'Matrice des compétences ONEC',
    weakTopics: 'Thèmes à revoir et recommandations',
    practice: 'S’entraîner →',
    remediate: 'Lancer la remédiation',
    noWeakTopics: 'Aucun thème faible détecté. Résolvez des exercices ou un examen blanc pour créer votre diagnostic.',
    recent: 'Résultats récents (exercices et examens blancs)',
    latest: 'derniers',
    noAttempts: 'Aucune tentative enregistrée sur cette période.',
    startExercise: 'Commencer un exercice →',
    subject: 'Matière',
    coefficient: 'Coeff.',
    grade: 'Note',
    status: 'Statut',
    score: 'Score',
    duration: 'Durée',
    date: 'Date',
    achievements: 'Réussites et jalons',
    badges: 'badges débloqués',
    formulas: 'Méthodologie et formules de calcul (source unique UTC)',
    reference: 'Référence :',
    week: 'Cette semaine',
    month: 'Ce mois',
    term: 'Trimestre 2 (90 j)',
    year: 'Année complète',
    veryGood: 'Très bien',
    good: 'Bien',
    fairlyGood: 'Assez bien',
    pass: 'Passable',
    improve: 'Objectif à renforcer',
  },
  en: {
    loading: 'Loading your progress analytics...',
    error: 'Could not load progress analytics',
    retry: 'Retry',
    analyzed: 'sessions analyzed',
    goal: 'Goal:',
    dossier: 'Candidate profile',
    engine: 'Analytics & Curriculum Mastery Engine',
    title: 'My Progress & Analytics',
    description: 'Track study time, exercise accuracy, mock exam results, and subject mastery from your learning history.',
    export: 'Export ONEC Report',
    recalculate: 'Recalculate Metrics',
    lastSync: 'Last sync:',
    studyTime: 'Actual Study Time',
    estimatedAi: 'AI estimate (separate):',
    streak: 'Current Study Streak',
    consecutive: 'consecutive days',
    activeDays: 'active days',
    record: 'Record:',
    exercises: 'Exercises & Mock Exams',
    graded: 'graded sessions',
    mockExams: 'mock exam(s)',
    estimatedGrade: 'Estimated Grade',
    target: 'Personal target:',
    papersViewed: 'papers viewed',
    weeklyActivity: 'Weekly Study Activity',
    competency: 'ONEC Competency Matrix',
    weakTopics: 'Topics to Review & Priority Recommendations',
    practice: 'Practice →',
    remediate: 'Start Review',
    noWeakTopics: 'No weak topics found. Solve exercises or a mock exam to generate your personalized diagnosis.',
    recent: 'Recent Results (Exercises & Mock Exams)',
    latest: 'latest',
    noAttempts: 'No attempts recorded during this period.',
    startExercise: 'Start an Exercise →',
    subject: 'Subject',
    coefficient: 'Coeff.',
    grade: 'Grade',
    status: 'Status',
    score: 'Score',
    duration: 'Duration',
    date: 'Date',
    achievements: 'Achievements & Milestones',
    badges: 'badges unlocked',
    formulas: 'Methodology & Calculation Formulas (UTC source of truth)',
    reference: 'Reference:',
    week: 'This Week',
    month: 'This Month',
    term: 'Term 2 (90 days)',
    year: 'Full Year',
    veryGood: 'Very Good',
    good: 'Good',
    fairlyGood: 'Fairly Good',
    pass: 'Pass',
    improve: 'Needs Improvement',
  },
} as const;

function getTimeframeLabel(timeframe: TimeframeKey, uiLang: UiLang): string {
  const copy = UI_COPY[uiLang];
  return {
    week: copy.week,
    month: copy.month,
    term2: copy.term,
    year: copy.year,
  }[timeframe];
}

function getMentionLabel(grade: number, uiLang: UiLang): string {
  const copy = UI_COPY[uiLang];
  if (grade >= 16) return copy.veryGood;
  if (grade >= 14) return copy.good;
  if (grade >= 12) return copy.fairlyGood;
  if (grade >= 10) return copy.pass;
  return copy.improve;
}

export const ProgressAnalyticsView: React.FC<ProgressAnalyticsViewProps> = ({
  uiLang = 'ar',
  onNavigateToPractice,
}) => {
  const copy = UI_COPY[uiLang];
  const [timeframe, setTimeframe] = useState<TimeframeKey>('year');
  const [analytics, setAnalytics] = useState<ProgressAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<string>('En cours...');
  const [showFormulas, setShowFormulas] = useState(false);

  const loadAnalytics = useCallback(async (tf: TimeframeKey, isManualRefresh = false) => {
    if (isManualRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await apiFetch(`/api/progress/analytics?timeframe=${encodeURIComponent(tf)}`);
      const { data, errorMessage } = await parseApiJson<ProgressAnalyticsResponse>(
        res,
        'Impossible de charger vos statistiques de progression.'
      );
      if (errorMessage || !data) {
        throw new Error(errorMessage || `Erreur serveur (${res.status})`);
      }
      setAnalytics(data);
      setSyncedAt(
        new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Impossible de charger vos statistiques de progression.'
      );
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAnalytics(timeframe);
    const unsub = subscribeStudyProgressUpdated((detail) => {
      if (
        detail.source === 'exercise' ||
        detail.source === 'mock_exam' ||
        detail.source === 'lesson' ||
        detail.source === 'study_session' ||
        detail.source === 'goal_update'
      ) {
        void loadAnalytics(timeframe, true);
      }
    });
    return unsub;
  }, [timeframe, loadAnalytics]);

  const handleExportReport = () => {
    if (!analytics) return;
    const { student, summary, subjectPerformance, weakTopics } = analytics;
    const actualMins = summary.actualStudyMinutes ?? summary.totalStudyMinutes;
    const actualHrs = summary.actualStudyHours ?? summary.totalStudyHours;
    const aiMins = summary.estimatedAiMinutes ?? 0;
    const predictedLabel =
      summary.hasPerformanceData && summary.predictedGrade !== null
        ? `${summary.predictedGrade.toFixed(2)} / 20 (Moyenne pondérée par coefficients)`
        : 'Aucune tentative notée sur la période';

    const lines = [
      'FAHAMNI — Bulletin Analytique de Progression (Format ONEC)',
      `Candidat: ${student.fullName} | Niveau: ${student.educationLevel} | Filière: ${student.branch}`,
      `Wilaya: ${student.wilaya || 'Algérie'} | Établissement: ${student.lycee || 'Non renseigné'}`,
      `${copy.year}: ${getTimeframeLabel(timeframe, uiLang)} | ${copy.estimatedGrade}: ${predictedLabel}`,
      `Temps d'étude réel: ${actualHrs} h (${actualMins} min) | Temps IA estimé (séparé): ${aiMins} min (${summary.aiExchangesCount} échanges)`,
      `Tentatives vérifiées: ${summary.totalAttempts} | Exercices répondus: ${summary.totalExercisesSolved} (${summary.accuracyPercent}% précision pondérée)`,
      `BAC Blancs complétés: ${summary.mockExamsCompleted}${summary.mockExamStats?.averageScore20 !== null && summary.mockExamStats?.averageScore20 !== undefined ? ` (Moyenne ${summary.mockExamStats.averageScore20.toFixed(2)}/20)` : ''} | Annales maîtrisées: ${summary.examsMasteredCount}`,
      '',
      'Matière | Coeff | Sessions | Maîtrise | Note Estimée | Point à renforcer',
      ...subjectPerformance.map(
        (m) =>
          `${m.subjectName} | Coeff ${m.coeff} | ${m.attemptsCount} | ${m.masteryPercent}% | ${m.estimatedGrade !== null ? `${m.estimatedGrade.toFixed(1)}/20` : 'N/A'} | ${m.weakPoint}`
      ),
      '',
      'Thèmes faibles détectés:',
      ...(weakTopics.length > 0
        ? weakTopics.map((w) => `- ${w.topic} (${w.subject}) — ${w.misses} erreur(s)`)
        : ['- Aucun thème faible enregistré sur cette période.']),
    ].join('\n');

    const blob = new Blob([lines], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(blob, `FAHAMNI-Rapport-Progression-${timeframe}.txt`);
  };

  if (loading && !analytics) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3 px-6">
        <Loader2 className="w-8 h-8 text-primary animate-spin" />
        <p className="text-sm font-semibold text-on-surface-variant">
          {copy.loading}
        </p>
      </div>
    );
  }

  if (error && !analytics) {
    return (
      <div className="max-w-2xl mx-auto my-12 p-6 rounded-2xl bg-error-container text-on-error-container flex flex-col gap-4">
        <div className="flex items-center gap-2.5">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <h2 className="font-bold text-sm">{copy.error}</h2>
        </div>
        <p className="text-xs">{error}</p>
        <div>
          <button
            type="button"
            onClick={() => void loadAnalytics(timeframe)}
            className="px-4 py-2 rounded-lg bg-on-error-container text-surface-container-lowest text-xs font-bold cursor-pointer"
          >
            {copy.retry}
          </button>
        </div>
      </div>
    );
  }

  if (!analytics) return null;

  const { student, summary, weeklyBars, subjectPerformance, weakTopics, recentResults, achievements } =
    analytics;

  const actualStudyMinutes = summary.actualStudyMinutes ?? summary.totalStudyMinutes;
  const actualStudyHours = summary.actualStudyHours ?? summary.totalStudyHours;
  const estimatedAiMinutes = summary.estimatedAiMinutes ?? 0;
  const totalWeeklyHours =
    summary.currentWeekActualHours ??
    Number((weeklyBars.reduce((acc, b) => acc + b.totalMinutes, 0) / 60).toFixed(1));
  const currentWeekAiMinutes =
    summary.currentWeekEstimatedAiMinutes ??
    weeklyBars.reduce((acc, b) => acc + (b.estimatedAiMinutes ?? 0), 0);
  const weeklyGoalHours = Number(((student.dailyGoalMinutes * 7) / 60).toFixed(1));
  const peakDay = weeklyBars.reduce(
    (best, cur) => (cur.totalMinutes > best.totalMinutes ? cur : best),
    weeklyBars[0]
  );
  const activeDaysCount = weeklyBars.filter((b) => b.totalMinutes > 0).length;
  const totalCoeff = subjectPerformance.reduce((sum, s) => sum + s.coeff, 0);
  const unlockedAchievements = achievements.filter((a) => a.unlocked).length;

  return (
    <div className="flex flex-col w-full">
      {/* Header Zone */}
      <div className="px-6 lg:px-12 py-8 bg-surface-container-lowest shadow-sm">
        <div className="max-w-7xl mx-auto flex flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary-fixed text-on-primary-fixed text-xs uppercase tracking-wider font-bold">
                <span className="w-2 h-2 rounded-full bg-primary" />
                {student.educationLevel} • {student.branch}
              </span>
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-semibold">
                <Verified className="w-3.5 h-3.5" />
                {summary.totalAttempts} session(s) analysée(s)
              </span>
              <span className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-surface-container-high text-on-surface-variant text-xs font-semibold">
                <Award className="w-3.5 h-3.5 text-tertiary" />
                Objectif : {student.targetGrade.toFixed(2)}/20
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-on-surface-variant uppercase tracking-widest hidden sm:inline font-bold">
                DOSSIER CANDIDAT
              </span>
              <span className="font-code-formula text-xs text-secondary font-bold">
                {student.fullName}
              </span>
            </div>
          </div>

          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="max-w-3xl">
              <p className="text-xs uppercase tracking-wider text-primary font-bold mb-1">
                Analytics &amp; Curricular Mastery Engine • {student.wilaya || 'Algérie'}
              </p>
              <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface tracking-tight flex flex-wrap items-center gap-3">
                <span>{copy.engine}</span>
                <span className="text-primary font-bold text-xl sm:text-2xl font-arabic" dir="rtl">
                  تقدمي وإحصائياتي
                </span>
              </h1>
              <p className="text-sm text-on-surface-variant mt-2 leading-relaxed">
                Suivi en temps réel de votre temps d&apos;étude, précision aux exercices, simulations BAC Blanc et maîtrise par matière calculés directement depuis votre historique Fahamni.
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0 flex-wrap">
              <button
                type="button"
                onClick={handleExportReport}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container-high transition-all text-xs font-semibold shadow-xs cursor-pointer"
              >
                <Download className="w-4 h-4 text-primary" />
                <span>{copy.export}</span>
              </button>
              <button
                type="button"
                disabled={refreshing}
                onClick={() => void loadAnalytics(timeframe, true)}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary-container text-on-primary hover:bg-primary transition-all text-xs font-semibold shadow-sm cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                <span>{copy.recalculate}</span>
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-xl bg-error-container text-on-error-container text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Timeframe Selector */}
          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            <div className="inline-flex p-1 rounded-xl bg-surface-container-low shadow-inner overflow-x-auto max-w-full">
              {(['week', 'month', 'term2', 'year'] as const).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`px-4 py-1.5 rounded-lg text-xs transition-all cursor-pointer whitespace-nowrap ${
                    timeframe === tf
                      ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface font-medium'
                  }`}
                >
                  {getTimeframeLabel(tf, uiLang)}
                </button>
              ))}
            </div>
            <div className="text-on-surface-variant text-xs font-medium">
              {copy.lastSync} <strong className="text-secondary">{syncedAt}</strong>
            </div>
          </div>
        </div>
      </div>

      {/* Dashboard Canvas */}
      <div className="px-6 lg:px-12 py-8 max-w-7xl mx-auto w-full space-y-8">
        {/* 4 KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
          {/* Card 1: Recorded Study Hours (distinct from Estimated AI Time) */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                {copy.studyTime}
              </span>
              <span className="p-2 rounded-xl bg-primary-fixed text-primary">
                <Timer className="w-4 h-4" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                  {actualStudyHours.toFixed(1)}
                </span>
                <span className="text-xs text-on-surface-variant">hrs</span>
                <span className="text-[11px] font-bold text-secondary bg-secondary-container px-2 py-0.5 rounded-full ms-auto font-code-formula">
                  {actualStudyMinutes} min
                </span>
              </div>
              <div className="mt-3 w-full h-8 flex items-end gap-1">
                {weeklyBars.map((b, i) => (
                  <span
                    key={b.day}
                    style={{ height: `${Math.max(12, b.heightPct)}%` }}
                    className={`w-full rounded-t ${
                      b.totalMinutes > 0
                        ? i >= 4
                          ? 'bg-primary-container'
                          : 'bg-primary-fixed-dim'
                        : 'bg-surface-container-high'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div className="pt-3 bg-surface-container-low/60 -mx-6 -mb-6 px-6 py-3 text-xs text-on-surface-variant truncate">
              IA estimé (séparé) : <strong className="text-on-surface">~{estimatedAiMinutes} min</strong> ({summary.aiExchangesCount} échanges)
            </div>
          </div>

          {/* Card 2: Study Streak */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                {copy.streak}
              </span>
              <span className="p-2 rounded-xl bg-tertiary-fixed text-tertiary">
                <Flame className="w-4 h-4 fill-current" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                  {summary.studyStreakDays}
                </span>
                <span className="text-xs text-on-surface-variant font-semibold">Jours Consécutifs</span>
              </div>
              <div className="mt-4 flex items-center justify-between gap-1">
                {weeklyBars.map((b) => (
                  <span
                    key={b.day}
                    title={`${b.day}: ${b.totalMinutes} min`}
                    className={`h-2 flex-1 rounded-full ${
                      b.totalMinutes > 0 ? 'bg-secondary' : 'bg-surface-container-highest'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div className="pt-3 bg-surface-container-low/60 -mx-6 -mb-6 px-6 py-3 text-xs text-on-surface-variant truncate">
              {activeDaysCount}/7 jours actifs • Record : <strong className="text-on-surface">{summary.longestStreakDays ?? summary.studyStreakDays} j</strong>
            </div>
          </div>

          {/* Card 3: Exercises & Mock Exams */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-on-surface-variant font-bold">
                Exercices &amp; BAC Blancs
              </span>
              <span className="p-2 rounded-xl bg-secondary-container text-secondary">
                <CheckCircle2 className="w-4 h-4" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-on-surface">
                  {summary.totalAttempts}
                </span>
                <span className="text-xs text-on-surface-variant">Sessions notées</span>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <div className="flex-1 h-2 bg-surface-container-highest rounded-full overflow-hidden">
                  <div
                    className="h-full bg-secondary rounded-full transition-all"
                    style={{ width: `${Math.min(100, Math.max(0, summary.accuracyPercent))}%` }}
                  />
                </div>
                <span className="font-code-formula text-secondary font-bold text-xs">
                  {summary.accuracyPercent}%
                </span>
              </div>
            </div>
            <div className="pt-3 bg-surface-container-low/60 -mx-6 -mb-6 px-6 py-3 text-xs text-on-surface-variant truncate">
              {summary.mockExamsCompleted} BAC Blanc(s)
              {summary.mockExamStats?.averageScore20 !== null &&
              summary.mockExamStats?.averageScore20 !== undefined
                ? ` • Moy. ${summary.mockExamStats.averageScore20.toFixed(1)}/20`
                : ` • ${summary.examsMasteredCount} annale(s) maîtrisée(s)`}
            </div>
          </div>

          {/* Card 4: Predicted Grade */}
          <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col justify-between overflow-hidden">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-primary font-bold">
                Note Estimée {student.educationLevel}
              </span>
              <span className="p-2 rounded-xl bg-primary-fixed text-primary">
                <GraduationCap className="w-4 h-4" />
              </span>
            </div>
            <div className="my-4">
              <div className="flex items-baseline gap-2">
                <span className="font-code-formula text-3xl font-extrabold text-primary">
                  {summary.hasPerformanceData && summary.predictedGrade !== null
                    ? summary.predictedGrade.toFixed(2)
                    : '—'}
                </span>
                <span className="text-xs text-on-surface-variant">/ 20</span>
                <span className="text-[10px] font-bold text-primary bg-primary-fixed px-2 py-0.5 rounded-full ms-auto">
                  {summary.hasPerformanceData ? 'Pondéré Coeff' : 'En attente'}
                </span>
              </div>
              <div className="mt-2 text-xs font-bold text-on-surface flex items-center gap-1.5">
                <Trophy className="w-4 h-4 text-tertiary" />
                <span>
                  {summary.hasPerformanceData && summary.predictedGrade !== null
                    ? getMentionLabel(summary.predictedGrade, uiLang)
                    : 'Complétez un exercice noté'}
                </span>
              </div>
            </div>
            <div className="pt-3 bg-primary-container text-on-primary -mx-6 -mb-6 px-6 py-3 text-xs font-medium truncate">
              Cible personnelle : {student.targetGrade.toFixed(2)} / 20 • {summary.examsViewedCount} annale(s) vue(s)
            </div>
          </div>
        </div>

        {/* Stacked Activity Chart + Competency Matrix */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-7 bg-surface-container-lowest rounded-2xl p-6 lg:p-8 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] uppercase tracking-wider text-primary font-bold">
                    TEMPS DE TRAVAIL HEBDOMADAIRE
                  </span>
                  <span className="w-1.5 h-1.5 rounded-full bg-secondary" />
                  <span className="text-xs text-on-surface-variant font-arabic" dir="rtl">
                    نشاط المراجعة الأسبوعي
                  </span>
                </div>
                <h2 className="text-xl font-bold text-on-surface mt-1">
                  Weekly Study Activity &amp; Autonomous Engagement
                </h2>
              </div>
              <div className="flex items-center gap-3 text-xs text-on-surface-variant flex-wrap">
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded bg-primary" /> Maths &amp; Sciences
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded bg-secondary" /> Physique
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-3 h-3 rounded bg-surface-tint opacity-50" /> Autres
                </span>
              </div>
            </div>

            <div className="mb-6 p-4 rounded-xl bg-surface-container-low flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <TrendingUp className="w-6 h-6 text-secondary shrink-0" />
                <div>
                  <p className="text-sm font-bold text-on-surface">
                    {totalWeeklyHours} hrs réelles cette semaine{' '}
                    <span className="text-on-surface-variant font-normal">
                      / Objectif {weeklyGoalHours}h (Sam – Ven UTC)
                    </span>
                  </p>
                  <p className="text-xs text-secondary font-medium">
                    {totalWeeklyHours >= weeklyGoalHours
                      ? 'Objectif hebdomadaire atteint — excellent rythme de préparation.'
                      : currentWeekAiMinutes > 0
                        ? `+ ~${currentWeekAiMinutes} min estimées avec le Tuteur IA cette semaine (comptées séparément).`
                        : 'Continuez vos exercices, leçons et sessions chronométrées pour compléter votre objectif.'}
                  </p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full bg-surface-container-lowest font-code-formula font-bold text-xs text-primary shadow-xs">
                Pic : {peakDay?.day ?? '—'} ({peakDay ? `${peakDay.totalMinutes} min` : '0 min'})
              </span>
            </div>

            <div className="grid grid-cols-7 gap-2 lg:gap-4 h-64 items-end pt-6 px-2">
              {weeklyBars.map((b) => (
                <div key={b.day} className="flex flex-col items-center h-full justify-end group">
                  <div className="text-[11px] font-code-formula text-on-surface-variant mb-1 group-hover:text-primary font-bold">
                    {b.totalMinutes >= 60 ? `${b.totalHours}h` : `${b.totalMinutes}m`}
                  </div>
                  <div
                    style={{ height: `${b.heightPct}%` }}
                    className="w-full max-w-[42px] flex flex-col-reverse rounded-t-lg overflow-hidden bg-surface-container-low"
                  >
                    {b.totalMinutes > 0 ? (
                      <>
                        <div style={{ height: `${b.mathPct}%` }} className="w-full bg-primary" />
                        <div style={{ height: `${b.physPct}%` }} className="w-full bg-secondary" />
                        <div style={{ height: `${b.langPct}%` }} className="w-full bg-surface-tint opacity-50" />
                      </>
                    ) : (
                      <div className="w-full h-full bg-surface-container-high" />
                    )}
                  </div>
                  <span className="text-xs text-on-surface-variant mt-2 font-semibold">{b.day}</span>
                  <span className="text-[10px] text-on-surface-variant/70 font-arabic" dir="rtl">
                    {b.ar}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Right: Curricular Competency Matrix */}
          <div className="lg:col-span-5 bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-on-surface">{copy.competency}</h2>
                <span className="text-xs text-on-surface-variant">
                  Total Coefficients : {totalCoeff} • {subjectPerformance.length} matières
                </span>
              </div>
              <button
                type="button"
                onClick={onNavigateToPractice}
                className="text-xs text-primary font-bold hover:underline cursor-pointer"
              >
                S&apos;entraîner →
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-start text-xs">
                <thead>
                  <tr className="text-on-surface-variant border-b border-surface-container">
                    <th className="py-2 font-bold">Matière</th>
                    <th className="py-2 font-bold">Coeff</th>
                    <th className="py-2 font-bold">Note</th>
                    <th className="py-2 font-bold text-end">Statut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-surface-container">
                  {subjectPerformance.map((row) => (
                    <tr key={row.subjectId} className="hover:bg-surface-container-low/60">
                      <td className="py-2.5 pe-2">
                        <span className="font-bold text-on-surface block">{row.subjectName}</span>
                        <span className="text-[10px] text-on-surface-variant line-clamp-1">
                          {row.weakPoint}
                        </span>
                      </td>
                      <td className="py-2.5 font-code-formula font-bold text-primary">×{row.coeff}</td>
                      <td className="py-2.5 font-code-formula font-bold text-on-surface">
                        {row.estimatedGrade !== null ? row.estimatedGrade.toFixed(1) : '—'}
                      </td>
                      <td className="py-2.5 text-end">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold whitespace-nowrap ${
                            row.status === 'Priorité IA'
                              ? 'bg-error-container text-on-error-container'
                              : row.status === 'Excellence'
                                ? 'bg-secondary-container text-on-secondary-container'
                                : row.status === 'À démarrer'
                                  ? 'bg-surface-container-high text-on-surface-variant'
                                  : 'bg-primary-fixed text-on-primary-fixed'
                          }`}
                        >
                          {row.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Weak Topics + Recent Results + Achievements */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left: Weak Topics & Recent Attempts */}
          <div className="lg:col-span-7 flex flex-col gap-6">
            {/* Weak Topics */}
            <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-error" />
                  <h2 className="text-base font-bold text-on-surface">
                    {copy.weakTopics}
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={onNavigateToPractice}
                  className="px-3 py-1.5 rounded-lg bg-primary-fixed text-primary text-xs font-bold hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
                >
                  Lancer Remédiation
                </button>
              </div>

              {weakTopics.length === 0 ? (
                <div className="p-4 rounded-xl bg-surface-container-low text-xs text-on-surface-variant flex items-center gap-2.5">
                  <Target className="w-4 h-4 text-secondary shrink-0" />
                  <span>
                    {copy.noWeakTopics}
                  </span>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {weakTopics.map((wt) => (
                    <div
                      key={`${wt.subject}-${wt.topic}`}
                      className="p-3.5 rounded-xl bg-error-container/25 border border-error/20 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <span className="text-xs font-bold text-on-surface block truncate">
                          {wt.topic}
                        </span>
                        <span className="text-[11px] text-on-surface-variant">{wt.subject}</span>
                      </div>
                      <span className="px-2 py-0.5 rounded-full bg-error-container text-on-error-container font-code-formula text-[11px] font-bold shrink-0">
                        {wt.misses}× à revoir
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recent Results Table */}
            <div className="bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-on-surface">
                  {copy.recent}
                </h2>
                <span className="text-xs text-on-surface-variant font-code-formula">
                  {recentResults.length} dernier(s)
                </span>
              </div>

              {recentResults.length === 0 ? (
                <div className="p-4 rounded-xl bg-surface-container-low text-xs text-on-surface-variant flex items-center justify-between gap-3">
                  <span>{copy.noAttempts}</span>
                  <button
                    type="button"
                    onClick={onNavigateToPractice}
                    className="text-primary font-bold hover:underline cursor-pointer shrink-0"
                  >
                    {copy.startExercise}
                  </button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-start text-xs">
                    <thead>
                      <tr className="text-on-surface-variant border-b border-surface-container">
                        <th className="py-2 font-bold">Matière</th>
                        <th className="py-2 font-bold">Type</th>
                        <th className="py-2 font-bold">Score</th>
                        <th className="py-2 font-bold">Durée</th>
                        <th className="py-2 font-bold text-end">Date</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-container">
                      {recentResults.map((res) => (
                        <tr key={res.id} className="hover:bg-surface-container-low/60">
                          <td className="py-2.5 font-bold text-on-surface">{res.subjectName}</td>
                          <td className="py-2.5">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                res.attemptType === 'TIMED_MOCK'
                                  ? 'bg-primary-fixed text-primary'
                                  : 'bg-surface-container-high text-on-surface-variant'
                              }`}
                            >
                              {res.attemptType === 'TIMED_MOCK' ? 'BAC Blanc' : 'Exercice'}
                            </span>
                          </td>
                          <td className="py-2.5 font-code-formula font-bold text-secondary">
                            {res.score}/{res.maxScore} ({res.accuracyPercent}%)
                          </td>
                          <td className="py-2.5 font-code-formula text-on-surface-variant">
                            <span className="inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              {Math.max(1, Math.round(res.durationSeconds / 60))}m
                            </span>
                          </td>
                          <td className="py-2.5 text-end text-on-surface-variant">
                            {new Date(res.completedAt).toLocaleDateString('fr-FR', {
                              day: '2-digit',
                              month: 'short',
                            })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Right: Achievements */}
          <div className="lg:col-span-5 bg-surface-container-lowest rounded-2xl p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-on-surface">Accomplissements &amp; Jalons</h2>
                <span className="text-xs text-on-surface-variant">
                  {unlockedAchievements}/{achievements.length} badges débloqués
                </span>
              </div>
              <Trophy className="w-5 h-5 text-tertiary" />
            </div>

            <div className="flex flex-col gap-3">
              {achievements.map((ach) => (
                <div
                  key={ach.id}
                  className={`p-3.5 rounded-xl flex items-center justify-between gap-3 transition-all ${
                    ach.unlocked
                      ? 'bg-secondary-container/35 border border-secondary/30'
                      : 'bg-surface-container-low opacity-80'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <span
                      className={`p-2 rounded-lg shrink-0 ${
                        ach.unlocked
                          ? 'bg-secondary text-on-secondary'
                          : 'bg-surface-container-highest text-on-surface-variant'
                      }`}
                    >
                      {ach.unlocked ? (
                        <CheckCircle2 className="w-4 h-4" />
                      ) : (
                        <Lock className="w-4 h-4" />
                      )}
                    </span>
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-on-surface block">{ach.title}</span>
                      <span className="text-[11px] text-on-surface-variant block leading-snug">
                        {ach.description}
                      </span>
                    </div>
                  </div>
                  <span
                    className={`font-code-formula text-[11px] font-bold px-2.5 py-1 rounded-full shrink-0 ${
                      ach.unlocked
                        ? 'bg-secondary-container text-on-secondary-container'
                        : 'bg-surface-container-lowest text-on-surface-variant'
                    }`}
                  >
                    {ach.progressLabel}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Documented Metric Formulas Disclosure */}
        {analytics.metricFormulas && analytics.metricFormulas.length > 0 && (
          <div className="bg-surface-container-lowest rounded-2xl p-5 shadow-sm">
            <button
              type="button"
              onClick={() => setShowFormulas((prev) => !prev)}
              className="w-full flex items-center justify-between gap-3 text-start cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <Info className="w-4 h-4 text-primary shrink-0" />
                <span className="text-xs font-bold text-on-surface">
                  Méthodologie &amp; Formules de Calcul (Source unique UTC)
                </span>
              </div>
              <ChevronDown
                className={`w-4 h-4 text-on-surface-variant transition-transform ${
                  showFormulas ? 'rotate-180' : ''
                }`}
              />
            </button>
            {showFormulas && (
              <div className="mt-4 pt-4 border-t border-surface-container grid grid-cols-1 md:grid-cols-2 gap-3">
                {analytics.metricFormulas.map((item) => (
                  <div
                    key={item.id}
                    className="p-3 rounded-xl bg-surface-container-low text-xs space-y-1"
                  >
                    <p className="font-bold text-on-surface">{item.metric}</p>
                    <p className="text-on-surface-variant leading-relaxed">{item.formula}</p>
                    <p className="text-[11px] text-primary font-medium">
                      Référence : {item.dateBoundary}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
