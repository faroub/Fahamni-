import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../../../_shared.ts';
import { profiles, aiQuotaOverrides, auditLogs } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const targetUid = String(context.params?.uid || '').trim();
    if (!targetUid || targetUid.length > 128) {
      return errorResponse('Invalid user uid.', 400, 'INVALID_USER_UID');
    }

    const db = await createD1Db(context.env);

    const override = await db
      .select()
      .from(aiQuotaOverrides)
      .where(eq(aiQuotaOverrides.profileUid, targetUid))
      .limit(1);

    return jsonResponse({ override: override[0] || null });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestPut = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const targetUid = String(context.params?.uid || '').trim();
    if (!targetUid || targetUid.length > 128) {
      return errorResponse('Invalid user uid.', 400, 'INVALID_USER_UID');
    }

    let body: { overrideDailyLimit?: number | null; isUnlimited?: boolean; reason?: string; expiresAtIso?: string };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    // Validate target account exists
    const db = await createD1Db(context.env);
    const [targetProfile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, targetUid))
      .limit(1);

    if (!targetProfile) {
      return errorResponse('Target user not found.', 404, 'USER_NOT_FOUND');
    }

    // Validate override values
    const isUnlimited = body.isUnlimited === true;
    let overrideDailyLimit: number | null = null;
    if (!isUnlimited) {
      if (body.overrideDailyLimit !== null && body.overrideDailyLimit !== undefined) {
        if (typeof body.overrideDailyLimit !== 'number' || !Number.isInteger(body.overrideDailyLimit) || body.overrideDailyLimit < 0 || body.overrideDailyLimit > 10000) {
          return errorResponse('overrideDailyLimit must be an integer between 0 and 10000.', 400, 'INVALID_OVERRIDE_LIMIT');
        }
        overrideDailyLimit = body.overrideDailyLimit;
      }
    }

    // Validate expiration date
    let expiresAt: string | null = null;
    if (body.expiresAtIso) {
      const parsed = new Date(body.expiresAtIso);
      if (isNaN(parsed.getTime())) {
        return errorResponse('Invalid expiresAtIso date.', 400, 'INVALID_EXPIRATION');
      }
      if (parsed.getTime() <= Date.now()) {
        return errorResponse('Expiration date must be in the future.', 400, 'INVALID_EXPIRATION');
      }
      expiresAt = parsed.toISOString();
    }

    // Validate reason
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : '';

    const now = new Date().toISOString();

    const existing = await db
      .select()
      .from(aiQuotaOverrides)
      .where(eq(aiQuotaOverrides.profileUid, targetUid))
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(aiQuotaOverrides)
        .set({
          overrideDailyLimit,
          isUnlimited,
          reason,
          expiresAt,
          updatedAt: now,
        })
        .where(eq(aiQuotaOverrides.profileUid, targetUid));
    } else {
      await db.insert(aiQuotaOverrides).values({
        profileUid: targetUid,
        overrideDailyLimit,
        isUnlimited,
        reason,
        grantedByUid: token.uid,
        expiresAt,
        createdAt: now,
        updatedAt: now,
      });
    }

    const updated = await db
      .select()
      .from(aiQuotaOverrides)
      .where(eq(aiQuotaOverrides.profileUid, targetUid))
      .limit(1);

    // Audit log
    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'AI_QUOTA_OVERRIDE_UPDATED',
        entityType: 'ai_quota_override',
        entityId: targetUid,
        metadata: {
          targetUid,
          overrideDailyLimit,
          isUnlimited,
          reason,
          expiresAt,
        },
      });
    } catch {
      // Audit logging should not fail the request
    }

    return jsonResponse({ override: updated[0] });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};