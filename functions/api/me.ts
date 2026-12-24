import { createD1Db, authenticateRequest, authenticateRequestWithDb, jsonResponse, errorResponse } from './_shared.ts';
import { profiles, studentProfiles } from '../../src/db/schema.d1.ts';
import { eq } from 'drizzle-orm';

export const onRequestGet = async (context: any) => {
  try {
    // 1. Authenticate
    const token = await authenticateRequestWithDb(context.request, context.env);

    // 2. Get D1 database
    const db = await createD1Db(context.env);

    // 3. Fetch profile + student profile
    const profile = await db
      .select()
      .from(profiles)
      .where(eq(profiles.uid, token.uid))
      .limit(1);

    if (profile.length === 0) {
      return errorResponse('Account not found.', 404, 'ACCOUNT_NOT_FOUND');
    }

    const studentProfile = await db
      .select()
      .from(studentProfiles)
      .where(eq(studentProfiles.profileUid, token.uid))
      .limit(1);

    return jsonResponse({
      account: {
        ...profile[0],
        studentProfile: studentProfile[0] || null,
      },
    });
  } catch (err: any) {
    if (err.status) {
      return errorResponse(err.message, err.status, err.code || 'ERROR');
    }
    return errorResponse('Internal server error.', 500, 'INTERNAL_ERROR');
  }
};
