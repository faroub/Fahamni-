/**
 * Deterministic stand-in for the `firebase/app` module.
 *
 * This file is wired into the E2E bundle through a Vite `resolve.alias` entry
 * (see `vite.config.ts`). It is only ever bundled when the dedicated E2E build
 * runs (`FAHAMNI_E2E_BUILD=true`), so the production bundle keeps using the
 * real Firebase SDK.
 *
 * The mock deliberately exposes the smallest possible surface: the application
 * container is never used by the FAHAMNI frontend beyond `getAuth(app)`.
 */

export interface FirebaseAppMock {
  readonly name: string;
  readonly options: Record<string, unknown>;
}

const apps: FirebaseAppMock[] = [];

export function initializeApp(
  options?: Record<string, unknown>,
  name = '[DEFAULT]'
): FirebaseAppMock {
  const existing = apps.find((app) => app.name === name);
  if (existing) return existing;

  const app: FirebaseAppMock = {
    name,
    options: options ?? {},
  };
  apps.push(app);
  return app;
}

export function getApps(): FirebaseAppMock[] {
  return [...apps];
}

export function getApp(name = '[DEFAULT]'): FirebaseAppMock {
  const app = apps.find((candidate) => candidate.name === name);
  if (!app) {
    throw new Error(`Firebase App named '${name}' does not exist.`);
  }
  return app;
}

export async function deleteApp(app: FirebaseAppMock): Promise<void> {
  const index = apps.indexOf(app);
  if (index >= 0) apps.splice(index, 1);
}
