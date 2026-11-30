import { PlanTier, UiLang } from '../types';

export function getLocaleTag(uiLang: UiLang): string {
  if (uiLang === 'ar') return 'ar-DZ';
  if (uiLang === 'en') return 'en-US';
  return 'fr-FR';
}

export function formatLocalizedDate(
  value: string | number | Date,
  uiLang: UiLang,
  options: Intl.DateTimeFormatOptions = {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleDateString(getLocaleTag(uiLang), options);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatLocalizedTime(
  value: string | number | Date,
  uiLang: UiLang,
  options: Intl.DateTimeFormatOptions = {
    hour: '2-digit',
    minute: '2-digit',
  }
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleTimeString(getLocaleTag(uiLang), options);
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export function localizePlanMeta(
  tier: PlanTier,
  uiLang: UiLang = 'fr'
): { planName: string; planPrice: string } {
  if (tier === 'PREMIUM') {
    if (uiLang === 'ar') return { planName: 'FAHAMNI بريميوم', planPrice: '3,500 دج / شهر' };
    if (uiLang === 'en') return { planName: 'FAHAMNI Premium', planPrice: '3,500 DZD / mo' };
    return { planName: 'FAHAMNI Premium', planPrice: '3,500 DZD / mois' };
  }
  if (tier === 'STUDENT_PRO') {
    if (uiLang === 'ar') return { planName: 'طالب برو', planPrice: '1,500 دج / شهر' };
    if (uiLang === 'en') return { planName: 'Student Pro', planPrice: '1,500 DZD / mo' };
    return { planName: 'Student Pro', planPrice: '1,500 DZD / mois' };
  }
  if (uiLang === 'ar') return { planName: 'الخطة المجانية', planPrice: '0 دج / شهر' };
  if (uiLang === 'en') return { planName: 'Free Plan', planPrice: '0 DZD / mo' };
  return { planName: 'Plan Gratuit', planPrice: '0 DZD / mois' };
}

export function computeAiQuotaPercent(
  usedToday?: number | null,
  dailyLimit?: number | null,
  isUnlimited?: boolean
): number {
  if (isUnlimited) return 0;
  if (
    typeof usedToday !== 'number' ||
    typeof dailyLimit !== 'number' ||
    !Number.isFinite(usedToday) ||
    !Number.isFinite(dailyLimit) ||
    dailyLimit <= 0
  ) {
    return 0;
  }
  return Math.min(100, Math.max(0, Math.round((usedToday / dailyLimit) * 100)));
}

export function createIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rand}`;
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1500);
}
