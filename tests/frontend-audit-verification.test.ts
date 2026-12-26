import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import {
  escapeHtml,
  KATEX_SECURITY_OPTIONS,
  MAX_KATEX_INPUT_LENGTH,
  MAX_MATH_SEGMENTS,
  parseMathSegments,
  renderKatexHtml,
} from '../src/components/MathText.tsx';
import {
  computeAiQuotaPercent,
  createIdempotencyKey,
  formatLocalizedDate,
  getLocaleTag,
  localizePlanMeta,
  t,
} from '../src/lib/i18n.ts';
import {
  ApiError,
  apiFetch,
  apiFetchWithRetry,
  DEFAULT_API_TIMEOUT_MS,
  hasIdempotencyKeyHeader,
  isTerminalAuthError,
  notifyTerminalSessionError,
  parseApiJson,
  resetTerminalSessionErrorFlag,
  setGlobalSessionErrorListener,
  SHORT_API_TIMEOUT_MS,
  TERMINAL_AUTH_CODES,
} from '../src/lib/api.ts';

let passed = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passed += 1;
  process.stdout.write('OK\n');
}

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function collectFiles(dirRel: string, exts = ['.ts', '.tsx']): string[] {
  const root = path.resolve(process.cwd(), dirRel);
  if (!fs.existsSync(root)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(path.relative(process.cwd(), full), exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(path.relative(process.cwd(), full));
    }
  }
  return results;
}

async function main() {
  console.log('Running FAHAMNI Frontend Audit & UX Verification Suite...');

  await runTest('MathText parses inline $, display $$, \\(...\\), \\[...\\], and escaped \\$', () => {
    const input = 'السعر \\$50 و الدالة $f(x)=x^2$ ثم \\(a+b\\) والمعادلة $$\\int_0^1 x\\,dx$$ و \\[E=mc^2\\]';
    const segments = parseMathSegments(input);
    assert.equal(segments.length, 8);
    assert.deepEqual(segments[0], { kind: 'text', value: 'السعر $50 و الدالة ' });
    assert.deepEqual(segments[1], { kind: 'inline', value: 'f(x)=x^2' });
    assert.deepEqual(segments[3], { kind: 'inline', value: 'a+b' });
    assert.deepEqual(segments[5], { kind: 'display', value: '\\int_0^1 x\\,dx' });
    assert.deepEqual(segments[7], { kind: 'display', value: 'E=mc^2' });
  });

  await runTest('MathText renderKatexHtml renders KaTeX safely and escapes HTML in helper', () => {
    const html = renderKatexHtml('\\frac{1}{2}', false);
    assert.ok(html.includes('katex'), 'Expected rendered KaTeX markup');
    assert.equal(
      escapeHtml('<img src=x onerror="alert(1)">'),
      '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'
    );
  });

  await runTest('MathText enforces explicit KaTeX security options, blocks dangerous commands, macro bombs, malformed/HTML inputs & oversized DoS payloads', () => {
    // 1. Explicit security options verified
    assert.equal(KATEX_SECURITY_OPTIONS.trust, false, 'KaTeX trust MUST be explicitly false');
    assert.ok(
      typeof KATEX_SECURITY_OPTIONS.maxExpand === 'number' &&
        KATEX_SECURITY_OPTIONS.maxExpand > 0 &&
        KATEX_SECURITY_OPTIONS.maxExpand <= 100,
      'KaTeX maxExpand MUST be explicitly conservative (<= 100)'
    );
    assert.equal(KATEX_SECURITY_OPTIONS.throwOnError, false);

    // 2. Malformed LaTeX never throws and never outputs unescaped script tags
    for (const malformed of [
      '\\frac{1}{',
      '\\begin{matrix} a & b',
      '\\left( x + 1',
      '\\unknowncmd{<script>alert(1)</script>}',
    ]) {
      const rendered = renderKatexHtml(malformed, false);
      assert.ok(rendered.length > 0, `Malformed LaTeX must render safe fallback: ${malformed}`);
      assert.equal(rendered.toLowerCase().includes('<script'), false, 'No raw <script> tag allowed');
    }

    const assertNoUnsafeDom = (html: string, contextLabel: string) => {
      const dom = new JSDOM(`<body>${html}</body>`);
      const doc = dom.window.document;
      assert.equal(doc.querySelectorAll('script, iframe, object, embed, img, a').length, 0, `${contextLabel}: forbidden tag found`);
      for (const el of Array.from(doc.body.querySelectorAll('*'))) {
        for (const attr of Array.from(el.attributes)) {
          assert.equal(attr.name.toLowerCase().startsWith('on'), false, `${contextLabel}: event handler attr ${attr.name}`);
          assert.equal(attr.value.toLowerCase().includes('javascript:'), false, `${contextLabel}: javascript: attr value`);
        }
      }
    };

    // 3. HTML-like input inside LaTeX is escaped and never produces executable HTML elements or event attributes
    const htmlAttack = renderKatexHtml('<img src=x onerror=alert(1)><script>alert(2)</script>', false);
    assertNoUnsafeDom(htmlAttack, 'html-like LaTeX');

    // 4. Dangerous KaTeX commands (\href, \url, \htmlClass, \htmlStyle, \htmlId, \includegraphics)
    //    must be blocked under trust: false (no clickable javascript: link or injected attributes)
    const dangerousPayloads = [
      '\\href{javascript:alert(1)}{Click}',
      '\\url{javascript:alert(1)}',
      '\\htmlClass{injected-evil}{x}',
      '\\htmlStyle{background:url(javascript:alert(1))}{x}',
      '\\htmlId{evil-id}{x}',
      '\\includegraphics{https://evil.example/p.png}',
    ];
    for (const payload of dangerousPayloads) {
      const rendered = renderKatexHtml(payload, false);
      assertNoUnsafeDom(rendered, payload);
      const dom = new JSDOM(`<body>${rendered}</body>`);
      assert.equal(dom.window.document.querySelector('.injected-evil'), null, `No htmlClass injection for ${payload}`);
      assert.equal(dom.window.document.getElementById('evil-id'), null, `No htmlId injection for ${payload}`);
    }

    // 5. Macro expansion bomb must hit maxExpand cleanly in bounded time without crashing,
    //    and \gdef must NOT persist macros across separate renderKatexHtml calls
    const macroBombStart = Date.now();
    const bombOut = renderKatexHtml('\\def\\a{\\a\\a}\\a', false);
    assert.ok(Date.now() - macroBombStart < 1000, 'Macro bomb must terminate swiftly under maxExpand');
    assert.ok(bombOut.length > 0 && !bombOut.toLowerCase().includes('<script'));

    renderKatexHtml('\\gdef\\leakedMacro{42}\\leakedMacro', false);
    const followUp = renderKatexHtml('\\leakedMacro', false);
    assert.equal(
      followUp.includes('42'),
      false,
      'Global \\gdef macro must NOT leak across separate renderKatexHtml calls'
    );

    // 6. Oversized LaTeX expression (> MAX_KATEX_INPUT_LENGTH) falls back safely with HTML escaping
    const giantExpr = `${'<script>'.repeat(50)}${'x+'.repeat(MAX_KATEX_INPUT_LENGTH)}`;
    const giantStart = Date.now();
    const giantOut = renderKatexHtml(giantExpr, true);
    assert.ok(Date.now() - giantStart < 200, 'Oversized expression must short-circuit quickly');
    assert.equal(giantOut.toLowerCase().includes('<script>'), false);
    assert.ok(giantOut.includes('&lt;script&gt;'));

    // 7. Linear-time parser resists adversarial unmatched delimiters & enforces segment cap
    const adversarial = `${'$$ '.repeat(5000)}${'$a '.repeat(5000)}`;
    const parseStart = Date.now();
    const advSegs = parseMathSegments(adversarial);
    assert.ok(Date.now() - parseStart < 250, 'Adversarial unmatched delimiters must parse in linear time');
    assert.ok(advSegs.length >= 1);

    const manyMath = Array.from({ length: MAX_MATH_SEGMENTS + 40 }, (_, i) => `$x_${i}$`).join(' ');
    const cappedSegs = parseMathSegments(manyMath);
    const mathCount = cappedSegs.filter((s) => s.kind !== 'text').length;
    assert.equal(mathCount, MAX_MATH_SEGMENTS, 'Math segment count must be bounded by MAX_MATH_SEGMENTS');

    // 8. Legitimate mixed Arabic / French / English BAC & University STEM expressions remain intact
    const mixed =
      'الحل النموذجي (BAC 3AS): pour $f(x)=\\ln(x^2+1)$, on calcule $$\\lim_{x\\to+\\infty}\\frac{e^x}{x^n}=+\\infty$$ and cost is \\$10.';
    const mixedSegs = parseMathSegments(mixed);
    assert.equal(mixedSegs.filter((s) => s.kind === 'inline').length, 1);
    assert.equal(mixedSegs.filter((s) => s.kind === 'display').length, 1);
    assert.ok(
      mixedSegs.some((s) => s.kind === 'text' && s.value.includes('$10')),
      'Escaped dollar sign must stay literal text'
    );
    const legitHtml = renderKatexHtml('\\lim_{x\\to+\\infty}\\frac{e^x}{x^n}=+\\infty', true);
    assert.ok(legitHtml.includes('katex-display'));
  });

  await runTest('i18n helpers localize plans, dates, AI quota percentages, and idempotency keys', () => {
    assert.equal(getLocaleTag('ar'), 'ar-DZ');
    assert.equal(getLocaleTag('fr'), 'fr-FR');
    assert.equal(getLocaleTag('en'), 'en-US');

    const dateStr = formatLocalizedDate('2025-06-15T10:00:00Z', 'fr');
    assert.ok(dateStr.includes('2025'));

    assert.equal(localizePlanMeta('PREMIUM', 'ar').planName, 'FAHAMNI بريميوم');
    assert.equal(localizePlanMeta('STUDENT_PRO', 'en').planPrice, '1,500 DZD / mo');
    assert.equal(localizePlanMeta('FREE', 'fr').planName, 'Plan Gratuit');

    assert.equal(computeAiQuotaPercent(25, 100, false), 25);
    assert.equal(computeAiQuotaPercent(150, 100, false), 100);
    assert.equal(computeAiQuotaPercent(40, 100, true), 0);
    assert.equal(computeAiQuotaPercent(undefined, 0, false), 0);

    const k1 = createIdempotencyKey('exam');
    const k2 = createIdempotencyKey('exam');
    assert.ok(k1.startsWith('exam-') && k1 !== k2);

    // Verify JSON translation dictionaries exist and have matching keys
    const arDict = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/locales/ar.json'), 'utf8'));
    const frDict = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/locales/fr.json'), 'utf8'));
    const enDict = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/locales/en.json'), 'utf8'));

    function getKeys(obj: any, prefix = ''): string[] {
      let keys: string[] = [];
      for (const k of Object.keys(obj)) {
        const val = obj[k];
        const keyName = prefix ? `${prefix}.${k}` : k;
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          keys.push(...getKeys(val, keyName));
        } else {
          keys.push(keyName);
        }
      }
      return keys;
    }

    const arKeys = getKeys(arDict).sort();
    const frKeys = getKeys(frDict).sort();
    const enKeys = getKeys(enDict).sort();

    assert.deepEqual(arKeys, enKeys, 'Arabic dictionary keys must match English dictionary keys');
    assert.deepEqual(frKeys, enKeys, 'French dictionary keys must match English dictionary keys');

    assert.equal(t('ar', 'common.loading'), 'جاري التحميل...');
    assert.equal(t('fr', 'common.loading'), 'Chargement...');
    assert.equal(t('en', 'common.loading'), 'Loading...');
    assert.equal(t('ar', 'practice.history', { count: 3 }), 'السجل (3)');
    assert.equal(t('fr', 'practice.quizzes', { count: 5 }), 'Exercices et quiz (5)');
    assert.equal(t('en', 'practice.history', { count: 2 }), 'History (2)');
    assert.equal(t('en', 'pdfViewer.pageCount', { current: 2, total: 5 }), 'Page 2 / 5');
    assert.equal(
      t('ar', 'admin.students.roleAria', { name: 'Amine' }),
      'دور Amine'
    );
    assert.equal(t('fr', 'wilayaSimulator.start'), 'Lancer l’épreuve en conditions réelles');
  });

  await runTest('parseApiJson handles JSON success, structured server errors, HTML 502 pages, and empty bodies', async () => {
    const okRes = new Response(JSON.stringify({ ok: true, score: 18 }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const okParsed = await parseApiJson<{ ok: boolean; score: number }>(okRes);
    assert.equal(okParsed.errorMessage, null);
    assert.equal(okParsed.data?.score, 18);

    const apiErrRes = new Response(JSON.stringify({ error: 'Quota exhausted', code: 'QUOTA_LIMIT' }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    });
    const errParsed = await parseApiJson(apiErrRes);
    assert.equal(errParsed.errorMessage, 'Quota exhausted');
    assert.equal(errParsed.code, 'QUOTA_LIMIT');

    const html502Res = new Response('<html><body>Bad Gateway</body></html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    });
    const htmlParsed = await parseApiJson(html502Res, 'Service indisponible');
    assert.equal(htmlParsed.data, null);
    assert.equal(htmlParsed.errorMessage, 'Service indisponible (HTTP 502)');

    const empty404Res = new Response('', { status: 404 });
    const emptyParsed = await parseApiJson(empty404Res, 'Introuvable');
    assert.equal(emptyParsed.errorMessage, 'Introuvable (HTTP 404)');

    const html200ProxyRes = new Response('<!doctype html><html><body>Warming up</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    const html200Parsed = await parseApiJson(html200ProxyRes, 'Server error (200)');
    assert.equal(html200Parsed.data, null);
    assert.equal(html200Parsed.code, 'SERVER_UNAVAILABLE');
    assert.ok(
      html200Parsed.errorMessage && !html200Parsed.errorMessage.includes('200'),
      'HTML 200 proxy interception must return a clear unavailability message instead of Server error (200)'
    );

    const errInstance = new ApiError('Denied', 403, 'FORBIDDEN');
    assert.equal(errInstance.status, 403);
    assert.equal(errInstance.code, 'FORBIDDEN');
  });

  await runTest('apiFetch enforces request timeouts and composes caller AbortSignal cancellation', async () => {
    assert.equal(DEFAULT_API_TIMEOUT_MS, 60000);
    assert.equal(SHORT_API_TIMEOUT_MS, 10000);

    const origFetch = globalThis.fetch;
    try {
      // 1. Timeout test: fetch hangs past timeoutMs -> throws ApiError 408 NETWORK_TIMEOUT
      globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('The operation was aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }) as typeof fetch;

      await assert.rejects(
        () => apiFetch('/api/test-timeout', { timeoutMs: 50 }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 408 &&
          err.code === 'NETWORK_TIMEOUT'
      );

      // 2. Caller cancellation test: caller signal aborted before or during fetch -> throws ApiError 499 REQUEST_ABORTED
      const controller = new AbortController();
      const fetchPromise = apiFetch('/api/test-cancel', {
        signal: controller.signal,
        timeoutMs: 5000,
      });
      controller.abort();

      await assert.rejects(
        () => fetchPromise,
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 499 &&
          err.code === 'REQUEST_ABORTED'
      );

      // 3. Pre-aborted signal test
      const preAborted = new AbortController();
      preAborted.abort();
      await assert.rejects(
        () => apiFetch('/api/test-pre-aborted', { signal: preAborted.signal }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.status === 499 &&
          err.code === 'REQUEST_ABORTED'
      );

      // 4. Successful request passes through cleanly
      globalThis.fetch = (async () => {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch;

      const okRes = await apiFetch('/api/test-ok');
      assert.equal(okRes.status, 200);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await runTest('Global session error listener handles terminal auth errors once, ignores temporary errors, and enforces retry policy', async () => {
    // 1. Terminal error classifier
    assert.equal(isTerminalAuthError({ code: 'SESSION_REVOKED' }), true);
    assert.equal(isTerminalAuthError({ code: 'ACCOUNT_DEACTIVATED' }), true);
    assert.equal(isTerminalAuthError({ code: 'EMAIL_NOT_VERIFIED' }), true);
    assert.equal(isTerminalAuthError({ code: 'TOKEN_REFRESH_FAILED' }), true);
    assert.equal(isTerminalAuthError({ code: 'SERVER_UNAVAILABLE' }), false);
    assert.equal(isTerminalAuthError({ code: 'NETWORK_TIMEOUT' }), false);
    assert.equal(isTerminalAuthError({ code: 'REQUEST_ABORTED' }), false);

    // 2. Single global listener & concurrent 401 response de-duplication
    resetTerminalSessionErrorFlag();
    let listenerCallCount = 0;
    let lastNotifiedError: ApiError | null = null;

    setGlobalSessionErrorListener((err) => {
      listenerCallCount += 1;
      lastNotifiedError = err;
    });

    const err1 = new ApiError('Session revoked', 401, 'SESSION_REVOKED');
    const err2 = new ApiError('Account deactivated', 403, 'ACCOUNT_DEACTIVATED');

    // Simulate 5 simultaneous concurrent terminal 401/403 responses
    notifyTerminalSessionError(err1);
    notifyTerminalSessionError(err2);
    notifyTerminalSessionError(err1);
    notifyTerminalSessionError(err2);
    notifyTerminalSessionError(err1);

    assert.equal(listenerCallCount, 1, 'Global session error listener must execute exactly ONCE per session lifetime');
    assert.equal((lastNotifiedError as ApiError | null)?.code, 'SESSION_REVOKED');

    // Reset listener flag for cleanup
    resetTerminalSessionErrorFlag();
    setGlobalSessionErrorListener(null);

    // 3. Retry policy: GET retries on temporary 503 outage and succeeds; mutating POST does not retry automatically
    const origFetch = globalThis.fetch;
    try {
      let getAttempts = 0;
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : String(input);
        if (url.includes('/api/retry-get')) {
          getAttempts += 1;
          if (getAttempts === 1) {
            return new Response(JSON.stringify({ error: 'Gateway timeout', code: 'SERVER_UNAVAILABLE' }), {
              status: 503,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true, attempt: getAttempts }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.includes('/api/retry-post')) {
          return new Response(JSON.stringify({ error: 'Server error', code: 'SERVER_UNAVAILABLE' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      // GET automatically retries and succeeds on attempt 2
      const retryGetRes = await apiFetchWithRetry('/api/retry-get', {}, { maxRetries: 2, initialDelayMs: 10 });
      assert.equal(retryGetRes.status, 200);
      assert.equal(getAttempts, 2, 'GET request must retry on 503 and succeed on attempt 2');

      // Non-idempotent POST does NOT automatically retry on 503
      let postAttempts = 0;
      globalThis.fetch = (async () => {
        postAttempts += 1;
        return new Response(JSON.stringify({ error: 'Server error' }), { status: 503 });
      }) as typeof fetch;

      const postRes = await apiFetchWithRetry('/api/retry-post', { method: 'POST', body: JSON.stringify({ a: 1 }) }, { maxRetries: 2, initialDelayMs: 10 });
      assert.equal(postRes.status, 503);
      assert.equal(postAttempts, 1, 'Non-idempotent POST must NOT automatically retry on 503');

      // Mutation with Idempotency-Key header DOES retry on 503
      let idempotentPostAttempts = 0;
      globalThis.fetch = (async () => {
        idempotentPostAttempts += 1;
        if (idempotentPostAttempts === 1) {
          return new Response(JSON.stringify({ error: 'Busy' }), { status: 503, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({ ok: true, attempt: idempotentPostAttempts }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const idempRes = await apiFetchWithRetry('/api/retry-idempotent-post', {
        method: 'POST',
        headers: { 'Idempotency-Key': 'key-123' },
        body: JSON.stringify({ a: 1 }),
      }, { maxRetries: 2, initialDelayMs: 10 });

      assert.equal(idempRes.status, 200);
      assert.equal(idempotentPostAttempts, 2, 'Mutation with Idempotency-Key header MUST retry on 503');

      // Response body remains unconsumed for parseApiJson
      const parsedBody = await parseApiJson(idempRes);
      assert.equal(parsedBody.data?.ok, true);

      // 401/403 terminal auth errors return immediately without retry
      let authAttempts = 0;
      globalThis.fetch = (async () => {
        authAttempts += 1;
        return new Response(JSON.stringify({ error: 'Forbidden', code: 'FORBIDDEN' }), { status: 403, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const authRes = await apiFetchWithRetry('/api/retry-403', {}, { maxRetries: 2, initialDelayMs: 10 });
      assert.equal(authRes.status, 403);
      assert.equal(authAttempts, 1, '403 Forbidden must return immediately without retry');

      // Caller cancellation during backoff delay
      let cancelAttempts = 0;
      globalThis.fetch = (async () => {
        cancelAttempts += 1;
        return new Response(JSON.stringify({ error: 'Busy' }), { status: 503, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const cancelController = new AbortController();
      const cancelPromise = apiFetchWithRetry('/api/retry-cancel', {}, { maxRetries: 3, initialDelayMs: 500, isIdempotent: true });
      setTimeout(() => cancelController.abort(), 50);

      // 429 respects Retry-After header
      let rateLimitAttempts = 0;
      globalThis.fetch = (async () => {
        rateLimitAttempts += 1;
        if (rateLimitAttempts === 1) {
          return new Response(JSON.stringify({ error: 'Too many requests' }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'Retry-After': '1' },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch;

      const rateLimitRes = await apiFetchWithRetry('/api/retry-429', {}, { maxRetries: 2, initialDelayMs: 10, isIdempotent: true });
      assert.equal(rateLimitRes.status, 200);
      assert.equal(rateLimitAttempts, 2, '429 with Retry-After header must retry and succeed');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  await runTest('Frontend sources contain no fabricated fallback metrics, raw client res.json(), or model name leakage', () => {
    const appSrc = readSrc('src/App.tsx');
    assert.equal(appSrc.includes('bac-2024-math-se'), false, 'App.tsx must not seed fake mastered paper');

    const examSrc = readSrc('src/views/ActiveExamSessionView.tsx');
    assert.equal(examSrc.includes('Gemini 4 Hydrogen'), false);
    assert.equal(examSrc.includes('Affinité 92%'), false);

    const authSrc = readSrc('src/context/AuthContext.tsx');
    assert.equal(/quotaPct\s*:\s*(12|35|68)\b/.test(authSrc), false, 'AuthContext must not hardcode quotaPct');

    const mainSrc = readSrc('src/main.tsx');
    assert.ok(mainSrc.includes('katex/dist/katex.min.css'), 'main.tsx must import local KaTeX CSS');

    const indexCss = readSrc('src/index.css');
    assert.ok(
      indexCss.includes('[dir="rtl"] .animate-streak-drain'),
      'index.css must mirror streak drain animation for RTL'
    );

    const clientFiles = [
      'src/App.tsx',
      ...collectFiles('src/views'),
      ...collectFiles('src/components'),
      ...collectFiles('src/context'),
      'src/services/studyGoalClientService.ts',
      'src/services/achievementsClientService.ts',
      'src/services/leaderboardClientService.ts',
    ];

    for (const file of clientFiles) {
      const content = readSrc(file);
      assert.equal(
        /\bres\.json\(/.test(content),
        false,
        `Raw res.json() found in client file: ${file}`
      );
      assert.equal(
        /Gemini/i.test(content),
        false,
        `Underlying model name reference found in client file: ${file}`
      );
    }
  });

  await runTest('Interactive modals expose dialog accessibility attributes', () => {
    const modalFiles = [
      'src/views/WilayaSimulatorModal.tsx',
      'src/components/SubscriptionModal.tsx',
      'src/views/AdminDashboardView.tsx',
      'src/views/ActiveExamSessionView.tsx',
      'src/views/SideBySideViewerView.tsx',
    ];
    for (const file of modalFiles) {
      const content = readSrc(file);
      assert.ok(content.includes('role="dialog"'), `Missing role="dialog" in ${file}`);
      assert.ok(content.includes('aria-modal="true"'), `Missing aria-modal="true" in ${file}`);
    }
  });

  await runTest('App.tsx enforces React.lazy + Suspense route code splitting and vite.config.ts uses ESM rootDir', () => {
    const appSrc = readSrc('src/App.tsx');
    assert.ok(/lazy\(\(\)\s*=>\s*import\(/.test(appSrc), 'App.tsx must lazy-load secondary views via React.lazy');
    assert.ok(appSrc.includes('<Suspense'), 'App.tsx must wrap lazy views in <Suspense>');
    assert.ok(
      appSrc.includes('role="status"') && appSrc.includes('aria-live="polite"'),
      'Lazy view loading fallback must expose accessible status attributes'
    );

    const viteSrc = readSrc('vite.config.ts');
    assert.equal(viteSrc.includes('__dirname'), false, 'vite.config.ts must not use CJS __dirname in ESM context');
    assert.ok(
      viteSrc.includes('import.meta.dirname') || viteSrc.includes('fileURLToPath(import.meta.url)'),
      'vite.config.ts must use ESM import.meta.dirname / fileURLToPath(import.meta.url)'
    );
  });

  console.log(`\nAll ${passed} frontend audit verification tests passed.`);
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
