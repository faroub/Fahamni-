import { createD1Db, authenticateRequest, jsonResponse, errorResponse , authenticateRequestWithDb} from '../_shared.ts';
import {
  educationLevels,
  academicYears,
  branches,
  subjects,
  universities,
  faculties,
  departments,
} from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const [levels, years, branchList, subjectList, uniList, facultyList, deptList] =
      await Promise.all([
        db.select().from(educationLevels).orderBy(educationLevels.sortOrder),
        db.select().from(academicYears).orderBy(academicYears.sortOrder),
        db.select().from(branches).orderBy(branches.code),
        db.select().from(subjects).orderBy(subjects.code),
        db.select().from(universities).orderBy(universities.code),
        db.select().from(faculties).orderBy(faculties.code),
        db.select().from(departments).orderBy(departments.code),
      ]);

    return jsonResponse({
      educationLevels: levels,
      academicYears: years,
      branches: branchList,
      subjects: subjectList,
      universities: uniList,
      faculties: facultyList,
      departments: deptList,
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
