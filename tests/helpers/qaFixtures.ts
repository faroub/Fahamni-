import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { sql } from 'drizzle-orm';
import { db } from '../../src/db/index.ts';
import { validateStartupEnvironment } from '../../src/lib/envConfig.ts';
import type { IdTokenVerifier } from '../../src/lib/firebase-admin.ts';
import { createApp, type GeminiModelsClient } from '../../server.ts';

export interface MockUserTokenSpec {
  uid: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
  authTimeOffsetSec?: number;
}

export async function assertIsolatedTestDatabase(): Promise<string> {
  const res = await db.execute(sql`SELECT current_database() AS db_name`);
  const row = (res.rows as Array<{ db_name?: string }>)[0];
  const dbName = String(row?.db_name || '');
  assert.ok(
    dbName.endsWith('_test'),
    `Safety guard: QA tests must run against an isolated "*_test" database, got "${dbName}".`
  );
  return dbName;
}

export function makeDecodedIdToken(
  spec: MockUserTokenSpec
): DecodedIdToken {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    aud: 'fahamni-qa-test-project',
    auth_time: nowSec - (spec.authTimeOffsetSec ?? 15),
    exp: nowSec + 3600,
    firebase: { identities: { 'google.com': [spec.uid] }, sign_in_provider: 'google.com' },
    iat: nowSec - 10,
    iss: 'https://securetoken.google.com/fahamni-qa-test-project',
    sub: spec.uid,
    uid: spec.uid,
    email: spec.email,
    name: spec.name ?? 'QA Synthetic Student',
    email_verified: spec.emailVerified ?? true,
  };
}

export function createMockTokenVerifier() {
  const tokens = new Map<string, DecodedIdToken | Error>();

  const registerUserToken = (token: string, spec: MockUserTokenSpec) => {
    tokens.set(token, makeDecodedIdToken(spec));
    return token;
  };

  const registerAuthError = (token: string, code: string, message: string) => {
    const err = new Error(message) as Error & { code?: string };
    err.code = code;
    tokens.set(token, err);
    return token;
  };

  const verifyIdToken = async (idToken: string): Promise<DecodedIdToken> => {
    const entry = tokens.get(idToken);
    if (!entry) {
      const err = new Error('Unknown or invalid mock Firebase token') as Error & { code?: string };
      err.code = 'auth/argument-error';
      throw err;
    }
    if (entry instanceof Error) {
      throw entry;
    }
    return entry;
  };

  return {
    tokens,
    registerUserToken,
    registerAuthError,
    verifyIdToken,
  };
}

/**
 * Token format used by the browser E2E suite: `e2e.<uid>.<salt>`.
 *
 * The salt is generated at runtime by `scripts/run-browser-e2e.ts` and is never
 * written to disk or committed, so no reusable test credential exists in the
 * repository. The server-side verifier rejects every token whose salt does not
 * match the one it was started with.
 */
export const E2E_TOKEN_PREFIX = 'e2e';

export function buildE2eToken(uid: string, salt: string): string {
  return `${E2E_TOKEN_PREFIX}.${uid}.${salt}`;
}

export function createE2eTokenVerifier(options: { salt: string }): IdTokenVerifier {
  const expectedDigest = crypto
    .createHash('sha256')
    .update(options.salt, 'utf8')
    .digest();

  return async (idToken: string): Promise<DecodedIdToken> => {
    const reject = (reason: string): never => {
      const err = new Error(reason) as Error & { code?: string };
      err.code = 'auth/argument-error';
      throw err;
    };

    const parts = idToken.split('.');
    if (parts.length !== 3 || parts[0] !== E2E_TOKEN_PREFIX) {
      return reject('Malformed E2E bearer token.');
    }

    const [, uid, providedSalt] = parts;
    if (!uid || !providedSalt) {
      return reject('Malformed E2E bearer token.');
    }

    const providedDigest = crypto
      .createHash('sha256')
      .update(providedSalt, 'utf8')
      .digest();
    if (!crypto.timingSafeEqual(providedDigest, expectedDigest)) {
      return reject('Invalid E2E bearer token signature.');
    }

    return makeDecodedIdToken({
      uid,
      email: `${uid}@fahamni.test`,
      name: 'QA E2E Student',
      emailVerified: true,
    });
  };
}

export type MockGeminiMode =
  | 'normal'
  | 'out-of-range-score'
  | 'malformed-json'
  | 'throw-error';

export function createMockGeminiClient(): GeminiModelsClient & {
  mode: MockGeminiMode;
  calls: Array<{ model: string; kind: string }>;
  reset: () => void;
} {
  const calls: Array<{ model: string; kind: string }> = [];
  let mode: MockGeminiMode = 'normal';

  const extractText = (contents: unknown): string => {
    if (typeof contents === 'string') return contents;
    if (contents && typeof contents === 'object' && Array.isArray((contents as { parts?: unknown[] }).parts)) {
      return (contents as { parts: Array<{ text?: string }> }).parts
        .map((p) => (typeof p.text === 'string' ? p.text : ''))
        .join('\n');
    }
    return '';
  };

  const detectKind = (args: {
    contents?: unknown;
    config?: { responseSchema?: { properties?: Record<string, unknown> } };
  }): string => {
    const props = args.config?.responseSchema?.properties ?? {};
    if ('subTopicTitle' in props) return 'study-companion';
    if ('feedbackDarijaFr' in props && 'criteria' in props) return 'exam-grade';
    if ('score' in props && 'feedback' in props) return 'practice-grade';
    if ('hint' in props && 'keyConcept' in props) return 'practice-hint';
    if ('questions' in props) return 'artifact-quiz';
    if ('weeks' in props) return 'artifact-study-plan';
    if ('days' in props) return 'artifact-revision-schedule';
    if ('expressionLatex' in props && 'steps' in props) return 'tutor-solve';
    const text = extractText(args.contents);
    if (text.includes('Authoritative Maximum')) return 'exam-grade';
    return 'tutor-solve';
  };

  return {
    get mode() {
      return mode;
    },
    set mode(next: MockGeminiMode) {
      mode = next;
    },
    calls,
    reset() {
      mode = 'normal';
      calls.length = 0;
    },
    models: {
      async generateContent(args) {
        const kind = detectKind(args);
        calls.push({ model: args.model, kind });

        if (mode === 'throw-error') {
          throw new Error('Simulated upstream Gemini API outage');
        }
        if (mode === 'malformed-json') {
          return { text: '{not-valid-json' };
        }

        const promptText = extractText(args.contents);

        if (kind === 'exam-grade') {
          const maxMatch = promptText.match(/Authoritative Maximum:\s*(\d+(?:\.\d+)?)/i);
          const maxScore = maxMatch ? Number(maxMatch[1]) : 7;
          if (mode === 'out-of-range-score') {
            return {
              text: JSON.stringify({
                score: maxScore + 5,
                maxScore,
                criteria: [
                  {
                    label: 'Méthode générale',
                    awarded: maxScore + 5,
                    max: maxScore,
                    comment: 'Over-scored fault simulation',
                  },
                ],
                feedbackDarijaFr: 'Simulated out-of-range score.',
                missingSteps: [],
              }),
            };
          }
          const awarded = Math.max(0.25, Math.min(maxScore, Number((maxScore - 1).toFixed(2))));
          return {
            text: JSON.stringify({
              score: awarded,
              maxScore,
              criteria: [
                {
                  label: 'Raisonnement par récurrence et limite',
                  awarded,
                  max: maxScore,
                  comment: 'Initialisation et hérédité rigoureuses.',
                },
              ],
              feedbackDarijaFr: 'Très bonne rédaction ONEC. Vérifiez uniquement la conclusion finale.',
              missingSteps: ['Préciser le domaine de convergence'],
            }),
          };
        }

        if (kind === 'practice-grade') {
          const maxMatch = promptText.match(/scale\s*0\s*to\s*(\d+(?:\.\d+)?)|to\s*(\d+(?:\.\d+)?)\s*scale/i);
          const maxPts = maxMatch ? Number(maxMatch[1] || maxMatch[2]) : 2;
          if (mode === 'out-of-range-score') {
            return {
              text: JSON.stringify({
                score: maxPts + 10,
                feedback: 'Out-of-bounds score injection simulation.',
              }),
            };
          }
          const score = Math.max(0.25, Math.min(maxPts, Number((maxPts * 0.75).toFixed(2))));
          return {
            text: JSON.stringify({
              score,
              feedback: 'Bonne démarche mathématique; pensez à justifier la continuité.',
            }),
          };
        }

        if (kind === 'practice-hint') {
          return {
            text: JSON.stringify({
              hint: 'Calculez d’abord u_{n+1} - u_n puis factorisez par l’expression conjuguée.',
              keyConcept: 'Monotonie d’une suite numérique (3AS)',
              trapToAvoid: 'Oublier l’initialisation n = 0 dans la récurrence.',
            }),
          };
        }

        if (kind === 'study-companion') {
          return {
            text: JSON.stringify({
              subjectName: 'Mathématiques',
              arabicSubject: 'الرياضيات',
              subTopicTitle: 'Convergence des Suites Monotones',
              arabicSubTopic: 'تقارب المتتاليات الرتيبة',
              priorityReason: 'Matière à fort coefficient (Coeff 7) prioritaire selon votre objectif BAC.',
              studyActionPlan: 'Réviser le théorème de convergence monotone puis résoudre 2 exercices ONEC.',
              keyFormulaOrConcept: '$u_{n+1} - u_n \\ge 0 \\text{ et } u_n \\le M \\Rightarrow (u_n) \\text{ converge}$',
              estimatedMinutes: 25,
              priorityBadgeLabel: 'Priorité Coeff 7',
              tutorPrompt: 'Explique-moi le théorème de convergence monotone avec un exercice type BAC.',
            }),
          };
        }

        if (kind === 'artifact-quiz') {
          return {
            text: JSON.stringify({
              title: 'Mini-Quiz Suites & Limites (BAC)',
              summary: 'Vérification rapide des réflexes ONEC.',
              questions: [
                {
                  questionType: 'MCQ',
                  prompt: 'Si $(u_n)$ est croissante et majorée par $3$, que peut-on conclure ?',
                  options: ['Elle converge', 'Elle diverge vers +∞', 'Elle est périodique', 'Aucune conclusion'],
                  correctIndex: 0,
                  explanation: 'Toute suite réelle croissante et majorée est convergente.',
                },
              ],
            }),
          };
        }

        if (kind === 'artifact-study-plan') {
          return {
            text: JSON.stringify({
              title: 'Plan 4 Semaines — Mathématiques BAC',
              summary: 'Progression ciblée analyse et probabilités.',
              weeks: [
                {
                  weekLabel: 'Semaine 1',
                  focusGoal: 'Suites numériques et récurrence',
                  keyChapters: ['Récurrence', 'Suites adjacentes'],
                  practiceMilestone: '3 annales ONEC corrigées',
                },
              ],
            }),
          };
        }

        if (kind === 'artifact-revision-schedule') {
          return {
            text: JSON.stringify({
              title: 'Planning Ebbinghaus 7 Jours',
              summary: 'Rappels espacés J+1, J+3, J+7.',
              days: [
                {
                  dayLabel: 'Jour 1',
                  durationMinutes: 45,
                  focusTopic: 'Limites et asymptotes',
                  method: 'Rappel actif + 2 exercices',
                },
              ],
            }),
          };
        }

        return {
          text: JSON.stringify({
            intro: 'Voici la méthode rigoureuse conforme au barème ONEC pour résoudre cet exercice.',
            expressionLatex: '\\lim_{n \\to +\\infty} u_n = \\ell',
            steps: [
              {
                title: 'Étape 1 — Vérifier la monotonie',
                badge: 'Méthode ONEC',
                explanation: 'Étudiez le signe de $u_{n+1} - u_n$ pour tout entier naturel $n$.',
                formulaLatex: 'u_{n+1} - u_n > 0',
              },
              {
                title: 'Étape 2 — Conclure sur la convergence',
                badge: 'Théorème clé',
                explanation: 'La suite est croissante et majorée donc elle converge vers une limite finie.',
                formulaLatex: '\\ell = f(\\ell)',
              },
            ],
            geometricNote: 'La suite converge vers l’abscisse du point d’intersection entre $y = f(x)$ et $y = x$.',
            trapWarning: 'Ne jamais oublier de vérifier que la limite appartient à l’intervalle stable.',
            followUpPrompt: 'Voulez-vous calculer la valeur exacte de la limite ?',
          }),
        };
      },
    },
  };
}

export function createTempDocStorageRoot(): {
  dir: string;
  restore: () => void;
} {
  const prevRoot = process.env.DOCUMENT_STORAGE_ROOT;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fahamni-qa-docs-'));
  process.env.DOCUMENT_STORAGE_ROOT = dir;
  return {
    dir,
    restore: () => {
      if (prevRoot === undefined) {
        delete process.env.DOCUMENT_STORAGE_ROOT;
      } else {
        process.env.DOCUMENT_STORAGE_ROOT = prevRoot;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function makeValidPdfBuffer(titleText = 'FAHAMNI QA TEST PDF'): Buffer {
  const safeText = titleText.replace(/[()\\]/g, ' ');
  const body =
    `%PDF-1.4\n` +
    `1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n` +
    `2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n` +
    `3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >> endobj\n` +
    `4 0 obj << /Length ${safeText.length + 24} >> stream\nBT /F1 12 Tf 72 720 Td (${safeText}) Tj ET\nendstream endobj\n` +
    `xref\n0 5\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000190 00000 n \n` +
    `trailer << /Size 5 /Root 1 0 R >>\nstartxref\n290\n%%EOF\n`;
  return Buffer.from(body, 'utf8');
}

export function makeValidPdfBase64(titleText = 'FAHAMNI QA TEST PDF'): string {
  return makeValidPdfBuffer(titleText).toString('base64');
}

// Valid 1x1 transparent PNG image for multimodal grading & tutor OCR tests
export const SAMPLE_1X1_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export function signChargilyWebhook(rawBody: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
}

export function signTimestampedWebhook(
  rawBody: string,
  secret: string,
  timestampSec: number = Math.floor(Date.now() / 1000)
): { signatureHeader: string; timestampHeader: string } {
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return {
    signatureHeader: `sha256=${sig}`,
    timestampHeader: String(timestampSec),
  };
}

export async function withMockedFetch<T>(
  mockFn: typeof fetch,
  fn: () => Promise<T>
): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('http://127.0.0.1:') || urlStr.startsWith('http://localhost:')) {
      return originalFetch(input, init);
    }
    return mockFn(input, init);
  }) as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export interface QaTestServer {
  baseUrl: string;
  tokens: ReturnType<typeof createMockTokenVerifier>;
  gemini: ReturnType<typeof createMockGeminiClient>;
  close: () => Promise<void>;
}

export async function startRealQaServer(options?: {
  envOverrides?: Record<string, string | undefined>;
  isShuttingDown?: () => boolean;
  verifyIdToken?: IdTokenVerifier;
}): Promise<QaTestServer> {
  const tokens = createMockTokenVerifier();
  const gemini = createMockGeminiClient();

  const savedEnv = new Map<string, string | undefined>();
  if (options?.envOverrides) {
    for (const [k, v] of Object.entries(options.envOverrides)) {
      savedEnv.set(k, process.env[k]);
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }

  const mergedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    SCHEDULER_ENABLED: 'false',
    GEMINI_API_KEY: process.env.GEMINI_API_KEY || 'qa-mock-gemini-key',
    ...options?.envOverrides,
  };
  const runtimeConfig = validateStartupEnvironment(mergedEnv, { requireDistIndex: false });

  const mountFrontend = options?.envOverrides?.MOUNT_FRONTEND === 'true';

  const { app } = await createApp({
    runtimeConfig,
    verifyIdToken: options?.verifyIdToken ?? tokens.verifyIdToken,
    aiClient: gemini,
    isShuttingDown: options?.isShuttingDown,
    mountFrontend,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '0.0.0.0', () => resolve());
  });
  const addr = server.address() as { port: number };

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    tokens,
    gemini,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const [k, prev] of savedEnv.entries()) {
          if (prev === undefined) {
            delete process.env[k];
          } else {
            process.env[k] = prev;
          }
        }
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

export async function httpJson<T = Record<string, unknown>>(
  baseUrl: string,
  reqPath: string,
  init: RequestInit = {}
): Promise<{ status: number; headers: Headers; data: T }> {
  const res = await fetch(`${baseUrl}${reqPath}`, init);
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return {
    status: res.status,
    headers: res.headers,
    data: data as T,
  };
}
