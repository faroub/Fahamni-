import React, { useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  Bot,
  CheckCircle2,
  FileText,
  HelpCircle,
  Loader2,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react';
import { BRAND_LOGO_URL } from '../data/curriculumData';
import { UiLang } from '../types';

interface AuthGateViewProps {
  uiLang: UiLang;
  onChangeLang: (lang: UiLang) => void;
  onSignIn: () => Promise<void>;
  authError: string | null;
}

const COPY: Record<
  UiLang,
  {
    kicker: string;
    title: string;
    subtitle: string;
    cta: string;
    ctaSub: string;
    recoveryTitle: string;
    recoveryTrigger: string;
    recoveryBody: string;
    aiOnlyNotice: string;
    pillars: { title: string; desc: string }[];
  }
> = {
  ar: {
    kicker: 'منصة تعليمية جزائرية تعتمد كلياً على الذكاء الاصطناعي',
    title: 'تعلم بذكاء مع فهمني — للبكالوريا، البيام والجامعة',
    subtitle:
      'أستاذك الذكي المتاح 24/7 لشرح الدروس خطوة بخطوة، حل مواضيع البكالوريا والبيام الرسمية، وتتبع تقدمك بدقة بدون معلمين بشريين أو تشتيت اجتماعي.',
    cta: 'المتابعة بحساب Google للتسجيل أو الدخول',
    ctaSub: 'تسجيل فوري وآمن لإنشاء ملفك الدراسي أو الدخول لحسابك',
    recoveryTrigger: 'هل نسيت كلمة مرور حسابك؟',
    recoveryTitle: 'استعادة الوصول إلى الحساب',
    recoveryBody:
      'يعتمد فهمني على المصادقة الآمنة عبر Google. لاستعادة كلمة المرور أو تأمين حسابك، استخدم صفحة استعادة حساب Google الرسمية ثم عد لتسجيل الدخول هنا.',
    aiOnlyNotice: 'التعلم في فهمني مباشر 100% مع الذكاء الاصطناعي — لا توجد حسابات أساتذة أو مراسلات اجتماعية.',
    pillars: [
      {
        title: 'أستاذ ذكي متعدد اللغات',
        desc: 'شرح بالعربية، الدارجة التعليمية، الفرنسية والإنجليزية مع تحليل الصور وملفات PDF.',
      },
      {
        title: 'أرشيف BAC و BEM والجامعة',
        desc: 'مواضيع رسمية مصنفة حسب الشعبة والسنة مع تصحيح نموذجي ومرافق ذكي.',
      },
      {
        title: 'تدريب وتحليلات مخصصة',
        desc: 'تمارين تفاعلية، محاكاة اختبارات موقوتة، وكشف تلقائي لنقاط الضعف.',
      },
    ],
  },
  fr: {
    kicker: 'Plateforme Éducative Algérienne 100% IA',
    title: 'Maîtrisez le BAC, le BEM et l’Université avec FAHAMNI',
    subtitle:
      'Apprenez directement avec votre tuteur IA disponible 24/7 : explications pas-à-pas, archives d’examens officiels, exercices corrigés et parcours personnalisés.',
    cta: 'Continuer avec Google (Connexion / Inscription)',
    ctaSub: 'Accès sécurisé instantané pour créer votre profil étudiant ou vous connecter',
    recoveryTrigger: 'Problème de connexion ou mot de passe oublié ?',
    recoveryTitle: 'Récupération de compte',
    recoveryBody:
      'FAHAMNI utilise l’authentification sécurisée Google. Pour réinitialiser votre mot de passe, utilisez la récupération de compte Google puis reconnectez-vous ici en un clic.',
    aiOnlyNotice: 'Apprentissage direct avec FAHAMNI AI uniquement — aucun enseignant humain ni messagerie sociale.',
    pillars: [
      {
        title: 'Tuteur IA Multilingue',
        desc: 'Arabe, darija pédagogique, français et anglais avec analyse d’images et de PDF.',
      },
      {
        title: 'Archives BAC, BEM & Université',
        desc: 'Sujets officiels filtrables par filière, année et faculté avec lecteur intégré.',
      },
      {
        title: 'Exercices & Analytique',
        desc: 'Quiz intelligents, examens blancs chronométrés et suivi précis des progrès.',
      },
    ],
  },
  en: {
    kicker: 'AI-Only Algerian Academic Platform',
    title: 'Master Algerian BAC, BEM & University Exams with FAHAMNI',
    subtitle:
      'Study directly with your 24/7 FAHAMNI AI Tutor—step-by-step explanations, official exam archives, adaptive practice drills, and structured learning analytics.',
    cta: 'Continue with Google (Sign In / Register)',
    ctaSub: 'Instant, secure access to create your student profile or resume studying',
    recoveryTrigger: 'Forgot your password or need account recovery?',
    recoveryTitle: 'Account & Password Recovery',
    recoveryBody:
      'FAHAMNI uses secure Google Authentication. To recover or reset your password, complete Google Account Recovery and then return here to sign in.',
    aiOnlyNotice: 'Students learn directly from FAHAMNI AI—no human teachers, no social feeds, no messaging.',
    pillars: [
      {
        title: 'Multilingual FAHAMNI AI Tutor',
        desc: 'Arabic, Algerian Arabic, French, and English with handwriting OCR and PDF analysis.',
      },
      {
        title: 'BAC, BEM & University Archive',
        desc: 'Filter official papers by level, branch, year, and faculty with side-by-side solutions.',
      },
      {
        title: 'Practice & Progress Tracking',
        desc: 'Interactive exercises, timed mock exams, weak-topic detection, and study streaks.',
      },
    ],
  },
};

export const AuthGateView: React.FC<AuthGateViewProps> = ({
  uiLang,
  onChangeLang,
  onSignIn,
  authError,
}) => {
  const [signingIn, setSigningIn] = useState(false);
  const [showRecovery, setShowRecovery] = useState(false);
  const t = COPY[uiLang];

  const handleSignInClick = async () => {
    setSigningIn(true);
    try {
      await onSignIn();
    } finally {
      setSigningIn(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-on-surface flex flex-col">
      {/* Top Bar */}
      <header className="w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-primary-fixed overflow-hidden shrink-0 shadow-xs">
            <img
              src={BRAND_LOGO_URL}
              alt="FAHAMNI Logo"
              referrerPolicy="no-referrer"
              className="h-10 w-10 object-cover"
            />
          </div>
          <div className="flex flex-col">
            <span className="font-display-heading text-lg font-extrabold text-primary leading-none">
              FAHAMNI
            </span>
            <span className="text-[11px] font-arabic text-on-surface-variant font-semibold mt-0.5">
              فهمني
            </span>
          </div>
        </div>

        <div className="flex items-center rounded-lg bg-surface-container-low p-1 text-xs text-on-surface-variant">
          {(
            [
              { id: 'ar', label: 'العربية' },
              { id: 'fr', label: 'FR' },
              { id: 'en', label: 'EN' },
            ] as const
          ).map((lang) => (
            <button
              key={lang.id}
              type="button"
              onClick={() => onChangeLang(lang.id)}
              className={`px-3 py-1.5 rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                uiLang === lang.id
                  ? 'bg-surface-container-lowest text-on-surface font-bold shadow-xs'
                  : 'hover:text-on-surface'
              }`}
            >
              {lang.label}
            </button>
          ))}
        </div>
      </header>

      {/* Main Split Workspace */}
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 w-full max-w-6xl mx-auto px-6 py-8 lg:py-14 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center focus:outline-none"
      >
        {/* Left / Narrative Column */}
        <section className="lg:col-span-7 flex flex-col gap-6">
          <p className="text-xs font-bold text-secondary tracking-wide">{t.kicker}</p>
          <h1 className="font-display-heading text-3xl sm:text-4xl lg:text-5xl font-extrabold text-on-surface leading-[1.15] text-balance">
            {t.title}
          </h1>
          <p className="text-base text-on-surface-variant leading-relaxed max-w-2xl">
            {t.subtitle}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
            {t.pillars.map((pillar, idx) => {
              const Icon = idx === 0 ? Bot : idx === 1 ? FileText : TrendingUp;
              return (
                <div
                  key={pillar.title}
                  className="bg-surface-container-lowest rounded-2xl p-4 shadow-[0_1px_4px_rgba(2,25,67,0.05)] flex flex-col gap-2"
                >
                  <div className="w-9 h-9 rounded-xl bg-surface-container flex items-center justify-center text-primary">
                    <Icon className="w-5 h-5" />
                  </div>
                  <h2 className="text-sm font-bold text-on-surface">{pillar.title}</h2>
                  <p className="text-xs text-on-surface-variant leading-relaxed">{pillar.desc}</p>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right / Auth Card */}
        <section className="lg:col-span-5">
          <div className="bg-surface-container-lowest rounded-3xl p-7 sm:p-8 shadow-[0_12px_36px_rgba(2,25,67,0.08)] flex flex-col gap-6">
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 text-primary text-xs font-bold">
                <BookOpen className="w-4 h-4" aria-hidden="true" />
                <span>BEM · BAC 3AS · LMD University</span>
              </div>
              <h2 className="font-display-heading text-2xl font-extrabold text-on-surface">
                {uiLang === 'ar'
                  ? 'الدخول إلى فضائك الدراسي'
                  : uiLang === 'fr'
                    ? 'Accéder à votre espace'
                    : 'Sign in to your workspace'}
              </h2>
              <p className="text-xs text-on-surface-variant leading-relaxed">{t.ctaSub}</p>
            </div>

            {authError && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-error-container text-on-error-container text-xs font-medium flex items-start gap-2.5"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{authError}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleSignInClick}
              disabled={signingIn}
              className="w-full py-3.5 px-5 rounded-xl bg-primary-container text-on-primary font-bold text-sm hover:bg-primary transition-all shadow-[0_4px_14px_rgba(36,89,211,0.28)] disabled:opacity-60 flex items-center justify-center gap-3 cursor-pointer"
            >
              {signingIn ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              )}
              <span>{t.cta}</span>
            </button>

            <div className="pt-1 border-t border-outline-variant/30 flex flex-col gap-3">
              <button
                type="button"
                onClick={() => setShowRecovery((prev) => !prev)}
                className="text-xs font-semibold text-primary hover:underline flex items-center gap-1.5 cursor-pointer w-fit"
              >
                <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{t.recoveryTrigger}</span>
              </button>

              {showRecovery && (
                <div className="p-3.5 rounded-xl bg-surface-container-low text-xs text-on-surface-variant leading-relaxed flex flex-col gap-1.5">
                  <span className="font-bold text-on-surface">{t.recoveryTitle}</span>
                  <p>{t.recoveryBody}</p>
                </div>
              )}

              <div className="flex items-start gap-2 text-[11px] text-on-surface-variant">
                <CheckCircle2 className="w-4 h-4 text-secondary shrink-0 mt-0.5" aria-hidden="true" />
                <span>{t.aiOnlyNotice}</span>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};
