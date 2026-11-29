import React from 'react';
import {
  Award,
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
  Play,
  PlayCircle,
  Route,
  SearchCheck,
  Sparkles,
  Terminal,
  Timer,
  Verified,
  Wand2,
  AlertTriangle,
  Zap,
  Brain,
} from 'lucide-react';
import { PageId, StudentProfile } from '../types';
import { MathText } from '../components/MathText';

interface DashboardViewProps {
  profile: StudentProfile;
  onNavigate: (page: PageId) => void;
  onOpenExam: (paperId: string, initialMode?: 'split' | 'pdf' | 'ai') => void;
  onAskTutorTopic: (prompt: string, subject: string) => void;
  onOpenUpgrade: () => void;
  onStartSimulator: () => void;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  profile,
  onNavigate,
  onOpenExam,
  onAskTutorTopic,
  onOpenUpgrade,
  onStartSimulator,
}) => {
  return (
    <div className="px-6 lg:px-12 py-8 flex flex-col gap-8 max-w-[1520px] mx-auto w-full">
      {/* TOP SECTION: Welcome Banner & Diagnostic Metrics */}
      <section className="relative overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm p-6 lg:p-8 flex flex-col gap-6">
        <div className="absolute -right-24 -top-24 w-96 h-96 rounded-full bg-surface-container-high/40 blur-3xl pointer-events-none" />
        <div className="absolute right-1/3 -bottom-20 w-72 h-72 rounded-full bg-secondary-container/30 blur-2xl pointer-events-none" />

        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-6 relative z-10">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-primary text-on-primary text-[11px] font-bold uppercase tracking-wider">
                <span className="w-1.5 h-1.5 rounded-full bg-secondary-fixed" />
                BAC 2025 SESSION
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-container-high text-on-surface text-[11px] font-semibold">
                <Landmark className="w-3.5 h-3.5 text-primary" />
                {profile.branch} • {profile.lycee.split('(')[0].trim()}
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[11px] font-bold font-code-formula">
                ID: {profile.matricule}
              </span>
            </div>
            <h1 className="font-display-heading text-2xl sm:text-3xl font-bold text-on-surface tracking-tight mt-1">
              <span className="font-arabic text-primary font-bold">مرحباً أمين!</span> Bonjour{' '}
              {profile.fullName.split(' ')[0]} — Ready to conquer your BAC goals today?
            </h1>
            <p className="text-sm sm:text-[15px] text-on-surface-variant max-w-3xl leading-relaxed">
              Autonomous neural synthesis initialized. Your personalized revision trajectory for today prioritizes{' '}
              <strong className="text-on-surface font-semibold">Analyse Mathématique</strong> and{' '}
              <strong className="text-on-surface font-semibold">Génétique Moléculaire</strong>.
            </p>
          </div>

          <div className="flex items-center gap-4 shrink-0 bg-surface-container-low px-5 py-4 rounded-xl shadow-inner">
            <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-primary-container text-on-primary shrink-0">
              <Hourglass className="w-6 h-6" />
            </div>
            <div className="flex flex-col">
              <span className="text-[11px] text-on-surface-variant uppercase tracking-wider font-semibold">
                National Exam Clock
              </span>
              <div className="flex items-baseline gap-1.5">
                <span className="font-code-formula text-2xl font-bold text-primary">84</span>
                <span className="text-sm font-medium text-on-surface">Days Left</span>
                <span className="text-xs text-on-surface-variant">/ Juin 2025</span>
              </div>
              <span className="text-[11px] text-secondary font-semibold">
                Official ONEC Schedule Sync active
              </span>
            </div>
          </div>
        </div>

        {/* Quick Metrics Bar */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 relative z-10">
          <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low/70">
            <div className="flex items-center justify-center w-12 h-12 rounded-full bg-tertiary-fixed text-on-tertiary-fixed shadow-xs shrink-0">
              <Flame className="w-6 h-6 fill-current" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <span className="text-base font-bold text-on-surface">14 Days Streak!</span>
                <span className="px-2 py-0.5 rounded bg-tertiary/10 text-tertiary text-[10px] font-bold">
                  TOP 5%
                </span>
              </div>
              <span className="text-xs text-on-surface-variant">
                High-frequency study pace in Wilaya d&apos;Alger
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
                    strokeDasharray="75, 100"
                    strokeLinecap="round"
                    strokeWidth="3.5"
                  />
                </svg>
                <span className="absolute font-code-formula text-[11px] font-bold text-primary">75%</span>
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-on-surface-variant uppercase font-semibold">
                  Daily Goal (AI Pacing)
                </span>
                <span className="text-base font-bold text-on-surface">
                  2h 15m <span className="text-xs text-on-surface-variant font-normal">/ 3h 00m</span>
                </span>
              </div>
            </div>
            <span className="text-xs text-secondary font-semibold whitespace-nowrap">45m to goal</span>
          </div>

          <div className="flex items-center gap-4 p-4 rounded-xl bg-surface-container-low/70">
            <div className="flex items-center justify-center w-12 h-12 rounded-full bg-secondary-container text-on-secondary-container shrink-0">
              <Verified className="w-6 h-6" />
            </div>
            <div className="flex flex-col">
              <div className="flex items-center gap-1.5">
                <span className="text-base font-bold text-on-surface">BAC Projected: 16.40</span>
                <span className="text-secondary text-xs font-bold font-code-formula">▲ +0.8</span>
              </div>
              <span className="text-xs text-on-surface-variant">
                Mention Très Bien • Confidence 94.2%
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
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
                OCR &amp; Audio Ready
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">Ask AI Tutor</h2>
              <span className="text-xs text-primary font-bold font-arabic">أستاذك الذكي 24/7</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Instant mathematical formula breakdown, complex physics calculations, and photo parsing of handwritten exercises.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('ai-tutor')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-2 shadow-[0_2px_8px_rgba(36,89,211,0.25)] cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4" />
            <span>Launch AI Solver</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-surface-container-high text-primary flex items-center justify-center">
                <FolderOpen className="w-5 h-5" />
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded bg-surface-container text-on-surface-variant font-semibold font-code-formula">
                2008 – 2024
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">BAC &amp; BEM Archive</h2>
              <span className="text-xs text-primary font-bold font-arabic">بنك الامتحانات الرسمية</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Full ministerial repository with step-by-step algorithmic mark scheme analysis and question categorization.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('exam-archive')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <SearchCheck className="w-4 h-4" />
            <span>Browse 1,840+ Papers</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-secondary-container text-on-secondary-container flex items-center justify-center">
                <Brain className="w-5 h-5" />
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded bg-secondary-container/50 text-secondary font-bold">
                Timed Modes
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">Interactive Center</h2>
              <span className="text-xs text-primary font-bold font-arabic">مركز التدريب والتحديات</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Algorithmic quizzes tuned to Algerian exam weighting matrices with real-time error heatmaps and hints.
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('practice-center')}
            className="mt-5 w-full py-2.5 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
          >
            <PlayCircle className="w-4 h-4" />
            <span>Start Timed Drill</span>
          </button>
        </div>

        <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col justify-between hover:shadow-md transition-all">
          <div className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="w-10 h-10 rounded-xl bg-surface-container-high text-primary flex items-center justify-center">
                <Route className="w-5 h-5" />
              </span>
              <span className="text-[11px] px-2 py-0.5 rounded bg-surface-container text-on-surface-variant font-semibold">
                Live Adaptive
              </span>
            </div>
            <div>
              <h2 className="text-lg font-bold text-on-surface">Learning Roadmap</h2>
              <span className="text-xs text-primary font-bold font-arabic">خطة المراجعة الذكية</span>
            </div>
            <p className="text-xs text-on-surface-variant leading-relaxed">
              Dynamic calendar balancing Math coefficient 7, Sciences coefficient 6, and Physics coefficient 5 before June.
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
          {/* Continue Learning */}
          <section className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-6 rounded-full bg-primary-container" />
                <h2 className="text-xl font-bold text-on-surface tracking-tight">
                  Continue Learning{' '}
                  <span className="text-on-surface-variant font-normal text-base font-arabic">
                    / واصل المراجعة
                  </span>
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('my-learning')}
                className="text-xs text-primary hover:underline font-semibold flex items-center gap-1 cursor-pointer"
              >
                Curriculum Map <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-col gap-3.5">
              {/* Card 1: Maths */}
              <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-surface-container-high flex items-center justify-center text-primary font-code-formula font-bold text-base shrink-0">
                      f(x)
                    </div>
                    <div className="flex flex-col">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-surface-container-highest text-primary uppercase">
                          Mathématiques • Coeff 7
                        </span>
                        <span className="font-code-formula text-xs font-semibold text-secondary">
                          78% Complete
                        </span>
                      </div>
                      <h3 className="text-base text-on-surface font-bold mt-0.5">
                        Fonctions Numériques, Limites &amp; Continuité
                      </h3>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAskTutorTopic(
                        "Explique-moi le Théorème des Valeurs Intermédiaires (T.V.I.) avec un exemple type BAC algérien et la rédaction exacte.",
                        'Maths (رياضيات)'
                      )
                    }
                    className="shrink-0 py-2 px-4 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-all flex items-center justify-center gap-2 shadow-xs cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Resume with AI</span>
                  </button>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                    <div className="h-full bg-primary-container rounded-full w-[78%]" />
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between text-xs text-on-surface-variant gap-1">
                    <span>
                      Current Module:{' '}
                      <strong className="text-on-surface">Théorème des Valeurs Intermédiaires (T.V.I.)</strong>
                    </span>
                    <span className="font-code-formula text-xs text-primary font-medium">
                      Next: Dérivation &amp; Asymptotes Obliques
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-surface-container-low flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="flex items-center gap-2 text-on-surface">
                    <FunctionSquare className="w-4 h-4 text-primary shrink-0" />
                    <MathText text="Si $f$ est continue sur $[a,b]$ avec $f(a)\\cdot f(b) < 0 \\implies \\exists c \\in ]a,b[: f(c) = 0$" />
                  </div>
                  <span className="text-on-surface-variant text-[11px] font-semibold">
                    TVI Reference Matrix
                  </span>
                </div>
              </div>

              {/* Card 2: Physics */}
              <div className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-xl bg-secondary-container flex items-center justify-center text-on-secondary-container font-code-formula font-bold text-base shrink-0">
                      ⚛
                    </div>
                    <div className="flex flex-col">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-surface-container-highest text-secondary uppercase">
                          Physique-Chimie • Coeff 5
                        </span>
                        <span className="font-code-formula text-xs font-semibold text-secondary">
                          45% Complete
                        </span>
                      </div>
                      <h3 className="text-base text-on-surface font-bold mt-0.5">
                        Réactions d&apos;Oxydoréduction &amp; Décroissance Radioactive
                      </h3>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAskTutorTopic(
                        'Rappelle-moi les lois de Soddy et la démonstration du temps de demi-vie t1/2 = ln(2)/λ pour le BAC Physique.',
                        'Physique-Chimie'
                      )
                    }
                    className="shrink-0 py-2 px-4 rounded-lg bg-surface-container-low text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Continue</span>
                  </button>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                    <div className="h-full bg-secondary rounded-full w-[45%]" />
                  </div>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between text-xs text-on-surface-variant gap-1">
                    <span>
                      Current Module:{' '}
                      <strong className="text-on-surface">Lois de Soddy &amp; Temps de demi-vie (t₁/₂)</strong>
                    </span>
                    <span className="font-code-formula text-xs text-on-surface-variant">Step 4 of 9</span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* Daily AI Challenge Section */}
          <section className="rounded-2xl bg-gradient-to-br from-primary-container to-primary text-on-primary p-6 sm:p-7 shadow-md relative overflow-hidden flex flex-col gap-5">
            <div className="absolute -right-16 -bottom-16 w-64 h-64 rounded-full bg-surface-container-lowest/10 blur-xl pointer-events-none" />
            <div className="flex flex-wrap items-center justify-between gap-3 relative z-10">
              <div className="flex items-center gap-2">
                <span className="px-2.5 py-1 rounded-md bg-secondary text-on-secondary text-[11px] uppercase font-bold tracking-wider">
                  Daily Algorithmic Duel
                </span>
                <span className="text-xs text-on-primary-container font-arabic">
                  تحدي اليوم المحاكي للبكالوريا
                </span>
              </div>
              <div className="flex items-center gap-2 px-3 py-1 rounded-full bg-inverse-surface/40 font-code-formula text-xs font-bold">
                <Timer className="w-4 h-4 text-secondary-fixed" />
                <span>18:42 Remaining</span>
              </div>
            </div>

            <div className="flex flex-col gap-2 relative z-10">
              <span className="text-xs text-primary-fixed uppercase tracking-wider font-semibold">
                BAC Blanc National 2023 • Session Normale
              </span>
              <h3 className="text-xl font-bold text-on-primary leading-snug">
                Exercice 3: Nombres Complexes, Transformations Géométriques &amp; Lieux de Points
              </h3>
              <p className="text-xs sm:text-sm text-on-primary-container max-w-2xl leading-relaxed">
                Solve the 4-part synthesis problem on the complex plane. Automated AI scoring evaluates algebraic rigor,
                geometric interpretation, and final argument derivation according to Algerian inspectorate grids.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2 relative z-10">
              <div className="flex items-center gap-4">
                <div className="flex items-center gap-1.5 text-xs font-bold text-secondary-fixed">
                  <Award className="w-4 h-4" />
                  <span>+50 XP Mastery Score</span>
                </div>
                <span className="text-on-primary-container text-xs">•</span>
                <span className="text-xs text-on-primary-container font-medium">
                  Estimated time: 25 mins
                </span>
              </div>
              <button
                type="button"
                onClick={onStartSimulator}
                className="py-2.5 px-5 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold hover:bg-surface-container-low transition-all shadow-sm flex items-center gap-2 cursor-pointer whitespace-nowrap"
              >
                <Terminal className="w-4 h-4" />
                <span>Start Challenge Now</span>
              </button>
            </div>
          </section>

          {/* Targeted AI Remediation */}
          <section className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-6 rounded-full bg-secondary" />
                <h2 className="text-xl font-bold text-on-surface tracking-tight">
                  Targeted AI Remediation{' '}
                  <span className="text-on-surface-variant font-normal text-base font-arabic">
                    / دروس مخصصة لنقاط الضعف
                  </span>
                </h2>
              </div>
              <span className="text-xs text-on-surface-variant">Continuous Diagnostic Loop</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-2xl p-5 bg-surface-container-lowest shadow-sm flex flex-col justify-between gap-4">
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="px-2 py-0.5 rounded bg-tertiary-container/15 text-tertiary text-[10px] font-bold">
                      Sciences Naturelles
                    </span>
                    <span className="text-[11px] text-error font-semibold flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" /> 3 Errors in Quiz #4
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-on-surface">
                    Brassage Inter &amp; Intra-chromosomique (Méiose)
                  </h3>
                  <p className="text-xs text-on-surface-variant leading-relaxed">
                    Algorithmic engine noticed confusion between crossing-over mechanisms during Prophase I and independent assortment during Anaphase I.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onAskTutorTopic(
                      'Explique la différence entre le brassage intra-chromosomique (Prophase I) et inter-chromosomique (Anaphase I) avec un schéma type BAC SNV.',
                      'Sciences Naturelles'
                    )
                  }
                  className="w-full py-2 px-3 rounded-lg bg-surface-container-low text-primary text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Wand2 className="w-4 h-4" />
                  <span>AI Conceptual Repair (12 min)</span>
                </button>
              </div>

              <div className="rounded-2xl p-5 bg-surface-container-lowest shadow-sm flex flex-col justify-between gap-4">
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="px-2 py-0.5 rounded bg-primary-container/15 text-primary text-[10px] font-bold">
                      Mathématiques
                    </span>
                    <span className="text-[11px] text-tertiary font-semibold flex items-center gap-1">
                      <Zap className="w-3.5 h-3.5" /> Speed Deficiency
                    </span>
                  </div>
                  <h3 className="text-base font-bold text-on-surface">
                    Fonction Logarithme Néperien (ln x) : Croissance Comparée
                  </h3>
                  <p className="text-xs text-on-surface-variant leading-relaxed">
                    Average solution time for indeterminate forms [0/0 and ∞/∞] was 4.2 mins (Standard BAC benchmark: 2.1 mins).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onNavigate('practice-center')}
                  className="w-full py-2 px-3 rounded-lg bg-surface-container-low text-primary text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <Zap className="w-4 h-4" />
                  <span>Speed Drill &amp; Shortcuts</span>
                </button>
              </div>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN */}
        <div className="lg:col-span-4 flex flex-col gap-8">
          {/* Curricular Mastery Index */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-5">
            <div className="flex items-center justify-between">
              <div className="flex flex-col">
                <h2 className="text-base font-bold text-on-surface">Curricular Mastery Index</h2>
                <span className="text-xs text-on-surface-variant">BAC Sciences Expérimentales Matrix</span>
              </div>
              <span className="font-code-formula text-xs text-primary font-bold">81.8% Avg</span>
            </div>

            <div className="flex flex-col gap-4">
              {[
                { label: 'Mathématiques (Coeff 7)', pct: 86, color: 'bg-primary-container', text: 'text-primary' },
                { label: 'Sciences Naturelles (Coeff 6)', pct: 82, color: 'bg-secondary', text: 'text-secondary' },
                { label: 'Physique-Chimie (Coeff 5)', pct: 74, color: 'bg-tertiary-fixed-dim', text: 'text-tertiary' },
                { label: 'اللغة العربية وآدابها (Coeff 3)', pct: 91, color: 'bg-primary-container', text: 'text-primary' },
                { label: 'Français & Anglais (Coeff 4)', pct: 88, color: 'bg-secondary', text: 'text-secondary' },
                { label: 'الفلسفة (Coeff 2)', pct: 68, color: 'bg-outline', text: 'text-on-surface-variant' },
              ].map((row) => (
                <div key={row.label} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-on-surface font-medium">{row.label}</span>
                    <span className={`font-code-formula font-bold ${row.text}`}>{row.pct}%</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-surface-container-high overflow-hidden">
                    <div className={`h-full ${row.color} rounded-full`} style={{ width: `${row.pct}%` }} />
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
              <span>View Detailed Coefficient Report</span>
            </button>
          </section>

          {/* Recent Exam Archive */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-on-surface">Recent Exam Archive</h2>
              <button
                type="button"
                onClick={() => onNavigate('exam-archive')}
                className="text-xs text-primary font-semibold hover:underline cursor-pointer"
              >
                View History
              </button>
            </div>

            <div className="flex flex-col gap-3">
              {[
                {
                  id: 'bac-2024-math-se',
                  title: 'BAC 2024 Math Sujet 1',
                  sub: 'Série Sciences Expérimentales',
                  badge: 'Solved 92%',
                  badgeClass: 'bg-primary-fixed text-on-primary-fixed',
                },
                {
                  id: 'bac-2024-phys-se',
                  title: 'BAC 2024 Physique Sujet 1',
                  sub: 'Série Math & Sc. Expérimentales',
                  badge: 'In Progress',
                  badgeClass: 'bg-surface-container-highest text-on-surface',
                },
                {
                  id: 'bac-2024-snv-se',
                  title: 'BAC 2024 Sciences Nat.',
                  sub: 'Sciences Naturelles (Sujet Unifié)',
                  badge: 'Archived',
                  badgeClass: 'bg-surface-container-highest text-on-surface',
                },
              ].map((item) => (
                <div key={item.id} className="p-3.5 rounded-xl bg-surface-container-low flex flex-col gap-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-col">
                      <span className="text-xs font-bold text-on-surface leading-snug">{item.title}</span>
                      <span className="text-[11px] text-on-surface-variant">{item.sub}</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded font-code-formula text-[10px] font-bold shrink-0 ${item.badgeClass}`}
                    >
                      {item.badge}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => onOpenExam(item.id, 'pdf')}
                      className="flex-1 py-1.5 px-2.5 rounded bg-surface-container-lowest text-on-surface text-xs font-semibold hover:bg-surface-container transition-all flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>PDF</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenExam(item.id, 'split')}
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

          {/* AI Pro Solver Quota */}
          <section className="rounded-2xl p-6 bg-surface-container-lowest shadow-sm flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Zap className="w-5 h-5 text-primary" />
                <h2 className="text-base font-bold text-on-surface">AI Pro Solver Quota</h2>
              </div>
              <span className="text-[11px] px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container font-bold">
                PRO TIER
              </span>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between">
                <span className="font-code-formula text-2xl font-bold text-on-surface">
                  48 <span className="text-xs text-on-surface-variant font-normal">/ 60 queries</span>
                </span>
                <span className="text-xs text-secondary font-semibold">12 Remaining</span>
              </div>
              <div className="w-full h-2 rounded-full bg-surface-container-high overflow-hidden">
                <div className="h-full bg-primary-container rounded-full w-[80%]" />
              </div>
              <div className="flex items-center justify-between text-[11px] text-on-surface-variant pt-1">
                <span>Automatic quota reset in 6h 18m</span>
                <button
                  type="button"
                  onClick={onOpenUpgrade}
                  className="text-primary font-semibold hover:underline cursor-pointer"
                >
                  Recharge Credits
                </button>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-surface-container-low flex items-start gap-2.5">
              <Lightbulb className="w-4 h-4 text-secondary shrink-0 mt-0.5" />
              <p className="text-[11px] text-on-surface-variant leading-relaxed">
                Batch your photo exercises with multiple sub-questions: FAHAMNI&apos;s vision engine deciphers complete BAC problem sheets in a single query.
              </p>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};
