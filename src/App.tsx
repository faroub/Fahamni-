import React, { useEffect, useState } from 'react';
import { CreditCard, CheckCircle2, X, Zap } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { DashboardView } from './views/DashboardView';
import { AITutorView } from './views/AITutorView';
import { ExamArchiveView } from './views/ExamArchiveView';
import { SideBySideViewerView } from './views/SideBySideViewerView';
import { PracticeCenterView } from './views/PracticeCenterView';
import { WilayaSimulatorModal } from './views/WilayaSimulatorModal';
import { ActiveExamSessionView } from './views/ActiveExamSessionView';
import { LearningRoadmapView } from './views/LearningRoadmapView';
import { ProgressAnalyticsView } from './views/ProgressAnalyticsView';
import { ProfileSettingsView } from './views/ProfileSettingsView';
import {
  DEFAULT_STUDENT_PROFILE,
  EXAM_ARCHIVE_PAPERS,
  INITIAL_TUTOR_SESSIONS,
} from './data/curriculumData';
import {
  PageId,
  SimulationConfig,
  StudentProfile,
  TutorSession,
  UiLang,
} from './types';

export default function App() {
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [uiLang, setUiLang] = useState<UiLang>('ar');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [profile, setProfile] = useState<StudentProfile>(() => {
    try {
      const saved = localStorage.getItem('fahamni_profile_v1');
      return saved ? (JSON.parse(saved) as StudentProfile) : DEFAULT_STUDENT_PROFILE;
    } catch {
      return DEFAULT_STUDENT_PROFILE;
    }
  });

  const [tutorSessions, setTutorSessions] = useState<TutorSession[]>(INITIAL_TUTOR_SESSIONS);
  const [activeSessionId, setActiveSessionId] = useState<string>(INITIAL_TUTOR_SESSIONS[0].id);

  const [selectedPaperId, setSelectedPaperId] = useState<string>(EXAM_ARCHIVE_PAPERS[0].id);
  const [viewerInitialMode, setViewerInitialMode] = useState<'split' | 'pdf' | 'ai'>('split');
  const [masteredPaperIds, setMasteredPaperIds] = useState<string[]>(['bac-2024-math-se']);

  const [simulatorModalOpen, setSimulatorModalOpen] = useState(false);
  const [simulatorInitialSubject, setSimulatorInitialSubject] = useState('Mathématiques');
  const [activeSimConfig, setActiveSimConfig] = useState<SimulationConfig | null>(null);

  const [upgradeModalOpen, setUpgradeModalOpen] = useState(false);
  const [rechargeDoneToast, setRechargeDoneToast] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('fahamni_profile_v1', JSON.stringify(profile));
    } catch {
      // Ignore storage quota errors
    }
  }, [profile]);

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
    const newId = `sess-${Date.now()}`;
    const newSession: TutorSession = {
      id: newId,
      subjectTag: subject,
      subjectFilter: subject,
      dateLabel: 'Maintenant',
      title: initialPrompt ? initialPrompt.slice(0, 56) : `Nouvelle Session IA • ${subject}`,
      preview: initialPrompt ?? 'Session interactive FAHAMNI prête...',
      dialect: uiLang,
      tone: 'direct',
      messages: initialPrompt
        ? [
            {
              id: `u-${Date.now()}`,
              role: 'user',
              timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
              dir: /[\u0600-\u06FF]/.test(initialPrompt) ? 'rtl' : 'ltr',
              text: initialPrompt,
            },
          ]
        : [
            {
              id: `a-welcome-${Date.now()}`,
              role: 'assistant',
              timestamp: new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }),
              latencyLabel: 'Core v4.2 Prêt',
              text: 'مرحباً أمين! اطرح سؤالك في الرياضيات، الفيزياء أو العلوم الطبيعية، أو ارفع صورة لتمرين البكالوريا وسأشرحه لك خطوة بخطوة.',
            },
          ],
    };

    setTutorSessions((prev) => [newSession, ...prev]);
    setActiveSessionId(newId);
    setActivePage('ai-tutor');
  };

  const handleUpdateSession = (updated: TutorSession) => {
    setTutorSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
  };

  const handleRechargeCredits = (amount: number) => {
    setProfile((prev) => ({ ...prev, creditsDzd: prev.creditsDzd + amount }));
    setUpgradeModalOpen(false);
    setRechargeDoneToast(`+${amount.toLocaleString('en-US')} DZD ajoutés via Edahabia avec succès.`);
    setTimeout(() => setRechargeDoneToast(null), 3500);
  };

  return (
    <div className="min-h-screen bg-background text-on-surface">
      <Sidebar
        activePage={activePage}
        onNavigate={(page) => setActivePage(page)}
        onOpenUpgrade={() => setUpgradeModalOpen(true)}
        profile={profile}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="lg:pl-72">
        <TopBar
          uiLang={uiLang}
          onChangeLang={setUiLang}
          onNavigate={setActivePage}
          onSelectPaper={(id) => setSelectedPaperId(id)}
          onAskAi={() => setActivePage('ai-tutor')}
          onToggleMobileMenu={() => setMobileMenuOpen((o) => !o)}
          profile={profile}
        />

        <main className="w-full pt-16 bg-background min-h-screen">
          {rechargeDoneToast && (
            <div className="fixed bottom-6 right-6 z-50 bg-secondary text-on-secondary px-4 py-3 rounded-xl shadow-lg text-xs font-bold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4" />
              <span>{rechargeDoneToast}</span>
            </div>
          )}

          {activePage === 'dashboard' && (
            <DashboardView
              profile={profile}
              onNavigate={setActivePage}
              onOpenExam={handleOpenExam}
              onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
              onOpenUpgrade={() => setUpgradeModalOpen(true)}
              onStartSimulator={() => {
                setSimulatorInitialSubject('Mathématiques');
                setSimulatorModalOpen(true);
              }}
            />
          )}

          {activePage === 'ai-tutor' && (
            <AITutorView
              sessions={tutorSessions}
              activeSessionId={activeSessionId}
              onSelectSession={setActiveSessionId}
              onCreateSession={handleCreateTutorSession}
              onUpdateSession={handleUpdateSession}
              onOpenExamArchive={() => setActivePage('exam-archive')}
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
              onToggleMastered={handleToggleMastered}
              onBackToArchive={() => setActivePage('exam-archive')}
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
              onExitSession={() => setActivePage('practice-center')}
            />
          )}

          {activePage === 'my-learning' && (
            <LearningRoadmapView
              onAskTutorTopic={(prompt, subj) => handleCreateTutorSession(prompt, subj)}
              onNavigate={setActivePage}
            />
          )}

          {activePage === 'my-progress' && (
            <ProgressAnalyticsView onNavigateToPractice={() => setActivePage('practice-center')} />
          )}

          {activePage === 'profile-settings' && (
            <ProfileSettingsView
              profile={profile}
              onSaveProfile={setProfile}
              onOpenRechargeModal={() => setUpgradeModalOpen(true)}
            />
          )}
        </main>
      </div>

      {/* Wilaya BAC Blanc Simulator Configuration Modal */}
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

      {/* Upgrade / Edahabia Credits Recharge Modal */}
      {upgradeModalOpen && (
        <div className="fixed inset-0 bg-on-surface/45 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-surface-container-lowest rounded-3xl p-6 sm:p-8 max-w-md w-full shadow-2xl flex flex-col gap-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-primary-container text-on-primary flex items-center justify-center">
                  <Zap className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-on-surface">FAHAMNI Pro &amp; Crédits DZD</h2>
                  <p className="text-xs text-on-surface-variant">Paiement Edahabia / CIB sécurisé</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setUpgradeModalOpen(false)}
                className="p-1.5 rounded-lg hover:bg-surface-container cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-surface-container-low flex items-center justify-between">
              <div>
                <span className="text-xs text-on-surface-variant block">Solde Actuel</span>
                <span className="font-code-formula text-xl font-extrabold text-secondary">
                  {profile.creditsDzd.toLocaleString('en-US')} DZD
                </span>
              </div>
              <span className="px-3 py-1 rounded-full bg-primary-fixed text-primary text-xs font-bold">
                PRO BAC 2025
              </span>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              {[500, 1500, 3500].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => handleRechargeCredits(amt)}
                  className="p-3 rounded-xl bg-surface-container-low hover:bg-primary-fixed text-center transition-all cursor-pointer group"
                >
                  <CreditCard className="w-4 h-4 text-primary mx-auto mb-1" />
                  <span className="font-code-formula text-xs font-bold text-on-surface group-hover:text-primary block">
                    +{amt} DZD
                  </span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setUpgradeModalOpen(false)}
              className="w-full py-2.5 rounded-xl bg-surface-container-low text-xs font-semibold text-on-surface hover:bg-surface-container cursor-pointer"
            >
              Fermer
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
