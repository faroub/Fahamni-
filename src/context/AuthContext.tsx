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
import { getParsedStorageItem, setParsedStorageItem } from '../lib/browserStorage';
import { z } from 'zod';
import { EducationLevel, PlanTier, StudentProfile, UiLang, UserRole } from '../types';

const UI_LANG_STORAGE_KEY = 'fahamni_ui_lang';
const uiLangSchema = z.enum(['ar', 'fr', 'en']);

function getInitialUiLang(): UiLang {
  return getParsedStorageItem('localStorage', UI_LANG_STORAGE_KEY, uiLangSchema) ?? 'ar';
}

function getSessionErrorMessage(code: string, uiLang: UiLang): string {
  const messages: Record<UiLang, Record<string, string>> = {
    ar: {
      ACCOUNT_DEACTIVATED: 'تم تعطيل حسابك من قبل الإدارة.',
      ACCOUNT_DISABLED: 'تم تعطيل حسابك.',
      ACCOUNT_DELETED: 'لم يعد هذا الحساب متاحاً.',
      EMAIL_NOT_VERIFIED: 'لم يتم التحقق من عنوان بريدك الإلكتروني.',
      IDENTITY_EMAIL_CONFLICT: 'يتعذر ربط حساب Google بهذا البريد الإلكتروني.',
      SESSION_REVOKED: 'تم إلغاء جلستك. يرجى تسجيل الدخول مجدداً.',
      default: 'انتهت صلاحية جلستك أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.',
    },
    fr: {
      ACCOUNT_DEACTIVATED: 'Votre compte a été désactivé par l’administration.',
      ACCOUNT_DISABLED: 'Votre compte est désactivé.',
      ACCOUNT_DELETED: 'Ce compte n’est plus disponible.',
      EMAIL_NOT_VERIFIED: 'Votre adresse e-mail n’est pas vérifiée.',
      IDENTITY_EMAIL_CONFLICT: 'Impossible de lier ce compte Google à cette adresse e-mail.',
      SESSION_REVOKED: 'Votre session a été révoquée. Veuillez vous reconnecter.',
      default: 'Votre session a expiré ou a été révoquée. Veuillez vous reconnecter.',
    },
    en: {
      ACCOUNT_DEACTIVATED: 'Your account has been deactivated by an administrator.',
      ACCOUNT_DISABLED: 'Your account has been disabled.',
      ACCOUNT_DELETED: 'This account is no longer available.',
      EMAIL_NOT_VERIFIED: 'Your email address has not been verified.',
      IDENTITY_EMAIL_CONFLICT: 'This Google account cannot be linked to this email address.',
      SESSION_REVOKED: 'Your session has been revoked. Please sign in again.',
      default: 'Your session has expired or been revoked. Please sign in again.',
    },
  };
  return messages[uiLang][code] ?? `${messages[uiLang].default} (${code || 'UNKNOWN'})`;
}

function getSignInErrorMessage(code: string, uiLang: UiLang): string {
  const messages: Record<UiLang, Record<string, string>> = {
    ar: {
      'auth/popup-closed-by-user': 'تم إغلاق نافذة تسجيل الدخول قبل إتمام المصادقة.',
      'auth/popup-blocked': 'منع المتصفح نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة لهذا الموقع ثم أعد المحاولة.',
      'auth/unauthorized-domain': 'هذا النطاق غير مصرح به في إعدادات المصادقة في Firebase.',
      'auth/network-request-failed': 'تعذر الاتصال بخدمة تسجيل الدخول. تحقق من اتصالك بالإنترنت ثم أعد المحاولة.',
      'auth/too-many-requests': 'تم إجراء محاولات كثيرة. يرجى الانتظار قليلاً ثم المحاولة مجدداً.',
      'auth/operation-not-allowed': 'تسجيل الدخول باستخدام Google غير مفعل في إعدادات Firebase.',
      default: 'تعذر تسجيل الدخول باستخدام Google.',
    },
    fr: {
      'auth/popup-closed-by-user': 'La fenêtre de connexion a été fermée avant la fin de l’authentification.',
      'auth/popup-blocked': 'Votre navigateur a bloqué la fenêtre de connexion. Autorisez les fenêtres contextuelles pour ce site puis réessayez.',
      'auth/unauthorized-domain': 'Ce domaine n’est pas autorisé dans les paramètres d’authentification Firebase.',
      'auth/network-request-failed': 'Connexion au service de connexion impossible. Vérifiez votre accès Internet puis réessayez.',
      'auth/too-many-requests': 'Trop de tentatives. Veuillez patienter avant de réessayer.',
      'auth/operation-not-allowed': 'La connexion avec Google n’est pas activée dans les paramètres Firebase.',
      default: 'La connexion avec Google a échoué.',
    },
    en: {
      'auth/popup-closed-by-user': 'The sign-in popup was closed before authentication completed.',
      'auth/popup-blocked': 'Your browser blocked the sign-in popup. Allow popups for this site and try again.',
      'auth/unauthorized-domain': 'This domain is not authorized in Firebase Authentication settings.',
      'auth/network-request-failed': 'Could not connect to the sign-in service. Check your internet connection and try again.',
      'auth/too-many-requests': 'There have been too many attempts. Please wait and try again.',
      'auth/operation-not-allowed': 'Google sign-in is not enabled in Firebase settings.',
      default: 'Google sign-in failed.',
    },
  };
  return messages[uiLang][code] ?? `${messages[uiLang].default} (${code || 'UNKNOWN'})`;
}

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
  uiLang: UiLang;
  aiUsage: LiveAiUsage | null;
  loading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshAccount: () => Promise<void>;
  refreshAiQuota: () => Promise<void>;
  completeOnboarding: (payload: OnboardingPayload) => Promise<void>;
  saveStudentProfile: (updated: StudentProfile, preferredLang?: UiLang) => Promise<void>;
  setUiLang: (lang: UiLang) => void;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function accountToStudentProfile(
  account: ServerUserAccount,
  aiUsage: LiveAiUsage | null = null,
  uiLang: UiLang = 'fr'
): StudentProfile {
  // Defensive: /api/me must always carry a student profile, but a stale or
  // partial response must not crash the app (e.g. on language change).
  const sp = account.studentProfile ?? {
    phone: '',
    wilaya: '',
    lycee: '',
    examCenter: '',
    matricule: '',
    branch: '',
    creditsDzd: 0,
    targetGrade: 0,
    preferredDialect: 'mixte',
    pedagogicStyle: 'rigorous',
    autoOcrBareme: true,
    darkFormulaMode: false,
    notifications: {},
    educationLevel: 'BAC',
    academicYear: '3AS',
    dailyGoalMinutes: 90,
    studyStreakDays: 0,
    planTier: 'FREE',
    onboardingCompleted: false,
  } as unknown as StudentProfile;
  const parts = account.fullName.trim().split(/\s+/);
  const shortName =
    parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : parts[0] || 'Étudiant';
  const planMeta = localizePlanMeta(sp.planTier, uiLang);
  const aiQuotaPercent = aiUsage
    ? computeAiQuotaPercent(aiUsage.usedToday, aiUsage.dailyLimit, aiUsage.isUnlimited)
    : 0;

  return {
    fullName: account.fullName,
    arabicName: account.arabicName,
    shortName,
    email: account.email,
    phone: sp.phone,
    wilaya: sp.wilaya,
    lycee: sp.lycee,
    examCenter: sp.examCenter,
    matricule: sp.matricule,
    branch: sp.branch,
    creditsDzd: sp.creditsDzd,
    planName: planMeta.planName,
    planPrice: planMeta.planPrice,
    aiQuotaPercent,
    aiUsedToday: aiUsage?.usedToday,
    aiDailyLimit: aiUsage?.dailyLimit,
    aiIsUnlimited: aiUsage?.isUnlimited,
    targetGrade: sp.targetGrade,
    preferredDialect: sp.preferredDialect,
    pedagogicStyle: sp.pedagogicStyle,
    autoOcrBareme: sp.autoOcrBareme,
    darkFormulaMode: sp.darkFormulaMode,
    notifications: sp.notifications,
    role: account.role,
    educationLevel: sp.educationLevel,
    academicYear: sp.academicYear,
    dailyGoalMinutes: sp.dailyGoalMinutes,
    studyStreakDays: sp.studyStreakDays,
    planTier: sp.planTier,
    onboardingCompleted: sp.onboardingCompleted,
    avatarUrl: account.avatarUrl ?? undefined,
  };
}

const DEFAULT_STUDENT_PROFILE: ServerUserAccount['studentProfile'] = {
  id: 0,
  educationLevel: 'BAC',
  academicYear: '3AS',
  branch: '',
  wilaya: '',
  lycee: '',
  examCenter: '',
  matricule: '',
  phone: '',
  dailyGoalMinutes: 90,
  studyStreakDays: 0,
  targetGrade: 0,
  preferredDialect: 'mixte',
  pedagogicStyle: 'rigorous',
  autoOcrBareme: true,
  darkFormulaMode: false,
  notifications: {
    onecDates: false,
    weeklyAnalytics: false,
    ebbinghausReminders: false,
    wilayaRankings: false,
  },
  creditsDzd: 0,
  planTier: 'FREE',
  onboardingCompleted: false,
};


function normalizeAccount(account: ServerUserAccount): ServerUserAccount {
  return {
    ...account,
    studentProfile: account.studentProfile ?? DEFAULT_STUDENT_PROFILE,
  };
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [account, setAccount] = useState<ServerUserAccount | null>(null);
  const [uiLang, setUiLangState] = useState<UiLang>(getInitialUiLang);
  const [aiUsage, setAiUsage] = useState<LiveAiUsage | null>(null);
  const [loading, setLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const authSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const setUiLang = useCallback((lang: UiLang) => {
    setUiLangState(lang);
    setParsedStorageItem('localStorage', UI_LANG_STORAGE_KEY, uiLangSchema, lang);
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    setGlobalSessionErrorListener((error) => {
      if (!mountedRef.current) return;

      setAuthError(getSessionErrorMessage(error.code, uiLang));
      setAccount(null);
      setAiUsage(null);

      void signOut(auth).catch(() => {});
    });

    return () => {
      mountedRef.current = false;
      setGlobalSessionErrorListener(null);
    };
  }, [uiLang]);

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
    }>(
      res,
      uiLang === 'ar'
        ? 'تعذر مزامنة ملف المستخدم.'
        : uiLang === 'fr'
          ? 'Impossible de synchroniser le profil utilisateur.'
          : 'Unable to synchronize user profile.'
    );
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
      setAccount(normalizeAccount(data.account));
      setUiLang(data.account.preferredLang);
    }
    void refreshAiQuota();
  }, [refreshAiQuota, setUiLang, uiLang]);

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
        const message = typedErr.code
          ? getSessionErrorMessage(typedErr.code, uiLang)
          : uiLang === 'ar'
            ? 'تعذر تحميل الحساب. يرجى إعادة المحاولة.'
            : uiLang === 'fr'
              ? 'Impossible de charger le compte. Veuillez réessayer.'
              : 'Unable to load the account. Please try again.';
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
  }, [hydrateAccount, uiLang]);

  const signInWithGoogle = useCallback(async () => {
    resetTerminalSessionErrorFlag();
    setAuthError(null);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      if (credential.user) {
        await credential.user.getIdToken(true);
        await hydrateAccount();
      }
    } catch (err: unknown) {
      const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: string }).code) : '';
      setAuthError(getSignInErrorMessage(code, uiLang));
    }
  }, [hydrateAccount, uiLang]);

  const logout = useCallback(async () => {
    resetTerminalSessionErrorFlag();
    setAuthError(null);
    try {
      await signOut(auth);
    } catch (err) {
      const fallback =
        uiLang === 'ar'
          ? 'تعذر تسجيل الخروج بشكل صحيح.'
          : uiLang === 'fr'
            ? 'La déconnexion a échoué.'
            : 'Failed to sign out.';
      setAuthError(err instanceof Error ? `${fallback} (${err.name})` : fallback);
    } finally {
      setAccount(null);
      setAiUsage(null);
      setFirebaseUser(null);
    }
  }, [uiLang]);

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
    setAccount(normalizeAccount(data.account));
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
    setAccount(normalizeAccount(data.account));
    if (preferredLang) setUiLang(preferredLang);
  }, [setUiLang]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        account,
        uiLang,
        aiUsage,
        loading,
        authError,
        signInWithGoogle,
        logout,
        refreshAccount,
        refreshAiQuota,
        completeOnboarding,
        saveStudentProfile,
        setUiLang,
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
