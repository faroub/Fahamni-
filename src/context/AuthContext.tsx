import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import {
  apiFetch,
  parseApiJson,
  resetTerminalSessionErrorFlag,
  setGlobalSessionErrorListener,
} from '../lib/api';
import { computeAiQuotaPercent, localizePlanMeta } from '../lib/i18n';
import { subscribeStudyProgressUpdated } from '../lib/studyProgressEvents';
import { EducationLevel, PlanTier, StudentProfile, UiLang, UserRole } from '../types';

export interface ServerUserAccount {
  uid: string;
  email: string;
  fullName: string;
  arabicName: string;
  avatarUrl: string | null;
  role: UserRole;
  preferredLang: UiLang;
  isActive: boolean;
  studentProfile: {
    id: number;
    educationLevel: EducationLevel;
    academicYear: string;
    branch: string;
    wilaya: string;
    lycee: string;
    examCenter: string;
    matricule: string;
    phone: string;
    dailyGoalMinutes: number;
    studyStreakDays: number;
    targetGrade: number;
    preferredDialect: 'mixte' | 'french' | 'arabic';
    pedagogicStyle: 'rigorous' | 'socratic' | 'concise';
    autoOcrBareme: boolean;
    darkFormulaMode: boolean;
    notifications: {
      onecDates: boolean;
      weeklyAnalytics: boolean;
      ebbinghausReminders: boolean;
      wilayaRankings: boolean;
    };
    creditsDzd: number;
    planTier: PlanTier;
    onboardingCompleted: boolean;
  };
}

export interface LiveAiUsage {
  usedToday: number;
  dailyLimit: number;
  remaining: number;
  isUnlimited: boolean;
}

export interface OnboardingPayload {
  fullName: string;
  arabicName: string;
  preferredLang: UiLang;
  educationLevel: EducationLevel;
  academicYear: string;
  branch: string;
  wilaya: string;
  lycee: string;
  dailyGoalMinutes: number;
  targetGrade: number;
  preferredDialect: 'mixte' | 'french' | 'arabic';
  pedagogicStyle: 'rigorous' | 'socratic' | 'concise';
}

interface AuthContextValue {
  firebaseUser: User | null;
  account: ServerUserAccount | null;
  aiUsage: LiveAiUsage | null;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  refreshAiQuota: () => Promise<void>;
  completeOnboarding: (payload: OnboardingPayload) => Promise<void>;
  saveStudentProfile: (updated: StudentProfile, preferredLang?: UiLang) => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function accountToStudentProfile(
  account: ServerUserAccount,
  aiUsage: LiveAiUsage | null = null,
  uiLang: UiLang = 'fr'
): StudentProfile {
  const parts = account.fullName.trim().split(/\s+/);
  const shortName =
    parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0] || 'Étudiant';
  const planMeta = localizePlanMeta(account.studentProfile.planTier, uiLang);
  const aiQuotaPercent = aiUsage
    ? computeAiQuotaPercent(aiUsage.usedToday, aiUsage.dailyLimit, aiUsage.isUnlimited)
    : 0;

  return {
    fullName: account.fullName,
    arabicName: account.arabicName,
    shortName,
    email: account.email,
    phone: account.studentProfile.phone,
    wilaya: account.studentProfile.wilaya,
    lycee: account.studentProfile.lycee,
    examCenter: account.studentProfile.examCenter,
    matricule: account.studentProfile.matricule,
    branch: account.studentProfile.branch,
    creditsDzd: account.studentProfile.creditsDzd,
    planName: planMeta.planName,
    planPrice: planMeta.planPrice,
    aiQuotaPercent,
    aiUsedToday: aiUsage?.usedToday,
    aiDailyLimit: aiUsage?.dailyLimit,
    aiIsUnlimited: aiUsage?.isUnlimited,
    targetGrade: account.studentProfile.targetGrade,
    preferredDialect: account.studentProfile.preferredDialect,
    pedagogicStyle: account.studentProfile.pedagogicStyle,
    autoOcrBareme: account.studentProfile.autoOcrBareme,
    darkFormulaMode: account.studentProfile.darkFormulaMode,
    notifications: account.studentProfile.notifications,
    role: account.role,
    educationLevel: account.studentProfile.educationLevel,
    academicYear: account.studentProfile.academicYear,
    dailyGoalMinutes: account.studentProfile.dailyGoalMinutes,
    studyStreakDays: account.studentProfile.studyStreakDays,
    planTier: account.studentProfile.planTier,
    onboardingCompleted: account.studentProfile.onboardingCompleted,
    avatarUrl: account.avatarUrl ?? undefined,
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [account, setAccount] = useState<ServerUserAccount | null>(null);
  const [aiUsage, setAiUsage] = useState<LiveAiUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const authSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    setGlobalSessionErrorListener((error) => {
      if (!mountedRef.current) return;

      const userMsg =
        error.code === 'ACCOUNT_DEACTIVATED'
          ? 'Votre compte a été désactivé par l’administration.'
          : error.code === 'EMAIL_NOT_VERIFIED'
            ? 'Votre adresse e-mail n’est pas vérifiée.'
            : 'Votre session a expiré ou a été révoquée. Veuillez vous reconnecter.';

      setAuthError(userMsg);
      setAccount(null);
      setAiUsage(null);

      void signOut(auth).catch(() => {});
    });

    return () => {
      mountedRef.current = false;
      setGlobalSessionErrorListener(null);
    };
  }, []);

  const refreshAiQuota = useCallback(async () => {
    if (!auth.currentUser) {
      if (mountedRef.current) setAiUsage(null);
      return;
    }
    try {
      const res = await apiFetch('/api/tutor/conversations?limit=1');
      const { data, errorMessage } = await parseApiJson<{
        usage?: Partial<LiveAiUsage>;
      }>(res);
      if (errorMessage || !data?.usage || !mountedRef.current) return;
      const u = data.usage;
      if (typeof u.usedToday === 'number' && typeof u.dailyLimit === 'number') {
        setAiUsage({
          usedToday: u.usedToday,
          dailyLimit: u.dailyLimit,
          remaining: typeof u.remaining === 'number' ? u.remaining : Math.max(0, u.dailyLimit - u.usedToday),
          isUnlimited: Boolean(u.isUnlimited),
        });
      }
    } catch {
      // Non-blocking quota refresh; keeps last known value rather than fabricating numbers
    }
  }, []);

  const hydrateAccount = useCallback(async () => {
    const res = await apiFetch('/api/me');
    const { data, errorMessage, code } = await parseApiJson<{
      account?: ServerUserAccount;
      error?: string;
      code?: string;
    }>(res, 'Unable to synchronize user profile.');
    if (errorMessage || !data?.account) {
      const err = new Error(errorMessage || 'Unable to synchronize user profile.') as Error & {
        code?: string;
        status?: number;
      };
      err.code = code;
      err.status = res.status;
      throw err;
    }
    if (mountedRef.current) {
      setAuthError(null);
      setAccount(data.account);
    }
    void refreshAiQuota();
  }, [refreshAiQuota]);

  useEffect(() => {
    const unsubscribe = subscribeStudyProgressUpdated((detail) => {
      if (detail.aiUsage && typeof detail.aiUsage.usedToday === 'number' && typeof detail.aiUsage.dailyLimit === 'number') {
        setAiUsage({
          usedToday: detail.aiUsage.usedToday,
          dailyLimit: detail.aiUsage.dailyLimit,
          remaining:
            typeof detail.aiUsage.remaining === 'number'
              ? detail.aiUsage.remaining
              : Math.max(0, detail.aiUsage.dailyLimit - detail.aiUsage.usedToday),
          isUnlimited: Boolean(detail.aiUsage.isUnlimited),
        });
        return;
      }
      if (detail.source === 'ai_quota' || detail.source === 'goal_update') {
        void refreshAiQuota();
      }
    });
    return unsubscribe;
  }, [refreshAiQuota]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      const seq = ++authSeqRef.current;
      if (!mountedRef.current) return;

      setFirebaseUser(user);
      if (!user) {
        if (typeof window !== 'undefined' && (window as any).__E2E_MOCK_BEARER_TOKEN__) {
          const mockToken = String((window as any).__E2E_MOCK_BEARER_TOKEN__);
          const mockUid = String((window as any).__E2E_MOCK_UID__ || 'qa-e2e-student');
          (auth as any).currentUser = {
            uid: mockUid,
            email: `${mockUid}@fahamni.test`,
            getIdToken: async () => mockToken,
          };
          setFirebaseUser((auth as any).currentUser);
          setLoading(true);
          try {
            await hydrateAccount();
          } catch (err) {
            if (!mountedRef.current || seq !== authSeqRef.current) return;
            const typedErr = err as Error & { code?: string; status?: number };
            setAuthError(typedErr instanceof Error ? typedErr.message : 'Unable to load account.');
            setAccount(null);
            setAiUsage(null);
          } finally {
            if (mountedRef.current && seq === authSeqRef.current) {
              setLoading(false);
            }
          }
          return;
        }

        resetTerminalSessionErrorFlag();
        setAccount(null);
        setAiUsage(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setAuthError(null);
      try {
        await hydrateAccount();
      } catch (err) {
        if (!mountedRef.current || seq !== authSeqRef.current) return;
        const typedErr = err as Error & { code?: string; status?: number };
        const message = typedErr instanceof Error ? typedErr.message : 'Unable to load account.';
        setAuthError(message);
        setAccount(null);
        setAiUsage(null);

        // Terminate stale client session cleanly if server rejected due to deactivation,
        // revocation, deletion, disability, or unverified email.
        const terminalCodes = new Set([
          'ACCOUNT_DEACTIVATED',
          'ACCOUNT_DISABLED',
          'ACCOUNT_DELETED',
          'SESSION_REVOKED',
          'EMAIL_NOT_VERIFIED',
          'IDENTITY_EMAIL_CONFLICT',
        ]);
        if (typedErr?.code && terminalCodes.has(typedErr.code)) {
          await signOut(auth).catch(() => {});
          if (mountedRef.current && seq === authSeqRef.current) {
            setFirebaseUser(null);
          }
        }
      } finally {
        if (mountedRef.current && seq === authSeqRef.current) {
          setLoading(false);
        }
      }
    });

    return () => unsub();
  }, [hydrateAccount]);

  const signInWithGoogle = useCallback(async () => {
    resetTerminalSessionErrorFlag();
    setAuthError(null);
    try {
      if (typeof window !== 'undefined' && (window as any).__E2E_MOCK_BEARER_TOKEN__) {
        const mockToken = String((window as any).__E2E_MOCK_BEARER_TOKEN__);
        const mockUid = String((window as any).__E2E_MOCK_UID__ || 'qa-e2e-student');
        (auth as any).currentUser = {
          uid: mockUid,
          email: `${mockUid}@fahamni.test`,
          getIdToken: async () => mockToken,
        };
        setFirebaseUser((auth as any).currentUser);
        await hydrateAccount();
        return;
      }

      const credential = await signInWithPopup(auth, googleAuthProvider);
      if (credential.user) {
        await credential.user.getIdToken(true);
        await hydrateAccount();
      }
    } catch (err: unknown) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
      if (code === 'auth/popup-closed-by-user') {
        setAuthError('Sign-in popup was closed before completing authentication.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Your browser blocked the sign-in popup. Please allow popups for this page and retry.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      }
    }
  }, [hydrateAccount]);

  const logout = useCallback(async () => {
    resetTerminalSessionErrorFlag();
    setAuthError(null);
    if (typeof window !== 'undefined' && (window as any).__E2E_MOCK_BEARER_TOKEN__) {
      delete (window as any).__E2E_MOCK_BEARER_TOKEN__;
      delete (window as any).__E2E_MOCK_UID__;
      (auth as any).currentUser = null;
    }
    try {
      await signOut(auth);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to sign out cleanly.');
    } finally {
      setAccount(null);
      setAiUsage(null);
      setFirebaseUser(null);
    }
  }, []);

  const refreshAccount = useCallback(async () => {
    if (!auth.currentUser) return;
    await hydrateAccount();
  }, [hydrateAccount]);

  const completeOnboarding = useCallback(async (payload: OnboardingPayload) => {
    const res = await apiFetch('/api/me/onboarding', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    const { data, errorMessage } = await parseApiJson<{ account?: ServerUserAccount }>(
      res,
      'Failed to save onboarding details.'
    );
    if (errorMessage || !data?.account) {
      throw new Error(errorMessage || 'Failed to save onboarding details.');
    }
    setAccount(data.account);
    void refreshAiQuota();
  }, [refreshAiQuota]);

  const saveStudentProfile = useCallback(async (updated: StudentProfile, preferredLang?: UiLang) => {
    const res = await apiFetch('/api/me/profile', {
      method: 'PUT',
      body: JSON.stringify({
        fullName: updated.fullName,
        arabicName: updated.arabicName,
        preferredLang,
        educationLevel: updated.educationLevel,
        academicYear: updated.academicYear,
        branch: updated.branch,
        wilaya: updated.wilaya,
        lycee: updated.lycee,
        examCenter: updated.examCenter,
        matricule: updated.matricule,
        phone: updated.phone,
        dailyGoalMinutes: updated.dailyGoalMinutes,
        targetGrade: updated.targetGrade,
        preferredDialect: updated.preferredDialect,
        pedagogicStyle: updated.pedagogicStyle,
        autoOcrBareme: updated.autoOcrBareme,
        darkFormulaMode: updated.darkFormulaMode,
        notifications: updated.notifications,
      }),
    });
    const { data, errorMessage } = await parseApiJson<{ account?: ServerUserAccount }>(
      res,
      'Failed to update profile.'
    );
    if (errorMessage || !data?.account) {
      throw new Error(errorMessage || 'Failed to update profile.');
    }
    setAccount(data.account);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        account,
        aiUsage,
        loading,
        authError,
        signInWithGoogle,
        logout,
        refreshAccount,
        refreshAiQuota,
        completeOnboarding,
        saveStudentProfile,
        clearAuthError: () => setAuthError(null),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
