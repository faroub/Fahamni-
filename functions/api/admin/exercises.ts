import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { exercises } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    let body: { subjectId?: number; branchId?: number; lessonId?: number; exerciseType?: string; difficulty?: string; promptText?: string; correctAnswer?: string; points?: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.promptText || !body.correctAnswer) {
      return errorResponse('promptText and correctAnswer are required.', 400, 'MISSING_FIELDS');
    }

    const db = await createD1Db(context.env);

    const [created] = await db
      .insert(exercises)
      .values({
        subjectId: body.subjectId ?? null,
        branchId: body.branchId ?? null,
        lessonId: body.lessonId ?? null,
        exerciseType: body.exerciseType ?? 'MCQ',
        difficulty: body.difficulty ?? 'Medium',
        promptText: body.promptText,
        formulaLatex: '',
        optionsJson: [],
        correctAnswer: body.correctAnswer,
        explanationJson: {},
        trapTip: '',
        points: body.points ?? 2,
        isPublished: true,
      })
      .returning();

    return jsonResponse({ exercise: created }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
