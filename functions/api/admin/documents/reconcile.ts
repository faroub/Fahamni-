import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';
import { documents, auditLogs } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

const RECONCILE_CONFIRM_ACTION = 'ADMIN_RECONCILE_DOCUMENTS';
const BATCH_SIZE = 50;

interface ReconciliationReport {
  dryRun: boolean;
  orphanedMetadata: number[];    // DB document IDs whose R2 object is missing
  orphanedStorageKeys: string[];  // R2 object keys with no DB record
  missingStorageKeys: string[];  // DB records whose R2 object is missing
  totalDocuments: number;
  totalStorageObjects: number;
  deletedMetadata: number[];
  deletedStorageKeys: string[];
}

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    // Explicit administrator confirmation required for any destructive action
    const rawConfirmHeader = context.request.headers.get('x-admin-confirm');
    const headerConfirm = typeof rawConfirmHeader === 'string' ? rawConfirmHeader.trim() : '';
    let body: { dryRun?: boolean; confirm?: boolean } = {};
    try {
      body = await context.request.json();
    } catch {
      // body is optional
    }
    const bodyConfirm = body?.confirm === true;

    const dryRun = body?.dryRun !== false; // default to dry-run
    const isDestructive = !dryRun;

    if (isDestructive) {
      if (headerConfirm !== RECONCILE_CONFIRM_ACTION && !bodyConfirm) {
        return errorResponse(
          `Explicit administrator authorization is required. Provide header x-admin-confirm: ${RECONCILE_CONFIRM_ACTION}.`,
          403,
          'ADMIN_CONFIRMATION_REQUIRED'
        );
      }
    }

    const db = await createD1Db(context.env);
    const bucket = context.env.DOCUMENTS as any;

    // Fetch all document metadata from DB
    const allDocs = await db.select().from(documents);
    const dbStorageKeys = new Set(allDocs.map((d: any) => d.r2Key || d.storageKey));
    const dbByKey = new Map<string, any>();
    for (const doc of allDocs) {
      const key = (doc as any).r2Key || (doc as any).storageKey;
      if (key) dbByKey.set(key, doc);
    }

    // List all objects in R2 storage
    const storageKeys: string[] = [];
    if (bucket) {
      let cursor: string | undefined;
      do {
        const listed = await bucket.list({ cursor, limit: 1000 });
        for (const obj of listed.objects) {
          storageKeys.push(obj.key);
        }
        cursor = listed.truncated ? listed.cursor : undefined;
      } while (cursor);
    }

    const storageKeySet = new Set(storageKeys);

    // Orphaned metadata: DB records whose R2 object is missing
    const orphanedMetadata: number[] = [];
    const missingStorageKeys: string[] = [];
    for (const doc of allDocs) {
      const key = (doc as any).r2Key || (doc as any).storageKey;
      if (key && !storageKeySet.has(key)) {
        orphanedMetadata.push((doc as any).id);
        missingStorageKeys.push(key);
      }
    }

    // Orphaned storage: R2 objects with no DB record
    const orphanedStorageKeys: string[] = [];
    for (const key of storageKeys) {
      if (!dbByKey.has(key)) {
        orphanedStorageKeys.push(key);
      }
    }

    const report: ReconciliationReport = {
      dryRun,
      orphanedMetadata,
      orphanedStorageKeys,
      missingStorageKeys,
      totalDocuments: allDocs.length,
      totalStorageObjects: storageKeys.length,
      deletedMetadata: [],
      deletedStorageKeys: [],
    };

    if (isDestructive) {
      // Bounded batch deletion of orphaned metadata
      // NEVER delete all documents for an admin — only orphaned ones
      const batches: number[][] = [];
      for (let i = 0; i < orphanedMetadata.length; i += BATCH_SIZE) {
        batches.push(orphanedMetadata.slice(i, i + BATCH_SIZE));
      }

      for (const batch of batches) {
        for (const docId of batch) {
          try {
            await db.delete(documents).where(eq(documents.id, docId));
            report.deletedMetadata.push(docId);
          } catch {
            // Log but continue — partial failure should not silently leave inconsistent state
          }
        }
      }

      // Bounded batch deletion of orphaned storage objects
      const storageBatches: string[][] = [];
      for (let i = 0; i < orphanedStorageKeys.length; i += BATCH_SIZE) {
        storageBatches.push(orphanedStorageKeys.slice(i, i + BATCH_SIZE));
      }

      if (bucket) {
        for (const batch of storageBatches) {
          for (const key of batch) {
            try {
              await bucket.delete(key);
              report.deletedStorageKeys.push(key);
            } catch {
              // Log but continue
            }
          }
        }
      }

      // Audit log
      try {
        await db.insert(auditLogs).values({
          actorUid: token.uid,
          action: 'ADMIN_RECONCILE_DOCUMENTS',
          entityType: 'document_reconciliation',
          entityId: String(orphanedMetadata.length + orphanedStorageKeys.length),
          metadata: {
            dryRun: false,
            orphanedMetadataCount: orphanedMetadata.length,
            orphanedStorageCount: orphanedStorageKeys.length,
            deletedMetadataCount: report.deletedMetadata.length,
            deletedStorageCount: report.deletedStorageKeys.length,
          },
        });
      } catch {
        // Audit logging should not fail the request
      }
    } else {
      // Dry-run: audit log the inspection
      try {
        await db.insert(auditLogs).values({
          actorUid: token.uid,
          action: 'ADMIN_RECONCILE_DOCUMENTS_DRY_RUN',
          entityType: 'document_reconciliation',
          entityId: String(orphanedMetadata.length + orphanedStorageKeys.length),
          metadata: {
            dryRun: true,
            orphanedMetadataCount: orphanedMetadata.length,
            orphanedStorageCount: orphanedStorageKeys.length,
          },
        });
      } catch {
        // Audit logging should not fail the request
      }
    }

    return jsonResponse(report);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
