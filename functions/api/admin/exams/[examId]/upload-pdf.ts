import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../../_shared.ts';
import { documents } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const examId = Number(context.params?.examId);
    if (!Number.isInteger(examId) || examId <= 0) {
      return errorResponse('Invalid exam ID.', 400, 'INVALID_EXAM_ID');
    }

    const body = await context.request.json();
    const fileBase64 = body.fileBase64;
    const target = body.target || 'ORIGINAL_EXAM';
    const originalFilename = body.originalFilename || 'document.pdf';
    const visibility = body.visibility || 'PUBLIC';

    if (!fileBase64) {
      return errorResponse('fileBase64 is required.', 400, 'MISSING_FILE');
    }

    const db = await createD1Db(context.env);

    const [doc] = await db
      .insert(documents)
      .values({
        storageKey: `exam_${examId}_${target}_${crypto.randomUUID()}`,
        originalFilename,
        mimeType: 'application/pdf',
        sizeBytes: Math.ceil((fileBase64.length * 3) / 4),
        sha256Checksum: '',
        r2Key: `r2/exam_${examId}_${target}_${crypto.randomUUID()}`,
        r2Url: '',
        uploadedByUid: token.uid,
        visibility,
      })
      .returning();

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
