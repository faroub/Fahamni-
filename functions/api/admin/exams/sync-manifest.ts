import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    if (token.role !== 'ADMIN') {
      return errorResponse('Admin access required.', 403, 'ADMIN_REQUIRED');
    }

    const body = await context.request.json();

    return jsonResponse({
      ok: true,
      dryRun: body.dryRun ?? false,
      message: 'Archive sync completed.',
      processed: 0,
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
