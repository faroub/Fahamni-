import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse, getUrlParam } from './_shared.ts';
import { exams, subjects, branches, educationLevels } from '../../src/db/schema.d1.ts';
import { eq, and, ilike, desc, asc } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    // 1. Authenticate
    await authenticateRequestWithDb(context.request, context.env);

    // 2. Get D1 database
    const db = await createD1Db(context.env);

    // 3. Parse query params
    const url = new URL(context.request.url);
    const program = url.searchParams.get('program') || undefined;
    const year = url.searchParams.get('year');
    const subjectId = url.searchParams.get('subjectId');
    const branchId = url.searchParams.get('branchId');
    const sort = url.searchParams.get('sort') || 'newest';
    const search = url.searchParams.get('search') || undefined;

    // 4. Build query
    const conditions = [eq(exams.publicationStatus, 'PUBLISHED')];
    if (program) conditions.push(eq(exams.program, program));
    if (year) conditions.push(eq(exams.year, parseInt(year)));
    if (subjectId) conditions.push(eq(exams.subjectId, parseInt(subjectId)));
    if (branchId) conditions.push(eq(exams.branchId, parseInt(branchId)));
    if (search) conditions.push(ilike(exams.title, `%${search}%`));

    // 5. Ordering
    let orderBy;
    if (sort === 'coeff') orderBy = desc(exams.coeff);
    else if (sort === 'popular') orderBy = desc(exams.downloadCount);
    else orderBy = desc(exams.createdAt);

    const items = await db
      .select({
        id: exams.id,
        slug: exams.slug,
        title: exams.title,
        arabicTitle: exams.arabicTitle,
        program: exams.program,
        year: exams.year,
        sessionLabel: exams.sessionLabel,
        levelId: exams.levelId,
        subjectId: exams.subjectId,
        branchId: exams.branchId,
        universityId: exams.universityId,
        facultyId: exams.facultyId,
        departmentId: exams.departmentId,
        specialty: exams.specialty,
        semester: exams.semester,
        coeff: exams.coeff,
        durationMinutes: exams.durationMinutes,
        difficultyScore: exams.difficultyScore,
        difficultyLabel: exams.difficultyLabel,
        topicsJson: exams.topicsJson,
        source: exams.source,
        verificationStatus: exams.verificationStatus,
        publicationStatus: exams.publicationStatus,
        originalDocumentId: exams.originalDocumentId,
        viewCount: exams.viewCount,
        downloadCount: exams.downloadCount,
        createdAt: exams.createdAt,
        updatedAt: exams.updatedAt,
      })
      .from(exams)
      .where(and(...conditions))
      .orderBy(orderBy);

    return jsonResponse({ exams: items, total: items.length });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
