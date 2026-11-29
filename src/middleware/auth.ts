import { Request, Response, NextFunction } from 'express';
import { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getOrCreateUserAccount, HydratedUserAccount } from '../db/users.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  account?: HydratedUserAccount;
}

export const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Authentication token is missing.' });
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email) {
      return res.status(403).json({ error: 'Verified email address is required.' });
    }

    const account = await getOrCreateUserAccount({
      uid: decoded.uid,
      email: decoded.email,
      displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
      photoURL: typeof decoded.picture === 'string' ? decoded.picture : undefined,
    });

    if (!account.isActive) {
      return res.status(403).json({ error: 'This account has been deactivated by an administrator.' });
    }

    req.user = decoded;
    req.account = account;
    return next();
  } catch (error) {
    console.error('Auth verification failed:', error);
    const isDbError = error instanceof Error && error.message.includes('Unable to load user account');
    return res.status(isDbError ? 503 : 401).json({
      error: isDbError ? error.message : 'Invalid or expired authentication session. Please sign in again.',
    });
  }
};

export const requireAdmin = (req: AuthRequest, res: Response, next: NextFunction) => {
  if (!req.account) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  if (req.account.role !== 'ADMIN') {
    return res.status(403).json({ error: 'Administrator privileges are required for this action.' });
  }
  return next();
};
