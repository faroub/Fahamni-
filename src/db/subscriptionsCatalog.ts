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
export const ALLOWED_TOPUP_SET = new Set<number>(ALLOWED_TOPUP_PACKS_DZD);
export const EXTERNAL_PAYMENT_METHODS = new Set<string>(['EDAHABIA', 'CIB']);

export const ALLOWED_PAYMENT_TRANSITIONS: Record<PaymentStatus, ReadonlySet<PaymentStatus>> = {
  PENDING: new Set<PaymentStatus>(['COMPLETED', 'FAILED', 'CANCELLED']),
  COMPLETED: new Set<PaymentStatus>([]),
  FAILED: new Set<PaymentStatus>([]),
  CANCELLED: new Set<PaymentStatus>([]),
};
