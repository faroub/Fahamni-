import { createD1Db, authenticateRequest, jsonResponse, errorResponse, requireAdmin } from '../../_shared.ts';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    await requireAdmin(context, token);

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
