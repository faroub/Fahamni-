import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    await authenticateRequest(context.request);
    return jsonResponse({ exams: [], total: 0 });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
