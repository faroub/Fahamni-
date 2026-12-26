import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { dailyStudyTasks } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

const VALID_CATEGORIES = ['EXERCISE', 'LESSON', 'STUDY_SESSION', 'EXAM_REVIEW'] as const;

function bad(message: string, code: string) {
  const err = new Error(message) as Error & { code?: string; status?: number };
  err.code = code;
  err.status = 400;
  return err;
}

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const today = new Date().toISOString().slice(0, 10);
    const tasks = await db
      .select()
      .from(dailyStudyTasks)
      .where(eq(dailyStudyTasks.profileUid, token.uid))
      .orderBy(dailyStudyTasks.taskDate);
    return jsonResponse({ tasks });
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const body = await parseJsonBody<{ title?: string; category?: string; estimatedMinutes?: number }>(context.request);

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 200) {
      throw bad('title must be a string between 1 and 200 characters.', 'INVALID_TASK_TITLE');
    }
    const category = body.category ?? 'STUDY_SESSION';
    if (!VALID_CATEGORIES.includes(category as any)) {
      throw bad('category must be one of EXERCISE, LESSON, STUDY_SESSION, EXAM_REVIEW.', 'INVALID_TASK_CATEGORY');
    }
    const estimatedMinutes =
      body.estimatedMinutes === undefined ? 20 : body.estimatedMinutes;
    if (
      typeof estimatedMinutes !== 'number' ||
      !Number.isInteger(estimatedMinutes) ||
      estimatedMinutes < 1 ||
      estimatedMinutes > 1440
    ) {
      throw bad('estimatedMinutes must be an integer between 1 and 1440.', 'INVALID_TASK_DURATION');
    }

    const db = await createD1Db(context.env);
    const today = new Date().toISOString().slice(0, 10);
    const [task] = await db
      .insert(dailyStudyTasks)
      .values({
        profileUid: token.uid,
        taskDate: today,
        title,
        category,
        estimatedMinutes,
        sortOrder: 1000,
      })
      .returning();

    return jsonResponse({ task, result: task }, 201);
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
