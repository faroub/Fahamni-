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

export const FIREBASE_EXPECTED_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

const ADMIN_API_UNAVAILABLE_CODES = new Set([
  'auth/internal-error',
  'auth/insufficient-permission',
  'app/invalid-credential',
  'app/network-error',
]);

let firebaseRevocationApiAvailable: boolean | null = null;
let revocationFallbackWarned = false;

function extractErrorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: string }).code)
    : '';
}

function isRevocationApiUnavailableError(error: unknown): boolean {
  const code = extractErrorCode(error);
  if (ADMIN_API_UNAVAILABLE_CODES.has(code)) {
    return true;
  }
  const msg = error instanceof Error ? error.message : '';
  return (
    msg.includes('identitytoolkit.googleapis.com') ||
    msg.includes('Could not load the default credentials') ||
    msg.includes('Unable to detect a Project Id')
  );
}

export interface FirebaseAdminAuthLike {
  verifyIdToken: (idToken: string, checkRevoked?: boolean) => Promise<DecodedIdToken>;
  getUser: (uid: string) => Promise<{
    disabled?: boolean;
    tokensValidAfterTime?: string;
  }>;
}

/**
 * Cryptographically verifies a Firebase ID token against Google's rotating public
 * x509 certificates (`exp`, `iat`, `iss`, `aud`, and `sub`/`uid`), and enforces
 * Firebase-side revocation/disabled checks whenever Identity Toolkit Admin API
 * credentials are available in the runtime environment.
 *
 * When running in environments without IAM credentials for the Firebase project
 * (e.g. Cloud Run / preview containers bound to a different GCP project), the
 * cryptographic JWT verification still runs strictly and `requireAuth` continues
 * to enforce authoritative deactivation (`profiles.is_active`) and session
 * revocation (`profiles.tokens_revoked_at`) in PostgreSQL on every request.
 */
export async function verifyFirebaseIdToken(
  token: string,
  authClient: FirebaseAdminAuthLike = adminAuth
): Promise<DecodedIdToken> {
  // 1. Strict cryptographic verification of RS256 signature, expiry, issuer, and audience
  const decoded = await authClient.verifyIdToken(token, false);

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

  if (decoded.iss && decoded.iss !== FIREBASE_EXPECTED_ISSUER) {
    const err = new Error('Firebase ID token issuer does not match configured project.') as Error & {
      code?: string;
    };
    err.code = 'auth/argument-error';
    throw err;
  }

  // 2. Enforce Firebase-side disabled/revoked status when Identity Toolkit Admin API is reachable
  const useDefaultClient = authClient === adminAuth;
  const shouldCheckFirebaseRevocation =
    process.env.FIREBASE_CHECK_REVOKED !== 'false' &&
    (!useDefaultClient || firebaseRevocationApiAvailable !== false);

  if (shouldCheckFirebaseRevocation) {
    try {
      const userRecord = await authClient.getUser(decoded.uid);
      if (useDefaultClient) {
        firebaseRevocationApiAvailable = true;
      }

      if (userRecord.disabled) {
        const err = new Error('The user record is disabled.') as Error & { code?: string };
        err.code = 'auth/user-disabled';
        throw err;
      }

      if (userRecord.tokensValidAfterTime) {
        const validAfterSec = Math.floor(Date.parse(userRecord.tokensValidAfterTime) / 1000);
        const tokenAuthTimeSec =
          typeof decoded.auth_time === 'number'
            ? decoded.auth_time
            : typeof decoded.iat === 'number'
              ? decoded.iat
              : 0;
        if (Number.isFinite(validAfterSec) && tokenAuthTimeSec < validAfterSec) {
          const err = new Error('Firebase ID token has been revoked.') as Error & {
            code?: string;
          };
          err.code = 'auth/id-token-revoked';
          throw err;
        }
      }
    } catch (error) {
      if (isRevocationApiUnavailableError(error)) {
        if (useDefaultClient) {
          firebaseRevocationApiAvailable = false;
          if (!revocationFallbackWarned) {
            revocationFallbackWarned = true;
            console.warn(
              `Firebase Identity Toolkit Admin API is unavailable in this runtime (${extractErrorCode(error) || 'credential_unavailable'}); enforcing cryptographic ID token verification plus PostgreSQL session revocation.`
            );
          }
        }
      } else {
        throw error;
      }
    }
  }

  return decoded;
}

/**
 * Best-effort revocation of Firebase refresh tokens for a deactivated or demoted user.
 * Fails silently for ephemeral/non-Firebase test accounts while logging unexpected errors.
 */
export async function revokeFirebaseUserSessions(uid: string): Promise<boolean> {
  if (firebaseRevocationApiAvailable === false) {
    return false;
  }
  try {
    await adminAuth.revokeRefreshTokens(uid);
    return true;
  } catch (err) {
    const code = extractErrorCode(err);
    if (isRevocationApiUnavailableError(err)) {
      firebaseRevocationApiAvailable = false;
    } else if (code !== 'auth/user-not-found') {
      console.warn(`Firebase refresh token revocation skipped/failed for ${uid}: ${code || 'unknown'}`);
    }
    return false;
  }
}
