import { createD1Db, authenticateRequest, jsonResponse, errorResponse , authenticateRequestWithDb} from '../../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    await authenticateRequestWithDb(context.request, context.env);
    return jsonResponse({ exams: [], total: 0 });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
