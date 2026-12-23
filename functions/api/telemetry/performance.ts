import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { telemetryPerformanceRecords } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ metrics: Array<{ name: string; value: number; rating: string; routeId?: string; timestamp?: string }> }>(context.request);

    const rows = body.metrics.map((m) => ({
      metricName: m.name,
      metricValue: m.value,
      rating: m.rating,
      routeId: m.routeId ? String(m.routeId).trim().slice(0, 50) : null,
      clientTimestamp: m.timestamp ? new Date(m.timestamp).toISOString() : new Date().toISOString(),
    }));

    await db.insert(telemetryPerformanceRecords).values(rows as any);

    return jsonResponse({ status: 'ok', recorded: rows.length });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
