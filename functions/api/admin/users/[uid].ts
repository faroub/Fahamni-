import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, requireAdmin } from '../../_shared.ts';
import { profiles, studentProfiles, auditLogs } from '../../../../src/db/schema.d1.ts';
import { eq, sql } from 'drizzle-orm';

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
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
      if (!body.reason || typeof body.reason !== 'string' || body.reason.trim().length < 3) {
        return errorResponse('Reason required for plan tier change.', 400, 'REASON_REQUIRED');
      }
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
    // Prevent self-lockout: an administrator cannot remove their own admin
    // access or deactivate their own account (no documented recovery path).
    const selfChange = targetUid === token.uid;
    const selfRemovesAdmin =
      selfChange &&
      ((body.role !== undefined && body.role !== 'ADMIN') ||
        (body.isActive !== undefined && body.isActive === false));
    if (selfRemovesAdmin) {
      return errorResponse('Cannot remove your own administrator access.', 400, 'SELF_LOCKOUT');
    }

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

    // Commit the privileged change and its audit record atomically. The
    // conditional UPDATE encodes the last-active-admin invariant so concurrent
    // requests cannot bypass it; if it affects 0 rows we abort. If the audit
    // insert fails, the transaction rolls back the role/status/entitlement update
    // so a privileged change never succeeds without a traceable record.
    await db.transaction(async (tx: any) => {
      if (Object.keys(updates).length > 0) {
        const res = await tx
          .update(profiles)
          .set(updates)
          .where(
            sql`${profiles.uid} = ${targetUid} AND NOT (
              ${profiles.role} = 'ADMIN' AND ${profiles.isActive} = 1 AND
              ${removesAdminAccess} = 1 AND
              (SELECT COUNT(*) FROM ${profiles} WHERE ${profiles.role} = 'ADMIN' AND ${profiles.isActive} = 1 AND ${profiles.uid} != ${targetUid}) = 0
            )`
          )
          .returning();
        const rows = res as any[];
        if (rows.length === 0 && removesAdminAccess) {
          const err = new Error('Cannot remove the last active administrator.') as Error & { status?: number; code?: string };
          err.status = 400;
          err.code = 'LAST_ADMIN';
          throw err;
        }
      }
      if (body.planTier !== undefined) {
        await tx
          .update(studentProfiles)
          .set({ planTier: body.planTier, updatedAt: new Date().toISOString() })
          .where(eq(studentProfiles.profileUid, targetUid));
      }
      await tx.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'ADMIN_USER_UPDATED',
        entityType: 'profile',
        entityId: targetUid,
        metadata: {
          changes: Object.keys(updates).concat(body.planTier !== undefined ? ['planTier'] : []),
          role: updates.role ?? current.role,
          isActive: updates.isActive ?? current.isActive,
          planTier: body.planTier,
          reason: body.reason,
        },
      });
    });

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
