import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  Loader2,
  Receipt,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch, parseApiJson } from '../lib/api';
import { createIdempotencyKey, formatLocalizedDate, t as translate } from '../lib/i18n';
import { notifyStudyProgressUpdated } from '../lib/studyProgressEvents';
import { UiLang } from '../types';
import { useBodyScrollLock, useModalFocusTrap } from '../lib/a11y';

export interface SubscriptionPlanCatalogItem {
  tier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
  name: string;
  arabicName: string;
  tagline: string;
  monthlyPriceDzd: number;
  yearlyPriceDzd: number;
  aiDailyLimit: number;
  recommended?: boolean;
  features: string[];
}

export interface PaymentHistoryRow {
  id: number;
  paymentPurpose?: 'SUBSCRIPTION' | 'WALLET_TOPUP';
  intendedPlanTier?: string | null;
  intendedBillingCycle?: string | null;
  amountDzd: number;
  currency: string;
  provider: string;
  externalProvider?: string;
  referenceCode: string;
  checkoutUrl?: string | null;
  status: 'PENDING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | string;
  failureReason?: string | null;
  metadataJson: Record<string, unknown>;
  settledAt?: string | null;
  createdAt: string;
}

export interface WalletLedgerEntryRow {
  id: number;
  entryType: string;
  deltaDzd: number;
  balanceBeforeDzd: number;
  balanceAfterDzd: number;
  currency: string;
  referenceCode: string;
  createdAt: string;
}

export interface PaymentProviderStatusInfo {
  configured: boolean;
  checkoutConfigured: boolean;
  webhookConfigured: boolean;
  providerName: 'CHARGILY_PAY' | 'CONFIGURED_WEBHOOK_GATEWAY' | 'NONE';
  mode: 'live' | 'test' | 'unconfigured';
}

export interface SubscriptionOverviewResponse {
  planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
  creditsDzd: number;
  activeSubscription: {
    id: number;
    planTier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
    billingCycle: 'MONTHLY' | 'YEARLY';
    priceDzd: number;
    status: string;
    aiDailyLimit: number;
    currentPeriodStart: string;
    currentPeriodEnd: string | null;
  };
  pendingSubscriptions?: Array<{
    id: number;
    planTier: string;
    billingCycle: string;
    priceDzd: number;
    status: string;
    createdAt: string;
  }>;
  entitlements: {
    aiDailyLimit: number;
    pdfDownloads: boolean;
    ocrHandwriting: boolean;
    unlimitedMocks: boolean;
  };
  catalog: SubscriptionPlanCatalogItem[];
  topUpPacksDzd: number[];
  payments: PaymentHistoryRow[];
  walletLedger?: WalletLedgerEntryRow[];
  paymentProvider?: PaymentProviderStatusInfo;
}

interface SubscriptionModalProps {
  open: boolean;
  uiLang?: UiLang;
  onClose: () => void;
  onSubscriptionUpdated: () => Promise<void> | void;
}

function isSafeExternalCheckoutUrl(url?: string | null): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === 'pay.chargily.net' &&
      !parsed.username &&
      !parsed.password &&
      !parsed.port &&
      (/^\/checkouts\/[A-Za-z0-9._-]+$/.test(parsed.pathname) ||
        /^\/test\/checkouts\/[A-Za-z0-9._-]+$/.test(parsed.pathname))
    );
  } catch {
    return false;
  }
}

function renderStatusBadge(status: string) {
  switch (status) {
    case 'COMPLETED':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container text-[10px] font-bold">
          <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
          COMPLETED
        </span>
      );
    case 'PENDING':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
          <Clock className="w-3 h-3" aria-hidden="true" />
          PENDING
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-error-container text-on-error-container text-[10px] font-bold">
          <AlertCircle className="w-3 h-3" aria-hidden="true" />
          FAILED
        </span>
      );
    case 'CANCELLED':
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-container-high text-on-surface-variant text-[10px] font-bold">
          <Ban className="w-3 h-3" aria-hidden="true" />
          CANCELLED
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-surface-container text-on-surface-variant text-[10px] font-bold">
          {status}
        </span>
      );
  }
}

export const SubscriptionModal: React.FC<SubscriptionModalProps> = ({
  open,
  uiLang = 'fr',
  onClose,
  onSubscriptionUpdated,
}) => {
  const [mode, setMode] = useState<'plans' | 'topup' | 'history'>('plans');
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'YEARLY'>('MONTHLY');
  const [paymentMethod, setPaymentMethod] = useState<'EDAHABIA' | 'CIB' | 'WALLET_DZD'>('EDAHABIA');
  const [topUpMethod, setTopUpMethod] = useState<'EDAHABIA' | 'CIB'>('EDAHABIA');
  const [selectedTopUp, setSelectedTopUp] = useState<number>(1000);

  const [overview, setOverview] = useState<SubscriptionOverviewResponse | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [cancellingRef, setCancellingRef] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [pendingNotice, setPendingNotice] = useState<{
    message: string;
    referenceCode?: string;
    checkoutUrl?: string | null;
  } | null>(null);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/subscriptions/me');
      const { data, errorMessage } = await parseApiJson<SubscriptionOverviewResponse>(
        res,
        translate(uiLang, 'components.subscriptionModal.text.unableToLoadSubscriptions')
      );
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Unable to load subscriptions.');
      }
      setOverview(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(uiLang, 'components.subscriptionModal.text.unableToLoadSubscriptions')
      );
    } finally {
      setLoading(false);
    }
  }, [uiLang]);

  useEffect(() => {
    if (open) {
      setSuccessMsg(null);
      setPendingNotice(null);
      setError(null);
      void fetchOverview();
    }
  }, [open, fetchOverview]);

  // Traps focus inside the dialog, closes it with Escape and restores focus
  // to the element that opened it once the modal is dismissed.
  useModalFocusTrap(dialogRef, open, onClose);
  useBodyScrollLock(open);

  if (!open) return null;

  const handleActivatePlan = async (tier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM') => {
    setSubmitting(tier);
    setError(null);
    setSuccessMsg(null);
    setPendingNotice(null);
    const idempotencyKey = createIdempotencyKey(`sub-${tier.toLowerCase()}`);

    try {
      const resolvedMethod = tier === 'FREE' ? 'FREE_TIER' : paymentMethod;
      const res = await apiFetch('/api/subscriptions/change-plan', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          planTier: tier,
          billingCycle,
          paymentMethod: resolvedMethod,
          idempotencyKey,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{
        settlementRequired?: boolean;
        status?: string;
        message?: string;
        checkoutUrl?: string | null;
        payment?: { referenceCode?: string };
      }>(res, translate(uiLang, 'components.subscriptionModal.text.failedToUpdateSubscription'));
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Failed to update subscription.');
      }

      await Promise.all([fetchOverview(), Promise.resolve(onSubscriptionUpdated())]);
      notifyStudyProgressUpdated('ai_quota');

      if (data.settlementRequired || data.status === 'PENDING_PAYMENT') {
        setPendingNotice({
          message:
            data.message ||
            translate(uiLang, 'components.subscriptionModal.text.pendingPaymentRecorded', {
              reference: data.payment?.referenceCode ?? '',
            }),
          referenceCode: data.payment?.referenceCode,
          checkoutUrl: data.checkoutUrl ?? null,
        });
      } else {
        setSuccessMsg(
          data.message ||
            (tier === 'FREE'
              ? translate(uiLang, 'components.subscriptionModal.text.switchedToFreePlan')
              : translate(uiLang, 'components.subscriptionModal.text.planActivated', {
                  plan: tier === 'PREMIUM' ? 'FAHAMNI Premium' : 'Student Pro',
                }))
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(uiLang, 'components.subscriptionModal.text.subscriptionUpdateFailed')
      );
    } finally {
      setSubmitting(null);
    }
  };

  const handleTopUp = async () => {
    setSubmitting('TOPUP');
    setError(null);
    setSuccessMsg(null);
    setPendingNotice(null);
    const idempotencyKey = createIdempotencyKey(`topup-${selectedTopUp}`);

    try {
      const res = await apiFetch('/api/subscriptions/topup', {
        method: 'POST',
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          amountDzd: selectedTopUp,
          paymentMethod: topUpMethod,
          idempotencyKey,
        }),
      });
      const { data, errorMessage } = await parseApiJson<{
        message?: string;
        checkoutUrl?: string | null;
        payment?: { referenceCode?: string };
      }>(res, translate(uiLang, 'components.subscriptionModal.text.failedToInitiateDzdTopUp'));
      if (errorMessage || !data) {
        throw new Error(errorMessage || 'Failed to initiate DZD top-up.');
      }

      await Promise.all([fetchOverview(), Promise.resolve(onSubscriptionUpdated())]);

      setPendingNotice({
        message:
          data.message ||
          translate(uiLang, 'components.subscriptionModal.text.pendingTopUpRecorded', {
            amount: selectedTopUp.toLocaleString(uiLang === 'fr' ? 'fr-FR' : 'en-US'),
            reference: data.payment?.referenceCode ?? '',
          }),
        referenceCode: data.payment?.referenceCode,
        checkoutUrl: data.checkoutUrl ?? null,
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(uiLang, 'components.subscriptionModal.text.topUpRequestFailed')
      );
    } finally {
      setSubmitting(null);
    }
  };

  const handleCancelPending = async (referenceCode: string) => {
    setCancellingRef(referenceCode);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch(
        `/api/subscriptions/payments/${encodeURIComponent(referenceCode)}/cancel`,
        { method: 'POST' }
      );
      const { errorMessage } = await parseApiJson(
        res,
        translate(uiLang, 'components.subscriptionModal.text.unableToCancelThisPayment')
      );
      if (errorMessage) throw new Error(errorMessage);
      await fetchOverview();
      setSuccessMsg(
        translate(uiLang, 'components.subscriptionModal.text.pendingPaymentCancelled', {
          reference: referenceCode,
        })
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(uiLang, 'components.subscriptionModal.text.unableToCancelThisPayment')
      );
    } finally {
      setCancellingRef(null);
    }
  };

  const providerConfigured = overview?.paymentProvider?.configured ?? false;

  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 bg-on-surface/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="subscription-modal-title"
        aria-describedby="subscription-modal-desc"
        tabIndex={-1}
        className="bg-surface-container-lowest rounded-3xl p-6 sm:p-8 max-w-4xl w-full shadow-2xl flex flex-col gap-5 my-8 max-h-[92vh] overflow-y-auto focus:outline-none"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-primary-container text-on-primary flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <h2
                id="subscription-modal-title"
                className="text-lg font-extrabold text-on-surface tracking-tight"
              >
                {translate(uiLang, 'components.subscriptionModal.text.fahamniSubscriptionsDzdWallet')}
              </h2>
              <p id="subscription-modal-desc" className="text-xs text-on-surface-variant">
                {translate(uiLang, 'components.subscriptionModal.text.algerianDzdPricingVerifiedSettlementEdahabiaCibO')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={translate(uiLang, 'components.subscriptionModal.text.close')}
            className="p-2 rounded-xl hover:bg-surface-container cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {/* Mode Switcher + Wallet Balance */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-surface-container-low p-2 rounded-2xl">
          <div className="inline-flex flex-wrap gap-1">
            {[
              { id: 'plans' as const, label: translate(uiLang, 'components.subscriptionModal.text.dzdPlans'), icon: Sparkles },
              { id: 'topup' as const, label: translate(uiLang, 'components.subscriptionModal.text.topUpWallet'), icon: Wallet },
              { id: 'history' as const, label: translate(uiLang, 'components.subscriptionModal.text.receiptsLedger'), icon: Receipt },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all whitespace-nowrap ${
                    mode === tab.id
                      ? 'bg-surface-container-lowest text-primary font-bold shadow-xs'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {overview && (
            <div className="flex items-center gap-3 px-3">
              <span className="text-[11px] text-on-surface-variant">
                {translate(uiLang, 'components.subscriptionModal.text.dailyAiQuota')}{' '}
                <strong className="font-code-formula tabular-nums text-primary">
                  {overview.entitlements.aiDailyLimit}/{translate(uiLang, 'components.subscriptionModal.text.day')}
                </strong>
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-secondary-container text-on-secondary-container font-code-formula tabular-nums text-xs font-bold">
                {overview.creditsDzd.toLocaleString('en-US')} DZD
              </span>
            </div>
          )}
        </div>

        {overview && !providerConfigured && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-start gap-2.5">
            <ShieldCheck className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="flex flex-col gap-0.5">
              <span className="font-bold">
                {translate(uiLang, 'components.subscriptionModal.text.externalPaymentGatewayNotConfigured')}
              </span>
              <span className="text-amber-900/90 leading-relaxed">
                {translate(uiLang, 'components.subscriptionModal.text.externalPaymentsEdahabiaOrCibAreLoggedAsPendingU')}
              </span>
            </div>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-error-container text-on-error-container text-xs font-medium flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {pendingNotice && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-col gap-2">
            <div className="flex items-start gap-2 font-semibold">
              <Clock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{pendingNotice.message}</span>
            </div>
            {isSafeExternalCheckoutUrl(pendingNotice.checkoutUrl) && (
              <div className="ps-6">
                <a
                  href={pendingNotice.checkoutUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-container text-on-primary text-xs font-bold hover:bg-primary"
                >
                  <span>
                    {translate(uiLang, 'components.subscriptionModal.text.completePaymentOnSecureProvider')}
                  </span>
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              </div>
            )}
          </div>
        )}

        {successMsg && (
          <div className="p-3.5 rounded-xl bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{successMsg}</span>
          </div>
        )}

        {loading && !overview ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
            <Loader2 className="w-5 h-5 animate-spin text-primary" aria-hidden="true" />
            <span>
              {translate(uiLang, 'components.subscriptionModal.text.loadingFahamniPlans')}
            </span>
          </div>
        ) : overview && mode === 'plans' ? (
          <div className="flex flex-col gap-5">
            {/* Billing Cycle + Payment Method Controls */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="inline-flex p-1 rounded-xl bg-surface-container-low gap-1">
                <button
                  type="button"
                  onClick={() => setBillingCycle('MONTHLY')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer whitespace-nowrap ${
                    billingCycle === 'MONTHLY'
                      ? 'bg-primary-container text-on-primary shadow-xs'
                      : 'text-on-surface-variant'
                  }`}
                >
                  {translate(uiLang, 'components.subscriptionModal.text.monthly')}
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('YEARLY')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                    billingCycle === 'YEARLY'
                      ? 'bg-primary-container text-on-primary shadow-xs'
                      : 'text-on-surface-variant'
                  }`}
                >
                  <span>{translate(uiLang, 'components.subscriptionModal.text.yearly')}</span>
                  <span className="px-1.5 py-0.5 rounded bg-secondary-fixed text-on-secondary-fixed text-[10px]">
                    -20%
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-on-surface-variant font-semibold">
                  {translate(uiLang, 'components.subscriptionModal.text.paymentMethod')}
                </span>
                {(
                  [
                    { id: 'EDAHABIA', label: translate(uiLang, 'components.subscriptionModal.text.edahabia') },
                    { id: 'CIB', label: 'CIB' },
                    { id: 'WALLET_DZD', label: translate(uiLang, 'components.subscriptionModal.text.dzdWallet') },
                  ] as const
                ).map((pm) => (
                  <button
                    key={pm.id}
                    type="button"
                    onClick={() => setPaymentMethod(pm.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all whitespace-nowrap ${
                      paymentMethod === pm.id
                        ? 'bg-primary-fixed text-primary ring-1 ring-primary'
                        : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {pm.label}
                  </button>
                ))}
              </div>
            </div>

            {/* 3 Plan Cards */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {overview.catalog.map((plan) => {
                const isCurrent = overview.planTier === plan.tier;
                const price =
                  billingCycle === 'YEARLY' ? plan.yearlyPriceDzd : plan.monthlyPriceDzd;
                const isBusy = submitting === plan.tier;
                const isWalletPayment = price > 0 && paymentMethod === 'WALLET_DZD';
                const insufficientWallet = isWalletPayment && overview.creditsDzd < price;
                const cycleMatch =
                  isCurrent && overview.activeSubscription.billingCycle === billingCycle;

                return (
                  <div
                    key={plan.tier}
                    className={`rounded-2xl p-5 flex flex-col justify-between gap-4 transition-all ${
                      plan.recommended
                        ? 'bg-surface-container-lowest ring-2 ring-primary shadow-md'
                        : 'bg-surface-container-low'
                    }`}
                  >
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-extrabold text-on-surface">{plan.name}</span>
                        {isCurrent ? (
                          <span className="px-2 py-0.5 rounded bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                            {translate(uiLang, 'components.subscriptionModal.text.active')}
                          </span>
                        ) : plan.recommended ? (
                          <span className="px-2 py-0.5 rounded bg-primary-fixed text-primary text-[10px] font-bold">
                            {translate(uiLang, 'components.subscriptionModal.text.recommended')}
                          </span>
                        ) : null}
                      </div>
                      <span className="text-xs text-primary font-arabic font-semibold" dir="rtl">
                        {plan.arabicName}
                      </span>
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-code-formula tabular-nums text-2xl font-extrabold text-on-surface">
                          {price.toLocaleString('en-US')}
                        </span>
                        <span className="text-xs text-on-surface-variant font-semibold">
                          DZD /{' '}
                          {billingCycle === 'YEARLY'
                            ? translate(uiLang, 'components.subscriptionModal.text.yr')
                            : translate(uiLang, 'components.subscriptionModal.text.mo')}
                        </span>
                      </div>
                      <p className="text-[11px] text-on-surface-variant leading-relaxed">
                        {plan.tagline}
                      </p>

                      <ul className="space-y-2 pt-2 border-t border-surface-container">
                        {plan.features.map((feat) => (
                          <li
                            key={feat}
                            className="flex items-start gap-2 text-xs text-on-surface"
                          >
                            <Check className="w-3.5 h-3.5 text-secondary shrink-0 mt-0.5" aria-hidden="true" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={Boolean(submitting) || insufficientWallet || cycleMatch}
                      onClick={() => void handleActivatePlan(plan.tier)}
                      className={`w-full py-2.5 px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-55 ${
                        cycleMatch
                          ? 'bg-secondary-container text-on-secondary-container'
                          : plan.recommended
                            ? 'bg-primary-container text-on-primary hover:bg-primary shadow-sm'
                            : 'bg-surface-container-lowest text-on-surface hover:bg-surface-container-high border border-outline-variant/40'
                      }`}
                    >
                      {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
                      <span>
                        {cycleMatch
                          ? translate(uiLang, 'components.subscriptionModal.text.currentPlan')
                          : price === 0
                            ? translate(uiLang, 'components.subscriptionModal.text.switchToFree')
                            : insufficientWallet
                              ? translate(uiLang, 'components.subscriptionModal.text.insufficientWalletBalance')
                              : isWalletPayment
                                ? translate(uiLang, 'components.subscriptionModal.text.payWithWallet', {
                                    price: price.toLocaleString(uiLang === 'fr' ? 'fr-FR' : 'en-US'),
                                  })
                                : translate(uiLang, 'components.subscriptionModal.text.startPayment', {
                                    price: price.toLocaleString(uiLang === 'fr' ? 'fr-FR' : 'en-US'),
                                  })}
                      </span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : overview && mode === 'topup' ? (
          <div className="p-5 rounded-2xl bg-surface-container-low flex flex-col gap-5">
            <div>
              <h3 className="text-sm font-bold text-on-surface">
                {translate(uiLang, 'components.subscriptionModal.text.topUpAcademicDzdWallet')}
              </h3>
              <p className="text-xs text-on-surface-variant mt-0.5">
                {translate(uiLang, 'components.subscriptionModal.text.createsASecureDzdTopUpRequestBalanceIsCreditedOn')}
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {overview.topUpPacksDzd.map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setSelectedTopUp(amt)}
                  className={`p-4 rounded-xl text-center cursor-pointer transition-all ${
                    selectedTopUp === amt
                      ? 'bg-primary-container text-on-primary shadow-sm'
                      : 'bg-surface-container-lowest text-on-surface hover:bg-surface-container'
                  }`}
                >
                  <span className="font-code-formula tabular-nums text-lg font-extrabold block">
                    +{amt.toLocaleString('en-US')}
                  </span>
                  <span className="text-[11px] opacity-85">DZD</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
              <div className="flex items-center gap-2 flex-wrap">
                {(['EDAHABIA', 'CIB'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setTopUpMethod(m)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                      topUpMethod === m
                        ? 'bg-primary-fixed text-primary ring-1 ring-primary'
                        : 'bg-surface-container-lowest text-on-surface-variant'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{m}</span>
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={submitting === 'TOPUP'}
                onClick={() => void handleTopUp()}
                className="px-5 py-2.5 rounded-xl bg-secondary text-on-secondary hover:bg-secondary/90 text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-55 whitespace-nowrap"
              >
                {submitting === 'TOPUP' && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                <span>
                  {translate(uiLang, 'components.subscriptionModal.text.startTopUp', {
                    amount: selectedTopUp.toLocaleString(uiLang === 'fr' ? 'fr-FR' : 'en-US'),
                  })}
                </span>
              </button>
            </div>
          </div>
        ) : overview && mode === 'history' ? (
          <div className="flex flex-col gap-5">
            <div className="flex flex-col gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                {translate(uiLang, 'components.subscriptionModal.text.transactionsPaymentRequests')}
              </h3>
              {overview.payments.length === 0 ? (
                <div className="p-6 rounded-2xl bg-surface-container-low text-center text-xs text-on-surface-variant">
                  {translate(uiLang, 'components.subscriptionModal.text.noTransactionsRecordedYet')}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-surface-container">
                  <table className="w-full text-start text-xs">
                    <thead className="bg-surface-container-low text-on-surface-variant">
                      <tr>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.reference')}</th>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.type')}</th>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.method')}</th>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.amount')}</th>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.status')}</th>
                        <th className="p-3 font-bold text-end">{translate(uiLang, 'components.subscriptionModal.text.actionDate')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-container">
                      {overview.payments.map((p) => (
                        <tr key={p.id} className="hover:bg-surface-container-low/50">
                          <td className="p-3 font-code-formula font-bold text-on-surface">
                            {p.referenceCode}
                          </td>
                          <td className="p-3 text-on-surface-variant">
                            {p.paymentPurpose === 'WALLET_TOPUP'
                              ? translate(uiLang, 'components.subscriptionModal.text.walletTopUp')
                              : `${translate(uiLang, 'components.subscriptionModal.text.subscription')}${p.intendedPlanTier ? ` (${p.intendedPlanTier})` : ''}`}
                          </td>
                          <td className="p-3 text-on-surface-variant font-semibold">
                            {p.provider}
                          </td>
                          <td className="p-3 font-code-formula tabular-nums font-bold text-primary">
                            {p.amountDzd.toLocaleString('en-US')} {p.currency}
                          </td>
                          <td className="p-3">{renderStatusBadge(p.status)}</td>
                          <td className="p-3 text-end text-on-surface-variant">
                            <div className="inline-flex items-center gap-2 justify-end">
                              {p.status === 'PENDING' && (
                                <button
                                  type="button"
                                  disabled={cancellingRef === p.referenceCode}
                                  onClick={() => void handleCancelPending(p.referenceCode)}
                                  className="px-2 py-1 rounded-md bg-error-container text-on-error-container text-[11px] font-bold hover:opacity-90 cursor-pointer disabled:opacity-50"
                                >
                                  {cancellingRef === p.referenceCode
                                    ? translate(uiLang, 'components.subscriptionModal.text.cancelling')
                                    : translate(uiLang, 'components.subscriptionModal.text.cancel')}
                                </button>
                              )}
                              <span>{formatLocalizedDate(p.createdAt, uiLang)}</span>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {overview.walletLedger && overview.walletLedger.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-bold uppercase tracking-wider text-on-surface-variant">
                  {translate(uiLang, 'components.subscriptionModal.text.verifiedWalletLedger')}
                </h3>
                <div className="overflow-x-auto rounded-2xl border border-surface-container">
                  <table className="w-full text-start text-xs">
                    <thead className="bg-surface-container-low text-on-surface-variant">
                      <tr>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.reference')}</th>
                        <th className="p-3 font-bold text-start">{translate(uiLang, 'components.subscriptionModal.text.operation')}</th>
                        <th className="p-3 font-bold text-end">{translate(uiLang, 'components.subscriptionModal.text.delta')}</th>
                        <th className="p-3 font-bold text-end">{translate(uiLang, 'components.subscriptionModal.text.balanceAfter')}</th>
                        <th className="p-3 font-bold text-end">{translate(uiLang, 'components.subscriptionModal.text.date')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-surface-container">
                      {overview.walletLedger.map((entry) => (
                        <tr key={entry.id}>
                          <td className="p-3 font-code-formula font-semibold text-on-surface">
                            {entry.referenceCode}
                          </td>
                          <td className="p-3 text-on-surface-variant">{entry.entryType}</td>
                          <td
                            className={`p-3 font-code-formula tabular-nums font-bold text-end ${
                              entry.deltaDzd > 0 ? 'text-secondary' : 'text-error'
                            }`}
                          >
                            {entry.deltaDzd > 0 ? '+' : ''}
                            {entry.deltaDzd.toLocaleString('en-US')} {entry.currency}
                          </td>
                          <td className="p-3 font-code-formula tabular-nums font-bold text-end text-on-surface">
                            {entry.balanceAfterDzd.toLocaleString('en-US')} {entry.currency}
                          </td>
                          <td className="p-3 text-end text-on-surface-variant">
                            {formatLocalizedDate(entry.createdAt, uiLang)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};
