import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../../_shared.ts';
import { profiles, auditLogs } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);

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

    const current = existing[0] as unknown as { uid: string; role: string; isActive: boolean };
    const removesAdminAccess =
      (body.role !== undefined && body.role !== 'ADMIN') ||
      (body.isActive !== undefined && body.isActive === false && current.role === 'ADMIN');

    if (removesAdminAccess && current.role === 'ADMIN' && current.isActive) {
      const otherAdmins = await db
        .select({ uid: profiles.uid, isActive: profiles.isActive })
        .from(profiles)
        .where(eq(profiles.role, 'ADMIN'))
        .limit(1000);
      const stillActive = otherAdmins.filter(
        (r: any) => r.uid !== current.uid && r.isActive === 1
      );
      if (stillActive.length === 0) {
        return errorResponse('Cannot remove the last active administrator.', 400, 'LAST_ADMIN');
      }
    }

    await db
      .update(profiles)
      .set(updates)
      .where(eq(profiles.uid, targetUid));

    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'ADMIN_USER_UPDATED',
        entityType: 'profile',
        entityId: targetUid,
        metadata: {
          changes: Object.keys(updates),
          role: updates.role ?? current.role,
          isActive: updates.isActive ?? current.isActive,
        },
      });
    } catch {
      // Audit logging should not fail the request
    }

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
