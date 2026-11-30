import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import { auth, googleAuthProvider } from '../lib/firebase';
import { apiFetch } from '../lib/api';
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
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  completeOnboarding: (payload: OnboardingPayload) => Promise<void>;
  saveStudentProfile: (updated: StudentProfile, preferredLang?: UiLang) => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

function planDisplayMeta(tier: PlanTier): { planName: string; planPrice: string; quotaPct: number } {
  if (tier === 'PREMIUM') {
    return { planName: 'FAHAMNI Premium', planPrice: '3,500 DZD / mois', quotaPct: 12 };
  }
  if (tier === 'STUDENT_PRO') {
    return { planName: 'Student Pro', planPrice: '1,500 DZD / mois', quotaPct: 35 };
  }
  return { planName: 'Plan Gratuit', planPrice: '0 DZD / mois', quotaPct: 68 };
}

export function accountToStudentProfile(account: ServerUserAccount): StudentProfile {
  const parts = account.fullName.trim().split(/\s+/);
  const shortName =
    parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0] || 'Étudiant';
  const planMeta = planDisplayMeta(account.studentProfile.planTier);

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
    aiQuotaPercent: planMeta.quotaPct,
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
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);

  const hydrateAccount = useCallback(async () => {
    const res = await apiFetch('/api/me');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Unable to synchronize user profile.') as Error & {
        code?: string;
        status?: number;
      };
      err.code = typeof data.code === 'string' ? data.code : undefined;
      err.status = res.status;
      throw err;
    }
    setAccount(data.account as ServerUserAccount);
  }, []);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setFirebaseUser(user);
      if (!user) {
        setAccount(null);
        setLoading(false);
        return;
      }

      setLoading(true);
      setAuthError(null);
      try {
        await hydrateAccount();
      } catch (err) {
        const typedErr = err as Error & { code?: string; status?: number };
        const message = typedErr instanceof Error ? typedErr.message : 'Unable to load account.';
        setAuthError(message);
        setAccount(null);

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
          setFirebaseUser(null);
        }
      } finally {
        setLoading(false);
      }
    });

    return () => unsub();
  }, [hydrateAccount]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    try {
      await signInWithPopup(auth, googleAuthProvider);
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
  }, []);

  const logout = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
    setAccount(null);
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
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to save onboarding details.');
    }
    setAccount(data.account as ServerUserAccount);
  }, []);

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
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Failed to update profile.');
    }
    setAccount(data.account as ServerUserAccount);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        account,
        loading,
        authError,
        signInWithGoogle,
        logout,
        refreshAccount,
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
