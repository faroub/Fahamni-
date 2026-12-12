import 'dotenv/config';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { setupIsolatedQaDatabase } from '../scripts/qa-db-setup.ts';
import { db } from '../src/db/index.ts';
import {
  aiConversations,
  aiMessages,
  courses,
  dailyGoalMilestones,
  dailyGoalSchedules,
  dailyStudyTasks,
  exams,
  exercises,
  learningActivityEvents,
  lessons,
  notifications,
  profiles,
  quizAnswers,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
} from '../src/db/schema.ts';
import {
  type HydratedUserAccount,
  updateStudentProfileData,
} from '../src/db/users.ts';
import {
  createMockExamSession,
  gradeAndPersistExerciseAnswer,
  recordMockExamAttempt,
  upsertMockExamSessionGrade,
} from '../src/db/practice.ts';
import { updateLearningGoals, updateLessonProgress } from '../src/db/learning.ts';
import { getExamDetailAndTrackView, toggleExamMastered } from '../src/db/exams.ts';
import { getStudentProgressAnalytics } from '../src/db/progress.ts';
import {
  getDailyStudyGoalSnapshot,
  getDailyStudyGoalTrends,
  getStudentDashboardData,
} from '../src/db/dashboard.ts';
import { getStudentAchievements } from '../src/db/achievements.ts';
import {
  getGlobalLearningStreaksLeaderboard,
  getWeeklyTopStudentsLeaderboard,
} from '../src/db/leaderboard.ts';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import express from 'express';
import {
  createDailyStudyTask,
  deleteDailyStudyTask,
  MAX_DAILY_TASKS_PER_USER_PER_DAY,
  MAX_MANUAL_STUDY_MINUTES_PER_DAY,
  MAX_TASK_CREDITED_MINUTES,
  persistStudyGoalProgress,
  saveDailyStudyGoalConfig,
  toggleDailyStudyTask,
  updateDailyStudyTask,
} from '../src/services/studyGoalService.ts';
import {
  computeOpaqueRecipientTag,
  createStudyGoalSseHub,
  type PgListenClientLike,
} from '../src/services/studyGoalPubSub.ts';
import { requireAuth } from '../src/middleware/auth.ts';
import { registerStudentDashboardAndExamRoutes } from '../src/routes/studentWorkspaceRoutes.ts';
import { AssessmentError } from '../src/services/gradingValidation.ts';
import {
  ANALYTICS_METRIC_FORMULAS,
  addUtcDays,
  computeAccurateStreaks,
  computeSubjectMasteryAndGrade,
  getUtcDateKey,
  recordLearningActivityEventInTx,
  resolveCanonicalSubject,
} from '../src/services/learningAnalyticsService.ts';

const createdUids: string[] = [];
const createdExerciseIds: number[] = [];
const createdExamIds: number[] = [];
const createdCourseIds: number[] = [];

async function createEphemeralStudent(
  tag: string,
  overrides?: {
    dailyGoalMinutes?: number;
    studyStreakDays?: number;
    targetGrade?: number;
  }
): Promise<HydratedUserAccount> {
  const uid = `test-analytics-${tag}-${crypto.randomUUID().slice(0, 8)}`;
  const email = `${uid}@example.test`;
  const fullName = `Student ${tag.toUpperCase()}`;

  await db.insert(profiles).values({
    uid,
    email,
    fullName,
    arabicName: 'تلميذ تجريبي',
    role: 'STUDENT',
    preferredLang: 'fr',
    isActive: true,
  });

  const [insertedStudent] = await db
    .insert(studentProfiles)
    .values({
      profileUid: uid,
      educationLevel: 'BAC',
      academicYear: '3AS',
      branch: 'Sciences Expérimentales',
      wilaya: '16 — Alger Centre',
      lycee: 'Lycée Test Analytiques',
      dailyGoalMinutes: overrides?.dailyGoalMinutes ?? 60,
      studyStreakDays: overrides?.studyStreakDays ?? 0,
      targetGrade: overrides?.targetGrade ?? 16.5,
      onboardingCompleted: true,
    })
    .returning({ id: studentProfiles.id });

  createdUids.push(uid);

  return {
    uid,
    email,
    fullName,
    arabicName: 'تلميذ تجريبي',
    avatarUrl: null,
    role: 'STUDENT',
    preferredLang: 'fr',
    isActive: true,
    tokensRevokedAt: null,
    studentProfile: {
      id: insertedStudent.id,
      educationLevel: 'BAC',
      academicYear: '3AS',
      branch: 'Sciences Expérimentales',
      wilaya: '16 — Alger Centre',
      lycee: 'Lycée Test Analytiques',
      examCenter: 'Centre ONEC Test',
      matricule: '',
      phone: '',
      dailyGoalMinutes: overrides?.dailyGoalMinutes ?? 60,
      studyStreakDays: overrides?.studyStreakDays ?? 0,
      targetGrade: overrides?.targetGrade ?? 16.5,
      preferredDialect: 'mixte',
      pedagogicStyle: 'rigorous',
      autoOcrBareme: true,
      darkFormulaMode: false,
      notifications: {
        onecDates: true,
        weeklyAnalytics: true,
        ebbinghausReminders: true,
        wilayaRankings: false,
      },
      creditsDzd: 1250,
      planTier: 'FREE',
      onboardingCompleted: true,
    },
  };
}

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<string>) {
  try {
    const detail = await fn();
    passed += 1;
    console.log(`PASS | ${name}\n     -> ${detail}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL | ${name}`);
    console.error(err);
  }
}

async function cleanup() {
  if (createdUids.length > 0) {
    await db.delete(profiles).where(inArray(profiles.uid, createdUids));
  }
  if (createdExerciseIds.length > 0) {
    await db.delete(exercises).where(inArray(exercises.id, createdExerciseIds));
  }
  if (createdExamIds.length > 0) {
    await db.delete(exams).where(inArray(exams.id, createdExamIds));
  }
  if (createdCourseIds.length > 0) {
    await db.delete(courses).where(inArray(courses.id, createdCourseIds));
  }
}

async function main() {
  await setupIsolatedQaDatabase();
  console.log('=== TASK 08: Learning Analytics Audit & Regression Suite ===\n');

  try {
    const allSubjects = await db.select().from(subjects);
    assert.ok(allSubjects.length >= 2, 'Seeded subjects must exist');
    const mathSubject =
      resolveCanonicalSubject('Mathématiques', allSubjects) ?? allSubjects[0];
    const physSubject =
      resolveCanonicalSubject('Physique-Chimie', allSubjects) ??
      allSubjects.find((s) => s.id !== mathSubject.id) ??
      allSubjects[0];

    // Create dedicated published exercise, course/lesson, and published/draft exams for tests
    const [testExercise] = await db
      .insert(exercises)
      .values({
        subjectId: mathSubject.id,
        exerciseType: 'MCQ',
        difficulty: 'Medium',
        sourceTag: 'BAC-TEST-PROBA',
        promptText: 'Calculer P(A ∩ B) pour deux événements indépendants.',
        optionsJson: [
          { label: 'A', text: 'P(A) × P(B)' },
          { label: 'B', text: 'P(A) + P(B)' },
        ],
        correctAnswer: 'A',
        points: 4,
        isPublished: true,
      })
      .returning();
    createdExerciseIds.push(testExercise.id);

    const [testCourse] = await db
      .insert(courses)
      .values({
        slug: `test-analytics-course-${crypto.randomUUID().slice(0, 8)}`,
        subjectId: mathSubject.id,
        title: 'Cours Analytiques Test',
        arabicTitle: 'درس تجريبي',
        estimatedMinutes: 20,
        isPublished: true,
      })
      .returning();
    createdCourseIds.push(testCourse.id);

    const [testLesson] = await db
      .insert(lessons)
      .values({
        courseId: testCourse.id,
        title: 'Leçon Probabilités Conditionnelles',
        arabicTitle: 'الاحتمالات الشرطية',
        estimatedMinutes: 15,
        isPublished: true,
      })
      .returning();

    const [publishedExam] = await db
      .insert(exams)
      .values({
        slug: `test-pub-exam-${crypto.randomUUID().slice(0, 8)}`,
        title: 'Sujet BAC Mathématiques Test Publié',
        program: 'BAC',
        year: 2024,
        subjectId: mathSubject.id,
        verificationStatus: 'VERIFIED',
        publicationStatus: 'PUBLISHED',
      })
      .returning();
    createdExamIds.push(publishedExam.id);

    const [draftExam] = await db
      .insert(exams)
      .values({
        slug: `test-draft-exam-${crypto.randomUUID().slice(0, 8)}`,
        title: 'Sujet BAC Brouillon Non Publié',
        program: 'BAC',
        year: 2025,
        subjectId: mathSubject.id,
        publicationStatus: 'DRAFT',
      })
      .returning();
    createdExamIds.push(draftExam.id);

    // ------------------------------------------------------------------------
    // TEST 1: Zero Duplicate Study Minutes Across All 4 Surfaces + Lesson Revisit & Task Toggle
    // ------------------------------------------------------------------------
    await runTest(
      '1. Zero double-counting across progress/dashboard/achievements/leaderboard + lesson revisits & task uncheck',
      async () => {
        const student = await createEphemeralStudent('dedup', { dailyGoalMinutes: 120 });

        // a) 1 graded MCQ exercise (600s = 10 min) -> writes quiz_attempts + subject student_progress + ledger
        await gradeAndPersistExerciseAnswer({
          uid: student.uid,
          exerciseId: testExercise.id,
          submittedAnswer: 'A',
          timeSpentSeconds: 600,
          idempotencyKey: `dedup-ex-${crypto.randomUUID()}`,
        });

        // b) 1 completed lesson (15 min), then RE-SAVED as COMPLETED twice -> must add 0 extra minutes!
        await updateLessonProgress({
          uid: student.uid,
          lessonId: testLesson.id,
          status: 'COMPLETED',
          studyMinutesDelta: 15,
        });
        await updateLessonProgress({
          uid: student.uid,
          lessonId: testLesson.id,
          status: 'COMPLETED',
          studyMinutesDelta: 15,
        });

        // c) 1 daily study task (20 min): check -> uncheck -> re-check -> must count 20m ONCE!
        const { task } = await createDailyStudyTask({
          uid: student.uid,
          title: 'Fiche révision intégrales',
          category: 'STUDY_SESSION',
          estimatedMinutes: 20,
        });
        await toggleDailyStudyTask({ uid: student.uid, taskId: task.id, isCompleted: true });
        await toggleDailyStudyTask({ uid: student.uid, taskId: task.id, isCompleted: false });
        const afterUncheckSnap = await getDailyStudyGoalSnapshot(student.uid);
        assert.equal(
          afterUncheckSnap.loggedMinutesToday,
          25,
          'Unchecking task must remove its 20 min immediately (10 ex + 15 lesson = 25)'
        );
        await toggleDailyStudyTask({ uid: student.uid, taskId: task.id, isCompleted: true });

        // d) Viewing & mastering a published exam must NOT fabricate passive 10m/25m study time
        await getExamDetailAndTrackView(student.uid, String(publishedExam.id));
        await toggleExamMastered(student.uid, publishedExam.id);

        // Expected exact total = 10 (exercise) + 15 (lesson) + 20 (task) = 45 minutes
        const expectedMinutes = 45;

        const [progress, dashboard, snapshot, achievements, leaderboard] = await Promise.all([
          getStudentProgressAnalytics(student, 'year'),
          getStudentDashboardData(student),
          getDailyStudyGoalSnapshot(student.uid),
          getStudentAchievements(student.uid),
          getWeeklyTopStudentsLeaderboard({ uid: student.uid }),
        ]);

        assert.equal(
          progress.summary.actualStudyMinutes,
          expectedMinutes,
          `progress.actualStudyMinutes must be exact ${expectedMinutes} (no 2x subject row double-counting)`
        );
        assert.equal(
          progress.summary.totalStudyMinutes,
          expectedMinutes,
          `progress.totalStudyMinutes must equal actualStudyMinutes (${expectedMinutes})`
        );
        assert.equal(
          dashboard.stats.totalStudyMinutesAllTime,
          expectedMinutes,
          `dashboard.totalStudyMinutesAllTime must be exact ${expectedMinutes}`
        );
        assert.equal(
          snapshot.loggedMinutesToday,
          expectedMinutes,
          `snapshot.loggedMinutesToday must be exact ${expectedMinutes}`
        );
        assert.equal(
          achievements.summary.totalMinutesLogged,
          expectedMinutes,
          `achievements.totalMinutesLogged must be exact ${expectedMinutes}`
        );
        const lbSelf =
          leaderboard.currentUserEntry ??
          leaderboard.topEntries.find((e) => e.isCurrentUser) ??
          null;
        assert.ok(lbSelf, 'Student must appear in leaderboard');
        assert.equal(
          lbSelf.weeklyStudyMinutes,
          expectedMinutes,
          `leaderboard.weeklyStudyMinutes must be exact ${expectedMinutes}`
        );

        return `All 5 surfaces agree on exact ${expectedMinutes} min (10 ex + 15 lesson + 20 task; 0 duplicate, 0 passive exam view inflation)`;
      }
    );

    // ------------------------------------------------------------------------
    // TEST 2: Actual Recorded Time Strictly Separated from Estimated AI Time + Welcome Greeting Exclusion
    // ------------------------------------------------------------------------
    await runTest(
      '2. Actual study time separated from estimated AI time; empty AI welcome greetings excluded',
      async () => {
        const student = await createEphemeralStudent('ai-sep');

        // Insert 4 empty AI conversations with welcome greetings (isAiGenerated: false)
        const convIds: number[] = [];
        for (let i = 0; i < 4; i++) {
          const [conv] = await db
            .insert(aiConversations)
            .values({
              profileUid: student.uid,
              title: `Empty Chat ${i + 1}`,
              subjectName: mathSubject.name,
              messageCount: 1,
            })
            .returning();
          convIds.push(conv.id);
          await db.insert(aiMessages).values({
            conversationId: conv.id,
            role: 'assistant',
            content: 'Bienvenue sur Fahamni ! Comment puis-je vous aider ?',
            isAiGenerated: false,
          });
        }

        const beforeRealAi = await getStudentProgressAnalytics(student, 'year');
        assert.equal(
          beforeRealAi.summary.aiExchangesCount,
          0,
          'Welcome greetings (isAiGenerated=false) must NEVER count as AI exchanges'
        );
        assert.equal(
          beforeRealAi.summary.estimatedAiMinutes,
          0,
          'Welcome greetings must contribute 0 estimated AI minutes'
        );
        const aiScholarBefore = beforeRealAi.achievements.find((a) => a.id === 'ai-scholar');
        assert.equal(
          aiScholarBefore?.unlocked,
          false,
          'ai-scholar badge must remain locked after creating 4 empty chats'
        );

        // Now add 3 genuine AI responses (isAiGenerated: true) + 1 real 25-min study session
        for (let i = 0; i < 3; i++) {
          await db.insert(aiMessages).values({
            conversationId: convIds[0],
            role: 'assistant',
            content: `Explication détaillée étape ${i + 1}`,
            isAiGenerated: true,
          });
        }
        await persistStudyGoalProgress({
          uid: student.uid,
          activityType: 'STUDY_SESSION',
          durationMinutes: 25,
          label: 'Révision Fonctions Exponentielles',
        });

        const afterRealAi = await getStudentProgressAnalytics(student, 'year');
        assert.equal(afterRealAi.summary.actualStudyMinutes, 25);
        assert.equal(afterRealAi.summary.aiExchangesCount, 3);
        assert.equal(afterRealAi.summary.estimatedAiMinutes, 12); // 3 * 4 min
        assert.equal(afterRealAi.summary.combinedStudyMinutes, 37); // 25 + 12
        const aiScholarAfter = afterRealAi.achievements.find((a) => a.id === 'ai-scholar');
        assert.equal(aiScholarAfter?.unlocked, true, 'ai-scholar unlocks after 3 genuine AI turns');

        return 'actualStudyMinutes=25 strictly separated from estimatedAiMinutes=12 (3 real turns); 4 welcome greetings excluded';
      }
    );

    // ------------------------------------------------------------------------
    // TEST 3: Deterministic UTC Boundaries, Weekly Bar Scope & Local-Clock Habit Badges
    // ------------------------------------------------------------------------
    await runTest(
      '3. UTC midnight boundaries, current-week Algerian weeklyBars isolation & local-clock badges',
      async () => {
        const student = await createEphemeralStudent('tz-utc', { dailyGoalMinutes: 60 });
        // Anchor "now" to Wednesday 2026-05-13T12:00:00Z (Algerian week: Sat May 9 -> Fri May 15)
        const nowAnchor = new Date('2026-05-13T12:00:00.000Z');

        // Insert timestamped ledger events across:
        // - 2026-04-01T10:00:00Z (42 days ago -> in 'year', OUTSIDE current Algerian week!) = 50 min
        // - 2026-05-09T04:30:00Z (Saturday 05:30 Africa/Algiers UTC+1 -> Early Bird + Weekend Warrior!) = 20 min
        // - 2026-05-11T23:55:00Z (Monday UTC, 23:55Z) = 15 min
        // - 2026-05-12T00:05:00Z (Tuesday UTC, 00:05Z -> 01:05 local -> Night Owl!) = 25 min
        await db.transaction(async (tx) => {
          await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'tz-old-1',
            durationMinutes: 50,
            label: 'Old April Session',
            idempotencyKey: 'tz:old-1',
            occurredAt: new Date('2026-04-01T10:00:00.000Z'),
          });
          await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'tz-sat-early',
            durationMinutes: 20,
            label: 'Saturday Morning Drill',
            idempotencyKey: 'tz:sat-early',
            occurredAt: new Date('2026-05-09T04:30:00.000Z'),
          });
          await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'tz-mon-late',
            durationMinutes: 15,
            label: 'Monday 23:55Z',
            idempotencyKey: 'tz:mon-late',
            occurredAt: new Date('2026-05-11T23:55:00.000Z'),
          });
          await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'tz-tue-early',
            durationMinutes: 25,
            label: 'Tuesday 00:05Z',
            idempotencyKey: 'tz:tue-early',
            occurredAt: new Date('2026-05-12T00:05:00.000Z'),
          });
        });

        const yearAnalytics = await getStudentProgressAnalytics(student, 'year', nowAnchor);
        assert.equal(
          yearAnalytics.summary.actualStudyMinutes,
          110,
          'Year timeframe includes all 4 events (50+20+15+25=110)'
        );
        // Weekly bars MUST strictly cover May 9 -> May 15 (total 60m, NOT 110m!)
        const weeklySum = yearAnalytics.weeklyBars.reduce((s, b) => s + b.totalMinutes, 0);
        assert.equal(
          weeklySum,
          60,
          'weeklyBars must strictly reflect current Algerian week (20+15+25=60), never collapsing April into weekly bars'
        );
        const satBar = yearAnalytics.weeklyBars.find((b) => b.day === 'Sam');
        const monBar = yearAnalytics.weeklyBars.find((b) => b.day === 'Lun');
        const tueBar = yearAnalytics.weeklyBars.find((b) => b.day === 'Mar');
        assert.equal(satBar?.totalMinutes, 20, 'Saturday 2026-05-09 UTC bar = 20m');
        assert.equal(monBar?.totalMinutes, 15, 'Monday 2026-05-11 23:55Z placed on Lun = 15m');
        assert.equal(tueBar?.totalMinutes, 25, 'Tuesday 2026-05-12 00:05Z placed on Mar = 25m');

        // Achievements evaluated with Africa/Algiers (+60 min)
        const achAlgiers = await getStudentAchievements(student.uid, 60, nowAnchor);
        const earlyBird = achAlgiers.badges.find((b) => b.id === 'early-bird');
        const nightOwl = achAlgiers.badges.find((b) => b.id === 'night-owl');
        const weekendWarrior = achAlgiers.badges.find((b) => b.id === 'weekend-warrior');
        assert.equal(earlyBird?.unlocked, true, '04:30Z = 05:30 Algiers -> unlocks Early Bird');
        assert.equal(nightOwl?.unlocked, true, '00:05Z = 01:05 Algiers -> unlocks Night Owl');
        assert.equal(weekendWarrior?.unlocked, true, 'Saturday activity -> unlocks Weekend Warrior');

        return 'UTC midnight split (23:55Z vs 00:05Z), Algerian week isolation (60m vs 110m year), and UTC+1 clock badges verified';
      }
    );

    // ------------------------------------------------------------------------
    // TEST 4: Multi-Day Streak Calculation, Gap Reset & Historical Best Preservation
    // ------------------------------------------------------------------------
    await runTest(
      '4. Multi-day daily/weekly streaks: unbroken run, missed-day reset to 0, recovery to 1 (never old+1)',
      async () => {
        const student = await createEphemeralStudent('streaks', {
          dailyGoalMinutes: 30,
          studyStreakDays: 0,
        });
        await saveDailyStudyGoalConfig({
          uid: student.uid,
          goalType: 'TIME',
          targetMinutes: 30,
          targetExercises: 3,
        });

        const todayUtc = new Date();
        const dMinus5 = addUtcDays(todayUtc, -5);
        const dMinus4 = addUtcDays(todayUtc, -4);
        const dMinus3 = addUtcDays(todayUtc, -3);
        // Intentionally skip dMinus2 and dMinus1 (2-day gap!)

        await db.transaction(async (tx) => {
          for (const [idx, dt] of [dMinus5, dMinus4, dMinus3].entries()) {
            const dk = getUtcDateKey(dt);
            await recordLearningActivityEventInTx(tx, {
              profileUid: student.uid,
              activityType: 'STUDY_SESSION',
              sourceTable: 'student_progress',
              sourceId: `streak-day-${idx}`,
              durationMinutes: 40,
              label: `Day ${dk}`,
              idempotencyKey: `streak:${dk}`,
              occurredAt: dt,
            });
            await tx.insert(dailyGoalMilestones).values({
              profileUid: student.uid,
              milestoneDateUtc: dk,
              goalType: 'TIME',
              targetValue: 30,
              achievedValue: 40,
              streakAfter: idx + 1,
            });
          }
          await tx
            .update(studentProfiles)
            .set({ studyStreakDays: 3 })
            .where(eq(studentProfiles.profileUid, student.uid));
        });

        // Evaluated on dMinus3 -> active 3-day streak
        const analyticsOnDay3 = await getStudentProgressAnalytics(student, 'month', dMinus3);
        assert.equal(analyticsOnDay3.summary.studyStreakDays, 3, 'Active streak = 3 on Day-3');
        assert.equal(analyticsOnDay3.summary.longestStreakDays, 3, 'Longest streak = 3');

        // Evaluated today (after 2 missed days) -> currentStreakDays MUST reset to 0 while longest stays 3!
        const [analyticsAfterGap, dashAfterGap, achAfterGap, globalStreaks] = await Promise.all([
          getStudentProgressAnalytics(student, 'month', todayUtc),
          getStudentDashboardData(student, todayUtc),
          getStudentAchievements(student.uid, 60, todayUtc),
          getGlobalLearningStreaksLeaderboard(student.uid, todayUtc),
        ]);

        assert.equal(
          analyticsAfterGap.summary.studyStreakDays,
          0,
          'Missed days must reset current streak to 0'
        );
        assert.equal(
          analyticsAfterGap.summary.longestStreakDays,
          3,
          'Historical longest streak (3) must be preserved'
        );
        assert.equal(dashAfterGap.stats.studyStreakDays, 0, 'Dashboard reports live 0 streak');
        assert.equal(achAfterGap.summary.currentStreakDays, 0, 'Achievements reports live 0 streak');
        assert.equal(
          achAfterGap.badges.find((b) => b.id === 'streak-3-days')?.unlocked,
          true,
          '3-day streak badge stays unlocked via preserved longestStreakDays=3'
        );
        assert.equal(
          globalStreaks.currentUserEntry?.streakDays,
          0,
          'Global streaks leaderboard reports live 0 streak after gap'
        );

        // Now complete today's goal -> streak MUST recover to 1 (NEVER blind 3 + 1 = 4!)
        const recovery = await persistStudyGoalProgress({
          uid: student.uid,
          activityType: 'STUDY_SESSION',
          durationMinutes: 35,
          label: 'Comeback Session',
        });
        assert.equal(recovery.newlyReachedGoal, true);
        assert.equal(recovery.streakDays, 1, 'Completing goal after missed days must restart streak at 1 (not 4)');

        const [spAfterRecovery] = await db
          .select({ studyStreakDays: studentProfiles.studyStreakDays })
          .from(studentProfiles)
          .where(eq(studentProfiles.profileUid, student.uid));
        assert.equal(spAfterRecovery.studyStreakDays, 1, 'DB study_streak_days synced to 1');

        return '3-day run -> gap reset to 0 (best=3 preserved) -> recovery starts at 1 (never blind +1)';
      }
    );

    // ------------------------------------------------------------------------
    // TEST 5: Canonical Subject Matching, Point-Weighted Mastery, Mock Stats & Predicted Grade
    // ------------------------------------------------------------------------
    await runTest(
      '5. Canonical subject merge, mock exam stats, accuracy inclusion & coefficient-weighted predicted grade',
      async () => {
        const emptyStudent = await createEphemeralStudent('empty-grade', { targetGrade: 17.5 });
        const emptyAnalytics = await getStudentProgressAnalytics(emptyStudent, 'year');
        assert.equal(emptyAnalytics.summary.hasPerformanceData, false);
        assert.equal(
          emptyAnalytics.summary.predictedGrade,
          null,
          'Student with 0 graded attempts must have predictedGrade=null (no fabricated targetGrade - 1.5)'
        );

        // Low-scoring student must NOT get an arbitrary 8.5/20 floor
        const lowStudent = await createEphemeralStudent('low-grade');
        await db.insert(quizAttempts).values({
          profileUid: lowStudent.uid,
          subjectName: mathSubject.name,
          attemptType: 'PRACTICE',
          score: 1,
          maxScore: 10,
          accuracyPercent: 10,
          durationSeconds: 300,
        });
        const lowAnalytics = await getStudentProgressAnalytics(lowStudent, 'year');
        assert.equal(lowAnalytics.summary.hasPerformanceData, true);
        assert.equal(
          lowAnalytics.summary.predictedGrade,
          2,
          '1/10 score must predict 2.00/20, NOT an arbitrary 8.5 floor'
        );

        // Multi-subject + Mock Exam + Variant subject names
        const student = await createEphemeralStudent('mastery-grade');

        // 1. Practice MCQ in Mathématiques (4/4 = 100%, 5 min)
        await gradeAndPersistExerciseAnswer({
          uid: student.uid,
          exerciseId: testExercise.id,
          submittedAnswer: 'A',
          timeSpentSeconds: 300,
          idempotencyKey: `m-ex-${crypto.randomUUID()}`,
        });

        // 2. Mock exam with variant name 'Mathématiques (BAC 3AS)' (16/20 = 80%)
        const mockSession = await createMockExamSession({
          uid: student.uid,
          sujetNumber: 1,
          subjectName: 'Mathématiques (BAC 3AS)',
          wilayaLabel: 'Alger',
          plannedDurationSeconds: 12600,
        });
        await upsertMockExamSessionGrade({
          uid: student.uid,
          sessionId: mockSession.id,
          exerciseId: 'ex1',
          score: 4,
          maxScore: 4,
          criteria: [],
          feedback: 'Parfait',
        });
        await upsertMockExamSessionGrade({
          uid: student.uid,
          sessionId: mockSession.id,
          exerciseId: 'ex2',
          score: 4,
          maxScore: 4,
          criteria: [],
          feedback: 'Parfait',
        });
        await upsertMockExamSessionGrade({
          uid: student.uid,
          sessionId: mockSession.id,
          exerciseId: 'ex3',
          score: 4,
          maxScore: 5,
          criteria: [],
          feedback: 'Très bien',
        });
        await upsertMockExamSessionGrade({
          uid: student.uid,
          sessionId: mockSession.id,
          exerciseId: 'ex4',
          score: 4,
          maxScore: 7,
          criteria: [],
          feedback: 'À consolider',
        });
        await recordMockExamAttempt({
          uid: student.uid,
          sessionId: mockSession.id,
          idempotencyKey: `m-mock-${crypto.randomUUID()}`,
        });

        // 3. Variant name 'Physique (فيزياء)' (6/10 = 60% = 12/20)
        await db.insert(quizAttempts).values({
          profileUid: student.uid,
          subjectName: 'Physique (فيزياء)',
          attemptType: 'PRACTICE',
          score: 6,
          maxScore: 10,
          accuracyPercent: 60,
          durationSeconds: 600,
        });

        const [progress, dashboard] = await Promise.all([
          getStudentProgressAnalytics(student, 'year'),
          getStudentDashboardData(student),
        ]);

        // Math combined points: 4 + 16 = 20 out of 4 + 20 = 24 -> 83% mastery, grade 16.67/20
        const mathRow = progress.subjectPerformance.find((s) => s.subjectId === mathSubject.id);
        const physRow = progress.subjectPerformance.find((s) => s.subjectId === physSubject.id);
        assert.ok(mathRow, 'Mathématiques must appear in subjectPerformance');
        assert.ok(physRow, 'Physique-Chimie must appear in subjectPerformance');
        assert.equal(mathRow.attemptsCount, 2, 'Both MCQ and Mathématiques (BAC 3AS) mock merge into Mathématiques');
        assert.equal(mathRow.masteryPercent, 83, 'Point-weighted Math mastery = round(20/24*100) = 83%');
        assert.equal(physRow.attemptsCount, 1, 'Physique (فيزياء) maps to Physique-Chimie');
        assert.equal(physRow.masteryPercent, 60, 'Physique mastery = 60%');

        // Dashboard and Progress mastery MUST match identically!
        const dashMath = dashboard.subjectMastery.find((s) => s.subjectId === mathSubject.id);
        assert.equal(
          dashMath?.masteryPercent,
          mathRow.masteryPercent,
          'Dashboard and Progress Analytics must report identical subject mastery'
        );

        // Overall accuracy includes mock exam: (4 + 16 + 6) / (4 + 20 + 10) = 26 / 34 = 76%
        // (Previously quiz_answers-only logic would have wrongly returned 100%!)
        assert.equal(
          progress.summary.accuracyPercent,
          76,
          'Overall accuracy must include TIMED_MOCK points (26/34 = 76%, not 100% from 1 MCQ)'
        );
        assert.equal(progress.summary.mockExamStats.completedCount, 1);
        assert.equal(progress.summary.mockExamStats.averageScore20, 16);
        assert.equal(progress.summary.mockExamStats.bestScore20, 16);
        assert.equal(progress.summary.mockExamStats.latestScore20, 16);

        // Coefficient-weighted predicted grade:
        // ((20/24 * 20) * mathCoeff + (6/10 * 20) * physCoeff) / (mathCoeff + physCoeff)
        const expectedWeighted =
          Math.round(
            (((20 / 24) * 20 * mathSubject.coefficient + 12 * physSubject.coefficient) /
              (mathSubject.coefficient + physSubject.coefficient)) *
              100
          ) / 100;
        assert.equal(
          progress.summary.predictedGrade,
          expectedWeighted,
          `Coefficient-weighted predicted grade must equal ${expectedWeighted}`
        );

        // Explicit regression checks for resolveCanonicalSubject
        const canonicalSubjectsList = [mathSubject, physSubject];
        assert.equal(resolveCanonicalSubject('Physique (فيزياء)', canonicalSubjectsList)?.id, physSubject.id);
        assert.equal(resolveCanonicalSubject('Physique-Chimie', canonicalSubjectsList)?.id, physSubject.id);
        assert.equal(resolveCanonicalSubject('Sciences Physiques', canonicalSubjectsList)?.id, physSubject.id);
        assert.equal(resolveCanonicalSubject('Mathématiques (BAC 3AS)', canonicalSubjectsList)?.id, mathSubject.id);
        assert.equal(resolveCanonicalSubject('فيزياء', canonicalSubjectsList)?.id, physSubject.id);
        assert.equal(resolveCanonicalSubject('العلوم الفيزيائية', canonicalSubjectsList)?.id, physSubject.id);
        assert.equal(resolveCanonicalSubject('الرياضيات', canonicalSubjectsList)?.id, mathSubject.id);
        assert.equal(resolveCanonicalSubject('Cuisine', canonicalSubjectsList), null, 'Unknown subject Cuisine must map to null');
        assert.equal(resolveCanonicalSubject('Astronomie', canonicalSubjectsList), null, 'Unknown subject Astronomie must map to null');
        assert.equal(resolveCanonicalSubject('UnknownSubject123', canonicalSubjectsList), null, 'Unknown subject UnknownSubject123 must map to null');

        assert.ok(
          progress.metricFormulas.length === ANALYTICS_METRIC_FORMULAS.length,
          'Documented metric formulas must be exposed'
        );

        return `Null empty grade, 2.00 low-score (no 8.5 floor), canonical merge (Math=83%, Phys=60%), overall accuracy=76% incl. mock (16/20), predicted=${expectedWeighted}/20`;
      }
    );

    // ------------------------------------------------------------------------
    // TEST 6: Achievements Integrity (Marathon Single-Day/Session Peak, Draft Exam Exclusion, Time-Invariance)
    // ------------------------------------------------------------------------
    await runTest(
      '6. Achievement unlocks: multi-day drills do not unlock Marathon; draft exams excluded; time-invariant badges',
      async () => {
        const student = await createEphemeralStudent('ach-integrity');
        const anchor = new Date('2026-05-20T14:00:00.000Z');

        // Insert 6 separate 15-min sessions on 6 DIFFERENT UTC days (90m total, max 15m/day)
        await db.transaction(async (tx) => {
          for (let i = 1; i <= 6; i++) {
            const dt = addUtcDays(anchor, -i);
            await recordLearningActivityEventInTx(tx, {
              profileUid: student.uid,
              activityType: 'STUDY_SESSION',
              sourceTable: 'student_progress',
              sourceId: `small-day-${i}`,
              durationMinutes: 15,
              label: `Short Drill Day ${i}`,
              idempotencyKey: `ach:small:${i}`,
              occurredAt: dt,
            });
          }
          // Insert a DRAFT exam progress row directly (simulating historical or unpublished exam reference)
          await tx.insert(studentProgress).values({
            profileUid: student.uid,
            examId: draftExam.id,
            masteryPercent: 100,
            studyMinutes: 0,
            status: 'MASTERED',
          });
        });

        const achBeforeMarathon = await getStudentAchievements(student.uid, 60, anchor);
        assert.equal(achBeforeMarathon.summary.totalMinutesLogged, 90);
        assert.equal(
          achBeforeMarathon.badges.find((b) => b.id === 'first-focus-hour')?.unlocked,
          true,
          '90 cumulative minutes unlocks First Focus Hour'
        );
        assert.equal(
          achBeforeMarathon.badges.find((b) => b.id === 'marathon-session')?.unlocked,
          false,
          '6 x 15m across 6 different days (peak 15m/day) must NOT unlock Marathon (60m single session/day)'
        );
        assert.equal(
          achBeforeMarathon.badges.find((b) => b.id === 'exam-vault-scholar')?.currentValue,
          0,
          'Unpublished DRAFT exam must NOT count toward ONEC Paper Scholar'
        );

        // Now add a real 60-min focused session on a single day -> unlocks Marathon
        await db.transaction(async (tx) => {
          await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'marathon-60',
            durationMinutes: 60,
            label: 'Session BAC Complète',
            idempotencyKey: 'ach:marathon:60',
            occurredAt: anchor,
          });
        });

        const achAfterMarathon = await getStudentAchievements(student.uid, 60, anchor);
        assert.equal(
          achAfterMarathon.badges.find((b) => b.id === 'marathon-session')?.unlocked,
          true,
          'Single 60-min session unlocks Marathon'
        );

        // Time-invariance: an old attempt 40 days ago still unlocks 'first-practice' even when viewing timeframe='week'
        await db.insert(quizAttempts).values({
          profileUid: student.uid,
          subjectName: mathSubject.name,
          attemptType: 'MCQ',
          score: 4,
          maxScore: 4,
          accuracyPercent: 100,
          durationSeconds: 120,
          completedAt: addUtcDays(anchor, -40),
        });
        const weekAnalytics = await getStudentProgressAnalytics(student, 'week', anchor);
        assert.equal(
          weekAnalytics.achievements.find((a) => a.id === 'first-practice')?.unlocked,
          true,
          'All-time inline achievement stays unlocked regardless of timeframe=week filter'
        );

        return 'Marathon anti-gaming, DRAFT exam exclusion & time-invariant inline achievements verified';
      }
    );

    // ------------------------------------------------------------------------
    // TEST 7: Legacy Historical Records Preserved & Reconciled Without Double-Counting or Mutation
    // ------------------------------------------------------------------------
    await runTest(
      '7. Pre-ledger legacy records preserved untouched and reconciled without subject-aggregate double-counting',
      async () => {
        const student = await createEphemeralStudent('legacy-hist');
        const legacyTs = new Date('2026-05-01T15:00:00.000Z');
        const evalNow = new Date('2026-05-10T12:00:00.000Z');

        // Simulate pre-TASK-08 historical rows (NO learning_activity_events rows):
        // - 1 quiz_attempt (12 min = 720s)
        // - 1 subject-level student_progress cache row (studyMinutes = 12) -> MUST NOT double count!
        // - 1 legacy STUDY_SESSION row (studyMinutes = 20) -> MUST be preserved & counted!
        await db.insert(quizAttempts).values({
          profileUid: student.uid,
          subjectName: mathSubject.name,
          attemptType: 'MCQ',
          score: 3,
          maxScore: 4,
          accuracyPercent: 75,
          durationSeconds: 720,
          completedAt: legacyTs,
        });
        await db.insert(studentProgress).values([
          {
            profileUid: student.uid,
            subjectId: mathSubject.id,
            lessonId: null,
            examId: null,
            masteryPercent: 75,
            studyMinutes: 12,
            status: 'IN_PROGRESS',
            weakTopicTag: '',
            lastAccessedAt: legacyTs,
            updatedAt: legacyTs,
          },
          {
            profileUid: student.uid,
            subjectId: null,
            lessonId: null,
            examId: null,
            masteryPercent: 0,
            studyMinutes: 20,
            status: 'COMPLETED',
            weakTopicTag: 'STUDY_SESSION:Ancienne révision historique',
            lastAccessedAt: legacyTs,
            updatedAt: legacyTs,
          },
        ]);

        const [progress, dashboard, trends] = await Promise.all([
          getStudentProgressAnalytics(student, 'month', evalNow),
          getStudentDashboardData(student, evalNow),
          getDailyStudyGoalTrends(student.uid, 30, evalNow),
        ]);

        // Exact expected = 12 (attempt) + 20 (legacy study session) = 32 min (NOT 44!)
        assert.equal(progress.summary.actualStudyMinutes, 32);
        assert.equal(dashboard.stats.totalStudyMinutesAllTime, 32);
        assert.equal(trends.summary.totalMinutesLogged, 32);

        // Verify zero ledger rows were fabricated silently during read
        const ledgerCount = await db
          .select()
          .from(learningActivityEvents)
          .where(eq(learningActivityEvents.profileUid, student.uid));
        assert.equal(ledgerCount.length, 0, 'Read path must never fabricate or mutate historical rows');

        // Verify DB-level idempotency prevents duplicate events
        const idemKey = `idem-check-${crypto.randomUUID()}`;
        const [firstInsert, secondInsert] = await db.transaction(async (tx) => {
          const r1 = await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'idem-1',
            durationMinutes: 10,
            idempotencyKey: idemKey,
            occurredAt: evalNow,
          });
          const r2 = await recordLearningActivityEventInTx(tx, {
            profileUid: student.uid,
            activityType: 'STUDY_SESSION',
            sourceTable: 'student_progress',
            sourceId: 'idem-1',
            durationMinutes: 10,
            idempotencyKey: idemKey,
            occurredAt: evalNow,
          });
          return [r1, r2];
        });
        assert.equal(firstInsert, true);
        assert.equal(secondInsert, false, 'Duplicate idempotencyKey must be ignored atomically');

        // Verify pure computeAccurateStreaks and computeSubjectMasteryAndGrade exports are deterministic
        const pureCheck = computeAccurateStreaks({
          dailyBuckets: new Map(),
          goalType: 'TIME',
          targetMinutes: 60,
          targetExercises: 5,
          milestones: [],
          now: evalNow,
        });
        assert.equal(pureCheck.currentStreakDays, 0);
        void computeSubjectMasteryAndGrade;
        void quizAnswers;

        return 'Legacy records reconciled accurately (12 + 20 = 32m, subject cache ignored, 0 rows mutated) + DB idempotency verified';
      }
    );

    // ------------------------------------------------------------------------
    // TEST 8 (Prompt 3): Daily-Task Limits, Capped/Idempotent Credits & Anti-Inflation
    // ------------------------------------------------------------------------
    await runTest(
      '8. Prompt 3: Daily task limit, concurrent create cap, per-task & daily credit caps, idempotent completion, uncheck reversal & completed-task edit lock',
      async () => {
        const todayFixed = new Date('2026-06-15T10:00:00.000Z');
        const todayKey = getUtcDateKey(todayFixed);

        // 8a. Concurrent task-creation burst cannot exceed MAX_DAILY_TASKS_PER_USER_PER_DAY
        const burstStudent = await createEphemeralStudent('task-burst', { dailyGoalMinutes: 120 });
        const burstResults = await Promise.allSettled(
          Array.from({ length: MAX_DAILY_TASKS_PER_USER_PER_DAY + 8 }, (_, idx) =>
            createDailyStudyTask(
              {
                uid: burstStudent.uid,
                title: `Concurrent Task #${idx + 1}`,
                category: 'STUDY_SESSION',
                estimatedMinutes: 30,
              },
              { nowOverride: todayFixed }
            )
          )
        );
        const burstFulfilled = burstResults.filter((r) => r.status === 'fulfilled');
        const burstRejected = burstResults.filter((r) => r.status === 'rejected');
        assert.equal(
          burstFulfilled.length,
          MAX_DAILY_TASKS_PER_USER_PER_DAY,
          `Exactly ${MAX_DAILY_TASKS_PER_USER_PER_DAY} concurrent task creates should succeed`
        );
        assert.equal(burstRejected.length, 8, 'Excess concurrent task creates must be rejected');
        for (const rej of burstRejected) {
          assert.ok(rej.reason instanceof AssessmentError);
          assert.equal(rej.reason.code, 'DAILY_TASK_LIMIT_EXCEEDED');
        }
        const persistedBurstTasks = await db
          .select()
          .from(dailyStudyTasks)
          .where(
            and(
              eq(dailyStudyTasks.profileUid, burstStudent.uid),
              eq(dailyStudyTasks.taskDate, todayKey)
            )
          );
        assert.equal(persistedBurstTasks.length, MAX_DAILY_TASKS_PER_USER_PER_DAY);

        // 8b. Sequential task limit + per-task credit cap + repeated/concurrent completion idempotency
        const student = await createEphemeralStudent('task-credit', { dailyGoalMinutes: 120 });
        const longTaskRes = await createDailyStudyTask(
          {
            uid: student.uid,
            title: '3-hour Physics revision block',
            category: 'STUDY_SESSION',
            estimatedMinutes: 180,
          },
          { nowOverride: todayFixed }
        );
        const exerciseTaskRes = await createDailyStudyTask(
          {
            uid: student.uid,
            title: 'BAC Algebra problem set',
            category: 'EXERCISE',
            estimatedMinutes: 30,
          },
          { nowOverride: todayFixed }
        );

        // Concurrent completion of the same 180m task -> credits AT MOST MAX_TASK_CREDITED_MINUTES (60m), ONCE
        const concurrentToggles = await Promise.all(
          Array.from({ length: 6 }, () =>
            toggleDailyStudyTask(
              { uid: student.uid, taskId: longTaskRes.task.id, isCompleted: true },
              { nowOverride: todayFixed }
            )
          )
        );
        assert.equal(
          concurrentToggles.filter((r) => r && !r.idempotentReplay).length,
          1,
          'Only one concurrent completion should transition false -> true'
        );
        assert.equal(
          concurrentToggles.filter((r) => r && r.idempotentReplay).length,
          5,
          'All duplicate concurrent completions must be idempotent no-ops'
        );

        // Repeated sequential completion must also be an idempotent no-op
        const repeatToggle = await toggleDailyStudyTask(
          { uid: student.uid, taskId: longTaskRes.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        assert.equal(repeatToggle?.idempotentReplay, true);
        assert.equal(repeatToggle?.task.estimatedMinutes, 180, 'Planning estimate preserved');
        assert.equal(
          repeatToggle?.task.creditedMinutes,
          MAX_TASK_CREDITED_MINUTES,
          `Credited minutes must be capped at ${MAX_TASK_CREDITED_MINUTES}`
        );

        const ledgerAfterLongTask = await db
          .select()
          .from(learningActivityEvents)
          .where(
            and(
              eq(learningActivityEvents.profileUid, student.uid),
              eq(learningActivityEvents.idempotencyKey, `task:${longTaskRes.task.id}`)
            )
          );
        assert.equal(ledgerAfterLongTask.length, 1, 'Exactly one ledger event for completed task');
        assert.equal(ledgerAfterLongTask[0].durationMinutes, MAX_TASK_CREDITED_MINUTES);

        // 8c. Editing a completed task cannot retroactively inflate credited activity
        await assert.rejects(
          () =>
            updateDailyStudyTask(
              {
                uid: student.uid,
                taskId: longTaskRes.task.id,
                estimatedMinutes: 120,
              },
              { nowOverride: todayFixed }
            ),
          (err: unknown) =>
            err instanceof AssessmentError &&
            err.statusCode === 409 &&
            err.code === 'COMPLETED_TASK_ESTIMATE_LOCKED'
        );
        await assert.rejects(
          () =>
            updateDailyStudyTask(
              {
                uid: student.uid,
                taskId: longTaskRes.task.id,
                category: 'EXERCISE',
              },
              { nowOverride: todayFixed }
            ),
          (err: unknown) =>
            err instanceof AssessmentError &&
            err.statusCode === 409 &&
            err.code === 'COMPLETED_TASK_ESTIMATE_LOCKED'
        );
        // Title-only edit on a completed task is allowed and does not change credited minutes
        const titleEdit = await updateDailyStudyTask(
          {
            uid: student.uid,
            taskId: longTaskRes.task.id,
            title: '3-hour Physics revision block (annotated)',
          },
          { nowOverride: todayFixed }
        );
        assert.equal(titleEdit?.task.creditedMinutes, MAX_TASK_CREDITED_MINUTES);
        assert.equal(titleEdit?.dailyGoalProgress.loggedMinutesToday, MAX_TASK_CREDITED_MINUTES);

        // 8d. Complete second task + manual session, then uncheck ONLY the first task
        await toggleDailyStudyTask(
          { uid: student.uid, taskId: exerciseTaskRes.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        await persistStudyGoalProgress(
          {
            uid: student.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 25,
            label: 'Focused review session',
          },
          { nowOverride: todayFixed }
        );
        const snapBeforeUncheck = await getDailyStudyGoalSnapshot(
          student.uid,
          undefined,
          todayFixed
        );
        assert.equal(snapBeforeUncheck.loggedMinutesToday, 60 + 30 + 25);
        assert.equal(snapBeforeUncheck.completedExercisesToday, 1);

        // Unchecking longTaskRes removes ONLY its 60m activity, leaving 30m exercise task + 25m session intact
        const uncheckRes = await toggleDailyStudyTask(
          { uid: student.uid, taskId: longTaskRes.task.id, isCompleted: false },
          { nowOverride: todayFixed }
        );
        assert.equal(uncheckRes?.task.isCompleted, false);
        assert.equal(uncheckRes?.task.creditedMinutes, 0);
        assert.equal(uncheckRes?.dailyGoalProgress.loggedMinutesToday, 30 + 25);
        assert.equal(uncheckRes?.dailyGoalProgress.completedExercisesToday, 1);

        // Re-completing legitimate task works cleanly again
        const recompleted = await toggleDailyStudyTask(
          { uid: student.uid, taskId: longTaskRes.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        assert.equal(recompleted?.dailyGoalProgress.loggedMinutesToday, 60 + 30 + 25);

        // 8e. Unified daily self-reported credit cap (720m) across BOTH manual logs AND daily tasks
        const capStudent = await createEphemeralStudent('task-daily-cap', {
          dailyGoalMinutes: 120,
        });
        // Log 680 minutes of manual study sessions (5 x 120m + 80m)
        for (let i = 0; i < 5; i += 1) {
          await persistStudyGoalProgress(
            {
              uid: capStudent.uid,
              activityType: 'STUDY_SESSION',
              durationMinutes: 120,
              label: `Manual block ${i + 1}`,
            },
            { nowOverride: todayFixed }
          );
        }
        await persistStudyGoalProgress(
          {
            uid: capStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 80,
            label: 'Manual block 6',
          },
          { nowOverride: todayFixed }
        );

        const task60 = await createDailyStudyTask(
          {
            uid: capStudent.uid,
            title: 'Overflow 60m task',
            category: 'STUDY_SESSION',
            estimatedMinutes: 60,
          },
          { nowOverride: todayFixed }
        );
        const task40 = await createDailyStudyTask(
          {
            uid: capStudent.uid,
            title: 'Exact-fit 40m task',
            category: 'STUDY_SESSION',
            estimatedMinutes: 40,
          },
          { nowOverride: todayFixed }
        );

        // 680 + 60 = 740 > 720 -> MUST BE REJECTED
        await assert.rejects(
          () =>
            toggleDailyStudyTask(
              { uid: capStudent.uid, taskId: task60.task.id, isCompleted: true },
              { nowOverride: todayFixed }
            ),
          (err: unknown) =>
            err instanceof AssessmentError &&
            err.statusCode === 400 &&
            err.code === 'DAILY_MANUAL_STUDY_LIMIT_EXCEEDED'
        );

        // 680 + 40 = 720 <= 720 -> ALLOWED (exact cap boundary)
        const exactFitRes = await toggleDailyStudyTask(
          { uid: capStudent.uid, taskId: task40.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        assert.equal(exactFitRes?.dailyGoalProgress.loggedMinutesToday, MAX_MANUAL_STUDY_MINUTES_PER_DAY);

        // Any further manual log after task brought total to 720m must also be rejected
        await assert.rejects(
          () =>
            persistStudyGoalProgress(
              {
                uid: capStudent.uid,
                activityType: 'STUDY_SESSION',
                durationMinutes: 5,
                label: 'Post-cap manual session',
              },
              { nowOverride: todayFixed }
            ),
          (err: unknown) =>
            err instanceof AssessmentError &&
            err.statusCode === 400 &&
            err.code === 'DAILY_MANUAL_STUDY_LIMIT_EXCEEDED'
        );

        // 8f. Repeated toggle cycle (true -> false -> true -> false -> true) never duplicates credits
        for (let cycle = 0; cycle < 3; cycle += 1) {
          const off = await toggleDailyStudyTask(
            { uid: student.uid, taskId: longTaskRes.task.id, isCompleted: false },
            { nowOverride: todayFixed }
          );
          assert.equal(off?.dailyGoalProgress.loggedMinutesToday, 30 + 25);
          const on = await toggleDailyStudyTask(
            { uid: student.uid, taskId: longTaskRes.task.id, isCompleted: true },
            { nowOverride: todayFixed }
          );
          assert.equal(on?.dailyGoalProgress.loggedMinutesToday, 60 + 30 + 25);
        }

        // 8g. Deleting a completed task reverses ONLY that task's exact activity event
        const delRes = await deleteDailyStudyTask(
          { uid: student.uid, taskId: longTaskRes.task.id },
          { nowOverride: todayFixed }
        );
        assert.equal(delRes?.deletedId, longTaskRes.task.id);
        assert.equal(
          delRes?.dailyGoalProgress.loggedMinutesToday,
          30 + 25,
          'Deleting completed task must remove only its 60m credit while preserving other task + session'
        );
        assert.equal(delRes?.dailyGoalProgress.completedExercisesToday, 1);

        // 8h. Boundary duration conditions (5m, 60m, 61m) clamp strictly at MAX_TASK_CREDITED_MINUTES (60m)
        const boundaryStudent = await createEphemeralStudent('task-boundaries', {
          dailyGoalMinutes: 180,
        });
        const t5 = await createDailyStudyTask(
          { uid: boundaryStudent.uid, title: 'Min 5m task', category: 'STUDY_SESSION', estimatedMinutes: 5 },
          { nowOverride: todayFixed }
        );
        const t60 = await createDailyStudyTask(
          { uid: boundaryStudent.uid, title: 'Exact 60m task', category: 'STUDY_SESSION', estimatedMinutes: 60 },
          { nowOverride: todayFixed }
        );
        const t61 = await createDailyStudyTask(
          { uid: boundaryStudent.uid, title: 'Over-cap 61m task', category: 'STUDY_SESSION', estimatedMinutes: 61 },
          { nowOverride: todayFixed }
        );
        const r5 = await toggleDailyStudyTask(
          { uid: boundaryStudent.uid, taskId: t5.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        const r60 = await toggleDailyStudyTask(
          { uid: boundaryStudent.uid, taskId: t60.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        const r61 = await toggleDailyStudyTask(
          { uid: boundaryStudent.uid, taskId: t61.task.id, isCompleted: true },
          { nowOverride: todayFixed }
        );
        assert.equal(r5?.task.creditedMinutes, 5);
        assert.equal(r60?.task.creditedMinutes, 60);
        assert.equal(r61?.task.creditedMinutes, 60, '61m task must clamp at 60m credited');
        assert.equal(r61?.dailyGoalProgress.loggedMinutesToday, 5 + 60 + 60);

        // 8i. Cross-surface consistency: achievements and weekly leaderboard reflect exact same capped/reversed task credit
        const [achBoundary, weeklyBoard] = await Promise.all([
          getStudentAchievements(boundaryStudent.uid, 30, todayFixed),
          getWeeklyTopStudentsLeaderboard({
            uid: boundaryStudent.uid,
            scope: 'ALL',
            sortBy: 'HOURS',
            now: todayFixed,
          }),
        ]);
        assert.equal(
          achBoundary.summary.totalMinutesLogged,
          125,
          'Achievements totalMinutesLogged must equal exact capped task credit (5 + 60 + 60 = 125m)'
        );
        const boardEntry = weeklyBoard.currentUserEntry;
        assert.ok(boardEntry, 'Boundary student should appear as currentUserEntry on weekly leaderboard');
        assert.equal(
          boardEntry.weeklyStudyMinutes,
          125,
          'Weekly leaderboard study minutes must match capped task ledger (125m, not 126m)'
        );

        return `Daily task cap (${MAX_DAILY_TASKS_PER_USER_PER_DAY}/day under concurrency), per-task credit cap (${MAX_TASK_CREDITED_MINUTES}m), shared ${MAX_MANUAL_STUDY_MINUTES_PER_DAY}m cap, idempotent & repeated toggles, delete reversal, boundary durations, and achievements/leaderboard consistency verified`;
      }
    );

    // ------------------------------------------------------------------------
    // TEST 9 (Prompt 4): Effective-Dated Daily Goals & Anti-Retroactive Streak Manipulation
    // ------------------------------------------------------------------------
    await runTest(
      '9. Prompt 4: Lowering goal never grants today milestone retroactively, raising never invalidates history, next-UTC-day activation & idempotent updates',
      async () => {
        const dayToday = new Date('2026-07-10T14:00:00.000Z');
        const dayTomorrow = addUtcDays(dayToday, 1);
        const todayKey = getUtcDateKey(dayToday);
        const tomorrowKey = getUtcDateKey(dayTomorrow);

        // 9a. Lowering goal via saveDailyStudyGoalConfig after logging 25m/90m MUST NOT grant today's milestone
        const lowerStudent = await createEphemeralStudent('goal-lower', {
          dailyGoalMinutes: 90,
          studyStreakDays: 0,
        });
        const partialLog = await persistStudyGoalProgress(
          {
            uid: lowerStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 25,
            label: 'Partial study session before lowering goal',
          },
          { nowOverride: dayToday }
        );
        assert.equal(partialLog.newlyReachedGoal, false);
        assert.equal(partialLog.dailyGoalProgress.dailyGoalMinutes, 90);
        assert.equal(partialLog.dailyGoalProgress.goalReached, false);

        const lowered = await saveDailyStudyGoalConfig(
          {
            uid: lowerStudent.uid,
            goalType: 'TIME',
            targetMinutes: 15,
            targetExercises: 1,
          },
          { nowOverride: dayToday }
        );
        assert.equal(lowered.newlyReachedGoal, false, 'Lowering goal must never grant today milestone');
        assert.equal(lowered.streakDays, 0, 'Streak must remain 0 after lowering goal');
        assert.equal(lowered.effectiveFromDateUtc, tomorrowKey);
        assert.equal(
          lowered.dailyGoalProgress.dailyGoalMinutes,
          90,
          'Today effective target must stay frozen at 90m'
        );
        assert.equal(lowered.dailyGoalProgress.goalReached, false);
        assert.equal(lowered.dailyGoalProgress.pendingGoalChange?.effectiveFromDateUtc, tomorrowKey);
        assert.equal(lowered.dailyGoalProgress.pendingGoalChange?.targetMinutes, 15);

        // Verify zero milestones and zero goal-reached notifications were created today
        const milestonesToday = await db
          .select()
          .from(dailyGoalMilestones)
          .where(eq(dailyGoalMilestones.profileUid, lowerStudent.uid));
        assert.equal(milestonesToday.length, 0);

        const notifToday = await db
          .select()
          .from(notifications)
          .where(eq(notifications.profileUid, lowerStudent.uid));
        assert.equal(notifToday.length, 0);

        // Verify analytics, trends, achievements, and leaderboard ALSO evaluate today against frozen 90m (not 15m!)
        const [analyticsToday, trendsToday, achToday, boardToday] = await Promise.all([
          getStudentProgressAnalytics(lowerStudent, 'month', dayToday),
          getDailyStudyGoalTrends(lowerStudent.uid, 14, dayToday),
          getStudentAchievements(lowerStudent.uid, 60, dayToday),
          getWeeklyTopStudentsLeaderboard({ uid: lowerStudent.uid, scope: 'ALL', now: dayToday }),
        ]);
        assert.equal(analyticsToday.summary.studyStreakDays, 0);
        assert.equal(trendsToday.dailyGoalMinutes, 90);
        const todayTrendPoint = trendsToday.points.find((p) => p.dateKey === todayKey);
        assert.equal(todayTrendPoint?.goalReached, false);
        assert.equal(achToday.summary.currentStreakDays, 0);
        assert.equal(
          boardToday.currentUserEntry?.streakDays,
          0,
          'Leaderboard streak must evaluate today against frozen 90m schedule, not tomorrow 15m target'
        );

        // Logging another 10m today (total 35m < 90m) STILL must not grant today's milestone!
        const secondLogToday = await persistStudyGoalProgress(
          {
            uid: lowerStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 10,
            label: 'Second session still below frozen 90m target',
          },
          { nowOverride: dayToday }
        );
        assert.equal(secondLogToday.newlyReachedGoal, false);
        assert.equal(secondLogToday.streakDays, 0);

        // 9b. Repeated updates on the same UTC day are idempotent (only 2 schedule rows: 1970-01-01 + tomorrow)
        await saveDailyStudyGoalConfig(
          {
            uid: lowerStudent.uid,
            goalType: 'TIME',
            targetMinutes: 20,
            targetExercises: 2,
          },
          { nowOverride: dayToday }
        );
        await saveDailyStudyGoalConfig(
          {
            uid: lowerStudent.uid,
            goalType: 'TIME',
            targetMinutes: 15,
            targetExercises: 1,
          },
          { nowOverride: dayToday }
        );
        const schedulesForLower = await db
          .select()
          .from(dailyGoalSchedules)
          .where(eq(dailyGoalSchedules.profileUid, lowerStudent.uid));
        assert.equal(
          schedulesForLower.length,
          2,
          'Repeated same-day config updates must never create duplicate schedule rows'
        );

        // 9c. Next UTC day (tomorrowKey) activates the new 15m target deterministically!
        const snapTomorrowBefore = await getDailyStudyGoalSnapshot(
          lowerStudent.uid,
          undefined,
          dayTomorrow
        );
        assert.equal(
          snapTomorrowBefore.dailyGoalMinutes,
          15,
          'New 15m target must activate automatically on next UTC day'
        );
        assert.equal(snapTomorrowBefore.pendingGoalChange, null);

        const tomorrowLog = await persistStudyGoalProgress(
          {
            uid: lowerStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 15,
            label: 'Next-day 15m session',
          },
          { nowOverride: dayTomorrow }
        );
        assert.equal(tomorrowLog.newlyReachedGoal, true);
        assert.equal(tomorrowLog.streakDays, 1);
        assert.equal(tomorrowLog.dailyGoalProgress.goalReached, true);

        // Trends on tomorrow must STILL show todayKey as NOT met (35m/90m) and tomorrowKey as MET (15m/15m)
        const trendsOnTomorrow = await getDailyStudyGoalTrends(lowerStudent.uid, 14, dayTomorrow);
        assert.equal(
          trendsOnTomorrow.points.find((p) => p.dateKey === todayKey)?.goalReached,
          false,
          'Previous day (35m vs 90m) must remain unmet after next-day 15m target activates'
        );
        assert.equal(
          trendsOnTomorrow.points.find((p) => p.dateKey === tomorrowKey)?.goalReached,
          true,
          'Next UTC day (15m vs 15m) must be met under new target'
        );

        // 9d. Lowering via updateLearningGoals & updateStudentProfileData also respects next-UTC-day freeze
        const bypassStudent = await createEphemeralStudent('goal-bypass-routes', {
          dailyGoalMinutes: 120,
          studyStreakDays: 0,
        });
        await persistStudyGoalProgress(
          {
            uid: bypassStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 30,
            label: 'Partial progress before alternate-endpoint goal lowering',
          },
          { nowOverride: dayToday }
        );
        await updateLearningGoals(
          { uid: bypassStudent.uid, dailyGoalMinutes: 15, targetGrade: 17 },
          { nowOverride: dayToday }
        );
        await updateStudentProfileData(
          bypassStudent.uid,
          { dailyGoalMinutes: 15 },
          { nowOverride: dayToday }
        );
        const bypassSnap = await getDailyStudyGoalSnapshot(bypassStudent.uid, undefined, dayToday);
        assert.equal(
          bypassSnap.dailyGoalMinutes,
          120,
          'updateLearningGoals and updateStudentProfileData must NOT bypass today target freeze'
        );
        assert.equal(bypassSnap.goalReached, false);

        // 9e. Raising a goal after earning historical milestones NEVER invalidates historical milestones or streaks
        const raiseStudent = await createEphemeralStudent('goal-raise', {
          dailyGoalMinutes: 30,
          studyStreakDays: 3,
        });
        const dMinus3 = addUtcDays(dayToday, -3);
        const dMinus2 = addUtcDays(dayToday, -2);
        const dMinus1 = addUtcDays(dayToday, -1);

        await db.transaction(async (tx) => {
          for (const [idx, dt] of [dMinus3, dMinus2, dMinus1].entries()) {
            const dk = getUtcDateKey(dt);
            await recordLearningActivityEventInTx(tx, {
              profileUid: raiseStudent.uid,
              activityType: 'STUDY_SESSION',
              sourceTable: 'student_progress',
              sourceId: `raise-hist-${idx}`,
              durationMinutes: 35,
              label: `Historical day ${dk}`,
              idempotencyKey: `raise-hist:${dk}`,
              occurredAt: dt,
            });
            await tx.insert(dailyGoalMilestones).values({
              profileUid: raiseStudent.uid,
              milestoneDateUtc: dk,
              goalType: 'TIME',
              targetValue: 30,
              achievedValue: 35,
              streakAfter: idx + 1,
            });
          }
        });

        // Raise goal drastically from 30m to 240m
        const raised = await saveDailyStudyGoalConfig(
          {
            uid: raiseStudent.uid,
            goalType: 'TIME',
            targetMinutes: 240,
            targetExercises: 15,
          },
          { nowOverride: dayToday }
        );
        assert.equal(raised.streakDays, 3, 'Existing 3-day streak ending yesterday stays intact');
        assert.equal(raised.dailyGoalProgress.dailyGoalMinutes, 30, 'Today stays at 30m until tomorrow');

        // Verify all 3 historical milestones remain intact in DB, analytics, trends, and achievements
        const [milestonesAfterRaise, analyticsAfterRaise, trendsAfterRaise, achAfterRaise] =
          await Promise.all([
            db
              .select()
              .from(dailyGoalMilestones)
              .where(eq(dailyGoalMilestones.profileUid, raiseStudent.uid)),
            getStudentProgressAnalytics(raiseStudent, 'month', dayToday),
            getDailyStudyGoalTrends(raiseStudent.uid, 14, dayToday),
            getStudentAchievements(raiseStudent.uid, 60, dayToday),
          ]);
        assert.equal(milestonesAfterRaise.length, 3, 'Historical milestones must never be deleted');
        assert.equal(analyticsAfterRaise.summary.studyStreakDays, 3);
        assert.equal(analyticsAfterRaise.summary.longestStreakDays, 3);
        assert.equal(achAfterRaise.summary.currentStreakDays, 3);
        assert.equal(achAfterRaise.summary.bestStreakInPeriod, 3);
        for (const dt of [dMinus3, dMinus2, dMinus1]) {
          const dk = getUtcDateKey(dt);
          assert.equal(
            trendsAfterRaise.points.find((p) => p.dateKey === dk)?.goalReached,
            true,
            `Historical date ${dk} must remain goalReached=true after raising future goal`
          );
        }

        // 9f. Exact UTC midnight boundary (23:59:59Z stays frozen at old target; 00:00:00Z activates new target)
        const justBeforeMidnight = new Date('2026-07-10T23:59:59.000Z');
        const exactMidnightNextDay = new Date('2026-07-11T00:00:00.000Z');
        const snapBeforeMid = await getDailyStudyGoalSnapshot(
          lowerStudent.uid,
          undefined,
          justBeforeMidnight
        );
        const snapAtMid = await getDailyStudyGoalSnapshot(
          lowerStudent.uid,
          undefined,
          exactMidnightNextDay
        );
        assert.equal(snapBeforeMid.dailyGoalMinutes, 90, '23:59:59Z must still use frozen 90m target');
        assert.equal(snapAtMid.dailyGoalMinutes, 15, '00:00:00Z next UTC day must activate 15m target');

        // 9g. Modifying goal AFTER today's milestone is already completed preserves today's milestone without duplicating notifications
        const alreadyDoneStudent = await createEphemeralStudent('goal-after-done', {
          dailyGoalMinutes: 30,
          studyStreakDays: 0,
        });
        const morningTime = new Date('2026-07-10T09:00:00.000Z');
        const afternoonTime = new Date('2026-07-10T15:00:00.000Z');
        const achievedToday = await persistStudyGoalProgress(
          {
            uid: alreadyDoneStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 35,
            label: 'Morning completed goal session',
          },
          { nowOverride: morningTime }
        );
        assert.equal(achievedToday.newlyReachedGoal, true);
        assert.equal(achievedToday.streakDays, 1);

        const changedAfterDone = await saveDailyStudyGoalConfig(
          {
            uid: alreadyDoneStudent.uid,
            goalType: 'TIME',
            targetMinutes: 180,
            targetExercises: 10,
          },
          { nowOverride: afternoonTime }
        );
        assert.equal(changedAfterDone.newlyReachedGoal, false);
        assert.equal(changedAfterDone.streakDays, 1, 'Today completed milestone streak must remain 1');
        assert.equal(changedAfterDone.dailyGoalProgress.dailyGoalMinutes, 30);
        assert.equal(changedAfterDone.dailyGoalProgress.goalReached, true);

        const [doneMilestones, doneNotifs] = await Promise.all([
          db
            .select()
            .from(dailyGoalMilestones)
            .where(eq(dailyGoalMilestones.profileUid, alreadyDoneStudent.uid)),
          db
            .select()
            .from(notifications)
            .where(eq(notifications.profileUid, alreadyDoneStudent.uid)),
        ]);
        assert.equal(doneMilestones.length, 1, 'Today milestone must remain intact (1 row)');
        assert.equal(doneNotifs.length, 1, 'No duplicate goal notification after changing goal');

        // 9h. Concurrent same-day goal updates converge cleanly without duplicate schedule rows or milestones
        const concGoalStudent = await createEphemeralStudent('goal-concurrent', {
          dailyGoalMinutes: 90,
          studyStreakDays: 0,
        });
        await persistStudyGoalProgress(
          {
            uid: concGoalStudent.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 25,
            label: 'Partial progress before concurrent goal updates',
          },
          { nowOverride: dayToday }
        );
        const concGoalUpdates = await Promise.all(
          [15, 20, 25, 30, 45].map((mins) =>
            saveDailyStudyGoalConfig(
              {
                uid: concGoalStudent.uid,
                goalType: 'TIME',
                targetMinutes: mins,
                targetExercises: 2,
              },
              { nowOverride: dayToday }
            )
          )
        );
        for (const upd of concGoalUpdates) {
          assert.equal(upd.newlyReachedGoal, false);
          assert.equal(upd.streakDays, 0);
          assert.equal(upd.effectiveFromDateUtc, tomorrowKey);
        }
        const concSchedules = await db
          .select()
          .from(dailyGoalSchedules)
          .where(eq(dailyGoalSchedules.profileUid, concGoalStudent.uid));
        assert.equal(
          concSchedules.length,
          2,
          'Concurrent same-day goal updates must converge to exactly 2 schedule rows (1970-01-01 + tomorrow)'
        );
        const concMilestones = await db
          .select()
          .from(dailyGoalMilestones)
          .where(eq(dailyGoalMilestones.profileUid, concGoalStudent.uid));
        assert.equal(concMilestones.length, 0);

        return 'Next-UTC-day goal activation, exact UTC midnight boundary, post-milestone change preservation, concurrent update safety, and historical milestone integrity verified';
      }
    );

    // -------------------------------------------------------------------------
    // TEST 10: Cross-Replica Study-Goal SSE via PostgreSQL LISTEN/NOTIFY
    // Covers: 2 live PG instances, opaque non-PII payload, DB authoritative fetch,
    // disconnect/reconnect recovery, duplicate dedup, missed-event reconciliation,
    // unauthorized stream rejection, cross-user isolation, graceful shutdown,
    // and concurrent write coalescing.
    // -------------------------------------------------------------------------
    await runTest(
      '10. Cross-Replica Study-Goal SSE (PostgreSQL LISTEN/NOTIFY, reconnect, dedup, auth isolation & shutdown)',
      async () => {
        const studentA = await createEphemeralStudent('sse-replica-a', { dailyGoalMinutes: 60 });
        const studentB = await createEphemeralStudent('sse-replica-b', { dailyGoalMinutes: 60 });

        type CapturedEvent = { id: string | null; data: any };
        const createMockSseResponse = () => {
          const chunks: string[] = [];
          const events: CapturedEvent[] = [];
          const mockRes: any = {
            writableEnded: false,
            destroyed: false,
            write(chunk: string) {
              if (this.writableEnded || this.destroyed) {
                throw new Error('Write after end');
              }
              chunks.push(chunk);
              let id: string | null = null;
              let dataStr: string | null = null;
              for (const line of chunk.split('\n')) {
                if (line.startsWith('id: ')) id = line.slice(4).trim();
                if (line.startsWith('data: ')) dataStr = line.slice(6).trim();
              }
              if (dataStr) {
                events.push({ id, data: JSON.parse(dataStr) });
              }
              return true;
            },
            end() {
              this.writableEnded = true;
            },
          };
          return { mockRes, chunks, events };
        };

        const waitFor = async (predicate: () => boolean, timeoutMs = 4000, label = 'condition') => {
          const deadline = Date.now() + timeoutMs;
          while (Date.now() < deadline) {
            if (predicate()) return;
            await new Promise((r) => setTimeout(r, 25));
          }
          throw new Error(`Timed out waiting for ${label}`);
        };

        // 10a. Two independent server replicas over real PostgreSQL LISTEN/NOTIFY
        const testChannel = `fahamni_sse_test_${crypto.randomBytes(4).toString('hex')}`;
        const capturedNotifyPayloads: string[] = [];
        const hubA = createStudyGoalSseHub({
          instanceId: 'replica-a',
          channel: testChannel,
          publishNotify: async (ch, payload) => {
            capturedNotifyPayloads.push(payload);
            const { sql } = await import('drizzle-orm');
            await db.execute(sql`SELECT pg_notify(${ch}, ${payload})`);
          },
        });
        const hubB = createStudyGoalSseHub({
          instanceId: 'replica-b',
          channel: testChannel,
        });

        try {
          const startedA = await hubA.startListener();
          const startedB = await hubB.startListener();
          assert.equal(startedA, true, 'Replica A LISTEN connection must connect');
          assert.equal(startedB, true, 'Replica B LISTEN connection must connect');
          assert.equal(hubA.isListenerConnected(), true);
          assert.equal(hubB.isListenerConnected(), true);

          // Student A connects to Replica B; Student B also connects to Replica B (cross-user isolation check)
          const streamAOnB = createMockSseResponse();
          const streamBOnB = createMockSseResponse();
          hubB.registerStream(studentA.uid, streamAOnB.mockRes);
          hubB.registerStream(studentB.uid, streamBOnB.mockRes);

          // Write handled by Replica A -> persists to PostgreSQL, then hubA broadcasts via PG NOTIFY
          await persistStudyGoalProgress({
            uid: studentA.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 25,
            label: 'Cross-replica SSE live write',
          });
          await hubA.broadcastUpdate(studentA.uid);

          // Verify Replica B receives authoritative snapshot from PostgreSQL
          await waitFor(
            () => streamAOnB.events.some((e) => e.data?.loggedMinutesToday >= 25),
            4000,
            'cross-replica SSE delivery to Student A on Replica B'
          );
          const deliveredA = streamAOnB.events[streamAOnB.events.length - 1];
          assert.equal(deliveredA.data.loggedMinutesToday, 25);
          assert.equal(deliveredA.data.dailyGoalMinutes, 60);

          // Verify opaque NOTIFY payload contains NO raw UID and NO study details
          assert.ok(capturedNotifyPayloads.length >= 1, 'Expected at least one NOTIFY payload');
          const rawNotify = capturedNotifyPayloads[capturedNotifyPayloads.length - 1];
          assert.equal(rawNotify.includes(studentA.uid), false, 'NOTIFY payload must NEVER contain raw UID');
          assert.equal(rawNotify.includes('loggedMinutesToday'), false, 'NOTIFY payload must NEVER carry sensitive study data');
          assert.equal(
            rawNotify.includes(computeOpaqueRecipientTag(studentA.uid)),
            true,
            'NOTIFY payload must carry opaque SHA-256 recipientTag'
          );

          // Cross-user isolation: Student B stream on Replica B must receive ZERO events from Student A
          assert.equal(
            streamBOnB.events.length,
            0,
            'Student B must NEVER receive Student A study-goal SSE events'
          );

          // 10b. Duplicate event delivery deduplication
          const beforeDupCount = streamAOnB.events.length;
          const dupEventId = crypto.randomUUID();
          const dupSignal = JSON.stringify({
            v: 1,
            eventId: dupEventId,
            originInstanceId: 'replica-c',
            recipientTag: computeOpaqueRecipientTag(studentA.uid),
          });
          const firstHandled = await hubB.handleIncomingSignalPayload(dupSignal);
          const secondHandled = await hubB.handleIncomingSignalPayload(dupSignal);
          assert.equal(firstHandled, true, 'First delivery of eventId must be handled');
          assert.equal(secondHandled, false, 'Duplicate delivery of same eventId must be ignored');
          assert.equal(streamAOnB.events.length, beforeDupCount + 1, 'Duplicate signal must emit only once');

          // Self-origin echo must also be ignored
          const selfEchoHandled = await hubB.handleIncomingSignalPayload(
            JSON.stringify({
              v: 1,
              eventId: crypto.randomUUID(),
              originInstanceId: 'replica-b',
              recipientTag: computeOpaqueRecipientTag(studentA.uid),
            })
          );
          assert.equal(selfEchoHandled, false, 'Self-origin NOTIFY echo must be ignored');

          // 10c. Concurrent updates converge cleanly to latest authoritative PostgreSQL state
          await Promise.all([
            persistStudyGoalProgress({
              uid: studentA.uid,
              activityType: 'STUDY_SESSION',
              durationMinutes: 10,
              label: 'Concurrent update 1',
            }),
            persistStudyGoalProgress({
              uid: studentA.uid,
              activityType: 'STUDY_SESSION',
              durationMinutes: 15,
              label: 'Concurrent update 2',
            }),
          ]);
          await Promise.all([
            hubA.broadcastUpdate(studentA.uid),
            hubA.broadcastUpdate(studentA.uid),
            hubA.broadcastUpdate(studentA.uid),
          ]);
          await waitFor(
            () => streamAOnB.events.some((e) => e.data?.loggedMinutesToday === 50),
            4000,
            'converged concurrent update snapshot (50m)'
          );
          const latestConc = streamAOnB.events[streamAOnB.events.length - 1];
          assert.equal(latestConc.data.loggedMinutesToday, 50, 'Concurrent updates must converge to authoritative 50m');
        } finally {
          // 10d. Graceful shutdown closes streams, UNLISTENs, and releases PG client cleanly
          const shutdownA = await hubA.shutdown();
          const shutdownB = await hubB.shutdown();
          assert.equal(shutdownA.closedStreams, 0);
          assert.equal(shutdownB.closedStreams, 2, 'Shutdown must close all 2 active streams on Replica B');
          assert.equal(hubA.isListenerConnected(), false);
          assert.equal(hubB.isListenerConnected(), false);
          assert.equal(hubB.getActiveStreamCount(), 0);
          assert.equal(hubB.getActiveUserCount(), 0);
        }

        // 10e. Listener disconnection, missed-event outage, and automatic reconnect reconciliation
        class FakeListenClient extends EventEmitter implements PgListenClientLike {
          connected = false;
          ended = false;
          queries: string[] = [];
          async connect() {
            this.connected = true;
          }
          async query(text: string) {
            this.queries.push(text);
            return {};
          }
          async end() {
            this.ended = true;
            this.connected = false;
          }
        }

        const createdClients: FakeListenClient[] = [];
        let allowReconnect = false;
        const hubReconnect = createStudyGoalSseHub({
          instanceId: 'replica-reconnect',
          channel: testChannel,
          reconnectBaseMs: 25,
          reconnectMaxMs: 50,
          createListenClient: () => {
            const c = new FakeListenClient();
            const isReconnectAttempt = createdClients.length >= 1;
            if (isReconnectAttempt) {
              const origConnect = c.connect.bind(c);
              c.connect = async () => {
                if (!allowReconnect) {
                  throw new Error('simulated PG still unreachable during outage');
                }
                return origConnect();
              };
            }
            createdClients.push(c);
            return c;
          },
        });

        try {
          const ok = await hubReconnect.startListener();
          assert.equal(ok, true);
          assert.equal(createdClients.length, 1);
          assert.equal(createdClients[0].queries.some((q) => q.startsWith('LISTEN')), true);

          const reconStream = createMockSseResponse();
          hubReconnect.registerStream(studentA.uid, reconStream.mockRes);

          // Simulate DB listener drop (network reset) while DB is unreachable for LISTEN
          const firstClient = createdClients[0];
          firstClient.emit('error', new Error('simulated PG connection reset'));
          assert.equal(hubReconnect.isListenerConnected(), false, 'Listener must mark disconnected on error');
          assert.equal(firstClient.ended, true, 'Disconnected PG client must be cleanly ended');
          assert.equal(firstClient.listenerCount('notification'), 0, 'Disconnected client must detach notification listener');

          // While listener is disconnected, commit a missed write directly to PostgreSQL (+10m -> 60m)
          await persistStudyGoalProgress({
            uid: studentA.uid,
            activityType: 'STUDY_SESSION',
            durationMinutes: 10,
            label: 'Missed event during PG listener outage',
          });

          // Now restore PG listener connectivity so reconnect succeeds and reconciles missed state
          allowReconnect = true;

          // Wait for automatic reconnect + authoritative DB reconciliation
          await waitFor(
            () =>
              hubReconnect.isListenerConnected() &&
              createdClients.length >= 2 &&
              reconStream.events.some((e) => e.data?.loggedMinutesToday === 60),
            3000,
            'automatic PG listener reconnect & missed-event recovery'
          );
          const recovered = reconStream.events[reconStream.events.length - 1];
          assert.equal(recovered.data.loggedMinutesToday, 60, 'Missed update during outage must be recovered from DB');
          assert.equal(recovered.data.goalReached, true);

          const shutRes = await hubReconnect.shutdown();
          assert.equal(shutRes.closedStreams, 1);
          const lastClient = createdClients[createdClients.length - 1];
          assert.equal(lastClient.queries.some((q) => q.startsWith('UNLISTEN')), true, 'Shutdown must send UNLISTEN');
          assert.equal(lastClient.ended, true, 'Shutdown must close PG client');
          assert.equal(lastClient.listenerCount('notification'), 0, 'Zero leaked notification listeners after shutdown');
        } finally {
          await hubReconnect.shutdown();
        }

        // 10f. Unauthorized subscription check on real Express SSE route (/api/dashboard/daily-goal/stream)
        const testApp = express();
        registerStudentDashboardAndExamRoutes(testApp, { requireAuth });
        const srv = await new Promise<http.Server>((resolve) => {
          const s = testApp.listen(0, '127.0.0.1', () => resolve(s));
        });
        try {
          const addr = srv.address() as { port: number };
          const unauthRes = await fetch(`http://127.0.0.1:${addr.port}/api/dashboard/daily-goal/stream`);
          assert.equal(unauthRes.status, 401, 'Unauthenticated SSE subscription must be rejected with 401');
          const bogusTokenRes = await fetch(`http://127.0.0.1:${addr.port}/api/dashboard/daily-goal/stream`, {
            headers: { Authorization: 'Bearer forged-invalid-jwt' },
          });
          assert.equal(bogusTokenRes.status, 401, 'Forged Bearer token on SSE stream must be rejected with 401');
        } finally {
          await new Promise<void>((resolve) => srv.close(() => resolve()));
        }

        return 'Cross-replica PG LISTEN/NOTIFY delivery, opaque non-PII routing, disconnect/reconnect missed-event recovery, dedup, 401 auth boundary, cross-user isolation, concurrent coalescing, and clean shutdown verified';
      }
    );

    console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===`);
    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await cleanup();
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((err) => {
    console.error('Fatal test runner error:', err);
    process.exit(1);
  });
