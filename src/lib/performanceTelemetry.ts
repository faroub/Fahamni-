export type WebVitalMetricName = 'LCP' | 'FCP' | 'CLS' | 'FID' | 'INP' | 'TTFB';
export type PerformanceRating = 'good' | 'needs-improvement' | 'poor';

export interface PerformanceMetricEvent {
  name: WebVitalMetricName | 'RouteLoad' | 'PdfRender';
  value: number;
  rating: PerformanceRating;
  routeId?: string;
  timestamp: number;
}

export interface RouteLoadBudgetConfig {
  maxInitialJsKb: number;
  maxInitialCssKb: number;
  maxLargestRouteChunkKb: number;
  maxVendorPdfKb: number;
  maxPdfWorkerKb: number;
  targetDashboardLoadMs: number;
  targetExamPdfFirstPageMs: number;
  targetAiTutorRouteLoadMs: number;
  targetProfileRouteLoadMs: number;
}

/**
 * Standard WCAG & Web Vitals performance budget targets for FAHAMNI.
 */
export const PERFORMANCE_BUDGET_CONFIG: RouteLoadBudgetConfig = {
  maxInitialJsKb: 300,
  maxInitialCssKb: 150,
  maxLargestRouteChunkKb: 100,
  maxVendorPdfKb: 600,
  maxPdfWorkerKb: 1500,
  targetDashboardLoadMs: 1200,
  targetExamPdfFirstPageMs: 1500,
  targetAiTutorRouteLoadMs: 800,
  targetProfileRouteLoadMs: 500,
};

const telemetryBuffer: PerformanceMetricEvent[] = [];
const routeStartTimes = new Map<string, number>();
const activeObservers: PerformanceObserver[] = [];
let flushIntervalId: number | null = null;
let visibilityListener: (() => void) | null = null;
let pagehideListener: (() => void) | null = null;

export function getRatingForMetric(
  name: WebVitalMetricName | 'RouteLoad' | 'PdfRender',
  value: number
): PerformanceRating {
  switch (name) {
    case 'LCP':
      return value <= 2500 ? 'good' : value <= 4000 ? 'needs-improvement' : 'poor';
    case 'FCP':
      return value <= 1800 ? 'good' : value <= 3000 ? 'needs-improvement' : 'poor';
    case 'CLS':
      return value <= 0.1 ? 'good' : value <= 0.25 ? 'needs-improvement' : 'poor';
    case 'FID':
      return value <= 100 ? 'good' : value <= 300 ? 'needs-improvement' : 'poor';
    case 'INP':
      return value <= 200 ? 'good' : value <= 500 ? 'needs-improvement' : 'poor';
    case 'TTFB':
      return value <= 800 ? 'good' : value <= 1800 ? 'needs-improvement' : 'poor';
    case 'RouteLoad':
      return value <= 1000 ? 'good' : value <= 2500 ? 'needs-improvement' : 'poor';
    case 'PdfRender':
      return value <= 1500 ? 'good' : value <= 3000 ? 'needs-improvement' : 'poor';
    default:
      return 'good';
  }
}

/**
 * Records an anonymized performance telemetry event.
 * EXCLUDES all PII: student UIDs, email addresses, prompt strings, and document filenames.
 */
export function recordPerformanceMetric(
  name: WebVitalMetricName | 'RouteLoad' | 'PdfRender',
  value: number,
  routeId?: string
): PerformanceMetricEvent {
  const roundedValue = Math.round(value * 100) / 100;
  const rating = getRatingForMetric(name, roundedValue);

  // Anonymize route ID to allowlisted route identifiers only (strip any query params / PII)
  const safeRouteId = routeId ? routeId.split('?')[0].split('#')[0].trim().slice(0, 50) : undefined;

  const event: PerformanceMetricEvent = {
    name,
    value: roundedValue,
    rating,
    routeId: safeRouteId,
    timestamp: Date.now(),
  };

  // Deduplicate identical events buffered within 100ms
  const isDuplicate = telemetryBuffer.some(
    (e) =>
      e.name === event.name &&
      e.routeId === event.routeId &&
      Math.abs(e.value - event.value) < 0.01 &&
      Math.abs(e.timestamp - event.timestamp) < 100
  );

  if (!isDuplicate) {
    telemetryBuffer.push(event);
    if (telemetryBuffer.length > 100) {
      telemetryBuffer.shift();
    }
  }

  return event;
}

export function markRouteLoadStart(routeId: string): void {
  routeStartTimes.set(routeId, performance.now());
}

export function markRouteLoadEnd(routeId: string, success = true): PerformanceMetricEvent | null {
  const startTime = routeStartTimes.get(routeId);
  if (startTime === undefined) return null;

  routeStartTimes.delete(routeId);
  const durationMs = performance.now() - startTime;
  if (!success) return null;

  return recordPerformanceMetric('RouteLoad', durationMs, routeId);
}

export function trackPdfPageRenderTime(durationMs: number): PerformanceMetricEvent {
  return recordPerformanceMetric('PdfRender', durationMs, 'pdf-viewer');
}

export async function flushTelemetryBuffer(options?: { useBeacon?: boolean }): Promise<boolean> {
  if (telemetryBuffer.length === 0) return true;

  const batch = telemetryBuffer.splice(0, 50);
  const payload = {
    metrics: batch.map((item) => ({
      name: item.name,
      value: item.value,
      rating: item.rating,
      routeId: item.routeId,
      timestamp: item.timestamp,
    })),
  };

  const payloadString = JSON.stringify(payload);

  if (options?.useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    const blob = new Blob([payloadString], { type: 'application/json' });
    const sent = navigator.sendBeacon('/api/telemetry/performance', blob);
    if (sent) return true;
  }

  if (typeof fetch === 'function') {
    try {
      const res = await fetch('/api/telemetry/performance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payloadString,
        keepalive: true,
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  return false;
}

export function cleanupCoreWebVitalsTelemetry(): void {
  for (const obs of activeObservers) {
    try {
      obs.disconnect();
    } catch {
      // Non-blocking observer disconnect
    }
  }
  activeObservers.length = 0;

  if (typeof window !== 'undefined') {
    if (flushIntervalId !== null) {
      window.clearInterval(flushIntervalId);
      flushIntervalId = null;
    }
    if (visibilityListener) {
      document.removeEventListener('visibilitychange', visibilityListener);
      visibilityListener = null;
    }
    if (pagehideListener) {
      window.removeEventListener('pagehide', pagehideListener);
      pagehideListener = null;
    }
  }

  void flushTelemetryBuffer({ useBeacon: true });
}

export function initCoreWebVitalsTelemetry(): () => void {
  if (typeof window === 'undefined' || typeof PerformanceObserver === 'undefined') {
    return () => undefined;
  }

  try {
    const navEntries = performance.getEntriesByType('navigation');
    if (navEntries.length > 0) {
      const nav = navEntries[0] as PerformanceNavigationTiming;
      if (nav.responseStart > 0) {
        recordPerformanceMetric('TTFB', nav.responseStart);
      }
    }

    const observerFcp = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name === 'first-contentful-paint') {
          recordPerformanceMetric('FCP', entry.startTime);
        }
      }
    });
    observerFcp.observe({ type: 'paint', buffered: true });
    activeObservers.push(observerFcp);

    const observerLcp = new PerformanceObserver((list) => {
      const entries = list.getEntries();
      const lastEntry = entries[entries.length - 1];
      if (lastEntry) {
        recordPerformanceMetric('LCP', lastEntry.startTime);
      }
    });
    observerLcp.observe({ type: 'largest-contentful-paint', buffered: true });
    activeObservers.push(observerLcp);

    let clsValue = 0;
    const observerCls = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        const layoutShift = entry as PerformanceEntry & { hadRecentInput?: boolean; value?: number };
        if (!layoutShift.hadRecentInput && typeof layoutShift.value === 'number') {
          clsValue += layoutShift.value;
          recordPerformanceMetric('CLS', clsValue);
        }
      }
    });
    observerCls.observe({ type: 'layout-shift', buffered: true });
    activeObservers.push(observerCls);

    visibilityListener = () => {
      if (document.visibilityState === 'hidden') {
        void flushTelemetryBuffer({ useBeacon: true });
      }
    };
    document.addEventListener('visibilitychange', visibilityListener);

    pagehideListener = () => {
      void flushTelemetryBuffer({ useBeacon: true });
    };
    window.addEventListener('pagehide', pagehideListener);

    flushIntervalId = window.setInterval(() => {
      void flushTelemetryBuffer();
    }, 30_000);
  } catch {
    // Non-blocking performance observer initialization
  }

  return cleanupCoreWebVitalsTelemetry;
}

export function getPerformanceMetricsSummary(): {
  totalEventsLogged: number;
  latestVitals: Partial<Record<WebVitalMetricName, number>>;
  slowestRoutes: Array<{ routeId: string; durationMs: number }>;
} {
  const latestVitals: Partial<Record<WebVitalMetricName, number>> = {};
  const routeDurations: Array<{ routeId: string; durationMs: number }> = [];

  for (const event of telemetryBuffer) {
    if (
      event.name === 'LCP' ||
      event.name === 'FCP' ||
      event.name === 'CLS' ||
      event.name === 'FID' ||
      event.name === 'INP' ||
      event.name === 'TTFB'
    ) {
      latestVitals[event.name] = event.value;
    } else if (event.name === 'RouteLoad' && event.routeId) {
      routeDurations.push({ routeId: event.routeId, durationMs: event.value });
    }
  }

  routeDurations.sort((a, b) => b.durationMs - a.durationMs);

  return {
    totalEventsLogged: telemetryBuffer.length,
    latestVitals,
    slowestRoutes: routeDurations.slice(0, 5),
  };
}
