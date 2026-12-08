/**
 * Deterministic stand-in for the `firebase/auth` module.
 *
 * This file is wired into the E2E bundle through a Vite `resolve.alias` entry
 * (see `vite.config.ts`) and is only bundled for the dedicated E2E build
 * (`FAHAMNI_E2E_BUILD=true`). The production bundle keeps using the real
 * Firebase SDK.
 *
 * The mock implements the exact slice of the Firebase Auth surface that
 * FAHAMNI relies on:
 *   - `getAuth(app)`                 -> the auth container (with `currentUser`)
 *   - `onAuthStateChanged(auth, cb)` -> subscription with an async initial emit
 *   - `signInWithPopup(auth, prov)`  -> deterministic synthetic Google user
 *   - `signOut(auth)`                -> clears the persisted session
 *
 * The synthetic identity is injected by the Playwright test through
 * `window.__FAHAMNI_E2E_FIREBASE__` (see `tests/browser/e2e-critical-workflows.spec.ts`).
 * The signed-in session is persisted in `sessionStorage`, mirroring Firebase's
 * default browser persistence, so that a page reload keeps the user signed in.
 */

export const E2E_SESSION_STORAGE_KEY = 'fahamni_e2e_firebase_session';

export interface E2EFirebaseSession {
  uid: string;
  email: string;
  displayName: string;
  token: string;
}

export interface E2EFirebaseBootstrap {
  session?: E2EFirebaseSession;
}

declare global {
  interface Window {
    __FAHAMNI_E2E_FIREBASE__?: E2EFirebaseBootstrap;
  }
}

export interface MockIdTokenResult {
  token: string;
  expirationTime: string;
  authTime: string;
  signInProvider: string;
  uid: string;
  providerId: string;
  claims: Record<string, unknown>;
}

export interface MockUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoURL: string | null;
  providerId: string;
  isAnonymous: boolean;
  providerData: Array<{
    uid: string;
    email: string | null;
    displayName: string | null;
    photoURL: string | null;
    providerId: string;
  }>;
  metadata: {
    creationTime: string;
    lastSignInTime: string;
  };
  getIdToken(forceRefresh?: boolean): Promise<string>;
  getIdTokenResult(forceRefresh?: boolean): Promise<MockIdTokenResult>;
  reload(): Promise<void>;
  delete(): Promise<void>;
}

export interface MockAuth {
  currentUser: MockUser | null;
  name: string;
  app: unknown;
}

export interface MockUserCredential {
  user: MockUser;
  providerId: string;
}

export type AuthStateListener = (user: MockUser | null) => void;

let authInstance: MockAuth | null = null;
const listeners = new Set<AuthStateListener>();

function readStoredSession(): E2EFirebaseSession | null {
  try {
    const raw = sessionStorage.getItem(E2E_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as E2EFirebaseSession;
    if (!parsed?.uid || !parsed?.token) return null;
    return parsed;
  } catch {
    return null;
  }
}

function persistSession(session: E2EFirebaseSession | null): void {
  try {
    if (!session) {
      sessionStorage.removeItem(E2E_SESSION_STORAGE_KEY);
      return;
    }
    sessionStorage.setItem(E2E_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // A blocked/absent sessionStorage simply means the session is not restored.
  }
}

function createMockUser(session: E2EFirebaseSession): MockUser {
  const timestamp = new Date().toISOString();
  const displayName = session.displayName || session.email;

  return {
    uid: session.uid,
    email: session.email,
    emailVerified: true,
    displayName,
    photoURL: null,
    providerId: 'google.com',
    isAnonymous: false,
    providerData: [
      {
        uid: session.uid,
        email: session.email,
        displayName,
        photoURL: null,
        providerId: 'google.com',
      },
    ],
    metadata: {
      creationTime: timestamp,
      lastSignInTime: timestamp,
    },
    async getIdToken() {
      return session.token;
    },
    async getIdTokenResult() {
      return {
        token: session.token,
        expirationTime: new Date(Date.now() + 3_600_000).toISOString(),
        authTime: timestamp,
        signInProvider: 'google.com',
        uid: session.uid,
        providerId: 'google.com',
        claims: {
          sub: session.uid,
          email: session.email,
          email_verified: true,
          name: displayName,
        },
      };
    },
    async reload() {
      // The synthetic identity is immutable for the lifetime of the test.
    },
    async delete() {
      persistSession(null);
    },
  };
}

function notifyAuthStateChanged(user: MockUser | null): void {
  for (const listener of [...listeners]) {
    try {
      listener(user);
    } catch {
      // A throwing listener must not break the auth state propagation.
    }
  }
}

export function getAuth(app?: unknown): MockAuth {
  if (!authInstance) {
    authInstance = { currentUser: null, name: 'auth', app };
    const stored = readStoredSession();
    if (stored) {
      authInstance.currentUser = createMockUser(stored);
    }
  }
  return authInstance;
}

export function onAuthStateChanged(
  auth: MockAuth,
  nextOrObserver?: AuthStateListener | { next?: AuthStateListener; error?: (error: Error) => void }
): () => void {
  const listener =
    typeof nextOrObserver === 'function' ? nextOrObserver : nextOrObserver?.next;
  if (!listener) return () => undefined;

  listeners.add(listener);
  // Firebase delivers the initial state asynchronously; mirror that so React
  // effects are not invoked during the render phase.
  queueMicrotask(() => {
    try {
      listener(auth.currentUser);
    } catch {
      // Ignore listener errors, as the real SDK surfaces them via the observer.
    }
  });

  return () => {
    listeners.delete(listener);
  };
}

export async function signInWithPopup(
  auth: MockAuth,
  provider?: { providerId?: string }
): Promise<MockUserCredential> {
  const bootstrap =
    typeof window !== 'undefined' ? window.__FAHAMNI_E2E_FIREBASE__ : undefined;
  const session = bootstrap?.session;

  if (!session?.uid || !session?.token) {
    const error = new Error(
      'FAHAMNI E2E Firebase mock: no bootstrap session found on window.__FAHAMNI_E2E_FIREBASE__.'
    ) as Error & { code?: string };
    error.code = 'auth/missing-e2e-session';
    throw error;
  }

  const user = createMockUser(session);
  auth.currentUser = user;
  persistSession(session);
  notifyAuthStateChanged(user);

  return { user, providerId: provider?.providerId ?? 'google.com' };
}

export async function signOut(auth: MockAuth): Promise<void> {
  auth.currentUser = null;
  persistSession(null);
  notifyAuthStateChanged(null);
}

export class GoogleAuthProvider {
  readonly providerId = 'google.com';
  private readonly params: Record<string, string> = {};

  setCustomParameters(params: Record<string, string>): this {
    Object.assign(this.params, params);
    return this;
  }

  getCustomParameters(): Record<string, string> {
    return { ...this.params };
  }
}
