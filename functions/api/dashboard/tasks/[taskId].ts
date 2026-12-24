import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../_shared.ts';
import { dailyStudyTasks } from '../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    const taskId = Number(context.params?.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return errorResponse('Invalid task id.', 400, 'INVALID_TASK_ID');
    }

    let body: { isCompleted?: boolean };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (body.isCompleted === undefined) {
      return errorResponse('Invalid task update payload.', 400, 'INVALID_TASK_UPDATE');
    }

    const db = await createD1Db(context.env);

    const [existing] = await db
      .select()
      .from(dailyStudyTasks)
      .where(eq(dailyStudyTasks.id, taskId))
      .limit(1);

    if (!existing) {
      return errorResponse('Daily study task not found.', 404, 'TASK_NOT_FOUND');
    }

    if (existing.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    const updatedAt = new Date().toISOString();
    const updates: Record<string, unknown> = {
      isCompleted: body.isCompleted,
      updatedAt,
    };
    if (body.isCompleted) {
      updates.completedAt = updatedAt;
    }

    await db
      .update(dailyStudyTasks)
      .set(updates)
      .where(eq(dailyStudyTasks.id, taskId));

    const [updated] = await db
      .select()
      .from(dailyStudyTasks)
      .where(eq(dailyStudyTasks.id, taskId))
      .limit(1);

    return jsonResponse(updated);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};

export const onRequestDelete = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    const taskId = Number(context.params?.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return errorResponse('Invalid task id.', 400, 'INVALID_TASK_ID');
    }

    const db = await createD1Db(context.env);

    const [existing] = await db
      .select()
      .from(dailyStudyTasks)
      .where(eq(dailyStudyTasks.id, taskId))
      .limit(1);

    if (!existing) {
      return errorResponse('Daily study task not found.', 404, 'TASK_NOT_FOUND');
    }

    if (existing.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    await db
      .delete(dailyStudyTasks)
      .where(eq(dailyStudyTasks.id, taskId));

    return jsonResponse({ ok: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
