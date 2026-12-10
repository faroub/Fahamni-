import type express from 'express';
import { GoogleGenAI } from '@google/genai';
import { isDatabaseTransientOrExhaustionError } from '../db/index.ts';
import { TutorPersistenceError } from '../db/tutor.ts';
import { getCorrelationId, logger } from '../lib/logger.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  AiQuotaError,
  AiQuotaExceededError,
  AiRequestCancelledError,
  AiRequestTimeoutError,
} from '../services/aiQuotaService.ts';
import {
  AiAttachmentError,
  AiConcurrencyError,
  AiOutputValidationError,
  AiPromptInjectionError,
  AiRateLimitError,
  extractClientIp,
  recordAiSecurityEvent,
  redactSensitiveErrorText,
  toSafeAiErrorResponse,
} from '../services/aiSecurityService.ts';
import { AssessmentError } from '../services/gradingValidation.ts';

export const MODEL_NAME = (process.env.GEMINI_MODEL_NAME || 'gemini-1.5-flash').trim();

export interface GeminiModelsClient {
  models: {
    generateContent: (args: any) => Promise<{ text?: string }>;
  };
}

export interface RouteDependencies {
  requireAuth: express.RequestHandler;
  optionalAuth: express.RequestHandler;
  resolveAiClient: () => GeminiModelsClient;
  aiClientOption?: GeminiModelsClient;
}

const PLACEHOLDER_API_KEYS = new Set([
  'my_gemini_api_key',
  'your_api_key_here',
  'changeme',
  'replace_me',
  'placeholder',
]);

export function isGeminiApiKeyConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const apiKey = env.GEMINI_API_KEY?.trim();
  const mockEnabled = env.ENABLE_MOCK_AI === 'true' || apiKey === 'mock-test-key' || apiKey === 'qa-mock-key';
  if (mockEnabled) return true;
  if (!apiKey) return false;
  if (PLACEHOLDER_API_KEYS.has(apiKey.toLowerCase())) return false;
  if (/^<[^>]+>$/.test(apiKey)) return false;
  return true;
}

export function getAiClient(): { models: { generateContent: (args: any) => Promise<{ text?: string }> } } {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const mockEnabled = process.env.ENABLE_MOCK_AI === 'true' || apiKey === 'mock-test-key' || apiKey === 'qa-mock-key';

  if (mockEnabled) {
    return {
      models: {
        generateContent: async (args: any) => {
          const promptStr = JSON.stringify(args?.contents || '');
          let mockResponse = `### Explication Pédagogique FAHAMNI AI\n\nVoici la résolution détaillée étape par étape :\n\n1. **Analyse des données** : Nous identifions les Notions clés et propriétés fondamentales du problème.\n2. **Démonstration mathématique** :\n$$\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1$$\n3. **Conclusion** : Le résultat est conforme au barème officiel de l'examen.`;

          if (promptStr.includes('quiz') || promptStr.includes('grade') || promptStr.includes('rubric')) {
            mockResponse = JSON.stringify({
              score: 18,
              maxScore: 20,
              feedback: 'Excellente méthode de rédaction, conforme au barème ONEC.',
              strengths: ['Calculs précis', 'Raisonnement rigoureux'],
              areasForImprovement: ['Détailler la justification de la limite'],
            });
          }

          return { text: mockResponse };
        },
      },
    };
  }

  if (!isGeminiApiKeyConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }

  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function extractAiIdempotencyKey(req: express.Request): string | undefined {
  const headerVal = req.headers['idempotency-key'];
  if (typeof headerVal === 'string' && headerVal.trim()) {
    return headerVal.trim();
  }
  const bodyKey = (req.body as { idempotencyKey?: unknown } | undefined)?.idempotencyKey;
  if (typeof bodyKey === 'string' && bodyKey.trim()) {
    return bodyKey.trim();
  }
  return undefined;
}

export function setAiRateLimitHeaders(
  res: express.Response,
  rl: { user: { limit: number; remaining: number; resetsAtIso: string } }
) {
  res.setHeader('X-RateLimit-Limit', String(rl.user.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.user.remaining));
  res.setHeader('X-RateLimit-Reset', rl.user.resetsAtIso);
}

/**
 * Propagates HTTP client disconnects into an AbortSignal for in-flight AI operations.
 * Listens on `res.close` (only when `!res.writableEnded`) and `req.aborted` so normal
 * request body completion never triggers a false cancellation.
 */
export function createRequestAbortSignal(
  req: express.Request,
  res: express.Response
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();

  const onClientDisconnect = () => {
    if (!res.writableEnded && !controller.signal.aborted) {
      controller.abort(
        new AiRequestCancelledError('Client disconnected before the AI operation completed.')
      );
    }
  };

  const onReqAborted = () => {
    if (!res.writableEnded && !controller.signal.aborted) {
      controller.abort(
        new AiRequestCancelledError('Client aborted the HTTP request before completion.')
      );
    }
  };

  const cleanup = () => {
    res.off('close', onClientDisconnect);
    res.off('finish', cleanup);
    req.off('aborted', onReqAborted);
  };

  res.on('close', onClientDisconnect);
  res.on('finish', cleanup);
  req.on('aborted', onReqAborted);

  if ((res.destroyed || req.aborted || Boolean(req.socket?.destroyed)) && !res.writableEnded) {
    onClientDisconnect();
  }

  return { signal: controller.signal, cleanup };
}

export function handleAiRouteError(
  res: express.Response,
  err: unknown,
  _fallbackMessage: string,
  context?: { req?: AuthRequest; endpoint?: string }
) {
  const endpoint = context?.endpoint ?? context?.req?.path ?? '/api/ai';
  const uid = context?.req?.account?.uid ?? null;
  const ip = context?.req ? extractClientIp(context.req) : undefined;

  if (isDatabaseTransientOrExhaustionError(err)) {
    const correlationId = getCorrelationId();
    logger.error('ai_route_database_unavailable', {
      endpoint,
      uid,
      error: err,
    });
    res.setHeader('Retry-After', '5');
    return res.status(503).json({
      error: 'Database service is temporarily busy. Please try again shortly.',
      code: 'DATABASE_UNAVAILABLE',
      ...(correlationId ? { correlationId } : {}),
    });
  }

  if (err instanceof AssessmentError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }

  if (err instanceof TutorPersistenceError) {
    return res.status(err.statusCode).json({
      error: err.message,
      code: err.code,
    });
  }

  if (err instanceof AiPromptInjectionError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_PROMPT_INJECTION_BLOCKED',
      endpoint,
      ip,
      reason: 'Prompt injection pattern detected and blocked',
      metadata: { matchedRules: err.matchedRules },
    });
  } else if (err instanceof AiAttachmentError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action:
        err.code === 'ATTACHMENT_MIME_MISMATCH'
          ? 'AI_MIME_SPOOFING_BLOCKED'
          : 'AI_ATTACHMENT_REJECTED',
      endpoint,
      ip,
      reason: err.code,
      metadata: err.metadata,
    });
  } else if (err instanceof AiConcurrencyError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_CONCURRENCY_REJECTED',
      endpoint,
      ip,
      reason: err.code,
      metadata: err.metadata,
    });
  } else if (err instanceof AiOutputValidationError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_INVALID_OUTPUT_DETECTED',
      endpoint,
      ip,
      reason: 'AI response failed strict schema or numerical range validation',
      metadata: err.metadata,
    });
  } else if (err instanceof AiRequestTimeoutError) {
    void recordAiSecurityEvent({
      actorUid: uid,
      action: 'AI_PROVIDER_TIMEOUT',
      endpoint,
      ip,
      reason: 'Gemini call exceeded server timeout',
    });
  } else if (err instanceof AiRequestCancelledError) {
    // Client disconnected or request was cancelled before completion; do not log as provider failure
    if (res.writableEnded || res.destroyed) {
      return res;
    }
  } else if (
    !(err instanceof AiQuotaExceededError) &&
    !(err instanceof AiQuotaError) &&
    !(err instanceof AiRateLimitError)
  ) {
    const safeInternalLog = redactSensitiveErrorText(
      err instanceof Error ? err.message : String(err ?? 'Unknown AI error')
    );
    if (safeInternalLog.toLowerCase().includes('gemini_api_key')) {
      logger.warn('ai_service_not_configured', { endpoint, uid });
    } else {
      logger.error('ai_route_provider_error', { endpoint, uid, reason: safeInternalLog });
      void recordAiSecurityEvent({
        actorUid: uid,
        action: 'AI_PROVIDER_ERROR',
        endpoint,
        ip,
        reason: safeInternalLog.slice(0, 200),
      });
    }
  }

  if (res.headersSent || res.writableEnded || res.destroyed) {
    return res;
  }

  const safeResponse = toSafeAiErrorResponse(err);
  for (const [k, v] of Object.entries(safeResponse.headers)) {
    res.setHeader(k, v);
  }
  return res.status(safeResponse.statusCode).json(safeResponse.body);
}
