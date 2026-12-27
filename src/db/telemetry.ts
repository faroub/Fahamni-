import { avg, count, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { telemetryPerformanceRecords } from './schema.ts';

export interface PerformanceTelemetryInsert {
  metricName: string;
  metricValue: number;
  rating: string;
  routeId?: string | null;
  clientTimestamp?: Date | null;
}

export async function recordTelemetryPerformanceBatch(
  events: PerformanceTelemetryInsert[]
): Promise<number> {
  if (!Array.isArray(events) || events.length === 0) {
    return 0;
  }

  const validMetricNames = new Set([
    'LCP',
    'FCP',
    'CLS',
    'FID',
    'INP',
    'TTFB',
    'RouteLoad',
    'PdfRender',
  ]);
  const validRatings = new Set(['good', 'needs-improvement', 'poor']);

  const sanitizedRows = events
    .filter((e) => e && validMetricNames.has(e.metricName) && validRatings.has(e.rating))
    .map((e) => ({
      metricName: e.metricName,
      metricValue: Math.max(0, Math.min(120_000, Number(e.metricValue) || 0)),
      rating: e.rating,
      routeId: e.routeId ? e.routeId.trim().slice(0, 50) : null,
      clientTimestamp: e.clientTimestamp || new Date(),
    }));

  if (sanitizedRows.length === 0) {
    return 0;
  }

  const inserted = await db
    .insert(telemetryPerformanceRecords)
    .values(sanitizedRows)
    .returning({ id: telemetryPerformanceRecords.id });

  return inserted.length;
}

export async function getTelemetrySummaryStats(): Promise<{
  totalRecords: number;
  avgLcpMs: number;
  avgFcpMs: number;
  avgTtfbMs: number;
  countByRating: Record<string, number>;
}> {
  const [totalRow] = await db
    .select({ total: count() })
    .from(telemetryPerformanceRecords);

  const [lcpRow] = await db
    .select({ avgValue: avg(telemetryPerformanceRecords.metricValue) })
    .from(telemetryPerformanceRecords)
    .where(eq(telemetryPerformanceRecords.metricName, 'LCP'));

  const [fcpRow] = await db
    .select({ avgValue: avg(telemetryPerformanceRecords.metricValue) })
    .from(telemetryPerformanceRecords)
    .where(eq(telemetryPerformanceRecords.metricName, 'FCP'));

  const [ttfbRow] = await db
    .select({ avgValue: avg(telemetryPerformanceRecords.metricValue) })
    .from(telemetryPerformanceRecords)
    .where(eq(telemetryPerformanceRecords.metricName, 'TTFB'));

  const ratingRows = await db
    .select({
      rating: telemetryPerformanceRecords.rating,
      count: count(),
    })
    .from(telemetryPerformanceRecords)
    .groupBy(telemetryPerformanceRecords.rating);

  const countByRating: Record<string, number> = {
    good: 0,
    'needs-improvement': 0,
    poor: 0,
  };

  for (const row of ratingRows) {
    if (row.rating) {
      countByRating[row.rating] = Number(row.count);
    }
  }

  return {
    totalRecords: Number(totalRow?.total ?? 0),
    avgLcpMs: Math.round(Number(lcpRow?.avgValue ?? 0) * 100) / 100,
    avgFcpMs: Math.round(Number(fcpRow?.avgValue ?? 0) * 100) / 100,
    avgTtfbMs: Math.round(Number(ttfbRow?.avgValue ?? 0) * 100) / 100,
    countByRating,
  };
}
