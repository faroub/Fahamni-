import { and, asc, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  academicYears,
  branches,
  departments,
  documents,
  educationLevels,
  exams,
  examSolutions,
  faculties,
  favorites,
  studentProgress,
  subjects,
  universities,
} from './schema.ts';

export interface ExamListFilters {
  program?: string;
  year?: number;
  subjectId?: number;
  branchId?: number;
  universityId?: number;
  facultyId?: number;
  departmentId?: number;
  specialty?: string;
  semester?: string;
  session?: string;
  search?: string;
  favoritesOnly?: boolean;
  bookmarkedOnly?: boolean;
  officialOnly?: boolean;
  sort?: 'newest' | 'coeff' | 'popular';
}

export interface HydratedExamItem {
  id: number;
  slug: string;
  title: string;
  arabicTitle: string;
  program: string;
  year: number;
  sessionLabel: string;
  subjectId: number | null;
  subjectName: string;
  subjectArabicName: string;
  branchId: number | null;
  branchName: string;
  universityId: number | null;
  universityName: string | null;
  facultyId: number | null;
  facultyName: string | null;
  departmentId: number | null;
  departmentName: string | null;
  specialty: string;
  semester: string;
  coeff: number;
  durationMinutes: number;
  difficultyScore: number;
  difficultyLabel: string;
  topics: string[];
  source: string;
  verificationStatus: string;
  publicationStatus: string;
  originalDocumentId: number | null;
  originalDocumentName: string | null;
  viewCount: number;
  downloadCount: number;
  hasOfficialSolution: boolean;
  hasAiSolution: boolean;
  isFavorite: boolean;
  isBookmarked: boolean;
  isMastered: boolean;
}

export async function getAcademicTaxonomy() {
  try {
    const [
      levelsList,
      yearsList,
      branchesList,
      subjectsList,
      universitiesList,
      facultiesList,
      departmentsList,
    ] = await Promise.all([
      db.select().from(educationLevels).orderBy(asc(educationLevels.sortOrder)),
      db.select().from(academicYears).orderBy(asc(academicYears.sortOrder)),
      db.select().from(branches).orderBy(asc(branches.name)),
      db.select().from(subjects).orderBy(asc(subjects.name)),
      db.select().from(universities).orderBy(asc(universities.name)),
      db.select().from(faculties).orderBy(asc(faculties.name)),
      db.select().from(departments).orderBy(asc(departments.name)),
    ]);

    return {
      educationLevels: levelsList,
      academicYears: yearsList,
      branches: branchesList,
      subjects: subjectsList,
      universities: universitiesList,
      faculties: facultiesList,
      departments: departmentsList,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getAcademicTaxonomy', error });
    throw new Error('Unable to load academic taxonomy.', { cause: error });
  }
}

export async function listExamsForStudent(
  uid: string,
  filters: ExamListFilters
): Promise<HydratedExamItem[]> {
  try {
    const conditions = [eq(exams.publicationStatus, 'PUBLISHED')];

    if (filters.program && filters.program !== 'ALL') {
      conditions.push(eq(exams.program, filters.program.toUpperCase()));
    }
    if (filters.year) {
      conditions.push(eq(exams.year, filters.year));
    }
    if (filters.subjectId) {
      conditions.push(eq(exams.subjectId, filters.subjectId));
    }
    if (filters.branchId && (!filters.program || filters.program.toUpperCase() === 'BAC' || filters.program.toUpperCase() === 'ALL')) {
      conditions.push(eq(exams.branchId, filters.branchId));
    }
    const isUnivContext = !filters.program || filters.program.toUpperCase() === 'UNIVERSITY' || filters.program.toUpperCase() === 'ALL';
    if (filters.universityId && isUnivContext) {
      conditions.push(eq(exams.universityId, filters.universityId));
    }
    if (filters.facultyId && isUnivContext) {
      conditions.push(eq(exams.facultyId, filters.facultyId));
    }
    if (filters.departmentId && isUnivContext) {
      conditions.push(eq(exams.departmentId, filters.departmentId));
    }
    if (filters.specialty && filters.specialty.trim() && isUnivContext) {
      conditions.push(ilike(exams.specialty, `%${filters.specialty.trim()}%`));
    }
    if (filters.semester && filters.semester !== 'ALL' && isUnivContext) {
      conditions.push(eq(exams.semester, filters.semester));
    }
    if (filters.session && filters.session !== 'ALL') {
      conditions.push(eq(exams.sessionLabel, filters.session));
    }
    if (filters.search && filters.search.trim()) {
      const pattern = `%${filters.search.trim()}%`;
      conditions.push(
        or(
          ilike(exams.title, pattern),
          ilike(exams.arabicTitle, pattern),
          ilike(exams.specialty, pattern),
          ilike(exams.source, pattern),
          sql`${exams.topicsJson}::text ILIKE ${pattern}`
        )!
      );
    }

    const orderExpr =
      filters.sort === 'coeff'
        ? [desc(exams.coeff), desc(exams.year)]
        : filters.sort === 'popular'
          ? [desc(exams.viewCount), desc(exams.year)]
          : [desc(exams.year), desc(exams.id)];

    const rows = await db
      .select({
        exam: exams,
        subjectName: subjects.name,
        subjectArabicName: subjects.arabicName,
        branchName: branches.name,
        universityName: universities.name,
        facultyName: faculties.name,
        departmentName: departments.name,
        originalDocumentName: documents.originalFilename,
      })
      .from(exams)
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .leftJoin(branches, eq(exams.branchId, branches.id))
      .leftJoin(universities, eq(exams.universityId, universities.id))
      .leftJoin(faculties, eq(exams.facultyId, faculties.id))
      .leftJoin(departments, eq(exams.departmentId, departments.id))
      .leftJoin(documents, eq(exams.originalDocumentId, documents.id))
      .where(and(...conditions))
      .orderBy(...orderExpr);

    if (rows.length === 0) return [];

    const examIds = rows.map((r) => r.exam.id);

    const [solutionsRows, favoriteRows, bookmarkRows, progressRows] = await Promise.all([
      db
        .select({
          examId: examSolutions.examId,
          isOfficial: examSolutions.isOfficial,
          solutionType: examSolutions.solutionType,
        })
        .from(examSolutions)
        .where(inArray(examSolutions.examId, examIds)),
      db
        .select({ itemId: favorites.itemId })
        .from(favorites)
        .where(and(eq(favorites.profileUid, uid), eq(favorites.itemType, 'EXAM'))),
      db
        .select({ itemId: favorites.itemId })
        .from(favorites)
        .where(and(eq(favorites.profileUid, uid), eq(favorites.itemType, 'SAVED_EXAM'))),
      db
        .select({ examId: studentProgress.examId, status: studentProgress.status })
        .from(studentProgress)
        .where(
          and(
            eq(studentProgress.profileUid, uid),
            inArray(studentProgress.examId, examIds)
          )
        ),
    ]);

    const officialSet = new Set<number>();
    const aiSolSet = new Set<number>();
    for (const s of solutionsRows) {
      if (s.isOfficial || s.solutionType === 'OFFICIAL_MINISTRY') officialSet.add(s.examId);
      if (!s.isOfficial || s.solutionType === 'AI_GENERATED') aiSolSet.add(s.examId);
    }

    const favSet = new Set<number>(favoriteRows.map((f) => f.itemId));
    const bookmarkSet = new Set<number>(bookmarkRows.map((f) => f.itemId));
    const masteredSet = new Set<number>(
      progressRows
        .filter((p) => p.examId !== null && p.status === 'MASTERED')
        .map((p) => p.examId as number)
    );

    let items: HydratedExamItem[] = rows.map((r) => ({
      id: r.exam.id,
      slug: r.exam.slug,
      title: r.exam.title,
      arabicTitle: r.exam.arabicTitle,
      program: r.exam.program,
      year: r.exam.year,
      sessionLabel: r.exam.sessionLabel,
      subjectId: r.exam.subjectId,
      subjectName: r.subjectName ?? 'Général',
      subjectArabicName: r.subjectArabicName ?? '',
      branchId: r.exam.branchId,
      branchName: r.branchName ?? 'Toutes filières',
      universityId: r.exam.universityId,
      universityName: r.universityName ?? null,
      facultyId: r.exam.facultyId,
      facultyName: r.facultyName ?? null,
      departmentId: r.exam.departmentId,
      departmentName: r.departmentName ?? null,
      specialty: r.exam.specialty,
      semester: r.exam.semester,
      coeff: r.exam.coeff,
      durationMinutes: r.exam.durationMinutes,
      difficultyScore: r.exam.difficultyScore,
      difficultyLabel: r.exam.difficultyLabel,
      topics: Array.isArray(r.exam.topicsJson) ? r.exam.topicsJson : [],
      source: r.exam.source,
      verificationStatus: r.exam.verificationStatus,
      publicationStatus: r.exam.publicationStatus,
      originalDocumentId: r.exam.originalDocumentId,
      originalDocumentName: r.originalDocumentName ?? null,
      viewCount: r.exam.viewCount,
      downloadCount: r.exam.downloadCount,
      hasOfficialSolution: officialSet.has(r.exam.id),
      hasAiSolution: aiSolSet.has(r.exam.id),
      isFavorite: favSet.has(r.exam.id),
      isBookmarked: bookmarkSet.has(r.exam.id),
      isMastered: masteredSet.has(r.exam.id),
    }));

    if (filters.favoritesOnly) {
      items = items.filter((item) => item.isFavorite);
    }
    if (filters.bookmarkedOnly) {
      items = items.filter((item) => item.isBookmarked);
    }
    if (filters.officialOnly) {
      items = items.filter((item) => item.hasOfficialSolution);
    }

    return items;
  } catch (error) {
    logger.error('db_error', { operation: 'listExamsForStudent', error });
    throw new Error('Unable to query exam archive right now.', { cause: error });
  }
}

export async function getExamDetailAndTrackView(
  uid: string,
  examKey: string,
  options?: { isAdmin?: boolean }
) {
  try {
    const numericId = /^\d+$/.test(examKey) ? Number(examKey) : null;
    const keyClause = numericId !== null ? eq(exams.id, numericId) : eq(exams.slug, examKey);
    const whereClause = options?.isAdmin
      ? keyClause
      : and(keyClause, eq(exams.publicationStatus, 'PUBLISHED'));

    const rows = await db
      .select({
        exam: exams,
        subjectName: subjects.name,
        subjectArabicName: subjects.arabicName,
        branchName: branches.name,
        universityName: universities.name,
        facultyName: faculties.name,
        departmentName: departments.name,
        originalDocumentFilename: documents.originalFilename,
        originalDocumentSizeBytes: documents.sizeBytes,
      })
      .from(exams)
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .leftJoin(branches, eq(exams.branchId, branches.id))
      .leftJoin(universities, eq(exams.universityId, universities.id))
      .leftJoin(faculties, eq(exams.facultyId, faculties.id))
      .leftJoin(departments, eq(exams.departmentId, departments.id))
      .leftJoin(documents, eq(exams.originalDocumentId, documents.id))
      .where(whereClause)
      .limit(1);

    if (rows.length === 0) return null;
    const row = rows[0];
    const examId = row.exam.id;

    // Atomically increment view counter and upsert student_progress exam row in one transaction
    const isMastered = await db.transaction(async (tx) => {
      await tx
        .update(exams)
        .set({ viewCount: sql`${exams.viewCount} + 1` })
        .where(eq(exams.id, examId));

      const now = new Date();
      const [progRow] = await tx
        .insert(studentProgress)
        .values({
          profileUid: uid,
          subjectId: row.exam.subjectId,
          lessonId: null,
          examId,
          masteryPercent: 25,
          studyMinutes: 0,
          status: 'IN_PROGRESS',
          lastAccessedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentProgress.profileUid, studentProgress.examId],
          targetWhere: sql`${studentProgress.examId} IS NOT NULL`,
          set: {
            lastAccessedAt: now,
            updatedAt: now,
          },
        })
        .returning({ status: studentProgress.status });

      return progRow?.status === 'MASTERED';
    });

    const [solutionsRows, relatedRows, favRow, bookmarkRow] = await Promise.all([
      db
        .select({
          solution: examSolutions,
          documentFilename: documents.originalFilename,
          documentSizeBytes: documents.sizeBytes,
        })
        .from(examSolutions)
        .leftJoin(documents, eq(examSolutions.solutionDocumentId, documents.id))
        .where(eq(examSolutions.examId, examId)),
      db
        .select({
          id: exams.id,
          slug: exams.slug,
          title: exams.title,
          program: exams.program,
          year: exams.year,
          coeff: exams.coeff,
        })
        .from(exams)
        .where(
          and(
            eq(exams.publicationStatus, 'PUBLISHED'),
            eq(exams.program, row.exam.program),
            sql`${exams.id} <> ${examId}`
          )
        )
        .orderBy(desc(exams.year))
        .limit(3),
      db
        .select()
        .from(favorites)
        .where(
          and(
            eq(favorites.profileUid, uid),
            eq(favorites.itemType, 'EXAM'),
            eq(favorites.itemId, examId)
          )
        )
        .limit(1),
      db
        .select()
        .from(favorites)
        .where(
          and(
            eq(favorites.profileUid, uid),
            eq(favorites.itemType, 'SAVED_EXAM'),
            eq(favorites.itemId, examId)
          )
        )
        .limit(1),
    ]);

    return {
      exam: {
        ...row.exam,
        viewCount: row.exam.viewCount + 1,
        subjectName: row.subjectName ?? 'Général',
        subjectArabicName: row.subjectArabicName ?? '',
        branchName: row.branchName ?? 'Toutes filières',
        universityName: row.universityName ?? null,
        facultyName: row.facultyName ?? null,
        departmentName: row.departmentName ?? null,
        originalDocumentFilename: row.originalDocumentFilename ?? null,
        originalDocumentSizeBytes: row.originalDocumentSizeBytes ?? null,
        isFavorite: favRow.length > 0,
        isBookmarked: bookmarkRow.length > 0,
        isMastered,
      },
      solutions: solutionsRows.map((s) => ({
        ...s.solution,
        documentFilename: s.documentFilename ?? null,
        documentSizeBytes: s.documentSizeBytes ?? null,
      })),
      relatedExams: relatedRows,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getExamDetailAndTrackView', error });
    throw new Error('Unable to load exam details.', { cause: error });
  }
}

export async function toggleExamFavorite(uid: string, examId: number): Promise<boolean | null> {
  try {
    return await db.transaction(async (tx) => {
      const [examRow] = await tx
        .select({ id: exams.id })
        .from(exams)
        .where(and(eq(exams.id, examId), eq(exams.publicationStatus, 'PUBLISHED')))
        .limit(1);

      if (!examRow) {
        return null;
      }

      const deleted = await tx
        .delete(favorites)
        .where(
          and(
            eq(favorites.profileUid, uid),
            eq(favorites.itemType, 'EXAM'),
            eq(favorites.itemId, examId)
          )
        )
        .returning({ id: favorites.id });

      if (deleted.length > 0) {
        return false;
      }

      await tx
        .insert(favorites)
        .values({
          profileUid: uid,
          itemType: 'EXAM',
          itemId: examId,
        })
        .onConflictDoNothing({
          target: [favorites.profileUid, favorites.itemType, favorites.itemId],
        });
      return true;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'toggleExamFavorite', error });
    throw new Error('Unable to update favorite status.', { cause: error });
  }
}

export async function toggleExamBookmark(uid: string, examId: number): Promise<boolean | null> {
  try {
    return await db.transaction(async (tx) => {
      const [examRow] = await tx
        .select({ id: exams.id })
        .from(exams)
        .where(and(eq(exams.id, examId), eq(exams.publicationStatus, 'PUBLISHED')))
        .limit(1);

      if (!examRow) {
        return null;
      }

      const deleted = await tx
        .delete(favorites)
        .where(
          and(
            eq(favorites.profileUid, uid),
            eq(favorites.itemType, 'SAVED_EXAM'),
            eq(favorites.itemId, examId)
          )
        )
        .returning({ id: favorites.id });

      if (deleted.length > 0) {
        return false;
      }

      await tx
        .insert(favorites)
        .values({
          profileUid: uid,
          itemType: 'SAVED_EXAM',
          itemId: examId,
        })
        .onConflictDoNothing({
          target: [favorites.profileUid, favorites.itemType, favorites.itemId],
        });
      return true;
    });
  } catch (error) {
    logger.error('db_error', { operation: 'toggleExamBookmark', error });
    throw new Error('Unable to update bookmark status.', { cause: error });
  }
}

export async function toggleExamMastered(uid: string, examId: number): Promise<boolean | null> {
  try {
    return await db.transaction(async (tx) => {
      const [examRow] = await tx
        .select()
        .from(exams)
        .where(and(eq(exams.id, examId), eq(exams.publicationStatus, 'PUBLISHED')))
        .limit(1);
      if (!examRow) {
        return null;
      }

      const now = new Date();
      const [upserted] = await tx
        .insert(studentProgress)
        .values({
          profileUid: uid,
          subjectId: examRow.subjectId,
          lessonId: null,
          examId,
          masteryPercent: 100,
          studyMinutes: 0,
          status: 'MASTERED',
          lastAccessedAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [studentProgress.profileUid, studentProgress.examId],
          targetWhere: sql`${studentProgress.examId} IS NOT NULL`,
          set: {
            status: sql`CASE WHEN ${studentProgress.status} = 'MASTERED' THEN 'IN_PROGRESS' ELSE 'MASTERED' END`,
            masteryPercent: sql`CASE WHEN ${studentProgress.status} = 'MASTERED' THEN 50 ELSE 100 END`,
            updatedAt: now,
          },
        })
        .returning({ status: studentProgress.status });

      return upserted?.status === 'MASTERED';
    });
  } catch (error) {
    logger.error('db_error', { operation: 'toggleExamMastered', error });
    throw new Error('Unable to update mastery status.', { cause: error });
  }
}
