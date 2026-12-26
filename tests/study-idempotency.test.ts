// Regression tests for learning-activity idempotency (Prompt 02).
// Exercises the shared helper against a fake D1 that enforces the real
// (profileUid, idempotencyKey) unique index and stores request_hash.
import assert from 'node:assert/strict';
import { insertIdempotentActivity, normalizeIdempotencyKey, payloadHash } from '../functions/api/dashboard/study-goal/idempotency.ts';

type Row = any;
const cols = {
  profileUid: { name: 'profile_uid' },
  idempotencyKey: { name: 'idempotency_key' },
  requestHash: { name: 'request_hash' },
};

function createFakeDb() {
  const rows = new Map<string, Row>();
  const table = { __table: 'learning_activity_events' };
  const db = {
    insert: (_t: any) => ({
      values: (v: Row) => {
        const k = `${v.profileUid}\u0000${v.idempotencyKey}`;
        if (rows.has(k)) {
          throw new Error('UNIQUE constraint failed: learning_activity_events.profile_uid, learning_activity_events.idempotency_key');
        }
        rows.set(k, v);
        return Promise.resolve();
      },
    }),
    select: () => ({
      from: (_t: any) => ({
        where: (_w: any) => ({
          limit: async (n: number) => {
            const out = Array.from(rows.values()).slice(0, n);
            return out;
          },
        }),
      }),
    }),
  };
  return { db, rows };
}

async function main() {
  // Same user, same key, same payload -> replay, no duplicate.
  {
    const { db, rows } = createFakeDb();
    const input = { profileUid: 'u1', key: 'k1', requestHash: 'h1', values: { durationMinutes: 30, label: 'x' } };
    const a = await insertIdempotentActivity(db, {}, cols, input);
    const b = await insertIdempotentActivity(db, {}, cols, input);
    assert.equal(a.created, true, 'first insert creates');
    assert.equal(b.created, false, 'replay is not a new insert');
    assert.equal(rows.size, 1, 'no duplicate row');
  }

  // Same user, same key, different payload -> 409 mismatch.
  {
    const { db, rows } = createFakeDb();
    const base = { profileUid: 'u1', key: 'k2', values: { durationMinutes: 30, label: 'x' } };
    await insertIdempotentActivity(db, {}, cols, { ...base, requestHash: 'h1' });
    await assert.rejects(
      () => insertIdempotentActivity(db, {}, cols, { ...base, requestHash: 'h2' }),
      (e: any) => e.status === 409 && e.code === 'IDEMPOTENCY_MISMATCH'
    );
    assert.equal(rows.size, 1, 'mismatch did not create a second row');
  }

  // Same key, different users -> separate rows (no cross-account collision).
  {
    const { db, rows } = createFakeDb();
    const input = { key: 'same', requestHash: 'h', values: { durationMinutes: 10, label: 'y' } };
    await insertIdempotentActivity(db, {}, cols, { ...input, profileUid: 'u1' });
    await insertIdempotentActivity(db, {}, cols, { ...input, profileUid: 'u2' });
    assert.equal(rows.size, 2, 'same key across users creates separate rows');
  }

  // Concurrent duplicate requests -> one create, one replay.
  {
    const { db, rows } = createFakeDb();
    const input = { profileUid: 'u1', key: 'k3', requestHash: 'h3', values: { durationMinutes: 20, label: 'z' } };
    const results = await Promise.all([
      insertIdempotentActivity(db, {}, cols, input),
      insertIdempotentActivity(db, {}, cols, input),
    ]);
    assert.equal(results.filter((r) => r.created).length, 1, 'exactly one create under concurrency');
    assert.equal(results.filter((r) => !r.created).length, 1, 'exactly one replay under concurrency');
    assert.equal(rows.size, 1, 'concurrent duplicates produced one row');
  }

  // Key validation and payload hashing.
  assert.throws(() => normalizeIdempotencyKey('bad key!', 'fallback'), (e: any) => e.code === 'INVALID_IDEMPOTENCY_KEY');
  assert.equal(normalizeIdempotencyKey('  ', 'fallback'), 'fallback');
  assert.notEqual(payloadHash({ a: 1 }), payloadHash({ a: 2 }));

  console.log('study-idempotency: all checks passed');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
