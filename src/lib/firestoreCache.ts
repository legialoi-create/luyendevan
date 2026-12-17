const MEMORY_CACHE = new Map<string, { expiresAt: number; value: unknown }>();
const STORAGE_PREFIX = 'nguvan_fscache_v1:';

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
  PUBLIC_STATUS: 3 * 60 * 1000, // 3 minutes
  SETTINGS_DOC: 2 * 60 * 1000, // 2 minutes
  CLASSES: 15 * 60 * 1000, // 15 minutes
  STUDENTS: 15 * 60 * 1000, // 15 minutes
  EXAMS: 15 * 60 * 1000, // 15 minutes
  RUBRICS: 15 * 60 * 1000, // 15 minutes
} as const;

export function getCachedValue<T>(key: string, useLocalStorage = true): T | null {
  const now = Date.now();
  const mem = MEMORY_CACHE.get(key);
  if (mem) {
    if (mem.expiresAt > now) {
      return mem.value as T;
    }
    MEMORY_CACHE.delete(key);
  }

  if (!useLocalStorage || typeof window === 'undefined') {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { expiresAt?: number; value?: T };
    if (!parsed || typeof parsed.expiresAt !== 'number' || parsed.expiresAt <= now) {
      window.localStorage.removeItem(STORAGE_PREFIX + key);
      return null;
    }
    MEMORY_CACHE.set(key, { expiresAt: parsed.expiresAt, value: parsed.value });
    return (parsed.value ?? null) as T | null;
  } catch {
    return null;
  }
}

export function setCachedValue<T>(
  key: string,
  value: T,
  ttlMs: number,
  useLocalStorage = true
): void {
  const expiresAt = Date.now() + Math.max(1000, ttlMs);
  MEMORY_CACHE.set(key, { expiresAt, value });

  if (!useLocalStorage || typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.setItem(
      STORAGE_PREFIX + key,
      JSON.stringify({ expiresAt, value })
    );
  } catch {
    // Ignore localStorage quota exceeded; memory cache remains intact.
  }
}

export function invalidateCachedKey(key: string): void {
  MEMORY_CACHE.delete(key);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_PREFIX + key);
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
    const fullPrefix = STORAGE_PREFIX + prefix;
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(fullPrefix)) {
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
