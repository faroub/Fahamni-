import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { and, asc, desc, eq, ne } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  courses,
  exercises,
  lessons,
  profiles,
  quizAnswers,
  quizAttempts,
  studentProfiles,
  studentProgress,
  subjects,
} from '../db/schema.ts';
import { DAILY_GOAL_CONFIG_TAG } from '../db/dashboard.ts';
import { DailyAiUsage, executeWithAiQuota } from './aiQuotaService.ts';
import {
  buildHardenedSystemInstruction,
  createPromptBoundaryNonce,
  defaultGeminiConcurrencyLimiter,
  GEMINI_TIMEOUT_TEXT_MS,
  parseAndValidateAiJson,
  studyCompanionOutputSchema,
  wrapUntrustedContent,
} from './aiSecurityService.ts';

const COMPANION_MODEL = 'gemini-4-hydrogen';
const CACHE_TTL_MS = 10 * 60 * 1000;

export interface StudyCompanionRecommendation {
  subjectName: string;
  arabicSubject: string;
  subTopicTitle: string;
  arabicSubTopic: string;
  priorityReason: string;
  studyActionPlan: string;
  keyFormulaOrConcept: string;
  estimatedMinutes: number;
  priorityBadgeLabel: string;
  tutorPrompt: string;
}

export interface StudyCompanionTelemetrySummary {
  trackedSubjectsCount: number;
  lowestMasterySubject: string | null;
  lowestMasteryPercent: number | null;
  recentQuizCount: number;
  avgAccuracyPercent: number | null;
  weakTagsDetected: string[];
}

export interface StudyCompanionPayload {
  recommendation: StudyCompanionRecommendation;
  telemetrySummary: StudyCompanionTelemetrySummary;
  generatedAt: string;
  fromCache: boolean;
  usage?: DailyAiUsage;
}

interface CompanionCacheEntry {
  signature: string;
  generatedAtMs: number;
  payload: StudyCompanionPayload;
}

const companionCache = new Map<string, CompanionCacheEntry>();

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isStudySessionTag(tag: string): boolean {
  return tag.startsWith('STUDY_SESSION:') || tag === DAILY_GOAL_CONFIG_TAG;
}

export async function generateStudyCompanionRecommendation(params: {
  uid: string;
  forceRefresh?: boolean;
  idempotencyKey?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
  aiClient?: { models: { generateContent: (args: any) => Promise<{ text?: string }> } };
}): Promise<StudyCompanionPayload> {
  const { uid, forceRefresh = false, idempotencyKey, signal, timeoutMs, aiClient } = params;

  const [accountRows, progressRows, attemptRows, wrongAnswerRows, catalogLessons] = await Promise.all([
    db
      .select({
        fullName: profiles.fullName,
        preferredLang: profiles.preferredLang,
        educationLevel: studentProfiles.educationLevel,
        academicYear: studentProfiles.academicYear,
        branch: studentProfiles.branch,
        targetGrade: studentProfiles.targetGrade,
      })
      .from(profiles)
      .leftJoin(studentProfiles, eq(profiles.uid, studentProfiles.profileUid))
      .where(eq(profiles.uid, uid))
      .limit(1),
    db
      .select({
        id: studentProgress.id,
        subjectName: subjects.name,
        subjectArabic: subjects.arabicName,
        coefficient: subjects.coefficient,
        lessonTitle: lessons.title,
        masteryPercent: studentProgress.masteryPercent,
        studyMinutes: studentProgress.studyMinutes,
        status: studentProgress.status,
        weakTopicTag: studentProgress.weakTopicTag,
        updatedAt: studentProgress.updatedAt,
      })
      .from(studentProgress)
      .leftJoin(subjects, eq(studentProgress.subjectId, subjects.id))
      .leftJoin(lessons, eq(studentProgress.lessonId, lessons.id))
      .where(
        and(
          eq(studentProgress.profileUid, uid),
          ne(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
        )
      )
      .orderBy(asc(studentProgress.masteryPercent), desc(studentProgress.updatedAt))
      .limit(25),
    db
      .select({
        id: quizAttempts.id,
        subjectName: quizAttempts.subjectName,
        attemptType: quizAttempts.attemptType,
        score: quizAttempts.score,
        maxScore: quizAttempts.maxScore,
        accuracyPercent: quizAttempts.accuracyPercent,
        weakTopicsJson: quizAttempts.weakTopicsJson,
        completedAt: quizAttempts.completedAt,
      })
      .from(quizAttempts)
      .where(eq(quizAttempts.profileUid, uid))
      .orderBy(desc(quizAttempts.completedAt))
      .limit(15),
    db
      .select({
        isCorrect: quizAnswers.isCorrect,
        sourceTag: exercises.sourceTag,
        promptText: exercises.promptText,
        subjectName: subjects.name,
      })
      .from(quizAnswers)
      .innerJoin(quizAttempts, eq(quizAnswers.attemptId, quizAttempts.id))
      .leftJoin(exercises, eq(quizAnswers.exerciseId, exercises.id))
      .leftJoin(subjects, eq(exercises.subjectId, subjects.id))
      .where(eq(quizAttempts.profileUid, uid))
      .orderBy(desc(quizAnswers.createdAt))
      .limit(20),
    db
      .select({
        lessonTitle: lessons.title,
        courseTitle: courses.title,
        subjectName: subjects.name,
        coefficient: subjects.coefficient,
      })
      .from(lessons)
      .innerJoin(courses, eq(lessons.courseId, courses.id))
      .leftJoin(subjects, eq(courses.subjectId, subjects.id))
      .where(eq(lessons.isPublished, true))
      .orderBy(asc(courses.sortOrder), asc(lessons.sortOrder))
      .limit(20),
  ]);

  const student = accountRows[0];
  if (!student) {
    throw new Error('Student profile not found.');
  }

  const academicProgressRows = progressRows.filter(
    (row) => !isStudySessionTag(row.weakTopicTag || '')
  );

  // Build deterministic cache signature from student_progress & quiz_attempts telemetry
  const latestProgMs = academicProgressRows.reduce(
    (max, r) => Math.max(max, r.updatedAt ? r.updatedAt.getTime() : 0),
    0
  );
  const latestAttemptMs = attemptRows.reduce(
    (max, r) => Math.max(max, r.completedAt ? r.completedAt.getTime() : 0),
    0
  );
  const signature = `${student.educationLevel}|${student.branch}|${student.preferredLang}|p:${academicProgressRows.length}:${latestProgMs}|q:${attemptRows.length}:${latestAttemptMs}`;

  const cached = companionCache.get(uid);
  if (
    !forceRefresh &&
    cached &&
    cached.signature === signature &&
    Date.now() - cached.generatedAtMs < CACHE_TTL_MS
  ) {
    return {
      ...cached.payload,
      fromCache: true,
    };
  }

  // Aggregate subject-level mastery from student_progress
  const subjectAggMap = new Map<
    string,
    {
      subjectName: string;
      arabicName: string;
      coefficient: number;
      masterySum: number;
      count: number;
      studyMinutes: number;
      weakTags: Set<string>;
      lessons: string[];
    }
  >();

  for (const row of academicProgressRows) {
    const subj = row.subjectName || 'Mathématiques';
    const existing = subjectAggMap.get(subj) ?? {
      subjectName: subj,
      arabicName: row.subjectArabic || subj,
      coefficient: row.coefficient ?? 5,
      masterySum: 0,
      count: 0,
      studyMinutes: 0,
      weakTags: new Set<string>(),
      lessons: [],
    };
    existing.masterySum += row.masteryPercent;
    existing.count += 1;
    existing.studyMinutes += row.studyMinutes;
    if (row.weakTopicTag && !isStudySessionTag(row.weakTopicTag)) {
      existing.weakTags.add(row.weakTopicTag);
    }
    if (row.lessonTitle && !existing.lessons.includes(row.lessonTitle)) {
      existing.lessons.push(row.lessonTitle);
    }
    subjectAggMap.set(subj, existing);
  }

  const subjectMasterySummary = Array.from(subjectAggMap.values())
    .map((entry) => ({
      subjectName: entry.subjectName,
      arabicName: entry.arabicName,
      coefficient: entry.coefficient,
      avgMasteryPercent: Math.round(entry.masterySum / Math.max(1, entry.count)),
      studyMinutes: entry.studyMinutes,
      weakTags: Array.from(entry.weakTags),
      trackedLessons: entry.lessons.slice(0, 4),
    }))
    .sort((a, b) => {
      const priorityA = (100 - a.avgMasteryPercent) * Math.max(1, a.coefficient);
      const priorityB = (100 - b.avgMasteryPercent) * Math.max(1, b.coefficient);
      return priorityB - priorityA;
    });

  const weakTagsDetected = Array.from(
    new Set([
      ...academicProgressRows
        .map((r) => r.weakTopicTag)
        .filter((tag) => Boolean(tag) && !isStudySessionTag(tag)),
      ...attemptRows.flatMap((a) => a.weakTopicsJson ?? []),
      ...wrongAnswerRows
        .filter((w) => !w.isCorrect && w.sourceTag)
        .map((w) => w.sourceTag as string),
    ])
  ).slice(0, 8);

  const avgAccuracyPercent =
    attemptRows.length > 0
      ? Math.round(
          attemptRows.reduce((acc, row) => acc + row.accuracyPercent, 0) / attemptRows.length
        )
      : null;

  const lowestSubjectEntry = subjectMasterySummary[0] ?? null;

  const telemetrySummary: StudyCompanionTelemetrySummary = {
    trackedSubjectsCount: subjectMasterySummary.length,
    lowestMasterySubject: lowestSubjectEntry?.subjectName ?? null,
    lowestMasteryPercent: lowestSubjectEntry?.avgMasteryPercent ?? null,
    recentQuizCount: attemptRows.length,
    avgAccuracyPercent,
    weakTagsDetected,
  };

  const recentMissedQuestions = wrongAnswerRows
    .filter((w) => !w.isCorrect && w.promptText)
    .slice(0, 4)
    .map((w) => ({
      subject: w.subjectName || 'General',
      tag: w.sourceTag || 'Practice',
      snippet: (w.promptText || '').slice(0, 140),
    }));

  const preferredUiLang =
    student.preferredLang === 'ar'
      ? 'Arabic (with crisp French mathematical terms where standard in Algerian BAC/BEM)'
      : student.preferredLang === 'fr'
        ? 'French (with Algerian BAC/BEM/University terminology)'
        : 'English (clear academic English with Algerian BAC/BEM context)';

  const promptPayload = {
    studentProfile: {
      educationLevel: student.educationLevel ?? 'BAC',
      academicYear: student.academicYear ?? '3AS',
      branch: student.branch ?? 'Sciences Expérimentales',
      targetGradeOutOf20: student.targetGrade ?? 16.5,
      responseLanguage: preferredUiLang,
    },
    studentProgressBySubject: subjectMasterySummary,
    recentQuizAttempts: attemptRows.slice(0, 8).map((a) => ({
      subject: a.subjectName,
      type: a.attemptType,
      score: `${a.score}/${a.maxScore}`,
      accuracyPercent: a.accuracyPercent,
      weakTopics: a.weakTopicsJson,
    })),
    recentMissedPracticeItems: recentMissedQuestions,
    availableCurriculumLessons: catalogLessons.slice(0, 10),
  };

  const quotaExecution = await executeWithAiQuota({
    uid,
    endpoint: '/api/dashboard/study-companion',
    idempotencyKey,
    requestPayloadForHash: { signature, forceRefresh },
    modelName: COMPANION_MODEL,
    timeoutMs: timeoutMs ?? GEMINI_TIMEOUT_TEXT_MS,
    signal,
    metadata: { forceRefresh, trackedSubjectsCount: subjectMasterySummary.length },
    run: async (ctx) =>
      defaultGeminiConcurrencyLimiter.run(
        uid,
        async () => {
          ctx.assertNotCancelled();
          const ai = aiClient ?? getGeminiClient();
          const nonce = createPromptBoundaryNonce();
          const wrappedTelemetry = wrapUntrustedContent(
            'STUDENT_TELEMETRY_JSON',
            JSON.stringify(promptPayload, null, 2),
            nonce
          );
          const contents = `Analyze this Algerian student's real student_progress mastery data and past quiz performance, then recommend EXACTLY ONE specific, high-priority sub-topic to focus on next.

${wrappedTelemetry}

Instructions:
- Pick ONE very specific, actionable sub-topic (not just a broad subject name — pinpoint the exact theorem, chapter skill, reaction type, or method).
- Prioritize subjects/topics with lower masteryPercent, lower recent quiz accuracy, high exam coefficient, or missed practice tags. If telemetry is sparse, choose the highest-yield foundational sub-topic for their branch (${student.branch ?? 'Sciences Expérimentales'}, ${student.educationLevel ?? 'BAC'}).
- Write priorityReason, studyActionPlan, and subTopicTitle in ${preferredUiLang}.
- Keep priorityReason strictly grounded in the numbers/tags shown in Student Telemetry JSON (do not invent fake quiz scores).
- Include one crisp formula or core rule in keyFormulaOrConcept (use $...$ inline LaTeX only for math/science formulas).
- Provide a concise priorityBadgeLabel (e.g., "42% Mastery · Coeff 5" or "High-Yield Focus").
- Provide a ready-to-run tutorPrompt in French/Arabic asking the AI tutor to teach this exact sub-topic with a mini BAC/BEM exercise.`;

          const response = await ai.models.generateContent({
            model: COMPANION_MODEL,
            contents,
            config: {
              abortSignal: ctx.signal,
              systemInstruction: buildHardenedSystemInstruction(
                'You are FAHAMNI Study Companion, a diagnostic academic advisor for Algerian BAC, BEM, and University students. Output strictly valid JSON matching the schema.',
                nonce
              ),
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  subjectName: { type: Type.STRING },
                  arabicSubject: { type: Type.STRING },
                  subTopicTitle: { type: Type.STRING },
                  arabicSubTopic: { type: Type.STRING },
                  priorityReason: { type: Type.STRING },
                  studyActionPlan: { type: Type.STRING },
                  keyFormulaOrConcept: { type: Type.STRING },
                  estimatedMinutes: { type: Type.INTEGER },
                  priorityBadgeLabel: { type: Type.STRING },
                  tutorPrompt: { type: Type.STRING },
                },
                required: [
                  'subjectName',
                  'arabicSubject',
                  'subTopicTitle',
                  'arabicSubTopic',
                  'priorityReason',
                  'studyActionPlan',
                  'keyFormulaOrConcept',
                  'estimatedMinutes',
                  'priorityBadgeLabel',
                  'tutorPrompt',
                ],
              },
            },
          });

          ctx.assertNotCancelled();
          const validated = parseAndValidateAiJson(response.text, studyCompanionOutputSchema, {
            endpoint: '/api/dashboard/study-companion',
          });

          const recommendation: StudyCompanionRecommendation = {
            ...validated,
            estimatedMinutes: Math.max(10, Math.min(45, validated.estimatedMinutes)),
          };

          return {
            data: recommendation,
            tokenEstimate: Math.ceil((contents.length + (response.text?.length ?? 0)) / 4),
          };
        },
        ctx.signal
      ),
  });

  const generatedAt = new Date().toISOString();
  const payload: StudyCompanionPayload = {
    recommendation: quotaExecution.data,
    telemetrySummary,
    generatedAt,
    fromCache: false,
    usage: quotaExecution.usage,
  };

  if (!signal?.aborted) {
    companionCache.set(uid, {
      signature,
      generatedAtMs: Date.now(),
      payload,
    });
  }

  return payload;
}
