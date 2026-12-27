import crypto from 'crypto';
import { z } from 'zod';
import { logger } from '../lib/logger.ts';

export type PaymentGatewayErrorCode =
  | 'PAYMENT_GATEWAY_TIMEOUT'
  | 'PAYMENT_GATEWAY_UNAVAILABLE'
  | 'PAYMENT_GATEWAY_INVALID_RESPONSE'
  | 'PAYMENT_CONFIGURATION_ERROR';

export class PaymentGatewayError extends Error {
  statusCode: number;
  code: PaymentGatewayErrorCode;

  constructor(
    message: string,
    statusCode = 503,
    code: PaymentGatewayErrorCode = 'PAYMENT_GATEWAY_UNAVAILABLE'
  ) {
    super(message);
    this.name = 'PaymentGatewayError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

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

export type SupportedExternalPaymentMethod = 'EDAHABIA' | 'CIB';

export interface ExternalCheckoutInput {
  referenceCode: string;
  profileUid: string;
  paymentPurpose: 'SUBSCRIPTION' | 'WALLET_TOPUP';
  amountDzd: number;
  paymentMethod: SupportedExternalPaymentMethod;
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

const CHARGILY_TRUSTED_HOSTNAME = 'pay.chargily.net';

const CHARGILY_ENDPOINTS = {
  live: 'https://pay.chargily.net/api/v2/checkouts',
  test: 'https://pay.chargily.net/test/api/v2/checkouts',
} as const;

export const CHARGILY_PAYMENT_METHOD_MAP: Readonly<
  Record<SupportedExternalPaymentMethod, 'edahabia' | 'cib'>
> = Object.freeze({
  EDAHABIA: 'edahabia',
  CIB: 'cib',
});

/**
 * Explicitly maps each supported FAHAMNI external payment method to its exact
 * Chargily Pay V2 `payment_method` identifier. Never silently substitutes an
 * unsupported payment method (such as BARIDIMOB) for another method.
 */
export function mapPaymentMethodToChargily(paymentMethod: string): 'edahabia' | 'cib' {
  if (paymentMethod === 'EDAHABIA') return CHARGILY_PAYMENT_METHOD_MAP.EDAHABIA;
  if (paymentMethod === 'CIB') return CHARGILY_PAYMENT_METHOD_MAP.CIB;
  throw new Error(
    `Unsupported payment method "${String(paymentMethod)}". Chargily Pay V2 supports only EDAHABIA and CIB.`
  );
}

export interface UrlValidationResult {
  ok: boolean;
  url?: string;
  reason?: string;
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const FORBIDDEN_ENCODED_PATH_RE = /%(?:2f|5c|2e)/i;
const SAFE_CHECKOUT_ID_SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/;

function validateChargilyHttpsAuthorityAndPath(rawUrl: unknown):
  | { ok: true; parsed: URL; rawPath: string }
  | { ok: false; reason: string } {
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: 'Payment URL must be a string.' };
  }
  if (!rawUrl || rawUrl !== rawUrl.trim() || CONTROL_CHAR_RE.test(rawUrl)) {
    return { ok: false, reason: 'Payment URL is empty or contains invalid whitespace/control characters.' };
  }
  if (rawUrl.includes('\\')) {
    return { ok: false, reason: 'Payment URL must not contain backslashes.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Payment URL is malformed.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'Payment URL must use HTTPS.' };
  }
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, reason: 'Payment URL must not embed credentials.' };
  }
  if (parsed.port !== '') {
    return { ok: false, reason: 'Payment URL must not specify a non-default port.' };
  }
  if (parsed.hostname.toLowerCase() !== CHARGILY_TRUSTED_HOSTNAME) {
    return { ok: false, reason: `Payment URL host "${parsed.hostname}" is not trusted.` };
  }

  // Reject explicit port syntax (including :443 which URL normalizes to '') or embedded credentials in raw authority
  const afterScheme = rawUrl.slice('https://'.length);
  const slashIdx = afterScheme.search(/[/?#]/);
  const rawAuthority = slashIdx === -1 ? afterScheme : afterScheme.slice(0, slashIdx);
  if (rawAuthority.toLowerCase() !== CHARGILY_TRUSTED_HOSTNAME) {
    return {
      ok: false,
      reason: 'Payment URL authority must match pay.chargily.net exactly with no explicit port or credentials.',
    };
  }

  const afterAuthority = slashIdx === -1 ? '' : afterScheme.slice(slashIdx);
  const rawPath = afterAuthority.split(/[?#]/, 1)[0] || '';
  if (
    rawPath.includes('//') ||
    rawPath.includes('/./') ||
    rawPath.includes('/../') ||
    rawPath.endsWith('/.') ||
    rawPath.endsWith('/..') ||
    FORBIDDEN_ENCODED_PATH_RE.test(rawPath)
  ) {
    return { ok: false, reason: 'Payment URL contains an unsafe or ambiguous path variant.' };
  }

  return { ok: true, parsed, rawPath };
}

/**
 * Validates a Chargily hosted checkout URL strictly using the WHATWG URL parser
 * and enforces environment isolation between `test` and `live` modes.
 */
export function validateChargilyCheckoutUrl(
  rawUrl: unknown,
  mode: ChargilyMode
): UrlValidationResult {
  const base = validateChargilyHttpsAuthorityAndPath(rawUrl);
  if (!base.ok) {
    return { ok: false, reason: (base as { ok: false; reason: string }).reason };
  }

  const { parsed, rawPath } = base;
  const pathname = parsed.pathname;

  // Ensure parsed pathname matches raw path without normalization surprises
  if (rawPath !== pathname) {
    return { ok: false, reason: 'Payment URL path failed canonical normalization check.' };
  }
  if (pathname.endsWith('/')) {
    return { ok: false, reason: 'Payment URL path must not end with a trailing slash.' };
  }

  const lowerPath = pathname.toLowerCase();

  if (mode === 'test') {
    if (!lowerPath.startsWith('/test/')) {
      return {
        ok: false,
        reason: 'Test mode rejected a non-test checkout URL returned by the payment gateway.',
      };
    }
    const segments = pathname.split('/').filter(Boolean);
    if (
      segments.length !== 3 ||
      segments[0] !== 'test' ||
      segments[1] !== 'checkouts' ||
      !SAFE_CHECKOUT_ID_SEGMENT_RE.test(segments[2])
    ) {
      return {
        ok: false,
        reason: `Test mode checkout URL path "${pathname}" is not a valid /test/checkouts/<id> path.`,
      };
    }
    return { ok: true, url: parsed.toString() };
  }

  // Live mode: explicitly reject any /test or /test/* path variant
  if (lowerPath === '/test' || lowerPath.startsWith('/test/')) {
    return {
      ok: false,
      reason: 'Live mode rejected a test checkout URL path.',
    };
  }

  const segments = pathname.split('/').filter(Boolean);
  if (
    segments.length !== 2 ||
    segments[0] !== 'checkouts' ||
    !SAFE_CHECKOUT_ID_SEGMENT_RE.test(segments[1])
  ) {
    return {
      ok: false,
      reason: `Live mode checkout URL path "${pathname}" is not a valid /checkouts/<id> path.`,
    };
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * Validates the outbound Chargily Pay V2 API checkout endpoint URL strictly for the active mode.
 */
export function validateChargilyApiEndpoint(
  rawUrl: unknown,
  mode: ChargilyMode
): UrlValidationResult {
  const base = validateChargilyHttpsAuthorityAndPath(rawUrl);
  if (!base.ok) {
    return { ok: false, reason: (base as { ok: false; reason: string }).reason };
  }

  const expectedPath = mode === 'test' ? '/test/api/v2/checkouts' : '/api/v2/checkouts';
  if (base.rawPath !== base.parsed.pathname || base.parsed.pathname !== expectedPath) {
    return {
      ok: false,
      reason: `API endpoint path "${base.parsed.pathname}" does not match expected ${mode} endpoint "${expectedPath}".`,
    };
  }
  if (base.parsed.search || base.parsed.hash) {
    return { ok: false, reason: 'API endpoint URL must not include query parameters or fragments.' };
  }

  return { ok: true, url: base.parsed.toString() };
}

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
    logger.error('payment_gateway_config_error', { errors: validated.errors });
    return {
      configured: false,
      externalProvider: 'UNCONFIGURED_GATEWAY',
      checkoutId: null,
      checkoutUrl: null,
      error: 'La configuration de la passerelle de paiement DZD est invalide.',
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

  // Defense-in-depth URL-parsed endpoint isolation check
  const endpointCheck = validateChargilyApiEndpoint(endpoint, status.mode);
  if (!endpointCheck.ok || !endpointCheck.url) {
    logger.error('payment_gateway_endpoint_error', { endpoint, reason: endpointCheck.reason });
    return {
      configured: false,
      externalProvider: 'UNCONFIGURED_GATEWAY',
      checkoutId: null,
      checkoutUrl: null,
      error: 'La configuration de la passerelle de paiement DZD est invalide.',
    };
  }

  let chargilyMethod: 'edahabia' | 'cib';
  try {
    chargilyMethod = mapPaymentMethodToChargily(input.paymentMethod);
  } catch (err) {
    logger.error('payment_gateway_method_error', { paymentMethod: input.paymentMethod, error: err });
    return {
      configured: true,
      externalProvider: 'CHARGILY_PAY',
      checkoutId: null,
      checkoutUrl: null,
      error: 'Mode de paiement non pris en charge.',
    };
  }

  const apiKey = runtimeEnv.CHARGILY_API_KEY!.trim();
  const appUrl = (runtimeEnv.APP_URL || '').trim().replace(/\/+$/, '');
  const timeoutMs = Math.max(50, Math.min(30_000, options?.timeoutMs ?? EXTERNAL_CHECKOUT_TIMEOUT_MS));
  const fetchFn = options?.fetchImpl ?? fetch;

  const abortController = new AbortController();
  const timeoutTimer = setTimeout(() => {
    abortController.abort(new Error(`EXTERNAL_CHECKOUT_TIMEOUT_${timeoutMs}MS`));
  }, timeoutMs);
  timeoutTimer.unref?.();

  try {
    const response = await fetchFn(endpointCheck.url, {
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
      logger.error('payment_gateway_http_error', {
        status: response.status,
        endpoint: endpointCheck.url,
        referenceCode: input.referenceCode,
      });
      if (response.status === 401 || response.status === 403) {
        return {
          configured: true,
          externalProvider: 'CHARGILY_PAY',
          checkoutId: null,
          checkoutUrl: null,
          error: 'La configuration de la passerelle de paiement DZD est invalide.',
        };
      }
      return {
        configured: true,
        externalProvider: 'CHARGILY_PAY',
        checkoutId: null,
        checkoutUrl: null,
        error: 'Le service de paiement DZD est temporairement indisponible. Le paiement reste en attente.',
      };
    }

    let body: { id?: string; checkout_url?: string };
    try {
      body = (await response.json()) as { id?: string; checkout_url?: string };
    } catch (parseErr) {
      logger.error('payment_gateway_json_error', { error: parseErr, referenceCode: input.referenceCode });
      return {
        configured: true,
        externalProvider: 'CHARGILY_PAY',
        checkoutId: null,
        checkoutUrl: null,
        error: 'Réponse invalide de la passerelle de paiement DZD.',
      };
    }

    const checkoutId = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : null;

    if (body.checkout_url !== undefined && body.checkout_url !== null) {
      const urlCheck = validateChargilyCheckoutUrl(body.checkout_url, status.mode);
      if (!urlCheck.ok || !urlCheck.url) {
        logger.error('payment_gateway_url_validation_error', { reason: urlCheck.reason, referenceCode: input.referenceCode });
        return {
          configured: true,
          externalProvider: 'CHARGILY_PAY',
          checkoutId: null,
          checkoutUrl: null,
          error: 'Réponse invalide de la passerelle de paiement DZD.',
        };
      }
      return {
        configured: true,
        externalProvider: 'CHARGILY_PAY',
        checkoutId,
        checkoutUrl: urlCheck.url,
      };
    }

    return {
      configured: true,
      externalProvider: 'CHARGILY_PAY',
      checkoutId,
      checkoutUrl: null,
    };
  } catch (err) {
    const safeErr = err instanceof Error ? err : new Error(String(err));
    logger.error('payment_gateway_exception', { error: safeErr, referenceCode: input.referenceCode });

    const isAbortOrTimeout =
      abortController.signal.aborted ||
      safeErr.name === 'AbortError' ||
      safeErr.name === 'TimeoutError' ||
      safeErr.message.includes('EXTERNAL_CHECKOUT_TIMEOUT') ||
      safeErr.message.includes('ETIMEDOUT');

    return {
      configured: true,
      externalProvider: 'CHARGILY_PAY',
      checkoutId: null,
      checkoutUrl: null,
      error: isAbortOrTimeout
        ? 'Le service de paiement a expiré. Veuillez réessayer.'
        : 'Le service de paiement DZD est temporairement indisponible. Le paiement reste en attente.',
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

const safeIntegerAmountSchema = z
  .number()
  .refine((v) => Number.isFinite(v) && !Number.isNaN(v), 'Amount must be a finite numeric value.')
  .refine((v) => Number.isSafeInteger(v) && Number.isInteger(v), 'Amount must be a whole integer DZD value.')
  .refine((v) => v > 0 && v <= 2_147_483_647, 'Amount must be between 1 and 2,147,483,647 DZD.');

const chargilyWebhookSchema = z.object({
  id: z.string().trim().min(1).max(160),
  type: z.enum(['checkout.paid', 'checkout.failed', 'checkout.canceled', 'checkout.expired']),
  data: z.object({
    id: z.string().trim().min(1).max(160),
    amount: safeIntegerAmountSchema,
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
  amountDzd: safeIntegerAmountSchema,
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
  env?: Record<string, string | undefined>;
}): WebhookVerificationResult {
  const env = input.env ?? process.env;
  const chargilySecret = env.CHARGILY_WEBHOOK_SECRET?.trim() || '';
  const genericSecret = env.PAYMENT_WEBHOOK_SECRET?.trim() || '';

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
    Math.min(900, Number(env.PAYMENT_WEBHOOK_TOLERANCE_SECONDS) || 300)
  );
  const payloadSha256 = crypto.createHash('sha256').update(input.rawBody).digest('hex');

  const fahamniSig = getHeaderValue(input.headers, 'x-fahamni-signature');
  const fahamniTsRaw = getHeaderValue(input.headers, 'x-fahamni-timestamp');
  const chargilySig = getHeaderValue(input.headers, 'signature');

  if (fahamniSig && chargilySig) {
    return {
      ok: false,
      statusCode: 401,
      code: 'AMBIGUOUS_WEBHOOK_SIGNATURE',
      error: 'Webhook request contains signature headers from multiple providers.',
    };
  }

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
        // Chargily Pay V2 webhooks provide the checkout session id (data.id) but no
        // separate provider-level transaction id. Keep providerTransactionId null so
        // it is never conflated with the checkout id; settlement synthesizes one.
        providerTransactionId: null,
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
