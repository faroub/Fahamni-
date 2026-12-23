import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { profiles } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const targetUid = String(context.params?.uid || '').trim();
    if (!targetUid || targetUid.length > 128) {
      return errorResponse('Invalid user uid.', 400, 'INVALID_USER_UID');
    }

    let body: { role?: string; isActive?: boolean; planTier?: string; reason?: string };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    const db = await createD1Db(context.env);

    const updates: Record<string, unknown> = {};
    if (body.role !== undefined) {
      if (!['STUDENT', 'ADMIN'].includes(body.role)) {
        return errorResponse('Invalid role.', 400, 'INVALID_ROLE');
      }
      updates.role = body.role;
    }
    if (body.isActive !== undefined) {
      updates.isActive = body.isActive;
    }
    if (body.planTier !== undefined) {
      if (!['FREE', 'STUDENT_PRO', 'PREMIUM'].includes(body.planTier)) {
        return errorResponse('Invalid plan tier.', 400, 'INVALID_PLAN_TIER');
      }
      updates.planTier = body.planTier;
    }

    if (Object.keys(updates).length === 0) {
      return errorResponse('No fields to update.', 400, 'NO_FIELDS_TO_UPDATE');
    }

    const existing = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, targetUid))
      .limit(1);

    if (existing.length === 0) {
      return errorResponse('User not found.', 404, 'USER_NOT_FOUND');
    }

    await db
      .update(profiles)
      .set(updates)
      .where(eq(profiles.uid, targetUid));

    const updated = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, targetUid))
      .limit(1);

    return jsonResponse({ user: updated[0] });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
