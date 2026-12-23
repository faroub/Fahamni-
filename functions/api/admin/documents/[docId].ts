import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { documents, auditLogs } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestDelete = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const docId = Number(context.params?.docId);
    if (!Number.isInteger(docId) || docId <= 0) {
      return errorResponse('Invalid document ID.', 400, 'INVALID_DOCUMENT_ID');
    }

    const db = await createD1Db(context.env);
    const bucket = context.env.DOCUMENTS as any;

    const [existing] = await db
      .select()
      .from(documents)
      .where(eq(documents.id, docId))
      .limit(1);

    if (!existing) {
      return errorResponse('Document not found.', 404, 'DOCUMENT_NOT_FOUND');
    }

    const storageKey = (existing as any).r2Key || (existing as any).storageKey;

    // Delete DB metadata first, then storage object
    // (storage deletion failure is non-fatal for metadata; object becomes orphaned and
    // can be cleaned up by reconciliation)
    await db
      .delete(documents)
      .where(eq(documents.id, docId));

    // Attempt to delete the storage object (best-effort, non-fatal)
    if (bucket && storageKey) {
      try {
        await bucket.delete(storageKey);
      } catch {
        // Storage deletion failure is non-fatal; object becomes orphaned
        // and can be cleaned up by reconciliation
      }
    }

    // Audit log
    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'ADMIN_DELETE_DOCUMENT',
        entityType: 'document',
        entityId: String(docId),
        metadata: {
          storageKey,
          originalFilename: (existing as any).originalFilename,
        },
      });
    } catch {
      // Audit logging should not fail the request
    }

    return jsonResponse({ deleted: true, docId });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
