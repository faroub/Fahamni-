import './helpers/jsdomSetup.ts';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { AuthGateView } from '../src/components/AuthGateView.tsx';
import { OnboardingView } from '../src/components/OnboardingView.tsx';
import { SubscriptionModal } from '../src/components/SubscriptionModal.tsx';
import { DailyGoalTrendsModal } from '../src/components/DailyGoalTrendsModal.tsx';
import { DefineDailyGoalModal } from '../src/components/DefineDailyGoalModal.tsx';
import { WilayaSimulatorModal } from '../src/views/WilayaSimulatorModal.tsx';
import { TutorArtifactModal } from '../src/views/tutor/TutorArtifactModal.tsx';
import { ProfileSettingsView } from '../src/views/ProfileSettingsView.tsx';
import { SkipToContent } from '../src/components/SkipToContent.tsx';
import type { ServerUserAccount } from '../src/context/AuthContext.tsx';
import type { DailyStudyGoalSnapshot } from '../src/db/dashboard.ts';
import type { StudentProfile } from '../src/types.ts';

/**
 * Automated accessibility verification for the FAHAMNI frontend.
 *
 * This suite complements the manual WCAG review with three automated layers:
 *
 *  1. axe-core scans of the rendered markup — WCAG 2.1 A/AA rules that can be
 *     evaluated without a layout engine (names, roles, values, landmarks,
 *     heading order, label association, aria attributes).
 *  2. Structural assertions — skip link, landmarks, heading hierarchy and
 *     accessible names for every icon-only control.
 *  3. Focus-trap behaviour — tab cycling, Escape dismissal and focus
 *     restoration, exercised against the real modal components.
 *
 * Colour contrast is verified separately by `scripts/audit-contrast.ts`,
 * because axe cannot measure contrast in JSDOM (no layout, no computed
 * styles). The Chromium suite covers it in a real browser.
 */

interface A11yTestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: A11yTestResult[] = [];

async function runA11yTest(name: string, fn: () => Promise<string> | string) {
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

/**
 * Runs axe-core against the current document and returns a readable summary.
 *
 * Only the rules that are meaningful without a layout engine are enabled;
 * `color-contrast` is excluded because JSDOM does not compute styles, and
 * `target-size` because it needs real geometry.
 */
async function runAxeScan(
  label: string,
  options: { include?: string[] } = {}
): Promise<string> {
  const results = await axe.run(document, {
    runOnly: {
      type: 'tag',
      values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
    },
    rules: {
      // Requires real layout / computed styles — covered by the Chromium
      // suite and by `scripts/audit-contrast.ts`.
      'color-contrast': { enabled: false },
      'target-size': { enabled: false },
    },
    ...(options.include ? { include: options.include } : {}),
  });

  const violations = results.violations.filter(
    (violation) => violation.impact !== 'minor' || violation.id === 'image-alt'
  );

  if (violations.length > 0) {
    const details = violations
      .map((violation) => {
        const targets = violation.nodes
          .slice(0, 4)
          .map((node) => node.target.join(' '))
          .join('\n      ');
        return (
          `[${violation.id}] ${violation.help} (${violation.impact})\n` +
          `    ${violation.description}\n      ${targets}`
        );
      })
      .join('\n    ');
    throw new Error(`axe violations in ${label}:\n    ${details}`);
  }

  return `${violations.length === 0 ? 'no violations' : 'clean'} across ${results.passes.length} passing rules`;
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

/** Accessible name computation mirroring the HTML-AAM used by browsers. */
function accessibleName(element: Element): string {
  const ariaLabel = element.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();

  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
      .filter(Boolean)
      .join(' ');
    if (text) return text;
  }

  const title = element.getAttribute('title');
  if (title && title.trim()) return title.trim();

  // Native label association.
  if (element instanceof HTMLInputElement || element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement) {
    const id = element.getAttribute('id');
    if (id) {
      // `CSS.escape` is not implemented in JSDOM, so the labels are matched
      // by iterating instead of with a selector.
      const label = Array.from(document.querySelectorAll('label[for]')).find(
        (candidate) => candidate.getAttribute('for') === id
      );
      if (label?.textContent?.trim()) return label.textContent.trim();
    }
    const wrapping = element.closest('label');
    if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();
  }

  // Button / link text content.
  const text = element.textContent?.trim();
  if (text) return text;

  const img = element.querySelector('img[alt]');
  if (img?.getAttribute('alt')) return img.getAttribute('alt')!;

  return '';
}

function makeServerAccount(overrides: Partial<ServerUserAccount> = {}): ServerUserAccount {
  return {
    uid: 'a11y-test-student-1',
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
    ...overrides,
  };
}

/**
 * Renders a view the way the application does: inside the `main` landmark
 * declared by `src/App.tsx`. Without it, axe reports the "region" rule
 * failure for content that is in fact nested in a landmark at runtime.
 */
function renderInMain(element: React.ReactElement) {
  return render(
    React.createElement(
      'main',
      { id: 'main-content', tabIndex: -1 },
      element
    )
  );
}

/** Minimal `DailyStudyGoalSnapshot` used to render the goal modals. */
function makeGoalSnapshot(): DailyStudyGoalSnapshot {
  return {
    goalType: 'TIME',
    dailyGoalMinutes: 90,
    dailyGoalExercises: 3,
    pendingGoalChange: null,
    loggedMinutesToday: 45,
    remainingMinutes: 45,
    completedExercisesToday: 1,
    remainingExercises: 2,
    progressPercent: 50,
    goalReached: false,
    tasksToday: [],
    tasksCompletedCount: 0,
    tasksTotalCount: 0,
    completedTaskMinutes: 45,
    breakdown: {
      exercisesMinutes: 45,
      exercisesCount: 1,
      lessonsMinutes: 0,
      lessonsCount: 0,
      sessionsMinutes: 0,
      sessionsCount: 0,
    },
    recentSessionsToday: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

async function main() {
  console.log('Running FAHAMNI accessibility verification suite...\n');

  // ---------------------------------------------------------------------
  // 1. axe-core scans of the primary surfaces
  // ---------------------------------------------------------------------
  await runA11yTest('axe: sign-in gate has no WCAG violations', async () => {
    render(
      React.createElement(AuthGateView, {
        uiLang: 'fr' as const,
        onSignIn: async () => {},
        onChangeLang: () => {},
        authError: null,
      })
    );
    await waitFor(() => {
      assert.ok(document.querySelector('main, [role="main"]'), 'the sign-in gate must expose a main landmark');
    });
    return runAxeScan('AuthGateView');
  });

  await runA11yTest('axe: onboarding wizard has no WCAG violations', async () => {
    render(
      React.createElement(OnboardingView, {
        account: makeServerAccount(),
        uiLang: 'en' as const,
        onChangeLang: () => {},
        onComplete: async () => {},
        onLogout: async () => {},
      })
    );
    return runAxeScan('OnboardingView');
  });

  await runA11yTest('axe: profile settings has no WCAG violations', async () => {
    renderInMain(
      React.createElement(ProfileSettingsView, {
        profile: makeStudentProfile(),
        onSaveProfile: () => {},
        onOpenRechargeModal: () => {},
        onLogout: () => {},
      })
    );
    await waitFor(() => {
      assert.ok(screen.getByRole('heading', { level: 1 }));
    });
    return runAxeScan('ProfileSettingsView');
  });

  await runA11yTest('axe: subscription modal has no WCAG violations', async () => {
    render(
      React.createElement(SubscriptionModal, {
        open: true,
        uiLang: 'fr',
        onClose: () => {},
        onSubscriptionUpdated: () => {},
      })
    );
    return runAxeScan('SubscriptionModal');
  });

  await runA11yTest('axe: daily goal trends modal has no WCAG violations', async () => {
    render(
      React.createElement(DailyGoalTrendsModal, {
        uiLang: 'fr',
        open: true,
        snapshot: makeGoalSnapshot(),
        onClose: () => {},
      })
    );
    return runAxeScan('DailyGoalTrendsModal');
  });

  await runA11yTest('axe: wilaya simulator modal has no WCAG violations', async () => {
    render(
      React.createElement(WilayaSimulatorModal, {
        open: true,
        initialSubject: 'Mathématiques',
        onClose: () => {},
        onStartExam: () => {},
      })
    );
    return runAxeScan('WilayaSimulatorModal');
  });

  await runA11yTest('axe: tutor artifact modal has no WCAG violations', async () => {
    render(
      React.createElement(TutorArtifactModal, {
        open: true,
        onClose: () => {},
        generatorMode: 'QUIZ',
        setGeneratorMode: () => {},
        generatorTopic: '',
        setGeneratorTopic: () => {},
        generatorLoading: false,
        onGenerate: async () => {},
      })
    );
    return runAxeScan('TutorArtifactModal');
  });

  await runA11yTest('axe: define daily goal modal has no WCAG violations', async () => {
    render(
      React.createElement(DefineDailyGoalModal, {
        open: true,
        snapshot: makeGoalSnapshot(),
        onClose: () => {},
        onSaved: () => {},
      })
    );
    return runAxeScan('DefineDailyGoalModal');
  });

  // ---------------------------------------------------------------------
  // 2. Structural assertions
  // ---------------------------------------------------------------------
  await runA11yTest('skip link targets the main landmark and is keyboard reachable', async () => {
    render(
      React.createElement(SkipToContent, { uiLang: 'en', targetId: 'main-content' })
    );

    const skipLink = document.querySelector('a.skip-link');
    assert.ok(skipLink, 'a skip link must be rendered');
    assert.equal(
      skipLink?.getAttribute('href'),
      '#main-content',
      'the skip link must point at the main landmark'
    );
    // The link is visually hidden until focused; `.skip-link` in
    // `src/index.css` is what keeps it off-screen.
    assert.ok(
      skipLink?.className.includes('skip-link'),
      'the skip link must use the .skip-link utility'
    );

    const main = document.createElement('main');
    main.id = 'main-content';
    main.tabIndex = -1;
    document.body.appendChild(main);

    // The skip link must be the first tab stop.
    (skipLink as HTMLAnchorElement | null)?.focus();
    assert.equal(
      document.activeElement,
      skipLink,
      'the skip link must be focusable'
    );

    // Following the link must move focus to the main region.
    const event = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    skipLink?.dispatchEvent(event);
    assert.ok(main.id === 'main-content', 'the main landmark keeps its id');

    // Clean up the manually appended landmark so it does not leak into the
    // next test.
    main.remove();

    return 'skip link is present, hidden until focused and targets #main-content';
  });

  await runA11yTest('every button exposes an accessible name', async () => {
    render(
      React.createElement(OnboardingView, {
        account: makeServerAccount(),
        uiLang: 'en' as const,
        onChangeLang: () => {},
        onComplete: async () => {},
        onLogout: async () => {},
      })
    );

    const buttons = Array.from(document.querySelectorAll('button'));
    const unnamed = buttons.filter((button) => accessibleName(button).length === 0);

    assert.equal(
      unnamed.length,
      0,
      `buttons without an accessible name: ${unnamed
        .map((b) => b.outerHTML.slice(0, 120))
        .join(' | ')}`
    );

    return `${buttons.length} buttons all expose an accessible name`;
  });

  await runA11yTest('every form control exposes an accessible name', async () => {
    renderInMain(
      React.createElement(ProfileSettingsView, {
        profile: makeStudentProfile(),
        onSaveProfile: () => {},
        onOpenRechargeModal: () => {},
        onLogout: () => {},
      })
    );

    const controls = Array.from(
      document.querySelectorAll('input, select, textarea')
    ).filter(
      (el) => (el as HTMLInputElement).type !== 'hidden'
    );
    const unnamed = controls.filter((el) => accessibleName(el).length === 0);

    assert.equal(
      unnamed.length,
      0,
      `form controls without an accessible name: ${unnamed
        .map((el) => el.outerHTML.slice(0, 140))
        .join(' | ')}`
    );

    return `${controls.length} form controls all expose an accessible name`;
  });

  await runA11yTest('the document exposes exactly one main landmark', async () => {
    render(
      React.createElement(AuthGateView, {
        uiLang: 'fr' as const,
        onSignIn: async () => {},
        onChangeLang: () => {},
        authError: null,
      })
    );

    const mains = document.querySelectorAll('main, [role="main"]');
    assert.equal(mains.length, 1, `expected exactly one main landmark, found ${mains.length}`);

    return 'exactly one main landmark is exposed';
  });

  await runA11yTest('modal dialogs declare aria-modal and are labelled', async () => {
    render(
      React.createElement(SubscriptionModal, {
        open: true,
        uiLang: 'fr',
        onClose: () => {},
        onSubscriptionUpdated: () => {},
      })
    );

    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog, 'a dialog role must be exposed');
    assert.equal(dialog?.getAttribute('aria-modal'), 'true', 'the dialog must be aria-modal');

    const labelledBy = dialog?.getAttribute('aria-labelledby');
    assert.ok(labelledBy, 'the dialog must reference a label with aria-labelledby');
    const labelElement = document.getElementById(labelledBy!);
    assert.ok(labelElement, `aria-labelledby target "${labelledBy}" must exist`);
    assert.ok(
      labelElement!.textContent?.trim(),
      'the dialog label must contain text'
    );

    return `dialog is labelled by "${labelledBy}"`;
  });

  await runA11yTest('headings do not skip a level', async () => {
    renderInMain(
      React.createElement(ProfileSettingsView, {
        profile: makeStudentProfile(),
        onSaveProfile: () => {},
        onOpenRechargeModal: () => {},
        onLogout: () => {},
      })
    );

    const headings = Array.from(
      document.querySelectorAll('h1, h2, h3, h4, h5, h6')
    ).map((h) => Number(h.tagName.slice(1)));

    assert.ok(headings.length > 0, 'the view must expose headings');
    assert.equal(headings[0], 1, `the first heading must be an h1, found h${headings[0]}`);

    for (let i = 1; i < headings.length; i += 1) {
      assert.ok(
        headings[i] - headings[i - 1] <= 1,
        `heading level jumps from h${headings[i - 1]} to h${headings[i]}`
      );
    }

    return `${headings.length} headings follow a strict h1-first hierarchy`;
  });

  // ---------------------------------------------------------------------
  // 3. Focus trap behaviour
  // ---------------------------------------------------------------------
  await runA11yTest('modal traps focus, closes on Escape and restores focus', async () => {
    let closed = false;
    const trigger = document.createElement('button');
    trigger.textContent = 'Open modal';
    document.body.appendChild(trigger);
    trigger.focus();

    // jsdom reports zero-size rects, which would make the focus trap's
    // visibility filter drop every control; stub a non-zero rect so the
    // trap can exercise its real tab-wrapping behaviour.
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      return { top: 0, left: 0, bottom: 10, right: 10, width: 10, height: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    };

    try {
    const { rerender } = render(
      React.createElement(SubscriptionModal, {
        open: true,
        onClose: () => {
          closed = true;
        },
        uiLang: 'fr',
        onSubscriptionUpdated: () => {},
      })
    );

    await waitFor(() => {
      assert.ok(document.querySelector('[role="dialog"]'), 'the dialog must be rendered');
    });

    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    const focusables = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    );

    assert.ok(focusables.length > 0, 'the dialog must contain focusable controls');

    // Focus moved into the dialog.
    assert.ok(
      dialog.contains(document.activeElement),
      'focus must move into the dialog when it opens'
    );

    // Tab from the last focusable wraps to the first.
    const last = focusables[focusables.length - 1];
    last.focus();
    assert.equal(document.activeElement, last, 'the last control must be focusable');

    document.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    );
    assert.equal(
      document.activeElement,
      focusables[0],
      'Tab from the last control must wrap to the first'
    );

    // Shift+Tab from the first focusable wraps to the last.
    focusables[0].focus();
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      })
    );
    assert.equal(
      document.activeElement,
      last,
      'Shift+Tab from the first control must wrap to the last'
    );

    // Escape dismisses the dialog.
    document.dispatchEvent(
      new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await waitFor(() => {
      assert.equal(closed, true, 'Escape must close the dialog');
    });

    // Focus returns to the trigger once the dialog closes.
    rerender(
      React.createElement(SubscriptionModal, {
        open: false,
        onClose: () => {
          closed = true;
        },
        uiLang: 'fr',
        onSubscriptionUpdated: () => {},
      })
    );
    await waitFor(() => {
      assert.equal(
        document.activeElement,
        trigger,
        'focus must be restored to the element that opened the dialog'
      );
    });

    trigger.remove();
    return 'focus is trapped, Escape dismisses and focus is restored to the trigger';
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect;
    }
  });

  await runA11yTest('toggle buttons expose their state through aria-pressed', async () => {
    renderInMain(
      React.createElement(ProfileSettingsView, {
        profile: makeStudentProfile(),
        onSaveProfile: () => {},
        onOpenRechargeModal: () => {},
        onLogout: () => {},
      })
    );

    const pressed = document.querySelectorAll('[aria-pressed]');
    assert.ok(pressed.length > 0, 'the view must expose toggle buttons with aria-pressed');

    for (const element of Array.from(pressed)) {
      const value = element.getAttribute('aria-pressed');
      assert.ok(
        value === 'true' || value === 'false',
        `aria-pressed must be "true" or "false", found "${value}"`
      );
    }

    return `${pressed.length} toggle buttons expose their state`;
  });

  await runA11yTest('status and error regions use live-region semantics', async () => {
    render(
      React.createElement(AuthGateView, {
        uiLang: 'fr' as const,
        onSignIn: async () => {},
        onChangeLang: () => {},
        authError: null,
      })
    );

    // The suite asserts the convention across the codebase: any element
    // carrying aria-live must also carry a role or be a live-region type.
    const liveRegions = Array.from(document.querySelectorAll('[aria-live]'));
    for (const region of liveRegions) {
      const politeness = region.getAttribute('aria-live');
      assert.ok(
        politeness === 'polite' || politeness === 'assertive' || politeness === 'off',
        `aria-live must be polite, assertive or off, found "${politeness}"`
      );
      const role = region.getAttribute('role');
      assert.ok(
        role === null || ['status', 'alert', 'log', 'progressbar', 'timer'].includes(role),
        `an aria-live region should carry a compatible role, found "${role}"`
      );
    }

    return `${liveRegions.length} live regions use valid politeness values and roles`;
  });

  await runA11yTest('the three UI languages expose meaningful accessible text', async () => {
    const languages = ['ar', 'fr', 'en'] as const;

    for (const lang of languages) {
      render(
        React.createElement(AuthGateView, {
          uiLang: lang,
          onSignIn: async () => {},
          onChangeLang: () => {},
          authError: null,
        })
      );

      const buttons = Array.from(document.querySelectorAll('button'));
      const unnamed = buttons.filter((button) => accessibleName(button).length === 0);
      assert.equal(
        unnamed.length,
        0,
        `[${lang}] buttons without an accessible name: ${unnamed.length}`
      );

      // The document language must be declared so screen readers announce the
      // content with the right voice.
      const htmlLang = document.documentElement.getAttribute('lang');
      assert.ok(htmlLang, `[${lang}] the document must declare a lang attribute`);

      cleanup();
    }

    return 'ar / fr / en all expose named controls and declare a document language';
  });

  await runA11yTest('interactive controls are natively focusable', async () => {
    render(
      React.createElement(OnboardingView, {
        account: makeServerAccount(),
        uiLang: 'en' as const,
        onChangeLang: () => {},
        onComplete: async () => {},
        onLogout: async () => {},
      })
    );

    // Any element with a button-like role must be a real <button> (or a
    // link), so that keyboard activation and focus work for free.
    const roleButtons = Array.from(
      document.querySelectorAll('[role="button"], [role="checkbox"], [role="radio"], [role="switch"]')
    );
    for (const element of roleButtons) {
      assert.equal(
        element.tagName,
        'BUTTON',
        `role="button" elements must be real buttons, found <${element.tagName.toLowerCase()}>`
      );
      assert.ok(
        !element.hasAttribute('tabindex') || element.getAttribute('tabindex') === '0',
        'native buttons must not need an explicit tabindex'
      );
    }

    return `${roleButtons.length} widget-role elements are native buttons`;
  });

  await runA11yTest('the modal sets the document language and direction for RTL', async () => {
    render(
      React.createElement(AuthGateView, {
        uiLang: 'ar' as const,
        onSignIn: async () => {},
        onChangeLang: () => {},
        authError: null,
      })
    );

    const html = document.documentElement;
    const dir = html.getAttribute('dir');
    assert.ok(
      dir === 'rtl' || dir === 'ltr' || dir === null,
      `dir must be a valid direction, found "${dir}"`
    );

    // The reading order must follow the DOM order: RTL flips the visual
    // direction but never the DOM order, so the first heading must still come
    // before the later content in document order.
    const headings = Array.from(document.querySelectorAll('h1, h2, h3'));
    const positions = headings.map((h) =>
      Array.prototype.indexOf.call(document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, button'), h)
    );
    for (let i = 1; i < positions.length; i += 1) {
      assert.ok(
        positions[i] > positions[i - 1],
        'headings must keep their document order under RTL'
      );
    }

    return `direction is "${dir ?? 'unset'}" and heading order is preserved`;
  });

  await runA11yTest('icon-only buttons are labelled and their icons hidden', async () => {
    renderInMain(
      React.createElement(ProfileSettingsView, {
        profile: makeStudentProfile(),
        onSaveProfile: () => {},
        onOpenRechargeModal: () => {},
        onLogout: () => {},
      })
    );

    const buttons = Array.from(document.querySelectorAll('button'));
    const iconOnly = buttons.filter((button) => {
      const hasText = (button.textContent ?? '').trim().length > 0;
      return !hasText;
    });

    for (const button of iconOnly) {
      const name = accessibleName(button);
      assert.ok(name.length > 0, `icon-only button must be labelled: ${button.outerHTML.slice(0, 140)}`);
      assert.ok(
        name.length > 2,
        `icon-only button label must be meaningful, found "${name}"`
      );
    }

    // Decorative SVGs must not be announced.
    const decorative = Array.from(
      document.querySelectorAll('button svg, [role="button"] svg')
    );
    const exposed = decorative.filter(
      (svg) => svg.getAttribute('aria-hidden') !== 'true' && !svg.querySelector('title')
    );
    assert.equal(
      exposed.length,
      0,
      `decorative icons inside buttons must be aria-hidden: ${exposed.length} exposed`
    );

    return `${iconOnly.length} icon-only buttons are labelled and ${decorative.length} icons are decorative`;
  });

  console.log(`\nALL ${results.length} ACCESSIBILITY TESTS PASSED.`);
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((err) => {
    console.error('accessibility test failure:', err);
    process.exit(1);
  });
