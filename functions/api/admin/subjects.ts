import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';
import { subjects } from '../../../src/db/schema.d1.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    let body: { code?: string; name?: string; arabicName?: string; branchId?: number; coefficient?: number };
    try {
      body = await context.request.json();
    } catch {
      return errorResponse('Invalid JSON body.', 400, 'INVALID_JSON');
    }

    if (!body.code || !body.name || !body.arabicName) {
      return errorResponse('code, name, and arabicName are required.', 400, 'MISSING_FIELDS');
    }

    const db = await createD1Db(context.env);

    const [created] = await db
      .insert(subjects)
      .values({
        code: body.code,
        name: body.name,
        arabicName: body.arabicName,
        branchId: body.branchId ?? null,
        coefficient: body.coefficient ?? 3,
      })
      .returning();

    return jsonResponse({ subject: created }, 201);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
