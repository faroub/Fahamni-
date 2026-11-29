import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { AuthProvider, accountToStudentProfile, useAuth } from './context/AuthContext';
import { AuthGateView } from './components/AuthGateView';
import { OnboardingView } from './components/OnboardingView';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { SubscriptionModal } from './components/SubscriptionModal';
import { DashboardView } from './views/DashboardView';
import { AITutorView, PendingTutorRequest } from './views/AITutorView';
import { ExamArchiveView } from './views/ExamArchiveView';
import { SideBySideViewerView } from './views/SideBySideViewerView';
import { PracticeCenterView } from './views/PracticeCenterView';
import { WilayaSimulatorModal } from './views/WilayaSimulatorModal';
import { ActiveExamSessionView } from './views/ActiveExamSessionView';
import { LearningRoadmapView } from './views/LearningRoadmapView';
import { ProgressAnalyticsView } from './views/ProgressAnalyticsView';
import { AchievementsView } from './views/AchievementsView';
import { ProfileSettingsView } from './views/ProfileSettingsView';
import { AdminDashboardView } from './views/AdminDashboardView';
import { EXAM_ARCHIVE_PAPERS } from './data/curriculumData';
import {
  PageId,
  SimulationConfig,
  StudentProfile,
  UiLang,
} from './types';

function FahamniWorkspace() {
  const {
    account,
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
  const [masteredPaperIds, setMasteredPaperIds] = useState<string[]>(['bac-2024-math-se']);

  const [simulatorModalOpen, setSimulatorModalOpen] = useState(false);
  const [simulatorInitialSubject, setSimulatorInitialSubject] = useState('Mathématiques');
  const [activeSimConfig, setActiveSimConfig] = useState<SimulationConfig | null>(null);

  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  useEffect(() => {
    if (account?.preferredLang) {
      setUiLang(account.preferredLang);
    }
  }, [account?.preferredLang]);

  useEffect(() => {
    document.documentElement.dir = uiLang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  const profile: StudentProfile | null = useMemo(
    () => (account ? accountToStudentProfile(account) : null),
    [account]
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
          {uiLang === 'ar' ? 'جاري تحميل فضاء فهمني...' : 'Loading FAHAMNI workspace...'}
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
    setStatusToast(
      uiLang === 'ar'
        ? 'تم حفظ ملفك الشخصي في قاعدة البيانات بنجاح.'
        : 'Profile saved to PostgreSQL successfully.'
    );
    setTimeout(() => setStatusToast(null), 3500);
  };

  return (
    <div className="min-h-screen bg-background text-on-surface">
      <Sidebar
        activePage={activePage}
        uiLang={uiLang}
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
          onSelectPaper={(id) => setSelectedPaperId(id)}
          onAskAi={() => handleNavigate('ai-tutor')}
          onToggleMobileMenu={() => setMobileMenuOpen((o) => !o)}
          profile={profile}
        />

        <main className="w-full pt-16 bg-background min-h-screen">
          {statusToast && (
            <div className="fixed bottom-6 end-6 z-50 bg-secondary text-on-secondary px-4 py-3 rounded-xl shadow-lg text-xs font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              <span>{statusToast}</span>
            </div>
          )}

          {activePage === 'dashboard' && (
            <DashboardView
              profile={profile}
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

          {activePage === 'active-exam' && activeSimConfig && (
            <ActiveExamSessionView
              config={activeSimConfig}
              onExitSession={() => handleNavigate('practice-center')}
            />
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
            />
          )}

          {activePage === 'admin-dashboard' && account.role === 'ADMIN' && (
            <AdminDashboardView />
          )}
        </main>
      </div>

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

      <SubscriptionModal
        open={upgradeModalOpen}
        onClose={() => setUpgradeModalOpen(false)}
        onSubscriptionUpdated={refreshAccount}
      />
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
