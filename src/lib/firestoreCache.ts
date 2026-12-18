interface CacheEnvelope<T> {
  expiresAt: number;
  updatedAt: number;
  version: string;
  value: T;
}

const MEMORY_CACHE = new Map<string, CacheEnvelope<unknown>>();
const STORAGE_PREFIX = 'nguvan_fscache_v2:';
const LEGACY_STORAGE_PREFIX = 'nguvan_fscache_v1:';
const CACHE_SCHEMA_VERSION = '2026.12.v2';
const STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // Allow stale fallback for 24h on quota bursts
const CACHE_FIRST_45M_MS = 45 * 60 * 1000; // 45 minutes default TTL

export const CACHE_KEYS = {
  PUBLIC_STATUS: 'public_status',
  SETTINGS_DOC: 'settings_doc',
  ADMIN_CLASSES: 'admin_classes',
  ADMIN_EXAMS: 'admin_exams',
  STUDENT_PREFIX: 'students:',
  EXAM_DETAIL_PREFIX: 'exam:',
  RUBRIC_PREFIX: 'rubric:',
} as const;

export const CACHE_TTLS_MS = {
  PUBLIC_STATUS: CACHE_FIRST_45M_MS,
  SETTINGS_DOC: CACHE_FIRST_45M_MS,
  CLASSES: CACHE_FIRST_45M_MS,
  STUDENTS: CACHE_FIRST_45M_MS,
  EXAMS: CACHE_FIRST_45M_MS,
  RUBRICS: CACHE_FIRST_45M_MS,
} as const;

function readEnvelopeFromStorage<T>(key: string): CacheEnvelope<T> | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CacheEnvelope<T>> | null;
    if (!parsed || typeof parsed.expiresAt !== 'number' || parsed.value === undefined) {
      window.localStorage.removeItem(STORAGE_PREFIX + key);
      return null;
    }
    return {
      expiresAt: parsed.expiresAt,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : parsed.expiresAt - CACHE_FIRST_45M_MS,
      version: typeof parsed.version === 'string' ? parsed.version : CACHE_SCHEMA_VERSION,
      value: parsed.value as T,
    };
  } catch {
    return null;
  }
}

export function getCachedValue<T>(
  key: string,
  useLocalStorageOrOptions:
    | boolean
    | { useLocalStorage?: boolean; allowExpired?: boolean; expectedVersion?: string } = true
): T | null {
  const opts =
    typeof useLocalStorageOrOptions === 'boolean'
      ? { useLocalStorage: useLocalStorageOrOptions, allowExpired: false }
      : useLocalStorageOrOptions;
  const useLocalStorage = opts.useLocalStorage !== false;
  const allowExpired = Boolean(opts.allowExpired);
  const now = Date.now();

  const mem = MEMORY_CACHE.get(key) as CacheEnvelope<T> | undefined;
  if (mem) {
    const versionOk = !opts.expectedVersion || mem.version === opts.expectedVersion;
    if (versionOk && (mem.expiresAt > now || (allowExpired && now - mem.updatedAt <= STALE_MAX_AGE_MS))) {
      return mem.value;
    }
    if (!allowExpired && mem.expiresAt <= now) {
      MEMORY_CACHE.delete(key);
    }
  }

  if (!useLocalStorage || typeof window === 'undefined') {
    return null;
  }

  const stored = readEnvelopeFromStorage<T>(key);
  if (!stored) return null;

  const versionOk = !opts.expectedVersion || stored.version === opts.expectedVersion;
  if (!versionOk) {
    try {
      window.localStorage.removeItem(STORAGE_PREFIX + key);
    } catch {
      // Ignore storage access errors
    }
    return null;
  }

  const isFresh = stored.expiresAt > now;
  const isRecoverableStale = allowExpired && now - stored.updatedAt <= STALE_MAX_AGE_MS;

  if (!isFresh && !isRecoverableStale) {
    if (now - stored.updatedAt > STALE_MAX_AGE_MS) {
      try {
        window.localStorage.removeItem(STORAGE_PREFIX + key);
      } catch {
        // Ignore
      }
    }
    return null;
  }

  MEMORY_CACHE.set(key, stored);
  return stored.value;
}

export function getStaleCachedValue<T>(key: string): T | null {
  return getCachedValue<T>(key, { useLocalStorage: true, allowExpired: true });
}

export function getCachedMeta(key: string): { updatedAt: number; expiresAt: number; version: string } | null {
  const mem = MEMORY_CACHE.get(key);
  if (mem) {
    return { updatedAt: mem.updatedAt, expiresAt: mem.expiresAt, version: mem.version };
  }
  const stored = readEnvelopeFromStorage<unknown>(key);
  if (!stored) return null;
  return { updatedAt: stored.updatedAt, expiresAt: stored.expiresAt, version: stored.version };
}

export function setCachedValue<T>(
  key: string,
  value: T,
  ttlMs: number = CACHE_FIRST_45M_MS,
  useLocalStorageOrOptions: boolean | { useLocalStorage?: boolean; version?: string; updatedAt?: number } = true
): void {
  const opts =
    typeof useLocalStorageOrOptions === 'boolean'
      ? { useLocalStorage: useLocalStorageOrOptions }
      : useLocalStorageOrOptions;
  const useLocalStorage = opts.useLocalStorage !== false;
  const now = Date.now();
  const envelope: CacheEnvelope<T> = {
    expiresAt: now + Math.max(1000, ttlMs),
    updatedAt: typeof opts.updatedAt === 'number' ? opts.updatedAt : now,
    version: opts.version || CACHE_SCHEMA_VERSION,
    value,
  };
  MEMORY_CACHE.set(key, envelope);

  if (!useLocalStorage || typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(envelope));
  } catch {
    // Ignore localStorage quota exceeded; memory cache remains intact.
  }
}

export function invalidateCachedKey(key: string): void {
  MEMORY_CACHE.delete(key);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_PREFIX + key);
    window.localStorage.removeItem(LEGACY_STORAGE_PREFIX + key);
  } catch {
    // Ignore storage access errors
  }
}

export function invalidateCachedPrefix(prefix: string): void {
  for (const k of Array.from(MEMORY_CACHE.keys())) {
    if (k.startsWith(prefix)) {
      MEMORY_CACHE.delete(k);
    }
  }
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (
        k &&
        (k.startsWith(STORAGE_PREFIX + prefix) || k.startsWith(LEGACY_STORAGE_PREFIX + prefix))
      ) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access errors
  }
}

export function invalidateSettingsCaches(): void {
  invalidateCachedKey(CACHE_KEYS.SETTINGS_DOC);
  invalidateCachedKey(CACHE_KEYS.PUBLIC_STATUS);
}

export function invalidateClassAndStudentCaches(className?: string): void {
  invalidateCachedKey(CACHE_KEYS.ADMIN_CLASSES);
  invalidateCachedKey(CACHE_KEYS.PUBLIC_STATUS);
  if (className) {
    invalidateCachedKey(`${CACHE_KEYS.STUDENT_PREFIX}${className}`);
  } else {
    invalidateCachedPrefix(CACHE_KEYS.STUDENT_PREFIX);
  }
}

export function invalidateExamCaches(examId?: string): void {
  invalidateCachedKey(CACHE_KEYS.ADMIN_EXAMS);
  invalidateCachedKey(CACHE_KEYS.PUBLIC_STATUS);
  if (examId) {
    invalidateCachedKey(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${examId}`);
    invalidateCachedKey(`${CACHE_KEYS.RUBRIC_PREFIX}${examId}`);
  } else {
    invalidateCachedPrefix(CACHE_KEYS.EXAM_DETAIL_PREFIX);
    invalidateCachedPrefix(CACHE_KEYS.RUBRIC_PREFIX);
  }
}

/**
 * Alias matching technical specification: call whenever teacher adds/edits/deletes exams.
 */
export function invalidateExamCache(examId?: string): void {
  invalidateExamCaches(examId);
}

export function invalidateAllDataCaches(): void {
  invalidateSettingsCaches();
  invalidateClassAndStudentCaches();
  invalidateExamCaches();
}
