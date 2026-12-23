import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../../_shared.ts';
import { profiles, aiQuotaOverrides } from '../../../../../src/db/schema.d1.ts';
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

    const db = await createD1Db(context.env);

    const existing = await db
      .select()
      .from(aiQuotaOverrides)
      .where(eq(aiQuotaOverrides.profileUid, targetUid))
      .limit(1);

    const now = new Date().toISOString();

    if (existing.length > 0) {
      await db
        .update(aiQuotaOverrides)
        .set({
          overrideDailyLimit: body.overrideDailyLimit ?? null,
          isUnlimited: body.isUnlimited ?? false,
          reason: body.reason ?? '',
          expiresAt: body.expiresAtIso ?? null,
          updatedAt: now,
        })
        .where(eq(aiQuotaOverrides.profileUid, targetUid));
    } else {
      await db.insert(aiQuotaOverrides).values({
        profileUid: targetUid,
        overrideDailyLimit: body.overrideDailyLimit ?? null,
        isUnlimited: body.isUnlimited ?? false,
        reason: body.reason ?? '',
        grantedByUid: token.uid,
        expiresAt: body.expiresAtIso ?? null,
        createdAt: now,
        updatedAt: now,
      });
    }

    const updated = await db
      .select()
      .from(aiQuotaOverrides)
      .where(eq(aiQuotaOverrides.profileUid, targetUid))
      .limit(1);

    return jsonResponse({ override: updated[0] });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
