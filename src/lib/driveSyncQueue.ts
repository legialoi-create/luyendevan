import type { GradeHistoryEntry } from '../types.ts';
import {
  isDriveStorageConfigured,
  saveGradeToDriveViaAppsScript,
  saveSubmissionToDriveViaAppsScript,
  type DriveSubmissionRecord,
} from './driveStorage.ts';

export type DriveBackupKind = 'submission' | 'grade';

export interface DriveBackupQueueItem {
  id: string; // submissionId
  kind: DriveBackupKind;
  submission: DriveSubmissionRecord;
  historyEntry?: GradeHistoryEntry | null;
  attempts: number;
  nextAttemptAt: number;
  enqueuedAt: number;
  lastError?: string | null;
}

export interface DriveSyncQueueSnapshot {
  pendingCount: number;
  retryingCount: number;
  syncing: boolean;
  lastSyncedAt: string | null;
  lastError: string | null;
}

const STORAGE_KEY = 'nguvan_drive_backup_queue_v1';
const MAX_QUEUE_ITEMS = 120;
const RETRY_DELAYS_MS = [5000, 15000, 45000, 120000, 300000];
const MAX_AUTO_ATTEMPTS = 8;

let queueItems: DriveBackupQueueItem[] | null = null;
let isFlushing = false;
let flushTimer: number | null = null;
let lastSyncedAt: string | null = null;
let lastSyncError: string | null = null;
let autoResumeStarted = false;

const listeners = new Set<(snap: DriveSyncQueueSnapshot) => void>();

function loadQueue(): DriveBackupQueueItem[] {
  if (queueItems !== null) return queueItems;
  if (typeof window === 'undefined') {
    queueItems = [];
    return queueItems;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      queueItems = [];
      return queueItems;
    }
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      queueItems = parsed.filter(
        (it): it is DriveBackupQueueItem =>
          Boolean(it && typeof it.id === 'string' && it.submission && typeof it.submission.id === 'string')
      );
    } else {
      queueItems = [];
    }
  } catch {
    queueItems = [];
  }
  return queueItems;
}

function persistQueue(items: DriveBackupQueueItem[]): void {
  queueItems = items.slice(0, MAX_QUEUE_ITEMS);
  if (typeof window === 'undefined') return;
  try {
    if (queueItems.length === 0) {
      window.localStorage.removeItem(STORAGE_KEY);
    } else {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(queueItems));
    }
  } catch {
    // Ignore localStorage quota errors; in-memory queue stays active for current session.
  }
}

function computeSnapshot(): DriveSyncQueueSnapshot {
  const items = loadQueue();
  const retryingCount = items.filter((it) => it.attempts > 0).length;
  return {
    pendingCount: items.length,
    retryingCount,
    syncing: isFlushing,
    lastSyncedAt,
    lastError: items.length > 0 ? lastSyncError : null,
  };
}

function notifyListeners(): void {
  const snap = computeSnapshot();
  for (const cb of listeners) {
    try {
      cb(snap);
    } catch {
      // Non-fatal subscriber error
    }
  }
}

function clearFlushTimer(): void {
  if (flushTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function scheduleNextFlush(delayMs: number): void {
  if (typeof window === 'undefined') return;
  clearFlushTimer();
  const safeDelay = Math.max(400, delayMs);
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushDriveSyncQueue();
  }, safeDelay);
}

/**
 * Merges a newer backup payload with an existing queued item while guaranteeing
 * we never downgrade a confirmed submission/grade to an earlier draft status.
 */
function mergeBackupRecord(
  existing: DriveBackupQueueItem | undefined,
  incomingKind: DriveBackupKind,
  incomingSubmission: DriveSubmissionRecord,
  incomingHistoryEntry?: GradeHistoryEntry | null
): DriveBackupQueueItem {
  const now = Date.now();
  if (!existing) {
    return {
      id: incomingSubmission.id,
      kind: incomingKind,
      submission: incomingSubmission,
      historyEntry: incomingHistoryEntry ?? null,
      attempts: 0,
      nextAttemptAt: now,
      enqueuedAt: now,
      lastError: null,
    };
  }

  const keepExistingConfirmed =
    existing.submission.status === 'confirmed' && incomingSubmission.status !== 'confirmed';

  const mergedSubmission: DriveSubmissionRecord = keepExistingConfirmed
    ? {
        ...existing.submission,
        images:
          existing.submission.images?.length > 0
            ? existing.submission.images
            : incomingSubmission.images || [],
        gradingPdf: existing.submission.gradingPdf ?? incomingSubmission.gradingPdf ?? null,
      }
    : {
        ...incomingSubmission,
        images:
          incomingSubmission.images?.length > 0
            ? incomingSubmission.images
            : existing.submission.images || [],
        gradingPdf: incomingSubmission.gradingPdf ?? existing.submission.gradingPdf ?? null,
        teacherPrivateNote:
          incomingSubmission.teacherPrivateNote || existing.submission.teacherPrivateNote,
        history:
          Array.isArray(incomingSubmission.history) && incomingSubmission.history.length > 0
            ? incomingSubmission.history
            : existing.submission.history || [],
      };

  const mergedKind: DriveBackupKind =
    existing.kind === 'grade' || incomingKind === 'grade' ? 'grade' : 'submission';

  return {
    id: mergedSubmission.id,
    kind: mergedKind,
    submission: mergedSubmission,
    historyEntry: incomingHistoryEntry ?? existing.historyEntry ?? null,
    attempts: 0,
    nextAttemptAt: now,
    enqueuedAt: existing.enqueuedAt,
    lastError: null,
  };
}

export function getDriveSyncQueueSnapshot(): DriveSyncQueueSnapshot {
  return computeSnapshot();
}

export function subscribeDriveSyncQueue(
  listener: (snap: DriveSyncQueueSnapshot) => void
): () => void {
  listeners.add(listener);
  listener(computeSnapshot());
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Enqueues a lightweight JSON backup of a submission or confirmed grade to sync
 * asynchronously to Google Drive without blocking the UI.
 */
export function enqueueDriveBackup(params: {
  kind: DriveBackupKind;
  submission: DriveSubmissionRecord;
  historyEntry?: GradeHistoryEntry | null;
}): void {
  if (!isDriveStorageConfigured()) return;
  const sub = params.submission;
  if (!sub || !sub.id) return;

  const items = [...loadQueue()];
  const existingIdx = items.findIndex((it) => it.id === sub.id);
  const nextItem = mergeBackupRecord(
    existingIdx >= 0 ? items[existingIdx] : undefined,
    params.kind,
    sub,
    params.historyEntry
  );

  if (existingIdx >= 0) {
    items[existingIdx] = nextItem;
  } else {
    items.push(nextItem);
  }

  persistQueue(items);
  notifyListeners();
  scheduleNextFlush(600);
}

/**
 * Cancels any pending backup for a deleted submission so we never resurrect it on Drive.
 */
export function removeDriveBackupItem(submissionId: string): void {
  if (!submissionId) return;
  const items = loadQueue();
  const filtered = items.filter((it) => it.id !== submissionId);
  if (filtered.length !== items.length) {
    persistQueue(filtered);
    notifyListeners();
  }
}

export async function flushDriveSyncQueue(options?: { forceRetryAll?: boolean }): Promise<void> {
  if (typeof window === 'undefined' || isFlushing) return;
  if (!isDriveStorageConfigured()) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;

  const forceRetryAll = Boolean(options?.forceRetryAll);
  if (forceRetryAll) {
    const reset = loadQueue().map((it) => ({
      ...it,
      nextAttemptAt: Date.now(),
      attempts: Math.min(it.attempts, MAX_AUTO_ATTEMPTS - 1),
    }));
    persistQueue(reset);
  }

  if (loadQueue().length === 0) return;

  isFlushing = true;
  notifyListeners();

  try {
    while (typeof navigator === 'undefined' || navigator.onLine !== false) {
      const currentItems = loadQueue();
      if (currentItems.length === 0) break;

      const now = Date.now();
      const readyIdx = currentItems.findIndex(
        (it) => it.nextAttemptAt <= now && it.attempts < MAX_AUTO_ATTEMPTS
      );
      if (readyIdx < 0) break;

      const target = currentItems[readyIdx];

      try {
        if (target.kind === 'grade') {
          await saveGradeToDriveViaAppsScript({
            submission: target.submission,
            historyEntry: target.historyEntry || undefined,
          });
        } else {
          await saveSubmissionToDriveViaAppsScript(target.submission);
        }

        // Only remove if no newer update replaced this item while the request was in flight
        const latestItems = loadQueue();
        const latestIdx = latestItems.findIndex((it) => it.id === target.id);
        if (latestIdx >= 0 && latestItems[latestIdx].submission === target.submission) {
          latestItems.splice(latestIdx, 1);
          persistQueue(latestItems);
        }
        lastSyncedAt = new Date().toISOString();
        lastSyncError = null;
        notifyListeners();
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi kết nối Google Drive.';
        lastSyncError = msg;

        const latestItems = loadQueue();
        const latestIdx = latestItems.findIndex((it) => it.id === target.id);
        if (latestIdx >= 0 && latestItems[latestIdx].submission === target.submission) {
          const nextAttempts = latestItems[latestIdx].attempts + 1;
          const delay =
            RETRY_DELAYS_MS[Math.min(nextAttempts - 1, RETRY_DELAYS_MS.length - 1)] || 300000;
          latestItems[latestIdx] = {
            ...latestItems[latestIdx],
            attempts: nextAttempts,
            nextAttemptAt: Date.now() + delay,
            lastError: msg,
          };
          persistQueue(latestItems);
        }
        notifyListeners();
        // Pause loop on failure so we don't hammer a struggling Apps Script endpoint
        break;
      }

      // Small breathing room between background writes
      if (loadQueue().length > 0) {
        await new Promise((r) => setTimeout(r, 450));
      }
    }
  } finally {
    isFlushing = false;
    notifyListeners();

    const remaining = loadQueue().filter((it) => it.attempts < MAX_AUTO_ATTEMPTS);
    if (remaining.length > 0) {
      const soonest = Math.min(...remaining.map((it) => it.nextAttemptAt));
      scheduleNextFlush(Math.max(1500, soonest - Date.now()));
    }
  }
}

export function startDriveSyncQueueAutoResume(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (autoResumeStarted) return () => {};
  autoResumeStarted = true;

  const handleOnline = () => {
    void flushDriveSyncQueue({ forceRetryAll: true });
  };
  const handleVisibility = () => {
    if (document.visibilityState === 'visible' && loadQueue().length > 0) {
      void flushDriveSyncQueue();
    }
  };

  window.addEventListener('online', handleOnline);
  document.addEventListener('visibilitychange', handleVisibility);

  // Resume any pending backups left from a previous session after initial paint
  if (loadQueue().length > 0) {
    scheduleNextFlush(2500);
  }

  return () => {
    autoResumeStarted = false;
    clearFlushTimer();
    window.removeEventListener('online', handleOnline);
    document.removeEventListener('visibilitychange', handleVisibility);
  };
}
