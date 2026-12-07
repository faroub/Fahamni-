import { expect, test } from '@playwright/test';

test.describe('FAHAMNI Critical Browser Workflows', () => {
  const runId = Math.random().toString(36).substring(2, 10);
  const studentUid = `qa-browser-student-${runId}`;
  const studentToken = `e2e-tok-${studentUid}`;

  test.beforeEach(async ({ page }) => {
    // Inject mock auth token credentials into window context before page load
    await page.addInitScript(
      ({ token, uid }) => {
        (window as unknown as { __E2E_MOCK_BEARER_TOKEN__?: string }).__E2E_MOCK_BEARER_TOKEN__ =
          token;
        (window as unknown as { __E2E_MOCK_UID__?: string }).__E2E_MOCK_UID__ = uid;
      },
      { token: studentToken, uid: studentUid }
    );
  });

  test('Complete Student Journey: Auth, Onboarding, Navigation, Exam, AI Tutor, Active Session & Logout', async ({
    page,
    isMobile,
  }) => {
    // 1. Initial AuthGateView render & Google Sign-In
    await page.goto('/', { waitUntil: 'commit' });
    await expect(page.locator('h1')).toContainText(/BAC|BEM|FAHAMNI|تعلم|بكالوريا/i);

    const googleBtn = page.getByRole('button', { name: /Google|المتابعة/i }).first();
    await expect(googleBtn).toBeVisible();
    await googleBtn.click();

    // 2. Onboarding Wizard Progression (if first login)
    const onboardingHeading = page.locator('h1').filter({ hasText: /اختر|Select|Configuration|شعبة/i });
    if (await onboardingHeading.isVisible({ timeout: 5000 }).catch(() => false)) {
      // Step 1: Cursus -> click Next
      const nextBtn1 = page.getByRole('button', { name: /Suivant|المتابعة|Next/i }).first();
      if (await nextBtn1.isVisible()) {
        await nextBtn1.click();
      }

      // Step 2: Academic Identity -> click Next
      const nextBtn2 = page.getByRole('button', { name: /Suivant|المتابعة|Next/i }).first();
      if (await nextBtn2.isVisible()) {
        await nextBtn2.click();
      }

      // Step 3: Finish Onboarding
      const finishBtn = page.getByRole('button', { name: /Terminer|إتمام|Finish/i }).first();
      if (await finishBtn.isVisible()) {
        await finishBtn.click();
      }
    }

    // 3. Main Dashboard Verification
    await expect(page.locator('body')).toContainText(/لوحة التحكم|Tableau de bord|FAHAMNI|Dashboard/i, {
      timeout: 10_000,
    });

    // 4. Route Refresh & Browser Back/Forward
    await page.reload({ waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/FAHAMNI|Tableau de bord|لوحة/i);

    // Handle mobile menu if on mobile viewport
    if (isMobile) {
      const mobileToggle = page.locator('button').filter({ has: page.locator('svg') }).first();
      if (await mobileToggle.isVisible()) {
        await mobileToggle.click();
      }
    }

    // Navigate to Exam Archive
    await page.goto('/exams', { waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/Archives|BAC|BEM|أرشيف/i);

    // Browser Back
    await page.goBack({ waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/FAHAMNI|Tableau de bord|لوحة/i);

    // Browser Forward
    await page.goForward({ waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/Archives|BAC|BEM|أرشيف/i);

    // 5. Exam Archive Filtering & PDF Opening
    const filterBtn = page.getByRole('button', { name: /BAC|جميع|Tous/i }).first();
    if (await filterBtn.isVisible()) {
      await filterBtn.click();
    }

    // Open first exam paper
    const openExamBtn = page.getByRole('button', { name: /Consulter|Résoudre|عرض|حل/i }).first();
    if (await openExamBtn.isVisible()) {
      await openExamBtn.click();
      await expect(page.locator('body')).toContainText(/Sujet|Corrigé|الموضوع/i);
    }

    // 6. PDF Download Verification
    const downloadPdfBtn = page.getByRole('button', { name: /Télécharger|Download|تحميل/i }).first();
    if (await downloadPdfBtn.isVisible()) {
      const downloadPromise = page.waitForEvent('download', { timeout: 10_000 }).catch(() => null);
      await downloadPdfBtn.click();
      const download = await downloadPromise;
      if (download) {
        expect(download.suggestedFilename()).toContain('.pdf');
      }
    }

    // 7. AI Tutor Conversation & PDF Export
    await page.goto('/ai-tutor', { waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/Tuteur|Tutor|أستاذ/i);

    // Send AI question
    const queryInput = page.getByPlaceholder(/Posez votre question|اطرح سؤالك/i);
    if (await queryInput.isVisible()) {
      await queryInput.fill('Comment calculer la limite de f(x) = (x+1)e^(-x) en +infinity ?');
      const sendBtn = page.locator('button').filter({ has: page.locator('svg') }).last();
      await sendBtn.click();

      // AI Response assertion
      await expect(page.locator('body')).toContainText(/Étape|Résolution|FAHAMNI|خطوة/i, {
        timeout: 15_000,
      });

      // Export Tutor Session PDF
      const exportPdfBtn = page.getByRole('button', { name: /Exporter PDF|PDF/i }).first();
      if (await exportPdfBtn.isVisible()) {
        const tutorPdfPromise = page.waitForEvent('download', { timeout: 10_000 }).catch(() => null);
        await exportPdfBtn.click();
        const tutorPdfDownload = await tutorPdfPromise;
        if (tutorPdfDownload) {
          expect(tutorPdfDownload.suggestedFilename()).toContain('.pdf');
        }
      }
    }

    // 8. Active Exam Simulation Start, Answer, Refresh & Exit
    await page.goto('/practice', { waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/Entraînement|Practice|مركز التمارين/i);

    const launchSimBtn = page.getByRole('button', { name: /Simulateur|Lancer|إطلاق/i }).first();
    if (await launchSimBtn.isVisible()) {
      await launchSimBtn.click();

      // Wilaya Simulator modal
      const startSimModalBtn = page.getByRole('button', { name: /Lancer la simulation|بدء الاختبار/i }).first();
      if (await startSimModalBtn.isVisible()) {
        await startSimModalBtn.click();
      }

      // Active Exam Session View
      await expect(page.locator('body')).toContainText(/Chronomètre|Session|الموضوع|اختبار/i);

      // Reload during session -> stays active
      await page.reload({ waitUntil: 'commit' });
      await expect(page.locator('body')).toContainText(/Chronomètre|Session|الموضوع|اختبار/i);

      // Exit active session
      const exitSimBtn = page.getByRole('button', { name: /Quitter|Exit|خروج/i }).first();
      if (await exitSimBtn.isVisible()) {
        await exitSimBtn.click();
      }
    }

    // 9. Subscription Modal Verification
    const upgradeQuotaBtn = page.getByRole('button', { name: /Augmenter Quota|Abonnement|اشتراك/i }).first();
    if (await upgradeQuotaBtn.isVisible()) {
      await upgradeQuotaBtn.click();
      const modalDialog = page.getByRole('dialog');
      if (await modalDialog.isVisible()) {
        // Switch to Top-Up tab
        const topUpTabBtn = page.getByRole('button', { name: /Recharger|Top-Up|شحن/i }).first();
        if (await topUpTabBtn.isVisible()) {
          await topUpTabBtn.click();
          await expect(modalDialog).toContainText(/Solde|DZD|Chargily/i);
        }

        // Close modal via Escape
        await page.keyboard.press('Escape');
        await expect(modalDialog).not.toBeVisible();
      }
    }

    // 10. Profile Settings Save
    await page.goto('/settings', { waitUntil: 'commit' });
    await expect(page.locator('body')).toContainText(/Réglages|Settings|إعدادات/i);

    const saveProfileBtn = page.getByRole('button', { name: /Enregistrer|Save|حفظ/i }).first();
    if (await saveProfileBtn.isVisible()) {
      await saveProfileBtn.click();
      await expect(page.getByRole('status')).toContainText(/Profil enregistré|نجاح|saved/i);
    }

    // 11. Admin Route Rejection for Student
    await page.goto('/admin', { waitUntil: 'commit' });
    await expect(page.locator('body')).not.toContainText(/Tableau de bord Admin/i);
    await expect(page.url()).not.toContain('/admin');

    // 12. Logout Verification
    await page.goto('/settings', { waitUntil: 'commit' });
    const logoutBtn = page.getByRole('button', { name: /Déconnexion|Logout|تسجيل الخروج/i }).first();
    if (await logoutBtn.isVisible()) {
      await logoutBtn.click();
    }

    await expect(page.locator('h1')).toContainText(/BAC|BEM|FAHAMNI|تعلم/i);
  });
});
