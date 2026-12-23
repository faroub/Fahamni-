import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { branches } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    let body: { levelId: number; code?: string; name?: string; arabicName?: string };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.code || !body.name || !body.arabicName || body.levelId === undefined) {
      return errorResponse('code, name, arabicName, and levelId are required.', 400, 'MISSING_FIELDS');
    }

    const db = await createD1Db(context.env);

    const [created] = await db
      .insert(branches)
      .values({
        levelId: body.levelId,
        code: body.code,
        name: body.name,
        arabicName: body.arabicName,
      })
      .returning();

    return jsonResponse({ branch: created }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
