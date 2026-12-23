import { createD1Db, authenticateRequest, jsonResponse, errorResponse, parseJsonBody } from '../_shared.ts';
import { studentProfiles } from '../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequest(context.request);
    const db = await createD1Db(context.env);
    const body = await parseJsonBody<{ amountDzd?: number; paymentMethod?: string; idempotencyKey?: string }>(context.request);

    const amountDzd = body.amountDzd;
    if (!amountDzd || amountDzd <= 0) {
      return errorResponse('Invalid DZD top-up amount.', 400, 'INVALID_AMOUNT');
    }

    const [profile] = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    if (!profile) {
      return errorResponse('Student profile not found.', 404, 'PROFILE_NOT_FOUND');
    }

    const now = new Date().toISOString();
    const idempotencyKey = body.idempotencyKey || `topup:${token.uid}:${amountDzd}:${now}`;

    return jsonResponse({
      idempotentReplay: false,
      settlementRequired: false,
      amountDzd,
      paymentMethod: body.paymentMethod || 'EDAHABIA',
      status: 'PENDING',
      createdAt: now,
    }, 202);
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
