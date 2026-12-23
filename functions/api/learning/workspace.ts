import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);

    return jsonResponse({ workspace: { lessons: [], progress: [] } });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
