import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { subjects, branches, exams } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ title?: string; program?: string; year?: number; subjectName?: string; branchName?: string; examPdfBase64?: string; solutionPdfBase64?: string; visibility?: string }>(context.request);

    if (!body.title || !body.program || !body.year || !body.subjectName || !body.examPdfBase64) {
      return errorResponse('Invalid custom exam upload payload.', 400, 'INVALID_UPLOAD_PAYLOAD');
    }

    const [existingSub] = await db
      .select({ id: subjects.id })
      .from(subjects)
      .where(eq(subjects.name, body.subjectName))
      .limit(1);

    let subjectId = existingSub?.id;
    if (!subjectId) {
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
    const pubStatus = body.visibility === 'PUBLIC' ? 'PUBLISHED' : 'PRIVATE';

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

    return jsonResponse({
      ok: true,
      exam: {
        id: newExam.id,
        slug: newExam.slug,
        title: newExam.title,
        program: newExam.program,
        year: newExam.year,
      },
    }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
