import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { escapeHtml, parseMathSegments, renderKatexHtml } from '../src/components/MathText.tsx';
import {
  computeAiQuotaPercent,
  createIdempotencyKey,
  formatLocalizedDate,
  getLocaleTag,
  localizePlanMeta,
} from '../src/lib/i18n.ts';
import { ApiError, parseApiJson } from '../src/lib/api.ts';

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
    assert.equal(html200Parsed.code, 'SERVICE_UNAVAILABLE');
    assert.ok(
      html200Parsed.errorMessage && !html200Parsed.errorMessage.includes('200'),
      'HTML 200 proxy interception must return a clear unavailability message instead of Server error (200)'
    );

    const errInstance = new ApiError('Denied', 403, 'FORBIDDEN');
    assert.equal(errInstance.status, 403);
    assert.equal(errInstance.code, 'FORBIDDEN');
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
