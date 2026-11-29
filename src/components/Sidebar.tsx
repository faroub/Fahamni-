import React from 'react';
import {
  Archive,
  Bookmark,
  Brain,
  LayoutDashboard,
  TrendingUp,
  UserCog,
  Zap,
  Bot,
  X,
} from 'lucide-react';
import { PageId, StudentProfile } from '../types';
import { BRAND_LOGO_URL } from '../data/curriculumData';

interface SidebarProps {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  onOpenUpgrade: () => void;
  profile: StudentProfile;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}[] = [
  { id: 'dashboard', label: 'Dashboard / الرئيسية', icon: LayoutDashboard },
  { id: 'ai-tutor', label: 'AI Tutor / أستاذك الذكي', icon: Bot, badge: '24/7 AI' },
  { id: 'exam-archive', label: 'Exam Archive / أرشيف BAC & BEM', icon: Archive },
  { id: 'practice-center', label: 'Practice Center / مركز التمارين', icon: Brain },
  { id: 'my-learning', label: 'My Learning / مساراتي التعليمية', icon: Bookmark },
  { id: 'my-progress', label: 'My Progress / تقدمي وإحصائياتي', icon: TrendingUp },
  { id: 'profile-settings', label: 'Profile / الملف الشخصي', icon: UserCog },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onNavigate,
  onOpenUpgrade,
  profile,
  mobileOpen,
  onCloseMobile,
}) => {
  const isNavItemActive = (id: PageId) => {
    if (id === 'exam-archive' && activePage === 'pdf-viewer') return true;
    if (id === 'practice-center' && activePage === 'active-exam') return true;
    return activePage === id;
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-on-surface/40 backdrop-blur-xs z-40 lg:hidden"
          onClick={onCloseMobile}
        />
      )}
      <aside
        className={`fixed left-0 top-0 h-full w-72 bg-surface-container-lowest z-50 flex flex-col justify-between shadow-[0_1px_8px_rgba(2,25,67,0.04)] transition-transform duration-200 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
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
              className="flex items-center gap-3 text-left group cursor-pointer"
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
                <span className="text-on-surface-variant uppercase text-[10px] tracking-wider mt-0.5 font-semibold">
                  فهمني • AI Academic Core
                </span>
              </div>
            </button>
            <button
              type="button"
              onClick={onCloseMobile}
              className="lg:hidden p-1.5 rounded-lg text-on-surface-variant hover:bg-surface-container"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="flex flex-col gap-1">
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
                    <span className="truncate">{item.label}</span>
                  </div>
                  {item.badge && (
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full uppercase tracking-wide shrink-0 font-bold ${
                        active
                          ? 'bg-secondary-container text-on-secondary-container'
                          : 'bg-secondary-container text-on-secondary-container'
                      }`}
                    >
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 flex flex-col gap-3 bg-surface-container-lowest">
          <div className="p-3.5 rounded-xl bg-surface-container-low shadow-[0_1px_3px_0_rgba(23,43,85,0.04)] flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] uppercase tracking-wider text-primary font-bold">
                PRO STUDENT
              </span>
              <span className="text-[11px] text-tertiary-container font-semibold">
                {profile.planPrice}
              </span>
            </div>
            <p className="text-[11px] text-on-surface-variant leading-relaxed">
              Unlimited Algerian BAC algorithmic solving &amp; neural revision matrices.
            </p>
            <button
              type="button"
              onClick={onOpenUpgrade}
              className="w-full py-1.5 px-3 rounded-lg bg-primary-container text-on-primary text-xs font-semibold hover:bg-primary transition-colors flex items-center justify-center gap-1.5 shadow-[0_2px_8px_rgba(36,89,211,0.2)] cursor-pointer whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5" />
              Upgrade Plan
            </button>
          </div>

          <div className="px-1.5 py-1">
            <div className="flex justify-between items-center text-xs text-on-surface-variant mb-1.5">
              <span className="text-[11px]">Daily AI Synthesis Quota</span>
              <span className="text-[11px] font-bold text-on-surface font-code-formula">
                {profile.aiQuotaPercent}%
              </span>
            </div>
            <div className="w-full h-1.5 bg-surface-container-highest rounded-full overflow-hidden">
              <div
                className="h-full bg-secondary rounded-full transition-all duration-500"
                style={{ width: `${profile.aiQuotaPercent}%` }}
              />
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};
