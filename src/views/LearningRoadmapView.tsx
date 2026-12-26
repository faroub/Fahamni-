import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Brain,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  GitBranch,
  History,
  Loader2,
  Play,
  RefreshCw,
  Save,
  Scale,
  Sparkles,
  Target,
  Verified,
  Wand2,
} from 'lucide-react';
import { PageId, UiLang } from '../types';
import { MathText } from '../components/MathText';
import { apiFetch, parseApiJson } from '../lib/api';
import {
  notifyStudyProgressUpdated,
  subscribeStudyProgressUpdated,
} from '../lib/studyProgressEvents';

interface LearningRoadmapViewProps {
  uiLang?: UiLang;
  onAskTutorTopic: (prompt: string, subject: string) => void;
  onNavigate: (page: PageId) => void;
  onGoalsUpdated?: () => Promise<void> | void;
}

const UI_COPY = {
  ar: {
    loading: 'جارٍ تحميل مسارك والدروس الرقمية...',
    loadError: 'تعذر تحميل مساري التعليمي',
    retry: 'إعادة المحاولة',
    title: 'مساري التعليمي والدروس الرقمية',
    subtitle: 'دروس تفاعلية منظمة حسب المواد والمعاملات الرسمية. أكمل الدروس لتحديث تقدمك.',
    personalGoal: 'الهدف الشخصي',
    globalProgress: 'التقدم العام:',
    courseTime: 'وقت الدروس المكتملة:',
    activePath: 'المسار النشط',
    streak: 'سلسلة الدراسة:',
    days: 'يوم',
    completion: 'معدل الإكمال:',
    lessonProgress: 'تقدم الدروس الرقمية',
    completedLessons: 'دروس مكتملة',
    nextLesson: 'الدرس التالي المقترح',
    readLesson: 'اقرأ الدرس',
    studyAi: 'ادرس مع الأستاذ الذكي',
    allDone: 'أكملت كل الدروس المنشورة! انتقل إلى المواضيع أو المحاكاة.',
    goals: 'أهداف التعلم ووتيرته اليومية',
    goalsDesc: 'تؤثر هذه الأهداف في لوحة التحكم وحساب تقدمك وخطط الدراسة.',
    dailyGoal: 'هدف الدراسة اليومي',
    targetAverage: 'المعدل المستهدف',
    saveGoals: 'حفظ أهدافي',
    coefficientPlan: 'خطة المعاملات الرسمية',
    coefficient: 'المعامل',
    basedOnGoal: 'تعتمد على هدفك',
    weekly: 'أسبوعياً',
    recommendedAllocation: 'التوزيع المقترح:',
    lessons: 'دروس',
    spacedPlan: 'جدول المراجعة المتباعدة',
    spacedDesc: 'مرتبط بالدروس المكتملة ونقاط الضعف المكتشفة في مركز التدريب.',
    reviseAi: 'راجع مع الأستاذ الذكي',
    courses: 'المواد والدروس الرقمية',
    selectCourse: 'اختر مادة لقراءة الدروس التفاعلية وحفظ تقدمك.',
    activeSubjects: 'مواد نشطة',
    lesson: 'درس',
    aiPlan: 'خطة ذكية لهذه المادة',
    completed: 'مكتملة',
    formulas: 'القوانين والنقاط الأساسية',
    linkedPapers: 'عرض المواضيع المرتبطة',
    recommended: 'الدروس المقترحة',
    prioritized: 'مرتبة حسب مستواك ومعاملاتك ونتائجك في مركز التدريب:',
    congratulations: 'أحسنت! أكملت جميع الدروس المتاحة.',
    spaced: 'المراجعة المتباعدة',
    synced: 'متزامن',
  },
  fr: {
    loading: 'Chargement de votre parcours et des leçons numériques...',
    loadError: 'Impossible de charger mon parcours d’apprentissage',
    retry: 'Réessayer',
    title: 'Mon parcours et mes cours numériques',
    subtitle: 'Des leçons interactives structurées par matière et coefficient officiel. Terminez-les pour actualiser votre progression.',
    personalGoal: 'Objectif personnel',
    globalProgress: 'Progression globale :',
    courseTime: 'Temps des cours validés :',
    activePath: 'Parcours actif',
    streak: 'Série :',
    days: 'jours',
    completion: 'Taux d’accomplissement :',
    lessonProgress: 'Progression des leçons numériques',
    completedLessons: 'leçons validées',
    nextLesson: 'Prochaine leçon recommandée',
    readLesson: 'Lire la leçon',
    studyAi: 'Étudier avec l’IA',
    allDone: 'Toutes les leçons sont validées ! Passez aux annales ou aux simulations.',
    goals: 'Objectifs d’apprentissage et rythme quotidien',
    goalsDesc: 'Ces objectifs alimentent votre tableau de bord, vos statistiques et vos plans FAHAMNI AI.',
    dailyGoal: 'Objectif quotidien d’étude',
    targetAverage: 'Moyenne cible',
    saveGoals: 'Enregistrer mes objectifs',
    coefficientPlan: 'Planificateur par coefficients officiels',
    coefficient: 'Coeff.',
    basedOnGoal: 'Basé sur votre objectif',
    weekly: 'semaine',
    recommendedAllocation: 'Répartition conseillée :',
    lessons: 'leçons',
    spacedPlan: 'Calendrier de révision espacée',
    spacedDesc: 'Synchronisé avec vos leçons terminées et les points faibles du centre d’entraînement.',
    reviseAi: 'Réviser avec l’IA',
    courses: 'Matières et cours numériques',
    selectCourse: 'Sélectionnez une matière pour consulter les leçons et enregistrer votre progression.',
    activeSubjects: 'matières actives',
    lesson: 'leçon',
    aiPlan: 'Plan IA pour cette matière',
    completed: 'validées',
    formulas: 'Formules et notions clés',
    linkedPapers: 'Voir les sujets associés',
    recommended: 'Leçons recommandées',
    prioritized: 'Priorisées selon votre niveau, vos coefficients et vos résultats au centre d’entraînement :',
    congratulations: 'Félicitations ! Toutes les leçons disponibles sont terminées.',
    spaced: 'Révision espacée',
    synced: 'Synchronisé',
  },
  en: {
    loading: 'Loading your learning path and digital lessons...',
    loadError: 'Could not load My Learning',
    retry: 'Retry',
    title: 'My Learning Path & Digital Courses',
    subtitle: 'Interactive lessons organized by subject and official coefficients. Complete lessons to update your progress.',
    personalGoal: 'Personal Goal',
    globalProgress: 'Overall progress:',
    courseTime: 'Completed lesson time:',
    activePath: 'Active Path',
    streak: 'Study streak:',
    days: 'days',
    completion: 'Completion rate:',
    lessonProgress: 'Digital Lesson Progress',
    completedLessons: 'lessons completed',
    nextLesson: 'Next Recommended Lesson',
    readLesson: 'Read Lesson',
    studyAi: 'Study with AI',
    allDone: 'All published lessons are complete! Move on to exam papers or mock exams.',
    goals: 'Learning Goals & Daily Pace',
    goalsDesc: 'These goals guide your dashboard, progress calculations, and FAHAMNI AI study plans.',
    dailyGoal: 'Daily Study Goal',
    targetAverage: 'Target Grade',
    saveGoals: 'Save My Goals',
    coefficientPlan: 'Official Coefficient Planner',
    coefficient: 'Coeff.',
    basedOnGoal: 'Based on your target',
    weekly: 'week',
    recommendedAllocation: 'Recommended allocation:',
    lessons: 'lessons',
    spacedPlan: 'Spaced Revision Schedule',
    spacedDesc: 'Synced with completed lessons and weak topics found in the Practice Center.',
    reviseAi: 'Review with AI',
    courses: 'Subjects & Digital Courses',
    selectCourse: 'Select a subject to read interactive lessons and save your progress.',
    activeSubjects: 'active subjects',
    lesson: 'lesson',
    aiPlan: 'AI plan for this subject',
    completed: 'completed',
    formulas: 'Formulas & Key Takeaways',
    linkedPapers: 'View Related Papers',
    recommended: 'Recommended Lessons',
    prioritized: 'Prioritized by your level, coefficients, and Practice Center results:',
    congratulations: 'Congratulations! You completed all available lessons.',
    spaced: 'Spaced Repetition',
    synced: 'Synced',
  },
} as const;

interface LessonItem {
  id: number;
  courseId: number;
  title: string;
  arabicTitle: string;
  contentMarkdown: string;
  keyFormulas: string[];
  estimatedMinutes: number;
  sortOrder: number;
  status: 'NOT_STARTED' | 'IN_PROGRESS' | 'COMPLETED' | 'MASTERED';
  masteryPercent: number;
  studyMinutes: number;
  lastAccessedAt: string | null;
}

interface CourseItem {
  id: number;
  slug: string;
  subjectId: number | null;
  levelCode: string;
  title: string;
  arabicTitle: string;
  description: string;
  estimatedMinutes: number;
  lessons: LessonItem[];
  completedLessonsCount: number;
  totalLessonsCount: number;
  progressPercent: number;
}

interface SubjectGroup {
  subjectId: number;
  code: string;
  name: string;
  arabicName: string;
  coefficient: number;
  colorToken: string;
  isWeakPriority: boolean;
  totalCourses: number;
  totalLessons: number;
  completedLessons: number;
  progressPercent: number;
  courses: CourseItem[];
}

interface LearningWorkspaceResponse {
  student: {
    educationLevel: string;
    academicYear: string;
    branch: string;
    dailyGoalMinutes: number;
    targetGrade: number;
    studyStreakDays: number;
  };
  overallStats: {
    totalCourses: number;
    totalLessons: number;
    completedLessons: number;
    overallCompletionPercent: number;
    totalLessonStudyMinutes: number;
  };
  subjectGroups: SubjectGroup[];
  recommendedLessons: (LessonItem & {
    courseTitle: string;
    levelCode: string;
    subjectId: number | null;
    subjectName: string;
    coefficient: number;
  })[];
  revisionSchedule: {
    id: string;
    title: string;
    subjectName: string;
    dueLabel: string;
    lessonId: number | null;
    completed: boolean;
  }[];
}

export const LearningRoadmapView: React.FC<LearningRoadmapViewProps> = ({
  uiLang = 'ar',
  onAskTutorTopic,
  onNavigate,
  onGoalsUpdated,
}) => {
  const copy = UI_COPY[uiLang];
  const [workspace, setWorkspace] = useState<LearningWorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'tree' | 'goals' | 'queue' | 'coeffs'>('tree');
  const [selectedSubjectId, setSelectedSubjectId] = useState<number | null>(null);
  const [onlyPending, setOnlyPending] = useState(false);
  const [expandedLessonId, setExpandedLessonId] = useState<number | null>(null);
  const [updatingLessonId, setUpdatingLessonId] = useState<number | null>(null);

  const [goalMinutesDraft, setGoalMinutesDraft] = useState(90);
  const [targetGradeDraft, setTargetGradeDraft] = useState(16.5);
  const [savingGoals, setSavingGoals] = useState(false);
  const [goalSavedMsg, setGoalSavedMsg] = useState<string | null>(null);
  const goalTimerRef = useRef<number | null>(null);

  const loadWorkspace = useCallback(async () => {
    setError(null);
    try {
      const res = await apiFetch('/api/learning/workspace');
      const { data, errorMessage } = await parseApiJson<LearningWorkspaceResponse>(
        res,
        'Impossible de charger votre parcours d’apprentissage.'
      );
      if (errorMessage || !data) throw new Error(errorMessage || `Erreur serveur (${res.status})`);
      setWorkspace(data);
      setGoalMinutesDraft(data.student.dailyGoalMinutes);
      setTargetGradeDraft(data.student.targetGrade);
      setSelectedSubjectId((prev) =>
        prev && data.subjectGroups.some((s) => s.subjectId === prev)
          ? prev
          : data.subjectGroups[0]?.subjectId ?? null
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de charger votre parcours d’apprentissage.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadWorkspace();
    const unsub = subscribeStudyProgressUpdated((detail) => {
      if (
        detail.source === 'exercise' ||
        detail.source === 'mock_exam' ||
        detail.source === 'study_session' ||
        detail.source === 'goal_update'
      ) {
        void loadWorkspace();
      }
    });
    return () => {
      unsub();
      if (goalTimerRef.current !== null) {
        window.clearTimeout(goalTimerRef.current);
      }
    };
  }, [loadWorkspace]);

  const handleToggleLessonStatus = async (lesson: LessonItem) => {
    const nextStatus =
      lesson.status === 'COMPLETED' || lesson.status === 'MASTERED' ? 'IN_PROGRESS' : 'COMPLETED';
    setUpdatingLessonId(lesson.id);
    setError(null);
    try {
      const res = await apiFetch(`/api/learning/lessons/${lesson.id}/progress`, {
        method: 'POST',
        body: JSON.stringify({
          status: nextStatus,
          studyMinutesDelta: nextStatus === 'COMPLETED' ? lesson.estimatedMinutes : 0,
        }),
      });
      const { errorMessage } = await parseApiJson(res, 'Impossible de mettre à jour la leçon.');
      if (errorMessage) throw new Error(errorMessage);
      notifyStudyProgressUpdated(
        'lesson',
        nextStatus === 'COMPLETED' ? lesson.estimatedMinutes : 0
      );
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de mettre à jour la leçon.');
    } finally {
      setUpdatingLessonId(null);
    }
  };

  const handleSaveGoals = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingGoals(true);
    setError(null);
    setGoalSavedMsg(null);
    try {
      const res = await apiFetch('/api/learning/goals', {
        method: 'PUT',
        body: JSON.stringify({
          dailyGoalMinutes: goalMinutesDraft,
          targetGrade: targetGradeDraft,
        }),
      });
      const { errorMessage } = await parseApiJson(res, 'Impossible de sauvegarder vos objectifs.');
      if (errorMessage) throw new Error(errorMessage);
      notifyStudyProgressUpdated('goal_update');
      await Promise.all([loadWorkspace(), Promise.resolve(onGoalsUpdated?.())]);
      setGoalSavedMsg('Objectifs d’apprentissage enregistrés dans PostgreSQL.');
      if (goalTimerRef.current !== null) {
        window.clearTimeout(goalTimerRef.current);
      }
      goalTimerRef.current = window.setTimeout(() => {
        setGoalSavedMsg(null);
        goalTimerRef.current = null;
      }, 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de sauvegarder vos objectifs.');
    } finally {
      setSavingGoals(false);
    }
  };

  if (loading && !workspace) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-3 px-6">
        <Loader2 className="w-8 h-8 text-primary animate-spin" />
        <p className="text-sm font-semibold text-on-surface-variant">
          {copy.loading}
        </p>
      </div>
    );
  }

  if (error && !workspace) {
    return (
      <div className="max-w-2xl mx-auto my-12 p-6 rounded-2xl bg-error-container text-on-error-container flex flex-col gap-4">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-5 h-5" />
          <h2 className="font-bold text-sm">{copy.loadError}</h2>
        </div>
        <p className="text-xs">{error}</p>
        <div>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="px-4 py-2 rounded-lg bg-on-error-container text-surface-container-lowest text-xs font-bold cursor-pointer"
          >
            {copy.retry}
          </button>
        </div>
      </div>
    );
  }

  if (!workspace) return null;

  const { student, overallStats, subjectGroups, recommendedLessons, revisionSchedule } = workspace;
  const activeSubject =
    subjectGroups.find((s) => s.subjectId === selectedSubjectId) ?? subjectGroups[0] ?? null;
  const nextLesson = recommendedLessons[0] ?? null;
  const totalCoeffs = subjectGroups.reduce((sum, s) => sum + s.coefficient, 0);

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
                <span className="w-2 h-2 rounded-full bg-secondary-fixed" />
                FAHAMNI DIGITAL LEARNING PATH
              </span>
              <span className="px-3 py-1 rounded-full bg-surface-container text-primary text-xs font-bold tracking-wide">
                {student.academicYear} • {student.branch}
              </span>
              <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-semibold">
                100% NUMÉRIQUE &amp; IA
              </span>
            </div>

            <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface tracking-tight mt-1">
              {copy.title}
              <span className="block text-xl sm:text-2xl text-primary font-bold mt-1 font-arabic">
                مساري التعليمي والدروس الرقمية التفاعلية
              </span>
            </h1>

            <p className="text-sm text-on-surface-variant leading-relaxed">
              <span className="text-on-surface font-semibold">
                {overallStats.totalCourses} cours officiels ({overallStats.totalLessons} leçons numériques)
              </span>{' '}
              structurés par matière et pondération algérienne. Validez vos leçons en direct pour actualiser votre progression globale.
            </p>
          </div>

          <div className="flex sm:flex-row lg:flex-col items-start lg:items-end justify-between gap-4 shrink-0 bg-surface-container-low p-5 rounded-2xl">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-primary-container text-on-primary flex items-center justify-center shadow-sm shrink-0">
                <Verified className="w-6 h-6" />
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-on-surface-variant uppercase font-semibold">
                  {copy.personalGoal}
                </span>
                <span className="text-base text-on-surface font-bold">
                  {student.targetGrade.toFixed(2)} / 20
                </span>
                <span className="font-code-formula text-xs text-primary font-bold">
                  {student.dailyGoalMinutes} min / jour
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-on-surface-variant">{copy.globalProgress}</span>
              <span className="text-xs px-2.5 py-1 rounded-lg bg-secondary-container text-on-secondary-container font-bold font-code-formula">
                {overallStats.completedLessons}/{overallStats.totalLessons} ({overallStats.overallCompletionPercent}%)
              </span>
            </div>
          </div>
        </div>

        {/* Segmented Modes */}
        <div className="flex flex-wrap items-center justify-between gap-4 bg-surface-container-low/60 -mx-6 -mb-6 lg:-mx-8 lg:-mb-8 px-6 lg:px-8 py-3.5 relative z-10">
          <div className="inline-flex p-1 rounded-xl bg-surface-container-lowest shadow-sm gap-1 overflow-x-auto max-w-full no-scrollbar">
            {[
              { id: 'tree' as const, label: 'Cours & Leçons (الدروس)', icon: GitBranch },
              { id: 'queue' as const, label: 'Planning Révision (المراجعة)', icon: CheckCircle2 },
              { id: 'coeffs' as const, label: 'Pondération Coeffs (المعاملات)', icon: Scale },
              { id: 'goals' as const, label: 'Mes Objectifs (الأهداف)', icon: Target },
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
            <span className="text-on-surface-variant">{copy.courseTime}</span>
            <span className="font-code-formula text-secondary font-bold">
              {overallStats.totalLessonStudyMinutes} min
            </span>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-error-container text-on-error-container text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {goalSavedMsg && (
        <div className="p-3.5 rounded-xl bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{goalSavedMsg}</span>
        </div>
      )}

      {/* MAIN TWO-COLUMN WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-8 flex flex-col gap-8">
          {/* ACTIVE RECOMMENDED NEXT LESSON BANNER */}
          <div className="rounded-3xl bg-gradient-to-br from-primary-container via-primary to-inverse-surface text-on-primary p-7 lg:p-8 shadow-lg relative overflow-hidden">
            <div className="relative z-10 flex flex-col gap-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-3 py-1 rounded-full bg-on-primary/20 text-on-primary text-xs font-bold uppercase tracking-wider">
                    {copy.activePath} • {student.educationLevel}
                  </span>
                  <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold">
                    {copy.streak} {student.studyStreakDays} {copy.days}
                  </span>
                </div>
                <span className="font-code-formula text-xs text-on-primary-container font-semibold">
                  {copy.completion} {overallStats.overallCompletionPercent}%
                </span>
              </div>

              <div className="flex flex-col gap-2">
                <div className="flex justify-between items-center text-xs text-on-primary-container">
                  <span>{copy.lessonProgress}</span>
                  <span className="font-bold text-on-primary">
                    {overallStats.completedLessons} / {overallStats.totalLessons} leçons validées
                  </span>
                </div>
                <div className="w-full h-2.5 bg-on-primary/15 rounded-full overflow-hidden p-0.5">
                  <div
                    className="h-full bg-secondary-fixed rounded-full transition-all"
                    style={{ width: `${Math.max(4, overallStats.overallCompletionPercent)}%` }}
                  />
                </div>
              </div>

              {nextLesson ? (
                <div className="bg-surface-container-lowest/10 backdrop-blur-xl rounded-2xl p-4 lg:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="flex items-start gap-3.5">
                    <div className="w-10 h-10 rounded-xl bg-on-primary text-primary flex items-center justify-center shrink-0 font-code-formula font-bold">
                      <BookOpen className="w-5 h-5" />
                    </div>
                    <div className="flex flex-col">
                      <span className="text-[11px] text-on-primary-container uppercase tracking-wide">
                        {copy.nextLesson} • {nextLesson.subjectName} ({copy.coefficient} {nextLesson.coefficient})
                      </span>
                      <span className="text-sm sm:text-base text-on-primary font-bold">
                        {nextLesson.title}
                      </span>
                      <span className="text-on-primary/80 text-xs mt-0.5">
                        {nextLesson.courseTitle} • ~{nextLesson.estimatedMinutes} min
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (nextLesson.subjectId) setSelectedSubjectId(nextLesson.subjectId);
                        setViewMode('tree');
                        setExpandedLessonId(nextLesson.id);
                      }}
                      className="px-4 py-2.5 rounded-xl bg-on-primary/15 hover:bg-on-primary/25 text-on-primary text-xs font-bold cursor-pointer"
                    >
                      {copy.readLesson}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onAskTutorTopic(
                          `Explique-moi étape par étape la leçon "${nextLesson.title}" (${nextLesson.subjectName}) avec les formules clés et un exercice d'application.`,
                          nextLesson.subjectName
                        )
                      }
                      className="px-4 py-2.5 rounded-xl bg-secondary-fixed text-on-secondary-fixed hover:bg-secondary-fixed-dim transition-all text-xs font-bold flex items-center justify-center gap-2 shadow-sm cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5 fill-current" />
                      {copy.studyAi}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-surface-container-lowest/10 rounded-2xl p-4 text-xs text-on-primary font-semibold">
                  {copy.allDone}
                </div>
              )}
            </div>
          </div>

          {/* VIEW MODE SWITCHES */}
          {viewMode === 'goals' ? (
            <form
              onSubmit={handleSaveGoals}
              className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-6"
            >
              <div>
                <h3 className="text-lg font-bold text-on-surface">
                  {copy.goals}
                </h3>
                <p className="text-xs text-on-surface-variant mt-1">
                  {copy.goalsDesc}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                <div className="p-4 rounded-2xl bg-surface-container-low flex flex-col gap-3">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>{copy.dailyGoal}</span>
                    <span className="font-code-formula text-primary text-base">
                      {goalMinutesDraft} min/j
                    </span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={300}
                    step={15}
                    value={goalMinutesDraft}
                    onChange={(e) => setGoalMinutesDraft(Number(e.target.value))}
                    aria-label="Objectif quotidien d'étude en minutes par jour"
                    aria-valuetext={`${goalMinutesDraft} minutes par jour`}
                    className="w-full accent-primary cursor-pointer"
                  />
                  <span className="text-[11px] text-on-surface-variant">
                    Soit ~{((goalMinutesDraft * 7) / 60).toFixed(1)} heures / semaine
                  </span>
                </div>

                <div className="p-4 rounded-2xl bg-surface-container-low flex flex-col gap-3">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>{copy.targetAverage} ({student.educationLevel})</span>
                    <span className="font-code-formula text-secondary text-base">
                      {targetGradeDraft.toFixed(2)} / 20
                    </span>
                  </div>
                  <input
                    type="range"
                    min={10}
                    max={19.5}
                    step={0.25}
                    value={targetGradeDraft}
                    onChange={(e) => setTargetGradeDraft(Number(e.target.value))}
                    aria-label={`Moyenne cible (${student.educationLevel})`}
                    aria-valuetext={`${targetGradeDraft.toFixed(2)} sur 20`}
                    className="w-full accent-secondary cursor-pointer"
                  />
                  <span className="text-[11px] text-on-surface-variant">
                    {targetGradeDraft >= 16
                      ? 'Objectif Mention Très Bien'
                      : targetGradeDraft >= 14
                        ? 'Objectif Mention Bien'
                        : 'Objectif Réussite Solide'}
                  </span>
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingGoals}
                  className="px-5 py-2.5 rounded-xl bg-primary-container text-on-primary hover:bg-primary text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-55"
                >
                  {savingGoals ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>{copy.saveGoals}</span>
                </button>
              </div>
            </form>
          ) : viewMode === 'coeffs' ? (
            <div className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-lg font-bold text-on-surface">
                  {copy.coefficientPlan} (Total = {totalCoeffs})
                </h3>
                <span className="text-xs text-on-surface-variant">
                  {copy.basedOnGoal} {student.dailyGoalMinutes} min/j
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {subjectGroups.map((s) => {
                  const weeklyHours = Math.max(
                    1,
                    Number(
                      (((student.dailyGoalMinutes * 7) / 60) * (s.coefficient / Math.max(1, totalCoeffs))).toFixed(1)
                    )
                  );
                  return (
                    <div
                      key={s.subjectId}
                      className="p-4 rounded-2xl bg-surface-container-low flex items-center justify-between gap-3"
                    >
                      <div>
                        <span className="text-xs font-bold text-primary font-code-formula">
                          COEFF {s.coefficient}
                        </span>
                        <h4 className="text-sm font-bold text-on-surface">{s.name}</h4>
                        <span className="text-xs text-on-surface-variant">
                          {copy.recommendedAllocation} <strong>{weeklyHours}h / {copy.weekly}</strong> ({s.completedLessons}/{s.totalLessons} {copy.lessons})
                        </span>
                      </div>
                      <span className="font-code-formula text-lg font-bold text-secondary shrink-0">
                        {s.progressPercent}%
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : viewMode === 'queue' ? (
            <div className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-on-surface">
                    {copy.spacedPlan} (Ebbinghaus)
                  </h3>
                  <p className="text-xs text-on-surface-variant">
                    {copy.spacedDesc}
                  </p>
                </div>
                <Clock className="w-5 h-5 text-primary" />
              </div>

              <div className="flex flex-col gap-3">
                {revisionSchedule.map((item) => (
                  <div
                    key={item.id}
                    className="p-4 rounded-2xl bg-surface-container-low flex items-center justify-between gap-4"
                  >
                    <div>
                      <span className="text-[11px] font-bold text-primary uppercase">
                        {item.subjectName}
                      </span>
                      <p className="text-sm font-bold text-on-surface mt-0.5">{item.title}</p>
                      <span className="text-xs text-tertiary font-semibold">{item.dueLabel}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onAskTutorTopic(
                          `Fais-moi une révision rapide (méthode Ebbinghaus + 2 questions flash) sur : ${item.title}`,
                          item.subjectName
                        )
                      }
                      className="px-3.5 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-bold hover:bg-primary cursor-pointer shrink-0"
                    >
                      {copy.reviseAi}
                    </button>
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
                      {copy.courses}
                    </h3>
                    <p className="text-xs text-on-surface-variant">
                      {copy.selectCourse}
                    </p>
                  </div>
                  <span className="text-xs font-bold text-primary bg-surface-container px-2.5 py-1 rounded-md">
                    {subjectGroups.length} {copy.activeSubjects}
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-2.5">
                  {subjectGroups.map((subj) => {
                    const active = subj.subjectId === activeSubject?.subjectId;
                    return (
                      <button
                        key={subj.subjectId}
                        type="button"
                        onClick={() => setSelectedSubjectId(subj.subjectId)}
                        className={`flex flex-col items-start p-3.5 rounded-2xl bg-surface-container-lowest shadow-xs text-start transition-all cursor-pointer ${
                          active ? 'ring-2 ring-primary' : 'hover:bg-surface-container-low'
                        }`}
                      >
                        <div className="flex items-center justify-between w-full mb-1">
                          <span className="font-code-formula text-[10px] font-bold px-1.5 py-0.5 rounded bg-primary-fixed text-on-primary-fixed">
                            COEFF {subj.coefficient}
                          </span>
                          <span className="font-code-formula text-xs text-primary font-bold">
                            {subj.progressPercent}%
                          </span>
                        </div>
                        <span className="text-xs font-bold text-on-surface truncate w-full">
                          {subj.name}
                        </span>
                        <span className="text-[10px] text-on-surface-variant mt-0.5">
                          {subj.completedLessons}/{subj.totalLessons} leçons
                        </span>
                        <div className="w-full h-1 bg-surface-container-highest rounded-full mt-2 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${
                              subj.isWeakPriority ? 'bg-error' : 'bg-secondary'
                            }`}
                            style={{ width: `${subj.progressPercent}%` }}
                          />
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* DETAILED COURSE & LESSON STEPPER */}
              {activeSubject && (
                <div className="rounded-3xl bg-surface-container-lowest p-6 lg:p-8 shadow-sm flex flex-col gap-6">
                  <div className="flex flex-wrap items-center justify-between gap-4 bg-surface-container-low -mx-6 -mt-6 lg:-mx-8 lg:-mt-8 p-6 lg:p-8 rounded-t-3xl">
                    <div className="flex items-center gap-3">
                      <div className="w-12 h-12 rounded-2xl bg-primary text-on-primary flex items-center justify-center font-bold text-sm shadow-sm shrink-0 font-code-formula">
                        {activeSubject.code.slice(0, 4)}
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h4 className="text-lg font-bold text-on-surface">{activeSubject.name}</h4>
                          <span className="text-xs px-2 py-0.5 rounded bg-surface-container-highest text-on-surface font-bold font-code-formula">
                            Coeff {activeSubject.coefficient}
                          </span>
                        </div>
                        <span className="text-xs text-on-surface-variant font-arabic">
                          {activeSubject.arabicName} • {activeSubject.totalCourses} cours • {activeSubject.totalLessons} leçons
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
                        {onlyPending ? 'Toutes les Leçons' : 'À Compléter Seulement'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onAskTutorTopic(
                            `Génère-moi un plan de révision ciblé pour la matière ${activeSubject.name} adapté à mon niveau ${student.educationLevel} (${student.branch}).`,
                            activeSubject.name
                          )
                        }
                        className="px-3.5 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center gap-1.5 shadow-xs cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        {copy.aiPlan}
                      </button>
                    </div>
                  </div>

                  {/* Courses & Lessons */}
                  <div className="flex flex-col gap-6">
                    {activeSubject.courses.map((course) => {
                      const visibleLessons = onlyPending
                        ? course.lessons.filter(
                            (l) => l.status !== 'COMPLETED' && l.status !== 'MASTERED'
                          )
                        : course.lessons;

                      if (visibleLessons.length === 0) return null;

                      return (
                        <div key={course.id} className="flex flex-col gap-3">
                          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-surface-container">
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="px-2 py-0.5 rounded bg-primary-fixed text-primary text-[10px] font-bold">
                                  {course.levelCode}
                                </span>
                                <h5 className="text-sm sm:text-base font-bold text-on-surface">
                                  {course.title}
                                </h5>
                              </div>
                              <p className="text-xs text-on-surface-variant mt-0.5">
                                {course.description}
                              </p>
                            </div>
                            <span className="font-code-formula text-xs font-bold text-secondary">
                              {course.completedLessonsCount}/{course.totalLessonsCount} validées ({course.progressPercent}%)
                            </span>
                          </div>

                          <div className="flex flex-col gap-3">
                            {visibleLessons.map((lesson) => {
                              const isDone =
                                lesson.status === 'COMPLETED' || lesson.status === 'MASTERED';
                              const isExpanded = expandedLessonId === lesson.id;
                              const isBusy = updatingLessonId === lesson.id;

                              return (
                                <div
                                  key={lesson.id}
                                  className="rounded-2xl bg-surface-container-low p-4 sm:p-5 flex flex-col gap-3 transition-all"
                                >
                                  <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                                    <div className="flex items-start gap-3">
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => void handleToggleLessonStatus(lesson)}
                                        title={isDone ? 'Marquer en cours' : 'Marquer comme terminée'}
                                        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-all disabled:opacity-50 ${
                                          isDone
                                            ? 'bg-secondary text-on-secondary shadow-xs'
                                            : 'bg-surface-container-lowest text-primary border border-primary/30 hover:bg-primary-fixed'
                                        }`}
                                      >
                                        {isBusy ? (
                                          <Loader2 className="w-4 h-4 animate-spin" />
                                        ) : isDone ? (
                                          <Check className="w-4 h-4" />
                                        ) : (
                                          <RefreshCw className="w-3.5 h-3.5" />
                                        )}
                                      </button>

                                      <div className="flex flex-col gap-0.5">
                                        <div className="flex items-center gap-2 flex-wrap">
                                          <span
                                            className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded ${
                                              isDone
                                                ? 'bg-secondary-container text-on-secondary-container'
                                                : 'bg-primary-fixed text-on-primary-fixed'
                                            }`}
                                          >
                                            {isDone ? 'Terminée' : 'À Étudier'}
                                          </span>
                                          <span className="text-[11px] text-primary font-code-formula font-semibold">
                                            ~{lesson.estimatedMinutes} min
                                          </span>
                                        </div>
                                        <h6 className="text-sm font-bold text-on-surface">
                                          {lesson.title}
                                        </h6>
                                        {lesson.arabicTitle && (
                                          <span className="text-xs text-on-surface-variant font-arabic">
                                            {lesson.arabicTitle}
                                          </span>
                                        )}
                                      </div>
                                    </div>

                                    <div className="flex items-center gap-2 flex-wrap shrink-0">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setExpandedLessonId(isExpanded ? null : lesson.id)
                                        }
                                        className="px-3 py-2 rounded-xl bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container-high flex items-center gap-1.5 cursor-pointer shadow-xs"
                                      >
                                        <BookOpen className="w-3.5 h-3.5 text-primary" />
                                        <span>{isExpanded ? (uiLang === 'ar' ? 'إخفاء' : uiLang === 'fr' ? 'Masquer' : 'Hide') : copy.readLesson}</span>
                                        {isExpanded ? (
                                          <ChevronUp className="w-3.5 h-3.5" />
                                        ) : (
                                          <ChevronDown className="w-3.5 h-3.5" />
                                        )}
                                      </button>

                                      <button
                                        type="button"
                                        onClick={() =>
                                          onAskTutorTopic(
                                            `Explique-moi en détail la leçon "${lesson.title}" (${activeSubject.name}) et propose un exercice corrigé pas à pas.`,
                                            activeSubject.name
                                          )
                                        }
                                        className="px-3 py-2 rounded-xl bg-primary-fixed text-primary text-xs font-bold hover:bg-primary hover:text-on-primary transition-colors flex items-center gap-1.5 cursor-pointer"
                                      >
                                        <Wand2 className="w-3.5 h-3.5" />
                                        <span>Tuteur IA</span>
                                      </button>
                                    </div>
                                  </div>

                                  {isExpanded && (
                                    <div className="mt-2 pt-4 border-t border-surface-container flex flex-col gap-4 bg-surface-container-lowest rounded-xl p-4">
                                      <div className="text-xs sm:text-sm text-on-surface leading-relaxed">
                                        <MathText text={lesson.contentMarkdown} />
                                      </div>

                                      {lesson.keyFormulas.length > 0 && (
                                        <div className="flex flex-col gap-2">
                                          <span className="text-[11px] font-bold uppercase tracking-wider text-primary">
                                            {copy.formulas}
                                          </span>
                                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                            {lesson.keyFormulas.map((formula, idx) => (
                                              <div
                                                key={idx}
                                                className="p-3 rounded-lg bg-surface-container-low text-xs text-on-surface overflow-x-auto"
                                              >
                                                <MathText text={`$${formula}$`} />
                                              </div>
                                            ))}
                                          </div>
                                        </div>
                                      )}

                                      <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                                        <button
                                          type="button"
                                          onClick={() => onNavigate('exam-archive')}
                                          className="text-xs font-semibold text-primary hover:underline flex items-center gap-1.5 cursor-pointer"
                                        >
                                          <History className="w-3.5 h-3.5" />
                                          {copy.linkedPapers}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleToggleLessonStatus(lesson)}
                                          className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-55 ${
                                            isDone
                                              ? 'bg-surface-container-high text-on-surface'
                                              : 'bg-secondary text-on-secondary hover:bg-secondary/90'
                                          }`}
                                        >
                                          <CheckCircle2 className="w-3.5 h-3.5" />
                                          <span>
                                            {isDone ? 'Marquer comme à revoir' : 'Valider cette leçon ✓'}
                                          </span>
                                        </button>
                                      </div>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* RIGHT COGNITIVE RAIL */}
        <aside className="lg:col-span-4 flex flex-col gap-6">
          {/* Recommended Topics */}
          <div className="rounded-2xl bg-surface-container-lowest p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center gap-2">
              <Brain className="w-5 h-5 text-primary" />
              <h3 className="text-base font-bold text-on-surface">{copy.recommended}</h3>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              {copy.prioritized}
            </p>
            <div className="flex flex-col gap-2.5">
              {recommendedLessons.length === 0 ? (
                <div className="p-3 rounded-xl bg-secondary-container/30 text-xs text-secondary font-semibold">
                  {copy.congratulations}
                </div>
              ) : (
                recommendedLessons.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    onClick={() => {
                      if (rec.subjectId) setSelectedSubjectId(rec.subjectId);
                      setViewMode('tree');
                      setExpandedLessonId(rec.id);
                    }}
                    className="p-3.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-start flex items-center justify-between gap-2 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0">
                      <span className="text-[10px] font-bold text-primary uppercase block">
                        {rec.subjectName} • {rec.levelCode}
                      </span>
                      <span className="text-xs font-bold text-on-surface block truncate">
                        {rec.title}
                      </span>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-primary-fixed text-primary font-code-formula text-[10px] font-bold shrink-0">
                      {rec.estimatedMinutes}m
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          {/* Spaced Repetition Quick Queue */}
          <div className="rounded-2xl bg-surface-container-lowest p-6 shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-on-surface">{copy.spaced} (Ebbinghaus)</h3>
              <span className="text-[11px] font-bold text-secondary">{copy.synced}</span>
            </div>
            <div className="flex flex-col gap-2.5">
              {revisionSchedule.slice(0, 4).map((q) => (
                <div
                  key={q.id}
                  className="p-3.5 rounded-xl bg-surface-container-low flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold text-primary uppercase block truncate">
                      {q.subjectName}
                    </span>
                    <p
                      className={`text-xs font-bold mt-0.5 ${
                        q.completed ? 'text-secondary' : 'text-on-surface'
                      }`}
                    >
                      {q.title}
                    </p>
                    <span className="text-[11px] text-tertiary font-semibold">{q.dueLabel}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAskTutorTopic(
                        `Fais-moi un rappel express et un mini-quiz sur "${q.title}" (${q.subjectName}).`,
                        q.subjectName
                      )
                    }
                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-primary-container text-on-primary hover:bg-primary cursor-pointer shrink-0"
                  >
                    {copy.reviseAi}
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
