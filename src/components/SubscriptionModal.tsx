import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  CreditCard,
  Loader2,
  Receipt,
  Sparkles,
  Wallet,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch } from '../lib/api';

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
  amountDzd: number;
  currency: string;
  provider: string;
  referenceCode: string;
  status: string;
  metadataJson: Record<string, unknown>;
  createdAt: string;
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
  entitlements: {
    aiDailyLimit: number;
    pdfDownloads: boolean;
    ocrHandwriting: boolean;
    unlimitedMocks: boolean;
  };
  catalog: SubscriptionPlanCatalogItem[];
  topUpPacksDzd: number[];
  payments: PaymentHistoryRow[];
}

interface SubscriptionModalProps {
  open: boolean;
  onClose: () => void;
  onSubscriptionUpdated: () => Promise<void> | void;
}

export const SubscriptionModal: React.FC<SubscriptionModalProps> = ({
  open,
  onClose,
  onSubscriptionUpdated,
}) => {
  const [mode, setMode] = useState<'plans' | 'topup' | 'history'>('plans');
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'YEARLY'>('MONTHLY');
  const [paymentMethod, setPaymentMethod] = useState<'EDAHABIA' | 'CIB' | 'BARIDIMOB' | 'WALLET_DZD'>('EDAHABIA');
  const [topUpMethod, setTopUpMethod] = useState<'EDAHABIA' | 'CIB' | 'BARIDIMOB'>('EDAHABIA');
  const [selectedTopUp, setSelectedTopUp] = useState<number>(1000);

  const [overview, setOverview] = useState<SubscriptionOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch('/api/subscriptions/me');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Erreur serveur (${res.status})`);
      setOverview(data as SubscriptionOverviewResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de charger les abonnements.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setSuccessMsg(null);
      setError(null);
      void fetchOverview();
    }
  }, [open, fetchOverview]);

  if (!open) return null;

  const handleActivatePlan = async (tier: 'FREE' | 'STUDENT_PRO' | 'PREMIUM') => {
    setSubmitting(tier);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch('/api/subscriptions/change-plan', {
        method: 'POST',
        body: JSON.stringify({
          planTier: tier,
          billingCycle,
          paymentMethod: tier === 'FREE' ? 'FREE_TIER' : paymentMethod,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Erreur serveur (${res.status})`);

      await Promise.all([fetchOverview(), Promise.resolve(onSubscriptionUpdated())]);
      setSuccessMsg(
        tier === 'FREE'
          ? 'Votre compte est passé au Plan Gratuit.'
          : `Forfait ${tier === 'PREMIUM' ? 'FAHAMNI Premium' : 'Student Pro'} activé et enregistré dans PostgreSQL.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de l’activation du forfait.');
    } finally {
      setSubmitting(null);
    }
  };

  const handleTopUp = async () => {
    setSubmitting('TOPUP');
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch('/api/subscriptions/topup', {
        method: 'POST',
        body: JSON.stringify({
          amountDzd: selectedTopUp,
          paymentMethod: topUpMethod,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Erreur serveur (${res.status})`);

      await Promise.all([fetchOverview(), Promise.resolve(onSubscriptionUpdated())]);
      setSuccessMsg(
        `Recharge +${selectedTopUp.toLocaleString('fr-FR')} DZD confirmée (Réf: ${data.payment?.referenceCode ?? 'OK'}).`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de la recharge DZD.');
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div className="fixed inset-0 bg-on-surface/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-surface-container-lowest rounded-3xl p-6 sm:p-8 max-w-4xl w-full shadow-2xl flex flex-col gap-5 my-8 max-h-[92vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-primary-container text-on-primary flex items-center justify-center shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-on-surface tracking-tight">
                Abonnements FAHAMNI &amp; Portefeuille DZD
              </h2>
              <p className="text-xs text-on-surface-variant">
                Tarification algérienne officielle (DZD) • Paiement modulaire Edahabia, CIB, BaridiMob ou Portefeuille
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-surface-container cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Switcher + Wallet Balance */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-surface-container-low p-2 rounded-2xl">
          <div className="inline-flex gap-1">
            {[
              { id: 'plans' as const, label: 'Forfaits DZD', icon: Sparkles },
              { id: 'topup' as const, label: 'Recharger Portefeuille', icon: Wallet },
              { id: 'history' as const, label: 'Reçus & Paiements', icon: Receipt },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-all ${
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
                Quota IA : <strong className="font-code-formula text-primary">{overview.entitlements.aiDailyLimit}/jour</strong>
              </span>
              <span className="px-2.5 py-1 rounded-full bg-secondary-container text-on-secondary-container font-code-formula text-xs font-bold">
                {overview.creditsDzd.toLocaleString('fr-FR')} DZD
              </span>
            </div>
          )}
        </div>

        {error && (
          <div className="p-3.5 rounded-xl bg-error-container text-on-error-container text-xs font-medium flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {successMsg && (
          <div className="p-3.5 rounded-xl bg-secondary-container text-on-secondary-container text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
        )}

        {loading && !overview ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-on-surface-variant">
            <Loader2 className="w-5 h-5 animate-spin text-primary" />
            <span>Chargement des offres FAHAMNI...</span>
          </div>
        ) : overview && mode === 'plans' ? (
          <div className="flex flex-col gap-5">
            {/* Billing Cycle + Payment Method Controls */}
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="inline-flex p-1 rounded-xl bg-surface-container-low gap-1">
                <button
                  type="button"
                  onClick={() => setBillingCycle('MONTHLY')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    billingCycle === 'MONTHLY'
                      ? 'bg-primary-container text-on-primary shadow-xs'
                      : 'text-on-surface-variant'
                  }`}
                >
                  Mensuel
                </button>
                <button
                  type="button"
                  onClick={() => setBillingCycle('YEARLY')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer flex items-center gap-1.5 ${
                    billingCycle === 'YEARLY'
                      ? 'bg-primary-container text-on-primary shadow-xs'
                      : 'text-on-surface-variant'
                  }`}
                >
                  <span>Annuel</span>
                  <span className="px-1.5 py-0.5 rounded bg-secondary-fixed text-on-secondary-fixed text-[10px]">
                    -20%
                  </span>
                </button>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs text-on-surface-variant font-semibold">Mode de règlement :</span>
                {(
                  [
                    { id: 'EDAHABIA', label: 'Edahabia' },
                    { id: 'CIB', label: 'CIB' },
                    { id: 'BARIDIMOB', label: 'BaridiMob' },
                    { id: 'WALLET_DZD', label: 'Portefeuille DZD' },
                  ] as const
                ).map((pm) => (
                  <button
                    key={pm.id}
                    type="button"
                    onClick={() => setPaymentMethod(pm.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-all ${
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
                          <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                            Actif
                          </span>
                        ) : plan.recommended ? (
                          <span className="px-2 py-0.5 rounded-full bg-primary-fixed text-primary text-[10px] font-bold">
                            Recommandé
                          </span>
                        ) : null}
                      </div>
                      <span className="text-xs text-primary font-arabic font-semibold" dir="rtl">
                        {plan.arabicName}
                      </span>
                      <div className="flex items-baseline gap-1.5">
                        <span className="font-code-formula text-2xl font-extrabold text-on-surface">
                          {price.toLocaleString('fr-FR')}
                        </span>
                        <span className="text-xs text-on-surface-variant font-semibold">
                          DZD / {billingCycle === 'YEARLY' ? 'an' : 'mois'}
                        </span>
                      </div>
                      <p className="text-[11px] text-on-surface-variant leading-relaxed">
                        {plan.tagline}
                      </p>

                      <ul className="space-y-2 pt-2 border-t border-surface-container">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2 text-xs text-on-surface">
                            <Check className="w-3.5 h-3.5 text-secondary shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled={Boolean(submitting) || (isCurrent && overview.activeSubscription.billingCycle === billingCycle)}
                      onClick={() => void handleActivatePlan(plan.tier)}
                      className={`w-full py-2.5 rounded-xl text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-all disabled:opacity-55 ${
                        isCurrent && overview.activeSubscription.billingCycle === billingCycle
                          ? 'bg-secondary-container text-on-secondary-container'
                          : plan.recommended
                            ? 'bg-primary-container text-on-primary hover:bg-primary shadow-sm'
                            : 'bg-surface-container-lowest text-on-surface hover:bg-surface-container-high border border-outline-variant/40'
                      }`}
                    >
                      {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>
                        {isCurrent && overview.activeSubscription.billingCycle === billingCycle
                          ? 'Forfait Actuel'
                          : price === 0
                            ? 'Passer au Gratuit'
                            : `Activer (${price.toLocaleString('fr-FR')} DZD)`}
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
                Recharger votre Portefeuille Académique (DZD)
              </h3>
              <p className="text-xs text-on-surface-variant mt-0.5">
                Sélectionnez un montant en Dinars Algériens et votre moyen de paiement pour créditer immédiatement votre solde.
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
                  <span className="font-code-formula text-lg font-extrabold block">
                    +{amt.toLocaleString('fr-FR')}
                  </span>
                  <span className="text-[11px] opacity-85">DZD</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
              <div className="flex items-center gap-2 flex-wrap">
                {(['EDAHABIA', 'CIB', 'BARIDIMOB'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setTopUpMethod(m)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                      topUpMethod === m
                        ? 'bg-primary-fixed text-primary ring-1 ring-primary'
                        : 'bg-surface-container-lowest text-on-surface-variant'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    <span>{m}</span>
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={submitting === 'TOPUP'}
                onClick={() => void handleTopUp()}
                className="px-5 py-2.5 rounded-xl bg-secondary text-on-secondary hover:bg-secondary/90 text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-55"
              >
                {submitting === 'TOPUP' && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Confirmer la recharge (+{selectedTopUp.toLocaleString('fr-FR')} DZD)</span>
              </button>
            </div>
          </div>
        ) : overview && mode === 'history' ? (
          <div className="flex flex-col gap-3">
            {overview.payments.length === 0 ? (
              <div className="p-6 rounded-2xl bg-surface-container-low text-center text-xs text-on-surface-variant">
                Aucune transaction enregistrée pour le moment.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-2xl border border-surface-container">
                <table className="w-full text-left text-xs">
                  <thead className="bg-surface-container-low text-on-surface-variant">
                    <tr>
                      <th className="p-3 font-bold">Référence</th>
                      <th className="p-3 font-bold">Méthode</th>
                      <th className="p-3 font-bold">Montant</th>
                      <th className="p-3 font-bold">Statut</th>
                      <th className="p-3 font-bold text-right">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-surface-container">
                    {overview.payments.map((p) => (
                      <tr key={p.id} className="hover:bg-surface-container-low/50">
                        <td className="p-3 font-code-formula font-bold text-on-surface">
                          {p.referenceCode}
                        </td>
                        <td className="p-3 text-on-surface-variant font-semibold">{p.provider}</td>
                        <td className="p-3 font-code-formula font-bold text-primary">
                          {p.amountDzd.toLocaleString('fr-FR')} {p.currency}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-full bg-secondary-container text-on-secondary-container text-[10px] font-bold">
                            {p.status}
                          </span>
                        </td>
                        <td className="p-3 text-right text-on-surface-variant">
                          {new Date(p.createdAt).toLocaleDateString('fr-FR', {
                            day: '2-digit',
                            month: 'short',
                            year: 'numeric',
                          })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
};
