import React, { useEffect, useState } from 'react';
import {
  Archive,
  Bookmark,
  Brain,
  LayoutDashboard,
  LogOut,
  ShieldCheck,
  TrendingUp,
  Trophy,
  UserCog,
  Zap,
  Bot,
  X,
} from 'lucide-react';
import { PageId, StudentProfile, UiLang } from '../types';
import { BRAND_LOGO_URL } from '../data/curriculumData';
import { useMediaQuery } from '../lib/a11y';

interface SidebarProps {
  activePage: PageId;
  uiLang: UiLang;
  onChangeLang?: (lang: UiLang) => void;
  onNavigate: (page: PageId) => void;
  onOpenUpgrade: () => void;
  onLogout: () => Promise<void>;
  profile: StudentProfile;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: {
  id: PageId;
  labels: Record<UiLang, string>;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}[] = [
  {
    id: 'dashboard',
    labels: { ar: 'الرئيسية', fr: 'Tableau de bord', en: 'Dashboard' },
    icon: LayoutDashboard,
  },
  {
    id: 'ai-tutor',
    labels: { ar: 'أستاذك الذكي', fr: 'Tuteur IA', en: 'AI Tutor' },
    icon: Bot,
    badge: '24/7 AI',
  },
  {
    id: 'exam-archive',
    labels: { ar: 'أرشيف الامتحانات', fr: 'Archives Examens', en: 'Exam Archive' },
    icon: Archive,
  },
  {
    id: 'practice-center',
    labels: { ar: 'مركز التمارين', fr: 'Centre d’Exercices', en: 'Practice Center' },
    icon: Brain,
  },
  {
    id: 'my-learning',
    labels: { ar: 'مساراتي التعليمية', fr: 'Mon Apprentissage', en: 'My Learning' },
    icon: Bookmark,
  },
  {
    id: 'my-progress',
    labels: { ar: 'تقدمي وإحصائياتي', fr: 'Ma Progression', en: 'My Progress' },
    icon: TrendingUp,
  },
  {
    id: 'achievements',
    labels: { ar: 'الإنجازات والأوسمة', fr: 'Succès & Badges', en: 'Achievements' },
    icon: Trophy,
  },
  {
    id: 'profile-settings',
    labels: { ar: 'الملف الشخصي', fr: 'Profil & Paramètres', en: 'Profile Settings' },
    icon: UserCog,
  },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  uiLang,
  onChangeLang,
  onNavigate,
  onOpenUpgrade,
  onLogout,
  profile,
  mobileOpen,
  onCloseMobile,
}) => {
  const isRtl = uiLang === 'ar';
  const [signingOut, setSigningOut] = useState(false);
  const isMobileViewport = useMediaQuery('(max-width: 1023px)');

  /*
   * The drawer is translated off-canvas when it is closed, but it stays in the
   * DOM. On a small viewport that would leave an invisible column of links in
   * the tab order, so it is marked `inert` (and hidden from assistive
   * technology) until it is opened.
   */
  const drawerHidden = isMobileViewport && !mobileOpen;

  // Escape closes the mobile drawer, matching every other dismissible surface.
  useEffect(() => {
    if (!mobileOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onCloseMobile();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [mobileOpen, onCloseMobile]);

  const isNavItemActive = (id: PageId) => {
    if (id === 'exam-archive' && activePage === 'pdf-viewer') return true;
    if (id === 'practice-center' && activePage === 'active-exam') return true;
    return activePage === id;
  };

  const hiddenSlideClass = isRtl
    ? 'translate-x-full lg:translate-x-0'
    : '-translate-x-full lg:translate-x-0';

  const quotaCountLabel = profile.aiIsUnlimited
    ? '∞'
    : typeof profile.aiDailyLimit === 'number' && typeof profile.aiUsedToday === 'number'
      ? `${profile.aiUsedToday}/${profile.aiDailyLimit} (${profile.aiQuotaPercent}%)`
      : `${profile.aiQuotaPercent}%`;

  const handleLogoutClick = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try {
      await onLogout();
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <>
      {mobileOpen && (
        <div
          aria-hidden="true"
          className="fixed inset-0 bg-on-surface/40 backdrop-blur-xs z-40 lg:hidden"
          onClick={onCloseMobile}
        />
      )}
      <aside
        id="app-sidebar"
        aria-label={uiLang === 'ar' ? 'القائمة الجانبية' : uiLang === 'fr' ? 'Navigation principale' : 'Primary navigation'}
        aria-hidden={drawerHidden || undefined}
        inert={drawerHidden || undefined}
        className={`fixed start-0 top-0 h-full w-72 bg-surface-container-lowest z-50 flex flex-col justify-between shadow-[0_1px_8px_rgba(2,25,67,0.04)] transition-transform duration-200 ${
          mobileOpen ? 'translate-x-0' : hiddenSlideClass
        }`}
      >
        <div className="flex flex-col flex-1 overflow-y-auto px-4 pt-4">
          <div className="flex items-center justify-between gap-3 px-2 mb-6">
            <button
              type="button"
              onClick={() => {
                onNavigate('dashboard');
                onCloseMobile();
              }}
              className="flex items-center gap-3 text-start group cursor-pointer"
            >
              <div className="h-9 w-9 rounded-xl bg-primary-fixed flex items-center justify-center overflow-hidden shrink-0 shadow-xs">
                <img
                  alt="FAHAMNI Brand Logo"
                  src={BRAND_LOGO_URL}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 object-cover"
                />
              </div>
              <div className="flex flex-col">
                <span className="font-display-heading text-primary font-bold tracking-tight text-base leading-none">
                  FAHAMNI
                </span>
                <span className="text-on-surface-variant text-[10px] tracking-wider mt-0.5 font-semibold font-arabic">
                  فهمني · AI Academic Core
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden p-1.5 rounded-lg text-on-surface-variant hover:bg-surface-container cursor-pointer"
              aria-label={uiLang === 'ar' ? 'إغلاق القائمة' : uiLang === 'fr' ? 'Fermer le menu' : 'Close navigation'}
            >
              <X className="w-5 h-5" aria-hidden="true" />
            </button>
          </div>

          {onChangeLang && (
            <div className="sm:hidden mb-4 px-1">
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
                    className={`flex-1 py-1.5 rounded text-center transition-colors cursor-pointer ${
                      uiLang === lang.id
                        ? 'bg-surface-container-lowest text-on-surface font-bold shadow-xs'
                        : 'hover:text-on-surface'
                    }`}
                  >
                    {lang.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          <nav
            aria-label={uiLang === 'ar' ? 'أقسام المنصة' : uiLang === 'fr' ? 'Sections de la plateforme' : 'Platform sections'}
            className="flex flex-col gap-1"
          >
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = isNavItemActive(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    onNavigate(item.id);
                    onCloseMobile();
                  }}
                  className={`flex items-center justify-between px-3 py-2.5 rounded-lg transition-all text-sm cursor-pointer ${
                    active
                      ? 'bg-primary-container text-on-primary font-semibold shadow-[0_2px_8px_rgba(36,89,211,0.28)]'
                      : 'text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface font-medium'
                  }`}
                >
                  <div className="flex items-center gap-3 truncate">
                    <Icon className="w-5 h-5 shrink-0" />
                    <span className="truncate">{item.labels[uiLang]}</span>
                  </div>
                  {item.badge && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full uppercase tracking-wide shrink-0 font-bold bg-secondary-container text-on-secondary-container">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}

            {profile.role === 'ADMIN' && (
              <div className="mt-3 pt-3 border-t border-outline-variant/30">
                <button
                  type="button"
                  aria-current={activePage === 'admin-dashboard' ? 'page' : undefined}
                  onClick={() => {
                    onNavigate('admin-dashboard');
                    onCloseMobile();
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg transition-all text-sm cursor-pointer ${
                    activePage === 'admin-dashboard'
                      ? 'bg-inverse-surface text-inverse-on-surface font-semibold'
                      : 'text-primary hover:bg-primary-fixed/60 font-semibold'
                  }`}
                >
                  <div className="flex items-center gap-3 truncate">
                    <ShieldCheck className="w-5 h-5 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      {uiLang === 'ar'
                        ? 'لوحة الإدارة'
                        : uiLang === 'fr'
                          ? 'Administration'
                          : 'Admin Console'}
                    </span>
                  </div>
                  <span className="text-[10px] font-bold">ADMIN</span>
                </button>
              </div>
            )}
          </nav>
        </div>

        <div className="p-4 flex flex-col gap-3 bg-surface-container-lowest">
          <div className="p-3.5 rounded-xl bg-surface-container-low shadow-[0_1px_3px_0_rgba(23,43,85,0.04)] flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] uppercase tracking-wider text-primary font-bold truncate">
                {profile.planName}
              </span>
              <span className="text-[11px] text-tertiary-container font-semibold font-code-formula shrink-0">
                {profile.planPrice}
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant leading-relaxed">
              {uiLang === 'ar'
                ? 'شرح ذكي متكامل لمواضيع البكالوريا والبيام والجامعة.'
                : uiLang === 'fr'
                  ? 'Résolution IA ciblée pour le BAC, BEM et l’Université.'
                  : 'Algerian BAC, BEM & University AI tutoring.'}
            </p>
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                onOpenUpgrade();
              }}
              className="w-full py-1.5 px-3 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center justify-center gap-1.5 shadow-[0_2px_8px_rgba(36,89,211,0.2)] cursor-pointer whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5" aria-hidden="true" />
              <span>
                {uiLang === 'ar' ? 'ترقية الاشتراك' : uiLang === 'fr' ? 'Changer d’offre' : 'Upgrade Plan'}
              </span>
            </button>
          </div>

          <div className="px-1.5 py-1">
            <div className="flex justify-between items-center text-xs text-on-surface-variant mb-1.5">
              <span className="text-[11px]">
                {uiLang === 'ar'
                  ? 'استهلاك الذكاء اليومي'
                  : uiLang === 'fr'
                    ? 'Quota IA du jour'
                    : 'Daily AI Quota'}
              </span>
              <span className="text-[11px] font-bold text-on-surface font-code-formula">
                {quotaCountLabel}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={
                uiLang === 'ar'
                  ? 'استهلاك الذكاء اليومي'
                  : uiLang === 'fr'
                    ? 'Utilisation quotidienne de l’IA'
                    : 'Daily AI usage'
              }
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={profile.aiQuotaPercent}
              aria-valuetext={quotaCountLabel}
              className="w-full h-1.5 bg-surface-container-highest rounded-full overflow-hidden"
            >
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  profile.aiQuotaPercent >= 90 ? 'bg-error' : 'bg-secondary'
                }`}
                style={{ width: `${profile.aiQuotaPercent}%` }}
              />
            </div>
          </div>

          <button
            type="button"
            disabled={signingOut}
            onClick={() => void handleLogoutClick()}
            className="w-full py-2 px-3 rounded-lg text-xs font-semibold text-on-surface-variant hover:text-error hover:bg-error-container/40 transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            <span>
              {uiLang === 'ar' ? 'تسجيل الخروج' : uiLang === 'fr' ? 'Se déconnecter' : 'Sign Out'}
            </span>
          </button>
        </div>
      </aside>
    </>
  );
};
