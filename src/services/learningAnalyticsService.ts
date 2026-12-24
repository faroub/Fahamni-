import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  aiConversations,
  aiMessages,
  courses,
  dailyGoalMilestones,
  dailyGoalSchedules,
  dailyStudyTasks,
  exams,
  learningActivityEvents,
  lessons,
  quizAttempts,
  studentProgress,
  subjects,
} from '../db/schema.ts';

// ============================================================================
// CANONICAL CONSTANTS & DOCUMENTED FORMULAS
// ============================================================================

export const ESTIMATED_MINUTES_PER_AI_EXCHANGE = 4;
export const MAX_TASK_CREDITED_MINUTES = 60;

/**
 * Upper bound on AI-message rows scanned when estimating AI tutor activity.
 * This is an approximation (used for streaks/quotas), so capping rows prevents
 * unbounded memory/CPU for power users with large conversation histories.
 */
export const AI_ACTIVITY_ESTIMATE_ROW_LIMIT = 2000;
export const BASELINE_GOAL_EFFECTIVE_DATE_UTC = '1970-01-01';

export const VERIFIED_GRADED_ATTEMPT_TYPES = [
  'MCQ',
  'TRUE_FALSE',
  'PROBLEM_SOLVING',
  'TIMED_MOCK',
  'PRACTICE',
] as const;

export type VerifiedGradedAttemptType = (typeof VERIFIED_GRADED_ATTEMPT_TYPES)[number];

export type LearningActivityType =
  | 'EXERCISE_ATTEMPT'
  | 'MOCK_EXAM'
  | 'LESSON_STUDY'
  | 'EXAM_REVIEW'
  | 'STUDY_SESSION'
  | 'MANUAL_EXERCISE'
  | 'DAILY_TASK';

export type LearningActivitySourceTable =
  | 'quiz_attempts'
  | 'student_progress'
  | 'daily_study_tasks';

export const DAILY_GOAL_CONFIG_TAG = 'DAILY_GOAL_CONFIG';
export const MANUAL_EXERCISE_TAG_PREFIX = 'MANUAL_EXERCISE:';
export const STUDY_SESSION_TAG_PREFIX = 'STUDY_SESSION:';

export interface AnalyticsMetricFormulaDoc {
  id: string;
  metric: string;
  formula: string;
  sourceOfTruth: string;
  dateBoundary: string;
}

export const ANALYTICS_METRIC_FORMULAS: AnalyticsMetricFormulaDoc[] = [
  {
    id: 'actual_study_time',
    metric: 'Temps d’étude réel (Actual Study Time)',
    formula:
      'Somme unique de duration_minutes sur learning_activity_events (tentatives notées, examens blancs, deltas de leçons, sessions manuelles, tâches complétées) avec réconciliation sans doublon des données historiques. Durée d’une tentative = max(1, round(duration_seconds / 60)) si > 0.',
    sourceOfTruth: 'learning_activity_events (réconcilié avec quiz_attempts, student_progress hors agrégats matière, daily_study_tasks)',
    dateBoundary: 'Journées calendaires UTC (00:00:00Z – 23:59:59Z)',
  },
  {
    id: 'estimated_ai_time',
    metric: 'Temps IA estimé (Estimated AI Interaction Time)',
    formula: `Nombre de réponses générées par l’IA (role = 'assistant' AND is_ai_generated = true) × ${ESTIMATED_MINUTES_PER_AI_EXCHANGE} min. Toujours rapporté séparément du temps d’étude réel ; les messages de bienvenue ne sont jamais comptés.`,
    sourceOfTruth: 'ai_messages JOIN ai_conversations (is_ai_generated = true)',
    dateBoundary: 'Journées calendaires UTC (created_at)',
  },
  {
    id: 'overall_accuracy',
    metric: 'Précision globale (Overall Accuracy)',
    formula:
      'round((Σ score / Σ max_score) × 100) sur l’ensemble des tentatives vérifiées (MCQ, TRUE_FALSE, PROBLEM_SOLVING, TIMED_MOCK, PRACTICE).',
    sourceOfTruth: 'quiz_attempts (types vérifiés uniquement)',
    dateBoundary: 'Fenêtre temporelle UTC sélectionnée (alignée à 00:00:00Z)',
  },
  {
    id: 'subject_mastery',
    metric: 'Maîtrise par matière (Subject Mastery)',
    formula:
      'Si tentatives notées et leçons publiées existent : round(0.80 × précision_pondérée_points + 0.20 × taux_complétion_leçons). Sinon précision_pondérée_points seule, ou taux_complétion_leçons seul.',
    sourceOfTruth: 'quiz_attempts (mappées par matière canonique) + student_progress (leçons publiées)',
    dateBoundary: 'Cumul sur la fenêtre ou global selon la vue',
  },
  {
    id: 'predicted_grade',
    metric: 'Note prévue /20 (Predicted BAC/BEM Grade)',
    formula:
      'Moyenne pondérée par coefficients : clamp(0, 20, round2((Σ (note_matière_20 × coeff) / Σ coeff) + min(0.5, examens_maîtrisés × 0.15))). Retourne null s’il n’existe aucune tentative notée vérifiée.',
    sourceOfTruth: 'quiz_attempts (types vérifiés) + subjects.coefficient + examens publiés maîtrisés',
    dateBoundary: 'Fenêtre temporelle sélectionnée (UTC)',
  },
  {
    id: 'streaks',
    metric: 'Série quotidienne & record (Daily & Best Streak)',
    formula:
      'Suite consécutive de jours UTC où l’objectif quotidien (temps ou exercices) est atteint. Active uniquement si aujourd’hui ou hier (UTC) a validé l’objectif ; retombe à 0 après un jour manqué tout en conservant le record historique.',
    sourceOfTruth: 'daily_goal_milestones ∪ jours UTC validés depuis learning_activity_events',
    dateBoundary: 'Journées calendaires UTC (YYYY-MM-DD)',
  },
  {
    id: 'weekly_bars',
    metric: 'Répartition hebdomadaire (Sam – Ven)',
    formula:
      'Temps d’étude réel par jour de la semaine algérienne en cours (Samedi 00:00Z → Vendredi 23:59Z), séparé du temps IA estimé, directement comparable à l’objectif hebdomadaire (7 × objectif quotidien).',
    sourceOfTruth: 'learning_activity_events + ai_messages (is_ai_generated = true)',
    dateBoundary: 'Semaine algérienne courante en UTC (Sam → Ven)',
  },
  {
    id: 'mock_exam_stats',
    metric: 'Statistiques Examens Blancs (Mock Exams)',
    formula:
      'Nombre de sessions TIMED_MOCK soumises, moyenne /20, meilleure note /20, dernière note /20 et minutes réelles cumulées.',
    sourceOfTruth: "quiz_attempts (attempt_type = 'TIMED_MOCK')",
    dateBoundary: 'Fenêtre temporelle UTC sélectionnée',
  },
];

// ============================================================================
// DETERMINISTIC UTC DATE BOUNDARY HELPERS
// ============================================================================

export function getUtcDateKey(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function getUtcDayStart(date: Date = new Date()): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0));
}

export function addUtcDays(date: Date, deltaDays: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCDate(copy.getUTCDate() + deltaDays);
  return copy;
}

export function parseUtcDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map((n) => Number(n));
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1, 0, 0, 0, 0));
}

/**
 * Midnight-aligned inclusive UTC window of `days` calendar days ending today (UTC).
 * Example: days = 7 on 2026-11-30 returns 2026-11-24T00:00:00.000Z (7 full UTC days: 24..30).
 */
export function getInclusiveUtcWindowStart(days: number, now: Date = new Date()): Date {
  const safeDays = Math.max(1, Math.min(366, Math.round(days)));
  return addUtcDays(getUtcDayStart(now), -(safeDays - 1));
}

/**
 * Algerian academic week starts Saturday 00:00:00Z and ends Friday 23:59:59Z.
 */
export function getAlgerianWeekStartUtc(now: Date = new Date()): Date {
  const dayStart = getUtcDayStart(now);
  const offsetFromSaturday = (dayStart.getUTCDay() + 1) % 7; // Sat=0, Sun=1, ..., Fri=6
  return addUtcDays(dayStart, -offsetFromSaturday);
}

/**
 * ISO week starts Monday 00:00:00Z (used for weekly competitive leaderboard resets).
 */
export function getIsoWeekStartUtc(now: Date = new Date()): Date {
  const dayStart = getUtcDayStart(now);
  const offsetFromMonday = (dayStart.getUTCDay() + 6) % 7; // Mon=0, ..., Sun=6
  return addUtcDays(dayStart, -offsetFromMonday);
}

/**
 * Canonical conversion from recorded attempt duration in seconds to recorded study minutes.
 * Eliminates historical drift between 3-min floor, 1-min floor, and raw rounding across views.
 */
export function durationSecondsToRecordedMinutes(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
    return 0;
  }
  return Math.max(1, Math.min(360, Math.round(durationSeconds / 60)));
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// ============================================================================
// TRANSACTIONAL SINGLE-SOURCE-OF-TRUTH WRITERS
// ============================================================================

type DbExecutor = Pick<typeof db, 'insert' | 'delete' | 'select'>;

export interface RecordLearningActivityInput {
  profileUid: string;
  activityType: LearningActivityType;
  sourceTable: LearningActivitySourceTable;
  sourceId: string | number;
  subjectId?: number | null;
  examId?: number | null;
  lessonId?: number | null;
  durationMinutes: number;
  exerciseCountDelta?: 0 | 1;
  label?: string;
  idempotencyKey: string;
  occurredAt?: Date;
}

/**
 * Atomically records a single timestamped study activity event inside an existing transaction.
 * Duplicate retries with the same (profile_uid, idempotency_key) are safely ignored at the DB level.
 */
export async function recordLearningActivityEventInTx(
  tx: DbExecutor,
  input: RecordLearningActivityInput
): Promise<boolean> {
  const safeDuration = Math.max(0, Math.min(360, Math.round(input.durationMinutes || 0)));
  const safeExerciseDelta: 0 | 1 = input.exerciseCountDelta === 1 ? 1 : 0;
  if (safeDuration === 0 && safeExerciseDelta === 0) {
    return false;
  }

  const occurredAt = input.occurredAt ?? new Date();
  const activityDateUtc = getUtcDateKey(occurredAt);

  const inserted = await tx
    .insert(learningActivityEvents)
    .values({
      profileUid: input.profileUid,
      activityType: input.activityType,
      sourceTable: input.sourceTable,
      sourceId: String(input.sourceId),
      subjectId: input.subjectId ?? null,
      examId: input.examId ?? null,
      lessonId: input.lessonId ?? null,
      durationMinutes: safeDuration,
      exerciseCountDelta: safeExerciseDelta,
      label: (input.label ?? '').trim().slice(0, 200),
      idempotencyKey: input.idempotencyKey.trim().slice(0, 160),
      occurredAt,
      activityDateUtc,
    })
    .onConflictDoNothing({
      target: [learningActivityEvents.profileUid, learningActivityEvents.idempotencyKey],
    })
    .returning({ id: learningActivityEvents.id });

  return inserted.length > 0;
}

/**
 * Removes a reversible activity event (e.g., when a student unchecks a daily study task)
 * so repeated check/uncheck toggles can never farm duplicate study minutes.
 */
export async function deleteLearningActivityEventInTx(
  tx: DbExecutor,
  profileUid: string,
  idempotencyKey: string
): Promise<void> {
  await tx
    .delete(learningActivityEvents)
    .where(
      and(
        eq(learningActivityEvents.profileUid, profileUid),
        eq(learningActivityEvents.idempotencyKey, idempotencyKey)
      )
    );
}

// ============================================================================
// CANONICAL SUBJECT NORMALIZATION
// ============================================================================

export interface SubjectRef {
  id: number;
  code: string;
  name: string;
  arabicName: string;
  coefficient: number;
  colorToken: string;
}

function normalizeTextToken(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\([^)]*\)/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .trim();
}

const SUBJECT_ALIAS_BUCKETS: Array<{ canonicalKeywords: string[]; aliases: string[] }> = [
  {
    canonicalKeywords: ['math'],
    aliases: ['math', 'maths', 'mathematique', 'mathematiques', 'رياضيات'],
  },
  {
    canonicalKeywords: ['physique chimie', 'sciences physiques', 'physique', 'phys'],
    aliases: ['phys', 'physique', 'chimie', 'sciences physiques', 'فيزياء'],
  },
  {
    canonicalKeywords: ['svt', 'sciences de la nature', 'sciences naturelles'],
    aliases: ['svt', 'sciences naturelles', 'sciences de la nature', 'snv', 'علوم الطبيعة', 'علوم'],
  },
  {
    canonicalKeywords: ['philo'],
    aliases: ['philo', 'philosophie', 'فلسفة'],
  },
  {
    canonicalKeywords: ['arab', 'litterature arabe'],
    aliases: ['arabe', 'langue arabe', 'litterature arabe', 'عربية', 'لغة عربية'],
  },
  {
    canonicalKeywords: ['franc'],
    aliases: ['francais', 'langue francaise', 'فرنسية'],
  },
  {
    canonicalKeywords: ['angl', 'english'],
    aliases: ['anglais', 'english', 'انجليزية', 'إنجليزية'],
  },
  {
    canonicalKeywords: ['hist', 'geo'],
    aliases: ['histoire', 'geographie', 'hist geo', 'تاريخ', 'جغرافيا'],
  },
  {
    canonicalKeywords: ['islam'],
    aliases: ['islamique', 'sciences islamiques', 'إسلامية', 'اسلامية'],
  },
  {
    canonicalKeywords: ['info', 'algo'],
    aliases: ['informatique', 'algorithmique', 'إعلام آلي', 'اعلام الي'],
  },
  {
    canonicalKeywords: ['gestion', 'comptab', 'econom'],
    aliases: ['gestion', 'comptabilite', 'economie', 'تسيير', 'محاسبة', 'اقتصاد'],
  },
  {
    canonicalKeywords: ['genie', 'electr', 'mecan', 'civil', 'proced'],
    aliases: ['genie electrique', 'genie mecanique', 'genie civil', 'genie des procedes', 'هندسة'],
  },
];

export function resolveCanonicalSubject(
  subjectNameOrHint: string | null | undefined,
  subjectList: SubjectRef[]
): SubjectRef | null {
  if (!subjectNameOrHint || subjectList.length === 0) return null;
  const rawLower = subjectNameOrHint.trim().toLowerCase();
  const normalized = normalizeTextToken(subjectNameOrHint);
  if (!normalized) return null;

  // 1. Exact match on name, code, or arabicName
  for (const s of subjectList) {
    if (
      s.name.toLowerCase() === rawLower ||
      s.code.toLowerCase() === rawLower ||
      (s.arabicName && s.arabicName.toLowerCase() === rawLower) ||
      normalizeTextToken(s.name) === normalized
    ) {
      return s;
    }
  }

  // 2. Curated bilingual Algerian alias matching (e.g., "Maths (رياضيات)" -> "Mathématiques")
  //    Runs before containment so a subject hint like "Physique (فيزياء)" resolves to the
  //    curated canonical (Physique-Chimie) rather than a bare containment hit.
  for (const bucket of SUBJECT_ALIAS_BUCKETS) {
    const inputMatchesAlias = bucket.aliases.some(
      (alias) => normalized === alias || normalized.includes(alias) || rawLower.includes(alias)
    );
    if (!inputMatchesAlias) continue;

    // Pick the best candidate: longest matching canonical keyword, then longest normalized subject name.
    let bestMatch: SubjectRef | null = null;
    let bestScore = -1;
    for (const s of subjectList) {
      const normSub = normalizeTextToken(`${s.name} ${s.code} ${s.arabicName}`);
      const matchedKw = bucket.canonicalKeywords
        .filter((kw) => normSub.includes(kw))
        .sort((a, b) => b.length - a.length)[0];
      if (!matchedKw) continue;
      const score = matchedKw.length * 1000 + normSub.length;
      if (score > bestScore) {
        bestScore = score;
        bestMatch = s;
      }
    }
    if (bestMatch) return bestMatch;
  }

  // 3. Containment match (e.g., "Mathématiques (BAC 3AS)" -> "Mathématiques")
  for (const s of subjectList) {
    const normSub = normalizeTextToken(s.name);
    if (normSub.length >= 4 && (normalized.includes(normSub) || normSub.includes(normalized))) {
      return s;
    }
  }

  return null;
}

// ============================================================================
// UNIFIED STUDY ACTIVITY MODEL & HISTORICAL-PRESERVING LOADER
// ============================================================================

export interface UnifiedStudyActivity {
  activityType: LearningActivityType;
  sourceTable: LearningActivitySourceTable;
  sourceId: string;
  subjectId: number | null;
  examId: number | null;
  lessonId: number | null;
  durationMinutes: number;
  exerciseCountDelta: 0 | 1;
  label: string;
  occurredAt: Date;
  activityDateUtc: string;
  isLegacyReconciled: boolean;
}

export interface EstimatedAiActivity {
  exchangeCount: number;
  estimatedMinutes: number;
  estimatedHours: number;
  byDateUtc: Map<string, { exchanges: number; estimatedMinutes: number }>;
  events: Array<{
    id: number;
    conversationId: number;
    subjectName: string;
    createdAt: Date;
    dateUtc: string;
    estimatedMinutes: number;
  }>;
}

export function isVerifiedGradedAttemptType(attemptType: string): boolean {
  return (VERIFIED_GRADED_ATTEMPT_TYPES as readonly string[]).includes(attemptType);
}

/**
 * Loads the complete, deduplicated, single-source-of-truth study activity stream for one student.
 *
 * - Reads all timestamped rows from `learning_activity_events`.
 * - Reconciles pre-existing historical rows (from before the ledger existed) without mutating
 *   or duplicating any record.
 * - NEVER counts subject-level `student_progress` aggregate rows (`subjectId != null, lessonId == null, examId == null`),
 *   completely eliminating 2x double-counting of exercises and mock exams.
 * - NEVER mixes estimated AI chat time into actual recorded study minutes.
 */
export async function loadUnifiedStudyActivitiesForUser(
  uid: string,
  options?: {
    sinceDate?: Date;
    untilDate?: Date;
    subjectList?: SubjectRef[];
  }
): Promise<UnifiedStudyActivity[]> {
  const sinceDate = options?.sinceDate;
  const untilDate = options?.untilDate;
  const sinceKey = sinceDate ? getUtcDateKey(sinceDate) : null;
  const untilKey = untilDate ? getUtcDateKey(untilDate) : null;

  const eventConds = [eq(learningActivityEvents.profileUid, uid)];
  if (sinceDate) eventConds.push(gte(learningActivityEvents.occurredAt, sinceDate));
  if (untilDate) eventConds.push(lte(learningActivityEvents.occurredAt, untilDate));

  const attemptConds = [
    eq(quizAttempts.profileUid, uid),
    inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES]),
  ];
  if (sinceDate) attemptConds.push(gte(quizAttempts.completedAt, sinceDate));
  if (untilDate) attemptConds.push(lte(quizAttempts.completedAt, untilDate));

  const progressConds = [eq(studentProgress.profileUid, uid)];
  if (sinceDate) progressConds.push(gte(studentProgress.updatedAt, sinceDate));
  if (untilDate) progressConds.push(lte(studentProgress.updatedAt, untilDate));

  const taskConds = [
    eq(dailyStudyTasks.profileUid, uid),
    eq(dailyStudyTasks.isCompleted, true),
  ];
  if (sinceKey) taskConds.push(gte(dailyStudyTasks.taskDate, sinceKey));
  if (untilKey) taskConds.push(lte(dailyStudyTasks.taskDate, untilKey));

  const [
    ledgerRows,
    allUserLedgerSourceKeys,
    attemptRows,
    progressRows,
    completedTasks,
    subjectRows,
    publishedExamRows,
    publishedLessonRows,
  ] = await Promise.all([
    db
      .select()
      .from(learningActivityEvents)
      .where(and(...eventConds))
      .orderBy(desc(learningActivityEvents.occurredAt)),
    // Always fetch ALL source keys ever recorded in the ledger for this user so a lesson
    // tracked in the ledger on Day 1 is NEVER double-counted as a legacy row on Day 5.
    db
      .select({
        sourceTable: learningActivityEvents.sourceTable,
        sourceId: learningActivityEvents.sourceId,
      })
      .from(learningActivityEvents)
      .where(eq(learningActivityEvents.profileUid, uid)),
    db.select().from(quizAttempts).where(and(...attemptConds)),
    db.select().from(studentProgress).where(and(...progressConds)),
    db.select().from(dailyStudyTasks).where(and(...taskConds)),
    options?.subjectList
      ? Promise.resolve(options.subjectList)
      : db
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
  const coveredSources = new Set(
    allUserLedgerSourceKeys.map((k) => `${k.sourceTable}:${k.sourceId}`)
  );

  const activities: UnifiedStudyActivity[] = [];

  // 1. Authoritative ledger events
  for (const row of ledgerRows) {
    const occurredAt = new Date(row.occurredAt);
    activities.push({
      activityType: row.activityType as LearningActivityType,
      sourceTable: row.sourceTable as LearningActivitySourceTable,
      sourceId: row.sourceId,
      subjectId: row.subjectId ?? null,
      examId: row.examId ?? null,
      lessonId: row.lessonId ?? null,
      durationMinutes: Math.max(0, row.durationMinutes || 0),
      exerciseCountDelta: row.exerciseCountDelta === 1 ? 1 : 0,
      label: row.label,
      occurredAt,
      activityDateUtc: row.activityDateUtc || getUtcDateKey(occurredAt),
      isLegacyReconciled: false,
    });
  }

  // 2. Reconcile legacy verified quiz_attempts not yet in ledger
  for (const a of attemptRows) {
    const key = `quiz_attempts:${a.id}`;
    if (coveredSources.has(key)) continue;
    const occurredAt = new Date(a.completedAt);
    const resolvedSub = resolveCanonicalSubject(a.subjectName, subjectRows);
    activities.push({
      activityType: a.attemptType === 'TIMED_MOCK' ? 'MOCK_EXAM' : 'EXERCISE_ATTEMPT',
      sourceTable: 'quiz_attempts',
      sourceId: String(a.id),
      subjectId: resolvedSub?.id ?? null,
      examId: null,
      lessonId: null,
      durationMinutes: durationSecondsToRecordedMinutes(a.durationSeconds),
      exerciseCountDelta: 1,
      label: a.subjectName,
      occurredAt,
      activityDateUtc: getUtcDateKey(occurredAt),
      isLegacyReconciled: true,
    });
  }

  // 3. Reconcile legacy student_progress rows (STRICTLY excluding subject aggregates & goal config)
  for (const row of progressRows) {
    if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;
    // Subject-level aggregate cache row: NEVER count as study time (prevents 2x exercise/mock counting!)
    if (row.subjectId !== null && row.lessonId === null && row.examId === null) continue;

    const key = `student_progress:${row.id}`;
    if (coveredSources.has(key)) continue;

    const mins = Math.max(0, row.studyMinutes || 0);
    const isManualExercise = row.weakTopicTag.startsWith(MANUAL_EXERCISE_TAG_PREFIX);
    const isManualSession = row.weakTopicTag.startsWith(STUDY_SESSION_TAG_PREFIX);

    if (row.lessonId !== null) {
      if (!publishedLessonMap.has(row.lessonId) || mins <= 0) continue;
      const occurredAt = new Date(row.updatedAt);
      activities.push({
        activityType: 'LESSON_STUDY',
        sourceTable: 'student_progress',
        sourceId: String(row.id),
        subjectId: row.subjectId ?? publishedLessonMap.get(row.lessonId) ?? null,
        examId: null,
        lessonId: row.lessonId,
        durationMinutes: mins,
        exerciseCountDelta: 0,
        label: `Leçon #${row.lessonId}`,
        occurredAt,
        activityDateUtc: getUtcDateKey(occurredAt),
        isLegacyReconciled: true,
      });
    } else if (row.examId !== null) {
      // Only include legacy exam progress if published and actually recorded positive study time
      if (!publishedExamIds.has(row.examId) || mins <= 0) continue;
      const occurredAt = new Date(row.updatedAt);
      activities.push({
        activityType: 'EXAM_REVIEW',
        sourceTable: 'student_progress',
        sourceId: String(row.id),
        subjectId: row.subjectId ?? null,
        examId: row.examId,
        lessonId: null,
        durationMinutes: mins,
        exerciseCountDelta: 0,
        label: `Sujet #${row.examId}`,
        occurredAt,
        activityDateUtc: getUtcDateKey(occurredAt),
        isLegacyReconciled: true,
      });
    } else if (isManualExercise || isManualSession) {
      if (mins <= 0 && !isManualExercise) continue;
      const occurredAt = new Date(row.updatedAt);
      activities.push({
        activityType: isManualExercise ? 'MANUAL_EXERCISE' : 'STUDY_SESSION',
        sourceTable: 'student_progress',
        sourceId: String(row.id),
        subjectId: null,
        examId: null,
        lessonId: null,
        durationMinutes: mins,
        exerciseCountDelta: isManualExercise ? 1 : 0,
        label: row.weakTopicTag
          .replace(MANUAL_EXERCISE_TAG_PREFIX, '')
          .replace(STUDY_SESSION_TAG_PREFIX, '')
          .trim(),
        occurredAt,
        activityDateUtc: getUtcDateKey(occurredAt),
        isLegacyReconciled: true,
      });
    }
  }

  // 4. Reconcile legacy completed daily_study_tasks not yet in ledger
  for (const task of completedTasks) {
    const key = `daily_study_tasks:${task.id}`;
    if (coveredSources.has(key)) continue;
    const occurredAt = new Date(task.completedAt ?? task.updatedAt);
    const creditedMins =
      task.creditedMinutes > 0
        ? Math.min(MAX_TASK_CREDITED_MINUTES, task.creditedMinutes)
        : Math.min(MAX_TASK_CREDITED_MINUTES, Math.max(0, task.estimatedMinutes || 0));
    const creditedExDelta: 0 | 1 =
      task.creditedExerciseDelta === 1 || (task.creditedMinutes === 0 && task.category === 'EXERCISE')
        ? 1
        : 0;
    activities.push({
      activityType: 'DAILY_TASK',
      sourceTable: 'daily_study_tasks',
      sourceId: String(task.id),
      subjectId: null,
      examId: null,
      lessonId: null,
      durationMinutes: creditedMins,
      exerciseCountDelta: creditedExDelta,
      label: task.title,
      occurredAt,
      activityDateUtc: task.taskDate || getUtcDateKey(occurredAt),
      isLegacyReconciled: true,
    });
  }

  activities.sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());
  return activities;
}

/**
 * Batch loader for multi-student views (leaderboard) using the exact same single-source-of-truth rules.
 */
export async function loadUnifiedStudyActivitiesBatch(
  uids: string[],
  options?: {
    sinceDate?: Date;
    untilDate?: Date;
  }
): Promise<Map<string, UnifiedStudyActivity[]>> {
  const byUser = new Map<string, UnifiedStudyActivity[]>();
  for (const uid of uids) byUser.set(uid, []);
  if (uids.length === 0) return byUser;

  const sinceDate = options?.sinceDate;
  const untilDate = options?.untilDate;
  const sinceKey = sinceDate ? getUtcDateKey(sinceDate) : null;
  const untilKey = untilDate ? getUtcDateKey(untilDate) : null;

  const eventConds = [inArray(learningActivityEvents.profileUid, uids)];
  if (sinceDate) eventConds.push(gte(learningActivityEvents.occurredAt, sinceDate));
  if (untilDate) eventConds.push(lte(learningActivityEvents.occurredAt, untilDate));

  const attemptConds = [
    inArray(quizAttempts.profileUid, uids),
    inArray(quizAttempts.attemptType, [...VERIFIED_GRADED_ATTEMPT_TYPES]),
  ];
  if (sinceDate) attemptConds.push(gte(quizAttempts.completedAt, sinceDate));
  if (untilDate) attemptConds.push(lte(quizAttempts.completedAt, untilDate));

  const progressConds = [inArray(studentProgress.profileUid, uids)];
  if (sinceDate) progressConds.push(gte(studentProgress.updatedAt, sinceDate));
  if (untilDate) progressConds.push(lte(studentProgress.updatedAt, untilDate));

  const taskConds = [
    inArray(dailyStudyTasks.profileUid, uids),
    eq(dailyStudyTasks.isCompleted, true),
  ];
  if (sinceKey) taskConds.push(gte(dailyStudyTasks.taskDate, sinceKey));
  if (untilKey) taskConds.push(lte(dailyStudyTasks.taskDate, untilKey));

  const [
    ledgerRows,
    allLedgerKeys,
    attemptRows,
    progressRows,
    completedTasks,
    publishedExamRows,
    publishedLessonRows,
  ] = await Promise.all([
    db.select().from(learningActivityEvents).where(and(...eventConds)),
    db
      .select({
        profileUid: learningActivityEvents.profileUid,
        sourceTable: learningActivityEvents.sourceTable,
        sourceId: learningActivityEvents.sourceId,
      })
      .from(learningActivityEvents)
      .where(inArray(learningActivityEvents.profileUid, uids)),
    db.select().from(quizAttempts).where(and(...attemptConds)),
    db.select().from(studentProgress).where(and(...progressConds)),
    db.select().from(dailyStudyTasks).where(and(...taskConds)),
    db.select({ id: exams.id }).from(exams).where(eq(exams.publicationStatus, 'PUBLISHED')),
    db
      .select({ id: lessons.id })
      .from(lessons)
      .innerJoin(courses, eq(lessons.courseId, courses.id))
      .where(and(eq(lessons.isPublished, true), eq(courses.isPublished, true))),
  ]);

  const publishedExamIds = new Set(publishedExamRows.map((e) => e.id));
  const publishedLessonIds = new Set(publishedLessonRows.map((l) => l.id));
  const coveredSources = new Set(
    allLedgerKeys.map((k) => `${k.profileUid}:${k.sourceTable}:${k.sourceId}`)
  );

  const push = (uid: string, item: UnifiedStudyActivity) => {
    const arr = byUser.get(uid);
    if (arr) arr.push(item);
  };

  for (const row of ledgerRows) {
    const occurredAt = new Date(row.occurredAt);
    push(row.profileUid, {
      activityType: row.activityType as LearningActivityType,
      sourceTable: row.sourceTable as LearningActivitySourceTable,
      sourceId: row.sourceId,
      subjectId: row.subjectId ?? null,
      examId: row.examId ?? null,
      lessonId: row.lessonId ?? null,
      durationMinutes: Math.max(0, row.durationMinutes || 0),
      exerciseCountDelta: row.exerciseCountDelta === 1 ? 1 : 0,
      label: row.label,
      occurredAt,
      activityDateUtc: row.activityDateUtc || getUtcDateKey(occurredAt),
      isLegacyReconciled: false,
    });
  }

  for (const a of attemptRows) {
    if (coveredSources.has(`${a.profileUid}:quiz_attempts:${a.id}`)) continue;
    const occurredAt = new Date(a.completedAt);
    push(a.profileUid, {
      activityType: a.attemptType === 'TIMED_MOCK' ? 'MOCK_EXAM' : 'EXERCISE_ATTEMPT',
      sourceTable: 'quiz_attempts',
      sourceId: String(a.id),
      subjectId: null,
      examId: null,
      lessonId: null,
      durationMinutes: durationSecondsToRecordedMinutes(a.durationSeconds),
      exerciseCountDelta: 1,
      label: a.subjectName,
      occurredAt,
      activityDateUtc: getUtcDateKey(occurredAt),
      isLegacyReconciled: true,
    });
  }

  for (const row of progressRows) {
    if (row.weakTopicTag === DAILY_GOAL_CONFIG_TAG) continue;
    if (row.subjectId !== null && row.lessonId === null && row.examId === null) continue;
    if (coveredSources.has(`${row.profileUid}:student_progress:${row.id}`)) continue;

    const mins = Math.max(0, row.studyMinutes || 0);
    const isManualExercise = row.weakTopicTag.startsWith(MANUAL_EXERCISE_TAG_PREFIX);
    const isManualSession = row.weakTopicTag.startsWith(STUDY_SESSION_TAG_PREFIX);

    if (row.lessonId !== null && publishedLessonIds.has(row.lessonId) && mins > 0) {
      const occurredAt = new Date(row.updatedAt);
      push(row.profileUid, {
        activityType: 'LESSON_STUDY',
        sourceTable: 'student_progress',
        sourceId: String(row.id),
        subjectId: row.subjectId ?? null,
        examId: null,
        lessonId: row.lessonId,
        durationMinutes: mins,
        exerciseCountDelta: 0,
        label: `Leçon #${row.lessonId}`,
        occurredAt,
        activityDateUtc: getUtcDateKey(occurredAt),
        isLegacyReconciled: true,
      });
    } else if (row.examId !== null && publishedExamIds.has(row.examId) && mins > 0) {
      const occurredAt = new Date(row.updatedAt);
      push(row.profileUid, {
        activityType: 'EXAM_REVIEW',
        sourceTable: 'student_progress',
        sourceId: String(row.id),
        subjectId: row.subjectId ?? null,
        examId: row.examId,
        lessonId: null,
        durationMinutes: mins,
        exerciseCountDelta: 0,
        label: `Sujet #${row.examId}`,
        occurredAt,
        activityDateUtc: getUtcDateKey(occurredAt),
        isLegacyReconciled: true,
      });
    } else if ((isManualExercise || isManualSession) && (mins > 0 || isManualExercise)) {
      const occurredAt = new Date(row.updatedAt);
      push(row.profileUid, {
        activityType: isManualExercise ? 'MANUAL_EXERCISE' : 'STUDY_SESSION',
        sourceTable: 'student_progress',
        sourceId: String(row.id),
        subjectId: null,
        examId: null,
        lessonId: null,
        durationMinutes: mins,
        exerciseCountDelta: isManualExercise ? 1 : 0,
        label: row.weakTopicTag,
        occurredAt,
        activityDateUtc: getUtcDateKey(occurredAt),
        isLegacyReconciled: true,
      });
    }
  }

  for (const task of completedTasks) {
    if (coveredSources.has(`${task.profileUid}:daily_study_tasks:${task.id}`)) continue;
    const occurredAt = new Date(task.completedAt ?? task.updatedAt);
    const creditedMins =
      task.creditedMinutes > 0
        ? Math.min(MAX_TASK_CREDITED_MINUTES, task.creditedMinutes)
        : Math.min(MAX_TASK_CREDITED_MINUTES, Math.max(0, task.estimatedMinutes || 0));
    const creditedExDelta: 0 | 1 =
      task.creditedExerciseDelta === 1 || (task.creditedMinutes === 0 && task.category === 'EXERCISE')
        ? 1
        : 0;
    push(task.profileUid, {
      activityType: 'DAILY_TASK',
      sourceTable: 'daily_study_tasks',
      sourceId: String(task.id),
      subjectId: null,
      examId: null,
      lessonId: null,
      durationMinutes: creditedMins,
      exerciseCountDelta: creditedExDelta,
      label: task.title,
      occurredAt,
      activityDateUtc: task.taskDate || getUtcDateKey(occurredAt),
      isLegacyReconciled: true,
    });
  }

  return byUser;
}

/**
 * Loads estimated AI tutor interaction time STRICTLY from genuine AI-generated assistant turns
 * (`role = 'assistant' AND is_ai_generated = true`), excluding empty welcome greetings.
 */
export async function loadEstimatedAiActivityForUser(
  uid: string,
  options?: { sinceDate?: Date; untilDate?: Date }
): Promise<EstimatedAiActivity> {
  const conds = [
    eq(aiConversations.profileUid, uid),
    eq(aiMessages.role, 'assistant'),
    eq(aiMessages.isAiGenerated, true),
  ];
  if (options?.sinceDate) conds.push(gte(aiMessages.createdAt, options.sinceDate));
  if (options?.untilDate) conds.push(lte(aiMessages.createdAt, options.untilDate));

  const rows = await db
    .select({
      id: aiMessages.id,
      conversationId: aiMessages.conversationId,
      subjectName: aiConversations.subjectName,
      createdAt: aiMessages.createdAt,
    })
    .from(aiMessages)
    .innerJoin(aiConversations, eq(aiMessages.conversationId, aiConversations.id))
    .where(and(...conds))
    .orderBy(desc(aiMessages.createdAt))
    .limit(AI_ACTIVITY_ESTIMATE_ROW_LIMIT);

  const byDateUtc = new Map<string, { exchanges: number; estimatedMinutes: number }>();
  const events: EstimatedAiActivity['events'] = [];

  for (const r of rows) {
    const createdAt = new Date(r.createdAt);
    const dateUtc = getUtcDateKey(createdAt);
    const prev = byDateUtc.get(dateUtc) ?? { exchanges: 0, estimatedMinutes: 0 };
    prev.exchanges += 1;
    prev.estimatedMinutes += ESTIMATED_MINUTES_PER_AI_EXCHANGE;
    byDateUtc.set(dateUtc, prev);
    events.push({
      id: r.id,
      conversationId: r.conversationId,
      subjectName: r.subjectName,
      createdAt,
      dateUtc,
      estimatedMinutes: ESTIMATED_MINUTES_PER_AI_EXCHANGE,
    });
  }

  const exchangeCount = rows.length;
  const estimatedMinutes = exchangeCount * ESTIMATED_MINUTES_PER_AI_EXCHANGE;

  return {
    exchangeCount,
    estimatedMinutes,
    estimatedHours: round1(estimatedMinutes / 60),
    byDateUtc,
    events,
  };
}

// ============================================================================
// DAILY AGGREGATION & DETERMINISTIC STREAK CALCULATOR
// ============================================================================

export interface DailyActivityBucket {
  dateUtc: string;
  actualMinutes: number;
  exercisesCompleted: number;
  gradedAttempts: number;
  sessionsCount: number;
  peakSingleEventMinutes: number;
}

export function aggregateActivitiesByUtcDate(
  activities: UnifiedStudyActivity[]
): Map<string, DailyActivityBucket> {
  const map = new Map<string, DailyActivityBucket>();
  for (const act of activities) {
    const dateUtc = act.activityDateUtc || getUtcDateKey(act.occurredAt);
    const bucket = map.get(dateUtc) ?? {
      dateUtc,
      actualMinutes: 0,
      exercisesCompleted: 0,
      gradedAttempts: 0,
      sessionsCount: 0,
      peakSingleEventMinutes: 0,
    };
    bucket.actualMinutes += act.durationMinutes;
    bucket.exercisesCompleted += act.exerciseCountDelta;
    if (act.activityType === 'EXERCISE_ATTEMPT' || act.activityType === 'MOCK_EXAM') {
      bucket.gradedAttempts += 1;
    }
    if (act.durationMinutes > 0 || act.exerciseCountDelta > 0) {
      bucket.sessionsCount += 1;
    }
    if (act.durationMinutes > bucket.peakSingleEventMinutes) {
      bucket.peakSingleEventMinutes = act.durationMinutes;
    }
    map.set(dateUtc, bucket);
  }
  return map;
}

export interface StreakComputationResult {
  currentStreakDays: number;
  longestStreakDays: number;
  goalMetDates: string[];
  todayGoalMet: boolean;
  yesterdayGoalMet: boolean;
  weeklyActiveDays: number;
  weeklyGoalMetDays: number;
}

export interface DailyGoalTargetDefinition {
  goalType: 'TIME' | 'EXERCISES';
  targetMinutes: number;
  targetExercises: number;
}

export interface DailyGoalScheduleEntry extends DailyGoalTargetDefinition {
  effectiveFromDateUtc: string; // UTC YYYY-MM-DD
}

/**
 * Pure deterministic resolver for the effective daily study goal on a given UTC date.
 * Selects the latest schedule entry whose `effectiveFromDateUtc <= dateKey`, falling back
 * to the caller's legacy profile/config baseline when no schedule covers that date.
 */
export function resolveEffectiveDailyGoalForDate(
  schedules: readonly DailyGoalScheduleEntry[] | undefined,
  dateKey: string,
  fallback: DailyGoalTargetDefinition
): DailyGoalTargetDefinition {
  const safeFallback: DailyGoalTargetDefinition = {
    goalType: fallback.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
    targetMinutes: Math.max(15, Math.min(480, Math.round(fallback.targetMinutes || 90))),
    targetExercises: Math.max(1, Math.min(50, Math.round(fallback.targetExercises || 5))),
  };

  if (!schedules || schedules.length === 0) {
    return safeFallback;
  }

  let matched: DailyGoalScheduleEntry | null = null;
  for (const entry of schedules) {
    if (entry.effectiveFromDateUtc <= dateKey) {
      if (!matched || entry.effectiveFromDateUtc >= matched.effectiveFromDateUtc) {
        matched = entry;
      }
    }
  }

  if (!matched) {
    return safeFallback;
  }

  return {
    goalType: matched.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
    targetMinutes: Math.max(15, Math.min(480, Math.round(matched.targetMinutes || 90))),
    targetExercises: Math.max(1, Math.min(50, Math.round(matched.targetExercises || 5))),
  };
}

/**
 * Finds the next scheduled future daily goal change (`effectiveFromDateUtc > todayDateKey`),
 * if it differs from today's active goal.
 */
export function findPendingDailyGoalChange(
  schedules: readonly DailyGoalScheduleEntry[] | undefined,
  todayDateKey: string,
  activeToday: DailyGoalTargetDefinition
): DailyGoalScheduleEntry | null {
  if (!schedules || schedules.length === 0) return null;
  const future = schedules
    .filter((entry) => entry.effectiveFromDateUtc > todayDateKey)
    .sort((a, b) => a.effectiveFromDateUtc.localeCompare(b.effectiveFromDateUtc));
  const next = future[0];
  if (!next) return null;
  if (
    next.goalType === activeToday.goalType &&
    next.targetMinutes === activeToday.targetMinutes &&
    next.targetExercises === activeToday.targetExercises
  ) {
    return null;
  }
  return next;
}

export async function loadDailyGoalSchedulesForUser(
  uid: string,
  executor: Pick<typeof db, 'select'> = db
): Promise<DailyGoalScheduleEntry[]> {
  const rows = await executor
    .select({
      effectiveFromDateUtc: dailyGoalSchedules.effectiveFromDateUtc,
      goalType: dailyGoalSchedules.goalType,
      targetMinutes: dailyGoalSchedules.targetMinutes,
      targetExercises: dailyGoalSchedules.targetExercises,
    })
    .from(dailyGoalSchedules)
    .where(eq(dailyGoalSchedules.profileUid, uid))
    .orderBy(asc(dailyGoalSchedules.effectiveFromDateUtc));

  return rows.map((row) => ({
    effectiveFromDateUtc: row.effectiveFromDateUtc,
    goalType: row.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
    targetMinutes: Math.max(15, Math.min(480, Math.round(row.targetMinutes || 90))),
    targetExercises: Math.max(1, Math.min(50, Math.round(row.targetExercises || 5))),
  }));
}

/**
 * Persists a next-UTC-day effective goal change inside an active transaction (caller MUST hold
 * `student_profiles FOR UPDATE`).
 *
 * Security invariant:
 * - Before scheduling a future change for `tomorrowUtc`, if no schedule entry already covers
 *   `todayDateKey`, the student's prior active goal is materialized at `1970-01-01`.
 * - Today's target and all historical targets remain frozen so lowering a goal can NEVER
 *   retroactively grant today's milestone/streak and raising a goal can NEVER invalidate
 *   historical milestones.
 * - Repeated updates on the same UTC day overwrite the `tomorrowUtc` schedule row idempotently.
 */
export async function scheduleDailyGoalChangeInTx(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  params: {
    uid: string;
    priorBaseline: DailyGoalTargetDefinition;
    nextGoal: DailyGoalTargetDefinition;
    now?: Date;
  }
): Promise<{
  effectiveToday: DailyGoalTargetDefinition;
  effectiveFromDateUtc: string;
  pendingGoalChange: DailyGoalScheduleEntry | null;
}> {
  const now = params.now ?? new Date();
  const todayDateKey = getUtcDateKey(now);
  const tomorrowDateKey = getUtcDateKey(addUtcDays(now, 1));

  const safePrior: DailyGoalTargetDefinition = {
    goalType: params.priorBaseline.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
    targetMinutes: Math.max(15, Math.min(480, Math.round(params.priorBaseline.targetMinutes || 90))),
    targetExercises: Math.max(1, Math.min(50, Math.round(params.priorBaseline.targetExercises || 5))),
  };
  const safeNext: DailyGoalTargetDefinition = {
    goalType: params.nextGoal.goalType === 'EXERCISES' ? 'EXERCISES' : 'TIME',
    targetMinutes: Math.max(15, Math.min(480, Math.round(params.nextGoal.targetMinutes || 90))),
    targetExercises: Math.max(1, Math.min(50, Math.round(params.nextGoal.targetExercises || 5))),
  };

  const existingSchedules = await loadDailyGoalSchedulesForUser(params.uid, tx);
  const hasEffectiveRowCoveringToday = existingSchedules.some(
    (entry) => entry.effectiveFromDateUtc <= todayDateKey
  );

  if (!hasEffectiveRowCoveringToday) {
    await tx
      .insert(dailyGoalSchedules)
      .values({
        profileUid: params.uid,
        effectiveFromDateUtc: BASELINE_GOAL_EFFECTIVE_DATE_UTC,
        goalType: safePrior.goalType,
        targetMinutes: safePrior.targetMinutes,
        targetExercises: safePrior.targetExercises,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing({
        target: [dailyGoalSchedules.profileUid, dailyGoalSchedules.effectiveFromDateUtc],
      });
  }

  await tx
    .insert(dailyGoalSchedules)
    .values({
      profileUid: params.uid,
      effectiveFromDateUtc: tomorrowDateKey,
      goalType: safeNext.goalType,
      targetMinutes: safeNext.targetMinutes,
      targetExercises: safeNext.targetExercises,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [dailyGoalSchedules.profileUid, dailyGoalSchedules.effectiveFromDateUtc],
      set: {
        goalType: safeNext.goalType,
        targetMinutes: safeNext.targetMinutes,
        targetExercises: safeNext.targetExercises,
        updatedAt: now,
      },
    });

  const updatedSchedules = await loadDailyGoalSchedulesForUser(params.uid, tx);
  const effectiveToday = resolveEffectiveDailyGoalForDate(updatedSchedules, todayDateKey, safePrior);
  const pendingGoalChange = findPendingDailyGoalChange(
    updatedSchedules,
    todayDateKey,
    effectiveToday
  );

  return {
    effectiveToday,
    effectiveFromDateUtc: tomorrowDateKey,
    pendingGoalChange,
  };
}

/**
 * Pure, deterministic daily & weekly streak calculation.
 * - Counts consecutive UTC calendar days where the student reached their effective daily goal
 *   for that specific UTC date (preserving already-earned `milestones` unconditionally).
 * - Streak stays active if today OR yesterday (UTC) met the goal.
 * - Missed day strictly resets `currentStreakDays` to `0` while preserving `longestStreakDays`.
 */
export function computeAccurateStreaks(params: {
  dailyBuckets: Map<string, DailyActivityBucket>;
  goalType: 'TIME' | 'EXERCISES';
  targetMinutes: number;
  targetExercises: number;
  goalSchedules?: readonly DailyGoalScheduleEntry[];
  milestones: Array<{ milestoneDateUtc: string; streakAfter: number }>;
  now?: Date;
}): StreakComputationResult {
  const now = params.now ?? new Date();
  const todayUtc = getUtcDateKey(now);
  const yesterdayUtc = getUtcDateKey(addUtcDays(now, -1));

  const milestoneByDate = new Map<string, number>();
  for (const m of params.milestones) {
    const existing = milestoneByDate.get(m.milestoneDateUtc) ?? 0;
    if (m.streakAfter > existing) {
      milestoneByDate.set(m.milestoneDateUtc, m.streakAfter);
    }
  }

  const fallbackGoal: DailyGoalTargetDefinition = {
    goalType: params.goalType,
    targetMinutes: Math.max(1, params.targetMinutes),
    targetExercises: Math.max(1, params.targetExercises),
  };

  // Earned milestones are preserved unconditionally even if the student later raises their target.
  const goalMetSet = new Set<string>(milestoneByDate.keys());
  for (const [dateKey, bucket] of params.dailyBuckets.entries()) {
    const effectiveGoal = resolveEffectiveDailyGoalForDate(
      params.goalSchedules,
      dateKey,
      fallbackGoal
    );
    const met =
      effectiveGoal.goalType === 'EXERCISES'
        ? bucket.exercisesCompleted >= Math.max(1, effectiveGoal.targetExercises)
        : bucket.actualMinutes >= Math.max(1, effectiveGoal.targetMinutes);
    if (met) {
      goalMetSet.add(dateKey);
    }
  }

  const sortedDates = Array.from(goalMetSet).sort();

  // Longest consecutive UTC run across all goal-met dates
  let longestConsecutive = 0;
  let running = 0;
  let prevDateKey: string | null = null;
  for (const dk of sortedDates) {
    if (prevDateKey !== null) {
      const expectedNext = getUtcDateKey(addUtcDays(parseUtcDateKey(prevDateKey), 1));
      running = dk === expectedNext ? running + 1 : 1;
    } else {
      running = 1;
    }
    if (running > longestConsecutive) longestConsecutive = running;
    prevDateKey = dk;
  }

  const maxMilestoneStreak = params.milestones.reduce(
    (max, m) => Math.max(max, m.streakAfter || 0),
    0
  );
  const longestStreakDays = Math.max(longestConsecutive, maxMilestoneStreak);

  // Current streak ending today or yesterday (UTC)
  const countBackwardChain = (anchorDateKey: string): number => {
    let count = 0;
    let cursor = parseUtcDateKey(anchorDateKey);
    while (goalMetSet.has(getUtcDateKey(cursor))) {
      count += 1;
      cursor = addUtcDays(cursor, -1);
    }
    return count;
  };

  const todayGoalMet = goalMetSet.has(todayUtc);
  const yesterdayGoalMet = goalMetSet.has(yesterdayUtc);

  let currentStreakDays = 0;
  if (todayGoalMet) {
    const chain = countBackwardChain(todayUtc);
    const todayMilestoneStreak = milestoneByDate.get(todayUtc) ?? 0;
    const hasEarlierMilestone = params.milestones.some((m) => m.milestoneDateUtc < todayUtc);
    currentStreakDays =
      !hasEarlierMilestone && todayMilestoneStreak > chain ? todayMilestoneStreak : chain;
  } else if (yesterdayGoalMet) {
    const chain = countBackwardChain(yesterdayUtc);
    const yestMilestoneStreak = milestoneByDate.get(yesterdayUtc) ?? 0;
    const hasEarlierMilestone = params.milestones.some((m) => m.milestoneDateUtc < yesterdayUtc);
    currentStreakDays =
      !hasEarlierMilestone && yestMilestoneStreak > chain ? yestMilestoneStreak : chain;
  } else {
    currentStreakDays = 0;
  }

  // Current Algerian week (Saturday -> Friday UTC) active & goal-met days
  const weekStart = getAlgerianWeekStartUtc(now);
  let weeklyActiveDays = 0;
  let weeklyGoalMetDays = 0;
  for (let i = 0; i < 7; i += 1) {
    const dk = getUtcDateKey(addUtcDays(weekStart, i));
    const bucket = params.dailyBuckets.get(dk);
    if (bucket && (bucket.actualMinutes > 0 || bucket.exercisesCompleted > 0)) {
      weeklyActiveDays += 1;
    }
    if (goalMetSet.has(dk)) {
      weeklyGoalMetDays += 1;
    }
  }

  return {
    currentStreakDays,
    longestStreakDays: Math.max(longestStreakDays, currentStreakDays),
    goalMetDates: sortedDates,
    todayGoalMet,
    yesterdayGoalMet,
    weeklyActiveDays,
    weeklyGoalMetDays,
  };
}

/**
 * Convenience DB helper that loads goal config, effective-dated schedules, unified activities,
 * and milestones for a user and computes accurate live streaks.
 */
export async function getAccurateStreaksForUser(
  uid: string,
  options?: {
    goalType?: 'TIME' | 'EXERCISES';
    targetMinutes?: number;
    targetExercises?: number;
    now?: Date;
    preloadedActivities?: UnifiedStudyActivity[];
  }
): Promise<StreakComputationResult> {
  const now = options?.now ?? new Date();
  const [activities, milestones, goalSchedules, goalConfigRows] = await Promise.all([
    options?.preloadedActivities
      ? Promise.resolve(options.preloadedActivities)
      : loadUnifiedStudyActivitiesForUser(uid),
    db
      .select({
        milestoneDateUtc: dailyGoalMilestones.milestoneDateUtc,
        streakAfter: dailyGoalMilestones.streakAfter,
      })
      .from(dailyGoalMilestones)
      .where(eq(dailyGoalMilestones.profileUid, uid)),
    loadDailyGoalSchedulesForUser(uid),
    options?.goalType && options?.targetMinutes && options?.targetExercises
      ? Promise.resolve([])
      : db
          .select({
            dailyGoalType: studentProgress.dailyGoalType,
            dailyGoalTargetMinutes: studentProgress.dailyGoalTargetMinutes,
            dailyGoalTargetExercises: studentProgress.dailyGoalTargetExercises,
          })
          .from(studentProgress)
          .where(
            and(
              eq(studentProgress.profileUid, uid),
              eq(studentProgress.weakTopicTag, DAILY_GOAL_CONFIG_TAG)
            )
          )
          .limit(1),
  ]);

  const cfg = goalConfigRows[0];
  const goalType: 'TIME' | 'EXERCISES' =
    options?.goalType ?? (cfg?.dailyGoalType === 'EXERCISES' ? 'EXERCISES' : 'TIME');
  const targetMinutes = options?.targetMinutes ?? cfg?.dailyGoalTargetMinutes ?? 90;
  const targetExercises = options?.targetExercises ?? cfg?.dailyGoalTargetExercises ?? 5;

  const dailyBuckets = aggregateActivitiesByUtcDate(activities);
  return computeAccurateStreaks({
    dailyBuckets,
    goalType,
    targetMinutes,
    targetExercises,
    goalSchedules,
    milestones,
    now,
  });
}

// ============================================================================
// POINT-WEIGHTED MASTERY, MOCK STATS & COEFFICIENT-WEIGHTED PREDICTED GRADE
// ============================================================================

export interface VerifiedAttemptLike {
  id: number;
  subjectName: string;
  attemptType: string;
  score: number;
  maxScore: number;
  accuracyPercent: number;
  durationSeconds: number;
  weakTopicsJson?: string[];
  completedAt: Date | string;
}

export interface MockExamStats {
  completedCount: number;
  averageScore20: number | null;
  bestScore20: number | null;
  latestScore20: number | null;
  totalMinutes: number;
}

export interface ComputedSubjectPerformance {
  id: number;
  code: string;
  name: string;
  arabicName: string;
  coeff: number;
  colorToken: string;
  masteryPercent: number;
  gradedAccuracyPercent: number | null;
  lessonCompletionPercent: number | null;
  gradeOn20: number | null;
  attemptsCount: number;
  studyMinutes: number;
  completedLessonsCount: number;
  totalLessonsCount: number;
  weakTopic: string;
  status: 'MASTERED' | 'IN_PROGRESS' | 'NOT_STARTED';
}

export interface PredictedGradeResult {
  hasPerformanceData: boolean;
  predictedGrade: number | null;
  weightedAverage20: number | null;
  masteredExamsBonus: number;
  gradedAttemptsCount: number;
  overallAccuracyPercent: number;
}

/**
 * Computes deterministic mock examination statistics from verified `TIMED_MOCK` attempts.
 */
export function computeMockExamStats(attempts: VerifiedAttemptLike[]): MockExamStats {
  const mocks = attempts
    .filter((a) => a.attemptType === 'TIMED_MOCK' && a.maxScore > 0)
    .sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime());

  if (mocks.length === 0) {
    return {
      completedCount: 0,
      averageScore20: null,
      bestScore20: null,
      latestScore20: null,
      totalMinutes: 0,
    };
  }

  const scores20 = mocks.map((m) => Math.max(0, Math.min(20, (m.score / m.maxScore) * 20)));
  const avg = scores20.reduce((sum, s) => sum + s, 0) / scores20.length;
  const best = Math.max(...scores20);
  const latest = scores20[0];
  const totalMinutes = mocks.reduce(
    (sum, m) => sum + durationSecondsToRecordedMinutes(m.durationSeconds),
    0
  );

  return {
    completedCount: mocks.length,
    averageScore20: round2(avg),
    bestScore20: round2(best),
    latestScore20: round2(latest),
    totalMinutes,
  };
}

/**
 * Computes canonical subject-level performance, point-weighted mastery, overall accuracy,
 * and coefficient-weighted predicted BAC/BEM grade (/20).
 */
export function computeSubjectMasteryAndGrade(params: {
  subjectsList: SubjectRef[];
  verifiedAttempts: VerifiedAttemptLike[];
  activities: UnifiedStudyActivity[];
  completedLessonIdsBySubject: Map<number, number>;
  totalPublishedLessonsBySubject: Map<number, number>;
  subjectWeakTags?: Map<number, string>;
  masteredPublishedExamsCount: number;
}): {
  subjectPerformance: ComputedSubjectPerformance[];
  gradeSummary: PredictedGradeResult;
  mockExamStats: MockExamStats;
} {
  const {
    subjectsList,
    verifiedAttempts,
    activities,
    completedLessonIdsBySubject,
    totalPublishedLessonsBySubject,
    subjectWeakTags,
    masteredPublishedExamsCount,
  } = params;

  const gradedAttempts = verifiedAttempts.filter(
    (a) => isVerifiedGradedAttemptType(a.attemptType) && a.maxScore > 0
  );

  // Map attempts to canonical subjects
  const attemptsBySubjectId = new Map<number, VerifiedAttemptLike[]>();
  const unmappedAttempts: VerifiedAttemptLike[] = [];

  for (const a of gradedAttempts) {
    const sub = resolveCanonicalSubject(a.subjectName, subjectsList);
    if (sub) {
      const list = attemptsBySubjectId.get(sub.id) ?? [];
      list.push(a);
      attemptsBySubjectId.set(sub.id, list);
    } else {
      unmappedAttempts.push(a);
    }
  }

  // Map actual study minutes from unified activities to canonical subjects
  const minutesBySubjectId = new Map<number, number>();
  for (const act of activities) {
    let subId = act.subjectId;
    if (!subId && act.label) {
      subId = resolveCanonicalSubject(act.label, subjectsList)?.id ?? null;
    }
    if (subId) {
      minutesBySubjectId.set(subId, (minutesBySubjectId.get(subId) ?? 0) + act.durationMinutes);
    }
  }

  // Overall point-weighted accuracy across ALL verified graded attempts (including TIMED_MOCK!)
  const totalEarnedPoints = gradedAttempts.reduce((sum, a) => sum + Math.max(0, a.score), 0);
  const totalMaxPoints = gradedAttempts.reduce((sum, a) => sum + Math.max(0, a.maxScore), 0);
  const overallAccuracyPercent =
    totalMaxPoints > 0
      ? Math.max(0, Math.min(100, Math.round((totalEarnedPoints / totalMaxPoints) * 100)))
      : 0;

  let weightedGradeSum = 0;
  let totalCoeffWeight = 0;

  const subjectPerformance: ComputedSubjectPerformance[] = subjectsList.map((sub) => {
    const subAttempts = attemptsBySubjectId.get(sub.id) ?? [];
    const earned = subAttempts.reduce((sum, a) => sum + Math.max(0, a.score), 0);
    const maxPts = subAttempts.reduce((sum, a) => sum + Math.max(0, a.maxScore), 0);
    const gradedAccuracyPercent =
      maxPts > 0 ? Math.max(0, Math.min(100, Math.round((earned / maxPts) * 100))) : null;
    const rawGradeOn20 =
      maxPts > 0 ? Math.max(0, Math.min(20, (earned / maxPts) * 20)) : null;
    const gradeOn20 = rawGradeOn20 !== null ? round2(rawGradeOn20) : null;

    if (rawGradeOn20 !== null) {
      const weight = Math.max(1, sub.coefficient || 1);
      weightedGradeSum += rawGradeOn20 * weight;
      totalCoeffWeight += weight;
    }

    const totalLessonsCount = totalPublishedLessonsBySubject.get(sub.id) ?? 0;
    const completedLessonsCount = Math.min(
      totalLessonsCount,
      completedLessonIdsBySubject.get(sub.id) ?? 0
    );
    const lessonCompletionPercent =
      totalLessonsCount > 0 && completedLessonsCount > 0
        ? Math.round((completedLessonsCount / totalLessonsCount) * 100)
        : null;

    let masteryPercent = 0;
    if (gradedAccuracyPercent !== null && lessonCompletionPercent !== null) {
      masteryPercent = Math.round(0.8 * gradedAccuracyPercent + 0.2 * lessonCompletionPercent);
    } else if (gradedAccuracyPercent !== null) {
      masteryPercent = gradedAccuracyPercent;
    } else if (lessonCompletionPercent !== null) {
      masteryPercent = lessonCompletionPercent;
    }
    masteryPercent = Math.max(0, Math.min(100, masteryPercent));

    const studyMinutes = minutesBySubjectId.get(sub.id) ?? 0;
    const hasActivity = subAttempts.length > 0 || completedLessonsCount > 0 || studyMinutes > 0;
    const status: 'MASTERED' | 'IN_PROGRESS' | 'NOT_STARTED' =
      masteryPercent >= 80 ? 'MASTERED' : hasActivity ? 'IN_PROGRESS' : 'NOT_STARTED';

    // Pick most recent weak topic from graded attempts if present, else stored weak tag
    const recentWeak = subAttempts
      .slice()
      .sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())
      .find((a) => Array.isArray(a.weakTopicsJson) && a.weakTopicsJson.length > 0)
      ?.weakTopicsJson?.[0];

    return {
      id: sub.id,
      code: sub.code,
      name: sub.name,
      arabicName: sub.arabicName,
      coeff: sub.coefficient,
      colorToken: sub.colorToken,
      masteryPercent,
      gradedAccuracyPercent,
      lessonCompletionPercent,
      gradeOn20,
      attemptsCount: subAttempts.length,
      studyMinutes,
      completedLessonsCount,
      totalLessonsCount,
      weakTopic: recentWeak ?? subjectWeakTags?.get(sub.id) ?? '',
      status,
    };
  });

  // Include unmapped graded attempts with default coefficient 1 so no verified performance is dropped
  if (unmappedAttempts.length > 0) {
    const earned = unmappedAttempts.reduce((sum, a) => sum + Math.max(0, a.score), 0);
    const maxPts = unmappedAttempts.reduce((sum, a) => sum + Math.max(0, a.maxScore), 0);
    if (maxPts > 0) {
      const grade20 = Math.max(0, Math.min(20, (earned / maxPts) * 20));
      weightedGradeSum += grade20;
      totalCoeffWeight += 1;
    }
  }

  // Deterministic ordering: practiced subjects first (attempts, studyMinutes, mastery, coeff, id)
  subjectPerformance.sort((a, b) => {
    const aActive = a.attemptsCount > 0 || a.studyMinutes > 0 || a.completedLessonsCount > 0 ? 1 : 0;
    const bActive = b.attemptsCount > 0 || b.studyMinutes > 0 || b.completedLessonsCount > 0 ? 1 : 0;
    if (bActive !== aActive) return bActive - aActive;
    if (b.attemptsCount !== a.attemptsCount) return b.attemptsCount - a.attemptsCount;
    if (b.studyMinutes !== a.studyMinutes) return b.studyMinutes - a.studyMinutes;
    if (b.coeff !== a.coeff) return b.coeff - a.coeff;
    return a.id - b.id;
  });

  const hasPerformanceData = totalCoeffWeight > 0 && gradedAttempts.length > 0;
  let predictedGrade: number | null = null;
  let weightedAverage20: number | null = null;
  let masteredExamsBonus = 0;

  if (hasPerformanceData) {
    weightedAverage20 = round2(weightedGradeSum / totalCoeffWeight);
    masteredExamsBonus = round2(Math.min(0.5, Math.max(0, masteredPublishedExamsCount) * 0.15));
    predictedGrade = round2(Math.max(0, Math.min(20, weightedAverage20 + masteredExamsBonus)));
  }

  return {
    subjectPerformance,
    gradeSummary: {
      hasPerformanceData,
      predictedGrade,
      weightedAverage20,
      masteredExamsBonus,
      gradedAttemptsCount: gradedAttempts.length,
      overallAccuracyPercent,
    },
    mockExamStats: computeMockExamStats(gradedAttempts),
  };
}
