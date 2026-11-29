import crypto from 'crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { auditLogs, payments, studentProfiles, subscriptions } from './schema.ts';
import { HydratedUserAccount } from './users.ts';
import { createNotification } from './notifications.ts';

export type SubscriptionTier = 'FREE' | 'STUDENT_PRO' | 'PREMIUM';
export type BillingCycle = 'MONTHLY' | 'YEARLY';
export type PaymentMethod = 'EDAHABIA' | 'CIB' | 'BARIDIMOB' | 'WALLET_DZD' | 'FREE_TIER';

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
      '15 messages Tuteur Gemini AI / jour',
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
      '100 messages Tuteur Gemini AI / jour (Arabe, Darija, FR, EN)',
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
      '500 messages Tuteur Gemini AI / jour haute priorité',
      'Diagnostics avancés multi-matières & remédiation illimitée',
      'Accès intégral Annales Universitaires (LMD) & Corrigés',
      'Simulations inter-wilayas illimitées + Rapports ONEC détaillés',
      'Conservation illimitée des conversations et archives IA',
    ],
  },
];

export const ALLOWED_TOPUP_PACKS_DZD = [500, 1000, 2000, 5000] as const;

export function getPlanCatalogItem(tier: SubscriptionTier): PlanCatalogItem {
  return PLAN_CATALOG.find((p) => p.tier === tier) ?? PLAN_CATALOG[0];
}

export async function getSubscriptionOverview(account: HydratedUserAccount) {
  try {
    const [subRows, paymentRows] = await Promise.all([
      db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.profileUid, account.uid))
        .orderBy(desc(subscriptions.createdAt))
        .limit(10),
      db
        .select()
        .from(payments)
        .where(eq(payments.profileUid, account.uid))
        .orderBy(desc(payments.createdAt))
        .limit(20),
    ]);

    const activeSub = subRows.find((s) => s.status === 'ACTIVE') ?? null;
    const currentTier = (account.studentProfile.planTier as SubscriptionTier) || 'FREE';
    const currentPlanMeta = getPlanCatalogItem(currentTier);

    return {
      planTier: currentTier,
      creditsDzd: account.studentProfile.creditsDzd,
      activeSubscription: activeSub ?? {
        id: 0,
        planTier: currentTier,
        billingCycle: 'MONTHLY',
        priceDzd: currentPlanMeta.monthlyPriceDzd,
        status: 'ACTIVE',
        aiDailyLimit: currentPlanMeta.aiDailyLimit,
        currentPeriodStart: new Date(),
        currentPeriodEnd: null,
      },
      entitlements: {
        aiDailyLimit: account.role === 'ADMIN' ? 1000 : currentPlanMeta.aiDailyLimit,
        pdfDownloads: true,
        ocrHandwriting: currentTier !== 'FREE' || account.role === 'ADMIN',
        unlimitedMocks: currentTier === 'PREMIUM' || account.role === 'ADMIN',
      },
      catalog: PLAN_CATALOG,
      topUpPacksDzd: ALLOWED_TOPUP_PACKS_DZD,
      payments: paymentRows,
    };
  } catch (error) {
    console.error('Database error in getSubscriptionOverview:', error);
    throw new Error('Unable to load subscription details.', { cause: error });
  }
}

export async function activateSubscriptionPlan(input: {
  uid: string;
  planTier: SubscriptionTier;
  billingCycle: BillingCycle;
  paymentMethod: PaymentMethod;
}) {
  try {
    const planMeta = getPlanCatalogItem(input.planTier);
    const priceDzd =
      input.billingCycle === 'YEARLY' ? planMeta.yearlyPriceDzd : planMeta.monthlyPriceDzd;

    // If paying with wallet credits, ensure sufficient DZD balance atomically
    if (priceDzd > 0 && input.paymentMethod === 'WALLET_DZD') {
      const [profileRow] = await db
        .select({ creditsDzd: studentProfiles.creditsDzd })
        .from(studentProfiles)
        .where(eq(studentProfiles.profileUid, input.uid))
        .limit(1);

      if (!profileRow || profileRow.creditsDzd < priceDzd) {
        const err = new Error(
          `Solde portefeuille insuffisant (${profileRow?.creditsDzd ?? 0} DZD disponibles pour ${priceDzd.toLocaleString('fr-FR')} DZD requis). Rechargez votre portefeuille ou utilisez Edahabia / CIB.`
        ) as Error & { statusCode?: number };
        err.statusCode = 400;
        throw err;
      }

      await db
        .update(studentProfiles)
        .set({
          creditsDzd: sql`${studentProfiles.creditsDzd} - ${priceDzd}`,
          updatedAt: new Date(),
        })
        .where(eq(studentProfiles.profileUid, input.uid));
    }

    // Cancel any existing ACTIVE subscriptions for this user
    await db
      .update(subscriptions)
      .set({ status: 'CANCELLED', updatedAt: new Date() })
      .where(and(eq(subscriptions.profileUid, input.uid), eq(subscriptions.status, 'ACTIVE')));

    const now = new Date();
    const periodDays = input.billingCycle === 'YEARLY' ? 365 : 30;
    const periodEnd =
      input.planTier === 'FREE'
        ? null
        : new Date(now.getTime() + periodDays * 24 * 60 * 60 * 1000);

    const [createdSub] = await db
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

    let paymentRecord = null;
    if (priceDzd > 0) {
      const referenceCode = `FAH-SUB-${Date.now().toString(36).toUpperCase()}-${crypto
        .randomBytes(2)
        .toString('hex')
        .toUpperCase()}`;

      const [payRow] = await db
        .insert(payments)
        .values({
          profileUid: input.uid,
          subscriptionId: createdSub.id,
          amountDzd: priceDzd,
          currency: 'DZD',
          provider: input.paymentMethod,
          referenceCode,
          status: 'COMPLETED',
          metadataJson: {
            planTier: input.planTier,
            billingCycle: input.billingCycle,
            planName: planMeta.name,
            settlementMode: 'MODULAR_DZD_LEDGER',
          },
        })
        .returning();
      paymentRecord = payRow;
    }

    await db
      .update(studentProfiles)
      .set({
        planTier: input.planTier,
        updatedAt: new Date(),
      })
      .where(eq(studentProfiles.profileUid, input.uid));

    await db.insert(auditLogs).values({
      actorUid: input.uid,
      action: 'SUBSCRIPTION_ACTIVATED',
      entityType: 'subscription',
      entityId: String(createdSub.id),
      metadata: {
        planTier: input.planTier,
        billingCycle: input.billingCycle,
        priceDzd,
        paymentMethod: input.paymentMethod,
      },
    });

    await createNotification({
      uid: input.uid,
      category: 'SUBSCRIPTION',
      title: `Abonnement ${planMeta.name} activé`,
      body:
        priceDzd > 0
          ? `Votre forfait ${planMeta.name} (${input.billingCycle === 'YEARLY' ? 'Annuel' : 'Mensuel'} — ${priceDzd.toLocaleString('fr-FR')} DZD) est actif. Quota Tuteur IA : ${planMeta.aiDailyLimit} req/jour.`
          : `Votre compte est passé sur le ${planMeta.name} (${planMeta.aiDailyLimit} req IA/jour).`,
      linkPage: 'profile-settings',
    }).catch(() => {});

    return { subscription: createdSub, payment: paymentRecord };
  } catch (error) {
    if (error instanceof Error && (error as Error & { statusCode?: number }).statusCode) {
      throw error;
    }
    console.error('Database error in activateSubscriptionPlan:', error);
    throw new Error('Unable to activate subscription plan.', { cause: error });
  }
}

export async function topUpWalletCredits(input: {
  uid: string;
  amountDzd: number;
  paymentMethod: 'EDAHABIA' | 'CIB' | 'BARIDIMOB';
}) {
  try {
    const referenceCode = `FAH-TOP-${Date.now().toString(36).toUpperCase()}-${crypto
      .randomBytes(2)
      .toString('hex')
      .toUpperCase()}`;

    const [payRow] = await db
      .insert(payments)
      .values({
        profileUid: input.uid,
        amountDzd: input.amountDzd,
        currency: 'DZD',
        provider: input.paymentMethod,
        referenceCode,
        status: 'COMPLETED',
        metadataJson: {
          type: 'WALLET_TOPUP',
          settlementMode: 'MODULAR_DZD_LEDGER',
        },
      })
      .returning();

    const [updatedProfile] = await db
      .update(studentProfiles)
      .set({
        creditsDzd: sql`${studentProfiles.creditsDzd} + ${input.amountDzd}`,
        updatedAt: new Date(),
      })
      .where(eq(studentProfiles.profileUid, input.uid))
      .returning();

    await db.insert(auditLogs).values({
      actorUid: input.uid,
      action: 'WALLET_TOPUP_RECORDED',
      entityType: 'payment',
      entityId: String(payRow.id),
      metadata: {
        amountDzd: input.amountDzd,
        paymentMethod: input.paymentMethod,
        referenceCode,
      },
    });

    await createNotification({
      uid: input.uid,
      category: 'SUBSCRIPTION',
      title: `Recharge +${input.amountDzd.toLocaleString('fr-FR')} DZD confirmée`,
      body: `Référence ${referenceCode} via ${input.paymentMethod}. Nouveau solde : ${(updatedProfile?.creditsDzd ?? 0).toLocaleString('fr-FR')} DZD.`,
      linkPage: 'profile-settings',
    }).catch(() => {});

    return { payment: payRow, newCreditsDzd: updatedProfile?.creditsDzd ?? 0 };
  } catch (error) {
    console.error('Database error in topUpWalletCredits:', error);
    throw new Error('Unable to process DZD credit top-up.', { cause: error });
  }
}
