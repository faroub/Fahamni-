import { createHash } from 'crypto';
import { and, eq } from 'drizzle-orm';

export class IdempotencyError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function normalizeIdempotencyKey(raw: unknown, fallback: string): string {
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) return fallback;
  if (key.length > 255) throw new IdempotencyError('Idempotency-Key exceeds 255 characters.', 400, 'INVALID_IDEMPOTENCY_KEY');
  if (!/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new IdempotencyError('Idempotency-Key may only contain alphanumerics, dot, dash, underscore and colon.', 400, 'INVALID_IDEMPOTENCY_KEY');
  }
  return key;
}

export function payloadHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

type ColumnMap = {
  profileUid: any;
  idempotencyKey: any;
  requestHash: any;
};

/**
 * Insert a learning activity row with (profileUid, idempotencyKey) uniqueness.
 * Concurrent duplicates serialize on the unique index; the loser replays the
 * winner's row when the payload hash matches, or receives 409 on mismatch.
 */
export async function insertIdempotentActivity(
  db: any,
  table: any,
  cols: ColumnMap,
  input: { profileUid: string; key: string; requestHash: string; values: Record<string, unknown> }
): Promise<{ created: boolean; existing?: any }> {
  const values = {
    ...input.values,
    profileUid: input.profileUid,
    idempotencyKey: input.key,
    requestHash: input.requestHash,
  };

  try {
    await db.insert(table).values(values);
    return { created: true };
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (!/UNIQUE|constraint/i.test(msg)) throw err;

    const [existing] = await db
      .select()
      .from(table)
      .where(and(eq(cols.profileUid, input.profileUid), eq(cols.idempotencyKey, input.key)))
      .limit(1);

    if (!existing) throw err; // insert failed for a non-unique reason after all

    if ((existing.requestHash ?? null) !== input.requestHash) {
      throw new IdempotencyError(
        'This Idempotency-Key was already used with a different payload.',
        409,
        'IDEMPOTENCY_MISMATCH'
      );
    }
    return { created: false, existing };
  }
}
