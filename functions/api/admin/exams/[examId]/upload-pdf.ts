import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../../../_shared.ts';
import { documents, exams, examSolutions, auditLogs } from '../../../../../src/db/schema.d1.ts';
import { eq, and } from 'drizzle-orm';
import crypto from 'crypto';

const MAX_PDF_BYTES = 64 * 1024 * 1024; // 64 MB
const MAX_PDF_BASE64_CHARS = 16 * 1024 * 1024; // ~12 MB decoded
const PDF_HEADER_RE = /^%PDF-[12]\.\d/;
const VALID_TARGETS = new Set(['ORIGINAL_EXAM', 'OFFICIAL_SOLUTION']);
const VALID_VISIBILITY = new Set(['PUBLIC', 'AUTHENTICATED', 'PRIVATE']);

function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 255) || 'document.pdf';
}

function validatePdfBuffer(buffer: Buffer): void {
  if (buffer.length <= 0 || buffer.length > MAX_PDF_BYTES) {
    throw new Error('Invalid file size.');
  }
  const headAscii = buffer.subarray(0, 12).toString('ascii');
  if (!PDF_HEADER_RE.test(headAscii)) {
    throw new Error('Invalid PDF signature.');
  }
}

function decodeBase64Safe(b64: string): Buffer {
  // Remove whitespace and validate
  const cleaned = b64.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error('Invalid Base64 encoding.');
  }
  const buffer = Buffer.from(cleaned, 'base64');
  // Verify round-trip to catch malformed input
  if (buffer.toString('base64').replace(/=/g, '') !== cleaned.replace(/=/g, '')) {
    throw new Error('Malformed Base64 input.');
  }
  return buffer;
}

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);

    const examId = Number(context.params?.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return errorResponse('Invalid exam ID.', 400, 'INVALID_EXAM_ID');
    }

    const body = await context.request.json();
    const fileBase64 = body.fileBase64;
    const target = body.target || 'ORIGINAL_EXAM';
    const originalFilename = sanitizeFilename(body.originalFilename || 'document.pdf');
    const visibility = body.visibility || 'PUBLIC';
    const idempotencyKey = body.idempotencyKey || null;

    if (!fileBase64 || typeof fileBase64 !== 'string') {
      return errorResponse('fileBase64 is required.', 400, 'MISSING_FILE');
    }
    if (fileBase64.length > MAX_PDF_BASE64_CHARS) {
      return errorResponse('PDF file exceeds the maximum allowed size.', 413, 'PAYLOAD_TOO_LARGE');
    }
    if (!VALID_TARGETS.has(target)) {
      return errorResponse('Invalid target. Must be ORIGINAL_EXAM or OFFICIAL_SOLUTION.', 400, 'INVALID_TARGET');
    }
    if (!VALID_VISIBILITY.has(visibility)) {
      return errorResponse('Invalid visibility.', 400, 'INVALID_VISIBILITY');
    }

    // Decode and validate
    let buffer: Buffer;
    try {
      buffer = decodeBase64Safe(fileBase64);
    } catch {
      return errorResponse('Invalid Base64 encoding.', 400, 'INVALID_BASE64');
    }

    try {
      validatePdfBuffer(buffer);
    } catch {
      return errorResponse('Invalid or oversized PDF file.', 400, 'INVALID_PDF');
    }

    const db = await createD1Db(context.env);
    const bucket = context.env.DOCUMENTS as any;

    if (!bucket) {
      return errorResponse('R2 storage not configured.', 503, 'STORAGE_UNAVAILABLE');
    }

    // Verify exam exists
    const [examRow] = await db
      .select()
      .from(exams)
      .where(eq(exams.id, examId))
      .limit(1);

    if (!examRow) {
      return errorResponse('Exam not found.', 404, 'EXAM_NOT_FOUND');
    }

    // Idempotency check
    if (idempotencyKey) {
      const [existingDoc] = await db
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.uploadedByUid, token.uid),
            eq(documents.idempotencyKey, idempotencyKey)
          )
        )
        .limit(1);

      if (existingDoc) {
        return jsonResponse({
          document: { id: existingDoc.id, originalFilename: existingDoc.originalFilename, sizeBytes: existingDoc.sizeBytes, visibility: existingDoc.visibility },
          link: { documentId: existingDoc.id, examId, target },
          idempotentReplay: true,
        }, 200);
      }
    }

    // Generate immutable object key
    const storageKey = `${crypto.randomUUID()}.pdf`;
    const r2Key = storageKey;

    // Calculate SHA-256 from actual bytes
    const sha256Checksum = crypto.createHash('sha256').update(buffer).digest('hex');

    // Upload to R2 first
    try {
      await bucket.put(r2Key, buffer, {
        httpMetadata: { contentType: 'application/pdf' },
        customMetadata: { sha256: sha256Checksum, originalFilename },
      });
    } catch {
      return errorResponse('Failed to store document in R2.', 500, 'STORAGE_UPLOAD_FAILED');
    }

    // Verify uploaded object
    try {
      const uploaded = await bucket.get(r2Key);
      if (!uploaded) {
        await bucket.delete(r2Key).catch(() => {});
        return errorResponse('Uploaded object verification failed.', 500, 'STORAGE_VERIFY_FAILED');
      }
      const uploadedBody = await uploaded.arrayBuffer();
      const uploadedBuffer = Buffer.from(uploadedBody);
      if (uploadedBuffer.length !== buffer.length) {
        await bucket.delete(r2Key).catch(() => {});
        return errorResponse('Uploaded object size mismatch.', 500, 'STORAGE_VERIFY_FAILED');
      }
    } catch {
      await bucket.delete(r2Key).catch(() => {});
      return errorResponse('Uploaded object verification failed.', 500, 'STORAGE_VERIFY_FAILED');
    }

    // Persist metadata only after successful object storage
    const now = new Date().toISOString();
    const r2Url = `r2://${r2Key}`;

    let doc: any;
    try {
      const [insertedDoc] = await db
        .insert(documents)
        .values({
          storageKey,
          originalFilename,
          mimeType: 'application/pdf',
          sizeBytes: buffer.length,
          sha256Checksum,
          r2Key,
          r2Url,
          uploadedByUid: token.uid,
          visibility,
          idempotencyKey: idempotencyKey || null,
        })
        .returning();

      doc = insertedDoc;
    } catch (dbErr) {
      // Cleanup R2 object on DB failure
      await bucket.delete(r2Key).catch(() => {});
      return errorResponse('Failed to persist document metadata.', 500, 'DB_INSERT_FAILED');
    }

    // Create exam-document relationship
    try {
      if (target === 'ORIGINAL_EXAM') {
        await db
          .update(exams)
          .set({
            originalDocumentId: doc.id,
            updatedAt: now,
          })
          .where(eq(exams.id, examId));
      } else {
        const isOfficial = target === 'OFFICIAL_SOLUTION';
        const solutionType = isOfficial ? 'OFFICIAL_MINISTRY' : 'AI_GENERATED';
        const verificationStatus = isOfficial ? 'VERIFIED' : 'AI_ASSISTED';

        await db
          .insert(examSolutions)
          .values({
            examId,
            solutionType,
            isOfficial,
            verificationStatus,
            summaryText: isOfficial
              ? 'Official Ministry / ONEC solution PDF uploaded by FAHAMNI Administration.'
              : 'AI-generated pedagogical solution PDF (distinct from official correction).',
            solutionDocumentId: doc.id,
            createdByUid: token.uid,
          })
          .onConflictDoUpdate({
            target: [examSolutions.examId, examSolutions.isOfficial],
            set: {
              solutionDocumentId: doc.id,
              solutionType,
              verificationStatus,
            },
          });
      }
    } catch (linkErr) {
      // Cleanup on link failure
      await db.delete(documents).where(eq(documents.id, doc.id)).catch(() => {});
      await bucket.delete(r2Key).catch(() => {});
      return errorResponse('Failed to link document to exam.', 500, 'LINK_FAILED');
    }

    // Audit log
    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'ADMIN_UPLOAD_EXAM_PDF',
        entityType: 'exam_document',
        entityId: String(doc.id),
        metadata: {
          examId,
          examSlug: examRow.slug,
          target,
          visibility,
          originalFilename,
          sizeBytes: buffer.length,
          sha256Prefix: sha256Checksum.slice(0, 12),
        },
      });
    } catch {
      // Audit logging should not fail the request
    }

    return jsonResponse({
      document: { id: doc.id, originalFilename: doc.originalFilename, sizeBytes: doc.sizeBytes, visibility: doc.visibility },
      link: { documentId: doc.id, examId, target },
      idempotentReplay: false,
    }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};