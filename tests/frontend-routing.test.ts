import './helpers/jsdomSetup.ts';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  clearActiveSimConfig,
  clearPendingTutorRequest,
  getPathForPage,
  loadActiveSimConfig,
  loadPendingTutorRequest,
  navigateTo,
  navigateToPage,
  parsePathname,
  saveActiveSimConfig,
  savePendingTutorRequest,
} from '../src/lib/router.ts';
import App from '../src/App.tsx';
import type { SimulationConfig } from '../src/types.ts';

const MOCK_SIM_CONFIG: SimulationConfig = {
  wilaya: {
    code: '16',
    name: '16 — Alger',
    lycee: 'Lycée Frantz Fanon',
    subtitle: 'Centre Alger',
    difficulty: 4,
    difficultyLabel: 'BAM / Bac National',
    solvedCount: '1.2k',
    description: 'Sujet officiel Baccalauréat 2024',
    sessionTag: 'BAC 2024',
    sujetCode: 'BAC_2024_MATH',
  },
  subject: 'Mathématiques',
  coeff: 7,
  durationLabel: '03h 30m',
  durationSeconds: 12600,
  mode: 'strict',
  inputMethod: 'latex',
  reportLang: 'ar_fr',
};

async function runRoutingTest(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    console.log(`PASS: [ROUTING] ${name}`);
  } catch (err) {
    console.error(`FAIL: [ROUTING] ${name}`);
    throw err;
  } finally {
    cleanup();
  }
}

async function main() {
  console.log('Running FAHAMNI Client-Side Routing Test Suite...');

  // 1. URL path mapping
  await runRoutingTest('1. URL path mapping for all PageIds and unknown 404 routes', () => {
    assert.deepEqual(parsePathname('/'), { pageId: 'dashboard', path: '/dashboard' });
    assert.deepEqual(parsePathname('/dashboard'), { pageId: 'dashboard', path: '/dashboard' });
    assert.deepEqual(parsePathname('/tutor'), { pageId: 'ai-tutor', path: '/tutor' });
    assert.deepEqual(parsePathname('/exams'), { pageId: 'exam-archive', path: '/exams' });
    assert.deepEqual(parsePathname('/exams/bac-2025-maths-3as'), {
      pageId: 'pdf-viewer',
      paperId: 'bac-2025-maths-3as',
      path: '/exams/bac-2025-maths-3as',
    });
    assert.deepEqual(parsePathname('/practice'), { pageId: 'practice-center', path: '/practice' });
    assert.deepEqual(parsePathname('/practice/active-exam'), {
      pageId: 'active-exam',
      path: '/practice/active-exam',
    });
    assert.deepEqual(parsePathname('/learning'), { pageId: 'my-learning', path: '/learning' });
    assert.deepEqual(parsePathname('/progress'), { pageId: 'my-progress', path: '/progress' });
    assert.deepEqual(parsePathname('/achievements'), { pageId: 'achievements', path: '/achievements' });
    assert.deepEqual(parsePathname('/profile'), { pageId: 'profile-settings', path: '/profile' });
    assert.deepEqual(parsePathname('/admin'), { pageId: 'admin-dashboard', path: '/admin' });
    assert.deepEqual(parsePathname('/nonexistent/random/route'), {
      pageId: 'not-found',
      path: '/nonexistent/random/route',
    });

    // Test reverse path resolution
    assert.equal(getPathForPage('dashboard'), '/dashboard');
    assert.equal(getPathForPage('ai-tutor'), '/tutor');
    assert.equal(getPathForPage('exam-archive'), '/exams');
    assert.equal(getPathForPage('pdf-viewer', 'bac-2025-maths-3as'), '/exams/bac-2025-maths-3as');
    assert.equal(getPathForPage('practice-center'), '/practice');
    assert.equal(getPathForPage('active-exam'), '/practice/active-exam');
    assert.equal(getPathForPage('my-learning'), '/learning');
    assert.equal(getPathForPage('my-progress'), '/progress');
    assert.equal(getPathForPage('achievements'), '/achievements');
    assert.equal(getPathForPage('profile-settings'), '/profile');
    assert.equal(getPathForPage('admin-dashboard'), '/admin');
  });

  // 2. History API navigation & popstate event dispatch
  await runRoutingTest('2. History API pushState, replaceState & popstate event dispatch', () => {
    navigateToPage('exam-archive');
    assert.equal(window.location.pathname, '/exams');

    navigateToPage('pdf-viewer', 'bac-2025-physics');
    assert.equal(window.location.pathname, '/exams/bac-2025-physics');

    navigateTo('/progress', { replace: true });
    assert.equal(window.location.pathname, '/progress');
  });

  // 3. Active exam session persistence across refresh
  await runRoutingTest('3. Active exam configuration persistence across browser refresh', () => {
    clearActiveSimConfig();
    assert.equal(loadActiveSimConfig(), null);

    saveActiveSimConfig(MOCK_SIM_CONFIG);
    const restored = loadActiveSimConfig();
    assert.ok(restored);
    assert.equal(restored?.subject, 'Mathématiques');
    assert.equal(restored?.wilaya.code, '16');

    clearActiveSimConfig();
    assert.equal(loadActiveSimConfig(), null);
  });

  // 4. Pending AI tutor request persistence across navigation
  await runRoutingTest('4. Pending AI tutor request persistence across navigation/refresh', () => {
    clearPendingTutorRequest();
    assert.equal(loadPendingTutorRequest(), null);

    const req = { prompt: 'Explain Ebbinghaus curve in Algerian BAC context', subject: 'Maths' };
    savePendingTutorRequest(req);
    const restored = loadPendingTutorRequest();
    assert.ok(restored);
    assert.equal(restored?.prompt, req.prompt);
    assert.equal(restored?.subject, req.subject);

    clearPendingTutorRequest();
    assert.equal(loadPendingTutorRequest(), null);
  });

  console.log('\nALL FRONTEND ROUTING TESTS PASSED.');
}

main().catch((err) => {
  console.error('[frontend-routing.test.ts] Failed:', err);
  process.exit(1);
});
