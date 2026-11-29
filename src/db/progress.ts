import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { db } from './index.ts';
import {
  aiConversations,
  aiMessages,
  quizAnswers,
  quizAttempts,
  studentProgress,
  subjects,
} from './schema.ts';
import { HydratedUserAccount } from './users.ts';

export type AnalyticsTimeframe = 'week' | 'month' | 'term2' | 'year';

const DAY_LABELS = [
  { dow: 6, day: 'Sam', ar: 'السبت' },
  { dow: 0, day: 'Dim', ar: 'الأحد' },
  { dow: 1, day: 'Lun', ar: 'الاثنين' },
  { dow: 2, day: 'Mar', ar: 'الثلاثاء' },
  { dow: 3, day: 'Mer', ar: 'الأربعاء' },
  { dow: 4, day: 'Jeu', ar: 'الخميس' },
  { dow: 5, day: 'Ven', ar: 'الجمعة' },
];

function getTimeframeStartDate(timeframe: AnalyticsTimeframe): Date {
  const now = new Date();
  const days =
    timeframe === 'week' ? 7 : timeframe === 'month' ? 30 : timeframe === 'term2' ? 90 : 365;
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function getStudentProgressAnalytics(
  account: HydratedUserAccount,
  timeframe: AnalyticsTimeframe = 'year'
) {
  try {
    const startDate = getTimeframeStartDate(timeframe);

    const [
      allSubjects,
      progressRows,
      attemptsRows,
      aiConvRows,
    ] = await Promise.all([
      db.select().from(subjects),
      db
        .select()
        .from(studentProgress)
        .where(eq(studentProgress.profileUid, account.uid)),
      db
        .select()
        .from(quizAttempts)
        .where(
          and(
            eq(quizAttempts.profileUid, account.uid),
            gte(quizAttempts.completedAt, startDate)
          )
        )
        .orderBy(desc(quizAttempts.completedAt)),
      db
        .select({ id: aiConversations.id })
        .from(aiConversations)
        .where(eq(aiConversations.profileUid, account.uid)),
    ]);

    const attemptIds = attemptsRows.map((a) => a.id);
    const convIds = aiConvRows.map((c) => c.id);

    const [answerRows, aiMsgRows] = await Promise.all([
      attemptIds.length > 0
        ? db
            .select()
            .from(quizAnswers)
            .where(inArray(quizAnswers.attemptId, attemptIds))
        : Promise.resolve([]),
      convIds.length > 0
        ? db
            .select({ createdAt: aiMessages.createdAt, role: aiMessages.role })
            .from(aiMessages)
            .where(
              and(
                inArray(aiMessages.conversationId, convIds),
                eq(aiMessages.role, 'assistant'),
                gte(aiMessages.createdAt, startDate)
              )
            )
        : Promise.resolve([]),
    ]);

    // Total study minutes across progress records + quiz attempts + AI tutor interactions (~4 min/exchange)
    const progressMinutes = progressRows
      .filter((p) => p.lastAccessedAt >= startDate)
      .reduce((sum, p) => sum + p.studyMinutes, 0);
    const quizMinutes = Math.round(
      attemptsRows.reduce((sum, a) => sum + a.durationSeconds, 0) / 60
    );
    const aiTutorMinutes = aiMsgRows.length * 4;
    const totalStudyMinutes = progressMinutes + quizMinutes + aiTutorMinutes;
    const totalStudyHours = Number((totalStudyMinutes / 60).toFixed(1));

    // Exercise & mock exam statistics
    const totalExercisesSolved = answerRows.length;
    const totalCorrectAnswers = answerRows.filter((a) => a.isCorrect).length;
    const mockAttempts = attemptsRows.filter((a) => a.attemptType === 'TIMED_MOCK');

    const avgAttemptAccuracy =
      attemptsRows.length > 0
        ? Math.round(
            attemptsRows.reduce((sum, a) => sum + a.accuracyPercent, 0) / attemptsRows.length
          )
        : 0;
    const accuracyPercent =
      totalExercisesSolved > 0
        ? Math.round((totalCorrectAnswers / totalExercisesSolved) * 100)
        : avgAttemptAccuracy;

    const examsMasteredCount = progressRows.filter(
      (p) => p.examId !== null && p.status === 'MASTERED'
    ).length;
    const examsViewedCount = progressRows.filter((p) => p.examId !== null).length;
    const lessonsCompletedCount = progressRows.filter(
      (p) => p.lessonId !== null && (p.status === 'COMPLETED' || p.status === 'MASTERED')
    ).length;

    // Predicted Grade (/20) computed from real performance if attempts exist, else baseline
    const hasPerformanceData = attemptsRows.length > 0 || examsMasteredCount > 0;
    const predictedGrade = hasPerformanceData
      ? Number(
          Math.min(
            19.75,
            Math.max(8.5, (accuracyPercent / 100) * 18.5 + Math.min(1.5, examsMasteredCount * 0.35))
          ).toFixed(2)
        )
      : Number(Math.max(10, account.studentProfile.targetGrade - 1.5).toFixed(2));

    // Weekly activity distribution across Algerian week (Sam -> Ven)
    const dayTotals = new Map<number, { totalMins: number; scienceMins: number; physMins: number; otherMins: number }>();
    for (const d of DAY_LABELS) {
      dayTotals.set(d.dow, { totalMins: 0, scienceMins: 0, physMins: 0, otherMins: 0 });
    }

    for (const att of attemptsRows) {
      const dow = new Date(att.completedAt).getDay();
      const bucket = dayTotals.get(dow);
      if (!bucket) continue;
      const mins = Math.max(3, Math.round(att.durationSeconds / 60));
      bucket.totalMins += mins;
      const subj = att.subjectName.toLowerCase();
      if (subj.includes('phys') || subj.includes('chim')) {
        bucket.physMins += mins;
      } else if (subj.includes('math') || subj.includes('snv') || subj.includes('sci') || subj.includes('algo') || subj.includes('anal')) {
        bucket.scienceMins += mins;
      } else {
        bucket.otherMins += mins;
      }
    }

    for (const m of aiMsgRows) {
      const dow = new Date(m.createdAt).getDay();
      const bucket = dayTotals.get(dow);
      if (bucket) {
        bucket.totalMins += 4;
        bucket.scienceMins += 4;
      }
    }

    const maxDayMins = Math.max(
      30,
      ...Array.from(dayTotals.values()).map((v) => v.totalMins)
    );

    const weeklyBars = DAY_LABELS.map((d) => {
      const b = dayTotals.get(d.dow)!;
      const hours = Number((b.totalMins / 60).toFixed(1));
      const heightPct = b.totalMins > 0 ? Math.max(14, Math.round((b.totalMins / maxDayMins) * 90)) : 8;
      const denom = Math.max(1, b.totalMins);
      return {
        day: d.day,
        ar: d.ar,
        totalMinutes: b.totalMins,
        totalHours: hours,
        heightPct,
        mathPct: b.totalMins > 0 ? Math.round((b.scienceMins / denom) * 100) : 100,
        physPct: b.totalMins > 0 ? Math.round((b.physMins / denom) * 100) : 0,
        langPct: b.totalMins > 0 ? Math.round((b.otherMins / denom) * 100) : 0,
      };
    });

    // Subject Performance Matrix from real DB subjects + attempts + progress
    const subjectPerformance = allSubjects.slice(0, 7).map((sub) => {
      const subAttempts = attemptsRows.filter(
        (a) => a.subjectName.toLowerCase() === sub.name.toLowerCase()
      );
      const subProgress = progressRows.filter((p) => p.subjectId === sub.id);

      const attemptAcc =
        subAttempts.length > 0
          ? Math.round(
              subAttempts.reduce((s, a) => s + a.accuracyPercent, 0) / subAttempts.length
            )
          : null;
      const progMastery =
        subProgress.length > 0
          ? Math.round(
              subProgress.reduce((s, p) => s + p.masteryPercent, 0) / subProgress.length
            )
          : null;

      const masteryPercent = attemptAcc ?? progMastery ?? 0;
      const estimatedGrade =
        masteryPercent > 0 ? Number(((masteryPercent / 100) * 20).toFixed(1)) : 0;

      const weakTag =
        subAttempts.find((a) => Array.isArray(a.weakTopicsJson) && a.weakTopicsJson.length > 0)
          ?.weakTopicsJson[0] ||
        subProgress.find((p) => p.weakTopicTag)?.weakTopicTag ||
        (masteryPercent === 0 ? 'Aucune session enregistrée' : 'Progression régulière');

      const status =
        masteryPercent === 0
          ? 'À démarrer'
          : masteryPercent >= 80
            ? 'Excellence'
            : masteryPercent < 60
              ? 'Priorité IA'
              : 'En cours';

      return {
        subjectId: sub.id,
        subjectName: sub.name,
        arabicName: sub.arabicName,
        coeff: sub.coefficient,
        attemptsCount: subAttempts.length,
        masteryPercent,
        estimatedGrade,
        weakPoint: weakTag,
        status,
      };
    });

    // Aggregate real weak topics
    const weakMap = new Map<string, { topic: string; subject: string; misses: number }>();
    for (const att of attemptsRows) {
      if (Array.isArray(att.weakTopicsJson)) {
        for (const t of att.weakTopicsJson) {
          if (!t) continue;
          const prev = weakMap.get(t);
          if (prev) {
            prev.misses += 1;
          } else {
            weakMap.set(t, { topic: t, subject: att.subjectName, misses: 1 });
          }
        }
      }
    }
    const weakTopics = Array.from(weakMap.values())
      .sort((a, b) => b.misses - a.misses)
      .slice(0, 6);

    // Achievements computed from real user DB milestones
    const achievements = [
      {
        id: 'first-practice',
        title: 'Premier Exercice Validé',
        description: 'Soumettre votre premier exercice au Centre de Pratique.',
        unlocked: attemptsRows.length >= 1,
        progressLabel: `${Math.min(1, attemptsRows.length)}/1`,
      },
      {
        id: 'accuracy-ace',
        title: 'Précision ONEC ≥ 80%',
        description: 'Atteindre au moins 80% de précision sur vos sessions.',
        unlocked: attemptsRows.length >= 1 && accuracyPercent >= 80,
        progressLabel: `${accuracyPercent}%`,
      },
      {
        id: 'exam-explorer',
        title: 'Explorateur des Annales',
        description: 'Consulter au moins 3 sujets officiels dans l’archive.',
        unlocked: examsViewedCount >= 3,
        progressLabel: `${Math.min(3, examsViewedCount)}/3`,
      },
      {
        id: 'mock-finisher',
        title: 'Candidat BAC Blanc',
        description: 'Compléter une simulation chronométrée officielle.',
        unlocked: mockAttempts.length >= 1,
        progressLabel: `${Math.min(1, mockAttempts.length)}/1`,
      },
      {
        id: 'ai-scholar',
        title: 'Dialogue Pédagogique IA',
        description: 'Réaliser au moins 3 échanges avec le Tuteur Gemini FAHAMNI.',
        unlocked: aiMsgRows.length >= 3,
        progressLabel: `${Math.min(3, aiMsgRows.length)}/3`,
      },
    ];

    return {
      timeframe,
      student: {
        fullName: account.fullName,
        educationLevel: account.studentProfile.educationLevel,
        branch: account.studentProfile.branch,
        wilaya: account.studentProfile.wilaya,
        lycee: account.studentProfile.lycee,
        targetGrade: account.studentProfile.targetGrade,
        dailyGoalMinutes: account.studentProfile.dailyGoalMinutes,
        studyStreakDays: account.studentProfile.studyStreakDays,
      },
      summary: {
        totalStudyMinutes,
        totalStudyHours,
        studyStreakDays: account.studentProfile.studyStreakDays,
        totalAttempts: attemptsRows.length,
        totalExercisesSolved,
        totalCorrectAnswers,
        accuracyPercent,
        mockExamsCompleted: mockAttempts.length,
        examsViewedCount,
        examsMasteredCount,
        lessonsCompletedCount,
        aiExchangesCount: aiMsgRows.length,
        predictedGrade,
        hasPerformanceData,
      },
      weeklyBars,
      subjectPerformance,
      weakTopics,
      recentResults: attemptsRows.slice(0, 8).map((a) => ({
        id: a.id,
        subjectName: a.subjectName,
        attemptType: a.attemptType,
        score: a.score,
        maxScore: a.maxScore,
        accuracyPercent: a.accuracyPercent,
        durationSeconds: a.durationSeconds,
        completedAt: a.completedAt,
      })),
      achievements,
    };
  } catch (error) {
    console.error('Database error in getStudentProgressAnalytics:', error);
    throw new Error('Unable to compute progress analytics.', { cause: error });
  }
}
