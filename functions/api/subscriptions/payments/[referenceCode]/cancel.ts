import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from '../../../_shared.ts';
import { payments } from '../../../../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestPost = async (context: any) => {
  try {
    const token = await authenticateRequestWithDb(context.request, context.env);
    const db = await createD1Db(context.env);

    const referenceCode = String(context.params?.referenceCode || '').trim();
    if (!referenceCode || referenceCode.length > 120) {
      return errorResponse('Invalid payment reference code.', 400, 'INVALID_REFERENCE_CODE');
    }

    const [payment] = await db
      .select()
      .from(payments)
      .where(eq(payments.referenceCode, referenceCode))
      .limit(1);

    if (!payment) {
      return errorResponse('Payment not found.', 404, 'PAYMENT_NOT_FOUND');
    }

    if (payment.profileUid !== token.uid) {
      return errorResponse('Access denied.', 403, 'ACCESS_DENIED');
    }

    if (payment.status !== 'PENDING') {
      return errorResponse('Only pending payments can be cancelled.', 400, 'PAYMENT_NOT_PENDING');
    }

    await db
      .update(payments)
      .set({ status: 'CANCELLED', updatedAt: new Date().toISOString() })
      .where(eq(payments.referenceCode, referenceCode));

    return jsonResponse({ ok: true, cancelled: true, referenceCode });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
