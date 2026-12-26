import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { AuthProvider, accountToStudentProfile, useAuth } from './context/AuthContext';
import { AuthGateView } from './components/AuthGateView';
import { OnboardingView } from './components/OnboardingView';
import { SkipToContent } from './components/SkipToContent';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { ViewErrorBoundary } from './components/ViewErrorBoundary';
import { DashboardView } from './views/DashboardView';
import type { PendingTutorRequest } from './views/AITutorView';
import { EXAM_ARCHIVE_PAPERS } from './data/curriculumData';
import { apiFetch, parseApiJson } from './lib/api';
import { subscribeStudyProgressUpdated } from './lib/studyProgressEvents';
import {
  clearActiveSimConfig,
  clearPendingTutorRequest,
  loadActiveSimConfig,
  loadPendingTutorRequest,
  navigateTo,
  navigateToPage,
  saveActiveSimConfig,
  savePendingTutorRequest,
  useCurrentRoute,
} from './lib/router';
import {
  PageId,
  SimulationConfig,
  StudentProfile,
  UiLang,
} from './types';

import {
  initCoreWebVitalsTelemetry,
  markRouteLoadEnd,
  markRouteLoadStart,
} from './lib/performanceTelemetry.ts';

function lazyTrackedRoute<T extends React.ComponentType<any>>(
  routeId: string,
  importFn: () => Promise<{ default: T }>
) {
  return lazy(() => {
    markRouteLoadStart(routeId);
    return importFn()
      .then((m) => {
        markRouteLoadEnd(routeId, true);
        return m;
      })
      .catch((err) => {
        markRouteLoadEnd(routeId, false);
        throw err;
      });
  });
}

const AITutorView = lazyTrackedRoute('ai-tutor', () =>
  import('./views/AITutorView').then((m) => ({ default: m.AITutorView }))
);
const ExamArchiveView = lazyTrackedRoute('exam-archive', () =>
  import('./views/ExamArchiveView').then((m) => ({ default: m.ExamArchiveView }))
);
const SideBySideViewerView = lazyTrackedRoute('pdf-viewer', () =>
  import('./views/SideBySideViewerView').then((m) => ({ default: m.SideBySideViewerView }))
);
const PracticeCenterView = lazyTrackedRoute('practice-center', () =>
  import('./views/PracticeCenterView').then((m) => ({ default: m.PracticeCenterView }))
);
const WilayaSimulatorModal = lazyTrackedRoute('wilaya-simulator', () =>
  import('./views/WilayaSimulatorModal').then((m) => ({ default: m.WilayaSimulatorModal }))
);
const ActiveExamSessionView = lazyTrackedRoute('active-exam', () =>
  import('./views/ActiveExamSessionView').then((m) => ({ default: m.ActiveExamSessionView }))
);
const LearningRoadmapView = lazyTrackedRoute('my-learning', () =>
  import('./views/LearningRoadmapView').then((m) => ({ default: m.LearningRoadmapView }))
);
const ProgressAnalyticsView = lazyTrackedRoute('my-progress', () =>
  import('./views/ProgressAnalyticsView').then((m) => ({ default: m.ProgressAnalyticsView }))
);
const AchievementsView = lazyTrackedRoute('achievements', () =>
  import('./views/AchievementsView').then((m) => ({ default: m.AchievementsView }))
);
const ProfileSettingsView = lazyTrackedRoute('profile-settings', () =>
  import('./views/ProfileSettingsView').then((m) => ({ default: m.ProfileSettingsView }))
);
const AdminDashboardView = lazyTrackedRoute('admin-dashboard', () =>
  import('./views/AdminDashboardView').then((m) => ({ default: m.AdminDashboardView }))
);
const SubscriptionModal = lazyTrackedRoute('subscription-modal', () =>
  import('./components/SubscriptionModal').then((m) => ({ default: m.SubscriptionModal }))
);

function FahamniWorkspace() {
  const {
    account,
    aiUsage,
    uiLang,
    setUiLang,
    loading,
    authError,
    signInWithGoogle,
    logout,
    refreshAccount,
    completeOnboarding,
    saveStudentProfile,
  } = useAuth();

  const currentRoute = useCurrentRoute();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [pendingTutorRequest, setPendingTutorRequest] = useState<PendingTutorRequest | null>(
    () => loadPendingTutorRequest()
  );

  const [selectedPaperId, setSelectedPaperId] = useState<string>(
    () => currentRoute.paperId || EXAM_ARCHIVE_PAPERS[0].id
  );
  const [viewerInitialMode, setViewerInitialMode] = useState<'split' | 'pdf' | 'ai'>('split');
  const [masteredPaperIds, setMasteredPaperIds] = useState<string[]>([]);

  const [simulatorModalOpen, setSimulatorModalOpen] = useState(false);
  const [simulatorInitialSubject, setSimulatorInitialSubject] = useState('Mathématiques');
  const [activeSimConfig, setActiveSimConfig] = useState<SimulationConfig | null>(
    () => loadActiveSimConfig()
  );

  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const lastRouteRef = useRef<string | null>(null);

  const showToast = useCallback((message: string) => {
    setStatusToast(message);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setStatusToast(null);
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.dir = uiLang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  // Sync selectedPaperId if URL points to /exams/:paperId
  useEffect(() => {
    if (currentRoute.pageId === 'pdf-viewer' && currentRoute.paperId) {
      setSelectedPaperId(currentRoute.paperId);
    }
  }, [currentRoute.pageId, currentRoute.paperId]);

  /*
   * Move focus to the main region whenever the route changes.
   *
   * The app is a single-page application, so a route swap replaces the whole
   * view without a document load. Without this, a keyboard user keeps their
   * focus on the navigation button they pressed and never hears that the
   * content changed (WCAG 2.4.3 Focus Order, 4.1.3 Status Messages).
   */
  useEffect(() => {
    const routeKey = `${currentRoute.pageId}:${currentRoute.paperId ?? ''}`;
    if (lastRouteRef.current === null) {
      lastRouteRef.current = routeKey;
      return;
    }
    if (lastRouteRef.current === routeKey) return;
    lastRouteRef.current = routeKey;

    const main = mainRef.current;
    if (main) {
      main.focus({ preventScroll: true });
    }
    try {
      window.scrollTo({ top: 0, left: 0 });
    } catch {
      // jsdom and some embedded webviews do not implement scrolling.
    }
  }, [currentRoute.pageId, currentRoute.paperId]);

  // Guard /admin route for non-admin accounts
  useEffect(() => {
    if (account && account.role !== 'ADMIN' && currentRoute.pageId === 'admin-dashboard') {
      navigateToPage('dashboard', undefined, { replace: true });
    }
  }, [account, currentRoute.pageId]);

  // Guard /practice/active-exam if no valid simulation session exists
  useEffect(() => {
    if (currentRoute.pageId === 'active-exam') {
      const config = activeSimConfig || loadActiveSimConfig();
      if (!config) {
        navigateToPage('practice-center', undefined, { replace: true });
      } else if (!activeSimConfig) {
        setActiveSimConfig(config);
      }
    }
  }, [currentRoute.pageId, activeSimConfig]);

  const syncMasteredPapers = useCallback(async () => {
    if (!account) {
      setMasteredPaperIds([]);
      return;
    }
    try {
      const res = await apiFetch('/api/exams?limit=100');
      const { data, errorMessage } = await parseApiJson<{
        exams?: Array<{ slug?: string; isMastered?: boolean }>;
      }>(res);
      if (errorMessage || !Array.isArray(data?.exams)) return;
      const mastered = data.exams
        .filter((item) => item.isMastered && typeof item.slug === 'string')
        .map((item) => item.slug as string);
      setMasteredPaperIds(mastered);
    } catch {
      // Non-blocking mastered hydration
    }
  }, [account]);

  useEffect(() => {
    initCoreWebVitalsTelemetry();
  }, []);

  useEffect(() => {
    void syncMasteredPapers();
    const unsub = subscribeStudyProgressUpdated((detail) => {
      if (detail.source === 'bookmark_update') {
        void syncMasteredPapers();
      }
    });
    return unsub;
  }, [syncMasteredPapers]);

  const profile: StudentProfile | null = useMemo(
    () => (account ? accountToStudentProfile(account, aiUsage, uiLang) : null),
    [account, aiUsage, uiLang]
  );

  const handleChangeLang = (lang: UiLang) => {
    setUiLang(lang);
    if (profile) {
      saveStudentProfile(profile, lang).catch(() => {
        // Non-blocking language preference sync
      });
    }
  };

  const handleNavigate = (page: PageId) => {
    if (page === 'admin-dashboard' && account?.role !== 'ADMIN') {
      navigateToPage('dashboard', undefined, { replace: true });
      return;
    }
    navigateToPage(page);
  };

  const handleOpenExam = (paperId: string, mode: 'split' | 'pdf' | 'ai' = 'split') => {
    setSelectedPaperId(paperId);
    setViewerInitialMode(mode);
    navigateToPage('pdf-viewer', paperId);
  };

  const handleToggleMastered = (paperId: string) => {
    setMasteredPaperIds((prev) =>
      prev.includes(paperId) ? prev.filter((id) => id !== paperId) : [...prev, paperId]
    );
  };

  const handleCreateTutorSession = (initialPrompt?: string, subject = 'Maths (رياضيات)') => {
    if (initialPrompt) {
      const req = { prompt: initialPrompt, subject };
      savePendingTutorRequest(req);
      setPendingTutorRequest(req);
    }
    navigateToPage('ai-tutor');
  };

  const handleConsumePendingRequest = () => {
    clearPendingTutorRequest();
    setPendingTutorRequest(null);
  };

  const handleSaveProfileToDb = async (updated: StudentProfile) => {
    await saveStudentProfile(updated, uiLang);
    showToast(
      uiLang === 'ar'
        ? 'تم حفظ ملفك الشخصي في قاعدة البيانات بنجاح.'
        : uiLang === 'fr'
          ? 'Profil enregistré avec succès.'
          : 'Profile saved successfully.'
    );
  };

  const handleLogout = async () => {
    clearActiveSimConfig();
    clearPendingTutorRequest();
    setPendingTutorRequest(null);
    setActiveSimConfig(null);
    await logout();
    navigateTo('/', { replace: true });
  };

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="min-h-screen bg-background text-on-surface flex flex-col items-center justify-center gap-3"
      >
        <Loader2 className="w-7 h-7 animate-spin text-primary" aria-hidden="true" />
        <p className="text-sm font-medium text-on-surface-variant">
          {uiLang === 'ar'
            ? 'جاري تحميل فضاء فهمني...'
            : uiLang === 'fr'
              ? 'Chargement de l’espace FAHAMNI...'
              : 'Loading FAHAMNI workspace...'}
        </p>
      </div>
    );
  }

  if (!account || !profile) {
    return (
      <>
        <SkipToContent uiLang={uiLang} />
        <AuthGateView
          uiLang={uiLang}
          onChangeLang={setUiLang}
          onSignIn={signInWithGoogle}
          authError={authError}
        />
      </>
    );
  }

  if (!account.studentProfile?.onboardingCompleted) {
    return (
      <>
        <SkipToContent uiLang={uiLang} />
        <OnboardingView
          account={account}
          uiLang={uiLang}
          onChangeLang={setUiLang}
          onComplete={completeOnboarding}
          onLogout={handleLogout}
        />
      </>
    );
  }

  const activePageKey = currentRoute.pageId === 'not-found' ? 'dashboard' : currentRoute.pageId;

  return (
    <div className="min-h-screen bg-background text-on-surface">
      <SkipToContent uiLang={uiLang} />
      <Sidebar
        activePage={activePageKey}
        uiLang={uiLang}
        onChangeLang={handleChangeLang}
        onNavigate={handleNavigate}
        onOpenUpgrade={() => setUpgradeModalOpen(true)}
        onLogout={handleLogout}
        profile={profile}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="lg:ps-72">
        <TopBar
          uiLang={uiLang}
          onChangeLang={handleChangeLang}
          onNavigate={handleNavigate}
          onSelectPaper={(id) => handleOpenExam(id, 'split')}
          onAskAi={() => handleNavigate('ai-tutor')}
          onToggleMobileMenu={() => setMobileMenuOpen((o) => !o)}
          profile={profile}
        />

        <main
          id="main-content"
          ref={mainRef}
          tabIndex={-1}
          className="w-full pt-16 bg-background min-h-screen focus:outline-none"
        >
          {statusToast && (
            <div
              role="status"
              aria-live="polite"
              className="fixed bottom-6 end-6 z-50 bg-secondary text-on-secondary px-4 py-3 rounded-xl shadow-lg text-xs font-bold flex items-center gap-2 animate-toast-enter"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{statusToast}</span>
            </div>
          )}

          <ViewErrorBoundary uiLang={uiLang} viewName={currentRoute.pageId}>
            {currentRoute.pageId === 'dashboard' && (
              <DashboardView
                profile={profile}
                uiLang={uiLang}
                onNavigate={handleNavigate}
                onOpenExam={handleOpenExam}
                onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
                onStartSimulator={() => {
                  setSimulatorInitialSubject('Mathématiques');
                  setSimulatorModalOpen(true);
                }}
                onGoalUpdated={refreshAccount}
              />
            )}

            {currentRoute.pageId === 'not-found' && (
              <div className="p-8 max-w-xl mx-auto mt-12 bg-surface-container-lowest rounded-2xl border border-outline-variant/30 text-center space-y-4">
                <AlertTriangle className="w-10 h-10 text-error mx-auto" aria-hidden="true" />
                <h1 className="font-display-heading text-xl font-bold text-on-surface">
                  {uiLang === 'ar'
                    ? 'الصفحة غير موجودة (404)'
                    : uiLang === 'fr'
                      ? 'Page introuvable (404)'
                      : 'Page Not Found (404)'}
                </h1>
                <p className="text-xs text-on-surface-variant leading-relaxed">
                  {uiLang === 'ar'
                    ? 'العنوان الذي طلتبته غير موجود أو تم نقله. يرجى العودة إلى الصفحة الرئيسية.'
                    : uiLang === 'fr'
                      ? 'L’adresse demandée n’existe pas ou a été déplacée. Revenez au tableau de bord.'
                      : 'The requested address does not exist or has been moved. Return to the dashboard.'}
                </p>
                <button
                  type="button"
                  onClick={() => navigateToPage('dashboard')}
                  aria-label={uiLang === 'ar' ? 'العودة للرئيسية' : uiLang === 'fr' ? 'Retour au tableau de bord' : 'Return to Dashboard'}
                  className="px-5 py-2.5 rounded-xl bg-primary-container text-on-primary text-xs font-bold shadow-xs hover:bg-primary transition-colors cursor-pointer"
                >
                  {uiLang === 'ar'
                    ? 'العودة إلى لوحة التحكم'
                    : uiLang === 'fr'
                      ? 'Retour au tableau de bord'
                      : 'Return to Dashboard'}
                </button>
              </div>
            )}

            <Suspense
              fallback={
                <div
                  role="status"
                  aria-live="polite"
                  className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-on-surface-variant"
                >
                  <Loader2 className="w-6 h-6 animate-spin text-primary" aria-hidden="true" />
                  <p className="text-xs font-medium">
                    {uiLang === 'ar'
                      ? 'جاري تحميل القسم...'
                      : uiLang === 'fr'
                        ? 'Chargement du module...'
                        : 'Loading view...'}
                  </p>
                </div>
              }
            >
              {currentRoute.pageId === 'ai-tutor' && (
                <AITutorView
                  uiLang={uiLang}
                  profile={profile}
                  pendingRequest={pendingTutorRequest}
                  onConsumePendingRequest={handleConsumePendingRequest}
                  onOpenExamArchive={() => handleNavigate('exam-archive')}
                  onOpenUpgrade={() => setUpgradeModalOpen(true)}
                />
              )}

              {currentRoute.pageId === 'exam-archive' && (
                <ExamArchiveView
                  onOpenExam={handleOpenExam}
                  masteredPaperIds={masteredPaperIds}
                  uiLang={uiLang}
                />
              )}

              {currentRoute.pageId === 'pdf-viewer' && (
                <SideBySideViewerView
                  uiLang={uiLang}
                  paperId={selectedPaperId}
                  initialMode={viewerInitialMode}
                  isMastered={masteredPaperIds.includes(selectedPaperId)}
                  isAdmin={account.role === 'ADMIN'}
                  onToggleMastered={handleToggleMastered}
                  onBackToArchive={() => handleNavigate('exam-archive')}
                  onSelectRelatedExam={(slug) => handleOpenExam(slug, 'split')}
                  onOpenSimulatorForSubject={(subj) => {
                    setSimulatorInitialSubject(subj);
                    setSimulatorModalOpen(true);
                  }}
                />
              )}

              {currentRoute.pageId === 'practice-center' && (
                <PracticeCenterView
                  uiLang={uiLang}
                  onLaunchSimulatorModal={() => {
                    setSimulatorInitialSubject('Mathématiques');
                    setSimulatorModalOpen(true);
                  }}
                  onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
                />
              )}

              {currentRoute.pageId === 'active-exam' && (
                activeSimConfig ? (
                  <ActiveExamSessionView
                    uiLang={uiLang}
                    config={activeSimConfig}
                    profile={profile}
                    onExitSession={() => {
                      clearActiveSimConfig();
                      setActiveSimConfig(null);
                      handleNavigate('practice-center');
                    }}
                  />
                ) : (
                  <div className="p-8 max-w-xl mx-auto mt-10 bg-surface-container-lowest rounded-2xl border border-outline-variant/30 text-center space-y-4">
                    <h1 className="font-display-heading text-lg font-bold text-on-surface">
                      {uiLang === 'ar'
                        ? 'لم يتم اختيار موضوع المحاكاة بعد'
                        : uiLang === 'fr'
                          ? 'Aucune session d’examen active'
                          : 'No active exam simulation selected'}
                    </h1>
                    <p className="text-xs text-on-surface-variant">
                      {uiLang === 'ar'
                        ? 'يرجى تهيئة جلسة محاكاة جديدة أو العودة إلى مركز التمارين.'
                        : uiLang === 'fr'
                          ? 'Configurez une nouvelle simulation Wilaya ou revenez au centre d’exercices.'
                          : 'Configure a new Wilaya simulation or return to the practice center.'}
                    </p>
                    <div className="flex items-center justify-center gap-3">
                      <button
                        type="button"
                        onClick={() => setSimulatorModalOpen(true)}
                        className="px-4 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-bold cursor-pointer"
                      >
                        {uiLang === 'ar' ? 'إطلاق محاكاة' : uiLang === 'fr' ? 'Lancer le Simulateur' : 'Launch Simulator'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleNavigate('practice-center')}
                        className="px-4 py-2 rounded-xl bg-surface-container text-on-surface text-xs font-bold cursor-pointer"
                      >
                        {uiLang === 'ar' ? 'مركز التمارين' : uiLang === 'fr' ? 'Centre d’exercices' : 'Practice Center'}
                      </button>
                    </div>
                  </div>
                )
              )}

              {currentRoute.pageId === 'my-learning' && (
                <LearningRoadmapView
                  uiLang={uiLang}
                  onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
                  onNavigate={handleNavigate}
                  onGoalsUpdated={refreshAccount}
                />
              )}

              {currentRoute.pageId === 'my-progress' && (
                <ProgressAnalyticsView
                  uiLang={uiLang}
                  onNavigateToPractice={() => handleNavigate('practice-center')}
                />
              )}

              {currentRoute.pageId === 'achievements' && (
                <AchievementsView uiLang={uiLang} onNavigate={handleNavigate} />
              )}

              {currentRoute.pageId === 'profile-settings' && (
                <ProfileSettingsView
                  uiLang={uiLang}
                  profile={profile}
                  onSaveProfile={handleSaveProfileToDb}
                  onOpenRechargeModal={() => setUpgradeModalOpen(true)}
                  onLogout={handleLogout}
                />
              )}

              {currentRoute.pageId === 'admin-dashboard' && account.role === 'ADMIN' && (
                <AdminDashboardView uiLang={uiLang} />
              )}
            </Suspense>
          </ViewErrorBoundary>
        </main>
      </div>

      <Suspense fallback={null}>
        {simulatorModalOpen && (
          <WilayaSimulatorModal
            uiLang={uiLang}
            open={simulatorModalOpen}
            initialSubject={simulatorInitialSubject}
            onClose={() => setSimulatorModalOpen(false)}
            onStartExam={(cfg) => {
              setActiveSimConfig(cfg);
              saveActiveSimConfig(cfg);
              setSimulatorModalOpen(false);
              navigateToPage('active-exam');
            }}
          />
        )}

        {upgradeModalOpen && (
          <SubscriptionModal
            open={upgradeModalOpen}
            uiLang={uiLang}
            onClose={() => setUpgradeModalOpen(false)}
            onSubscriptionUpdated={refreshAccount}
          />
        )}
      </Suspense>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <FahamniWorkspace />
    </AuthProvider>
  );
}
