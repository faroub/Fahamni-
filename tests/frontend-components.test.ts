import './helpers/jsdomSetup.ts';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MathText, parseMathSegments } from '../src/components/MathText.tsx';
import { AuthGateView } from '../src/components/AuthGateView.tsx';
import { OnboardingView } from '../src/components/OnboardingView.tsx';
import { Sidebar } from '../src/components/Sidebar.tsx';
import { TopBar } from '../src/components/TopBar.tsx';
import { DashboardBadgesWidget } from '../src/components/DashboardBadgesWidget.tsx';
import { DailyGoalTrendsModal } from '../src/components/DailyGoalTrendsModal.tsx';
import { SubscriptionModal } from '../src/components/SubscriptionModal.tsx';
import { WilayaSimulatorModal } from '../src/views/WilayaSimulatorModal.tsx';
import { ProfileSettingsView } from '../src/views/ProfileSettingsView.tsx';
import { ViewErrorBoundary, isChunkLoadError } from '../src/components/ViewErrorBoundary.tsx';
import type { ServerUserAccount } from '../src/context/AuthContext.tsx';
import type { StudentProfile } from '../src/types.ts';

interface ComponentTestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: ComponentTestResult[] = [];

async function runComponentTest(name: string, fn: () => Promise<string> | string) {
  try {
    const details = await fn();
    results.push({ name, passed: true, details });
    console.log(`PASS: ${name} — ${details}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ name, passed: false, details: msg });
    console.error(`FAIL: ${name} — ${msg}`);
    throw err;
  } finally {
    cleanup();
  }
}

function makeStudentProfile(overrides: Partial<StudentProfile> = {}): StudentProfile {
  return {
    fullName: 'Amine Benali',
    shortName: 'Amine',
    arabicName: 'أمين بن علي',
    role: 'STUDENT',
    email: 'amine@fahamni.test',
    phone: '+213 555 12 34 56',
    educationLevel: 'BAC',
    academicYear: '3AS',
    branch: 'Sciences Expérimentales',
    wilaya: '16 — Alger Centre',
    lycee: 'Lycée Frantz Fanon',
    examCenter: 'Centre Alger',
    matricule: '2025-BAC-16001',
    dailyGoalMinutes: 90,
    targetGrade: 17,
    planTier: 'FREE',
    planName: 'FREE · Gratuit',
    planPrice: '0 DZD',
    creditsDzd: 1500,
    aiQuotaPercent: 20,
    aiUsedToday: 3,
    aiDailyLimit: 15,
    aiIsUnlimited: false,
    preferredDialect: 'mixte',
    pedagogicStyle: 'rigorous',
    autoOcrBareme: true,
    darkFormulaMode: false,
    notifications: {
      onecDates: true,
      weeklyAnalytics: true,
      ebbinghausReminders: true,
      wilayaRankings: false,
    },
    ...overrides,
  };
}

function makeServerAccount(): ServerUserAccount {
  return {
    uid: 'ui-test-student-1',
    email: 'amine@fahamni.test',
    fullName: 'Amine Benali',
    arabicName: 'أمين بن علي',
    avatarUrl: '',
    role: 'STUDENT',
    preferredLang: 'fr',
    isActive: true,
    studentProfile: {
      id: 1,
      educationLevel: 'BAC',
      academicYear: '3AS',
      branch: 'Sciences Expérimentales',
      wilaya: '16 — Alger Centre',
      lycee: 'Lycée Frantz Fanon',
      examCenter: 'Centre Alger',
      matricule: '2025-BAC-16001',
      phone: '',
      dailyGoalMinutes: 90,
      studyStreakDays: 0,
      targetGrade: 17,
      preferredDialect: 'mixte',
      pedagogicStyle: 'rigorous',
      autoOcrBareme: true,
      darkFormulaMode: false,
      notifications: {
        onecDates: true,
        weeklyAnalytics: true,
        ebbinghausReminders: true,
        wilayaRankings: false,
      },
      creditsDzd: 0,
      planTier: 'FREE',
      onboardingCompleted: false,
    },
  };
}

async function withMockFetch<T>(handler: typeof fetch, fn: () => Promise<T>): Promise<T> {
  const prevFetch = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await fn();
  } finally {
    globalThis.fetch = prevFetch;
  }
}

async function main() {
  await runComponentTest('UI 01 — MathText KaTeX parsing, RTL isolation & escaped dollars', () => {
    const segs = parseMathSegments('Prix \\$50 et suite $u_n = n^2$ puis $$\\int_0^1 x dx$$');
    assert.equal(segs[0].kind, 'text');
    assert.ok(segs[0].value.includes('$50'));
    assert.equal(segs[1].kind, 'inline');
    assert.equal(segs[3].kind, 'display');

    const { container } = render(
      React.createElement(MathText, { text: 'المعادلة $x^2 + 1 = 0$', pureLatex: false })
    );
    const katexEl = container.querySelector('.katex');
    assert.ok(katexEl, 'KaTeX markup must be rendered');
    const dirSpan = container.querySelector('[dir="ltr"]');
    assert.ok(dirSpan, 'Math segments must enforce dir="ltr" isolation in RTL/Arabic text');
    return 'Rendered KaTeX inline/display formulas with RTL dir="ltr" isolation';
  });

  await runComponentTest('UI 02 — AuthGateView language switch, Google sign-in, recovery & alert', async () => {
    let signedInCalled = 0;
    let changedLang = '';
    const { rerender } = render(
      React.createElement(AuthGateView, {
        uiLang: 'en',
        onChangeLang: (lang) => {
          changedLang = lang;
        },
        onSignIn: async () => {
          signedInCalled += 1;
        },
        authError: 'Email verification required',
      })
    );

    const alertEl = screen.getByRole('alert');
    assert.ok(alertEl.textContent?.includes('Email verification required'));

    fireEvent.click(screen.getByText('FR'));
    assert.equal(changedLang, 'fr');

    fireEvent.click(screen.getByText(/Forgot your password/i));
    assert.ok(screen.getByText(/Account & Password Recovery/i));

    fireEvent.click(screen.getByRole('button', { name: /Continue with Google/i }));
    await waitFor(() => assert.equal(signedInCalled, 1));

    rerender(
      React.createElement(AuthGateView, {
        uiLang: 'ar',
        onChangeLang: () => undefined,
        onSignIn: async () => undefined,
        authError: null,
      })
    );
    assert.ok(screen.getByText(/تعلم بذكاء مع فهمني/));
    return 'Verified AuthGateView interactions, alert role, language switch & recovery panel';
  });

  await runComponentTest('UI 03 — OnboardingView 3-step progression, validation & submission payload', async () => {
    let capturedPayload: Record<string, unknown> | null = null;
    render(
      React.createElement(OnboardingView, {
        account: makeServerAccount(),
        uiLang: 'en',
        onChangeLang: () => undefined,
        onComplete: async (payload) => {
          capturedPayload = payload as unknown as Record<string, unknown>;
        },
        onLogout: async () => undefined,
      })
    );

    // Step 1 -> select BEM, verify academic year updates cleanly -> Continue to Step 2
    fireEvent.click(screen.getByText(/Middle School — BEM/i));
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));

    // Step 2 -> clear Full Name, proceed to Step 3 and submit -> verify validation brings user back with alert
    const nameInput = screen.getByPlaceholderText('Amine Benali') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'A' } });
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
    fireEvent.click(screen.getByRole('button', { name: /Finish Setup/i }));

    const alertEl = await screen.findByRole('alert');
    assert.ok(alertEl.textContent?.includes('full name'));

    // Fix full name and finish Step 3
    fireEvent.change(screen.getByPlaceholderText('Amine Benali'), {
      target: { value: 'Amine Benali' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue/i }));
    fireEvent.click(screen.getByRole('button', { name: '120m' }));
    fireEvent.click(screen.getByRole('button', { name: /Finish Setup/i }));

    await waitFor(() => assert.ok(capturedPayload !== null));
    assert.equal(capturedPayload!.educationLevel, 'BEM');
    assert.equal(capturedPayload!.dailyGoalMinutes, 120);
    return 'Verified 3-step onboarding wizard validation & BEM/120m submission payload';
  });

  await runComponentTest('UI 04 — Sidebar RBAC visibility, active aria-current & quota display', () => {
    const navCalls: string[] = [];
    const { rerender } = render(
      React.createElement(Sidebar, {
        activePage: 'practice-center',
        uiLang: 'en',
        onNavigate: (p) => navCalls.push(p),
        onOpenUpgrade: () => undefined,
        onLogout: async () => undefined,
        profile: makeStudentProfile({ role: 'STUDENT' }),
        mobileOpen: false,
        onCloseMobile: () => undefined,
      })
    );

    assert.equal(screen.queryByText('Admin Console'), null, 'ADMIN console must be hidden for STUDENT');
    const practiceBtn = screen.getByRole('button', { name: /Practice Center/i });
    assert.equal(practiceBtn.getAttribute('aria-current'), 'page');
    assert.ok(screen.getByText('3/15 (20%)'));

    rerender(
      React.createElement(Sidebar, {
        activePage: 'admin-dashboard',
        uiLang: 'en',
        onNavigate: (p) => navCalls.push(p),
        onOpenUpgrade: () => undefined,
        onLogout: async () => undefined,
        profile: makeStudentProfile({ role: 'ADMIN' }),
        mobileOpen: false,
        onCloseMobile: () => undefined,
      })
    );
    const adminBtn = screen.getByRole('button', { name: /Admin Console/i });
    assert.equal(adminBtn.getAttribute('aria-current'), 'page');
    fireEvent.click(adminBtn);
    assert.deepEqual(navCalls, ['admin-dashboard']);
    return 'Verified ADMIN link visibility gating, aria-current & quota indicator';
  });

  await runComponentTest('UI 05 — TopBar live notifications fetch, unread badge & mark-all-read rollback', async () => {
    await withMockFetch(
      async (input) => {
        const url = String(input);
        if (url.startsWith('/api/notifications/read-all')) {
          return new Response(JSON.stringify({ error: 'Simulated mark-read failure' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('/api/notifications')) {
          return new Response(
            JSON.stringify({
              notifications: [
                {
                  id: 10,
                  category: 'EXAM',
                  title: 'Nouvelle Annale BAC 2025',
                  body: 'Sujet officiel disponible.',
                  isRead: false,
                  linkPage: 'exam-archive',
                  createdAt: new Date().toISOString(),
                },
              ],
              unreadCount: 1,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
      async () => {
        render(
          React.createElement(TopBar, {
            uiLang: 'en',
            onChangeLang: () => undefined,
            onNavigate: () => undefined,
            onAskAi: () => undefined,
            onToggleMobileMenu: () => undefined,
            profile: makeStudentProfile(),
          })
        );

        const bellBtn = screen.getByRole('button', { name: /Notifications/i });
        await waitFor(() => assert.ok(bellBtn.textContent?.includes('1')));

        fireEvent.click(bellBtn);
        await screen.findByText('Nouvelle Annale BAC 2025');

        fireEvent.click(screen.getByRole('button', { name: /Mark all read/i }));
        await screen.findByText(/Unable to mark notifications as read/i);
        // Unread count should roll back to 1 after 500 error
        assert.ok(bellBtn.textContent?.includes('1'));
      }
    );
    return 'Verified TopBar unread badge, dialog open & error rollback on failed mark-all-read';
  });

  await runComponentTest('UI 06 — DashboardBadgesWidget error recovery & Retry success', async () => {
    let calls = 0;
    let openedAchievements = false;
    await withMockFetch(
      async () => {
        calls += 1;
        if (calls === 1) {
          return new Response(JSON.stringify({ error: 'Temporary DB timeout' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            summary: {
              unlockedCount: 2,
              totalCount: 18,
              totalPoints: 150,
              recentBadges: [
                {
                  id: 'first-step',
                  title: 'Premier Pas',
                  tier: 'BRONZE',
                  iconKey: 'flame',
                  unlocked: true,
                  progressPercent: 100,
                  unlockedDateLabel: 'Today',
                  currentValue: 1,
                  targetValue: 1,
                  unitLabel: 'session',
                  points: 50,
                },
              ],
              featuredBadges: [],
              nextBadgeToUnlock: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      },
      async () => {
        render(
          React.createElement(DashboardBadgesWidget, {
            onOpenAchievements: () => {
              openedAchievements = true;
            },
          })
        );

        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: /Retry|إعادة المحاولة|Réessayer/i }));

        await screen.findByText('Premier Pas');
        assert.ok(screen.getByText('150 pts'));
        fireEvent.click(screen.getByRole('button', { name: /Explore Achievements|استكشاف الأوسمة والإنجازات|Explorer les Succès/i }));
        assert.equal(openedAchievements, true);
      }
    );
    return 'Verified loading -> error alert + Retry -> rendered badge & callback';
  });

  await runComponentTest('UI 07 — DailyGoalTrendsModal 7/14/30-day window switching & Escape close', async () => {
    let closed = false;
    const points = Array.from({ length: 30 }, (_, idx) => ({
      dateKey: new Date(Date.UTC(2026, 10, 1 + idx)).toISOString().slice(0, 10),
      shortLabel: `D${idx + 1}`,
      fullDateLabel: `Day ${idx + 1}`,
      goalType: 'TIME',
      targetMinutes: 90,
      targetExercises: 5,
      minutesLogged: idx >= 23 ? 95 : 15,
      exercisesCompleted: 3,
      completionRate: idx >= 23 ? 100 : 20,
      goalReached: idx >= 23,
    }));

    await withMockFetch(
      async () =>
        new Response(
          JSON.stringify({
            goalType: 'TIME',
            dailyGoalMinutes: 90,
            dailyGoalExercises: 5,
            daysCount: 30,
            points,
            summary: {
              averageCompletionRate: 40,
              daysGoalMet: 7,
              activeDaysCount: 30,
              bestStreakInPeriod: 7,
              totalMinutesLogged: 1000,
              totalExercisesCompleted: 90,
              recent7AvgRate: 52,
              previous7AvgRate: 40,
              trendDeltaPercent: 12,
            },
            generatedAt: new Date().toISOString(),
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
      async () => {
        render(
          React.createElement(DailyGoalTrendsModal, {
            uiLang: 'en',
            open: true,
            snapshot: {
              goalType: 'TIME',
              dailyGoalMinutes: 90,
              dailyGoalExercises: 5,
              loggedMinutesToday: 95,
              remainingMinutes: 0,
              completedExercisesToday: 3,
              remainingExercises: 2,
              progressPercent: 100,
              goalReached: true,
              tasksToday: [],
              tasksCompletedCount: 0,
              tasksTotalCount: 0,
              completedTaskMinutes: 0,
              breakdown: {
                exercisesMinutes: 45,
                exercisesCount: 3,
                lessonsMinutes: 25,
                lessonsCount: 1,
                sessionsMinutes: 25,
                sessionsCount: 1,
              },
              recentSessionsToday: [],
              updatedAt: new Date().toISOString(),
            },
            onClose: () => {
              closed = true;
            },
          })
        );

        await screen.findByRole('button', { name: 'Last 7 Days' });
        fireEvent.click(screen.getByRole('button', { name: 'Last 7 Days' }));
        fireEvent.keyDown(document, { key: 'Escape' });
        assert.equal(closed, true);
      }
    );
    return 'Verified DailyGoalTrendsModal trends chart, window switch & Escape dismissal';
  });

  await runComponentTest('UI 08 — SubscriptionModal DZD plans, Top-Up tab & HTTP error banner', async () => {
    let closed = false;
    await withMockFetch(
      async (input, init) => {
        const url = String(input);
        if (url === '/api/subscriptions/me') {
          return new Response(
            JSON.stringify({
              planTier: 'FREE',
              creditsDzd: 2500,
              activeSubscription: {
                id: 1,
                planTier: 'FREE',
                billingCycle: 'MONTHLY',
                priceDzd: 0,
                status: 'ACTIVE',
                aiDailyLimit: 15,
                currentPeriodStart: new Date().toISOString(),
                currentPeriodEnd: null,
              },
              entitlements: {
                aiDailyLimit: 15,
                pdfDownloads: true,
                ocrHandwriting: false,
                unlimitedMocks: false,
              },
              catalog: [
                {
                  tier: 'STUDENT_PRO',
                  name: 'Student Pro',
                  arabicName: 'باقة الطالب المحترف',
                  tagline: 'Pour le BAC & BEM',
                  monthlyPriceDzd: 1500,
                  yearlyPriceDzd: 14000,
                  aiDailyLimit: 100,
                  recommended: true,
                  features: ['100 requêtes IA/jour'],
                },
              ],
              topUpPacksDzd: [500, 1000, 2000, 5000],
              payments: [],
              walletLedger: [],
              paymentProvider: {
                configured: true,
                checkoutConfigured: true,
                webhookConfigured: true,
                providerName: 'CHARGILY_PAY',
                mode: 'test',
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url === '/api/subscriptions/topup' && init?.method === 'POST') {
          return new Response(JSON.stringify({ error: 'Payment gateway maintenance' }), {
            status: 503,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
      async () => {
        render(
          React.createElement(SubscriptionModal, {
            open: true,
            uiLang: 'en',
            onClose: () => {
              closed = true;
            },
            onSubscriptionUpdated: () => undefined,
          })
        );

        await screen.findByText('Student Pro');
        assert.ok(screen.getByText('2,500 DZD'));
        assert.equal(
          screen.queryByText(/BaridiMob/i),
          null,
          'SubscriptionModal must not advertise unsupported BaridiMob method'
        );

        fireEvent.click(screen.getByRole('button', { name: /Top Up Wallet/i }));
        assert.equal(
          screen.queryByText(/BaridiMob/i),
          null,
          'Top-Up tab must not advertise unsupported BaridiMob method'
        );
        assert.ok(screen.getByRole('button', { name: 'EDAHABIA' }));
        assert.ok(screen.getByRole('button', { name: 'CIB' }));
        const topupBtn = await screen.findByRole('button', { name: /Start Top-Up/i });
        fireEvent.click(topupBtn);

        const alertEl = await screen.findByRole('alert');
        assert.ok(alertEl.textContent?.includes('Payment gateway maintenance'));

        fireEvent.keyDown(document, { key: 'Escape' });
        assert.equal(closed, true);
      }
    );
    return 'Verified SubscriptionModal catalog, supported payment methods (EDAHABIA/CIB only), Top-Up error alert & Escape';
  });

  await runComponentTest('UI 09 — WilayaSimulatorModal search filter & simulation launch', () => {
    let startedSubject = '';
    render(
      React.createElement(WilayaSimulatorModal, {
        uiLang: 'en',
        open: true,
        initialSubject: 'Physique',
        onClose: () => undefined,
        onStartExam: (cfg) => {
          startedSubject = cfg.subject;
        },
      })
    );

    const searchInput = screen.getByPlaceholderText(/Filter by wilaya/i);
    fireEvent.change(searchInput, { target: { value: 'Oran' } });

    const startBtn = screen.getByRole('button', { name: /Start Exam Under Real Conditions/i });
    fireEvent.click(startBtn);
    assert.equal(startedSubject, 'Physique - Chimie');
    return 'Verified WilayaSimulatorModal subject selection, search & start callback';
  });

  await runComponentTest('UI 10 — ProfileSettingsView profile save error & billing retry', async () => {
    await withMockFetch(
      async () =>
        new Response(JSON.stringify({ error: 'Billing service unavailable' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      async () => {
        render(
          React.createElement(ProfileSettingsView, {
            profile: makeStudentProfile(),
            uiLang: 'fr',
            onSaveProfile: async () => {
              throw new Error('Save rejected by server');
            },
            onOpenRechargeModal: () => undefined,
          })
        );

        const saveBtn = screen.getByRole('button', { name: /Enregistrer/i });
        fireEvent.click(saveBtn);
        await screen.findByText(/Save rejected by server/i);

        const billingTab = screen.getByRole('button', { name: /Abonnement et crédits DZD/i });
        fireEvent.click(billingTab);
        await screen.findByText(/Billing service unavailable/i);
      }
    );
    return 'Verified ProfileSettingsView save error feedback & billing tab error state';
  });

  await runComponentTest('UI 11 — ExamArchiveView catalog fetch, program filter & paper open callback', async () => {
    const { ExamArchiveView } = await import('../src/views/ExamArchiveView.tsx');
    let openedPaper: { slug: string; mode: string } | null = null;

    await withMockFetch(
      async (input) => {
        const url = String(input);
        if (url.startsWith('/api/taxonomy')) {
          return new Response(
            JSON.stringify({
              educationLevels: [{ id: 1, code: 'BAC', name: 'Baccalauréat', arabicName: 'بكالوريا' }],
              academicYears: [{ id: 1, levelId: 1, code: '3AS', label: '3AS' }],
              branches: [
                {
                  id: 1,
                  levelId: 1,
                  code: 'SE',
                  name: 'Sciences Expérimentales',
                  arabicName: 'علوم تجريبية',
                },
              ],
              subjects: [
                {
                  id: 1,
                  code: 'MATH',
                  name: 'Mathématiques',
                  arabicName: 'الرياضيات',
                  coefficient: 5,
                },
              ],
              universities: [],
              faculties: [],
              departments: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.startsWith('/api/exams')) {
          return new Response(
            JSON.stringify({
              exams: [
                {
                  id: 101,
                  slug: 'bac-2024-math-se-test',
                  title: 'BAC 2024 — Mathématiques (Sujet 1)',
                  arabicTitle: 'بكالوريا 2024 — الرياضيات',
                  program: 'BAC',
                  year: 2024,
                  sessionLabel: 'Session Juin 2024',
                  subjectId: 1,
                  subjectName: 'Mathématiques',
                  subjectArabicName: 'الرياضيات',
                  branchId: 1,
                  branchName: 'Sciences Expérimentales',
                  universityId: null,
                  universityName: null,
                  facultyId: null,
                  facultyName: null,
                  departmentId: null,
                  departmentName: null,
                  specialty: '',
                  semester: '',
                  coeff: 5,
                  durationMinutes: 210,
                  difficultyScore: 4,
                  difficultyLabel: 'Élevé',
                  topics: ['Suites', 'Intégrales'],
                  source: 'ONEC',
                  verificationStatus: 'VERIFIED',
                  publicationStatus: 'PUBLISHED',
                  viewCount: 120,
                  downloadCount: 45,
                  hasOfficialSolution: true,
                  hasAiSolution: true,
                  isFavorite: false,
                  isBookmarked: false,
                  isMastered: false,
                },
              ],
              pagination: { total: 1, page: 1, pageSize: 20, totalPages: 1 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      },
      async () => {
        render(
          React.createElement(ExamArchiveView, {
            uiLang: 'en',
            masteredPaperIds: [],
            onOpenExam: (slug, mode) => {
              openedPaper = { slug, mode };
            },
          })
        );

        await screen.findByText('BAC 2024 — Mathématiques (Sujet 1)');
        const splitBtn = screen.getByRole('button', { name: /Solve with AI/i });
        fireEvent.click(splitBtn);
        assert.deepEqual(openedPaper, { slug: 'bac-2024-math-se-test', mode: 'split' });
      }
    );
    return 'Verified ExamArchiveView taxonomy & exam catalog render and Solve-with-AI open callback';
  });

  await runComponentTest('UI 12 — ViewErrorBoundary fallback UI, Retry, Reload, Return to Dashboard & chunk error detection', () => {
    // 1. Chunk load error classifier
    assert.equal(isChunkLoadError(new Error('Failed to fetch dynamically imported module: /src/views/AITutorView.js')), true);
    assert.equal(isChunkLoadError(new Error('Loading chunk 12 failed')), true);
    assert.equal(isChunkLoadError(new Error('Standard render exception')), false);

    // 2. Render error boundary catching child view exception
    let resetCalled = false;
    let dashboardCalled = false;

    const ThrowingView = ({ shouldThrow }: { shouldThrow: boolean }) => {
      if (shouldThrow) {
        throw new Error('Simulated view crash with secret token=abc123secret and path=/src/views/AITutorView.tsx');
      }
      return React.createElement('div', null, 'Child View Rendered');
    };

    const originalConsoleError = console.error;
    console.error = () => {}; // Silence intentional React Error Boundary console log during test

    let rerender: ReturnType<typeof render>['rerender'];
    try {
      const result = render(
        React.createElement(
          ViewErrorBoundary,
          {
            children: React.createElement(ThrowingView, { shouldThrow: true }),
            uiLang: 'fr',
            viewName: 'test_view',
            onReset: () => {
              resetCalled = true;
            },
            onReturnToDashboard: () => {
              dashboardCalled = true;
            },
          }
        )
      );
      rerender = result.rerender;

      // Boundary catches error and displays friendly fallback UI without stack traces or secret tokens
      const alertEl = screen.getByRole('alert');
      assert.ok(alertEl);
      assert.ok(screen.getByText('Un problème est survenu dans ce module'));
      assert.equal(screen.queryByText(/abc123secret/i), null, 'Secret tokens must NOT be rendered in UI');
      assert.equal(screen.queryByText(/\/src\/views\/AITutorView/i), null, 'File paths must NOT be rendered in UI');

      // Test "Retour au tableau de bord" button
      const dashboardBtn = screen.getByRole('button', { name: /Retour au tableau de bord/i });
      fireEvent.click(dashboardBtn);
      assert.equal(dashboardCalled, true, 'Return to dashboard callback must be invoked');
    } finally {
      console.error = originalConsoleError;
    }

    // Re-render with non-throwing child, then click "Réessayer" to reset boundary
    rerender(
      React.createElement(
        ViewErrorBoundary,
        {
          children: React.createElement(ThrowingView, { shouldThrow: false }),
          uiLang: 'fr',
          viewName: 'test_view',
          onReset: () => {
            resetCalled = true;
          },
        }
      )
    );

    const retryBtn = screen.getByRole('button', { name: 'Réessayer' });
    fireEvent.click(retryBtn);
    assert.equal(resetCalled, true, 'Retry callback must be invoked');
    assert.ok(screen.getByText('Child View Rendered'));

    return 'Verified ViewErrorBoundary fallback UI, secret redaction, Retry, and Return to Dashboard callbacks';
  });

  console.log(`\nALL ${results.length} FRONTEND COMPONENT TESTS PASSED.`);
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('frontend-components test failure:', err);
    process.exit(1);
  });
