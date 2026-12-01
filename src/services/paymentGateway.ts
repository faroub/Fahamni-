import crypto from 'crypto';
import { z } from 'zod';

export type ExternalProviderName =
  | 'CHARGILY_PAY'
  | 'CONFIGURED_WEBHOOK_GATEWAY'
  | 'WALLET_LEDGER'
  | 'UNCONFIGURED_GATEWAY';

export interface PaymentProviderStatus {
  configured: boolean;
  checkoutConfigured: boolean;
  webhookConfigured: boolean;
  providerName: 'CHARGILY_PAY' | 'CONFIGURED_WEBHOOK_GATEWAY' | 'NONE';
  mode: 'live' | 'test' | 'unconfigured';
}

export interface ExternalCheckoutInput {
  referenceCode: string;
  profileUid: string;
  paymentPurpose: 'SUBSCRIPTION' | 'WALLET_TOPUP';
  amountDzd: number;
  paymentMethod: 'EDAHABIA' | 'CIB' | 'BARIDIMOB';
  intendedPlanTier?: 'STUDENT_PRO' | 'PREMIUM' | null;
  intendedBillingCycle?: 'MONTHLY' | 'YEARLY' | null;
  description: string;
}

export interface ExternalCheckoutResult {
  configured: boolean;
  externalProvider: ExternalProviderName;
  checkoutId: string | null;
  checkoutUrl: string | null;
  error?: string;
}

export interface VerifiedWebhookPaymentEvent {
  provider: 'CHARGILY_PAY' | 'CONFIGURED_WEBHOOK_GATEWAY';
  eventId: string;
  eventType: string;
  verifiedStatus: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  referenceCode: string;
  providerCheckoutId: string | null;
  providerTransactionId: string | null;
  amountDzd: number;
  currency: string;
  customerUid: string;
  intendedPlanTier: 'STUDENT_PRO' | 'PREMIUM' | null;
  intendedBillingCycle: 'MONTHLY' | 'YEARLY' | null;
  failureReason: string | null;
  signatureHash: string;
  payloadSha256: string;
}

export type WebhookVerificationResult =
  | { ok: true; event: VerifiedWebhookPaymentEvent }
  | { ok: false; statusCode: number; error: string; code: string };

const CHARGILY_ENDPOINTS = {
  live: 'https://pay.chargily.net/api/v2/checkouts',
  test: 'https://pay.chargily.net/test/api/v2/checkouts',
} as const;

function getHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string | null {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      if (Array.isArray(v)) return v[0]?.trim() || null;
      return typeof v === 'string' && v.trim() ? v.trim() : null;
    }
  }
  return null;
}

function timingSafeHexEqual(expectedHex: string, receivedHex: string): boolean {
  const cleanExpected = expectedHex.trim().toLowerCase().replace(/^sha256=/, '');
  const cleanReceived = receivedHex.trim().toLowerCase().replace(/^sha256=/, '');
  if (!/^[a-f0-9]+$/.test(cleanExpected) || !/^[a-f0-9]+$/.test(cleanReceived)) {
    return false;
  }
  const a = Buffer.from(cleanExpected, 'hex');
  const b = Buffer.from(cleanReceived, 'hex');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

export type ChargilyMode = 'live' | 'test';

export interface ValidatedPaymentGatewayConfig {
  valid: boolean;
  errors: string[];
  status: PaymentProviderStatus;
  endpoint: string | null;
}

const PAYMENT_PLACEHOLDER_VALUES = new Set([
  'changeme',
  'replace_me',
  'your_api_key_here',
  'your_secret_here',
  'secret',
  'placeholder',
]);

function isEmptyOrPlaceholderCredential(value: string | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PAYMENT_PLACEHOLDER_VALUES.has(trimmed.toLowerCase())) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  return false;
}

/**
 * Validates payment provider configuration strictly and fail-closed.
 * - Never defaults missing or invalid `CHARGILY_MODE` to `live`.
 * - Accepts only exact `'live'` or `'test'` for `CHARGILY_MODE`.
 * - Prevents `test` mode from using live credentials or production checkout endpoints.
 * - Requires all mandatory production credentials (`CHARGILY_API_KEY`, `CHARGILY_WEBHOOK_SECRET`,
 *   and HTTPS `APP_URL`) in `live` mode.
 * - Ensures generic webhook-only (`PAYMENT_WEBHOOK_SECRET`) never enables external checkout.
 */
export function validatePaymentGatewayConfig(
  env: NodeJS.ProcessEnv = process.env
): ValidatedPaymentGatewayConfig {
  const chargilyApiKey = env.CHARGILY_API_KEY?.trim() || '';
  const chargilyWebhookSecret = env.CHARGILY_WEBHOOK_SECRET?.trim() || '';
  const genericWebhookSecret = env.PAYMENT_WEBHOOK_SECRET?.trim() || '';
  const rawMode = env.CHARGILY_MODE?.trim() ?? '';
  const appUrl = env.APP_URL?.trim() || '';

  const hasApiKey = !isEmptyOrPlaceholderCredential(chargilyApiKey);
  const hasChargilyWebhook = !isEmptyOrPlaceholderCredential(chargilyWebhookSecret);
  const hasGenericWebhook = !isEmptyOrPlaceholderCredential(genericWebhookSecret);
  const hasAnyChargilyVar = Boolean(
    env.CHARGILY_API_KEY?.trim() ||
      env.CHARGILY_WEBHOOK_SECRET?.trim() ||
      env.CHARGILY_MODE?.trim()
  );

  const errors: string[] = [];

  if (hasAnyChargilyVar) {
    if (!rawMode) {
      errors.push('CHARGILY_MODE is required and must be explicitly set to "live" or "test"');
    } else if (rawMode !== 'live' && rawMode !== 'test') {
      errors.push(`CHARGILY_MODE must be exactly "live" or "test" (received "${rawMode}")`);
    }

    if (!hasApiKey) {
      errors.push('CHARGILY_API_KEY is required when Chargily payment gateway is configured');
    }
    if (!hasChargilyWebhook) {
      errors.push('CHARGILY_WEBHOOK_SECRET is required when Chargily payment gateway is configured');
    }

    if (rawMode === 'test' && hasApiKey && /^live_/i.test(chargilyApiKey)) {
      errors.push('CHARGILY_MODE=test cannot use a live-prefixed CHARGILY_API_KEY');
    }

    if (rawMode === 'live') {
      if (hasApiKey && /^test_/i.test(chargilyApiKey)) {
        errors.push('CHARGILY_MODE=live cannot use a test-prefixed CHARGILY_API_KEY');
      }
      if (!appUrl || !/^https:\/\//i.test(appUrl)) {
        errors.push('CHARGILY_MODE=live requires APP_URL to be configured with https://');
      }
    }

    if (errors.length === 0 && (rawMode === 'live' || rawMode === 'test')) {
      return {
        valid: true,
        errors: [],
        status: {
          configured: true,
          checkoutConfigured: true,
          webhookConfigured: true,
          providerName: 'CHARGILY_PAY',
          mode: rawMode,
        },
        endpoint: CHARGILY_ENDPOINTS[rawMode],
      };
    }

    // Fail closed: invalid or partial Chargily configuration NEVER enables checkout or defaults to live
    return {
      valid: false,
      errors,
      status: {
        configured: false,
        checkoutConfigured: false,
        webhookConfigured: hasGenericWebhook,
        providerName: hasGenericWebhook ? 'CONFIGURED_WEBHOOK_GATEWAY' : 'NONE',
        mode: 'unconfigured',
      },
      endpoint: null,
    };
  }

  if (hasGenericWebhook) {
    return {
      valid: true,
      errors: [],
      status: {
        configured: true,
        checkoutConfigured: false,
        webhookConfigured: true,
        providerName: 'CONFIGURED_WEBHOOK_GATEWAY',
        mode: 'unconfigured',
      },
      endpoint: null,
    };
  }

  return {
    valid: true,
    errors: [],
    status: {
      configured: false,
      checkoutConfigured: false,
      webhookConfigured: false,
      providerName: 'NONE',
      mode: 'unconfigured',
    },
    endpoint: null,
  };
}

export function getPaymentProviderStatus(
  env: NodeJS.ProcessEnv = process.env
): PaymentProviderStatus {
  return validatePaymentGatewayConfig(env).status;
}

export const EXTERNAL_CHECKOUT_TIMEOUT_MS = 10_000;

/**
 * Initiates a hosted checkout session ONLY when genuine Chargily Pay credentials
 * and an explicit valid `CHARGILY_MODE` (`live` | `test`) are configured in `process.env`.
 * Re-validates configuration at execution time so runtime config drift fails closed
 * without initiating any live payment request. Never simulates payment settlement.
 */
export async function createExternalCheckoutSession(
  input: ExternalCheckoutInput,
  options?: {
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    env?: NodeJS.ProcessEnv;
  }
): Promise<ExternalCheckoutResult> {
  const runtimeEnv = options?.env ?? process.env;
  const validated = validatePaymentGatewayConfig(runtimeEnv);
  const { status, endpoint } = validated;

  if (!validated.valid) {
    return {
      configured: false,
      externalProvider: 'UNCONFIGURED_GATEWAY',
      checkoutId: null,
      checkoutUrl: null,
      error: `Payment gateway configuration is invalid: ${validated.errors.join('; ')}.`,
    };
  }

  if (
    !status.checkoutConfigured ||
    status.providerName !== 'CHARGILY_PAY' ||
    !endpoint ||
    (status.mode !== 'live' && status.mode !== 'test')
  ) {
    return {
      configured: status.configured,
      externalProvider:
        status.providerName === 'CONFIGURED_WEBHOOK_GATEWAY'
          ? 'CONFIGURED_WEBHOOK_GATEWAY'
          : 'UNCONFIGURED_GATEWAY',
      checkoutId: null,
      checkoutUrl: null,
    };
  }

  // Defense-in-depth endpoint isolation check
  if (status.mode === 'test' && endpoint !== CHARGILY_ENDPOINTS.test) {
    return {
      configured: false,
      externalProvider: 'UNCONFIGURED_GATEWAY',
      checkoutId: null,
      checkoutUrl: null,
      error: 'Test mode refused to use non-test checkout endpoint.',
    };
  }

  const apiKey = runtimeEnv.CHARGILY_API_KEY!.trim();
  const appUrl = (runtimeEnv.APP_URL || '').trim().replace(/\/+$/, '');
  const timeoutMs = Math.max(50, Math.min(30_000, options?.timeoutMs ?? EXTERNAL_CHECKOUT_TIMEOUT_MS));
  const fetchFn = options?.fetchImpl ?? fetch;

  const chargilyMethod = input.paymentMethod === 'CIB' ? 'cib' : 'edahabia';
  const abortController = new AbortController();
  const timeoutTimer = setTimeout(() => {
    abortController.abort(new Error(`EXTERNAL_CHECKOUT_TIMEOUT_${timeoutMs}MS`));
  }, timeoutMs);
  timeoutTimer.unref?.();

  try {
    const response = await fetchFn(endpoint, {
      method: 'POST',
      signal: abortController.signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        amount: input.amountDzd,
        currency: 'dzd',
        payment_method: chargilyMethod,
        description: input.description,
        success_url: appUrl ? `${appUrl}/?payment=pending&ref=${encodeURIComponent(input.referenceCode)}` : undefined,
        failure_url: appUrl ? `${appUrl}/?payment=failed&ref=${encodeURIComponent(input.referenceCode)}` : undefined,
        webhook_endpoint: appUrl ? `${appUrl}/api/payments/webhook` : undefined,
        metadata: {
          referenceCode: input.referenceCode,
          customerUid: input.profileUid,
          paymentPurpose: input.paymentPurpose,
          intendedPlanTier: input.intendedPlanTier ?? null,
          intendedBillingCycle: input.intendedBillingCycle ?? null,
        },
      }),
    });

    if (!response.ok) {
      return {
        configured: true,
        externalProvider: 'CHARGILY_PAY',
        checkoutId: null,
        checkoutUrl: null,
        error: `External payment gateway returned HTTP ${response.status}. Payment remains pending.`,
      };
    }

    const body = (await response.json()) as { id?: string; checkout_url?: string };
    const allowedCheckoutPrefix =
      status.mode === 'test' ? /^https:\/\/pay\.chargily\.net\/test\//i : /^https:\/\/pay\.chargily\.net\//i;
    const isForbiddenTestProdUrl =
      status.mode === 'test' &&
      typeof body.checkout_url === 'string' &&
      /^https:\/\/pay\.chargily\.net\//i.test(body.checkout_url) &&
      !/^https:\/\/pay\.chargily\.net\/test\//i.test(body.checkout_url);
    if (isForbiddenTestProdUrl) {
      return {
        configured: true,
        externalProvider: 'CHARGILY_PAY',
        checkoutId: null,
        checkoutUrl: null,
        error: 'Test mode rejected a non-test checkout URL returned by the payment gateway.',
      };
    }

    const checkoutUrl =
      typeof body.checkout_url === 'string' && allowedCheckoutPrefix.test(body.checkout_url)
        ? body.checkout_url
        : null;

    return {
      configured: true,
      externalProvider: 'CHARGILY_PAY',
      checkoutId: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : null,
      checkoutUrl,
    };
  } catch (err) {
    const isAbortOrTimeout =
      abortController.signal.aborted ||
      (err instanceof Error &&
        (err.name === 'AbortError' ||
          err.name === 'TimeoutError' ||
          err.message.includes('EXTERNAL_CHECKOUT_TIMEOUT')));
    return {
      configured: true,
      externalProvider: 'CHARGILY_PAY',
      checkoutId: null,
      checkoutUrl: null,
      error: isAbortOrTimeout
        ? `External payment gateway timed out after ${timeoutMs}ms. Payment remains pending.`
        : err instanceof Error
          ? err.message
          : 'Unable to reach external payment gateway.',
    };
  } finally {
    clearTimeout(timeoutTimer);
  }
}

export function computeTimestampedWebhookSignature(
  rawBody: string | Buffer,
  timestampSeconds: number,
  secret: string
): string {
  const payloadString = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestampSeconds}.${payloadString}`)
    .digest('hex');
}

export function computeChargilyWebhookSignature(rawBody: string | Buffer, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
}

const chargilyWebhookSchema = z.object({
  id: z.string().trim().min(1).max(160),
  type: z.enum(['checkout.paid', 'checkout.failed', 'checkout.canceled', 'checkout.expired']),
  data: z.object({
    id: z.string().trim().min(1).max(160),
    amount: z.number().int().positive(),
    currency: z.string().trim().min(3).max(8),
    status: z.string().trim().min(1).max(40),
    failure_reason: z.string().max(300).nullable().optional(),
    metadata: z.object({
      referenceCode: z.string().trim().min(3).max(120),
      customerUid: z.string().trim().min(1).max(128),
      intendedPlanTier: z.enum(['STUDENT_PRO', 'PREMIUM']).nullable().optional(),
      intendedBillingCycle: z.enum(['MONTHLY', 'YEARLY']).nullable().optional(),
    }),
  }),
});

const canonicalGatewayWebhookSchema = z.object({
  eventId: z.string().trim().min(3).max(160),
  eventType: z.enum(['payment.completed', 'payment.failed', 'payment.cancelled']),
  referenceCode: z.string().trim().min(3).max(120),
  providerTransactionId: z.string().trim().min(2).max(160).nullable().optional(),
  providerCheckoutId: z.string().trim().min(2).max(160).nullable().optional(),
  status: z.enum(['COMPLETED', 'FAILED', 'CANCELLED']),
  amountDzd: z.number().int().positive(),
  currency: z.string().trim().min(3).max(8),
  customerUid: z.string().trim().min(1).max(128),
  intendedPlanTier: z.enum(['STUDENT_PRO', 'PREMIUM']).nullable().optional(),
  intendedBillingCycle: z.enum(['MONTHLY', 'YEARLY']).nullable().optional(),
  failureReason: z.string().max(300).nullable().optional(),
});

/**
 * Cryptographically verifies an incoming payment webhook against the raw request body.
 * Fails closed when webhook secrets are unconfigured or signatures/timestamps are invalid.
 */
export function verifyAndParsePaymentWebhook(input: {
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  nowMs?: number;
}): WebhookVerificationResult {
  const chargilySecret = process.env.CHARGILY_WEBHOOK_SECRET?.trim() || '';
  const genericSecret = process.env.PAYMENT_WEBHOOK_SECRET?.trim() || '';

  if (!chargilySecret && !genericSecret) {
    return {
      ok: false,
      statusCode: 503,
      code: 'WEBHOOK_NOT_CONFIGURED',
      error: 'External payment webhook settlement is not configured on this server.',
    };
  }

  if (!input.rawBody || input.rawBody.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EMPTY_WEBHOOK_BODY',
      error: 'Empty webhook payload.',
    };
  }

  const nowSec = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const toleranceSec = Math.max(
    30,
    Math.min(900, Number(process.env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS) || 300)
  );
  const payloadSha256 = crypto.createHash('sha256').update(input.rawBody).digest('hex');

  const fahamniSig = getHeaderValue(input.headers, 'x-fahamni-signature');
  const fahamniTsRaw = getHeaderValue(input.headers, 'x-fahamni-timestamp');
  const chargilySig = getHeaderValue(input.headers, 'signature');

  let verifiedProvider: 'CHARGILY_PAY' | 'CONFIGURED_WEBHOOK_GATEWAY' | null = null;
  let verifiedSignatureRaw = '';

  if (fahamniSig && genericSecret) {
    const ts = Number(fahamniTsRaw);
    if (!Number.isInteger(ts) || ts <= 0) {
      return {
        ok: false,
        statusCode: 401,
        code: 'MISSING_OR_INVALID_TIMESTAMP',
        error: 'Webhook timestamp header is missing or invalid.',
      };
    }
    if (Math.abs(nowSec - ts) > toleranceSec) {
      return {
        ok: false,
        statusCode: 401,
        code: 'EXPIRED_WEBHOOK_TIMESTAMP',
        error: 'Webhook timestamp is outside the allowed replay protection window.',
      };
    }
    const expected = computeTimestampedWebhookSignature(input.rawBody, ts, genericSecret);
    if (!timingSafeHexEqual(expected, fahamniSig)) {
      return {
        ok: false,
        statusCode: 401,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        error: 'Invalid webhook HMAC signature.',
      };
    }
    verifiedProvider = 'CONFIGURED_WEBHOOK_GATEWAY';
    verifiedSignatureRaw = fahamniSig;
  } else if (chargilySig && chargilySecret) {
    const expected = computeChargilyWebhookSignature(input.rawBody, chargilySecret);
    if (!timingSafeHexEqual(expected, chargilySig)) {
      return {
        ok: false,
        statusCode: 401,
        code: 'INVALID_WEBHOOK_SIGNATURE',
        error: 'Invalid Chargily Pay webhook signature.',
      };
    }
    verifiedProvider = 'CHARGILY_PAY';
    verifiedSignatureRaw = chargilySig;
  } else {
    return {
      ok: false,
      statusCode: 401,
      code: 'MISSING_WEBHOOK_SIGNATURE',
      error: 'Missing or unverified webhook signature header.',
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.rawBody.toString('utf8'));
  } catch {
    return {
      ok: false,
      statusCode: 400,
      code: 'MALFORMED_WEBHOOK_JSON',
      error: 'Webhook payload is not valid JSON.',
    };
  }

  const signatureHash = crypto.createHash('sha256').update(verifiedSignatureRaw).digest('hex');

  if (verifiedProvider === 'CHARGILY_PAY') {
    const parsed = chargilyWebhookSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_CHARGILY_PAYLOAD',
        error: parsed.error.issues[0]?.message || 'Invalid Chargily webhook payload.',
      };
    }

    const d = parsed.data;
    const statusMap: Record<typeof d.type, 'COMPLETED' | 'FAILED' | 'CANCELLED'> = {
      'checkout.paid': 'COMPLETED',
      'checkout.failed': 'FAILED',
      'checkout.canceled': 'CANCELLED',
      'checkout.expired': 'CANCELLED',
    };
    const verifiedStatus = statusMap[d.type];

    // Confirm data.status aligns with event type for settlement
    if (verifiedStatus === 'COMPLETED' && d.data.status.toLowerCase() !== 'paid') {
      return {
        ok: false,
        statusCode: 400,
        code: 'STATUS_MISMATCH',
        error: 'Chargily checkout status does not confirm paid settlement.',
      };
    }

    return {
      ok: true,
      event: {
        provider: 'CHARGILY_PAY',
        eventId: d.id,
        eventType: d.type,
        verifiedStatus,
        referenceCode: d.data.metadata.referenceCode,
        providerCheckoutId: d.data.id,
        providerTransactionId: d.data.id,
        amountDzd: d.data.amount,
        currency: d.data.currency.toUpperCase(),
        customerUid: d.data.metadata.customerUid,
        intendedPlanTier: d.data.metadata.intendedPlanTier ?? null,
        intendedBillingCycle: d.data.metadata.intendedBillingCycle ?? null,
        failureReason: d.data.failure_reason ?? null,
        signatureHash,
        payloadSha256,
      },
    };
  }

  const parsed = canonicalGatewayWebhookSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_GATEWAY_PAYLOAD',
      error: parsed.error.issues[0]?.message || 'Invalid payment webhook payload.',
    };
  }

  const d = parsed.data;
  const expectedStatusByType: Record<typeof d.eventType, 'COMPLETED' | 'FAILED' | 'CANCELLED'> = {
    'payment.completed': 'COMPLETED',
    'payment.failed': 'FAILED',
    'payment.cancelled': 'CANCELLED',
  };

  if (expectedStatusByType[d.eventType] !== d.status) {
    return {
      ok: false,
      statusCode: 400,
      code: 'EVENT_STATUS_MISMATCH',
      error: 'Webhook eventType does not match transaction status.',
    };
  }

  if (d.status === 'COMPLETED' && !d.providerTransactionId) {
    return {
      ok: false,
      statusCode: 400,
      code: 'MISSING_PROVIDER_TRANSACTION_ID',
      error: 'Completed settlement webhook must include providerTransactionId.',
    };
  }

  return {
    ok: true,
    event: {
      provider: 'CONFIGURED_WEBHOOK_GATEWAY',
      eventId: d.eventId,
      eventType: d.eventType,
      verifiedStatus: d.status,
      referenceCode: d.referenceCode,
      providerCheckoutId: d.providerCheckoutId ?? null,
      providerTransactionId: d.providerTransactionId ?? null,
      amountDzd: d.amountDzd,
      currency: d.currency.toUpperCase(),
      customerUid: d.customerUid,
      intendedPlanTier: d.intendedPlanTier ?? null,
      intendedBillingCycle: d.intendedBillingCycle ?? null,
      failureReason: d.failureReason ?? null,
      signatureHash,
      payloadSha256,
    },
  };
}
