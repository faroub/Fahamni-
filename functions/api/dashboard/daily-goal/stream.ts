import { createD1Db, authenticateRequest, jsonResponse, errorResponse , authenticateRequestWithDb} from '../../_shared.ts';

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);

    return new Response(
      JSON.stringify({ events: [] }),
      {
        status: 200,
        headers: {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache, no-transform',
          'connection': 'keep-alive',
        },
      }
    );
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
