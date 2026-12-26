import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BadgeCheck,
  BellRing,
  Brain,
  CheckCircle2,
  CreditCard,
  Download,
  Loader2,
  LogOut,
  RefreshCw,
  Save,
  Shield,
  ShieldCheck,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { StudentProfile, UiLang } from '../types';
import { STUDENT_AVATAR_URL } from '../data/curriculumData';
import { apiFetch, parseApiJson } from '../lib/api';
import { triggerBlobDownload } from '../lib/i18n';
import { SubscriptionOverviewResponse } from '../components/SubscriptionModal';

interface ProfileSettingsViewProps {
  uiLang?: UiLang;
  profile: StudentProfile;
  onSaveProfile: (updated: StudentProfile) => Promise<void> | void;
  onOpenRechargeModal: () => void;
  onLogout?: () => Promise<void> | void;
}

const UI_COPY = {
  ar: {
    home: 'الرئيسية',
    account: 'إعدادات الحساب',
    title: 'الملف الدراسي والإعدادات',
    verified: 'معتمد من الديوان الوطني',
    export: 'تصدير وفق القانون 18-07',
    saved: 'تم حفظ التغييرات في ملفك الشخصي.',
    matricule: 'رقم التسجيل:',
    verification: 'اعتماد رسمي',
    rubric: 'مطابق لسلم التنقيط الرسمي 2025',
    fullName: 'الاسم الكامل الرسمي',
    email: 'البريد الإلكتروني الدراسي',
    phone: 'رقم الهاتف (المصادقة الثنائية)',
    level: 'المستوى الدراسي',
    wilaya: 'ولاية الإقامة والامتحان',
    school: 'المؤسسة الحالية (الثانوية)',
    examCenter: 'مركز امتحان البكالوريا',
    coefficients: 'المعاملات الرسمية للوزارة',
    reference: 'المرجع الدراسي',
    pedagogy: 'محرك فهمني التعليمي الذكي',
    target: 'المعدل المستهدف',
    subscription: 'الاشتراك الحالي',
    quota: 'حصة الأستاذ الذكي:',
    wallet: 'محفظة الدينار الجزائري • الدفع الإلكتروني',
    balance: 'الرصيد المتاح:',
    recharge: 'تغيير الاشتراك / شحن الرصيد',
    payments: 'سجل المدفوعات',
    loadingPayments: 'جارٍ تحميل سجل المدفوعات...',
    noPayments: 'لا توجد مدفوعات مسجلة حالياً.',
    security: 'الجلسة وأمان الحساب',
    activeSession: 'جلسة موثقة ونشطة',
    logout: 'إنهاء هذه الجلسة',
    secureSession: 'جلستك محمية برمز Firebase يتم التحقق منه على الخادم مع كل طلب.',
    notifications: 'التنبيهات والتذكيرات الدراسية',
    academicWallet: 'المحفظة الدراسية الجزائرية',
    rechargeDescription: 'اشحن بأمان عبر البطاقة الذهبية أو CIB. يُتحقق من الدفع قبل إضافة الرصيد وتفعيل الاشتراك.',
    manageWallet: 'إدارة الاشتراك والمحفظة (دج)',
    dataGovernance: 'حماية البيانات (القانون 18-07)',
    downloadArchive: 'تنزيل أرشيف JSON الخاص بي',
    identityTab: 'الهوية والمسار الدراسي',
    aiTab: 'تفضيلات الذكاء الاصطناعي والتعليم',
    billingTab: 'الاشتراك ورصيد الدينار',
    securityTab: 'الأمان والأجهزة',
    notificationsTab: 'تنبيهات الوزارة',
    dialectMixed: 'الفرنسية والدارجة',
    dialectMixedDesc: 'مصطلحات دقيقة بالفرنسية مع شروحات وأمثلة بالدارجة.',
    dialectFrench: 'فرنسية أكاديمية',
    dialectFrenchDesc: 'مصطلحات تقنية فرنسية معيارية، مناسبة للتحضير والطب.',
    dialectArabicDesc: 'صياغة نموذجية مطابقة لتصحيح الديوان الوطني للامتحانات والمسابقات.',
    targetMean: 'المعدل المستهدف',
  },
  fr: {
    home: 'Accueil',
    account: 'Paramètres du compte',
    title: 'Profil étudiant et paramètres',
    verified: 'Vérifié par l’ONEC',
    export: 'Exporter (loi 18-07)',
    saved: 'Modifications enregistrées dans votre profil FAHAMNI.',
    matricule: 'Matricule :',
    verification: 'Homologation officielle',
    rubric: 'Conforme au barème ONEC 2025',
    fullName: 'Nom complet officiel',
    email: 'Adresse e-mail scolaire',
    phone: 'Numéro de téléphone (2FA)',
    level: 'Niveau d’études',
    wilaya: 'Wilaya de résidence et d’examen',
    school: 'Établissement actuel (lycée)',
    examCenter: 'Centre d’examen du BAC attribué',
    coefficients: 'Coefficients officiels du ministère',
    reference: 'Référentiel',
    pedagogy: 'Moteur pédagogique IA FAHAMNI',
    target: 'Moyenne cible',
    subscription: 'Abonnement actif',
    quota: 'Quota du tuteur IA :',
    wallet: 'Portefeuille DZD • Paiement Edahabia / CIB',
    balance: 'Solde disponible :',
    recharge: 'Changer de forfait / Recharger',
    payments: 'Historique des paiements',
    loadingPayments: 'Chargement de l’historique des paiements...',
    noPayments: 'Aucun paiement enregistré pour le moment.',
    security: 'Session et sécurité du compte',
    activeSession: 'Session authentifiée active',
    logout: 'Déconnecter cette session',
    secureSession: 'Votre session est protégée par un jeton Firebase vérifié côté serveur à chaque requête.',
    notifications: 'Alertes et rappels pédagogiques',
    academicWallet: 'Portefeuille étudiant en dinars algériens',
    rechargeDescription: 'Recharge sécurisée par carte Edahabia ou CIB, avec vérification avant le crédit du solde et l’activation du forfait.',
    manageWallet: 'Gérer le forfait et le portefeuille (DZD)',
    dataGovernance: 'Protection des données (loi 18-07)',
    downloadArchive: 'Télécharger mon archive JSON',
    identityTab: 'Identité et cursus scolaire',
    aiTab: 'Préférences IA et pédagogie',
    billingTab: 'Abonnement et crédits DZD',
    securityTab: 'Sécurité et appareils',
    notificationsTab: 'Notifications ministérielles',
    dialectMixed: 'Français / darija',
    dialectMixedDesc: 'Formules et rigueur en français, avec des explications en darija.',
    dialectFrench: 'Français académique',
    dialectFrenchDesc: 'Vocabulaire technique standard, idéal pour les classes préparatoires et la médecine.',
    dialectArabicDesc: 'Formulation conforme aux corrigés officiels de l’ONEC.',
    targetMean: 'Moyenne cible',
  },
  en: {
    home: 'Home',
    account: 'Account Settings',
    title: 'Student Profile & Settings',
    verified: 'ONEC Verified',
    export: 'Export under Law 18-07',
    saved: 'Changes saved to your FAHAMNI profile.',
    matricule: 'Student ID:',
    verification: 'Officially verified',
    rubric: 'Compliant with the 2025 ONEC rubric',
    fullName: 'Official full name',
    email: 'School email address',
    phone: 'Phone number (2FA)',
    level: 'Education level',
    wilaya: 'Home and exam wilaya',
    school: 'Current school (lycée)',
    examCenter: 'Assigned BAC exam center',
    coefficients: 'Official ministry coefficients',
    reference: 'Curriculum reference',
    pedagogy: 'FAHAMNI AI teaching engine',
    target: 'Target grade',
    subscription: 'Active subscription',
    quota: 'AI tutor quota:',
    wallet: 'DZD wallet • Edahabia / CIB payments',
    balance: 'Available balance:',
    recharge: 'Change plan / Add funds',
    payments: 'Payment history',
    loadingPayments: 'Loading payment history...',
    noPayments: 'No payments have been recorded yet.',
    security: 'Session & Account Security',
    activeSession: 'Authenticated active session',
    logout: 'Sign out this session',
    secureSession: 'Your session is protected by a Firebase token verified by the server on every request.',
    notifications: 'Study alerts & reminders',
    academicWallet: 'Algerian student wallet',
    rechargeDescription: 'Securely add funds with Edahabia or CIB. Payments are verified before funds are added or a plan is activated.',
    manageWallet: 'Manage plan & wallet (DZD)',
    dataGovernance: 'Data protection (Law 18-07)',
    downloadArchive: 'Download my JSON archive',
    identityTab: 'Identity & Schooling',
    aiTab: 'AI & Teaching Preferences',
    billingTab: 'Subscription & DZD Credits',
    securityTab: 'Security & Devices',
    notificationsTab: 'Ministry Notifications',
    dialectMixed: 'French / Darija',
    dialectMixedDesc: 'French formulas and rigor with clear explanations and examples in Darija.',
    dialectFrench: 'Academic French',
    dialectFrenchDesc: 'Standard French technical vocabulary, ideal for preparatory studies and medicine.',
    dialectArabicDesc: 'Model wording aligned with official ONEC corrections.',
    targetMean: 'Target grade',
  },
} as const;

export const ProfileSettingsView: React.FC<ProfileSettingsViewProps> = ({
  uiLang = 'ar',
  profile,
  onSaveProfile,
  onOpenRechargeModal,
  onLogout,
}) => {
  const copy = UI_COPY[uiLang];
  const [activeTab, setActiveTab] = useState<'identity' | 'ai' | 'billing' | 'security' | 'notifications'>('identity');
  const [draft, setDraft] = useState<StudentProfile>(profile);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedToast, setSavedToast] = useState(false);
  const [subOverview, setSubOverview] = useState<SubscriptionOverviewResponse | null>(null);
  const [subLoading, setSubLoading] = useState(false);
  const [subError, setSubError] = useState<string | null>(null);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setDraft(profile);
  }, [profile]);

  useEffect(() => {
    return () => {
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
    };
  }, []);

  const loadSubscriptionBilling = useCallback(async () => {
    setSubLoading(true);
    setSubError(null);
    try {
      const res = await apiFetch('/api/subscriptions/me');
      const { data, errorMessage } = await parseApiJson<SubscriptionOverviewResponse>(
        res,
        'Impossible de charger les informations de facturation.'
      );
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Impossible de charger les informations de facturation.');
      }
      setSubOverview(data);
    } catch (err) {
      setSubError(
        err instanceof Error ? err.message : 'Impossible de charger les informations de facturation.'
      );
    } finally {
      setSubLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeTab !== 'billing') return;
    void loadSubscriptionBilling();
  }, [activeTab, profile.planTier, profile.creditsDzd, loadSubscriptionBilling]);

  const handleSave = async () => {
    setSaving(true);
    setSaveError(null);
    setSavedToast(false);
    try {
      await onSaveProfile(draft);
      setSavedToast(true);
      if (savedTimerRef.current !== null) {
        window.clearTimeout(savedTimerRef.current);
      }
      savedTimerRef.current = window.setTimeout(() => {
        setSavedToast(false);
        savedTimerRef.current = null;
      }, 3000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save profile changes.');
    } finally {
      setSaving(false);
    }
  };

  const handleExportLaw1807 = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      compliance: 'Loi Algérienne 18-07 relative à la protection des données personnelles',
      student: draft,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    triggerBlobDownload(blob, `fahamni-donnees-personnelles-${draft.matricule}.json`);
  };

  return (
    <div className="flex flex-col w-full">
      {/* Sub-Header */}
      <div className="bg-surface-container-lowest px-6 py-4 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="flex flex-col gap-1">
          <nav className="flex items-center gap-2 text-xs text-on-surface-variant">
            <span>{copy.home}</span>
            <span className="text-outline-variant">/</span>
            <span className="font-arabic">الملف الشخصي</span>
            <span className="text-outline-variant">/</span>
            <span className="text-primary font-semibold">{copy.account}</span>
          </nav>
          <div className="flex items-baseline gap-3 flex-wrap">
            <h1 className="text-xl sm:text-2xl font-bold text-on-surface tracking-tight">
              {copy.title}
            </h1>
            <span className="text-lg text-on-surface-variant font-medium font-arabic" dir="rtl">
              الملف الشخصي وإعدادات الحساب الذكي
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-surface-container text-primary text-xs font-semibold">
            <BadgeCheck className="w-4 h-4" aria-hidden="true" />
            <span>{copy.verified}</span>
          </div>
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold">
            <span className="w-1.5 h-1.5 rounded-full bg-secondary animate-pulse" />
            <span>{draft.educationLevel} • {draft.academicYear}</span>
          </div>
          <button
            type="button"
            onClick={handleExportLaw1807}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-container-low text-on-surface hover:bg-surface-container text-xs font-semibold transition-colors cursor-pointer"
          >
            <Download className="w-4 h-4" aria-hidden="true" />
            <span>{copy.export}</span>
          </button>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary shadow-sm transition-all cursor-pointer disabled:opacity-60"
          >
            {saving ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Save className="w-4 h-4" aria-hidden="true" />}
            <span>{saving ? (uiLang === 'ar' ? 'جارٍ الحفظ...' : uiLang === 'fr' ? 'Enregistrement...' : 'Saving...') : (uiLang === 'ar' ? 'حفظ' : uiLang === 'fr' ? 'Enregistrer' : 'Save')}</span>
          </button>
        </div>
      </div>

      {saveError && (
        <div className="mx-6 mt-4 p-3 rounded-xl bg-error-container text-on-error-container text-xs font-medium flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{saveError}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="px-6 pt-2 bg-surface-container-low shadow-[inset_0_-1px_0_0_#e1e7ff]">
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar">
          {[
            { id: 'identity' as const, label: copy.identityTab, icon: UserCheck },
            { id: 'ai' as const, label: copy.aiTab, icon: Brain },
            { id: 'billing' as const, label: copy.billingTab, icon: Wallet },
            { id: 'security' as const, label: copy.securityTab, icon: Shield },
            { id: 'notifications' as const, label: copy.notificationsTab, icon: BellRing },
          ].map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                aria-pressed={active}
                onClick={() => setActiveTab(t.id)}
                className={`px-4 py-2.5 text-xs whitespace-nowrap flex items-center gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'font-bold text-primary border-b-2 border-primary'
                    : 'text-on-surface-variant hover:text-on-surface'
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {savedToast && (
        <div
          role="status"
          aria-live="polite"
          className="mx-6 mt-4 p-3 rounded-xl bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
          {copy.saved}
        </div>
      )}

      {/* Body Workspace */}
      <div className="px-6 py-6 max-w-[1440px] w-full mx-auto">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* MAIN 8 COLS */}
          <div className="lg:col-span-8 flex flex-col gap-6">
            {activeTab === 'identity' && (
              <div className="bg-surface-container-lowest rounded-xl shadow-sm p-6 flex flex-col gap-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-surface-container">
                  <div className="flex items-center gap-4">
                    <img
                      alt={draft.fullName}
                      src={STUDENT_AVATAR_URL}
                      referrerPolicy="no-referrer"
                      className="w-20 h-20 rounded-2xl object-cover shadow-sm ring-2 ring-primary-fixed shrink-0"
                    />
                    <div className="flex flex-col">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="text-lg font-bold text-on-surface">{draft.fullName}</h2>
                        <span className="text-base text-on-surface-variant font-medium font-arabic" dir="rtl">
                          {draft.arabicName}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 mt-1 flex-wrap">
                        <span className="text-xs px-2.5 py-0.5 rounded-full bg-primary-fixed text-on-primary-fixed font-bold">
                          {draft.academicYear} • {draft.branch}
                        </span>
                        <span className="font-code-formula text-xs text-on-surface-variant">
                          {copy.matricule} {draft.matricule}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-col sm:items-end">
                    <span className="text-[11px] uppercase tracking-wider text-on-surface-variant">
                      {copy.verification}
                    </span>
                    <span className="text-xs text-secondary font-bold flex items-center gap-1 mt-0.5">
                      <Shield className="w-3.5 h-3.5" aria-hidden="true" /> {copy.rubric}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-full-name" className="text-xs font-semibold text-on-surface">{copy.fullName}</label>
                    <input
                      id="profile-full-name"
                      type="text"
                      value={draft.fullName}
                      onChange={(e) => setDraft({ ...draft, fullName: e.target.value })}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-email" className="text-xs font-semibold text-on-surface">{copy.email}</label>
                    <input
                      id="profile-email"
                      type="email"
                      value={draft.email}
                      onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-phone" className="text-xs font-semibold text-on-surface">{copy.phone}</label>
                    <input
                      id="profile-phone"
                      type="tel"
                      value={draft.phone}
                      onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface font-code-formula text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-education-level" className="text-xs font-semibold text-on-surface">
                      {copy.level}
                    </label>
                    <select
                      id="profile-education-level"
                      value={draft.educationLevel}
                      onChange={(e) => {
                        const newLevel = e.target.value as 'BAC' | 'BEM' | 'UNIVERSITY';
                        const newYear = newLevel === 'BEM' ? '4AM' : newLevel === 'UNIVERSITY' ? 'L1' : '3AS';
                        const newBranch = newLevel === 'BEM' ? 'Tronc Commun BEM' : newLevel === 'UNIVERSITY' ? 'Informatique LMD' : draft.branch || 'Sciences Expérimentales';
                        setDraft({ ...draft, educationLevel: newLevel, academicYear: newYear, branch: newBranch });
                      }}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface text-sm focus:outline-none"
                    >
                      <option value="BEM">BEM (4AM - التعليم المتوسط)</option>
                      <option value="BAC">BAC (3AS - التعليم الثانوي)</option>
                      <option value="UNIVERSITY">UNIVERSITY (LMD - التعليم الجامعي)</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-wilaya" className="text-xs font-semibold text-on-surface">{copy.wilaya}</label>
                    <select
                      id="profile-wilaya"
                      value={draft.wilaya}
                      onChange={(e) => setDraft({ ...draft, wilaya: e.target.value })}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface text-sm focus:outline-none"
                    >
                      <option>16 - Wilaya d&apos;Alger (الجزائر العاصمة)</option>
                      <option>31 - Wilaya d&apos;Oran (وهران)</option>
                      <option>25 - Wilaya de Constantine (قسنطينة)</option>
                      <option>19 - Wilaya de Sétif (سطيف)</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-lycee" className="text-xs font-semibold text-on-surface">{copy.school}</label>
                    <input
                      id="profile-lycee"
                      type="text"
                      value={draft.lycee}
                      onChange={(e) => setDraft({ ...draft, lycee: e.target.value })}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="profile-exam-center" className="text-xs font-semibold text-on-surface">{copy.examCenter}</label>
                    <input
                      id="profile-exam-center"
                      type="text"
                      value={draft.examCenter}
                      onChange={(e) => setDraft({ ...draft, examCenter: e.target.value })}
                      className="w-full h-11 px-3.5 rounded-lg bg-surface-container-low text-on-surface text-sm focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                </div>

                {/* Coefficients Matrix */}
                <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-on-surface uppercase tracking-wide">
                      {copy.coefficients} ({draft.branch || draft.educationLevel})
                    </span>
                    <span className="font-code-formula text-xs text-primary font-bold">{copy.reference} {draft.academicYear}</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
                    {[
                      { m: 'Maths', c: 7, primary: true },
                      { m: 'Sciences Nat.', c: 6, primary: true },
                      { m: 'Phys.-Chimie', c: 5, primary: true },
                      { m: 'Arabe Litt.', c: 3, primary: false },
                      { m: 'Français', c: 2, primary: false },
                      { m: 'Anglais', c: 2, primary: false },
                      { m: 'Hist.-Géo', c: 2, primary: false },
                    ].map((row) => (
                      <div
                        key={row.m}
                        className="p-2.5 rounded-lg bg-surface-container-lowest flex flex-col items-center text-center shadow-xs"
                      >
                        <span className="text-[11px] text-on-surface-variant">{row.m}</span>
                        <span
                          className={`font-code-formula text-sm font-bold mt-0.5 ${
                            row.primary ? 'text-primary' : 'text-on-surface'
                          }`}
                        >
                          Coeff {row.c}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'ai' && (
              <div className="bg-surface-container-lowest rounded-xl shadow-sm p-6 flex flex-col gap-6">
                <h3 className="text-base font-bold text-on-surface">
                  {copy.pedagogy}
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {[
                    {
                      id: 'mixte' as const,
                      title: copy.dialectMixed,
                      desc: copy.dialectMixedDesc,
                    },
                    {
                      id: 'french' as const,
                      title: copy.dialectFrench,
                      desc: copy.dialectFrenchDesc,
                    },
                    {
                      id: 'arabic' as const,
                      title: 'العربية الفصحى الرسمية',
                      desc: copy.dialectArabicDesc,
                    },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={draft.preferredDialect === opt.id}
                      onClick={() => setDraft({ ...draft, preferredDialect: opt.id })}
                      className={`p-4 rounded-xl text-start transition-all cursor-pointer ${
                        draft.preferredDialect === opt.id
                          ? 'bg-primary-fixed/40 ring-2 ring-primary-container'
                          : 'bg-surface-container-low hover:bg-surface-container'
                      }`}
                    >
                      <span className="text-xs font-bold text-primary block mb-1">{opt.title}</span>
                      <p className="text-[11px] text-on-surface-variant leading-relaxed">{opt.desc}</p>
                    </button>
                  ))}
                </div>

                <div className="p-4 rounded-xl bg-surface-container-low flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs font-bold">
                    <span>{copy.targetMean} ({draft.educationLevel})</span>
                    <span className="font-code-formula text-primary text-base">
                      {draft.targetGrade.toFixed(2)} / 20
                    </span>
                  </div>
                  <input
                    id="profile-target-grade"
                    type="range"
                    min={10}
                    max={19.5}
                    step={0.25}
                    aria-label={`Objectif de moyenne (${draft.educationLevel})`}
                    aria-valuetext={`${draft.targetGrade.toFixed(2)} sur 20`}
                    value={draft.targetGrade}
                    onChange={(e) => setDraft({ ...draft, targetGrade: parseFloat(e.target.value) })}
                    className="w-full accent-primary cursor-pointer"
                  />
                </div>
              </div>
            )}

            {activeTab === 'billing' && (
              <div className="bg-surface-container-lowest rounded-xl shadow-sm p-6 flex flex-col gap-5">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div>
                    <span className="text-xs font-bold uppercase text-primary">{copy.subscription}</span>
                    <h3 className="text-lg font-bold text-on-surface mt-0.5">{profile.planName}</h3>
                    <span className="text-xs text-on-surface-variant">
                      {copy.quota}{' '}
                      <strong className="font-code-formula text-primary">
                        {subOverview?.entitlements.aiDailyLimit ?? 15} requêtes / jour
                      </strong>
                    </span>
                  </div>
                  <span className="px-3 py-1 rounded-full bg-secondary-container text-on-secondary-container text-xs font-bold">
                    {profile.planPrice}
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-surface-container-low flex items-center justify-between gap-4 flex-wrap">
                  <div className="flex items-center gap-3">
                    <CreditCard className="w-5 h-5 text-primary" aria-hidden="true" />
                    <div>
                      <span className="text-xs font-bold text-on-surface block">
                        {copy.wallet}
                      </span>
                      <span className="text-[11px] text-on-surface-variant">
                        {copy.balance}{' '}
                        <strong className="text-secondary font-code-formula">
                          {profile.creditsDzd.toLocaleString('fr-FR')} DZD
                        </strong>
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenRechargeModal}
                    className="px-4 py-2 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary cursor-pointer"
                  >
                    {copy.recharge}
                  </button>
                </div>

                <div className="flex flex-col gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                    {copy.payments}
                  </h4>
                  {subLoading && !subOverview ? (
                    <div className="py-4 text-xs text-on-surface-variant flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin text-primary" aria-hidden="true" />
                      <span>{copy.loadingPayments}</span>
                    </div>
                  ) : subError && !subOverview ? (
                    <div className="p-4 rounded-xl bg-error-container text-on-error-container text-xs flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>{subError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void loadSubscriptionBilling()}
                        className="px-3 py-1.5 rounded-lg bg-surface-container-lowest text-on-surface font-bold flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Réessayer</span>
                      </button>
                    </div>
                  ) : !subOverview || subOverview.payments.length === 0 ? (
                    <p className="text-xs text-on-surface-variant p-4 rounded-xl bg-surface-container-low">
                      {copy.noPayments}
                    </p>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-surface-container">
                      <table className="w-full text-start text-xs">
                        <thead className="bg-surface-container-low text-on-surface-variant">
                          <tr>
                            <th className="p-2.5 font-bold">Référence</th>
                            <th className="p-2.5 font-bold">Méthode</th>
                            <th className="p-2.5 font-bold">Montant</th>
                            <th className="p-2.5 font-bold">Statut</th>
                            <th className="p-2.5 font-bold text-end">Date</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-surface-container">
                          {subOverview.payments.map((pay) => (
                            <tr key={pay.id}>
                              <td className="p-2.5 font-code-formula font-bold text-on-surface">
                                {pay.referenceCode}
                              </td>
                              <td className="p-2.5 text-on-surface-variant">{pay.provider}</td>
                              <td className="p-2.5 font-code-formula tabular-nums font-bold text-secondary">
                                {pay.amountDzd.toLocaleString('fr-FR')} {pay.currency}
                              </td>
                              <td className="p-2.5">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                    pay.status === 'COMPLETED'
                                      ? 'bg-secondary-container text-on-secondary-container'
                                      : pay.status === 'PENDING'
                                        ? 'bg-amber-100 text-amber-900'
                                        : pay.status === 'FAILED'
                                          ? 'bg-error-container text-on-error-container'
                                          : 'bg-surface-container-high text-on-surface-variant'
                                  }`}
                                >
                                  {pay.status}
                                </span>
                              </td>
                              <td className="p-2.5 text-end text-on-surface-variant">
                                {new Date(pay.createdAt).toLocaleDateString('fr-FR')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'security' && (
              <div className="bg-surface-container-lowest rounded-xl shadow-sm p-6 flex flex-col gap-4">
                <h3 className="text-base font-bold text-on-surface">{copy.security}</h3>
                <div className="p-4 rounded-xl bg-surface-container-low flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <ShieldCheck className="w-5 h-5 text-secondary shrink-0" aria-hidden="true" />
                    <div>
                      <span className="text-xs font-bold text-on-surface block">
                        {copy.activeSession}
                      </span>
                      <span className="text-[11px] text-on-surface-variant">
                        {profile.email || 'Compte étudiant vérifié'} • Authentification Firebase active
                      </span>
                    </div>
                  </div>
                  {onLogout && (
                    <button
                      type="button"
                      onClick={() => void onLogout()}
                      className="px-3.5 py-2 rounded-lg bg-error-container text-on-error-container text-xs font-bold flex items-center gap-1.5 cursor-pointer hover:opacity-90"
                    >
                      <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{copy.logout}</span>
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-on-surface-variant leading-relaxed">
                  {copy.secureSession}
                </p>
              </div>
            )}

            {activeTab === 'notifications' && (
              <div className="bg-surface-container-lowest rounded-xl shadow-sm p-6 flex flex-col gap-4">
                <h3 className="text-base font-bold text-on-surface">{copy.notifications}</h3>
                {(
                  [
                    { key: 'onecDates', label: 'Alertes officielles ONEC & Dates de retrait des convocations' },
                    { key: 'weeklyAnalytics', label: 'Synthèse hebdomadaire de progression (Chaque Vendredi)' },
                    { key: 'ebbinghausReminders', label: 'Rappels de répétition espacée (Courbe d’Ebbinghaus)' },
                    { key: 'wilayaRankings', label: 'Classement inter-wilayas des BAC Blancs simulés' },
                  ] as const
                ).map((item) => (
                  <label
                    key={item.key}
                    className="p-3.5 rounded-xl bg-surface-container-low flex items-center justify-between cursor-pointer"
                  >
                    <span className="text-xs font-semibold text-on-surface">{item.label}</span>
                    <input
                      type="checkbox"
                      checked={draft.notifications[item.key]}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          notifications: { ...draft.notifications, [item.key]: e.target.checked },
                        })
                      }
                      className="w-4 h-4 accent-primary"
                    />
                  </label>
                ))}
              </div>
            )}
          </div>

          {/* RIGHT 4 COLS */}
          <aside className="lg:col-span-4 flex flex-col gap-6">
            <div className="rounded-xl bg-gradient-to-br from-primary-container to-primary text-on-primary p-6 shadow-md flex flex-col gap-4">
              <div className="flex items-center justify-between">
                <span className="px-2.5 py-0.5 rounded bg-on-primary/20 text-[10px] font-bold uppercase">
                  {profile.planName}
                </span>
                <span className="font-code-formula text-sm font-bold">
                  {profile.creditsDzd.toLocaleString('fr-FR')} DZD
                </span>
              </div>
              <h3 className="text-lg font-bold">{copy.academicWallet}</h3>
              <p className="text-xs text-on-primary-container leading-relaxed">
                {copy.rechargeDescription}
              </p>
              <button
                type="button"
                onClick={onOpenRechargeModal}
                className="w-full py-2.5 px-4 rounded-lg bg-surface-container-lowest text-primary text-xs font-bold hover:bg-surface-container-low cursor-pointer"
              >
                {copy.manageWallet}
              </button>
            </div>

            <div className="rounded-xl bg-surface-container-lowest p-6 shadow-sm flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4 text-secondary" aria-hidden="true" />
                <h4 className="text-sm font-bold text-on-surface">{copy.dataGovernance}</h4>
              </div>
              <p className="text-xs text-on-surface-variant leading-relaxed">
                Conformément à la loi algérienne 18-07, vos copies manuscrites et historiques scolaires restent strictement chiffrés et exportables à tout moment.
              </p>
              <button
                type="button"
                onClick={handleExportLaw1807}
                className="w-full py-2 rounded-lg bg-surface-container-low text-xs font-semibold text-primary hover:bg-surface-container cursor-pointer"
              >
                {copy.downloadArchive}
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
