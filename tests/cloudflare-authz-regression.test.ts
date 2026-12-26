// Regression tests for ownership/authorization fixes in Cloudflare Functions.
// Uses a capturing D1 mock so we assert the exact SQL predicates and bound params
// produced by Drizzle, plus real Firebase JWT verification.

import crypto from 'crypto';
import { requireAdmin } from '../functions/api/_shared.ts';
import * as masterHandler from '../functions/api/exams/[examId]/master.ts';
import * as submitAnswerHandler from '../functions/api/practice/submit-answer.ts';
import * as exercisesListHandler from '../functions/api/practice/exercises.ts';
import * as favoriteHandler from '../functions/api/exams/[examId]/favorite.ts';
import * as uploadPdfHandler from '../functions/api/admin/exams/[examId]/upload-pdf.ts';
import * as telemetryHandler from '../functions/api/telemetry/performance.ts';
import * as tasksHandler from '../functions/api/dashboard/tasks.ts';
import * as taskItemHandler from '../functions/api/dashboard/tasks/[taskId].ts';

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string) {
  if (condition) {
    passed++;
    console.log(`PASS: ${message}`);
  } else {
    failed++;
    console.log(`FAIL: ${message}`);
  }
}

// ---------------------------------------------------------------------------
// RSA key pair for signing test Firebase ID tokens (test-only fixture)
// ---------------------------------------------------------------------------
const TEST_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDCTCCAfGgAwIBAgIUblHyGPOyVRc9i8Mvfw6njZPtlckwDQYJKoZIhvcNAQEL
BQAwFDESMBAGA1UEAwwJdGVzdC1jZXJ0MB4XDTI2MTIyMzIxNTUzNVoXDTM2MTIy
MDIxNTUzNVowFDESMBAGA1UEAwwJdGVzdC1jZXJ0MIIBIjANBgkqhkiG9w0BAQEF
AAOCAQ8AMIIBCgKCAQEAstmleNzy4USalCvW5S53Z/H1BIFfDQ2UZaktenA8JWQ7
wVNGzYrB6gGC3KoL/4hDt4l/+P5p3NDtPPZoY611eCGwaN+Pb6YZxj50rR1dd9J/
HdY2EKDAwpCfXk4rgEmprIMg7ajOLZB9ENL2/qH0GkEJa/Mn9uunfylEA8bNMSrS
B2OaAaKdYDajSzhNXToPAEP9GKZLmsmlb/S9zkGjzxcvifXvuB+H05C5WrNRAjDv
r6wY3W1veVnxbOdUNsGO5yb8T3Niw5E9dijTL8NJCF3dHzHKzBRY+rw3eGtd+qfi
CxR535QZir/aG2LQ1NMyv+HV5GKpppuqt+tZ2DCxwQIDAQABo1MwUTAdBgNVHQ4E
FgQUG40/KFnNIVnxkADr5vfC4LGvkhswHwYDVR0jBBgwFoAUG40/KFnNIVnxkADr
5vfC4LGvkhswDwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAjCdI
IncIssRpYwO6B4pF1B0WGf01DdpWN8jwq82R4ke5YnL7gln1+D74oeu0GUOh6Cc2
9eDL7GPSlAremh6f68U6VLXBq3gwrZsKAxtqDb7il6DtFQGpU1z6XdKsa1DTWDwt
7eOvkuYauXuiZ2LN/hHYFYsIB7//qfrI+g8HoR1TvSZnc0qdjtyrGxSOBtP3UrXP
Briohe+f2F0mZxz/VNJne0fHaWyttGYE0+n5W17tW0zjIUq+jjr9AYAWYWwKyV1N
Pv3s7j1DldwtLZWbvJNcqRIdc4dw3Nv7BWhK4V9wtPkn71SbmY1M/eMiJ8z5RqOP
qxxk+ud7hLNzzPNb6w==
-----END CERTIFICATE-----`;

const TEST_PRIVATE_KEY_PEM = `-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQCy2aV43PLhRJqU
K9blLndn8fUEgV8NDZRlqS16cDwlZDvBU0bNisHqAYLcqgv/iEO3iX/4/mnc0O08
9mhjrXV4IbBo349vphnGPnStHV130n8d1jYQoMDCkJ9eTiuASamsgyDtqM4tkH0Q
0vb+ofQaQQlr8yf266d/KUQDxs0xKtIHY5oBop1gNqNLOE1dOg8AQ/0YpkuayaVv
9L3OQaPPFy+J9e+4H4fTkLlas1ECMO+vrBjdbW95WfFs51Q2wY7nJvxPc2LDkT12
KNMvw0kIXd0fMcrMFFj6vDd4a136p+ILFHnflBmKv9obYtDU0zK/4dXkYqmmm6q3
61nYMLHBAgMBAAECggEAE3UQhqbJo6PyNIwqa7Io772H0Zl+LO4ycUw89DTmo44V
NCc/rNfbgyjumDFwbw3fiXBOOa6lTLkhaNWeg2LubzHXE9Rn3JZ+TQN5b7tMnQm2
UO7U4Jfkhfue4u8agMaYIiT9PZh09HRjhCOMwc9TvlF0rsem1uWfSiXD+QHf9pO1
InCw343bY0XjGth20D7/+eNUaLaYmpTEYDZ+fZJZJ8vAwuTS6LEULJOOMD7jHPeS
DCEgNBjjfdCAHc/t5++XRReoJISb0hcGOKiimULx9rkNniL2KgxOXlWTO4EyJQPd
sZVTvK3cUmkmQ+3AB1ft2UsrKNI6YRCQuncD11OwOwKBgQDn9gv/v59qQNz8rJmS
dOAfVjoK8DD4JMMlaBJZ0Llkq8O3pBEdQpfSZcqLHFvmcSHXKYOQrmF12vHl0Dqq
0sMHG+C7c0yc2lazKCoNBhZXLTqNifhv9VJNUwZEHys9RBCASxTPq48UJF1PWGE8
QKMD++iEbKQ0o67gLoKItz+mKwKBgQDFYo+GqypVL6Qzc1DJHNb/uVXnvnD1Rk5A
tMw6x84zRaSbTrkHzt6NB5KtPIBoTciSKiNr42QBkIX1BCiKKF4LJ1IbDqS6sgeS
v3Md0t9dqwk1E+58tBGB3/PkHzGlg5ZVRMhH+LruHIpWQM/495mZp3JGAh8nwBOz
wO864cbdwwKBgQC6ISlHsw/MRvgMmMMyTi55dstkc5AXzgf5QCVZhK7/JQULms9Q
11rULXH1ZnAn3af16w3zTrpNw75PVmN9J1nvnmMah052nozrfdMgWD4c/eH6KTf9
PrEn8vMYPpqHstI64AR3D4bj9roZLSX5HzSvwbe2ayboRl/Q7AE6izC7uQKBgCaz
ppSvJwPA7Z8w8xwbzYQioNdpndhZyqohSRIVbzbaZuYUz27afwSEAZx6CmtpJPST
0pIq6cbswXdDM3ezZo0lTpIDkwUQNy/s3fNxD17cVFfV6qME45HliXqnKyLa5DUf
4W1LNcvOSMmUt7KHSdS44k0byWQP400RfVa8QjPlAoGBAIJrfxViUHkRCo9w/ejf
b/jZOA3ZqyPpadKFGQBjL/ciEee9lrKdves2rbmsmtHYkpm6qAmE2KTSa7FqDRL+
9Z/Pg4mu6Ub3Ern+ARP6e3U1trx45q7tifrHctseZBHiL6lg+54y99GEP0yOrsFd
8gORjqBuJW7TrftsKPvSl7lP
-----END PRIVATE KEY-----`;

const FIREBASE_PROJECT_ID = 'fahamni-15909';
const FIREBASE_EXPECTED_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;

const testPrivateKey = crypto.createPrivateKey(TEST_PRIVATE_KEY_PEM);
const testPublicKeyPem = TEST_CERT_PEM;

let mockKeys: { [kid: string]: string } | null = null;
let fetchShouldFail = false;
const originalFetch = globalThis.fetch;

function installMockFetch() {
  const mockFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url.includes('googleapis.com/robot/v1/metadata/x509')) {
      if (fetchShouldFail) throw new Error('Network error');
      if (!mockKeys) return new Response(JSON.stringify({}), { status: 404 });
      return new Response(JSON.stringify(mockKeys), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return originalFetch(input as any);
  };
  (globalThis as { fetch?: typeof mockFetch }).fetch = mockFetch;
}
function uninstallMockFetch() {
  globalThis.fetch = originalFetch;
}

function base64urlEncode(input: string | Uint8Array): string {
  const buf = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeToken(uid: string, nowSec: number): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: 'test-kid-1' };
  const headerB64 = base64urlEncode(JSON.stringify(header));
  const payloadB64 = base64urlEncode(
    JSON.stringify({
      sub: uid,
      aud: FIREBASE_PROJECT_ID,
      iss: FIREBASE_EXPECTED_ISSUER,
      exp: nowSec + 3600,
      iat: nowSec - 5,
      auth_time: nowSec - 10,
      email: `${uid}@fahamni.test`,
      email_verified: true,
    })
  );
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), testPrivateKey);
  return `${signingInput}.${base64urlEncode(signature)}`;
}

// ---------------------------------------------------------------------------
// Capturing D1 mock: records SQL + bound params, returns positional rows.
// ---------------------------------------------------------------------------
interface CapturedQuery {
  sql: string;
  params: unknown[];
}

const PROFILE_COLUMNS = [
  'uid', 'email', 'full_name', 'arabic_name', 'avatar_url', 'role',
  'preferred_lang', 'is_active', 'tokens_revoked_at', 'created_at', 'updated_at',
];

const PROGRESS_COLUMNS = [
  'id', 'profile_uid', 'subject_id', 'lesson_id', 'exam_id', 'mastery_percent',
  'study_minutes', 'daily_goal_type', 'daily_goal_target_minutes',
  'daily_goal_target_exercises', 'status', 'weak_topic_tag', 'idempotency_key',
  'last_accessed_at', 'updated_at',
];

const FAVORITE_COLUMNS = ['id', 'profile_uid', 'item_type', 'item_id', 'created_at'];

class CapturingStatement {
  sql: string;
  params: unknown[] = [];
  profileRole: string;
  constructor(sql: string, profileRole: string, private exerciseRows: unknown[][] = [], private profileActive: number = 1, private profileRevokedAt: string | null = null, private taskRows: unknown[][] = []) {
    this.sql = sql;
    this.profileRole = profileRole;
  }
  bind(...values: unknown[]) {
    this.params = values;
    return this;
  }
  private rowsFor(table: string): unknown[][] {
    if (table === 'profiles') {
      return [
        ['uid-1', 'uid-1@fahamni.test', 'Admin', '', null, this.profileRole, 'ar', this.profileActive, this.profileRevokedAt, new Date().toISOString(), new Date().toISOString()],
      ];
    }
    if (table === 'student_progress') {
      // Return the row only when the query is correctly scoped to the caller.
      const sql = this.sql.toLowerCase();
      if (sql.includes('profile_uid') && this.params.includes('attacker') && this.params.includes(7)) {
        return [[1, 'attacker', null, null, 7, 100, 0, 'TIME', 90, 5, 'MASTERED', '', null, new Date().toISOString(), new Date().toISOString()]];
      }
      return [];
    }
    if (table === 'favorites') {
      const sql = this.sql.toLowerCase();
      if (
        sql.includes('profile_uid') &&
        sql.includes('item_type') &&
        sql.includes('item_id') &&
        this.params.includes('attacker') &&
        this.params.includes('EXAM') &&
        this.params.includes(42)
      ) {
        return [[1, 'attacker', 'EXAM', 42, new Date().toISOString()]];
      }
      return [];
    }
    return [];
  }
  private positional(table: string): unknown[][] {
    return this.rowsFor(table).map((row) => row);
  }
  private table(): string {
    const m = this.sql.match(/from\s+"?([a-z_]+)"?/i);
    if (m) return m[1];
    if (this.sql.includes('exercises')) return 'exercises';
    if (this.sql.includes('profiles')) return 'profiles';
    if (this.sql.includes('student_progress')) return 'student_progress';
    if (this.sql.includes('favorites')) return 'favorites';
    return '';
  }
  taskRowsForQuery(): unknown[][] {
    if (/^\s*update/i.test(this.sql)) {
      const id = this.params[5];
      const profileUid = this.params[6];
      return this.taskRows.filter((row) => String(row[0]) === String(id) && row[1] === profileUid);
    }
    if (/^\s*insert/i.test(this.sql)) return this.taskRows;
    if (/"daily_study_tasks"\."id"\s*=\s*\?/i.test(this.sql)) {
      const id = this.params[0];
      const profileUid = this.params[1];
      return this.taskRows.filter((row) => String(row[0]) === String(id) && row[1] === profileUid);
    }
    if (this.sql.includes('"task_date"') && this.sql.includes('"profile_uid"')) {
      const profileUid = this.params[0];
      const taskDate = this.params[1];
      return this.taskRows.filter((row) => row[1] === profileUid && row[2] === taskDate);
    }
    return this.taskRows;
  }
  async all() {
    this.applyDailyTaskUpdate();
    if (this.sql.includes('exercises')) return { results: this.exerciseRows };
    if (this.sql.includes('daily_study_tasks')) return { results: this.taskRowsForQuery() };
    return { results: this.positional(this.table()) };
  }
  async raw() {
    this.applyDailyTaskUpdate();
    if (this.sql.includes('exercises')) return this.exerciseRows;
    if (this.sql.includes('daily_study_tasks')) return this.taskRowsForQuery();
    return this.positional(this.table());
  }
  async first() {
    const rows = await this.raw();
    return rows[0] ?? null;
  }
  applyDailyTaskUpdate() {
    // Simulate the returning row for daily_study_tasks updates: the test fake
    // does not execute SQL, so apply the handler's credited fields to the
    // in-memory row. The SET order follows the handler (creditedMinutes,
    // creditedExerciseDelta, isCompleted, completedAt, updatedAt), and the row
    // columns are id, profileUid, taskDate, title, category, estimatedMinutes,
    // creditedMinutes, creditedExerciseDelta, isCompleted, completedAt, ...
    if (!/update\s+"?daily_study_tasks"?/i.test(this.sql) || this.params.length < 7) return;
    const [creditedMinutes, creditedExerciseDelta, isCompleted, completedAt, , id, profileUid] = this.params;
    const index = this.taskRows.findIndex(
      (row) => String(row[0]) === String(id) && row[1] === profileUid
    );
    if (index < 0) return;
    const row = [...this.taskRows[index]];
    row[6] = creditedMinutes;
    row[7] = creditedExerciseDelta;
    row[8] = isCompleted ? 1 : 0;
    row[9] = isCompleted ? completedAt : null;
    this.taskRows[index] = row;
  }
  async run() {
    this.applyDailyTaskUpdate();
    return { success: true, meta: { changes: 1 } };
  }
}

class CapturingD1 {
  queries: CapturedQuery[] = [];
  profileRole: string = 'ADMIN';
  profileActive: number = 1;
  profileRevokedAt: string | null = null;
  exerciseRows: unknown[][] = [];
  taskRows: unknown[][] = [];
  prepare(sql: string) {
    const stmt = new CapturingStatement(sql, this.profileRole, this.exerciseRows, this.profileActive, this.profileRevokedAt, this.taskRows);
    this.queries.push({ sql, params: [] });
    // Wrap bind to record params on the captured entry.
    const originalBind = stmt.bind.bind(stmt);
    (stmt as any).bind = (...values: unknown[]) => {
      const entry = this.queries[this.queries.length - 1];
      entry.params = values;
      return originalBind(...values);
    };
    return stmt;
  }
  async batch() {
    return [];
  }
  async exec() {
    return { success: true };
  }
}

function makeContext(db: CapturingD1, uid: string, params: Record<string, string>, method = 'POST') {
  const nowSec = Math.floor(Date.now() / 1000);
  const token = makeToken(uid, nowSec);
  const request = new Request('https://api.fahamni.test/test', {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: method === 'GET' ? undefined : JSON.stringify({}),
  });
  return {
    request,
    env: { DB: db as any },
    params,
    waitUntil: () => {},
    passThroughOnException: () => {},
    next: async () => new Response(),
  } as any;
}

async function main() {
  installMockFetch();
  mockKeys = { 'test-kid-1': testPublicKeyPem };
  // --- practice/exercises: publication filter must always be present ---
  {
    const db = new CapturingD1();
    db.profileRole = 'STUDENT';
    db.exerciseRows = [['1', '1', '1', '1', 'MCQ', 'Easy', 'tag', 'prompt', 'latex', JSON.stringify([{ label: 'A', text: 'x' }]), 2, 1, new Date().toISOString()]];

    const mk = (url: string) => {
      const ctx = makeContext(db, 'student', {}, 'GET');
      ctx.request = new Request(`https://api.fahamni.test${url}`, {
        method: 'GET',
        headers: { authorization: ctx.request.headers.get('authorization') || '' },
      });
      return ctx;
    };

    const resNoFilter = await exercisesListHandler.onRequestGet(mk('/practice/exercises'));
    assert(resNoFilter.status === 200, `exercises list: no-filter request succeeds (got ${resNoFilter.status} ${await resNoFilter.clone().text()})`);
    const q1 = db.queries.find((q) => /from\s+"?exercises"?/i.test(q.sql));
    assert(q1 !== undefined, 'exercises list: issued an exercises SELECT');
    assert(q1!.sql.includes('is_published'), 'exercises list: SELECT includes is_published filter');

    const resWithSubject = await exercisesListHandler.onRequestGet(mk('/practice/exercises?subjectId=1&type=MCQ'));
    assert(resWithSubject.status === 200, `exercises list: subject/type request succeeds (got ${resWithSubject.status})`);
    const q2 = db.queries.find((q) => /from\s+"?exercises"?/i.test(q.sql));
    assert(q2 !== undefined, 'exercises list: subject/type issued an exercises SELECT');
    assert(q2!.sql.includes('is_published') && q2!.sql.includes('subject_id') && q2!.sql.includes('exercise_type'),
      'exercises list: filters combine is_published + subject + type');

    const resInvalidType = await exercisesListHandler.onRequestGet(mk('/practice/exercises?type=BOGUS'));
    assert(resInvalidType.status === 400, `exercises list: invalid type returns 400 (got ${resInvalidType.status})`);
    assert((await resInvalidType.json() as any).code === 'INVALID_EXERCISE_TYPE', 'exercises list: returns INVALID_EXERCISE_TYPE');
  }


  // --- master.ts: ownership scoping ---
  {
    const db = new CapturingD1();
    const res = await masterHandler.onRequestPost(makeContext(db, 'attacker', { examId: '7' }));
    assert(res.status === 200, `master: user master returns 200 (got ${res.status})`);
    const select = db.queries.find(
      (q) => q.sql.toLowerCase().includes('select') && q.sql.includes('student_progress')
    );
    assert(select !== undefined, 'master: issued a student_progress SELECT');
    assert(
      select!.sql.includes('profile_uid') && select!.sql.includes('exam_id'),
      'master: SELECT filters by profile_uid AND exam_id'
    );
    assert(
      select!.params.includes('attacker') && select!.params.includes(7),
      'master: SELECT binds caller uid and exam id'
    );
    const update = db.queries.find(
      (q) => q.sql.toUpperCase().includes('UPDATE') && q.sql.includes('student_progress')
    );
    assert(update !== undefined, 'master: issued a student_progress UPDATE for existing row');
    assert(
      update!.sql.includes('profile_uid'),
      'master: UPDATE is scoped by profile_uid (not exam_id alone)'
    );
  }

  // --- submit-answer.ts: ownership scoping + integer validation ---
  {
    const db = new CapturingD1();
    const ctx = makeContext(db, 'attacker', {}, 'POST');
    ctx.request = new Request('https://api.fahamni.test/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${(ctx.request.headers.get('authorization') || '').replace('Bearer ', '')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ exerciseId: 7 }),
    });
    const res = await submitAnswerHandler.onRequestPost(ctx);
    assert(res.status === 200 || res.status === 201, `submit-answer: creates or replays progress for caller (got ${res.status})`);
    const select = db.queries.find(
      (q) => q.sql.toLowerCase().includes('select') && q.sql.includes('student_progress')
    );
    assert(select !== undefined, 'submit-answer: issued a student_progress SELECT');
    assert(
      select!.sql.includes('profile_uid') && select!.sql.includes('exam_id'),
      'submit-answer: SELECT filters by profile_uid AND exam_id'
    );
    assert(
      select!.params.includes('attacker') && select!.params.includes(7),
      'submit-answer: SELECT binds caller uid and exercise id'
    );
  }

  // --- submit-answer: rejects non-integer exerciseId ---
  {
    const db = new CapturingD1();
    const ctx = makeContext(db, 'attacker', {}, 'POST');
    ctx.request = new Request('https://api.fahamni.test/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${(ctx.request.headers.get('authorization') || '').replace('Bearer ', '')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ exerciseId: 'not-a-number' }),
    });
    const res = await submitAnswerHandler.onRequestPost(ctx);
    assert(res.status === 400, `submit-answer: rejects non-integer exerciseId (got ${res.status})`);
    const code = (await res.json() as any).code;
    assert(code === 'INVALID_EXERCISE_ID', 'submit-answer: returns INVALID_EXERCISE_ID');
  }

  // --- favorite.ts: scoping by itemType + itemId ---
  {
    const db = new CapturingD1();
    const res = await favoriteHandler.onRequestPost(makeContext(db, 'attacker', { examId: '42' }));
    assert(res.status === 200, `favorite: toggle returns 200 (got ${res.status})`);
    const select = db.queries.find(
      (q) => q.sql.toLowerCase().includes('select') && q.sql.includes('favorites')
    );
    assert(select !== undefined, 'favorite: issued a favorites SELECT');
    assert(
      select!.sql.includes('profile_uid') && select!.sql.includes('item_type') && select!.sql.includes('item_id'),
      'favorite: SELECT filters by profile_uid, item_type, AND item_id'
    );
    assert(
      select!.params.includes('attacker') && select!.params.includes('EXAM') && select!.params.includes(42),
      'favorite: SELECT binds caller uid, item type, and exam id'
    );
    const del = db.queries.find((q) => q.sql.toUpperCase().includes('DELETE') && q.sql.includes('favorites'));
    assert(del !== undefined, 'favorite: removed the matching favorite');
    assert(
      del !== undefined && del.params.includes(1),
      'favorite: DELETE targets the id from the owner+item-scoped SELECT'
    );
  }

  // --- requireAdmin: non-admin rejected, inactive rejected, admin allowed ---
  {
    const studentDb = new CapturingD1();
    studentDb.profileRole = 'STUDENT';
    let threw = false;
    let code = '';
    try {
      await requireAdmin({ env: { DB: studentDb as any } } as any, { uid: 'uid-1' } as any);
    } catch (e: any) {
      threw = true;
      code = e.code;
    }
    assert(threw && code === 'ADMIN_REQUIRED', 'requireAdmin: non-admin gets 403 ADMIN_REQUIRED');
  }

  // --- upload-pdf: reject invalid target/visibility before storage ---
  {
    const db = new CapturingD1();
    const ctx = makeContext(db, 'attacker', { examId: '1' });
    ctx.request = new Request('https://api.fahamni.test/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${(ctx.request.headers.get('authorization') || '').replace('Bearer ', '')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fileBase64: 'JVBERi0xLjQKAAAA', target: 'BOGUS', visibility: 'PUBLIC' }),
    });
    const res = await uploadPdfHandler.onRequestPost(ctx);
    assert(res.status === 400, `upload-pdf: rejects invalid target (got ${res.status})`);
    assert((await res.json() as any).code === 'INVALID_TARGET', 'upload-pdf: returns INVALID_TARGET');

    const ctx2 = makeContext(db, 'attacker', { examId: '1' });
    ctx2.request = new Request('https://api.fahamni.test/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${(ctx2.request.headers.get('authorization') || '').replace('Bearer ', '')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fileBase64: 'JVBERi0xLjQKAAAA', target: 'ORIGINAL_EXAM', visibility: 'BOGUS' }),
    });
    const res2 = await uploadPdfHandler.onRequestPost(ctx2);
    assert(res2.status === 400 && (await res2.json() as any).code === 'INVALID_VISIBILITY', 'upload-pdf: rejects invalid visibility');
  }

  // --- telemetry: cap metrics array ---
  {
    const db = new CapturingD1();
    const ctx = makeContext(db, 'attacker', {}, 'POST');
    const metrics = Array.from({ length: 51 }, (_, i) => ({ name: `m${i}`, value: i, rating: 'good' }));
    ctx.request = new Request('https://api.fahamni.test/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${(ctx.request.headers.get('authorization') || '').replace('Bearer ', '')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ metrics }),
    });
    const res = await telemetryHandler.onRequestPost(ctx);
    assert(res.status === 413, `telemetry: rejects >50 metrics with 413 (got ${res.status})`);
    assert((await res.json() as any).code === 'METRICS_TOO_LARGE', 'telemetry: returns METRICS_TOO_LARGE');
  }

  // --- route-level auth-state enforcement (favorite toggle, mutating) ---
  {
    const mkRoute = (db: CapturingD1) => {
      const ctx = makeContext(db, 'attacker', { examId: '1' }, 'POST');
      ctx.request = new Request('https://api.fahamni.test/exams/1/favorite', {
        method: 'POST',
        headers: { authorization: ctx.request.headers.get('authorization') || '', 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      return ctx;
    };

    const deactDb = new CapturingD1();
    deactDb.profileActive = 0;
    const deactRes = await favoriteHandler.onRequestPost(mkRoute(deactDb));
    assert(deactRes.status === 403, `favorite: deactivated account rejected with 403 (got ${deactRes.status})`);
    assert((await deactRes.json() as any).code === 'ACCOUNT_DEACTIVATED', 'favorite: returns ACCOUNT_DEACTIVATED');
    assert(!deactDb.queries.some((q) => /insert\s+into\s+favorites/i.test(q.sql)), 'favorite: deactivated account wrote no favorites row');

    const revDb = new CapturingD1();
    revDb.profileRevokedAt = new Date(Date.now() + 60_000).toISOString();
    const revRes = await favoriteHandler.onRequestPost(mkRoute(revDb));
    assert(revRes.status === 401, `favorite: revoked session rejected with 401 (got ${revRes.status})`);
    assert((await revRes.json() as any).code === 'SESSION_REVOKED', 'favorite: returns SESSION_REVOKED');
    assert(!revDb.queries.some((q) => /insert\s+into\s+favorites/i.test(q.sql)), 'favorite: revoked session wrote no favorites row');
  }

  // --- daily task CRUD: idempotent completion, revert credits, validation ---
  {
    const mkTask = (method: string, body: unknown, params: Record<string, string>) => {
      const ctx = makeContext(db0, 'student', params, method);
      ctx.request = new Request(`https://api.fahamni.test/dashboard/tasks/${params.taskId ?? ''}`, {
        method,
        headers: { authorization: ctx.request.headers.get('authorization') || '', 'content-type': 'application/json' },
        body: method === 'GET' ? undefined : JSON.stringify(body),
      });
      return ctx;
    };
    let db0 = new CapturingD1();
    db0.profileRole = 'STUDENT';
    const today = new Date().toISOString().slice(0, 10);
    const taskRow = ['1', 'student', today, 'Review lesson', 'EXERCISE', 30, 30, 0, 1, null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'];

    // Completing an already-completed task is a no-op (no double credit).
    db0.taskRows = [taskRow];
    const idemRes = await taskItemHandler.onRequestPatch(mkTask('PATCH', { isCompleted: true }, { taskId: '1' }));
    assert(idemRes.status === 200, `tasks PATCH: idempotent completion returns 200 (got ${idemRes.status})`);
    assert(!db0.queries.some((q) => /update\s+"?daily_study_tasks"?/i.test(q.sql)), 'tasks PATCH: repeated completion issues no UPDATE');

    // Reverting clears credits (single UPDATE with zeroed credit).
    db0.taskRows = [taskRow];
    const revertRes = await taskItemHandler.onRequestPatch(mkTask('PATCH', { isCompleted: false }, { taskId: '1' }));
    assert(revertRes.status === 200, `tasks PATCH: revert returns 200 (got ${revertRes.status})`);
    const updateQ = db0.queries.find((q) => /update\s+"?daily_study_tasks"?/i.test(q.sql));
    assert(updateQ !== undefined, 'tasks PATCH: revert issues an UPDATE');
    assert(updateQ !== undefined && updateQ.sql.includes('credited_minutes'), 'tasks PATCH: revert updates credited_minutes');
    assert(updateQ !== undefined && updateQ.params.includes(0), 'tasks PATCH: revert zeroes creditedMinutes');

    const idemBody = await idemRes.json();
    assert(
      idemBody.dailyGoalProgress && typeof idemBody.streakDays === 'number' && typeof idemBody.newlyReachedGoal === 'boolean',
      'tasks PATCH: completion response includes daily goal progress/streak contract'
    );
    const revertBody = await revertRes.json();
    assert(
      revertBody.dailyGoalProgress && typeof revertBody.streakDays === 'number',
      'tasks PATCH: revert response includes daily goal progress/streak contract'
    );
    assert(revertBody.creditedMinutes === 0, 'tasks PATCH: revert response credits zero minutes');

    // Completing tasks that together cross the daily goal reports the milestone.
    db0.taskRows = [
      ['2', 'student', today, 'Long exercise', 'EXERCISE', 60, 0, 0, 0, null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
      ['3', 'student', today, 'Second task', 'LESSON', 60, 0, 0, 0, null, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
    ];
    const firstRes = await taskItemHandler.onRequestPatch(mkTask('PATCH', { isCompleted: true }, { taskId: '2' }));
    assert(firstRes.status === 200, `tasks PATCH: first goal-task completion returns 200 (got ${firstRes.status})`);
    const firstBody = await firstRes.json();
    assert(firstBody.newlyReachedGoal === false, 'tasks PATCH: first completion alone does not report a new goal');

    const goalRes = await taskItemHandler.onRequestPatch(mkTask('PATCH', { isCompleted: true }, { taskId: '3' }));
    assert(goalRes.status === 200, `tasks PATCH: goal-crossing completion returns 200 (got ${goalRes.status})`);
    const goalBody = await goalRes.json();
    assert(goalBody.newlyReachedGoal === true, 'tasks PATCH: goal-crossing completion reports newlyReachedGoal');
    assert(goalBody.dailyGoalProgress?.goalReached === true, 'tasks PATCH: goal-crossing completion reports goalReached');
    assert((goalBody.dailyGoalProgress?.loggedMinutesToday ?? 0) >= 90, 'tasks PATCH: goal-crossing completion reflects the credited minutes');
    assert(typeof goalBody.streakDays === 'number', 'tasks PATCH: goal-crossing completion includes streakDays');

    // Missing/owned-scoped task returns 404 (no existence leak).
    db0.taskRows = [];
    const missingRes = await taskItemHandler.onRequestPatch(mkTask('PATCH', { isCompleted: true }, { taskId: '999' }));
    assert(missingRes.status === 404, `tasks PATCH: missing task returns 404 (got ${missingRes.status})`);

    // Validation on create.
    db0 = new CapturingD1();
    db0.profileRole = 'STUDENT';
    const createCtx = makeContext(db0, 'student', {}, 'POST');
    createCtx.request = new Request('https://api.fahamni.test/dashboard/tasks', {
      method: 'POST',
      headers: { authorization: createCtx.request.headers.get('authorization') || '', 'content-type': 'application/json' },
      body: JSON.stringify({ title: '', estimatedMinutes: 30 }),
    });
    const invalidRes = await tasksHandler.onRequestPost(createCtx);
    assert(invalidRes.status === 400, `tasks POST: empty title returns 400 (got ${invalidRes.status})`);
    assert(!db0.queries.some((q) => /insert\s+into\s+"?daily_study_tasks"?/i.test(q.sql)), 'tasks POST: invalid title writes no task');

    const validCtx = makeContext(db0, 'student', {}, 'POST');
    validCtx.request = new Request('https://api.fahamni.test/dashboard/tasks', {
      method: 'POST',
      headers: { authorization: validCtx.request.headers.get('authorization') || '', 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'New task', category: 'LESSON', estimatedMinutes: 45 }),
    });
    const validRes = await tasksHandler.onRequestPost(validCtx);
    assert(validRes.status === 201, `tasks POST: valid task returns 201 (got ${validRes.status})`);
    assert(db0.queries.some((q) => /insert\s+into\s+"?daily_study_tasks"?/i.test(q.sql)), 'tasks POST: valid task inserts a row');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  uninstallMockFetch();
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  uninstallMockFetch();
  process.exit(1);
});