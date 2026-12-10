import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { IdTokenVerifier, verifyFirebaseIdToken } from '../lib/firebase-admin.ts';
import { logger } from '../lib/logger.ts';
import {
  getOrCreateUserAccount,
  HydratedUserAccount,
  IdentityError,
  recordAuditLog,
  verifyActiveAdminAccount,
} from '../db/users.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  account?: HydratedUserAccount;
}

export const ADMIN_CONFIRM_HEADER = 'x-admin-confirm';

function classifyFirebaseAuthError(error: unknown): {
  status: number;
  code: string;
  message: string;
} {
  const errCode =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: string }).code)
      : '';

  if (errCode === 'auth/id-token-expired') {
    return {
      status: 401,
      code: 'TOKEN_EXPIRED',
      message: 'Your authentication session has expired. Please sign in again.',
    };
  }
  if (errCode === 'auth/id-token-revoked') {
    return {
      status: 401,
      code: 'SESSION_REVOKED',
      message: 'Your session has been revoked. Please sign in again.',
    };
  }
  if (errCode === 'auth/user-disabled') {
    return {
      status: 403,
      code: 'ACCOUNT_DISABLED',
      message: 'This account has been disabled.',
    };
  }
  if (errCode === 'auth/user-not-found') {
    return {
      status: 401,
      code: 'ACCOUNT_DELETED',
      message: 'This account is no longer available. Please sign in again.',
    };
  }

  return {
    status: 401,
    code: 'INVALID_TOKEN',
    message: 'Invalid or expired authentication session. Please sign in again.',
  };
}

function isTokenIssuedBeforeRevocation(
  decoded: DecodedIdToken,
  revokedAtIsoOrDate: string | Date | null
): boolean {
  if (!revokedAtIsoOrDate) return false;
  const revokedMs =
    revokedAtIsoOrDate instanceof Date
      ? revokedAtIsoOrDate.getTime()
      : Date.parse(revokedAtIsoOrDate);
  if (!Number.isFinite(revokedMs)) return false;

  const tokenIatSec = typeof decoded.iat === 'number' ? decoded.iat : 0;
  // Compare at second granularity so tokens minted strictly before revocation are rejected
  return tokenIatSec * 1000 < revokedMs;
}

/**
 * Factory for authentication middleware with injectable token verification for
 * deterministic security testing while defaulting to Firebase Admin SDK with
 * `checkRevoked = true` in production.
 */
export function createRequireAuthMiddleware(options?: {
  verifyIdToken?: IdTokenVerifier;
  optional?: boolean;
}) {
  const verifyToken = options?.verifyIdToken ?? verifyFirebaseIdToken;
  const allowAnonymous = options?.optional === true;

  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      if (allowAnonymous) {
        req.user = undefined;
        req.account = undefined;
        return next();
      }
      return res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'AUTH_REQUIRED',
      });
    }

    if (!authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Authentication required. Please sign in.',
        code: 'AUTH_REQUIRED',
      });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token || token.length > 8192) {
      return res.status(401).json({
        error: 'Authentication token is missing or malformed.',
        code: 'INVALID_TOKEN',
      });
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await verifyToken(token);
    } catch (error) {
      const classified = classifyFirebaseAuthError(error);
      void recordAuditLog({
        actorUid: null,
        action: `AUTH_REJECTED_${classified.code}`,
        entityType: 'auth_session',
        entityId: classified.code,
        metadata: {
          code: classified.code,
          status: classified.status,
          path: req.path,
          method: req.method,
        },
      }).catch(() => {});

      return res.status(classified.status).json({
        error: classified.message,
        code: classified.code,
      });
    }

    if (!decoded.uid || typeof decoded.uid !== 'string' || !decoded.uid.trim()) {
      return res.status(401).json({
        error: 'Invalid authentication token.',
        code: 'INVALID_TOKEN',
      });
    }

    if (!decoded.email || decoded.email_verified !== true) {
      void recordAuditLog({
        actorUid: null,
        action: 'AUTH_UNVERIFIED_EMAIL_REJECTED',
        entityType: 'auth_session',
        entityId: decoded.uid,
        metadata: {
          hasEmail: Boolean(decoded.email),
          emailVerified: decoded.email_verified === true,
          path: req.path,
        },
      });
      return res.status(403).json({
        error: 'A verified email address is required to access FAHAMNI.',
        code: 'EMAIL_NOT_VERIFIED',
      });
    }

    try {
      const account = await getOrCreateUserAccount({
        uid: decoded.uid,
        email: decoded.email,
        emailVerified: true,
        displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
        photoURL: typeof decoded.picture === 'string' ? decoded.picture : undefined,
      });

      if (!account.isActive) {
        void recordAuditLog({
          actorUid: account.uid,
          action: 'AUTH_DEACTIVATED_ACCESS_DENIED',
          entityType: 'profile',
          entityId: account.uid,
          metadata: { path: req.path, method: req.method },
        });
        return res.status(403).json({
          error: 'This account has been deactivated by an administrator.',
          code: 'ACCOUNT_DEACTIVATED',
        });
      }

      if (isTokenIssuedBeforeRevocation(decoded, account.tokensRevokedAt)) {
        void recordAuditLog({
          actorUid: account.uid,
          action: 'AUTH_REVOKED_SESSION_DENIED',
          entityType: 'profile',
          entityId: account.uid,
          metadata: { path: req.path, method: req.method },
        });
        return res.status(401).json({
          error: 'Your session has been revoked. Please sign in again.',
          code: 'SESSION_REVOKED',
        });
      }

      req.user = decoded;
      req.account = account;
      return next();
    } catch (error) {
      if (error instanceof IdentityError) {
        return res.status(error.statusCode).json({
          error: error.message,
          code: error.code,
        });
      }
      logger.error('auth_sync_error', { operation: 'requireAuth', error });
      return res.status(503).json({
        error: 'Unable to load user account right now. Please try again shortly.',
        code: 'ACCOUNT_SYNC_UNAVAILABLE',
      });
    }
  };
}

export const requireAuth = createRequireAuthMiddleware();
export const optionalAuth = createRequireAuthMiddleware({ optional: true });

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.account || !req.user) {
    return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
  }
  if (req.user.email_verified !== true) {
    return res.status(403).json({
      error: 'A verified email address is required for administrator access.',
      code: 'EMAIL_NOT_VERIFIED',
    });
  }
  if (!req.account.isActive || req.account.role !== 'ADMIN') {
    void recordAuditLog({
      actorUid: req.account.uid,
      action: 'ADMIN_ACCESS_DENIED',
      entityType: 'admin_route',
      entityId: req.path,
      metadata: {
        method: req.method,
        role: req.account.role,
        isActive: req.account.isActive,
      },
    });
    return res.status(403).json({
      error: 'Administrator privileges are required for this action.',
      code: 'ADMIN_REQUIRED',
    });
  }
  return next();
};

/**
 * Explicit authorization guard for sensitive administrator actions (role/status
 * changes, document deletion, quota overrides, official PDF uploads).
 *
 * Enforces:
 * 1. Fresh authoritative PostgreSQL verification that the actor is still an active ADMIN.
 * 2. Server-side token revocation check against `profiles.tokens_revoked_at`.
 * 3. Explicit caller intent confirmation via `X-Admin-Confirm: <actionName>` header
 *    (or `confirmAction: true` body flag).
 */
export function requireSensitiveAdminAction(actionName: string) {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.account || !req.user) {
      return res.status(401).json({ error: 'Authentication required.', code: 'AUTH_REQUIRED' });
    }

    try {
      const freshAdmin = await verifyActiveAdminAccount(req.account.uid);
      if (!freshAdmin.isActiveAdmin) {
        void recordAuditLog({
          actorUid: req.account.uid,
          action: 'ADMIN_SENSITIVE_ACTION_DENIED',
          entityType: 'admin_action',
          entityId: actionName,
          metadata: { reason: 'NOT_ACTIVE_ADMIN', path: req.path },
        });
        return res.status(403).json({
          error: 'Active administrator privileges are required for this sensitive action.',
          code: 'ADMIN_REQUIRED',
        });
      }

      if (isTokenIssuedBeforeRevocation(req.user, freshAdmin.tokensRevokedAt)) {
        return res.status(401).json({
          error: 'Your session has been revoked. Please sign in again.',
          code: 'SESSION_REVOKED',
        });
      }

      const rawConfirmHeader = req.headers[ADMIN_CONFIRM_HEADER];
      const headerConfirm =
        typeof rawConfirmHeader === 'string' ? rawConfirmHeader.trim() : '';
      const bodyConfirm =
        typeof req.body === 'object' &&
        req.body !== null &&
        (req.body as Record<string, unknown>).confirmAction === true;

      if (headerConfirm !== actionName && !bodyConfirm) {
        void recordAuditLog({
          actorUid: req.account.uid,
          action: 'ADMIN_SENSITIVE_ACTION_DENIED',
          entityType: 'admin_action',
          entityId: actionName,
          metadata: { reason: 'MISSING_EXPLICIT_CONFIRMATION', path: req.path },
        });
        return res.status(403).json({
          error: `Explicit administrator authorization is required for ${actionName}. Provide header ${ADMIN_CONFIRM_HEADER}: ${actionName}.`,
          code: 'ADMIN_CONFIRMATION_REQUIRED',
          requiredAction: actionName,
        });
      }

      return next();
    } catch (error) {
      logger.error('admin_auth_verification_error', { operation: 'verifySensitiveAdminAuthorization', error });
      return res.status(503).json({
        error: 'Unable to verify administrator authorization right now.',
        code: 'AUTH_CHECK_UNAVAILABLE',
      });
    }
  };
}
