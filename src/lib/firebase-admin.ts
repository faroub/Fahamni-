import { initializeApp, getApps } from 'firebase-admin/app';
import { DecodedIdToken, getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const rawProjectId =
  typeof firebaseConfig?.projectId === 'string' ? firebaseConfig.projectId.trim() : '';

if (!rawProjectId) {
  throw new Error(
    'Firebase Admin initialization failed: projectId is missing in firebase-applet-config.json.'
  );
}

export const FIREBASE_PROJECT_ID = rawProjectId;

if (!getApps().length) {
  initializeApp({
    projectId: FIREBASE_PROJECT_ID,
  });
}

export const adminAuth = getAuth();

export type IdTokenVerifier = (token: string) => Promise<DecodedIdToken>;

/**
 * Verifies a Firebase ID token with revocation checking enabled (`checkRevoked = true`),
 * ensuring disabled, deleted, and revoked accounts are rejected immediately.
 * Also validates audience/project binding and non-empty UID.
 */
export async function verifyFirebaseIdToken(token: string): Promise<DecodedIdToken> {
  const decoded = await adminAuth.verifyIdToken(token, true);

  if (!decoded.uid || typeof decoded.uid !== 'string' || decoded.uid.trim().length === 0) {
    const err = new Error('Invalid Firebase ID token: missing subject UID.') as Error & {
      code?: string;
    };
    err.code = 'auth/invalid-id-token';
    throw err;
  }

  if (decoded.aud !== FIREBASE_PROJECT_ID) {
    const err = new Error('Firebase ID token audience does not match configured project.') as Error & {
      code?: string;
    };
    err.code = 'auth/argument-error';
    throw err;
  }

  return decoded;
}

/**
 * Best-effort revocation of Firebase refresh tokens for a deactivated or demoted user.
 * Fails silently for ephemeral/non-Firebase test accounts while logging unexpected errors.
 */
export async function revokeFirebaseUserSessions(uid: string): Promise<boolean> {
  try {
    await adminAuth.revokeRefreshTokens(uid);
    return true;
  } catch (err) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: string }).code)
        : '';
    if (code !== 'auth/user-not-found') {
      console.warn(`Firebase refresh token revocation skipped/failed for ${uid}: ${code || 'unknown'}`);
    }
    return false;
  }
}
