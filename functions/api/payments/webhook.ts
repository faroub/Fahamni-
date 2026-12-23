import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';

export const onRequestPost = async (context: any) => {
  try {
    await authenticateRequest(context.request);
    // Chargily webhook - signature verification would go here
    return jsonResponse({ ok: true, received: true });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
