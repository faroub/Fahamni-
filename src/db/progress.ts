import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { db } from './index.ts';
import { logger } from '../lib/logger.ts';
import {
  courses,
  exams,
  lessons,
  quizAnswers,
  quizAttempts,
  studentProgress,
  subjects,
} from './schema.ts';
import { HydratedUserAccount } from './users.ts';
import {
  ANALYTICS_METRIC_FORMULAS,
  DAILY_GOAL_CONFIG_TAG,
  MANUAL_EXERCISE_TAG_PREFIX,
  STUDY_SESSION_TAG_PREFIX,
  VERIFIED_GRADED_ATTEMPT_TYPES,
  addUtcDays,
  aggregateActivitiesByUtcDate,
  computeAccurateStreaks,
  computeSubjectMasteryAndGrade,
  getAccurateStreaksForUser,
  getAlgerianWeekStartUtc,
  getInclusiveUtcWindowStart,
  getUtcDateKey,
  loadEstimatedAiActivityForUser,
  loadUnifiedStudyActivitiesForUser,
  resolveCanonicalSubject,
  round1,
} from '../services/learningAnalyticsService.ts';

export type AnalyticsTimeframe = 'week' | 'month' | 'term2' | 'year';

const DAY_LABELS = [
  { offset: 0, dow: 6, day: 'Sam', ar: 'السبت' },
  { offset: 1, dow: 0, day: 'Dim', ar: 'الأحد' },
  { offset: 2, dow: 1, day: 'Lun', ar: 'الاثنين' },
  { offset: 3, dow: 2, day: 'Mar', ar: 'الثلاثاء' },
  { offset: 4, dow: 3, day: 'Mer', ar: 'الأربعاء' },
  { offset: 5, dow: 4, day: 'Jeu', ar: 'الخميس' },
  { offset: 6, dow: 5, day: 'Ven', ar: 'الجمعة' },
];

function getTimeframeDays(timeframe: AnalyticsTimeframe): number {
  return timeframe === 'week' ? 7 : timeframe === 'month' ? 30 : timeframe === 'term2' ? 90 : 365;
}

export async function getStudentProgressAnalytics(
  account: HydratedUserAccount,
  timeframe: AnalyticsTimeframe = 'year',
  nowOverride?: Date
) {
  try {
    const now = nowOverride ?? new Date();
    const days = getTimeframeDays(timeframe);
    const startDate = getInclusiveUtcWindowStart(days, now);
    const weekStartUtc = getAlgerianWeekStartUtc(now);
    const weekEndUtc = new Date(addUtcDays(weekStartUtc, 7).getTime() - 1);

    const [
      allSubjects,
      progressRows,
      periodAttempts,
      allTimeAttempts,
      publishedExamRows,
      publishedLessonRows,
    ] = await Promise.all([
      db
        .select({
          id: subjects.id,
          code: subjects.code,
          name: subjects.name,
          arabicName: subjects.arabicName,
          coefficient: subjects.coefficient,
          colorToken: subjects.colorToken,
        })
        .from(subjects),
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
            inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES]),
            gte(quizAttempts.completedAt, startDate),
            lte(quizAttempts.completedAt, now)
          )
        )
        .orderBy(desc(quizAttempts.completedAt)),
      db
        .select({
          id: quizAttempts.id,
          attemptType: quizAttempts.attemptType,
          score: quizAttempts.score,
          maxScore: quizAttempts.maxScore,
        })
        .from(quizAttempts)
        .where(
          and(
            eq(quizAttempts.profileUid, account.uid),
            inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES])
          )
        ),
      db
        .select({ id: exams.id })
        .from(exams)
        .where(eq(exams.publicationStatus, 'PUBLISHED')),
      db
        .select({ id: lessons.id, subjectId: courses.subjectId })
        .from(lessons)
        .innerJoin(courses, eq(lessons.courseId, courses.id))
        .where(and(eq(lessons.isPublished, true), eq(courses.isPublished, true))),
    ]);

    const publishedExamIds = new Set(publishedExamRows.map((e) => e.id));
    const publishedLessonMap = new Map(publishedLessonRows.map((l) => [l.id, l.subjectId]));

    const periodAttemptIds = periodAttempts.map((a) => a.id);

    const [
      allTimeActivities,
      periodAiActivity,
      allTimeAiActivity,
      answerRows,
    ] = await Promise.all([
      loadUnifiedStudyActivitiesForUser(account.uid, {
        untilDate: now,
        subjectList: allSubjects,
      }),
      loadEstimatedAiActivityForUser(account.uid, {
        sinceDate: startDate,
        untilDate: now,
      }),
      loadEstimatedAiActivityForUser(account.uid, { untilDate: now }),
      periodAttemptIds.length > 0
        ? db
            .select()
            .from(quizAnswers)
            .where(inArray(quizAnswers.attemptId, periodAttemptIds))
        : Promise.resolve([]),
    ]);

    const startDateKey = getUtcDateKey(startDate);
    const nowDateKey = getUtcDateKey(now);

    const periodActivities = allTimeActivities.filter(
      (a) => a.activityDateUtc >= startDateKey && a.activityDateUtc <= nowDateKey
    );

    // Goal config for accurate streak calculation
    const goalCfgRow = progressRows.find((p) => p.weakTopicTag === DAILY_GOAL_CONFIG_TAG);
    const goalType: 'TIME' | 'EXERCISES' =
      goalCfgRow?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME';
    const dailyGoalMinutes = Math.max(
      15,
      goalCfgRow?.dailyGoalTargetMinutes ?? account.studentProfile.dailyGoalMinutes ?? 90
    );
    const dailyGoalExercises = Math.max(1, goalCfgRow?.dailyGoalTargetExercises ?? 5);

    const streaks = await getAccurateStreaksForUser(account.uid, {
      goalType,
      targetMinutes: dailyGoalMinutes,
      targetExercises: dailyGoalExercises,
      now,
      preloadedActivities: allTimeActivities,
    });

    // Strict separation of Actual Recorded Study Time vs Estimated AI Interaction Time
    const actualStudyMinutes = periodActivities.reduce((sum, a) => sum + a.durationMinutes, 0);
    const actualStudyHours = round1(actualStudyMinutes / 60);
    const estimatedAiMinutes = periodAiActivity.estimatedMinutes;
    const estimatedAiHours = periodAiActivity.estimatedHours;
    const combinedStudyMinutes = actualStudyMinutes + estimatedAiMinutes;
    const combinedStudyHours = round1(combinedStudyMinutes / 60);

    // Exercise & exam milestones (published content only)
    const totalExercisesSolved = answerRows.length;
    const totalCorrectAnswers = answerRows.filter((a) => a.isCorrect).length;

    const examsMasteredCount = progressRows.filter(
      (p) => p.examId !== null && publishedExamIds.has(p.examId) && p.status === 'MASTERED'
    ).length;
    const examsViewedCount = progressRows.filter(
      (p) => p.examId !== null && publishedExamIds.has(p.examId)
    ).length;

    // Published lessons completed per subject
    const totalPublishedLessonsBySubject = new Map<number, number>();
    for (const l of publishedLessonRows) {
      if (l.subjectId !== null) {
        totalPublishedLessonsBySubject.set(
          l.subjectId,
          (totalPublishedLessonsBySubject.get(l.subjectId) ?? 0) + 1
        );
      }
    }

    const completedLessonIdsBySubject = new Map<number, number>();
    let lessonsCompletedCount = 0;
    for (const p of progressRows) {
      if (
        p.lessonId !== null &&
        publishedLessonMap.has(p.lessonId) &&
        (p.status === 'COMPLETED' || p.status === 'MASTERED')
      ) {
        lessonsCompletedCount += 1;
        const subId = p.subjectId ?? publishedLessonMap.get(p.lessonId) ?? null;
        if (subId !== null) {
          completedLessonIdsBySubject.set(subId, (completedLessonIdsBySubject.get(subId) ?? 0) + 1);
        }
      }
    }

    // Stored weak topic tags per subject (excluding synthetic session/config tags)
    const subjectWeakTags = new Map<number, string>();
    for (const p of progressRows) {
      if (
        p.subjectId !== null &&
        p.weakTopicTag &&
        p.weakTopicTag !== DAILY_GOAL_CONFIG_TAG &&
        !p.weakTopicTag.startsWith(STUDY_SESSION_TAG_PREFIX) &&
        !p.weakTopicTag.startsWith(MANUAL_EXERCISE_TAG_PREFIX)
      ) {
        if (!subjectWeakTags.has(p.subjectId)) {
          subjectWeakTags.set(p.subjectId, p.weakTopicTag);
        }
      }
    }

    // Canonical point-weighted subject mastery, overall accuracy (including TIMED_MOCK),
    // mock exam stats, and coefficient-weighted predicted grade (/20)
    const {
      subjectPerformance: computedSubjects,
      gradeSummary,
      mockExamStats,
    } = computeSubjectMasteryAndGrade({
      subjectsList: allSubjects,
      verifiedAttempts: periodAttempts,
      activities: periodActivities,
      completedLessonIdsBySubject,
      totalPublishedLessonsBySubject,
      subjectWeakTags,
      masteredPublishedExamsCount: examsMasteredCount,
    });

    // Current Algerian week (Saturday 00:00Z -> Friday 23:59Z) activity breakdown
    const weekDateKeys = DAY_LABELS.map((d) => getUtcDateKey(addUtcDays(weekStartUtc, d.offset)));
    const weekStartKey = weekDateKeys[0];
    const weekEndKey = weekDateKeys[weekDateKeys.length - 1];

    const subjectNameById = new Map(allSubjects.map((s) => [s.id, s.name]));
    const weekDayMap = new Map<
      string,
      {
        actualMins: number;
        estimatedAiMins: number;
        scienceMins: number;
        physMins: number;
        otherMins: number;
      }
    >();
    for (const dk of weekDateKeys) {
      weekDayMap.set(dk, {
        actualMins: 0,
        estimatedAiMins: 0,
        scienceMins: 0,
        physMins: 0,
        otherMins: 0,
      });
    }

    let currentWeekActualMinutes = 0;
    for (const act of allTimeActivities) {
      if (act.activityDateUtc < weekStartKey || act.activityDateUtc > weekEndKey) continue;
      const bucket = weekDayMap.get(act.activityDateUtc);
      if (!bucket) continue;
      bucket.actualMins += act.durationMinutes;
      currentWeekActualMinutes += act.durationMinutes;

      const resolvedName =
        (act.subjectId ? subjectNameById.get(act.subjectId) : null) ??
        resolveCanonicalSubject(act.label, allSubjects)?.name ??
        act.label;
      const subj = (resolvedName || '').toLowerCase();
      if (subj.includes('phys') || subj.includes('chim')) {
        bucket.physMins += act.durationMinutes;
      } else if (
        subj.includes('math') ||
        subj.includes('snv') ||
        subj.includes('sci') ||
        subj.includes('algo') ||
        subj.includes('info')
      ) {
        bucket.scienceMins += act.durationMinutes;
      } else {
        bucket.otherMins += act.durationMinutes;
      }
    }

    let currentWeekEstimatedAiMinutes = 0;
    for (const ev of allTimeAiActivity.events) {
      if (ev.dateUtc < weekStartKey || ev.dateUtc > weekEndKey) continue;
      const bucket = weekDayMap.get(ev.dateUtc);
      if (!bucket) continue;
      bucket.estimatedAiMins += ev.estimatedMinutes;
      currentWeekEstimatedAiMinutes += ev.estimatedMinutes;
    }

    const maxDayMins = Math.max(
      30,
      ...Array.from(weekDayMap.values()).map((v) => v.actualMins)
    );

    const weeklyBars = DAY_LABELS.map((d, idx) => {
      const dateKey = weekDateKeys[idx];
      const b = weekDayMap.get(dateKey)!;
      const hours = round1(b.actualMins / 60);
      const heightPct =
        b.actualMins > 0 ? Math.max(14, Math.round((b.actualMins / maxDayMins) * 90)) : 8;
      const denom = Math.max(1, b.actualMins);
      return {
        day: d.day,
        ar: d.ar,
        dateKey,
        totalMinutes: b.actualMins,
        totalHours: hours,
        estimatedAiMinutes: b.estimatedAiMins,
        heightPct,
        mathPct: b.actualMins > 0 ? Math.round((b.scienceMins / denom) * 100) : 100,
        physPct: b.actualMins > 0 ? Math.round((b.physMins / denom) * 100) : 0,
        langPct: b.actualMins > 0 ? Math.round((b.otherMins / denom) * 100) : 0,
      };
    });

    // Include ALL subjects that have recorded activity, plus top remaining curriculum subjects (min 7)
    const activeSubjects = computedSubjects.filter(
      (s) => s.attemptsCount > 0 || s.studyMinutes > 0 || s.completedLessonsCount > 0
    );
    const inactiveSubjects = computedSubjects.filter(
      (s) => !(s.attemptsCount > 0 || s.studyMinutes > 0 || s.completedLessonsCount > 0)
    );
    const displaySubjects = [
      ...activeSubjects,
      ...inactiveSubjects.slice(0, Math.max(0, 7 - activeSubjects.length)),
    ];

    const subjectPerformance = displaySubjects.map((s) => {
      const statusLabel =
        s.masteryPercent === 0 && s.attemptsCount === 0 && s.completedLessonsCount === 0
          ? 'À démarrer'
          : s.masteryPercent >= 80
            ? 'Excellence'
            : s.masteryPercent < 60
              ? 'Priorité IA'
              : 'En cours';

      return {
        subjectId: s.id,
        subjectName: s.name,
        arabicName: s.arabicName,
        coeff: s.coeff,
        attemptsCount: s.attemptsCount,
        studyMinutes: s.studyMinutes,
        masteryPercent: s.masteryPercent,
        gradedAccuracyPercent: s.gradedAccuracyPercent,
        lessonCompletionPercent: s.lessonCompletionPercent,
        estimatedGrade: s.gradeOn20,
        weakPoint:
          s.weakTopic ||
          (s.attemptsCount === 0 && s.completedLessonsCount === 0
            ? 'Aucune session enregistrée'
            : 'Progression régulière'),
        status: statusLabel,
      };
    });

    // Aggregate real weak topics from verified attempts in timeframe
    const weakMap = new Map<string, { topic: string; subject: string; misses: number }>();
    for (const att of periodAttempts) {
      if (Array.isArray(att.weakTopicsJson)) {
        const canonicalSubName =
          resolveCanonicalSubject(att.subjectName, allSubjects)?.name ?? att.subjectName;
        for (const t of att.weakTopicsJson) {
          if (!t) continue;
          const prev = weakMap.get(t);
          if (prev) {
            prev.misses += 1;
          } else {
            weakMap.set(t, { topic: t, subject: canonicalSubName, misses: 1 });
          }
        }
      }
    }
    const weakTopics = Array.from(weakMap.values())
      .sort((a, b) => b.misses - a.misses)
      .slice(0, 6);

    // Time-invariant all-time inline achievements (never revoked by switching UI timeframe,
    // and strictly excluding non-AI welcome greetings!)
    const allTimeEarned = allTimeAttempts.reduce((sum, a) => sum + Math.max(0, a.score), 0);
    const allTimeMax = allTimeAttempts.reduce((sum, a) => sum + Math.max(0, a.maxScore), 0);
    const allTimeAccuracyPercent =
      allTimeMax > 0 ? Math.round((allTimeEarned / allTimeMax) * 100) : 0;
    const allTimeMocksCount = allTimeAttempts.filter((a) => a.attemptType === 'TIMED_MOCK').length;

    const achievements = [
      {
        id: 'first-practice',
        title: 'Premier Exercice Validé',
        description: 'Soumettre votre premier exercice au Centre de Pratique.',
        unlocked: allTimeAttempts.length >= 1,
        progressLabel: `${Math.min(1, allTimeAttempts.length)}/1`,
      },
      {
        id: 'accuracy-ace',
        title: 'Précision ONEC ≥ 80%',
        description: 'Atteindre au moins 80% de précision pondérée sur vos sessions vérifiées.',
        unlocked: allTimeAttempts.length >= 1 && allTimeAccuracyPercent >= 80,
        progressLabel: `${allTimeAccuracyPercent}%`,
      },
      {
        id: 'exam-explorer',
        title: 'Explorateur des Annales',
        description: 'Consulter au moins 3 sujets officiels publiés dans l’archive.',
        unlocked: examsViewedCount >= 3,
        progressLabel: `${Math.min(3, examsViewedCount)}/3`,
      },
      {
        id: 'mock-finisher',
        title: 'Candidat BAC Blanc',
        description: 'Compléter une simulation chronométrée officielle.',
        unlocked: allTimeMocksCount >= 1,
        progressLabel: `${Math.min(1, allTimeMocksCount)}/1`,
      },
      {
        id: 'ai-scholar',
        title: 'Dialogue Pédagogique IA',
        description: 'Réaliser au moins 3 échanges réels avec le Tuteur FAHAMNI AI.',
        unlocked: allTimeAiActivity.exchangeCount >= 3,
        progressLabel: `${Math.min(3, allTimeAiActivity.exchangeCount)}/3`,
      },
    ];

    // Keep unused import clean if needed
    void aggregateActivitiesByUtcDate;
    void computeAccurateStreaks;
    void weekEndUtc;

    return {
      timeframe,
      dateBoundary: {
        timezone: 'UTC' as const,
        timeframeStartUtc: startDateKey,
        timeframeEndUtc: nowDateKey,
        algerianWeekStartUtc: weekStartKey,
        algerianWeekEndUtc: weekEndKey,
      },
      student: {
        fullName: account.fullName,
        educationLevel: account.studentProfile.educationLevel,
        branch: account.studentProfile.branch,
        wilaya: account.studentProfile.wilaya,
        lycee: account.studentProfile.lycee,
        targetGrade: account.studentProfile.targetGrade,
        dailyGoalMinutes,
        studyStreakDays: streaks.currentStreakDays,
        longestStreakDays: streaks.longestStreakDays,
      },
      summary: {
        actualStudyMinutes,
        actualStudyHours,
        estimatedAiMinutes,
        estimatedAiHours,
        combinedStudyMinutes,
        combinedStudyHours,
        // Primary totalStudyMinutes / totalStudyHours strictly report ACTUAL recorded study time
        totalStudyMinutes: actualStudyMinutes,
        totalStudyHours: actualStudyHours,
        currentWeekActualMinutes,
        currentWeekActualHours: round1(currentWeekActualMinutes / 60),
        currentWeekEstimatedAiMinutes,
        studyStreakDays: streaks.currentStreakDays,
        longestStreakDays: streaks.longestStreakDays,
        weeklyActiveDays: streaks.weeklyActiveDays,
        weeklyGoalMetDays: streaks.weeklyGoalMetDays,
        totalAttempts: periodAttempts.length,
        totalExercisesSolved,
        totalCorrectAnswers,
        accuracyPercent: gradeSummary.overallAccuracyPercent,
        mockExamsCompleted: mockExamStats.completedCount,
        mockExamStats,
        examsViewedCount,
        examsMasteredCount,
        lessonsCompletedCount,
        aiExchangesCount: periodAiActivity.exchangeCount,
        predictedGrade: gradeSummary.predictedGrade,
        weightedAverage20: gradeSummary.weightedAverage20,
        masteredExamsBonus: gradeSummary.masteredExamsBonus,
        hasPerformanceData: gradeSummary.hasPerformanceData,
      },
      weeklyBars,
      subjectPerformance,
      weakTopics,
      recentResults: periodAttempts.slice(0, 8).map((a) => ({
        id: a.id,
        subjectName: resolveCanonicalSubject(a.subjectName, allSubjects)?.name ?? a.subjectName,
        attemptType: a.attemptType,
        score: a.score,
        maxScore: a.maxScore,
        accuracyPercent: a.accuracyPercent,
        durationSeconds: a.durationSeconds,
        completedAt: a.completedAt,
      })),
      achievements,
      metricFormulas: ANALYTICS_METRIC_FORMULAS,
    };
  } catch (error) {
    logger.error('db_error', { operation: 'getStudentProgressAnalytics', error });
    throw new Error('Unable to compute progress analytics.', { cause: error });
  }
}
