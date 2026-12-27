import crypto from 'crypto';
import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  auditLogs,
  payments,
  paymentWebhookEvents,
  studentProfiles,
  subscriptions,
  walletLedgerEntries,
} from './schema.ts';
import { HydratedUserAccount } from './users.ts';
import { createNotification } from './notifications.ts';
import {
  createExternalCheckoutSession,
  getPaymentProviderStatus,
  VerifiedWebhookPaymentEvent,
} from '../services/paymentGateway.ts';
import { resolveServerAiEntitlement } from '../services/aiQuotaService.ts';

export type SubscriptionTier = 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type PaymentMethod = 'EDAHABIA' | 'CIB' | 'WALLET_DZD' | 'FREE_TIER';
export type ExternalPaymentMethod = 'EDAHABIA' | 'CIB';
export type PaymentStatus = 'PENDING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
export type SubscriptionStatus = 'PENDING_PAYMENT' | 'ACTIVE' | 'CANCELLED' | 'EXPIRED' | 'FAILED';

export interface PlanCatalogItem {
  tier: SubscriptionTier;
  name: string;
  arabicName: string;
  tagline: string;
  monthlyPriceDzd: number;
  yearlyPriceDzd: number;
  aiDailyLimit: number;
  recommended?: boolean;
  features: string[];
}

export const PLAN_CATALOG: PlanCatalogItem[] = [
  {
    tier: 'FREE',
    name: 'Plan Gratuit',
    arabicName: 'الخطة المجانية',
    tagline: 'Pour découvrir FAHAMNI et réviser les annales essentielles.',
    monthlyPriceDzd: 0,
    yearlyPriceDzd: 0,
    aiDailyLimit: 15,
    features: [
      '15 messages Tuteur FAHAMNI AI / jour',
      'Accès complet à l’Archive BAC, BEM & Université',
      'Exercices QCM & Vrai/Faux corrigés',
      'Suivi de progression de base',
    ],
  },
  {
    tier: 'STUDENT_PRO',
    name: 'Student Pro',
    arabicName: 'خطة الطالب برو',
    tagline: 'Idéal pour décrocher la Mention Très Bien au BAC ou BEM.',
    monthlyPriceDzd: 1500,
    yearlyPriceDzd: 14400,
    aiDailyLimit: 100,
    recommended: true,
    features: [
      '100 messages Tuteur FAHAMNI AI / jour (Arabe, Darija, FR, EN)',
      'Analyse d’images manuscrites (OCR) & PDF complets',
      'Correction IA barème ONEC au 0.25 pt (BAC Blancs)',
      'Générateur de Quiz, Plans 4 semaines & Planning 7 jours',
      'Téléchargements PDF illimités sujets + corrigés officiels',
    ],
  },
  {
    tier: 'PREMIUM',
    name: 'FAHAMNI Premium',
    arabicName: 'خطة بريميوم الشاملة',
    tagline: 'Puissance maximale pour candidats BAC intensifs et étudiants universitaires.',
    monthlyPriceDzd: 3500,
    yearlyPriceDzd: 33600,
    aiDailyLimit: 500,
    features: [
      '500 messages Tuteur FAHAMNI AI / jour haute priorité',
      'Diagnostics avancés multi-matières & remédiation illimitée',
      'Accès intégral Annales Universitaires (LMD) & Corrigés',
      'Simulations inter-wilayas illimitées + Rapports ONEC détaillés',
      'Conservation illimitée des conversations et archives IA',
    ],
  },
];

export const ALLOWED_TOPUP_PACKS_DZD = [500, 1000, 2000, 5000] as const;
const ALLOWED_TOPUP_SET = new Set<number>(ALLOWED_TOPUP_PACKS_DZD);
const EXTERNAL_PAYMENT_METHODS = new Set<string>(['EDAHABIA', 'CIB']);

const ALLOWED_PAYMENT_TRANSITIONS: Record<PaymentStatus, ReadonlySet<PaymentStatus>> = {
  PENDING: new Set<PaymentStatus>(['COMPLETED', 'FAILED', 'CANCELLED']),
  COMPLETED: new Set<PaymentStatus>([]),
  FAILED: new Set<PaymentStatus>([]),
  CANCELLED: new Set<PaymentStatus>([]),
};

export class FinancialError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'FinancialError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const MAX_SAFE_DZD_AMOUNT = 2_147_483_647;

export function validateDzdAmount(
  amount: unknown,
  options?: { min?: number; max?: number; fieldName?: string }
): number {
  const min = options?.min ?? 1;
  const max = options?.max ?? MAX_SAFE_DZD_AMOUNT;
  const fieldName = options?.fieldName ?? 'Amount';

  if (typeof amount !== 'number' || !Number.isFinite(amount) || Number.isNaN(amount)) {
    throw new FinancialError(400, 'INVALID_AMOUNT', `${fieldName} must be a valid finite numeric value.`);
  }
  if (!Number.isSafeInteger(amount) || !Number.isInteger(amount)) {
    throw new FinancialError(400, 'INVALID_AMOUNT', `${fieldName} must be a whole integer DZD value.`);
  }
  if (amount < min || amount > max) {
    throw new FinancialError(
      400,
      'INVALID_AMOUNT',
      `${fieldName} must be an integer between ${min} and ${max.toLocaleString('fr-FR')} DZD.`
    );
  }
  return amount;
}

export function assertValidPaymentTransition(fromStatus: string, toStatus: PaymentStatus): void {
  const normalizedFrom = fromStatus as PaymentStatus;
  const allowed = ALLOWED_PAYMENT_TRANSITIONS[normalizedFrom];
  if (!allowed || !allowed.has(toStatus)) {
    throw new FinancialError(
      409,
      'INVALID_PAYMENT_TRANSITION',
      `Invalid payment status transition from ${fromStatus} to ${toStatus}.`
    );
  }
}

export function normalizeIdempotencyKey(raw?: string | null): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length < 8 || trimmed.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
    throw new FinancialError(
      400,
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency key must be 8-128 characters using letters, digits, ".", "_", ":", or "-".'
    );
  }
  return trimmed;
}

export function getPlanCatalogItem(tier: SubscriptionTier): PlanCatalogItem {
  return PLAN_CATALOG.find((p) => p.tier === tier) ?? PLAN_CATALOG[0];
}

export function getCatalogPriceDzd(tier: SubscriptionTier, billingCycle: BillingCycle): number {
  const plan = getPlanCatalogItem(tier);
  return billingCycle === 'YEARLY' ? plan.yearlyPriceDzd : plan.monthlyPriceDzd;
}

function generateReferenceCode(prefix: 'FAH-SUB' | 'FAH-TOP'): string {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto
    .randomBytes(4)
    .toString('hex')
    .toUpperCase()}`;
}

export async function getSubscriptionOverview(account: HydratedUserAccount) {
  try {
    const [subRows, paymentRows, ledgerRows, profileRow, serverEntitlement] = await Promise.all([
      db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.profileUid, account.uid))
        .orderBy(desc(subscriptions.createdAt))
        .limit(15),
      db
        .select()
        .from(payments)
        .where(eq(payments.profileUid, account.uid))
        .orderBy(desc(payments.createdAt))
        .limit(30),
      db
        .select()
        .from(walletLedgerEntries)
        .where(eq(walletLedgerEntries.profileUid, account.uid))
        .orderBy(desc(walletLedgerEntries.createdAt))
        .limit(30),
      db
        .select({
          planTier: studentProfiles.planTier,
          creditsDzd: studentProfiles.creditsDzd,
        })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, account.uid))
        .limit(1),
      resolveServerAiEntitlement(db, account.uid),
    ]);

    const activeSub = subRows.find((s) => s.status === 'ACTIVE') ?? null;
    const pendingSubscriptions = subRows.filter((s) => s.status === 'PENDING_PAYMENT');
    const currentTier = serverEntitlement.planTier as SubscriptionTier;
    const currentCreditsDzd = profileRow[0]?.creditsDzd ?? account.studentProfile.creditsDzd;
    const currentPlanMeta = getPlanCatalogItem(currentTier);

    return {
      planTier: currentTier,
      creditsDzd: currentCreditsDzd,
      activeSubscription: activeSub ?? {
        id: 0,
        planTier: currentTier,
        billingCycle: 'MONTHLY',
        priceDzd: currentPlanMeta.monthlyPriceDzd,
        status: 'ACTIVE',
        aiDailyLimit: serverEntitlement.baseDailyLimit,
        currentPeriodStart: new Date(),
        currentPeriodEnd: null,
      },
      pendingSubscriptions,
      entitlements: {
        aiDailyLimit: serverEntitlement.dailyLimit,
        adminExceptionApplied: serverEntitlement.adminExceptionApplied,
        isUnlimited: serverEntitlement.isUnlimited,
        pdfDownloads: true,
        ocrHandwriting: currentTier !== 'FREE' || serverEntitlement.role === 'ADMIN',
        unlimitedMocks: currentTier === 'PREMIUM' || serverEntitlement.role === 'ADMIN',
      },
      catalog: PLAN_CATALOG,
      topUpPacksDzd: ALLOWED_TOPUP_PACKS_DZD,
      payments: paymentRows,
      walletLedger: ledgerRows,
      paymentProvider: getPaymentProviderStatus(),
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getSubscriptionOverview', error });
    throw new Error('Unable to load subscription details.', { cause: error });
  }
}

/**
 * Processes a subscription plan change request with strict financial invariants:
 * - FREE_TIER can NEVER authorize a paid plan (STUDENT_PRO / PREMIUM).
 * - External payment methods (EDAHABIA, CIB) ALWAYS create a PENDING
 *   payment and PENDING_PAYMENT subscription; paid entitlements are NEVER granted
 *   until a verified external settlement webhook confirms the transaction.
 * - Existing settled WALLET_DZD balances are debited atomically using row locking,
 *   conditional balance checks, non-negative DB constraints, and an immutable ledger entry.
 */
export async function requestSubscriptionPlanChange(
  input: {
    uid: string;
    planTier: SubscriptionTier;
    billingCycle: BillingCycle;
    paymentMethod: PaymentMethod;
    idempotencyKey?: string | null;
  },
  internalOptions?: {
    beforeCommitHook?: () => Promise<void>;
  }
) {
  const planMeta = getPlanCatalogItem(input.planTier);
  const priceDzd = getCatalogPriceDzd(input.planTier, input.billingCycle);
  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);

  // Strict server-side enforcement: FREE_TIER can NEVER authorize a paid plan
  if (priceDzd > 0 && input.paymentMethod === 'FREE_TIER') {
    await db
      .insert(auditLogs)
      .values({
        actorUid: input.uid,
        action: 'PAYMENT_POLICY_VIOLATION',
        entityType: 'subscription',
        entityId: input.planTier,
        metadata: {
          reason: 'FREE_TIER_FOR_PAID_PLAN',
          planTier: input.planTier,
          billingCycle: input.billingCycle,
          priceDzd,
          paymentMethod: input.paymentMethod,
        },
      })
      .catch(() => {});

    throw new FinancialError(
      400,
      'FREE_TIER_NOT_ALLOWED_FOR_PAID_PLAN',
      'FREE_TIER cannot be used to activate a paid subscription plan.'
    );
  }

  if (priceDzd === 0 && input.paymentMethod !== 'FREE_TIER') {
    throw new FinancialError(
      400,
      'INVALID_PAYMENT_METHOD_FOR_FREE_PLAN',
      'Free plan changes must use paymentMethod FREE_TIER.'
    );
  }

  if (
    priceDzd > 0 &&
    input.paymentMethod !== 'WALLET_DZD' &&
    !EXTERNAL_PAYMENT_METHODS.has(input.paymentMethod)
  ) {
    throw new FinancialError(
      400,
      'INVALID_PAYMENT_METHOD',
      `Unsupported payment method "${String(input.paymentMethod)}". Supported external payment methods are EDAHABIA and CIB.`
    );
  }

  const providerStatus = getPaymentProviderStatus();

  try {
    const txResult = await db.transaction(async (tx) => {
      // Lock student_profiles row to serialize concurrent wallet spends & subscription changes
      const lockedProfileRows = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const lockedProfile = lockedProfileRows[0];
      if (!lockedProfile) {
        throw new FinancialError(404, 'PROFILE_NOT_FOUND', 'Student profile not found.');
      }

      const now = new Date();

      // CASE 1: Switch / downgrade to FREE plan (0 DZD)
      if (priceDzd === 0) {
        await tx
          .update(subscriptions)
          .set({ status: 'CANCELLED', updatedAt: now })
          .where(and(eq(subscriptions.profileUid, input.uid), eq(subscriptions.status, 'ACTIVE')));

        const [createdSub] = await tx
          .insert(subscriptions)
          .values({
            profileUid: input.uid,
            planTier: 'FREE',
            billingCycle: input.billingCycle,
            priceDzd: 0,
            status: 'ACTIVE',
            aiDailyLimit: planMeta.aiDailyLimit,
            currentPeriodStart: now,
            currentPeriodEnd: null,
          })
          .returning();

        await tx
          .update(studentProfiles)
          .set({
            planTier: 'FREE',
            updatedAt: now,
          })
          .where(eq(studentProfiles.profileUid, input.uid));

        await tx.insert(auditLogs).values({
          actorUid: input.uid,
          action: 'SUBSCRIPTION_SWITCHED_TO_FREE',
          entityType: 'subscription',
          entityId: String(createdSub.id),
          metadata: {
            previousTier: lockedProfile.planTier,
            newTier: 'FREE',
            billingCycle: input.billingCycle,
          },
        });

        if (internalOptions?.beforeCommitHook) {
          await internalOptions.beforeCommitHook();
        }

        return {
          status: 'ACTIVE' as const,
          settlementRequired: false,
          providerConfigured: providerStatus.configured,
          idempotentReplay: false,
          subscription: createdSub,
          payment: null,
          creditsDzd: lockedProfile.creditsDzd,
          checkoutUrl: null as string | null,
          needsExternalCheckout: false,
        };
      }

      // Check idempotency under row lock before creating any paid record
      if (idempotencyKey) {
        const [existingPayment] = await tx
          .select()
          .from(payments)
          .where(
            and(eq(payments.profileUid, input.uid), eq(payments.idempotencyKey, idempotencyKey))
          )
          .limit(1);

        if (existingPayment) {
          const sameRequest =
            existingPayment.paymentPurpose === 'SUBSCRIPTION' &&
            existingPayment.provider === input.paymentMethod &&
            existingPayment.amountDzd === priceDzd &&
            existingPayment.intendedPlanTier === input.planTier &&
            existingPayment.intendedBillingCycle === input.billingCycle;

          if (!sameRequest) {
            throw new FinancialError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'This idempotency key was already used for a different payment request.'
            );
          }

          const linkedSub = existingPayment.subscriptionId
            ? (
                await tx
                  .select()
                  .from(subscriptions)
                  .where(eq(subscriptions.id, existingPayment.subscriptionId))
                  .limit(1)
              )[0] ?? null
            : null;

          return {
            status: (linkedSub?.status === 'ACTIVE' ? 'ACTIVE' : 'PENDING_PAYMENT') as
              | 'ACTIVE'
              | 'PENDING_PAYMENT',
            settlementRequired: existingPayment.status === 'PENDING',
            providerConfigured: providerStatus.configured,
            idempotentReplay: true,
            subscription: linkedSub,
            payment: existingPayment,
            creditsDzd: lockedProfile.creditsDzd,
            checkoutUrl: existingPayment.checkoutUrl,
            needsExternalCheckout: false,
          };
        }
      }

      const periodDays = input.billingCycle === 'YEARLY' ? 365 : 30;
      const referenceCode = generateReferenceCode('FAH-SUB');

      // CASE 2: Paid plan paid from existing settled WALLET_DZD balance (atomic)
      if (input.paymentMethod === 'WALLET_DZD') {
        if (lockedProfile.creditsDzd < priceDzd) {
          const err = new FinancialError(
            400,
            'INSUFFICIENT_WALLET_BALANCE',
            `Solde portefeuille insuffisant (${lockedProfile.creditsDzd.toLocaleString('fr-FR')} DZD disponibles pour ${priceDzd.toLocaleString('fr-FR')} DZD requis).`
          ) as FinancialError & { availableDzd?: number };
          err.availableDzd = lockedProfile.creditsDzd;
          throw err;
        }

        const balanceBefore = lockedProfile.creditsDzd;
        const [updatedProfile] = await tx
          .update(studentProfiles)
          .set({
            creditsDzd: sql`${studentProfiles.creditsDzd} - ${priceDzd}`,
            planTier: input.planTier,
            updatedAt: now,
          })
          .where(
            and(
              eq(studentProfiles.profileUid, input.uid),
              sql`${studentProfiles.creditsDzd} >= ${priceDzd}`
            )
          )
          .returning();

        if (!updatedProfile || updatedProfile.creditsDzd < 0) {
          throw new FinancialError(
            400,
            'INSUFFICIENT_WALLET_BALANCE',
            'Solde portefeuille insuffisant pour finaliser cet abonnement.'
          );
        }

        // Cancel existing ACTIVE subscriptions atomically inside the same transaction
        await tx
          .update(subscriptions)
          .set({ status: 'CANCELLED', updatedAt: now })
          .where(and(eq(subscriptions.profileUid, input.uid), eq(subscriptions.status, 'ACTIVE')));

        const periodEnd = new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);
        const [createdSub] = await tx
          .insert(subscriptions)
          .values({
            profileUid: input.uid,
            planTier: input.planTier,
            billingCycle: input.billingCycle,
            priceDzd,
            status: 'ACTIVE',
            aiDailyLimit: planMeta.aiDailyLimit,
            currentPeriodStart: now,
            currentPeriodEnd: periodEnd,
          })
          .returning();

        const [payRow] = await tx
          .insert(payments)
          .values({
            profileUid: input.uid,
            subscriptionId: createdSub.id,
            paymentPurpose: 'SUBSCRIPTION',
            intendedPlanTier: input.planTier,
            intendedBillingCycle: input.billingCycle,
            amountDzd: priceDzd,
            currency: 'DZD',
            provider: 'WALLET_DZD',
            externalProvider: 'WALLET_LEDGER',
            referenceCode,
            idempotencyKey,
            providerTransactionId: `WALLET-${referenceCode}`,
            status: 'COMPLETED',
            settledAt: now,
            metadataJson: {
              planTier: input.planTier,
              billingCycle: input.billingCycle,
              planName: planMeta.name,
              settlementMode: 'ATOMIC_WALLET_LEDGER',
            },
          })
          .returning();

        await tx.insert(walletLedgerEntries).values({
          profileUid: input.uid,
          paymentId: payRow.id,
          entryType: 'SUBSCRIPTION_DEBIT',
          deltaDzd: -priceDzd,
          balanceBeforeDzd: balanceBefore,
          balanceAfterDzd: updatedProfile.creditsDzd,
          currency: 'DZD',
          referenceCode,
          idempotencyKey: `wallet-debit:${referenceCode}`,
          metadataJson: {
            subscriptionId: createdSub.id,
            planTier: input.planTier,
            billingCycle: input.billingCycle,
          },
        });

        await tx.insert(auditLogs).values([
          {
            actorUid: input.uid,
            action: 'WALLET_DEBIT_SETTLED',
            entityType: 'wallet',
            entityId: referenceCode,
            metadata: {
              paymentId: payRow.id,
              deltaDzd: -priceDzd,
              balanceBeforeDzd: balanceBefore,
              balanceAfterDzd: updatedProfile.creditsDzd,
            },
          },
          {
            actorUid: input.uid,
            action: 'SUBSCRIPTION_ACTIVATED',
            entityType: 'subscription',
            entityId: String(createdSub.id),
            metadata: {
              previousTier: lockedProfile.planTier,
              planTier: input.planTier,
              billingCycle: input.billingCycle,
              priceDzd,
              paymentMethod: 'WALLET_DZD',
              paymentId: payRow.id,
              referenceCode,
            },
          },
        ]);

        if (internalOptions?.beforeCommitHook) {
          await internalOptions.beforeCommitHook();
        }

        return {
          status: 'ACTIVE' as const,
          settlementRequired: false,
          providerConfigured: providerStatus.configured,
          idempotentReplay: false,
          subscription: createdSub,
          payment: payRow,
          creditsDzd: updatedProfile.creditsDzd,
          checkoutUrl: null as string | null,
          needsExternalCheckout: false,
        };
      }

      // CASE 3: Paid plan via External Payment Method (EDAHABIA / CIB)
      // NEVER activate subscription or grant paid entitlements on client request!
      if (!EXTERNAL_PAYMENT_METHODS.has(input.paymentMethod)) {
        throw new FinancialError(
          400,
          'INVALID_PAYMENT_METHOD',
          'Unsupported payment method. Supported external payment methods are EDAHABIA and CIB.'
        );
      }

      const [pendingSub] = await tx
        .insert(subscriptions)
        .values({
          profileUid: input.uid,
          planTier: input.planTier,
          billingCycle: input.billingCycle,
          priceDzd,
          status: 'PENDING_PAYMENT',
          aiDailyLimit: planMeta.aiDailyLimit,
          currentPeriodStart: now,
          currentPeriodEnd: null,
        })
        .returning();

      const [pendingPay] = await tx
        .insert(payments)
        .values({
          profileUid: input.uid,
          subscriptionId: pendingSub.id,
          paymentPurpose: 'SUBSCRIPTION',
          intendedPlanTier: input.planTier,
          intendedBillingCycle: input.billingCycle,
          amountDzd: priceDzd,
          currency: 'DZD',
          provider: input.paymentMethod,
          externalProvider: providerStatus.checkoutConfigured
            ? providerStatus.providerName
            : providerStatus.webhookConfigured
              ? 'CONFIGURED_WEBHOOK_GATEWAY'
              : 'UNCONFIGURED_GATEWAY',
          referenceCode,
          idempotencyKey,
          status: 'PENDING',
          metadataJson: {
            planTier: input.planTier,
            billingCycle: input.billingCycle,
            planName: planMeta.name,
            awaitingExternalSettlement: true,
          },
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.uid,
        action: 'SUBSCRIPTION_PAYMENT_INITIATED_PENDING',
        entityType: 'payment',
        entityId: String(pendingPay.id),
        metadata: {
          referenceCode,
          subscriptionId: pendingSub.id,
          planTier: input.planTier,
          billingCycle: input.billingCycle,
          amountDzd: priceDzd,
          paymentMethod: input.paymentMethod,
          fromStatus: null,
          toStatus: 'PENDING',
          providerConfigured: providerStatus.configured,
        },
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        status: 'PENDING_PAYMENT' as const,
        settlementRequired: true,
        providerConfigured: providerStatus.configured,
        idempotentReplay: false,
        subscription: pendingSub,
        payment: pendingPay,
        creditsDzd: lockedProfile.creditsDzd,
        checkoutUrl: null as string | null,
        needsExternalCheckout: providerStatus.checkoutConfigured,
      };
    });

    // If a genuine external checkout provider is configured, create hosted checkout session AFTER DB commit
    let finalPayment = txResult.payment;
    let checkoutUrl = txResult.checkoutUrl;
    let gatewayWarning: string | undefined;

    if (
      txResult.needsExternalCheckout &&
      finalPayment &&
      (input.paymentMethod === 'EDAHABIA' || input.paymentMethod === 'CIB')
    ) {
      const checkout = await createExternalCheckoutSession({
        referenceCode: finalPayment.referenceCode,
        profileUid: input.uid,
        paymentPurpose: 'SUBSCRIPTION',
        amountDzd: priceDzd,
        paymentMethod: input.paymentMethod,
        intendedPlanTier: input.planTier === 'FREE' ? null : input.planTier,
        intendedBillingCycle: input.billingCycle,
        description: `FAHAMNI ${planMeta.name} (${input.billingCycle})`,
      });

      if (
        (checkout.checkoutId || checkout.checkoutUrl) &&
        checkout.externalProvider === finalPayment.externalProvider
      ) {
        const [updatedPay] = await db
          .update(payments)
          .set({
            providerCheckoutId: checkout.checkoutId,
            checkoutUrl: checkout.checkoutUrl,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(payments.id, finalPayment.id),
              eq(payments.status, 'PENDING'),
              eq(payments.externalProvider, checkout.externalProvider)
            )
          )
          .returning();
        if (updatedPay) {
          finalPayment = updatedPay;
          checkoutUrl = updatedPay.checkoutUrl;
        }
      } else if (checkout.error) {
        gatewayWarning = checkout.error;
      }
    }

    // Send accurate notification only on non-replay requests
    if (!txResult.idempotentReplay) {
      if (txResult.status === 'ACTIVE') {
        await createNotification({
          uid: input.uid,
          category: 'SUBSCRIPTION',
          title: `Abonnement ${planMeta.name} activé`,
          body:
            priceDzd > 0
              ? `Votre forfait ${planMeta.name} (${input.billingCycle === 'YEARLY' ? 'Annuel' : 'Mensuel'} — ${priceDzd.toLocaleString('fr-FR')} DZD réglés par portefeuille) est actif.`
              : `Votre compte est passé sur le ${planMeta.name} (${planMeta.aiDailyLimit} req IA/jour).`,
          linkPage: 'profile-settings',
        }).catch(() => {});
      } else if (finalPayment) {
        await createNotification({
          uid: input.uid,
          category: 'SUBSCRIPTION',
          title: `Paiement en attente (${planMeta.name})`,
          body: `Demande ${finalPayment.referenceCode} (${priceDzd.toLocaleString('fr-FR')} DZD via ${input.paymentMethod}) créée en statut PENDING. L'abonnement sera activé uniquement après confirmation vérifiée du prestataire.`,
          linkPage: 'profile-settings',
        }).catch(() => {});
      }
    }

    return {
      status: txResult.status,
      settlementRequired: txResult.settlementRequired,
      providerConfigured: txResult.providerConfigured,
      idempotentReplay: txResult.idempotentReplay,
      subscription: txResult.subscription,
      payment: finalPayment,
      creditsDzd: txResult.creditsDzd,
      checkoutUrl,
      ...(gatewayWarning ? { gatewayWarning } : {}),
      message:
        txResult.status === 'PENDING_PAYMENT'
          ? txResult.providerConfigured
            ? `Paiement ${finalPayment?.referenceCode} en attente de confirmation auprès du prestataire.`
            : `Paiement ${finalPayment?.referenceCode} enregistré en attente (PENDING). Aucun prestataire de paiement externe n'est configuré : les avantages payants ne sont pas activés.`
          : priceDzd === 0
            ? 'Votre compte est passé au Plan Gratuit.'
            : `Forfait ${planMeta.name} activé par débit vérifié du portefeuille.`,
    };
  } catch (error) {
    if (error instanceof FinancialError) {
      if (error.code === 'INSUFFICIENT_WALLET_BALANCE') {
        const availableDzd = (error as FinancialError & { availableDzd?: number }).availableDzd;
        await db
          .insert(auditLogs)
          .values({
            actorUid: input.uid,
            action: 'WALLET_DEBIT_INSUFFICIENT_FUNDS',
            entityType: 'wallet',
            entityId: input.uid,
            metadata: {
              requestedDzd: priceDzd,
              availableDzd: availableDzd ?? null,
              planTier: input.planTier,
              billingCycle: input.billingCycle,
            },
          })
          .catch(() => {});
      }
      throw error;
    }
    if (error instanceof Error && (error as Error & { statusCode?: number }).statusCode) {
      throw error;
    }
    logger.error('db_error', { operation: 'requestSubscriptionPlanChange', error });
    throw new Error('Unable to process subscription plan change.', { cause: error });
  }
}

/**
 * Backwards-compatible export alias routed through the hardened implementation.
 */
export const activateSubscriptionPlan = requestSubscriptionPlanChange;

/**
 * Creates a PENDING wallet top-up intent without modifying student_profiles.credits_dzd.
 * Balance is ONLY credited atomically when a verified external settlement webhook confirms payment.
 */
export async function initiateWalletTopUp(
  input: {
    uid: string;
    amountDzd: number;
    paymentMethod: ExternalPaymentMethod;
    idempotencyKey?: string | null;
  },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  validateDzdAmount(input.amountDzd, { min: 500, max: 5000, fieldName: 'Top-up amount' });
  if (!ALLOWED_TOPUP_SET.has(input.amountDzd)) {
    throw new FinancialError(400, 'INVALID_TOPUP_AMOUNT', 'Unsupported DZD wallet top-up amount.');
  }
  if (!EXTERNAL_PAYMENT_METHODS.has(input.paymentMethod)) {
    throw new FinancialError(
      400,
      'INVALID_TOPUP_METHOD',
      `Unsupported payment method "${String(input.paymentMethod)}". Wallet top-up requires EDAHABIA or CIB.`
    );
  }

  const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
  const providerStatus = getPaymentProviderStatus();

  try {
    const txResult = await db.transaction(async (tx) => {
      const lockedRows = await tx
        .select()
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .for('update');

      const lockedProfile = lockedRows[0];
      if (!lockedProfile) {
        throw new FinancialError(404, 'PROFILE_NOT_FOUND', 'Student profile not found.');
      }

      if (idempotencyKey) {
        const [existingPayment] = await tx
          .select()
          .from(payments)
          .where(
            and(eq(payments.profileUid, input.uid), eq(payments.idempotencyKey, idempotencyKey))
          )
          .limit(1);

        if (existingPayment) {
          const sameRequest =
            existingPayment.paymentPurpose === 'WALLET_TOPUP' &&
            existingPayment.provider === input.paymentMethod &&
            existingPayment.amountDzd === input.amountDzd;

          if (!sameRequest) {
            throw new FinancialError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'This idempotency key was already used for a different wallet top-up request.'
            );
          }

          return {
            payment: existingPayment,
            creditsDzd: lockedProfile.creditsDzd,
            idempotentReplay: true,
            checkoutUrl: existingPayment.checkoutUrl,
            needsExternalCheckout: false,
          };
        }
      }

      const referenceCode = generateReferenceCode('FAH-TOP');
      const [payRow] = await tx
        .insert(payments)
        .values({
          profileUid: input.uid,
          subscriptionId: null,
          paymentPurpose: 'WALLET_TOPUP',
          intendedPlanTier: null,
          intendedBillingCycle: null,
          amountDzd: input.amountDzd,
          currency: 'DZD',
          provider: input.paymentMethod,
          externalProvider: providerStatus.checkoutConfigured
            ? providerStatus.providerName
            : providerStatus.webhookConfigured
              ? 'CONFIGURED_WEBHOOK_GATEWAY'
              : 'UNCONFIGURED_GATEWAY',
          referenceCode,
          idempotencyKey,
          status: 'PENDING',
          metadataJson: {
            type: 'WALLET_TOPUP',
            awaitingExternalSettlement: true,
          },
        })
        .returning();

      await tx.insert(auditLogs).values({
        actorUid: input.uid,
        action: 'WALLET_TOPUP_INITIATED_PENDING',
        entityType: 'payment',
        entityId: String(payRow.id),
        metadata: {
          amountDzd: input.amountDzd,
          paymentMethod: input.paymentMethod,
          referenceCode,
          fromStatus: null,
          toStatus: 'PENDING',
          providerConfigured: providerStatus.configured,
        },
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        payment: payRow,
        creditsDzd: lockedProfile.creditsDzd,
        idempotentReplay: false,
        checkoutUrl: null as string | null,
        needsExternalCheckout: providerStatus.checkoutConfigured,
      };
    });

    let finalPayment = txResult.payment;
    let checkoutUrl = txResult.checkoutUrl;
    let gatewayWarning: string | undefined;

    if (txResult.needsExternalCheckout) {
      const checkout = await createExternalCheckoutSession({
        referenceCode: finalPayment.referenceCode,
        profileUid: input.uid,
        paymentPurpose: 'WALLET_TOPUP',
        amountDzd: input.amountDzd,
        paymentMethod: input.paymentMethod,
        description: `FAHAMNI Recharge Portefeuille +${input.amountDzd} DZD`,
      });

      if (
        (checkout.checkoutId || checkout.checkoutUrl) &&
        checkout.externalProvider === finalPayment.externalProvider
      ) {
        const [updatedPay] = await db
          .update(payments)
          .set({
            providerCheckoutId: checkout.checkoutId,
            checkoutUrl: checkout.checkoutUrl,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(payments.id, finalPayment.id),
              eq(payments.status, 'PENDING'),
              eq(payments.externalProvider, checkout.externalProvider)
            )
          )
          .returning();
        if (updatedPay) {
          finalPayment = updatedPay;
          checkoutUrl = updatedPay.checkoutUrl;
        }
      } else if (checkout.error) {
        gatewayWarning = checkout.error;
      }
    }

    if (!txResult.idempotentReplay) {
      await createNotification({
        uid: input.uid,
        category: 'SUBSCRIPTION',
        title: `Recharge +${input.amountDzd.toLocaleString('fr-FR')} DZD en attente`,
        body: `Référence ${finalPayment.referenceCode} via ${input.paymentMethod}. Le solde sera crédité uniquement après règlement vérifié par le prestataire.`,
        linkPage: 'profile-settings',
      }).catch(() => {});
    }

    return {
      status: 'PENDING' as const,
      settlementRequired: true,
      providerConfigured: providerStatus.configured,
      idempotentReplay: txResult.idempotentReplay,
      payment: finalPayment,
      creditsDzd: txResult.creditsDzd,
      newCreditsDzd: txResult.creditsDzd,
      checkoutUrl,
      ...(gatewayWarning ? { gatewayWarning } : {}),
      message: providerStatus.configured
        ? `Recharge ${finalPayment.referenceCode} en attente de règlement externe.`
        : `Recharge ${finalPayment.referenceCode} créée en statut PENDING. Aucun prestataire externe n'est configuré : votre solde reste inchangé.`,
    };
  } catch (error) {
    if (error instanceof FinancialError) {
      throw error;
    }
    logger.error('db_error', { operation: 'initiateWalletTopUp', error });
    throw new Error('Unable to initiate DZD wallet top-up.', { cause: error });
  }
}

export const topUpWalletCredits = initiateWalletTopUp;

/**
 * Allows a student to cancel their own PENDING payment before external settlement.
 * Terminal payments (COMPLETED, FAILED, CANCELLED) cannot be altered or deleted.
 */
export async function cancelPendingPayment(
  input: { uid: string; referenceCode: string },
  internalOptions?: { beforeCommitHook?: () => Promise<void> }
) {
  const ref = input.referenceCode.trim();
  if (!ref || ref.length > 120) {
    throw new FinancialError(400, 'INVALID_REFERENCE_CODE', 'Invalid payment reference code.');
  }

  return db.transaction(async (tx) => {
    const lockedProfileRows = await tx
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, input.uid))
      .for('update');

    if (lockedProfileRows.length === 0) {
      throw new FinancialError(404, 'PROFILE_NOT_FOUND', 'Student profile not found.');
    }

    const lockedPaymentRows = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.profileUid, input.uid), eq(payments.referenceCode, ref)))
      .for('update');

    const payment = lockedPaymentRows[0];
    if (!payment) {
      throw new FinancialError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    }

    assertValidPaymentTransition(payment.status, 'CANCELLED');

    const now = new Date();
    const [updatedPayment] = await tx
      .update(payments)
      .set({
        status: 'CANCELLED',
        failureReason: 'Cancelled by customer prior to settlement.',
        updatedAt: now,
      })
      .where(and(eq(payments.id, payment.id), eq(payments.status, 'PENDING')))
      .returning();

    if (!updatedPayment) {
      throw new FinancialError(
        409,
        'PAYMENT_ALREADY_TRANSITIONED',
        'Payment status changed concurrently and could not be cancelled.'
      );
    }

    if (payment.subscriptionId) {
      await tx
        .update(subscriptions)
        .set({ status: 'CANCELLED', updatedAt: now })
        .where(
          and(
            eq(subscriptions.id, payment.subscriptionId),
            eq(subscriptions.status, 'PENDING_PAYMENT')
          )
        );
    }

    await tx.insert(auditLogs).values({
      actorUid: input.uid,
      action: 'PAYMENT_CANCELLED_BY_USER',
      entityType: 'payment',
      entityId: String(payment.id),
      metadata: {
        referenceCode: payment.referenceCode,
        fromStatus: payment.status,
        toStatus: 'CANCELLED',
        subscriptionId: payment.subscriptionId,
      },
    });

    if (internalOptions?.beforeCommitHook) {
      await internalOptions.beforeCommitHook();
    }

    return { payment: updatedPayment };
  });
}

export interface SettlementOutcome {
  outcome:
    | 'SETTLED'
    | 'FAILED'
    | 'CANCELLED'
    | 'DUPLICATE_EVENT'
    | 'CONFLICTING_EVENT_PAYLOAD'
    | 'ALREADY_SETTLED'
    | 'NOT_FOUND'
    | 'INVALID_TRANSITION'
    | 'VERIFICATION_FAILED';
  replayed?: boolean;
  reason?: string;
  paymentId?: number;
  referenceCode?: string;
  creditsDzd?: number;
  planTier?: string;
}

/**
 * Atomically settles a cryptographically verified provider webhook event.
 * Verifies replay uniqueness, customer, amount, currency, reference, provider status,
 * and intended subscription BEFORE granting any wallet balance or paid subscription.
 */
type SettlementTxResult = SettlementOutcome & {
  notifyUser?: {
    uid: string;
    purpose: string;
    amountDzd: number;
    planTier: string;
    creditsDzd: number;
  };
};

export async function settleVerifiedPaymentEvent(
  event: VerifiedWebhookPaymentEvent,
  internalOptions?: {
    beforeCommitHook?: () => Promise<void>;
  }
): Promise<SettlementOutcome> {
  const result: SettlementTxResult = await db.transaction(async (tx): Promise<SettlementTxResult> => {
    const now = new Date();

    // 1. Atomic replay protection: unique (provider, event_id)
    const insertedEvents = await tx
      .insert(paymentWebhookEvents)
      .values({
        provider: event.provider,
        eventId: event.eventId,
        eventType: event.eventType,
        referenceCode: event.referenceCode,
        signatureHash: event.signatureHash,
        payloadSha256: event.payloadSha256,
        processingStatus: 'RECEIVED',
      })
      .onConflictDoNothing({
        target: [paymentWebhookEvents.provider, paymentWebhookEvents.eventId],
      })
      .returning();

    if (insertedEvents.length === 0) {
      const [existingEvent] = await tx
        .select()
        .from(paymentWebhookEvents)
        .where(
          and(
            eq(paymentWebhookEvents.provider, event.provider),
            eq(paymentWebhookEvents.eventId, event.eventId)
          )
        )
        .limit(1);

      if (existingEvent && existingEvent.payloadSha256 !== event.payloadSha256) {
        await tx.insert(auditLogs).values({
          actorUid: null,
          action: 'WEBHOOK_EVENT_PAYLOAD_CONFLICT',
          entityType: 'payment_webhook',
          entityId: event.eventId,
          metadata: {
            provider: event.provider,
            eventId: event.eventId,
            existingReferenceCode: existingEvent.referenceCode,
            incomingReferenceCode: event.referenceCode,
            existingPayloadSha256: existingEvent.payloadSha256,
            incomingPayloadSha256: event.payloadSha256,
          },
        });
        return {
          outcome: 'CONFLICTING_EVENT_PAYLOAD' as const,
          replayed: true,
          referenceCode: event.referenceCode,
          reason:
            'Duplicate webhook eventId received with a conflicting payload hash; rejected for integrity protection.',
        };
      }

      return {
        outcome: 'DUPLICATE_EVENT' as const,
        replayed: true,
        referenceCode: event.referenceCode,
        reason: 'Webhook event was already processed.',
      };
    }

    const webhookEventRow = insertedEvents[0];

    // 2. Locate payment owner non-locking first so we preserve global lock order (student_profiles -> payments)
    const lookupRows = await tx
      .select({
        id: payments.id,
        profileUid: payments.profileUid,
      })
      .from(payments)
      .where(eq(payments.referenceCode, event.referenceCode))
      .limit(1);

    if (lookupRows.length === 0) {
      await tx
        .update(paymentWebhookEvents)
        .set({
          processingStatus: 'REJECTED',
          errorMessage: 'Payment reference not found.',
          processedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

      await tx.insert(auditLogs).values({
        actorUid: null,
        action: 'WEBHOOK_PAYMENT_NOT_FOUND',
        entityType: 'payment',
        entityId: event.referenceCode,
        metadata: {
          provider: event.provider,
          eventId: event.eventId,
          referenceCode: event.referenceCode,
        },
      });

      return {
        outcome: 'NOT_FOUND' as const,
        referenceCode: event.referenceCode,
        reason: 'Payment reference not found.',
      };
    }

    // 3. Acquire locks in strict global order: student_profiles -> payments
    const [lockedProfile] = await tx
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, lookupRows[0].profileUid))
      .for('update');

    const [payment] = await tx
      .select()
      .from(payments)
      .where(eq(payments.id, lookupRows[0].id))
      .for('update');

    if (!lockedProfile || !payment) {
      await tx
        .update(paymentWebhookEvents)
        .set({
          processingStatus: 'REJECTED',
          errorMessage: 'Associated customer profile or payment could not be locked.',
          processedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

      return {
        outcome: 'NOT_FOUND' as const,
        referenceCode: event.referenceCode,
        reason: 'Customer profile or payment not found.',
      };
    }

    const failVerification = async (
      reason: string,
      auditAction: 'PAYMENT_VERIFICATION_FAILED' | 'WEBHOOK_PROVIDER_MISMATCH' = 'PAYMENT_VERIFICATION_FAILED'
    ) => {
      await tx
        .update(paymentWebhookEvents)
        .set({
          paymentId: payment.id,
          processingStatus: 'REJECTED',
          errorMessage: reason,
          processedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

      await tx.insert(auditLogs).values({
        actorUid: payment.profileUid,
        action: auditAction,
        entityType: 'payment',
        entityId: String(payment.id),
        metadata: {
          eventId: event.eventId,
          referenceCode: payment.referenceCode,
          expectedProvider: payment.externalProvider,
          receivedProvider: event.provider,
          reason,
          expectedAmountDzd: payment.amountDzd,
          receivedAmountDzd: event.amountDzd,
          expectedCurrency: payment.currency,
          receivedCurrency: event.currency,
        },
      });

      return {
        outcome: 'VERIFICATION_FAILED' as const,
        paymentId: payment.id,
        referenceCode: payment.referenceCode,
        reason,
      };
    };

    // 4. Strict provider binding MUST run before any status/duplicate/transition handling
    // so a mismatched provider can never settle or probe an existing payment.
    if (payment.provider === 'FREE_TIER' || payment.provider === 'WALLET_DZD') {
      return failVerification('External webhook cannot settle a non-external payment method.');
    }

    if (
      !payment.externalProvider ||
      payment.externalProvider === 'UNCONFIGURED_GATEWAY' ||
      payment.externalProvider === 'WALLET_LEDGER'
    ) {
      return failVerification(
        `Payment ${payment.referenceCode} is bound to ${payment.externalProvider || 'UNBOUND'} and cannot be settled by external webhook provider ${event.provider}.`,
        'WEBHOOK_PROVIDER_MISMATCH'
      );
    }

    if (payment.externalProvider !== event.provider) {
      return failVerification(
        `Provider mismatch: payment is bound to ${payment.externalProvider}, received webhook from ${event.provider}.`,
        'WEBHOOK_PROVIDER_MISMATCH'
      );
    }

    // 5. Duplicate settlement / terminal state protection (only for the bound provider)
    if (payment.status === 'COMPLETED' && event.verifiedStatus === 'COMPLETED') {
      await tx
        .update(paymentWebhookEvents)
        .set({
          paymentId: payment.id,
          processingStatus: 'IGNORED_DUPLICATE',
          errorMessage: 'Payment already settled.',
          processedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

      await tx.insert(auditLogs).values({
        actorUid: payment.profileUid,
        action: 'PAYMENT_DUPLICATE_SETTLEMENT_IGNORED',
        entityType: 'payment',
        entityId: String(payment.id),
        metadata: {
          eventId: event.eventId,
          referenceCode: payment.referenceCode,
          provider: event.provider,
        },
      });

      return {
        outcome: 'ALREADY_SETTLED' as const,
        replayed: true,
        paymentId: payment.id,
        referenceCode: payment.referenceCode,
        creditsDzd: lockedProfile.creditsDzd,
        planTier: lockedProfile.planTier,
      };
    }

    if (payment.status !== 'PENDING') {
      const reason = `Cannot transition payment from ${payment.status} to ${event.verifiedStatus}.`;
      await tx
        .update(paymentWebhookEvents)
        .set({
          paymentId: payment.id,
          processingStatus: 'REJECTED',
          errorMessage: reason,
          processedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

      await tx.insert(auditLogs).values({
        actorUid: payment.profileUid,
        action: 'PAYMENT_INVALID_TRANSITION_BLOCKED',
        entityType: 'payment',
        entityId: String(payment.id),
        metadata: {
          eventId: event.eventId,
          referenceCode: payment.referenceCode,
          fromStatus: payment.status,
          attemptedStatus: event.verifiedStatus,
        },
      });

      return {
        outcome: 'INVALID_TRANSITION' as const,
        paymentId: payment.id,
        referenceCode: payment.referenceCode,
        reason,
      };
    }

    // 6. Independent verification of customer, currency, amount, checkout/transaction IDs, and intended subscription
    if (event.customerUid !== payment.profileUid) {
      return failVerification('Customer UID mismatch between webhook event and payment record.');
    }

    if (event.currency.toUpperCase() !== payment.currency.toUpperCase() || event.currency.toUpperCase() !== 'DZD') {
      return failVerification(
        `Currency mismatch: expected ${payment.currency}, received ${event.currency}.`
      );
    }

    if (event.amountDzd !== payment.amountDzd) {
      return failVerification(
        `Amount mismatch: expected ${payment.amountDzd} DZD, received ${event.amountDzd} DZD.`
      );
    }

    // Strict external checkout/session identifier binding (never silently skip when either side is missing)
    if (payment.externalProvider === 'CHARGILY_PAY') {
      if (!payment.providerCheckoutId) {
        return failVerification(
          'Chargily payment has no persisted checkout identifier and cannot be settled.'
        );
      }
      if (!event.providerCheckoutId) {
        return failVerification('Chargily webhook event is missing its checkout identifier.');
      }
      if (payment.providerCheckoutId !== event.providerCheckoutId) {
        return failVerification('Provider checkout ID mismatch.');
      }
    } else if (payment.providerCheckoutId) {
      if (!event.providerCheckoutId || payment.providerCheckoutId !== event.providerCheckoutId) {
        return failVerification('Provider checkout ID is missing or does not match persisted checkout ID.');
      }
    }

    // Strict persisted provider transaction identifier binding when present on the payment record
    if (
      payment.providerTransactionId &&
      (!event.providerTransactionId || payment.providerTransactionId !== event.providerTransactionId)
    ) {
      return failVerification('Provider transaction ID is missing or does not match persisted transaction ID.');
    }

    let linkedSub: typeof subscriptions.$inferSelect | null = null;

    if (payment.paymentPurpose === 'SUBSCRIPTION') {
      if (!payment.subscriptionId || !payment.intendedPlanTier || !payment.intendedBillingCycle) {
        return failVerification('Subscription payment is missing intended subscription metadata.');
      }

      const [subRow] = await tx
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.id, payment.subscriptionId))
        .for('update');

      if (!subRow || subRow.profileUid !== payment.profileUid) {
        return failVerification('Linked subscription not found or owned by another customer.');
      }

      if (subRow.status !== 'PENDING_PAYMENT') {
        return failVerification(
          `Linked subscription is in status ${subRow.status} instead of PENDING_PAYMENT.`
        );
      }

      if (
        event.intendedPlanTier &&
        event.intendedPlanTier !== payment.intendedPlanTier
      ) {
        return failVerification('Intended plan tier mismatch in webhook payload.');
      }

      if (
        event.intendedBillingCycle &&
        event.intendedBillingCycle !== payment.intendedBillingCycle
      ) {
        return failVerification('Intended billing cycle mismatch in webhook payload.');
      }

      const expectedCatalogPrice = getCatalogPriceDzd(
        subRow.planTier as SubscriptionTier,
        subRow.billingCycle as BillingCycle
      );
      if (expectedCatalogPrice <= 0 || expectedCatalogPrice !== payment.amountDzd || subRow.priceDzd !== payment.amountDzd) {
        return failVerification('Payment amount does not match official catalog price for intended subscription.');
      }

      linkedSub = subRow;
    } else if (payment.paymentPurpose === 'WALLET_TOPUP') {
      if (!ALLOWED_TOPUP_SET.has(payment.amountDzd)) {
        return failVerification('Top-up amount does not match allowed DZD wallet packs.');
      }
    } else {
      return failVerification(`Unsupported payment purpose: ${payment.paymentPurpose}.`);
    }

    // 6. Validate state machine transition
    assertValidPaymentTransition(payment.status, event.verifiedStatus);

    // 7A. Handle FAILED / CANCELLED terminal states
    if (event.verifiedStatus === 'FAILED' || event.verifiedStatus === 'CANCELLED') {
      const [updatedPay] = await tx
        .update(payments)
        .set({
          status: event.verifiedStatus,
          providerTransactionId: event.providerTransactionId ?? payment.providerTransactionId,
          failureReason: event.failureReason ?? `Provider reported ${event.verifiedStatus}.`,
          updatedAt: now,
        })
        .where(
          and(
            eq(payments.id, payment.id),
            eq(payments.status, 'PENDING'),
            eq(payments.externalProvider, event.provider)
          )
        )
        .returning();

      if (!updatedPay) {
        return {
          outcome: 'INVALID_TRANSITION' as const,
          paymentId: payment.id,
          referenceCode: payment.referenceCode,
          reason: 'Payment transitioned concurrently.',
        };
      }

      if (linkedSub) {
        await tx
          .update(subscriptions)
          .set({ status: event.verifiedStatus, updatedAt: now })
          .where(and(eq(subscriptions.id, linkedSub.id), eq(subscriptions.status, 'PENDING_PAYMENT')));
      }

      await tx
        .update(paymentWebhookEvents)
        .set({
          paymentId: payment.id,
          processingStatus: 'PROCESSED',
          processedAt: now,
        })
        .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

      await tx.insert(auditLogs).values({
        actorUid: payment.profileUid,
        action: 'PAYMENT_STATUS_TRANSITION',
        entityType: 'payment',
        entityId: String(payment.id),
        metadata: {
          referenceCode: payment.referenceCode,
          fromStatus: 'PENDING',
          toStatus: event.verifiedStatus,
          eventId: event.eventId,
          provider: event.provider,
          failureReason: event.failureReason,
        },
      });

      if (internalOptions?.beforeCommitHook) {
        await internalOptions.beforeCommitHook();
      }

      return {
        outcome: event.verifiedStatus,
        paymentId: payment.id,
        referenceCode: payment.referenceCode,
        creditsDzd: lockedProfile.creditsDzd,
        planTier: lockedProfile.planTier,
      };
    }

    // 7B. Handle verified COMPLETED settlement atomically (externalProvider remains immutable)
    const [settledPay] = await tx
      .update(payments)
      .set({
        status: 'COMPLETED',
        providerTransactionId: event.providerTransactionId ?? `EXT-${event.eventId}`,
        settledAt: now,
        updatedAt: now,
        metadataJson: {
          ...(payment.metadataJson ?? {}),
          verifiedWebhookEventId: event.eventId,
          settledByProvider: payment.externalProvider,
          settledAtIso: now.toISOString(),
        },
      })
      .where(
        and(
          eq(payments.id, payment.id),
          eq(payments.status, 'PENDING'),
          eq(payments.externalProvider, event.provider)
        )
      )
      .returning();

    if (!settledPay) {
      return {
        outcome: 'ALREADY_SETTLED' as const,
        replayed: true,
        paymentId: payment.id,
        referenceCode: payment.referenceCode,
      };
    }

    let finalCreditsDzd = lockedProfile.creditsDzd;
    let finalPlanTier = lockedProfile.planTier;

    if (payment.paymentPurpose === 'WALLET_TOPUP') {
      const balanceBefore = validateDzdAmount(lockedProfile.creditsDzd, {
        min: 0,
        max: MAX_SAFE_DZD_AMOUNT,
        fieldName: 'Current wallet balance',
      });
      const topUpAmount = validateDzdAmount(payment.amountDzd, {
        min: 1,
        max: MAX_SAFE_DZD_AMOUNT,
        fieldName: 'Top-up payment amount',
      });

      const targetBalance = balanceBefore + topUpAmount;
      if (!Number.isSafeInteger(targetBalance) || targetBalance > MAX_SAFE_DZD_AMOUNT) {
        return failVerification(
          `Wallet overflow prevented: balance ${balanceBefore} DZD + ${topUpAmount} DZD exceeds maximum capacity ${MAX_SAFE_DZD_AMOUNT} DZD.`
        );
      }

      const [updatedProfile] = await tx
        .update(studentProfiles)
        .set({
          creditsDzd: sql`${studentProfiles.creditsDzd} + ${topUpAmount}`,
          updatedAt: now,
        })
        .where(eq(studentProfiles.profileUid, payment.profileUid))
        .returning();

      finalCreditsDzd = updatedProfile.creditsDzd;

      await tx.insert(walletLedgerEntries).values({
        profileUid: payment.profileUid,
        paymentId: payment.id,
        entryType: 'TOPUP_CREDIT',
        deltaDzd: payment.amountDzd,
        balanceBeforeDzd: balanceBefore,
        balanceAfterDzd: finalCreditsDzd,
        currency: 'DZD',
        referenceCode: payment.referenceCode,
        idempotencyKey: `topup-credit:${payment.referenceCode}`,
        metadataJson: {
          eventId: event.eventId,
          provider: event.provider,
          providerTransactionId: settledPay.providerTransactionId,
        },
      });

      await tx.insert(auditLogs).values([
        {
          actorUid: payment.profileUid,
          action: 'PAYMENT_STATUS_TRANSITION',
          entityType: 'payment',
          entityId: String(payment.id),
          metadata: {
            referenceCode: payment.referenceCode,
            fromStatus: 'PENDING',
            toStatus: 'COMPLETED',
            eventId: event.eventId,
            provider: event.provider,
          },
        },
        {
          actorUid: payment.profileUid,
          action: 'WALLET_TOPUP_SETTLED',
          entityType: 'wallet',
          entityId: payment.referenceCode,
          metadata: {
            paymentId: payment.id,
            amountDzd: payment.amountDzd,
            balanceBeforeDzd: balanceBefore,
            balanceAfterDzd: finalCreditsDzd,
            eventId: event.eventId,
          },
        },
      ]);
    } else if (payment.paymentPurpose === 'SUBSCRIPTION' && linkedSub) {
      const periodDays = linkedSub.billingCycle === 'YEARLY' ? 365 : 30;
      const periodEnd = new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);

      await tx
        .update(subscriptions)
        .set({ status: 'CANCELLED', updatedAt: now })
        .where(
          and(
            eq(subscriptions.profileUid, payment.profileUid),
            eq(subscriptions.status, 'ACTIVE')
          )
        );

      const [activatedSub] = await tx
        .update(subscriptions)
        .set({
          status: 'ACTIVE',
          currentPeriodStart: now,
          currentPeriodEnd: periodEnd,
          updatedAt: now,
        })
        .where(and(eq(subscriptions.id, linkedSub.id), eq(subscriptions.status, 'PENDING_PAYMENT')))
        .returning();

      if (!activatedSub) {
        throw new FinancialError(
          409,
          'SUBSCRIPTION_ACTIVATION_FAILED',
          'Linked subscription was no longer in PENDING_PAYMENT state; rolling back settlement.'
        );
      }

      await tx
        .update(studentProfiles)
        .set({
          planTier: linkedSub.planTier,
          updatedAt: now,
        })
        .where(eq(studentProfiles.profileUid, payment.profileUid));

      finalPlanTier = linkedSub.planTier;

      await tx.insert(auditLogs).values([
        {
          actorUid: payment.profileUid,
          action: 'PAYMENT_STATUS_TRANSITION',
          entityType: 'payment',
          entityId: String(payment.id),
          metadata: {
            referenceCode: payment.referenceCode,
            fromStatus: 'PENDING',
            toStatus: 'COMPLETED',
            eventId: event.eventId,
            provider: event.provider,
          },
        },
        {
          actorUid: payment.profileUid,
          action: 'SUBSCRIPTION_SETTLED_AND_ACTIVATED',
          entityType: 'subscription',
          entityId: String(linkedSub.id),
          metadata: {
            previousTier: lockedProfile.planTier,
            planTier: linkedSub.planTier,
            billingCycle: linkedSub.billingCycle,
            amountDzd: payment.amountDzd,
            paymentId: payment.id,
            referenceCode: payment.referenceCode,
            eventId: event.eventId,
          },
        },
      ]);
    }

    await tx
      .update(paymentWebhookEvents)
      .set({
        paymentId: payment.id,
        processingStatus: 'PROCESSED',
        processedAt: now,
      })
      .where(eq(paymentWebhookEvents.id, webhookEventRow.id));

    if (internalOptions?.beforeCommitHook) {
      await internalOptions.beforeCommitHook();
    }

    return {
      outcome: 'SETTLED' as const,
      paymentId: payment.id,
      referenceCode: payment.referenceCode,
      creditsDzd: finalCreditsDzd,
      planTier: finalPlanTier,
      notifyUser: {
        uid: payment.profileUid,
        purpose: payment.paymentPurpose,
        amountDzd: payment.amountDzd,
        planTier: finalPlanTier,
        creditsDzd: finalCreditsDzd,
      },
    };
  });

  if ('notifyUser' in result && result.notifyUser) {
    const n = result.notifyUser;
    if (n.purpose === 'WALLET_TOPUP') {
      await createNotification({
        uid: n.uid,
        category: 'SUBSCRIPTION',
        title: `Recharge +${n.amountDzd.toLocaleString('fr-FR')} DZD confirmée`,
        body: `Paiement vérifié (${result.referenceCode}). Nouveau solde : ${n.creditsDzd.toLocaleString('fr-FR')} DZD.`,
        linkPage: 'profile-settings',
      }).catch(() => {});
    } else {
      const meta = getPlanCatalogItem(n.planTier as SubscriptionTier);
      await createNotification({
        uid: n.uid,
        category: 'SUBSCRIPTION',
        title: `Abonnement ${meta.name} activé`,
        body: `Paiement vérifié (${result.referenceCode}). Votre forfait ${meta.name} est désormais actif.`,
        linkPage: 'profile-settings',
      }).catch(() => {});
    }
  }

  return {
    outcome: result.outcome,
    replayed: result.replayed,
    reason: result.reason,
    paymentId: result.paymentId,
    referenceCode: result.referenceCode,
    creditsDzd: result.creditsDzd,
    planTier: result.planTier,
  };
}

export const DEFAULT_STALE_PENDING_PAYMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Safely expires abandoned `PENDING` external payments and their linked `PENDING_PAYMENT`
 * subscriptions older than `maxAgeMs`.
 *
 * - Never touches `COMPLETED`, `FAILED`, or `CANCELLED` payments.
 * - Never modifies `ACTIVE` subscriptions or `student_profiles.credits_dzd` / `plan_tier`.
 * - Locks rows per payment in the global lock order (`student_profiles` -> `payments` -> `subscriptions`)
 *   so concurrent late webhook settlements never deadlock or corrupt state.
 */
export async function expireStalePendingPayments(options?: {
  maxAgeMs?: number;
  now?: Date;
  batchLimit?: number;
  signal?: AbortSignal;
  beforeEachPayment?: () => Promise<void> | void;
}): Promise<{
  expiredPaymentCount: number;
  expiredSubscriptionCount: number;
  referenceCodes: string[];
}> {
  if (options?.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error('Stale pending payment expiration aborted.');
  }

  const now = options?.now ?? new Date();
  const maxAgeMs = Math.max(60_000, options?.maxAgeMs ?? DEFAULT_STALE_PENDING_PAYMENT_MAX_AGE_MS);
  const cutoff = new Date(now.getTime() - maxAgeMs);
  const batchLimit = Math.max(1, Math.min(200, options?.batchLimit ?? 50));

  const staleCandidates = await db
    .select({
      id: payments.id,
      profileUid: payments.profileUid,
      referenceCode: payments.referenceCode,
    })
    .from(payments)
    .where(and(eq(payments.status, 'PENDING'), lte(payments.createdAt, cutoff)))
    .limit(batchLimit);

  let expiredPaymentCount = 0;
  let expiredSubscriptionCount = 0;
  const referenceCodes: string[] = [];

  for (const candidate of staleCandidates) {
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Stale pending payment expiration aborted.');
    }
    if (options?.beforeEachPayment) {
      await options.beforeEachPayment();
    }

    const expired = await db.transaction(async (tx) => {
      // Global lock order: student_profiles -> payments -> subscriptions
      await tx
        .select({ profileUid: studentProfiles.profileUid })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, candidate.profileUid))
        .for('update');

      const [lockedPayment] = await tx
        .select()
        .from(payments)
        .where(
          and(
            eq(payments.id, candidate.id),
            eq(payments.status, 'PENDING'),
            lte(payments.createdAt, cutoff)
          )
        )
        .for('update');

      if (!lockedPayment) {
        return { paymentExpired: false, subExpired: false };
      }

      assertValidPaymentTransition(lockedPayment.status, 'CANCELLED');

      const [updatedPay] = await tx
        .update(payments)
        .set({
          status: 'CANCELLED',
          failureReason: `Expired automatically after remaining unsettled for more than ${Math.round(maxAgeMs / 60_000)} minutes.`,
          updatedAt: now,
        })
        .where(and(eq(payments.id, lockedPayment.id), eq(payments.status, 'PENDING')))
        .returning();

      if (!updatedPay) {
        return { paymentExpired: false, subExpired: false };
      }

      let subExpired = false;
      if (lockedPayment.subscriptionId) {
        const updatedSubs = await tx
          .update(subscriptions)
          .set({ status: 'EXPIRED', updatedAt: now })
          .where(
            and(
              eq(subscriptions.id, lockedPayment.subscriptionId),
              eq(subscriptions.status, 'PENDING_PAYMENT')
            )
          )
          .returning({ id: subscriptions.id });
        subExpired = updatedSubs.length > 0;
      }

      await tx.insert(auditLogs).values({
        actorUid: lockedPayment.profileUid,
        action: 'PAYMENT_STALE_PENDING_EXPIRED',
        entityType: 'payment',
        entityId: String(lockedPayment.id),
        metadata: {
          referenceCode: lockedPayment.referenceCode,
          fromStatus: 'PENDING',
          toStatus: 'CANCELLED',
          subscriptionId: lockedPayment.subscriptionId,
          subscriptionExpired: subExpired,
        },
      });

      return { paymentExpired: true, subExpired, referenceCode: lockedPayment.referenceCode };
    });

    if (expired.paymentExpired && expired.referenceCode) {
      expiredPaymentCount += 1;
      referenceCodes.push(expired.referenceCode);
      if (expired.subExpired) {
        expiredSubscriptionCount += 1;
      }
    }
  }

  return {
    expiredPaymentCount,
    expiredSubscriptionCount,
    referenceCodes,
  };
}
