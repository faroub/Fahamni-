import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../_shared.ts';
import { dailyStudyTasks } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const tasks = await db
      .select()
      .from(dailyStudyTasks)
      .where(eq(dailyStudyTasks.profileUid, token.uid));

    return jsonResponse({ tasks });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);
    const body = await context.request.json();

    const today = new Date().toISOString().slice(0, 10);

    const [task] = await db
      .insert(dailyStudyTasks)
      .values({
        profileUid: token.uid,
        taskDate: today,
        title: body.title,
        category: body.category || 'STUDY_SESSION',
        estimatedMinutes: body.estimatedMinutes ?? 20,
      })
      .returning();

    return jsonResponse({ result: task }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
