import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, parseJsonBody } from '../../_shared.ts';
import { dailyStudyTasks } from '../../../../src/db/schema.d1.ts';
import { and, eq } from 'drizzle-orm';

function bad(message: string, code: string) {
  const err = new Error(message) as Error & { code?: string; status?: number };
  err.code = code;
  err.status = 400;
  return err;
}

export const onRequestPatch = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const taskId = Number(context.params?.taskId);
    if (!Number.isInteger(taskId) || taskId <= 0) {
      return errorResponse('Invalid task id.', 400, 'INVALID_TASK_ID');
    }

    const body = await parseJsonBody<{ isCompleted?: unknown }>(context.request);
    if (typeof body.isCompleted !== 'boolean') {
      return errorResponse('isCompleted must be a boolean.', 400, 'INVALID_TASK_UPDATE');
    }

    const db = await createD1Db(context.env);
    const [existing] = await db
      .select()
      .from(dailyStudyTasks)
      .where(and(eq(dailyStudyTasks.id, taskId), eq(dailyStudyTasks.profileUid, token.uid)))
      .limit(1);

    if (!existing) {
      return errorResponse('Daily study task not found.', 404, 'TASK_NOT_FOUND');
    }

    // Idempotent: a repeated completion/revert writes nothing and double-counts nothing.
    if (existing.isCompleted === body.isCompleted) {
      return jsonResponse(existing);
    }

    const updatedAt = new Date().toISOString();
    const creditsMinutes = body.isCompleted ? Math.min(60, existing.estimatedMinutes) : 0;
    const creditsExercise = body.isCompleted && existing.category === 'EXERCISE' ? 1 : 0;

    const [updated] = await db
      .update(dailyStudyTasks)
      .set({
        isCompleted: body.isCompleted,
        completedAt: body.isCompleted ? updatedAt : null,
        creditedMinutes: creditsMinutes,
        creditedExerciseDelta: creditsExercise,
        updatedAt,
      })
      .where(and(eq(dailyStudyTasks.id, taskId), eq(dailyStudyTasks.profileUid, token.uid)))
      .returning();

    return jsonResponse(updated ?? existing);
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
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
      .select({ id: dailyStudyTasks.id })
      .from(dailyStudyTasks)
      .where(and(eq(dailyStudyTasks.id, taskId), eq(dailyStudyTasks.profileUid, token.uid)))
      .limit(1);

    if (!existing) {
      return errorResponse('Daily study task not found.', 404, 'TASK_NOT_FOUND');
    }

    await db
      .delete(dailyStudyTasks)
      .where(and(eq(dailyStudyTasks.id, taskId), eq(dailyStudyTasks.profileUid, token.uid)));

    return jsonResponse({ ok: true });
  } catch (err: any) {
    if (err.status) return errorResponse(err.message, err.status, err.code || 'ERROR');
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
