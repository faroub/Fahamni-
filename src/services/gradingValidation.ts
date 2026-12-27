// ============================================================================
// CENTRALIZED ASSESSMENT, GRADING PRECISION & MOCK SUJET VALIDATION
// ============================================================================

export class AssessmentError extends Error {
  statusCode: number;
  code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AssessmentError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export const VERIFIED_GRADED_ATTEMPT_TYPES = [
  'MCQ',
  'TRUE_FALSE',
  'PROBLEM_SOLVING',
  'TIMED_MOCK',
  'PRACTICE',
] as const;

export const VERIFIED_GRADED_ATTEMPT_TYPE_SET: ReadonlySet<string> = new Set(
  VERIFIED_GRADED_ATTEMPT_TYPES
);

export interface MockSujetExerciseMeta {
  id: string;
  sujetNumber: 1 | 2;
  title: string;
  maxScore: number;
}

export const MOCK_SUJET_EXERCISES: Readonly<Record<1 | 2, readonly MockSujetExerciseMeta[]>> =
  Object.freeze({
    1: Object.freeze([
      {
        id: 'ex1',
        sujetNumber: 1 as const,
        title: 'التمرين الأول — الاحتمالات والمتغيرات العشوائية',
        maxScore: 4,
      },
      {
        id: 'ex2',
        sujetNumber: 1 as const,
        title: 'التمرين الثاني — الأعداد المركبة والتحويلات',
        maxScore: 4,
      },
      {
        id: 'ex3',
        sujetNumber: 1 as const,
        title: 'التمرين الثالث — المتتاليات العددية',
        maxScore: 5,
      },
      {
        id: 'ex4',
        sujetNumber: 1 as const,
        title: 'التمرين الرابع — دراسة دالة أسية وحساب المساحة',
        maxScore: 7,
      },
    ]),
    2: Object.freeze([
      {
        id: 's2-ex1',
        sujetNumber: 2 as const,
        title: 'التمرين الأول — القواسم والموافقات / الاحتمالات الشرطية',
        maxScore: 4,
      },
      {
        id: 's2-ex2',
        sujetNumber: 2 as const,
        title: 'التمرين الثاني — الهندسة في الفضاء',
        maxScore: 5,
      },
      {
        id: 's2-ex3',
        sujetNumber: 2 as const,
        title: 'التمرين الثالث — المتتاليات والتكامل',
        maxScore: 4,
      },
      {
        id: 's2-ex4',
        sujetNumber: 2 as const,
        title: 'التمرين الرابع — الدوال اللوغاريتمية',
        maxScore: 7,
      },
    ]),
  });

export const MOCK_SUJET_TOTAL_MAX_SCORE = 20;

export function getSujetExercises(sujetNumber: 1 | 2): readonly MockSujetExerciseMeta[] {
  return MOCK_SUJET_EXERCISES[sujetNumber];
}

export function findMockSujetExercise(
  sujetNumber: 1 | 2,
  exerciseId: string
): MockSujetExerciseMeta | null {
  const clean = exerciseId.trim();
  return MOCK_SUJET_EXERCISES[sujetNumber].find((e) => e.id === clean) ?? null;
}

const EPSILON = 1e-6;

/**
 * Verifies a number has at most `maxDecimals` fractional decimal digits
 * (rejecting floating-point garbage like 1.3333333 or 2.1251).
 */
export function hasValidDecimalPrecision(value: number, maxDecimals = 2): boolean {
  if (!Number.isFinite(value)) return false;
  const factor = Math.pow(10, maxDecimals);
  return Math.abs(value * factor - Math.round(value * factor)) < EPSILON;
}

/**
 * Verifies a number is an exact Algerian ONEC 0.25-point increment (0, 0.25, 0.5, 0.75, ...).
 */
export function isQuarterPointIncrement(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  return Math.abs(value * 4 - Math.round(value * 4)) < EPSILON;
}

/**
 * Strictly validates an already-graded score before persistence.
 * Never clamps out-of-range values into valid scores: rejects NaN, Infinity,
 * negative numbers, values exceeding the exercise maximum, precision overflow,
 * and non-0.25 increments.
 */
export function assertValidQuarterPointScore(
  rawScore: unknown,
  authoritativeMaxScore: number,
  fieldName = 'score'
): number {
  if (
    typeof authoritativeMaxScore !== 'number' ||
    !Number.isFinite(authoritativeMaxScore) ||
    authoritativeMaxScore <= 0
  ) {
    throw new AssessmentError(
      500,
      'INVALID_EXERCISE_MAX_SCORE',
      'Exercise maximum points configuration is invalid.'
    );
  }

  if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) {
    throw new AssessmentError(
      422,
      'INVALID_GRADING_SCORE',
      `Invalid ${fieldName}: score must be a finite numeric value.`
    );
  }

  if (rawScore < 0 || rawScore > authoritativeMaxScore + EPSILON) {
    throw new AssessmentError(
      422,
      'SCORE_OUT_OF_RANGE',
      `Invalid ${fieldName}: score (${rawScore}) must be within [0, ${authoritativeMaxScore}].`
    );
  }

  if (!hasValidDecimalPrecision(rawScore, 2)) {
    throw new AssessmentError(
      422,
      'INVALID_SCORE_PRECISION',
      `Invalid ${fieldName}: score (${rawScore}) exceeds allowed 2-decimal precision.`
    );
  }

  if (!isQuarterPointIncrement(rawScore)) {
    throw new AssessmentError(
      422,
      'INVALID_SCORE_INCREMENT',
      `Invalid ${fieldName}: score (${rawScore}) must use 0.25-point ONEC increments.`
    );
  }

  const normalized = Number((Math.round(rawScore * 4) / 4).toFixed(2));
  if (normalized < 0 || normalized > authoritativeMaxScore + EPSILON) {
    throw new AssessmentError(
      422,
      'SCORE_OUT_OF_RANGE',
      `Invalid ${fieldName}: normalized score (${normalized}) exceeds exercise maximum (${authoritativeMaxScore}).`
    );
  }
  return Math.min(authoritativeMaxScore, normalized);
}

/**
 * Validates and normalizes an AI-produced numeric score (allowing up to 2 decimal places
 * from Gemini and snapping to exact 0.25-pt ONEC increments without ever exceeding `maxScore`,
 * while strictly rejecting out-of-range, non-finite, or high-precision garbage values).
 */
export function validateAndNormalizeAiScore(
  rawScore: number,
  maxScore: number
): { ok: true; normalized: number } | { ok: false; reason: string } {
  if (!Number.isFinite(rawScore)) {
    return { ok: false, reason: 'Score must be finite.' };
  }
  if (rawScore < 0 || rawScore > maxScore + EPSILON) {
    return { ok: false, reason: `Score (${rawScore}) must be within [0, ${maxScore}].` };
  }
  if (!hasValidDecimalPrecision(rawScore, 2)) {
    return { ok: false, reason: `Score (${rawScore}) exceeds 2 decimal places of precision.` };
  }
  const snapped = Number((Math.round(rawScore * 4) / 4).toFixed(2));
  if (snapped > maxScore + EPSILON) {
    // Floor down to nearest valid 0.25 increment <= maxScore when snapping near boundary
    const floored = Number((Math.floor((maxScore + EPSILON) * 4) / 4).toFixed(2));
    return { ok: true, normalized: Math.max(0, floored) };
  }
  return { ok: true, normalized: Math.max(0, snapped) };
}
