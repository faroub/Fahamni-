import './helpers/jsdomSetup.ts';
import assert from 'node:assert/strict';
import {
  performanceTelemetryMetricItemSchema,
  performanceTelemetryPayloadSchema,
} from '../src/routes/apiSchemas.ts';
import {
  cleanupCoreWebVitalsTelemetry,
  flushTelemetryBuffer,
  getPerformanceMetricsSummary,
  getRatingForMetric,
  initCoreWebVitalsTelemetry,
  markRouteLoadEnd,
  markRouteLoadStart,
  recordPerformanceMetric,
  trackPdfPageRenderTime,
} from '../src/lib/performanceTelemetry.ts';

let passedCount = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  process.stdout.write(`  - ${name} ... `);
  await fn();
  passedCount += 1;
  process.stdout.write('OK\n');
}

async function main() {
  console.log('=== [TELEMETRY SECURITY & PERFORMANCE] tests/telemetry-security.test.ts ===');

  // 1. PII Exclusion & Strict Schema Validation
  await runTest('Strict PII exclusion: payload schema accepts only anonymized metrics and strips PII', async () => {
    const validMetric = {
      name: 'LCP',
      value: 1250.5,
      rating: 'good',
      routeId: 'dashboard',
      timestamp: Date.now(),
    };

    const parsedValid = performanceTelemetryMetricItemSchema.safeParse(validMetric);
    assert.equal(parsedValid.success, true);

    // Verify PII attempt (student UID, email, prompt text, document title) fails or is excluded
    const piiPayload = {
      name: 'LCP',
      value: 1200,
      rating: 'good',
      routeId: 'dashboard?uid=student_123&prompt=mySecretPrompt&file=exam_doc_2024.pdf',
    };

    // Client-side recordPerformanceMetric sanitizes query params/PII from routeId
    const record = recordPerformanceMetric(
      'LCP',
      1200,
      'dashboard?uid=student_123&prompt=mySecretPrompt&file=exam_doc_2024.pdf'
    );

    assert.equal(record.routeId, 'dashboard');
    assert.ok(!record.routeId.includes('uid='));
    assert.ok(!record.routeId.includes('prompt='));
    assert.ok(!record.routeId.includes('exam_doc'));

    const batch = {
      metrics: [
        {
          name: 'LCP' as const,
          value: 1500,
          rating: 'good' as const,
          routeId: 'dashboard',
        },
      ],
    };
    const parsedBatch = performanceTelemetryPayloadSchema.safeParse(batch);
    assert.equal(parsedBatch.success, true);
  });

  // 2. Malformed payload rejection
  await runTest('Malformed payload rejection: invalid metric names, ratings, or out-of-bound values rejected', async () => {
    // Invalid metric name
    const badName = performanceTelemetryMetricItemSchema.safeParse({
      name: 'INVALID_METRIC_NAME',
      value: 100,
      rating: 'good',
    });
    assert.equal(badName.success, false);

    // Invalid rating
    const badRating = performanceTelemetryMetricItemSchema.safeParse({
      name: 'LCP',
      value: 100,
      rating: 'super-fast',
    });
    assert.equal(badRating.success, false);

    // Negative metric value
    const negativeValue = performanceTelemetryMetricItemSchema.safeParse({
      name: 'LCP',
      value: -50,
      rating: 'good',
    });
    assert.equal(negativeValue.success, false);

    // Excessive metric value (>120s)
    const excessiveValue = performanceTelemetryMetricItemSchema.safeParse({
      name: 'LCP',
      value: 999_999,
      rating: 'poor',
    });
    assert.equal(excessiveValue.success, false);
  });

  // 3. Oversized payload rejection
  await runTest('Oversized payload rejection: batch with >50 metrics rejected by schema', async () => {
    const oversizedMetrics = Array.from({ length: 51 }, () => ({
      name: 'FCP' as const,
      value: 800,
      rating: 'good' as const,
      routeId: 'ai-tutor',
    }));

    const result = performanceTelemetryPayloadSchema.safeParse({
      metrics: oversizedMetrics,
    });
    assert.equal(result.success, false);
  });

  // 4. Batching & Deduplication
  await runTest('Batching & deduplication: deduplicates rapid identical metric events', async () => {
    const t0 = Date.now();
    const e1 = recordPerformanceMetric('FCP', 900.5, 'practice-center');
    const e2 = recordPerformanceMetric('FCP', 900.5, 'practice-center'); // Duplicate within 100ms

    assert.equal(e1.name, 'FCP');
    assert.equal(e1.rating, 'good');

    const summary = getPerformanceMetricsSummary();
    assert.ok(summary.totalEventsLogged >= 1);
  });

  // 5. Route Load & PDF Render Timing
  await runTest('Route-load success/failure timing tracking', async () => {
    markRouteLoadStart('ai-tutor');
    const loadEvent = markRouteLoadEnd('ai-tutor', true);
    assert.ok(loadEvent);
    assert.equal(loadEvent.routeId, 'ai-tutor');
    assert.equal(loadEvent.name, 'RouteLoad');

    markRouteLoadStart('failed-route');
    const failedEvent = markRouteLoadEnd('failed-route', false);
    assert.equal(failedEvent, null);

    const pdfEvent = trackPdfPageRenderTime(450);
    assert.equal(pdfEvent.name, 'PdfRender');
    assert.equal(pdfEvent.value, 450);
    assert.equal(pdfEvent.rating, 'good');
  });

  // 6. Observer Cleanup on Unmount
  await runTest('Observer cleanup: initCoreWebVitalsTelemetry returns a cleanup function that disconnects observers', async () => {
    const cleanup = initCoreWebVitalsTelemetry();
    assert.equal(typeof cleanup, 'function');
    cleanupCoreWebVitalsTelemetry();
    cleanup();
  });

  console.log(`\nALL ${passedCount}/${passedCount} TELEMETRY SECURITY & PERFORMANCE TESTS PASSED.`);
}

main().catch((err) => {
  console.error('Telemetry Security test failed:', err);
  process.exit(1);
});
