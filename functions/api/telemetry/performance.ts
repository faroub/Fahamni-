import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody , authenticateRequestWithDb} from '../_shared.ts';
import { telemetryPerformanceRecords } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ metrics: Array<{ name: string; value: number; rating: string; routeId?: string; timestamp?: string }> }>(context.request);

    if (!Array.isArray(body.metrics) || body.metrics.length === 0) {
      return errorResponse('metrics must be a non-empty array.', 400, 'INVALID_METRICS');
    }
    if (body.metrics.length > 50) {
      return errorResponse('Too many metrics in a single request (max 50).', 413, 'METRICS_TOO_LARGE');
    }

    const rows = body.metrics.map((m) => {
      if (typeof m?.name !== 'string' || !/^[a-z0-9_.:-]{1,100}$/i.test(m.name.trim())) {
        throw Object.assign(new Error('Invalid metric name.'), { status: 400, code: 'INVALID_METRIC_NAME' });
      }
      if (typeof m?.value !== 'number' || !Number.isFinite(m.value)) {
        throw Object.assign(new Error('Invalid metric value.'), { status: 400, code: 'INVALID_METRIC_VALUE' });
      }
      return {
        metricName: m.name.trim().slice(0, 100),
        metricValue: m.value,
        rating: m.rating,
        routeId: m.routeId ? String(m.routeId).trim().slice(0, 50) : null,
        clientTimestamp: m.timestamp ? new Date(m.timestamp).toISOString() : new Date().toISOString(),
      };
    });

    await db.insert(telemetryPerformanceRecords).values(rows);

    return jsonResponse({ status: 'ok', recorded: rows.length });
  } catch (err: unknown) {
    const e = err as { status?: number; message?: string; code?: string };
    if (e.status) {
      return errorResponse(e.message ?? 'Error', e.status, e.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
