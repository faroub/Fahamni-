import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { learningActivityEvents } from '../../../src/db/schema.d1.ts';
import { insertIdempotentActivity, normalizeIdempotencyKey, payloadHash } from './study-goal/idempotency.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const body = await parseJsonBody<{ durationMinutes?: number; label?: string; idempotencyKey?: string }>(context.request);

    // Validate duration (1-1440 minutes)
    const durationMinutes = body.durationMinutes;
    if (typeof durationMinutes !== 'number' || !Number.isFinite(durationMinutes) || durationMinutes < 1 || durationMinutes > 1440) {
      return errorResponse('durationMinutes must be between 1 and 1440.', 400, 'INVALID_DURATION');
    }

    // Validate label
    const label = typeof body.label === 'string' ? body.label.trim().slice(0, 200) : '';
    if (!label) {
      return errorResponse('label is required.', 400, 'MISSING_LABEL');
    }

    const db = await createD1Db(context.env);
    const now = new Date().toISOString();
    const today = now.slice(0, 10);

    // Idempotency key: client-provided (header/body) or a fresh per-request
    // UUID. A content-derived key would suppress legitimate repeated sessions.
    const headerKey = context.request.headers.get('idempotency-key');
    const idempotencyKey = normalizeIdempotencyKey(headerKey || body.idempotencyKey, crypto.randomUUID());
    const requestHash = payloadHash({
      activityType: 'STUDY_SESSION',
      durationMinutes: Math.floor(durationMinutes),
      label,
    });

    const result = await insertIdempotentActivity(
      db,
      learningActivityEvents,
      {
        profileUid: learningActivityEvents.profileUid,
        idempotencyKey: learningActivityEvents.idempotencyKey,
        requestHash: learningActivityEvents.requestHash,
      },
      {
        profileUid: token.uid,
        key: idempotencyKey,
        requestHash,
        values: {
          activityType: 'STUDY_SESSION',
          sourceTable: 'daily_study_tasks',
          sourceId: idempotencyKey,
          subjectId: null,
          examId: null,
          lessonId: null,
          durationMinutes: Math.floor(durationMinutes),
          exerciseCountDelta: 0,
          label,
          occurredAt: now,
          activityDateUtc: today,
        },
      }
    );

    return jsonResponse({ ok: true, idempotentReplay: !result.created }, result.created ? 201 : 200);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};