import { createD1Db, authenticateRequest, jsonResponse, errorResponse } from '../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    return errorResponse('Document stream endpoint requires R2 document storage configuration.', 501, 'DOCUMENT_SERVICE_NOT_CONFIGURED');
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
