import { z } from 'zod';

export type StorageType = 'sessionStorage' | 'localStorage';

export interface StorageOptions {
  version?: number;
}

const FORBIDDEN_SECURITY_KEYS = new Set([
  'role',
  'isadmin',
  'admin',
  'plan_tier',
  'plantier',
  'credits_dzd',
  'creditsdzd',
  'user_role',
  'auth_token',
  'firebase_token',
]);

export function isStorageAvailable(type: StorageType): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const storage = window[type];
    if (!storage) return false;
    const testKey = `__fahamni_a11y_test_${Math.random().toString(36).slice(2)}`;
    storage.setItem(testKey, '1');
    storage.removeItem(testKey);
    return true;
  } catch {
    return false;
  }
}

export function assertNotForbiddenSecurityKey(key: string): void {
  const normalized = key.toLowerCase().trim();
  if (FORBIDDEN_SECURITY_KEYS.has(normalized)) {
    throw new Error(
      `Security violation: browser storage cannot be used for sensitive key "${key}". Authorization and financial states must originate from verified server API endpoints.`
    );
  }
}

export function safeSetRawStorageItem(
  type: StorageType,
  key: string,
  value: string
): boolean {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return false;
  try {
    const storage = window[type];
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeGetRawStorageItem(type: StorageType, key: string): string | null {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return null;
  try {
    const storage = window[type];
    if (!storage) return null;
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function safeRemoveRawStorageItem(type: StorageType, key: string): boolean {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return false;
  try {
    const storage = window[type];
    if (!storage) return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Version envelope wrapper for versioned stored values.
 */
export function createVersionedEnvelope<T>(data: T, version: number): { schemaVersion: number; payload: T } {
  return {
    schemaVersion: version,
    payload: data,
  };
}

export function setParsedStorageItem<T>(
  type: StorageType,
  key: string,
  schema: z.ZodType<T>,
  value: T,
  options?: StorageOptions
): boolean {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return false;

  try {
    const validated = schema.parse(value);
    const version = options?.version ?? 1;
    const envelope = createVersionedEnvelope(validated, version);
    const serialized = JSON.stringify(envelope);
    return safeSetRawStorageItem(type, key, serialized);
  } catch {
    return false;
  }
}

export function getParsedStorageItem<T>(
  type: StorageType,
  key: string,
  schema: z.ZodType<T>,
  options?: StorageOptions
): T | null {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return null;

  const raw = safeGetRawStorageItem(type, key);
  if (!raw) return null;

  const expectedVersion = options?.version ?? 1;

  try {
    const parsed = JSON.parse(raw);

    // If payload is wrapped in a version envelope
    if (
      parsed &&
      typeof parsed === 'object' &&
      'schemaVersion' in parsed &&
      'payload' in parsed
    ) {
      if (parsed.schemaVersion !== expectedVersion) {
        // Stale schema version -> clear corrupted/stale state
        safeRemoveRawStorageItem(type, key);
        return null;
      }
      const evalResult = schema.safeParse(parsed.payload);
      if (evalResult.success) {
        return evalResult.data;
      }
    } else {
      // Direct raw parsing fallback
      const evalResult = schema.safeParse(parsed);
      if (evalResult.success) {
        return evalResult.data;
      }
    }
  } catch {
    // Malformed JSON fallback
  }

  // Clear corrupted or invalid storage item consistently
  safeRemoveRawStorageItem(type, key);
  return null;
}

/**
 * Synchronizes a validated stored item across sessionStorage (authoritative) and localStorage (backup).
 * If sessionStorage and localStorage disagree, sessionStorage is authoritative and updates localStorage.
 */
export function syncAuthoritativeStorageItem<T>(
  key: string,
  schema: z.ZodType<T>,
  options?: StorageOptions
): T | null {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return null;

  const sessionItem = getParsedStorageItem('sessionStorage', key, schema, options);
  const localItem = getParsedStorageItem('localStorage', key, schema, options);

  // 1. SessionStorage is authoritative
  if (sessionItem) {
    const sessionRaw = safeGetRawStorageItem('sessionStorage', key);
    const localRaw = safeGetRawStorageItem('localStorage', key);
    if (sessionRaw && sessionRaw !== localRaw) {
      safeSetRawStorageItem('localStorage', key, sessionRaw);
    }
    return sessionItem;
  }

  // 2. Backup from localStorage if sessionStorage was empty
  if (localItem) {
    const localRaw = safeGetRawStorageItem('localStorage', key);
    if (localRaw) {
      safeSetRawStorageItem('sessionStorage', key, localRaw);
    }
    return localItem;
  }

  // 3. Either storage was corrupted or invalid -> clear both
  safeRemoveRawStorageItem('sessionStorage', key);
  safeRemoveRawStorageItem('localStorage', key);
  return null;
}

export function saveAuthoritativeStorageItem<T>(
  key: string,
  schema: z.ZodType<T>,
  value: T,
  options?: StorageOptions
): boolean {
  assertNotForbiddenSecurityKey(key);
  if (typeof window === 'undefined') return false;

  try {
    const validated = schema.parse(value);
    const version = options?.version ?? 1;
    const envelope = createVersionedEnvelope(validated, version);
    const serialized = JSON.stringify(envelope);

    const sessionOk = safeSetRawStorageItem('sessionStorage', key, serialized);
    const localOk = safeSetRawStorageItem('localStorage', key, serialized);
    return sessionOk || localOk;
  } catch {
    return false;
  }
}

export function clearAuthoritativeStorageItem(key: string): void {
  assertNotForbiddenSecurityKey(key);
  safeRemoveRawStorageItem('sessionStorage', key);
  safeRemoveRawStorageItem('localStorage', key);
}
