import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  GraduationCap,
  Loader2,
  MapPin,
  Target,
} from 'lucide-react';
import { BRAND_LOGO_URL } from '../data/curriculumData';
import { OnboardingPayload, ServerUserAccount } from '../context/AuthContext';
import { EducationLevel, UiLang } from '../types';

interface OnboardingViewProps {
  account: ServerUserAccount;
  uiLang: UiLang;
  onChangeLang: (lang: UiLang) => void;
  onComplete: (payload: OnboardingPayload) => Promise<void>;
  onLogout: () => Promise<void>;
}

interface BranchOption {
  code: string;
  label: string;
  arabicLabel: string;
}

const LEVEL_OPTIONS: {
  id: EducationLevel;
  title: string;
  frenchTitle: string;
  arabicTitle: string;
  years: string[];
  branches: BranchOption[];
}[] = [
  {
    id: 'BAC',
    title: 'Secondary — BAC (3AS)',
    frenchTitle: 'Secondaire — BAC (3AS)',
    arabicTitle: 'التعليم الثانوي — البكالوريا (3AS)',
    years: ['3AS'],
    branches: [
      { code: 'Sciences Expérimentales', label: 'Sciences Expérimentales', arabicLabel: 'علوم تجريبية' },
      { code: 'Mathématiques', label: 'Mathématiques', arabicLabel: 'رياضيات' },
      { code: 'Techniques Mathématiques', label: 'Techniques Mathématiques', arabicLabel: 'تقني رياضي' },
      { code: 'Gestion et Économie', label: 'Gestion et Économie', arabicLabel: 'تسيير واقتصاد' },
      { code: 'Lettres et Philosophie', label: 'Lettres et Philosophie', arabicLabel: 'آداب وفلسفة' },
      { code: 'Langues Étrangères', label: 'Langues Étrangères', arabicLabel: 'لغات أجنبية' },
    ],
  },
  {
    id: 'BEM',
    title: 'Middle School — BEM (4AM)',
    frenchTitle: 'Moyen — BEM (4AM)',
    arabicTitle: 'التعليم المتوسط — البيام (4AM)',
    years: ['4AM'],
    branches: [
      { code: 'Tronc Commun BEM', label: 'Tronc Commun BEM', arabicLabel: 'جذع مشترك متوسط' },
    ],
  },
  {
    id: 'UNIVERSITY',
    title: 'University — LMD',
    frenchTitle: 'Université — LMD',
    arabicTitle: 'التعليم الجامعي — ليسانس وماستر',
    years: ['L1', 'L2', 'L3', 'M1', 'M2'],
    branches: [
      { code: 'Mathématiques & Informatique (MI)', label: 'Mathématiques & Informatique (MI)', arabicLabel: 'رياضيات وإعلام آلي (MI)' },
      { code: 'Sciences & Technologie (ST)', label: 'Sciences & Technologie (ST)', arabicLabel: 'علوم وتكنولوجيا (ST)' },
      { code: 'Médecine & Pharmacie', label: 'Médecine & Pharmacie', arabicLabel: 'الطب والصيدلة' },
      { code: 'Sciences de la Nature et de la Vie (SNV)', label: 'Sciences de la Nature et de la Vie (SNV)', arabicLabel: 'علوم الطبيعة والحياة (SNV)' },
      { code: 'Sciences Économiques & Gestion', label: 'Sciences Économiques & Gestion', arabicLabel: 'علوم اقتصادية وتسيير' },
      { code: 'Droit & Sciences Politiques', label: 'Droit & Sciences Politiques', arabicLabel: 'حقوق وعلوم سياسية' },
    ],
  },
];

const WILAYAS = [
  '16 — Alger Centre',
  '31 — Oran',
  '25 — Constantine',
  '19 — Sétif',
  '09 — Blida',
  '06 — Béjaïa',
  '15 — Tizi Ouzou',
  '23 — Annaba',
  '05 — Batna',
  '13 — Tlemcen',
  '30 — Ouargla',
  '01 — Adrar',
];

export const OnboardingView: React.FC<OnboardingViewProps> = ({
  account,
  uiLang,
  onChangeLang,
  onComplete,
  onLogout,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [educationLevel, setEducationLevel] = useState<EducationLevel>(
    account.studentProfile.educationLevel
  );
  const [academicYear, setAcademicYear] = useState(account.studentProfile.academicYear || '3AS');
  const [branch, setBranch] = useState(account.studentProfile.branch || 'Sciences Expérimentales');
  const [fullName, setFullName] = useState(account.fullName || '');
  const [arabicName, setArabicName] = useState(account.arabicName || '');
  const [wilaya, setWilaya] = useState(account.studentProfile.wilaya || '16 — Alger Centre');
  const [lycee, setLycee] = useState(account.studentProfile.lycee || 'Lycée Frantz Fanon');
  const [dailyGoalMinutes, setDailyGoalMinutes] = useState(account.studentProfile.dailyGoalMinutes || 90);
  const [targetGrade, setTargetGrade] = useState(account.studentProfile.targetGrade || 16.5);
  const [preferredDialect, setPreferredDialect] = useState<'mixte' | 'french' | 'arabic'>(
    account.studentProfile.preferredDialect || 'mixte'
  );
  const [pedagogicStyle, setPedagogicStyle] = useState<'rigorous' | 'socratic' | 'concise'>(
    account.studentProfile.pedagogicStyle || 'rigorous'
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedLevelMeta = LEVEL_OPTIONS.find((l) => l.id === educationLevel) ?? LEVEL_OPTIONS[0];

  const handleSelectLevel = (lvl: EducationLevel) => {
    setEducationLevel(lvl);
    const meta = LEVEL_OPTIONS.find((item) => item.id === lvl)!;
    setAcademicYear(meta.years[0]);
    setBranch(meta.branches[0].code);
  };

  const handleSubmit = async () => {
    setError(null);
    if (fullName.trim().length < 2) {
      setError('Please enter your full name (at least 2 characters).');
      setStep(2);
      return;
    }
    if (lycee.trim().length < 2) {
      setError('Please enter your school or university name.');
      setStep(2);
      return;
    }

    setSubmitting(true);
    try {
      await onComplete({
        fullName: fullName.trim(),
        arabicName: arabicName.trim(),
        preferredLang: uiLang,
        educationLevel,
        academicYear,
        branch,
        wilaya,
        lycee: lycee.trim(),
        dailyGoalMinutes,
        targetGrade,
        preferredDialect,
        pedagogicStyle,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save your onboarding profile.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-on-surface flex flex-col">
      <header className="w-full max-w-4xl mx-auto px-6 py-5 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-primary-fixed overflow-hidden shrink-0">
            <img
              src={BRAND_LOGO_URL}
              alt="FAHAMNI"
              referrerPolicy="no-referrer"
              className="h-9 w-9 object-cover"
            />
          </div>
          <span className="font-display-heading font-extrabold text-primary text-base">
            FAHAMNI
          </span>
        </div>

        <div className="flex items-center gap-3">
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
                aria-pressed={uiLang === lang.id}
                lang={lang.id}
                onClick={() => onChangeLang(lang.id)}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  uiLang === lang.id
                    ? 'bg-surface-container-lowest text-on-surface font-bold shadow-xs'
                    : 'hover:text-on-surface'
                }`}
              >
                {lang.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onLogout}
            className="text-xs font-semibold text-on-surface-variant hover:text-error cursor-pointer"
          >
            {uiLang === 'ar' ? 'تسجيل الخروج' : uiLang === 'fr' ? 'Déconnexion' : 'Sign Out'}
          </button>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 w-full max-w-3xl mx-auto px-6 py-6 flex flex-col gap-6 focus:outline-none"
      >
        <div className="flex flex-col gap-2">
          <span className="text-xs font-bold text-primary">
            {uiLang === 'ar'
              ? `الخطوة ${step} من 3 — إعداد ملفك الدراسي`
              : uiLang === 'fr'
                ? `Étape ${step} sur 3 — Configuration de votre parcours`
                : `Step ${step} of 3 — Personalize your AI Tutor`}
          </span>
          <h1 className="font-display-heading text-2xl sm:text-3xl font-extrabold text-on-surface">
            {step === 1
              ? uiLang === 'ar'
                ? 'اختر مستواك الدراسي وشعبتك'
                : 'Select Your Education Level & Branch'
              : step === 2
                ? uiLang === 'ar'
                  ? 'معلوماتك ومؤسستك التعليمية'
                  : 'Your Academic Identity & Wilaya'
                : uiLang === 'ar'
                  ? 'أهدافك اليومية وأسلوب الأستاذ الذكي'
                  : 'Daily Learning Goal & AI Tutor Style'}
          </h1>
          <div className="grid grid-cols-3 gap-2 pt-2" aria-hidden="true">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className={`h-1.5 rounded-full transition-colors ${
                  n <= step ? 'bg-primary-container' : 'bg-surface-container-highest'
                }`}
              />
            ))}
          </div>
        </div>

        {error && (
          <div
            id="onboarding-error-banner"
            role="alert"
            className="p-3.5 rounded-xl bg-error-container text-on-error-container text-xs font-medium flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="bg-surface-container-lowest rounded-3xl p-6 sm:p-8 shadow-[0_8px_28px_rgba(2,25,67,0.06)] flex flex-col gap-6">
          {step === 1 && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {LEVEL_OPTIONS.map((lvl) => {
                  const active = educationLevel === lvl.id;
                  return (
                    <button
                      key={lvl.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSelectLevel(lvl.id)}
                      className={`p-4 rounded-2xl text-start transition-all cursor-pointer flex flex-col gap-1.5 ${
                        active
                          ? 'bg-primary-fixed text-primary ring-2 ring-primary'
                          : 'bg-surface-container-low hover:bg-surface-container text-on-surface'
                      }`}
                    >
                      <GraduationCap className="w-5 h-5" aria-hidden="true" />
                      <span className="text-sm font-bold">
                        {uiLang === 'ar' ? lvl.arabicTitle : uiLang === 'fr' ? lvl.frenchTitle : lvl.title}
                      </span>
                    </button>
                  );
                })}
              </div>

              {(selectedLevelMeta.years.length > 1 || selectedLevelMeta.branches.length > 1) && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  {selectedLevelMeta.years.length > 1 && (
                    <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface sm:col-span-1">
                      <span>{uiLang === 'ar' ? 'السنة الدراسية' : uiLang === 'fr' ? 'Niveau d\'Études' : 'Academic Year'}</span>
                      <select
                        value={academicYear}
                        onChange={(e) => setAcademicYear(e.target.value)}
                        className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm font-medium text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 cursor-pointer w-full"
                      >
                        {selectedLevelMeta.years.map((y) => (
                          <option key={y} value={y}>
                            {y}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {selectedLevelMeta.branches.length > 1 && (
                    <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface sm:col-span-2">
                      <span>{uiLang === 'ar' ? 'الشعبة / التخصص' : uiLang === 'fr' ? 'Filière / Spécialité' : 'Branch / Specialty'}</span>
                      <select
                        value={branch}
                        onChange={(e) => setBranch(e.target.value)}
                        className="h-11 px-3.5 pe-8 rounded-xl bg-surface-container-low text-sm font-medium text-on-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 cursor-pointer w-full truncate"
                      >
                        {selectedLevelMeta.branches.map((b) => (
                          <option key={b.code} value={b.code}>
                            {uiLang === 'ar' ? b.arabicLabel : b.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
              )}
            </>
          )}

          {step === 2 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                <span>{uiLang === 'ar' ? 'الاسم الكامل (باللاتينية)' : uiLang === 'fr' ? 'Nom complet' : 'Full Name'}</span>
                <input
                  type="text"
                  value={fullName}
                  aria-invalid={Boolean(error)}
                  aria-describedby={error ? 'onboarding-error-banner' : undefined}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Amine Benali"
                  className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </label>

              <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                <span>{uiLang === 'ar' ? 'الاسم بالعربية (اختياري)' : uiLang === 'fr' ? 'Nom en arabe (facultatif)' : 'Arabic Name (Optional)'}</span>
                <input
                  type="text"
                  dir="rtl"
                  value={arabicName}
                  onChange={(e) => setArabicName(e.target.value)}
                  placeholder="أمين بن علي"
                  className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm font-arabic text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </label>

              <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                <span className="flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  {uiLang === 'ar' ? 'الولاية' : uiLang === 'fr' ? 'Wilaya' : 'Wilaya'}
                </span>
                <select
                  value={wilaya}
                  onChange={(e) => setWilaya(e.target.value)}
                  className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                >
                  {WILAYAS.map((w) => (
                    <option key={w} value={w}>
                      {w}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                <span className="flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-primary" aria-hidden="true" />
                  {educationLevel === 'UNIVERSITY'
                    ? uiLang === 'ar'
                      ? 'الجامعة / الكلية'
                      : 'University / Faculty'
                    : uiLang === 'ar'
                      ? 'المؤسسة التعليمية'
                      : 'Lycée / CEM'}
                </span>
                <input
                  type="text"
                  value={lycee}
                  onChange={(e) => setLycee(e.target.value)}
                  placeholder={educationLevel === 'UNIVERSITY' ? 'USTHB — Alger' : 'Lycée Frantz Fanon'}
                  className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                />
              </label>
            </div>
          )}

          {step === 3 && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-2">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span className="flex items-center gap-1.5 text-on-surface">
                    <Target className="w-4 h-4 text-primary" aria-hidden="true" />
                    {uiLang === 'ar' ? 'الهدف الدراسي اليومي' : uiLang === 'fr' ? 'Objectif d’étude quotidien' : 'Daily Learning Goal'}
                  </span>
                  <span className="font-code-formula font-bold text-primary">
                    {dailyGoalMinutes} min / day
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-2">
                  {[30, 60, 90, 120, 180].map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      aria-pressed={dailyGoalMinutes === mins}
                      onClick={() => setDailyGoalMinutes(mins)}
                      className={`py-2.5 rounded-xl font-code-formula text-xs font-bold cursor-pointer transition-colors ${
                        dailyGoalMinutes === mins
                          ? 'bg-primary-container text-on-primary'
                          : 'bg-surface-container-low text-on-surface hover:bg-surface-container'
                      }`}
                    >
                      {mins}m
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                  <span>{uiLang === 'ar' ? 'المعدل المستهدف (/20)' : uiLang === 'fr' ? 'Moyenne cible (/20)' : 'Target Grade (/20)'}</span>
                  <input
                    type="number"
                    min={10}
                    max={20}
                    step={0.5}
                    value={targetGrade}
                    onChange={(e) => setTargetGrade(Number(e.target.value))}
                    className="h-11 px-3.5 rounded-xl bg-surface-container-low font-code-formula text-sm font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                  />
                </label>

                <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                  <span>{uiLang === 'ar' ? 'لغة الشرح المفضلة' : uiLang === 'fr' ? 'Langue du tuteur IA' : 'AI Tutor Dialect'}</span>
                  <select
                    value={preferredDialect}
                    onChange={(e) =>
                      setPreferredDialect(e.target.value as 'mixte' | 'french' | 'arabic')
                    }
                    className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    <option value="mixte">Mixte (العربية + Français)</option>
                    <option value="arabic">العربية + دارجة تعليمية</option>
                    <option value="french">Français Académique</option>
                  </select>
                </label>

                <label className="flex flex-col gap-1.5 text-xs font-semibold text-on-surface">
                  <span>{uiLang === 'ar' ? 'الأسلوب البيداغوجي' : uiLang === 'fr' ? 'Style pédagogique' : 'Teaching Style'}</span>
                  <select
                    value={pedagogicStyle}
                    onChange={(e) =>
                      setPedagogicStyle(e.target.value as 'rigorous' | 'socratic' | 'concise')
                    }
                    className="h-11 px-3.5 rounded-xl bg-surface-container-low text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-primary/30"
                  >
                    <option value="socratic">Socratique (Guidé pas-à-pas)</option>
                    <option value="rigorous">Rigoureux ONEC (Barème 0.25)</option>
                    <option value="concise">Synthétique &amp; Rapide</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {/* Footer Navigation */}
          <div className="pt-4 border-t border-outline-variant/30 flex items-center justify-between gap-3">
            {step > 1 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
                className="px-4 py-2.5 rounded-xl bg-surface-container-low hover:bg-surface-container text-xs font-bold text-on-surface flex items-center gap-1.5 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
                <span>{uiLang === 'ar' ? 'السابق' : uiLang === 'fr' ? 'Précédent' : 'Back'}</span>
              </button>
            ) : (
              <span className="text-xs text-on-surface-variant">{account.email}</span>
            )}

            {step < 3 ? (
              <button
                type="button"
                onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
                className="px-5 py-2.5 rounded-xl bg-primary-container hover:bg-primary text-on-primary text-xs font-bold flex items-center gap-1.5 cursor-pointer"
              >
                <span>{uiLang === 'ar' ? 'التالي' : uiLang === 'fr' ? 'Continuer' : 'Continue'}</span>
                <ArrowRight className="w-4 h-4 rtl:rotate-180" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting}
                className="px-6 py-2.5 rounded-xl bg-secondary hover:bg-on-secondary-container text-on-secondary text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {submitting ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  {uiLang === 'ar'
                    ? 'إكمال الإعداد والدخول للمنصة'
                    : uiLang === 'fr'
                      ? 'Terminer et accéder au tableau de bord'
                      : 'Finish Setup & Enter Workspace'}
                </span>
              </button>
            )}
          </div>
        </div>
      </main>
    </div>
  );
};
