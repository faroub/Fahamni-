import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

/**
 * FAHAMNI critical browser workflows.
 *
 * These tests drive a real Chromium build of the application served by the
 * Express server. Firebase Authentication and the Gemini API are replaced by
 * deterministic mocks:
 *
 *  - Firebase: the E2E bundle aliases `firebase/app` and `firebase/auth` to
 *    `tests/browser/mocks/*`. The synthetic identity is injected into the page
 *    through `window.__FAHAMNI_E2E_FIREBASE__`.
 *  - Gemini: the server injects `createMockGeminiClient()` through
 *    `startRealQaServer()`, so every AI answer is a fixed, known payload.
 *
 * No credential is committed to the repository: the bearer token salt is
 * generated at runtime by `scripts/run-browser-e2e.ts` and passed to both the
 * server and this suite through the environment.
 */

const TOKEN_SALT = process.env.E2E_TOKEN_SALT;
const BASE_URL = process.env.E2E_BASE_URL || 'http://127.0.0.1:3000';
const BASE_ORIGIN = new URL(BASE_URL).origin;

function buildE2eToken(uid: string): string {
  if (!TOKEN_SALT) {
    throw new Error(
      'E2E_TOKEN_SALT is missing. Run the browser suite through `npm run test:browser`.'
    );
  }
  return `e2e.${uid}.${TOKEN_SALT}`;
}

let uidCounter = 0;

function nextUid(): string {
  uidCounter += 1;
  const suffix = `${Date.now().toString(36)}-${uidCounter}`;
  return `qa-e2e-${suffix}`;
}

/**
 * Creates the synthetic account through the public API and pins its language.
 *
 * The product provisions every new account with the Arabic default, and
 * `src/App.tsx` syncs the UI language from `account.preferredLang` as soon as
 * the session hydrates. Creating the identity *before* the browser signs in and
 * storing `preferredLang: 'en'` removes that race entirely: the workspace
 * renders in English from its very first frame, on every single load.
 */
async function provisionEnglishStudent(request: APIRequestContext, uid: string): Promise<void> {
  const headers = { Authorization: `Bearer ${buildE2eToken(uid)}` };

  const created = await request.get(new URL('/api/me', BASE_URL).toString(), { headers });
  expect(created.ok(), `account provisioning failed with status ${created.status()}`).toBeTruthy();

  const localized = await request.put(new URL('/api/me/profile', BASE_URL).toString(), {
    headers,
    data: { preferredLang: 'en' },
  });
  expect(localized.ok(), `language pinning failed with status ${localized.status()}`).toBeTruthy();
}

/** Injects the deterministic Firebase identity before any page script runs. */
async function bootstrapStudent(page: Page, request: APIRequestContext): Promise<void> {
  const uid = nextUid();
  const token = buildE2eToken(uid);

  await provisionEnglishStudent(request, uid);

  await page.addInitScript((session) => {
    (window as unknown as { __FAHAMNI_E2E_FIREBASE__?: unknown }).__FAHAMNI_E2E_FIREBASE__ = {
      session,
    };
  }, {
    uid,
    email: `${uid}@fahamni.test`,
    displayName: 'QA E2E Student',
    token,
  });
}

/** Signs in through the Google popup flow and completes the onboarding wizard. */
async function signInAndOnboard(page: Page, isMobile = false): Promise<void> {
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  // The sign-in gate ships in Arabic; switch to English before signing in.
  await page.getByRole('button', { name: 'EN', exact: true }).click();
  await page.getByRole('button', { name: /Continue with Google/ }).click();

  // Step 1 — education level & branch. The account was provisioned with
  // `preferredLang: 'en'`, so the wizard renders in English from its first
  // frame and the heading is stable for the whole run.
  await expect(
    page.getByRole('heading', { name: 'Select Your Education Level & Branch' })
  ).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Continue', exact: true }).click();

  // Step 2 — academic identity.
  await expect(
    page.getByRole('heading', { name: 'Your Academic Identity & Wilaya' })
  ).toBeVisible();
  await page.getByPlaceholder('Amine Benali').fill('Amine Benali');
  await page.getByRole('button', { name: 'Continue', exact: true }).click();

  // Step 3 — learning goal & tutor style.
  await expect(
    page.getByRole('heading', { name: 'Daily Learning Goal & AI Tutor Style' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Finish Setup & Enter Workspace' }).click();

  // The onboarding payload is only durable once the server has answered and the
  // workspace shell has replaced the wizard. Waiting for it here keeps every
  // later navigation and reload from racing the `PUT /api/me/onboarding` write.
  await expect(appSidebar(page)).toBeAttached();
  if (isMobile) {
    await openMobileNavigation(page, true);
  }
  await expect(
    appSidebar(page).getByRole('button', { name: 'Dashboard', exact: true })
  ).toHaveAttribute('aria-current', 'page');
}

/**
 * The application sidebar.
 *
 * Several views render their own `<aside>` panels (and the daily-goal toast is
 * an `<aside role="status">`), so the locator is narrowed to the fixed
 * off-canvas panel of the shell.
 */
function appSidebar(page: Page): Locator {
  return page.locator('aside.fixed.start-0.top-0');
}

/** Opens the drawer on mobile viewports where the sidebar is off-canvas. */
async function openMobileNavigation(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;

  const sidebar = appSidebar(page);
  // The closed drawer is translated outside of the viewport but keeps a
  // bounding box, so its position — not its visibility — tells whether the
  // drawer is open.
  const isDrawerOpen = async (): Promise<boolean> => {
    const box = await sidebar.boundingBox();
    return box !== null && box.x >= 0;
  };

  if (await isDrawerOpen()) return;

  await page.getByRole('button', { name: 'Open navigation menu' }).click();
  await expect.poll(isDrawerOpen, { timeout: 5_000 }).toBe(true);
}

/** Navigates through the primary sidebar, handling the mobile drawer. */
async function navigateViaSidebar(
  page: Page,
  isMobile: boolean,
  label: string | RegExp
): Promise<void> {
  await openMobileNavigation(page, isMobile);
  const sidebar = appSidebar(page);
  const navButton =
    typeof label === 'string'
      ? sidebar.getByRole('button', { name: label, exact: true })
      : sidebar.getByRole('button', { name: label });
  await navButton.click();
}

test.describe('FAHAMNI critical browser workflows', () => {
  // The suite must be hermetic: any request that leaves the QA server is
  // aborted so the run never depends on Google Fonts, the KaTeX CDN or any
  // other third-party host. This also keeps the `load` event deterministic.
  test.beforeEach(async ({ page }) => {
    await page.route(/^https?:\/\//, (route) => {
      const url = route.request().url();
      if (url.startsWith(BASE_ORIGIN)) {
        return route.continue();
      }
      return route.abort();
    });
  });

  test('signs in with Google, completes onboarding and lands on the dashboard', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);

    await signInAndOnboard(page, isMobile);

    // The workspace shell is mounted and the dashboard route is active.
    await expect(appSidebar(page)).toBeAttached();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // The signed-in state survives a full page reload.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    if (isMobile) {
      await openMobileNavigation(page, true);
    }
    await expect(
      appSidebar(page).getByRole('button', { name: 'Dashboard', exact: true })
    ).toHaveAttribute('aria-current', 'page');
  });

  test('navigates with the router and honours browser Back/Forward', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    // The onboarding wizard lands on `/`; the router maps it to the dashboard
    // without rewriting the URL, so the dashboard is visited explicitly to
    // build a two-step history the browser can walk through.
    await navigateViaSidebar(page, isMobile, 'Dashboard');
    await expect(page).toHaveURL(/\/dashboard$/);

    // In-app navigation uses the History API, so Back/Forward exercise the
    // custom router's popstate handling rather than a full page load.
    await navigateViaSidebar(page, isMobile, 'Exam Archive');
    await expect(page).toHaveURL(/\/exams$/);
    await expect(page.getByPlaceholder(/Search by title/)).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await openMobileNavigation(page, isMobile);
    await expect(
      appSidebar(page).getByRole('button', { name: 'Dashboard', exact: true })
    ).toHaveAttribute('aria-current', 'page');

    await page.goForward();
    await expect(page).toHaveURL(/\/exams$/);
    await expect(page.getByPlaceholder(/Search by title/)).toBeVisible();
  });

  test('filters the exam archive and opens a paper in the PDF viewer', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await navigateViaSidebar(page, isMobile, 'Exam Archive');
    await expect(page.getByPlaceholder(/Search by title/)).toBeVisible();

    const mathExam = page.getByRole('heading', {
      name: 'Suites Numériques & Récurrence — Bac Mathématiques 2024',
    });
    const bemExam = page.getByRole('heading', {
      name: 'Fractions & Proportionnalité — BEM 2023',
    });
    const seExam = page.getByRole('heading', {
      name: 'Mouvement & Ondes — Bac Sciences Expérimentales 2023',
    });

    // The archive starts on "All Levels" and shows both programs.
    await expect(mathExam).toBeVisible();
    await expect(bemExam).toBeVisible();

    // Filtering by program narrows the list to BAC only.
    await page.getByRole('button', { name: 'BAC', exact: true }).click();
    await expect(mathExam).toBeVisible();
    await expect(bemExam).toBeHidden();

    // Filtering by branch narrows it further to the mathematics branch.
    const branchSelect = page.getByLabel('Filter by branch');
    await expect(branchSelect).toBeVisible();
    const mathBranchValue = await branchSelect
      .locator('option', { hasText: 'Mathématiques' })
      .first()
      .getAttribute('value');
    expect(mathBranchValue).toBeTruthy();
    await branchSelect.selectOption(mathBranchValue!);

    await expect(mathExam).toBeVisible();
    await expect(seExam).toBeHidden();

    // "Reset" clears every filter (program *and* branch), which brings the
    // BEM paper back.
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(bemExam).toBeVisible();
    await expect(mathExam).toBeVisible();

    // Open the mathematics paper from its own card.
    await page
      .locator('div.group')
      .filter({ has: mathExam })
      .getByRole('button', { name: 'Preview' })
      .click();

    await expect(page).toHaveURL(/\/exams\/qa-bac-math-suites-2024$/);
    await expect(page.getByRole('button', { name: 'Archive' })).toBeVisible();

    // The lazy chunk loads and pdfjs paints the first page on a real canvas.
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    const painted = await canvas.evaluate((node) => {
      const el = node as HTMLCanvasElement;
      return el.width > 0 && el.height > 0;
    });
    expect(painted).toBe(true);
  });

  test('downloads the exam paper PDF from the side-by-side viewer', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await navigateViaSidebar(page, isMobile, 'Exam Archive');
    await expect(page.getByPlaceholder(/Search by title/)).toBeVisible();

    // Scope the click to the seeded mathematics paper. The archive also lists
    // exams published by other QA tiers, and its ordering (year desc, then id
    // desc) depends on which tier ran last, so a positional selector would
    // pick a different paper from one run to the next.
    const mathExam = page.getByRole('heading', {
      name: 'Suites Numériques & Récurrence — Bac Mathématiques 2024',
    });
    await expect(mathExam).toBeVisible();
    await page
      .locator('div.group')
      .filter({ has: mathExam })
      .getByRole('button', { name: 'Solve with AI' })
      .click();
    await expect(page).toHaveURL(/\/exams\/qa-bac-math-suites-2024$/);

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByRole('button', { name: /Download Exam PDF|Télécharger Sujet PDF/ }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toContain('.pdf');
    const path = await download.path();
    expect(path).toBeTruthy();
  });

  test('holds an AI tutor conversation and exports it as PDF', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    // The sidebar entry carries a "24/7 AI" badge, so its accessible name is
    // "Ask AI Tutor 24/7 AI".
    await navigateViaSidebar(page, isMobile, /Ask AI Tutor/);
    await expect(page).toHaveURL(/\/tutor$/);

    const prompt = page.getByPlaceholder(/Ask in English|Posez votre question/);
    await expect(prompt).toBeVisible();
    await prompt.fill('Montrons que la suite (u_n) definie par u_{n+1} = sqrt(u_n + 3) converge.');
    await prompt.press('Enter');

    // The mock Gemini client always answers with the same ONEC-style method.
    await expect(
      page.getByText('Voici la méthode rigoureuse conforme au barème ONEC pour résoudre cet exercice.')
    ).toBeVisible({ timeout: 30_000 });

    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await page.getByRole('button', { name: /Export PDF|Exporter PDF/ }).click();
    const download = await downloadPromise;

    expect(download.suggestedFilename()).toContain('.pdf');
    expect(download.suggestedFilename()).toContain('FAHAMNI_AI_Tutor');
  });

  test('starts an active exam, answers, survives a reload and exits', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await navigateViaSidebar(page, isMobile, 'Practice Center');
    await expect(page).toHaveURL(/\/practice$/);

    await page.getByRole('button', { name: /BAC Timed Simulation/ }).click();

    const simulator = page.getByRole('dialog');
    await expect(simulator).toBeVisible();
    await simulator.getByRole('button', { name: /Start Exam Under Real Conditions|Lancer l.Épreuve/ }).click();

    await expect(page).toHaveURL(/\/practice\/active-exam$/);
    await expect(page.getByRole('button', { name: /Exit|Quitter/ })).toBeVisible();

    const answerBox = page.getByPlaceholder(/Write your proof|Rédigez votre démonstration/);
    await expect(answerBox).toBeVisible();
    await answerBox.fill('Soit u_{n+1} = sqrt(u_n + 3). La suite est croissante et majorée par 3.');

    // Reloading mid-exam must restore the running session.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/practice\/active-exam$/);
    await expect(page.getByRole('button', { name: /Exit|Quitter/ })).toBeVisible();
    await expect(page.getByText(/Time remaining.*ONEC|Temps Restant ONEC/)).toBeVisible();

    await page.getByRole('button', { name: /Exit|Quitter/ }).click();
    await expect(page).toHaveURL(/\/practice$/);
  });

  test('opens the subscription modal and switches to the wallet tab', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await openMobileNavigation(page, isMobile);
    await appSidebar(page).getByRole('button', { name: 'Upgrade Subscription' }).click();

    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();
    await expect(
      modal.getByRole('heading', { name: 'FAHAMNI Subscriptions & DZD Wallet' })
    ).toBeVisible();

    await modal.getByRole('button', { name: 'Top Up Wallet' }).click();
    await expect(modal.getByRole('button', { name: 'Top Up Wallet' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  });

  test('saves the student profile', async ({ page, request, isMobile }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await navigateViaSidebar(page, isMobile, 'Profile Settings');
    await expect(page).toHaveURL(/\/profile$/);

    await page.getByRole('button', { name: /Save|Enregistrer/ }).click();
    await expect(
      page.getByRole('status').filter({ hasText: /Profile saved successfully/ })
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText(/Changes saved to your FAHAMNI profile|Modifications enregistrées dans votre profil FAHAMNI/)).toBeVisible();
  });

  test('rejects the admin route for a student account', async ({ page, request, isMobile }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await page.goto('/admin', { waitUntil: 'domcontentloaded' });

    // A non-admin account is redirected away from the admin console.
    await expect(page).not.toHaveURL(/\/admin/);
    await openMobileNavigation(page, isMobile);
    await expect(
      appSidebar(page).getByRole('button', { name: 'Dashboard', exact: true })
    ).toHaveAttribute('aria-current', 'page');
  });

  test('logs out and returns to the sign-in gate', async ({ page, request, isMobile }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await openMobileNavigation(page, isMobile);
    await appSidebar(page).getByRole('button', { name: 'Sign Out' }).click();

    await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeVisible({
      timeout: 20_000,
    });

    // The logout is durable: a reload must not restore the session. A full
    // reload resets the UI language to the product default (Arabic), so the
    // gate is switched back to English before the CTA is asserted.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: 'EN', exact: true }).click();
    await expect(page.getByRole('button', { name: /Continue with Google/ })).toBeVisible();
  });

  test('operates mobile navigation drawer and closes with Escape', async ({ page, request, isMobile }) => {
    if (!isMobile) return;
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await openMobileNavigation(page, true);
    await page.keyboard.press('Escape');

    const sidebar = appSidebar(page);
    await expect.poll(async () => {
      const box = await sidebar.boundingBox();
      return box !== null && box.x < 0;
    }, { timeout: 5_000 }).toBe(true);
  });

  test('activates skip link and moves focus to main content', async ({ page, request, isMobile }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    const skipLink = page.getByRole('link', { name: /Skip to main content/ });
    await skipLink.focus();
    await expect(skipLink).toBeFocused();

    await page.keyboard.press('Enter');
    const mainContent = page.locator('#main-content');
    await expect(mainContent).toBeFocused();
  });

  test('handles 404 unknown routes and recovers back to the dashboard', async ({
    page,
    request,
    isMobile,
  }) => {
    await bootstrapStudent(page, request);
    await signInAndOnboard(page, isMobile);

    await page.goto('/unknown-page-path-123', { waitUntil: 'domcontentloaded' });

    await expect(
      page.getByRole('heading', { name: /Page Not Found|الصفحة غير موجودة|Page introuvable/ })
    ).toBeVisible();

    await page.getByRole('button', { name: /Return to Dashboard|العودة للرئيسية|Retour au tableau de bord/ }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});
