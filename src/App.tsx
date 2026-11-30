import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { AuthProvider, accountToStudentProfile, useAuth } from './context/AuthContext';
import { AuthGateView } from './components/AuthGateView';
import { OnboardingView } from './components/OnboardingView';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { DashboardView } from './views/DashboardView';
import type { PendingTutorRequest } from './views/AITutorView';
import { EXAM_ARCHIVE_PAPERS } from './data/curriculumData';
import { apiFetch, parseApiJson } from './lib/api';
import { subscribeStudyProgressUpdated } from './lib/studyProgressEvents';
import {
  PageId,
  SimulationConfig,
  StudentProfile,
  UiLang,
} from './types';

const AITutorView = lazy(() =>
  import('./views/AITutorView').then((m) => ({ default: m.AITutorView }))
);
const ExamArchiveView = lazy(() =>
  import('./views/ExamArchiveView').then((m) => ({ default: m.ExamArchiveView }))
);
const SideBySideViewerView = lazy(() =>
  import('./views/SideBySideViewerView').then((m) => ({ default: m.SideBySideViewerView }))
);
const PracticeCenterView = lazy(() =>
  import('./views/PracticeCenterView').then((m) => ({ default: m.PracticeCenterView }))
);
const WilayaSimulatorModal = lazy(() =>
  import('./views/WilayaSimulatorModal').then((m) => ({ default: m.WilayaSimulatorModal }))
);
const ActiveExamSessionView = lazy(() =>
  import('./views/ActiveExamSessionView').then((m) => ({ default: m.ActiveExamSessionView }))
);
const LearningRoadmapView = lazy(() =>
  import('./views/LearningRoadmapView').then((m) => ({ default: m.LearningRoadmapView }))
);
const ProgressAnalyticsView = lazy(() =>
  import('./views/ProgressAnalyticsView').then((m) => ({ default: m.ProgressAnalyticsView }))
);
const AchievementsView = lazy(() =>
  import('./views/AchievementsView').then((m) => ({ default: m.AchievementsView }))
);
const ProfileSettingsView = lazy(() =>
  import('./views/ProfileSettingsView').then((m) => ({ default: m.ProfileSettingsView }))
);
const AdminDashboardView = lazy(() =>
  import('./views/AdminDashboardView').then((m) => ({ default: m.AdminDashboardView }))
);
const SubscriptionModal = lazy(() =>
  import('./components/SubscriptionModal').then((m) => ({ default: m.SubscriptionModal }))
);

function FahamniWorkspace() {
  const {
    account,
    aiUsage,
    loading,
    authError,
    signInWithGoogle,
    logout,
    refreshAccount,
    completeOnboarding,
    saveStudentProfile,
  } = useAuth();

  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [uiLang, setUiLang] = useState<UiLang>('ar');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [pendingTutorRequest, setPendingTutorRequest] = useState<PendingTutorRequest | null>(null);

  const [selectedPaperId, setSelectedPaperId] = useState<string>(EXAM_ARCHIVE_PAPERS[0].id);
  const [viewerInitialMode, setViewerInitialMode] = useState<'split' | 'pdf' | 'ai'>('split');
  const [masteredPaperIds, setMasteredPaperIds] = useState<string[]>([]);

  const [simulatorModalOpen, setSimulatorModalOpen] = useState(false);
  const [simulatorInitialSubject, setSimulatorInitialSubject] = useState('Mathématiques');
  const [activeSimConfig, setActiveSimConfig] = useState<SimulationConfig | null>(null);

  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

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
    if (account?.preferredLang) {
      setUiLang(account.preferredLang);
    }
  }, [account?.preferredLang]);

  useEffect(() => {
    document.documentElement.dir = uiLang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = uiLang;
  }, [uiLang]);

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
      setActivePage('dashboard');
      return;
    }
    setActivePage(page);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background text-on-surface flex flex-col items-center justify-center gap-3">
        <Loader2 className="w-7 h-7 animate-spin text-primary" />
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
      <AuthGateView
        uiLang={uiLang}
        onChangeLang={setUiLang}
        onSignIn={signInWithGoogle}
        authError={authError}
      />
    );
  }

  if (!account.studentProfile.onboardingCompleted) {
    return (
      <OnboardingView
        account={account}
        uiLang={uiLang}
        onChangeLang={setUiLang}
        onComplete={completeOnboarding}
        onLogout={logout}
      />
    );
  }

  const handleOpenExam = (paperId: string, mode: 'split' | 'pdf' | 'ai' = 'split') => {
    setSelectedPaperId(paperId);
    setViewerInitialMode(mode);
    setActivePage('pdf-viewer');
  };

  const handleToggleMastered = (paperId: string) => {
    setMasteredPaperIds((prev) =>
      prev.includes(paperId) ? prev.filter((id) => id !== paperId) : [...prev, paperId]
    );
  };

  const handleCreateTutorSession = (initialPrompt?: string, subject = 'Maths (رياضيات)') => {
    if (initialPrompt) {
      setPendingTutorRequest({ prompt: initialPrompt, subject });
    }
    setActivePage('ai-tutor');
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

  return (
    <div className="min-h-screen bg-background text-on-surface">
      <Sidebar
        activePage={activePage}
        uiLang={uiLang}
        onChangeLang={handleChangeLang}
        onNavigate={handleNavigate}
        onOpenUpgrade={() => setUpgradeModalOpen(true)}
        onLogout={logout}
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

        <main className="w-full pt-16 bg-background min-h-screen">
          {statusToast && (
            <div
              role="status"
              aria-live="polite"
              className="fixed bottom-6 end-6 z-50 bg-secondary text-on-secondary px-4 py-3 rounded-xl shadow-lg text-xs font-bold flex items-center gap-2 animate-toast-enter"
            >
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusToast}</span>
            </div>
          )}

          {activePage === 'dashboard' && (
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

          <Suspense
            fallback={
              <div
                role="status"
                aria-live="polite"
                className="min-h-[60vh] flex flex-col items-center justify-center gap-3 text-on-surface-variant"
              >
                <Loader2 className="w-6 h-6 animate-spin text-primary" />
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
            {activePage === 'ai-tutor' && (
              <AITutorView
                profile={profile}
                pendingRequest={pendingTutorRequest}
                onConsumePendingRequest={() => setPendingTutorRequest(null)}
                onOpenExamArchive={() => handleNavigate('exam-archive')}
                onOpenUpgrade={() => setUpgradeModalOpen(true)}
              />
            )}

            {activePage === 'exam-archive' && (
              <ExamArchiveView
                onOpenExam={handleOpenExam}
                masteredPaperIds={masteredPaperIds}
              />
            )}

            {activePage === 'pdf-viewer' && (
              <SideBySideViewerView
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

            {activePage === 'practice-center' && (
              <PracticeCenterView
                onLaunchSimulatorModal={() => {
                  setSimulatorInitialSubject('Mathématiques');
                  setSimulatorModalOpen(true);
                }}
                onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
              />
            )}

            {activePage === 'active-exam' && (
              activeSimConfig ? (
                <ActiveExamSessionView
                  config={activeSimConfig}
                  profile={profile}
                  onExitSession={() => handleNavigate('practice-center')}
                />
              ) : (
                <div className="p-8 max-w-xl mx-auto mt-10 bg-surface-container-lowest rounded-2xl border border-outline-variant/30 text-center space-y-4">
                  <h2 className="font-display-heading text-lg font-bold text-on-surface">
                    {uiLang === 'ar'
                      ? 'لم يتم اختيار موضوع المحاكاة بعد'
                      : uiLang === 'fr'
                        ? 'Aucune session d’examen active'
                        : 'No active exam simulation selected'}
                  </h2>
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

            {activePage === 'my-learning' && (
              <LearningRoadmapView
                onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
                onNavigate={handleNavigate}
                onGoalsUpdated={refreshAccount}
              />
            )}

            {activePage === 'my-progress' && (
              <ProgressAnalyticsView onNavigateToPractice={() => handleNavigate('practice-center')} />
            )}

            {activePage === 'achievements' && (
              <AchievementsView onNavigate={handleNavigate} />
            )}

            {activePage === 'profile-settings' && (
              <ProfileSettingsView
                profile={profile}
                onSaveProfile={handleSaveProfileToDb}
                onOpenRechargeModal={() => setUpgradeModalOpen(true)}
                onLogout={logout}
              />
            )}

            {activePage === 'admin-dashboard' && account.role === 'ADMIN' && (
              <AdminDashboardView />
            )}
          </Suspense>
        </main>
      </div>

      <Suspense fallback={null}>
        {simulatorModalOpen && (
          <WilayaSimulatorModal
            open={simulatorModalOpen}
            initialSubject={simulatorInitialSubject}
            onClose={() => setSimulatorModalOpen(false)}
            onStartExam={(cfg) => {
              setActiveSimConfig(cfg);
              setSimulatorModalOpen(false);
              setActivePage('active-exam');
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
