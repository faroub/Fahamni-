import { useEffect, useState } from 'react';
import { PageId, SimulationConfig } from '../types';
import type { PendingTutorRequest } from '../views/AITutorView';

export interface RouteMatch {
  pageId: PageId | 'not-found';
  paperId?: string;
  path: string;
}

const STORAGE_KEY_ACTIVE_EXAM = 'fahamni_active_sim_config';
const STORAGE_KEY_PENDING_TUTOR = 'fahamni_pending_tutor_request';

export function parsePathname(pathname: string): RouteMatch {
  const normPath = (pathname || '/').trim().replace(/\/+$/, '') || '/';

  if (normPath === '/' || normPath === '/dashboard') {
    return { pageId: 'dashboard', path: '/dashboard' };
  }
  if (normPath === '/tutor') {
    return { pageId: 'ai-tutor', path: '/tutor' };
  }
  if (normPath === '/exams') {
    return { pageId: 'exam-archive', path: '/exams' };
  }
  if (normPath.startsWith('/exams/')) {
    const paperId = decodeURIComponent(normPath.slice('/exams/'.length));
    if (paperId) {
      return { pageId: 'pdf-viewer', paperId, path: normPath };
    }
  }
  if (normPath === '/practice') {
    return { pageId: 'practice-center', path: '/practice' };
  }
  if (normPath === '/practice/active-exam') {
    return { pageId: 'active-exam', path: '/practice/active-exam' };
  }
  if (normPath === '/learning') {
    return { pageId: 'my-learning', path: '/learning' };
  }
  if (normPath === '/progress') {
    return { pageId: 'my-progress', path: '/progress' };
  }
  if (normPath === '/achievements') {
    return { pageId: 'achievements', path: '/achievements' };
  }
  if (normPath === '/profile') {
    return { pageId: 'profile-settings', path: '/profile' };
  }
  if (normPath === '/admin') {
    return { pageId: 'admin-dashboard', path: '/admin' };
  }

  return { pageId: 'not-found', path: normPath };
}

export function getPathForPage(pageId: PageId, paperId?: string): string {
  switch (pageId) {
    case 'dashboard':
      return '/dashboard';
    case 'ai-tutor':
      return '/tutor';
    case 'exam-archive':
      return '/exams';
    case 'pdf-viewer':
      return paperId ? `/exams/${encodeURIComponent(paperId)}` : '/exams';
    case 'practice-center':
      return '/practice';
    case 'active-exam':
      return '/practice/active-exam';
    case 'my-learning':
      return '/learning';
    case 'my-progress':
      return '/progress';
    case 'achievements':
      return '/achievements';
    case 'profile-settings':
      return '/profile';
    case 'admin-dashboard':
      return '/admin';
    default:
      return '/dashboard';
  }
}

export function navigateTo(url: string, options?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return;
  if (options?.replace) {
    window.history.replaceState(null, '', url);
  } else {
    window.history.pushState(null, '', url);
  }
  window.dispatchEvent(new Event('popstate'));
}

export function navigateToPage(pageId: PageId, paperId?: string, options?: { replace?: boolean }): void {
  const url = getPathForPage(pageId, paperId);
  navigateTo(url, options);
}

export function useCurrentRoute(): RouteMatch {
  const [route, setRoute] = useState<RouteMatch>(() =>
    typeof window !== 'undefined'
      ? parsePathname(window.location.pathname)
      : { pageId: 'dashboard', path: '/dashboard' }
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handlePopState = () => {
      setRoute(parsePathname(window.location.pathname));
    };

    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  return route;
}

/**
 * Validates and persists active exam simulation session configuration so it survives browser refresh.
 */
export function saveActiveSimConfig(config: SimulationConfig): void {
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(config);
    window.sessionStorage.setItem(STORAGE_KEY_ACTIVE_EXAM, serialized);
    window.localStorage.setItem(STORAGE_KEY_ACTIVE_EXAM, serialized);
  } catch {
    // Non-blocking storage fallback
  }
}

export function loadActiveSimConfig(): SimulationConfig | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw =
      window.sessionStorage.getItem(STORAGE_KEY_ACTIVE_EXAM) ||
      window.localStorage.getItem(STORAGE_KEY_ACTIVE_EXAM);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SimulationConfig;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.subject === 'string' &&
      typeof parsed.durationSeconds === 'number' &&
      parsed.durationSeconds > 0 &&
      parsed.wilaya &&
      typeof parsed.wilaya.code === 'string'
    ) {
      return parsed;
    }
  } catch {
    // Non-blocking JSON parse fallback
  }
  return null;
}

export function clearActiveSimConfig(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY_ACTIVE_EXAM);
    window.localStorage.removeItem(STORAGE_KEY_ACTIVE_EXAM);
  } catch {
    // Non-blocking storage cleanup
  }
}

/**
 * Persists pending AI tutor prompts across client navigations and page refreshes.
 */
export function savePendingTutorRequest(request: PendingTutorRequest): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY_PENDING_TUTOR, JSON.stringify(request));
  } catch {
    // Non-blocking storage fallback
  }
}

export function loadPendingTutorRequest(): PendingTutorRequest | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY_PENDING_TUTOR);
    if (!raw) return null;
    return JSON.parse(raw) as PendingTutorRequest;
  } catch {
    return null;
  }
}

export function clearPendingTutorRequest(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY_PENDING_TUTOR);
  } catch {
    // Non-blocking storage cleanup
  }
}
