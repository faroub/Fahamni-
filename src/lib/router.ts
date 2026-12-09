import { useEffect, useState } from 'react';
import { z } from 'zod';
import { PageId, SimulationConfig } from '../types';
import type { PendingTutorRequest } from '../views/AITutorView';

export interface RouteMatch {
  pageId: PageId | 'not-found';
  paperId?: string;
  path: string;
}

const STORAGE_KEY_ACTIVE_EXAM = 'fahamni_active_sim_config';
const STORAGE_KEY_PENDING_TUTOR = 'fahamni_pending_tutor_request';

export const wilayaConfigSchema = z
  .object({
    code: z.string().trim().min(1).max(60),
    name: z.string().trim().min(1).max(120),
    lycee: z.string().trim().min(1).max(120),
    subtitle: z.string().optional().default(''),
    difficulty: z.number().optional().default(4),
    difficultyLabel: z.string().optional().default('BAM / Bac National'),
    solvedCount: z.string().optional().default('1.2k'),
    description: z.string().optional().default('Sujet officiel simulé'),
    sessionTag: z.string().optional().default('BAC'),
    sujetCode: z.string().optional().default('BAC_SUJET'),
  })
  .strict();

export const simulationConfigSchema = z
  .object({
    subject: z.string().trim().min(1).max(120),
    durationSeconds: z.number().int().min(300).max(18000),
    wilaya: wilayaConfigSchema,
    inputMethod: z.enum(['HANDWRITTEN_OCR', 'DIGITAL_TYPED', 'ocr', 'latex']),
    sujetChoice: z.union([z.literal(1), z.literal(2)]).optional().default(1),
    mode: z.enum(['strict', 'guided']),
    coeff: z.number().optional().default(7),
    durationLabel: z.string().optional().default('03h 30m'),
    reportLang: z.enum(['ar_fr', 'fr', 'ar']).optional().default('ar_fr'),
  })
  .strict();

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

import {
  clearAuthoritativeStorageItem,
  getParsedStorageItem,
  safeRemoveRawStorageItem,
  saveAuthoritativeStorageItem,
  setParsedStorageItem,
  syncAuthoritativeStorageItem,
} from './browserStorage';

/**
 * Validates and persists active exam simulation session configuration so it survives browser refresh.
 */
export function saveActiveSimConfig(config: SimulationConfig): void {
  saveAuthoritativeStorageItem(STORAGE_KEY_ACTIVE_EXAM, simulationConfigSchema, config);
}

export function loadActiveSimConfig(): SimulationConfig | null {
  return syncAuthoritativeStorageItem(STORAGE_KEY_ACTIVE_EXAM, simulationConfigSchema) as SimulationConfig | null;
}

export function clearActiveSimConfig(): void {
  clearAuthoritativeStorageItem(STORAGE_KEY_ACTIVE_EXAM);
}

export const pendingTutorRequestSchema = z
  .object({
    prompt: z.string().trim().min(1, 'Prompt must not be empty.').max(4000).optional(),
    subject: z.string().trim().min(1, 'Subject must not be empty.').max(120).optional(),
  })
  .strict()
  .refine(
    (data) => Boolean((data.prompt && data.prompt.length > 0) || (data.subject && data.subject.length > 0)),
    { message: 'At least one of prompt or subject must be provided.' }
  );

/**
 * Persists pending AI tutor prompts across client navigations and page refreshes.
 */
export function savePendingTutorRequest(request: PendingTutorRequest): void {
  setParsedStorageItem('sessionStorage', STORAGE_KEY_PENDING_TUTOR, pendingTutorRequestSchema, request);
}

export function loadPendingTutorRequest(): PendingTutorRequest | null {
  return getParsedStorageItem('sessionStorage', STORAGE_KEY_PENDING_TUTOR, pendingTutorRequestSchema);
}

export function clearPendingTutorRequest(): void {
  safeRemoveRawStorageItem('sessionStorage', STORAGE_KEY_PENDING_TUTOR);
}
