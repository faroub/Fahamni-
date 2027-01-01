import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody, requireAdmin } from '../_shared.ts';
import { subjects, branches, exams, documents, examSolutions, auditLogs } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';
import crypto from 'crypto';

const MAX_PDF_BASE64_CHARS = 16 * 1024 * 1024; // ~12 MB decoded
const PDF_HEADER_RE = /^%PDF-[12]\.\d/;

function decodePdfBase64(b64: string): Buffer {
  const cleaned = b64.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error('Invalid Base64 encoding.');
  }
  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.toString('base64').replace(/=/g, '') !== cleaned.replace(/=/g, '')) {
    throw new Error('Malformed Base64 input.');
  }
  if (buffer.length <= 0 || buffer.length > (MAX_PDF_BASE64_CHARS * 3) / 4) {
    throw new Error('Invalid or oversized PDF file.');
  }
  if (!PDF_HEADER_RE.test(buffer.subarray(0, 12).toString('ascii'))) {
    throw new Error('Invalid PDF signature.');
  }
  return buffer;
}

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    // Authoritative admin state from the profile (not the unverified token claim).
    // Non-admin uploads are always PRIVATE and may not create new global subjects/branches.
    let isAdmin = false;
    try {
      await requireAdmin(context, token);
      isAdmin = true;
    } catch {
      // Not an admin (or session invalid): restrict to existing subjects/branches + PRIVATE.
    }

    const body = await parseJsonBody<{ title?: string; program?: string; year?: number; subjectName?: string; branchName?: string; examPdfBase64?: string; solutionPdfBase64?: string; visibility?: string }>(context.request, { maxBytes: 40 * 1024 * 1024 });

    if (!body.title || !body.program || !body.year || !body.subjectName || !body.examPdfBase64) {
      return errorResponse('Invalid custom exam upload payload.', 400, 'INVALID_UPLOAD_PAYLOAD');
    }
    if (
      body.examPdfBase64.length > MAX_PDF_BASE64_CHARS ||
      (body.solutionPdfBase64 && body.solutionPdfBase64.length > MAX_PDF_BASE64_CHARS)
    ) {
      return errorResponse('PDF file exceeds the maximum allowed size.', 413, 'PAYLOAD_TOO_LARGE');
    }

    const bucket = context.env.DOCUMENTS as any;
    if (!bucket) {
      return errorResponse('R2 storage not configured.', 503, 'STORAGE_UNAVAILABLE');
    }

    const [existingSub] = await db
      .select({ id: subjects.id })
      .from(subjects)
      .where(eq(subjects.name, body.subjectName))
      .limit(1);

    let subjectId = existingSub?.id;
    if (!subjectId) {
      if (!isAdmin) {
        return errorResponse(
          `Subject "${body.subjectName}" does not exist. Choose an existing subject or ask an administrator to create it.`,
          403,
          'SUBJECT_NOT_FOUND'
        );
      }
      const subCode = `SUB_${body.subjectName.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 15)}_${crypto.randomUUID().slice(0, 6)}`;
      const [newSub] = await db
        .insert(subjects)
        .values({
          code: subCode,
          name: body.subjectName,
          arabicName: body.subjectName,
          coefficient: 4,
        })
        .returning({ id: subjects.id });
      subjectId = newSub.id;
    }

    let branchId: number | null = null;
    if (body.branchName) {
      const [existingBranch] = await db
        .select({ id: branches.id })
        .from(branches)
        .where(eq(branches.name, body.branchName))
        .limit(1);
      if (existingBranch) {
        branchId = existingBranch.id;
      } else {
        if (!isAdmin) {
          return errorResponse(
            `Branch "${body.branchName}" does not exist. Choose an existing branch or ask an administrator to create it.`,
            403,
            'BRANCH_NOT_FOUND'
          );
        }
        const brCode = `BR_${body.branchName.toUpperCase().replace(/[^A-Z0-9]/g, '_').slice(0, 15)}_${crypto.randomUUID().slice(0, 6)}`;
        const [newBranch] = await db
          .insert(branches)
          .values({
            levelId: 1,
            code: brCode,
            name: body.branchName,
            arabicName: body.branchName,
          })
          .returning({ id: branches.id });
        branchId = newBranch.id;
      }
    }

    const cleanTitle = body.title.trim();
    const slugTitle = cleanTitle.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const slug = `custom-${slugTitle.slice(0, 40)}-${crypto.randomUUID().slice(0, 8)}`;
    let pubStatus = 'PRIVATE';
    if (body.visibility === 'PUBLIC') {
      if (!isAdmin) {
        return errorResponse('Only administrators can publish exams publicly.', 403, 'ADMIN_REQUIRED');
      }
      pubStatus = 'PUBLISHED';
    }

    const [newExam] = await db
      .insert(exams)
      .values({
        slug,
        title: cleanTitle,
        arabicTitle: cleanTitle,
        program: body.program,
        year: body.year,
        sessionLabel: 'Examen Personnel',
        subjectId,
        branchId,
        coeff: 4,
        durationMinutes: 180,
        difficultyScore: 3,
        difficultyLabel: 'Moyen',
        topicsJson: ['Examen Personnel'],
        source: `Téléversé par ${token.email}`,
        verificationStatus: 'VERIFIED',
        publicationStatus: pubStatus,
      })
      .returning();

    const uploadPdf = async (
      b64: string,
      target: 'ORIGINAL_EXAM' | 'OFFICIAL_SOLUTION',
      filename: string
    ): Promise<number> => {
      let buffer: Buffer;
      try {
        buffer = decodePdfBase64(b64);
      } catch {
        throw Object.assign(new Error('Invalid or oversized PDF file.'), { status: 400, code: 'INVALID_PDF' });
      }

      const storageKey = `${crypto.randomUUID()}.pdf`;
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      const visibility = body.visibility === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE';

      try {
        await bucket.put(storageKey, buffer, {
          httpMetadata: { contentType: 'application/pdf' },
          customMetadata: { sha256, originalFilename: filename },
        });
        const uploaded = await bucket.get(storageKey);
        if (!uploaded) throw new Error('missing');
        const uploadedBuffer = Buffer.from(await uploaded.arrayBuffer());
        if (uploadedBuffer.length !== buffer.length) throw new Error('size mismatch');

        const [doc] = await db
          .insert(documents)
          .values({
            storageKey,
            originalFilename: filename,
            mimeType: 'application/pdf',
            sizeBytes: buffer.length,
            sha256Checksum: sha256,
            r2Key: storageKey,
            r2Url: `r2://${storageKey}`,
            uploadedByUid: token.uid,
            visibility,
          })
          .returning();

        if (target === 'ORIGINAL_EXAM') {
          await db
            .update(exams)
            .set({ originalDocumentId: doc.id, updatedAt: new Date().toISOString() })
            .where(eq(exams.id, newExam.id));
        } else {
          await db
            .insert(examSolutions)
            .values({
              examId: newExam.id,
              solutionType: 'OFFICIAL_MINISTRY',
              isOfficial: true,
              verificationStatus: 'VERIFIED',
              summaryText: 'Official solution PDF uploaded by student.',
              solutionDocumentId: doc.id,
              createdByUid: token.uid,
            })
            .onConflictDoUpdate({
              target: [examSolutions.examId, examSolutions.isOfficial],
              set: { solutionDocumentId: doc.id, verificationStatus: 'VERIFIED' },
            });
        }
        return doc.id;
      } catch (err) {
        await bucket.delete(storageKey).catch(() => {});
        throw err;
      }
    };

    let sujetDocumentId: number | null = null;
    let solutionDocumentId: number | null = null;
    try {
      sujetDocumentId = await uploadPdf(body.examPdfBase64, 'ORIGINAL_EXAM', `${slugTitle.slice(0, 30) || 'examen'}-sujet.pdf`);
      if (body.solutionPdfBase64) {
        solutionDocumentId = await uploadPdf(body.solutionPdfBase64, 'OFFICIAL_SOLUTION', `${slugTitle.slice(0, 30) || 'examen'}-corrige.pdf`);
      }
    } catch (err: any) {
      // Roll back the exam and any documents already created for it.
      if (sujetDocumentId) {
        await db.delete(documents).where(eq(documents.id, sujetDocumentId)).catch(() => {});
      }
      if (solutionDocumentId) {
        await db.delete(documents).where(eq(documents.id, solutionDocumentId)).catch(() => {});
      }
      await db.delete(exams).where(eq(exams.id, newExam.id)).catch(() => {});
      return errorResponse(
        err.status === 400 ? err.message : 'Failed to store exam PDF.',
        err.status === 400 ? 400 : 500,
        err.status === 400 ? 'INVALID_PDF' : 'UPLOAD_FAILED'
      );
    }

    try {
      await db.insert(auditLogs).values({
        actorUid: token.uid,
        action: 'USER_UPLOAD_CUSTOM_EXAM',
        entityType: 'exam',
        entityId: String(newExam.id),
        metadata: {
          title: newExam.title,
          slug: newExam.slug,
          sujetDocumentId,
          solutionDocumentId,
          visibility: pubStatus,
        },
      });
    } catch {
      // Audit logging should not fail the request
    }

    return jsonResponse({
      ok: true,
      exam: {
        id: newExam.id,
        slug: newExam.slug,
        title: newExam.title,
        program: newExam.program,
        year: newExam.year,
      },
      sujetDocumentId,
      solutionDocumentId,
    }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
