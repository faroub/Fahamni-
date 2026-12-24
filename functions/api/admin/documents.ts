import { createD1Db, authenticateRequestWithDb, jsonResponse, errorResponse, requireAdmin } from '../_shared.ts';
import { documents } from '../../../src/db/schema.d1.ts';
import { asc, sql } from 'drizzle-orm';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export const onRequestGet = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    await requireAdmin(context, token);

    const db = await createD1Db(context.env);

    const url = new URL(context.request.url);
    const rawLimit = Number(url.searchParams.get('limit') ?? DEFAULT_LIMIT);
    const rawOffset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_LIMIT) : DEFAULT_LIMIT;
    const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0;

    const docs = await db
      .select()
      .from(documents)
      .orderBy(asc(documents.createdAt), asc(documents.id))
      .limit(limit)
      .offset(offset);

    return jsonResponse({ documents: docs, limit, offset });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
