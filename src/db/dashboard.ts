import { and, asc, count, desc, eq, isNotNull } from 'drizzle-orm';
import { db } from './index.ts';
import {
  aiConversations,
  courses,
  educationLevels,
  exams,
  favorites,
  lessons,
  quizAttempts,
  studentProgress,
  subjects,
} from './schema.ts';
import { HydratedUserAccount } from './users.ts';

export async function getStudentDashboardData(account: HydratedUserAccount) {
  try {
    const uid = account.uid;
    const levelCode = account.studentProfile.educationLevel;

    const [
      [favCountRow],
      [convCountRow],
      [examTotalRow],
      progressRows,
      attemptRows,
      levelRowList,
      subjectRows,
    ] = await Promise.all([
      db.select({ total: count() }).from(favorites).where(eq(favorites.profileUid, uid)),
      db.select({ total: count() }).from(aiConversations).where(eq(aiConversations.profileUid, uid)),
      db
        .select({ total: count() })
        .from(exams)
        .where(eq(exams.publicationStatus, 'PUBLISHED')),
      db
        .select()
        .from(studentProgress)
        .where(eq(studentProgress.profileUid, uid))
        .orderBy(desc(studentProgress.lastAccessedAt)),
      db
        .select()
        .from(quizAttempts)
        .where(eq(quizAttempts.profileUid, uid))
        .orderBy(desc(quizAttempts.completedAt))
        .limit(10),
      db
        .select()
        .from(educationLevels)
        .where(eq(educationLevels.code, levelCode))
        .limit(1),
      db.select().from(subjects).orderBy(desc(subjects.coefficient)).limit(6),
    ]);

    const levelId = levelRowList[0]?.id ?? null;

    // Recommended digital lessons tailored to the student's level
    const courseQuery = levelId
      ? db
          .select({
            course: courses,
            subjectName: subjects.name,
            subjectCoeff: subjects.coefficient,
          })
          .from(courses)
          .leftJoin(subjects, eq(courses.subjectId, subjects.id))
          .where(and(eq(courses.isPublished, true), eq(courses.levelId, levelId)))
          .orderBy(asc(courses.sortOrder))
          .limit(3)
      : db
          .select({
            course: courses,
            subjectName: subjects.name,
            subjectCoeff: subjects.coefficient,
          })
          .from(courses)
          .leftJoin(subjects, eq(courses.subjectId, subjects.id))
          .where(eq(courses.isPublished, true))
          .orderBy(asc(courses.sortOrder))
          .limit(3);

    let recommendedCourses = await courseQuery;
    if (recommendedCourses.length === 0) {
      recommendedCourses = await db
        .select({
          course: courses,
          subjectName: subjects.name,
          subjectCoeff: subjects.coefficient,
        })
        .from(courses)
        .leftJoin(subjects, eq(courses.subjectId, subjects.id))
        .where(eq(courses.isPublished, true))
        .orderBy(asc(courses.sortOrder))
        .limit(3);
    }

    const recommendedLessons = await Promise.all(
      recommendedCourses.map(async (item) => {
        const courseLessons = await db
          .select()
          .from(lessons)
          .where(and(eq(lessons.courseId, item.course.id), eq(lessons.isPublished, true)))
          .orderBy(asc(lessons.sortOrder));

        const completedCount = courseLessons.filter((l) =>
          progressRows.some(
            (p) => p.lessonId === l.id && (p.status === 'COMPLETED' || p.status === 'MASTERED')
          )
        ).length;

        const progressPct =
          courseLessons.length > 0
            ? Math.round((completedCount / courseLessons.length) * 100)
            : 0;

        const nextLesson = courseLessons[completedCount] ?? courseLessons[0] ?? null;

        return {
          courseId: item.course.id,
          slug: item.course.slug,
          title: item.course.title,
          arabicTitle: item.course.arabicTitle,
          description: item.course.description,
          subjectName: item.subjectName ?? 'Programme National',
          coefficient: item.subjectCoeff ?? 4,
          estimatedMinutes: item.course.estimatedMinutes,
          lessonsCount: courseLessons.length,
          completedCount,
          progressPercent: progressPct,
          nextLessonTitle: nextLesson?.title ?? item.course.title,
          sampleFormula:
            Array.isArray(nextLesson?.keyFormulasJson) && nextLesson.keyFormulasJson.length > 0
              ? nextLesson.keyFormulasJson[0]
              : '',
        };
      })
    );

    // Recently viewed exams from student_progress, or latest exams for their level
    const recentExamProg = await db
      .select({
        exam: exams,
        status: studentProgress.status,
        masteryPercent: studentProgress.masteryPercent,
        lastAccessedAt: studentProgress.lastAccessedAt,
        subjectName: subjects.name,
      })
      .from(studentProgress)
      .innerJoin(exams, eq(studentProgress.examId, exams.id))
      .leftJoin(subjects, eq(exams.subjectId, subjects.id))
      .where(and(eq(studentProgress.profileUid, uid), isNotNull(studentProgress.examId)))
      .orderBy(desc(studentProgress.lastAccessedAt))
      .limit(4);

    let recentlyViewedExams = recentExamProg.map((r) => ({
      id: r.exam.id,
      slug: r.exam.slug,
      title: r.exam.title,
      program: r.exam.program,
      year: r.exam.year,
      subjectName: r.subjectName ?? 'Matière',
      status: r.status,
      masteryPercent: r.masteryPercent,
      isHistory: true,
    }));

    if (recentlyViewedExams.length === 0) {
      const suggestedExams = await db
        .select({
          exam: exams,
          subjectName: subjects.name,
        })
        .from(exams)
        .leftJoin(subjects, eq(exams.subjectId, subjects.id))
        .where(and(eq(exams.publicationStatus, 'PUBLISHED'), eq(exams.program, levelCode)))
        .orderBy(desc(exams.year))
        .limit(3);

      recentlyViewedExams = suggestedExams.map((r) => ({
        id: r.exam.id,
        slug: r.exam.slug,
        title: r.exam.title,
        program: r.exam.program,
        year: r.exam.year,
        subjectName: r.subjectName ?? 'Matière',
        status: 'SUGGESTED',
        masteryPercent: 0,
        isHistory: false,
      }));
    }

    const totalStudyMinutes = progressRows.reduce((sum, p) => sum + (p.studyMinutes || 0), 0);
    const examsMasteredCount = progressRows.filter(
      (p) => p.examId !== null && p.status === 'MASTERED'
    ).length;
    const examsViewedCount = progressRows.filter((p) => p.examId !== null).length;
    const avgAccuracy =
      attemptRows.length > 0
        ? Math.round(
            attemptRows.reduce((acc, a) => acc + a.accuracyPercent, 0) / attemptRows.length
          )
        : 0;

    // Subject mastery rows
    const subjectMastery = subjectRows.map((subj) => {
      const related = progressRows.filter((p) => p.subjectId === subj.id);
      const pct =
        related.length > 0
          ? Math.round(related.reduce((s, r) => s + r.masteryPercent, 0) / related.length)
          : 0;
      return {
        subjectId: subj.id,
        name: subj.name,
        arabicName: subj.arabicName,
        coefficient: subj.coefficient,
        masteryPercent: pct,
        colorToken: subj.colorToken,
      };
    });

    // Upcoming national/university exam schedule tailored to level
    const upcomingExams =
      levelCode === 'BEM'
        ? [
            { title: 'BEM Blanc Régional (4AM)', dateLabel: 'Mai 2026', daysLeft: 42, badge: 'BEM' },
            { title: 'Session Officielle BEM (ONEC)', dateLabel: 'Juin 2026', daysLeft: 76, badge: 'ONEC' },
          ]
        : levelCode === 'UNIVERSITY'
          ? [
              { title: 'Contrôles Continus & TP S1', dateLabel: 'Décembre 2026', daysLeft: 18, badge: 'LMD S1' },
              { title: 'Examens Finaux Semestre 1', dateLabel: 'Janvier 2027', daysLeft: 45, badge: 'LMD' },
            ]
          : [
              { title: 'BAC Blanc National (Wilaya)', dateLabel: 'Mai 2026', daysLeft: 48, badge: '3AS' },
              { title: 'Baccalauréat Officiel (ONEC)', dateLabel: 'Juin 2026', daysLeft: 84, badge: 'ONEC' },
            ];

    return {
      stats: {
        studyStreakDays: account.studentProfile.studyStreakDays,
        dailyGoalMinutes: account.studentProfile.dailyGoalMinutes,
        studyMinutesLogged: totalStudyMinutes,
        examsPublishedTotal: Number(examTotalRow?.total ?? 0),
        examsViewedCount,
        examsMasteredCount,
        favoritesCount: Number(favCountRow?.total ?? 0),
        aiConversationsCount: Number(convCountRow?.total ?? 0),
        quizAttemptsCount: attemptRows.length,
        avgAccuracyPercent: avgAccuracy,
      },
      recommendedLessons,
      recentlyViewedExams,
      subjectMastery,
      upcomingExams,
    };
  } catch (error) {
    console.error('Database error in getStudentDashboardData:', error);
    throw new Error('Unable to load student dashboard metrics.', { cause: error });
  }
}
