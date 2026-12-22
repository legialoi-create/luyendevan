import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import type {
  AnalyticsSummary,
  AuditLogEntry,
  ClassExamStats,
  ClassInfo,
  DriveGradingPdfMeta,
  ExamQuestion,
  GradebookRow,
  GradeHistoryEntry,
  GradingResult,
  IntegrityIssue,
  IntegrityReport,
  OcrResult,
  PublicExam,
  QuestionId,
  StudentRecord,
  SubmissionAttachmentScope,
  SubmissionDetail,
  SubmissionImageMeta,
  SubmissionStatus,
  SubmissionStorageMode,
  SummaryGradebookRow,
  TeacherExam,
} from '../types.ts';
import { QUESTION_DEFINITIONS } from '../types.ts';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';
import type { StudentReceiptRecord } from './draftDb.ts';
import { extractIntegrityAlert } from './geminiManualBridge.ts';
import {
  CACHE_KEYS,
  CACHE_TTLS_MS,
  getCachedValue,
  getStaleCachedValue,
  invalidateCachedKey,
  invalidateClassAndStudentCaches,
  invalidateExamCache,
  invalidateExamCaches,
  invalidateSettingsCaches,
  setCachedValue,
} from './firestoreCache.ts';
import {
  deleteDriveFilesViaAppsScript,
  deleteSubmissionFromDriveViaAppsScript,
  extractDriveFileIdFromUrl,
  fetchFileFromDriveViaAppsScript,
  getDriveDirectViewUrl,
  getFallbackSubmissionsFromSheets,
  getSubmissionFromDriveViaAppsScript,
  isDriveStorageConfigured,
  listSubmissionsFromDriveViaAppsScript,
  logFallbackSubmissionToSheets,
  lookupStudentGradeFromDriveViaAppsScript,
  markSyncedOnSheets,
  saveGradeToDriveViaAppsScript,
  saveSubmissionToDriveViaAppsScript,
  uploadImagesSequentiallyWithRetry,
  type DriveSubmissionRecord,
} from './driveStorage.ts';

const SCHOOL_NAME = 'Trường THCS Nam Cửa Việt';
const SCHOOL_YEAR = '2026–2027';
const LOOKUP_SYNC_THROTTLE_KEY = 'nguvan_last_lookup_sync_v1';
const LOOKUP_SYNC_THROTTLE_MS = 6 * 60 * 60 * 1000; // 6 hours
const ADMIN_SUBMISSIONS_CACHE_TTL_MS = 20 * 1000; // short 20s burst cache

let adminSubmissionsMemCache: { expiresAt: number; rows: Array<FirestoreSubmissionDoc & { storageRepo?: 'google_drive' | 'firestore' | 'mixed' | 'none' }> } | null = null;
function invalidateAdminSubmissionsCache() {
  adminSubmissionsMemCache = null;
}

function resolveSubmissionStorageRepo(
  images: SubmissionImageMeta[] | undefined,
  pendingImageCount: number | undefined,
  fallbackRepo?: string
): 'google_drive' | 'firestore' | 'mixed' | 'none' {
  const list = Array.isArray(images) ? images : [];
  let hasDrive = false;
  let hasFirestoreImg = (Number(pendingImageCount) || 0) > 0;
  for (const img of list) {
    if (
      img.storageProvider === 'google_drive' ||
      Boolean(img.driveFileId) ||
      Boolean(extractDriveFileIdFromUrl(img.url))
    ) {
      hasDrive = true;
    } else if (
      img.storageProvider === 'firestore_fallback' ||
      img.storageProvider === 'firestore' ||
      String(img.url || '').startsWith('data:')
    ) {
      hasFirestoreImg = true;
    }
  }
  if (hasDrive && hasFirestoreImg) return 'mixed';
  if (hasDrive || fallbackRepo === 'google_drive') return 'google_drive';
  if (hasFirestoreImg) return 'firestore';
  return 'none';
}

// ============================================================================
// Helpers & Blueprint Constraint Sanitizers
// ============================================================================

const utf8Encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

function truncateUtf8Bytes(input: string, maxBytes: number): string {
  if (!input || maxBytes <= 0) return '';
  if (!utf8Encoder) return input.slice(0, Math.floor(maxBytes / 3) || maxBytes);
  if (utf8Encoder.encode(input).length <= maxBytes) return input;
  let lo = 0;
  let hi = input.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8Encoder.encode(input.slice(0, mid)).length <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return input.slice(0, lo);
}

function clampStr(val: unknown, maxBytes: number): string {
  return truncateUtf8Bytes(String(val ?? ''), maxBytes);
}

function clampOptStr(val: unknown, maxBytes: number): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s ? truncateUtf8Bytes(s, maxBytes) : null;
}

function normalizeGradeLevel(raw: unknown, fallback = 7): number {
  const n = Number(raw);
  return [6, 7, 8, 9].includes(n) ? n : fallback;
}

export function inferGradeLevelFromClassName(name: string): number {
  const match = String(name || '').trim().match(/^([6-9])/);
  return match ? Number(match[1]) : 7;
}

export function normalizeClassCode(raw: string): string {
  return raw
    .trim()
    .replace(/^l[ớo]p\s+/i, '')
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 32);
}

function normalizeVietnameseLookup(str: string): string {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function generateRandomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

function timestampToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  return new Date().toISOString();
}

function getCurrentTeacherLabel(): string {
  return (
    auth.currentUser?.displayName ||
    auth.currentUser?.email ||
    'Giáo viên'
  ).slice(0, 120);
}

function sanitizeTypedAnswers(raw: unknown): Record<QuestionId, string> {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    reading_1: clampStr(src.reading_1 ?? '', 8000),
    reading_2: clampStr(src.reading_2 ?? '', 8000),
    reading_3: clampStr(src.reading_3 ?? '', 8000),
    reading_4: clampStr(src.reading_4 ?? '', 8000),
    writing_paragraph: clampStr(src.writing_paragraph ?? '', 15000),
    writing_essay: clampStr(src.writing_essay ?? '', 30000),
  };
}

function sanitizeQuestions(raw: unknown): ExamQuestion[] {
  const arr = Array.isArray(raw) ? (raw as ExamQuestion[]) : [];
  if (arr.length > 0) {
    return arr.slice(0, 10).map((q, idx) => {
      const id = q.id || QUESTION_DEFINITIONS[idx]?.id || 'reading_1';
      const canonicalDef = QUESTION_DEFINITIONS.find((d) => d.id === id) || QUESTION_DEFINITIONS[idx];
      return {
        id,
        section: q.section === 'writing' ? 'writing' : 'reading',
        label: clampStr(q.label || canonicalDef?.label || `Câu ${idx + 1}`, 200),
        promptText: clampStr(q.promptText || '', 8000),
        maxScore: canonicalDef?.defaultMaxScore ?? (Number(q.maxScore) || 1),
      };
    });
  }
  return QUESTION_DEFINITIONS.map((def) => ({
    id: def.id,
    section: def.section,
    label: def.label,
    promptText: '',
    maxScore: def.defaultMaxScore,
  }));
}

function sanitizeScoreSummary(raw: unknown): {
  reading: number | null;
  paragraph: number | null;
  essay: number | null;
  total: number | null;
} {
  const s = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const toOptNum = (v: unknown): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(10, Math.max(0, Math.round(n * 100) / 100)) : null;
  };
  return {
    reading: toOptNum(s.reading),
    paragraph: toOptNum(s.paragraph),
    essay: toOptNum(s.essay),
    total: toOptNum(s.total),
  };
}

export interface DocSplitterAiStatus {
  quotaExhausted: boolean;
  isAuthOrKeyError: boolean;
  httpStatus?: number;
  retryAtIso: string | null;
  retryAtDisplay: string | null;
  retryAfterText: string | null;
  reason: string;
}

export class ServerJsonError extends Error {
  readonly status: number;
  readonly aiStatus?: DocSplitterAiStatus | null;
  constructor(message: string, status: number, aiStatus?: DocSplitterAiStatus | null) {
    super(message);
    this.name = 'ServerJsonError';
    this.status = status;
    this.aiStatus = aiStatus;
  }
}

async function rawServerJson<T>(
  url: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<T> {
  const { timeoutMs, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (fetchOptions.body && !(fetchOptions.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const controller = timeoutMs && typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  let response: Response;
  try {
    response = await fetch(url, {
      ...fetchOptions,
      headers,
      signal: controller ? controller.signal : fetchOptions.signal,
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const errMsg =
      (data && typeof data.error === 'string' && data.error) ||
      `Yêu cầu thất bại (mã ${response.status}).`;
    const aiStatus =
      data && typeof data.aiStatus === 'object' && data.aiStatus
        ? (data.aiStatus as DocSplitterAiStatus)
        : null;
    throw new ServerJsonError(errMsg, response.status, aiStatus);
  }
  return data as T;
}

export async function getDocSplitterAiStatusFirestore(): Promise<DocSplitterAiStatus | null> {
  try {
    const res = await rawServerJson<{ cooldown: DocSplitterAiStatus | null }>(
      '/api/ai/parse-exams/status',
      { method: 'GET', timeoutMs: 8000 }
    );
    return res.cooldown || null;
  } catch {
    return null;
  }
}

async function writeAuditLog(
  actorType: 'teacher' | 'student' | 'system',
  actorName: string,
  action: string,
  targetType?: string | null,
  targetId?: string | null,
  details?: Record<string, unknown> | string | null
): Promise<void> {
  if (!auth.currentUser) return;
  const logId = `log_${Date.now()}_${generateRandomHex(4)}`;
  const detailsStr =
    details === null || details === undefined
      ? null
      : typeof details === 'string'
        ? details.slice(0, 2000)
        : JSON.stringify(details).slice(0, 2000);
  try {
    await setDoc(doc(db, 'auditLogs', logId), {
      numericId: Date.now(),
      actorType,
      actorName: clampStr(actorName || 'Giáo viên', 120),
      action: clampStr(action, 80),
      targetType: clampOptStr(targetType ?? null, 64),
      targetId: clampOptStr(targetId ?? null, 128),
      details: detailsStr,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-fatal audit log failure
  }
}

interface FirestoreSettingsDoc {
  schoolName: string;
  schoolYear: string;
  isActive: boolean;
  isPublic: boolean;
  confirmedAt?: string | null;
  confirmedBy?: string | null;
  wordFilename?: string | null;
  declaredExamCountInTitle?: number | null;
  importWarnings?: string[];
  updatedAt?: unknown;
}

interface FirestoreClassDoc {
  name: string;
  gradeLevel: number;
  sortOrder: number;
  sourceFilename?: string | null;
  studentCount: number;
  isPublic: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface FirestoreStudentDoc {
  numericId: number;
  className: string;
  gradeLevel: number;
  orderIndex: number;
  fullName: string;
  isPublic: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface FirestoreExamDoc {
  id: string;
  gradeLevel: number;
  examNumber: number;
  title: string;
  fullText: string;
  readingPassage: string;
  questions: ExamQuestion[];
  isValid: boolean;
  hasRubric: boolean;
  encryptedRubric: string;
  sourceFilename: string;
  isPublished: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface FirestoreRubricDoc {
  examId: string;
  gradeLevel: number;
  examNumber: number;
  rubricText: string;
  sourceFilename: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

interface FirestoreSubmissionDoc {
  id: string;
  studentDocId: string;
  studentId: number;
  gradeLevel: number;
  className: string;
  studentName: string;
  examId: string;
  examTitle: string;
  status: SubmissionStatus;
  progressStep: number;
  progressMessage: string;
  submittedAt: string;
  durationUsedSec: number;
  typedAnswers: Record<QuestionId, string>;
  images: SubmissionImageMeta[];
  imageUrls?: string[];
  imageFileIds?: string[];
  driveFolderUrl?: string | null;
  pdfUrl?: string | null;
  pdfFileId?: string | null;
  gradingPdf?: DriveGradingPdfMeta | null;
  storageMode?: SubmissionStorageMode;
  updatedAtIso?: string;
  ocrResult?: OcrResult | null;
  aiResult?: GradingResult | null;
  teacherAdjustedResult?: GradingResult | null;
  aiScores: {
    reading: number | null;
    paragraph: number | null;
    essay: number | null;
    total: number | null;
  };
  officialScores: {
    reading: number | null;
    paragraph: number | null;
    essay: number | null;
    total: number | null;
  };
  confirmedBy?: string | null;
  confirmedAt?: string | null;
  adjustmentReason?: string | null;
  errorMessage?: string | null;
  aiRetryPending?: boolean;
  aiRetryCount?: number;
  nextAiRetryAt?: string | null;
  lastAiRetryAt?: string | null;
  pendingImageCount?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export const AI_RETRY_INTERVAL_MS = 60 * 60 * 1000; // 60 phút
export const MAX_AUTO_AI_RETRIES = 3;

interface FirestoreSubmissionLookupDoc {
  submissionId: string;
  className: string;
  studentId: number;
  studentName: string;
  examId: string;
  examTitle: string;
  status: 'awaiting_confirmation' | 'needs_teacher_review' | 'confirmed' | 'error';
  officialTotal?: number | null;
  submittedAt: string;
  confirmedAt?: string | null;
  createdAt?: unknown;
  updatedAt?: unknown;
}

function makeSubmissionLookupId(className: string, studentId: number, examId: string): string {
  const cleanClass = normalizeClassCode(className);
  const safeId = Math.max(1, Math.round(Number(studentId) || 1));
  const cleanExam = String(examId || '').trim();
  return `${cleanClass}__${safeId}__${cleanExam}`;
}

function toLookupStatus(
  raw: SubmissionStatus
): 'awaiting_confirmation' | 'needs_teacher_review' | 'confirmed' | 'error' {
  if (
    raw === 'awaiting_confirmation' ||
    raw === 'needs_teacher_review' ||
    raw === 'confirmed' ||
    raw === 'error'
  ) {
    return raw;
  }
  return 'needs_teacher_review';
}

let didSyncLookupsThisSession = false;

async function syncMissingSubmissionLookups(submissions: FirestoreSubmissionDoc[]): Promise<void> {
  if (didSyncLookupsThisSession || submissions.length === 0) return;
  didSyncLookupsThisSession = true;

  if (typeof window !== 'undefined') {
    try {
      const lastSync = Number(window.localStorage.getItem(LOOKUP_SYNC_THROTTLE_KEY) || '0');
      if (lastSync > 0 && Date.now() - lastSync < LOOKUP_SYNC_THROTTLE_MS) {
        return;
      }
    } catch {
      // Ignore storage access errors
    }
  }

  try {
    const latestByKey = new Map<string, FirestoreSubmissionDoc>();
    for (const s of submissions) {
      if (!s.className || !s.studentId || !s.examId || !s.id) continue;
      const key = makeSubmissionLookupId(s.className, s.studentId, s.examId);
      if (key.length > 128) continue;
      const existing = latestByKey.get(key);
      if (!existing) {
        latestByKey.set(key, s);
      } else if (s.status === 'confirmed' && existing.status !== 'confirmed') {
        latestByKey.set(key, s);
      }
    }

    if (latestByKey.size === 0) return;

    const existingSnap = await getDocs(query(collection(db, 'submissionLookups'), limit(500)));
    const existingMap = new Map<string, FirestoreSubmissionLookupDoc>();
    for (const d of existingSnap.docs) {
      existingMap.set(d.id, d.data() as FirestoreSubmissionLookupDoc);
    }

    let batch = writeBatch(db);
    let ops = 0;

    for (const [lookupId, s] of latestByKey.entries()) {
      const targetStatus = toLookupStatus(s.status);
      const targetTotal = s.officialScores?.total ?? null;
      const targetConfirmedAt = clampOptStr(s.confirmedAt ?? null, 64);
      const currentLookup = existingMap.get(lookupId);

      if (!currentLookup) {
        batch.set(doc(db, 'submissionLookups', lookupId), {
          submissionId: s.id,
          className: normalizeClassCode(s.className),
          studentId: Math.max(1, Math.round(Number(s.studentId) || 1)),
          studentName: clampStr(s.studentName, 170),
          examId: s.examId,
          examTitle: clampStr(s.examTitle, 380),
          status: targetStatus,
          officialTotal: targetTotal,
          submittedAt: clampStr(s.submittedAt || new Date().toISOString(), 64),
          confirmedAt: targetConfirmedAt,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        ops += 1;
      } else if (
        currentLookup.submissionId !== s.id ||
        currentLookup.status !== targetStatus ||
        (currentLookup.officialTotal ?? null) !== targetTotal
      ) {
        batch.update(doc(db, 'submissionLookups', lookupId), {
          submissionId: s.id,
          studentName: clampStr(s.studentName, 170),
          examTitle: clampStr(s.examTitle, 380),
          status: targetStatus,
          officialTotal: targetTotal,
          submittedAt: clampStr(s.submittedAt || currentLookup.submittedAt, 64),
          confirmedAt: targetConfirmedAt,
          updatedAt: serverTimestamp(),
        });
        ops += 1;
      }

      if (ops >= 400) {
        await batch.commit();
        batch = writeBatch(db);
        ops = 0;
      }
    }

    if (ops > 0) {
      await batch.commit();
    }
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(LOOKUP_SYNC_THROTTLE_KEY, String(Date.now()));
      } catch {
        // Ignore storage errors
      }
    }
  } catch (err) {
    console.warn('Could not sync submissionLookups:', err);
  }
}

interface PendingImageDoc {
  id: string;
  questionId: SubmissionAttachmentScope;
  pageOrder: number;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  originalName: string;
  base64Data: string;
  createdAt?: unknown;
}

const VALID_ATTACHMENT_SCOPES = new Set<SubmissionAttachmentScope>([
  'reading_1',
  'reading_2',
  'reading_3',
  'reading_4',
  'writing_paragraph',
  'writing_essay',
  'full_submission',
]);

const MAX_FIRESTORE_SUBMISSION_BYTES = 200 * 1024; // 200KB hard ceiling per submission document

/**
 * Guard blocking any base64 image/PDF strings or oversized (> 200KB) writes to Firestore.
 */
function assertCleanFirestoreSubmissionPayload(label: string, payload: unknown): void {
  const stack: Array<{ val: unknown; path: string }> = [{ val: payload, path: label }];
  const seen = new Set<unknown>();

  while (stack.length > 0) {
    const current = stack.pop()!;
    const v = current.val;
    if (v === null || v === undefined) continue;

    if (typeof v === 'string') {
      const lower = v.trimStart().slice(0, 48).toLowerCase();
      if (lower.startsWith('data:image/') || lower.startsWith('data:application/pdf')) {
        throw new Error(
          `Chặn ghi dữ liệu nhị phân (${current.path}) vào Firestore. Ảnh và PDF phải được lưu trên Google Drive.`
        );
      }
      if (v.length > 150000) {
        throw new Error(`Chuỗi dữ liệu tại ${current.path} vượt quá giới hạn an toàn Firestore.`);
      }
      continue;
    }

    if (typeof v === 'object') {
      if (seen.has(v)) continue;
      seen.add(v);
      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) {
          stack.push({ val: v[i], path: `${current.path}[${i}]` });
        }
      } else {
        for (const [k, child] of Object.entries(v as Record<string, unknown>)) {
          // Skip Firestore FieldValue sentinels
          if (k === 'createdAt' || k === 'updatedAt') continue;
          stack.push({ val: child, path: `${current.path}.${k}` });
        }
      }
    }
  }

  try {
    const serialized = JSON.stringify(payload, (key, val) =>
      key === 'createdAt' || key === 'updatedAt' ? '0' : val
    );
    const bytes = utf8Encoder ? utf8Encoder.encode(serialized).length : serialized.length * 2;
    if (bytes > MAX_FIRESTORE_SUBMISSION_BYTES) {
      throw new Error(
        `Dung lượng bản ghi Firestore (${Math.round(bytes / 1024)}KB) vượt quá giới hạn 200KB cho phép.`
      );
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('Firestore')) throw err;
  }
}

async function getSettingsDoc(forceRefresh = false): Promise<FirestoreSettingsDoc> {
  if (!forceRefresh) {
    const cached = getCachedValue<FirestoreSettingsDoc>(CACHE_KEYS.SETTINGS_DOC);
    if (cached) return cached;
  }

  const defaultSettings: FirestoreSettingsDoc = {
    schoolName: SCHOOL_NAME,
    schoolYear: SCHOOL_YEAR,
    isActive: true,
    isPublic: true,
    confirmedAt: null,
    confirmedBy: null,
    wordFilename: null,
    declaredExamCountInTitle: null,
    importWarnings: [],
  };

  try {
    const snap = await getDoc(doc(db, 'settings', 'public'));
    const data = snap.exists()
      ? (snap.data() as FirestoreSettingsDoc)
      : { ...defaultSettings, isActive: false };
    setCachedValue(CACHE_KEYS.SETTINGS_DOC, data, CACHE_TTLS_MS.SETTINGS_DOC);
    return data;
  } catch (err) {
    // Stale fallback from cache if Firestore quota temporarily exceeds
    const stale = getStaleCachedValue<FirestoreSettingsDoc>(CACHE_KEYS.SETTINGS_DOC);
    if (stale) return stale;
    const rawMsg = err instanceof Error ? err.message : String(err || '');
    if (/resource-exhausted|quota|unavailable/i.test(rawMsg)) {
      return defaultSettings;
    }
    handleFirestoreError(err, OperationType.GET, 'settings/public');
  }
}

async function upsertSettingsDoc(patch: Partial<FirestoreSettingsDoc>): Promise<void> {
  const existing = await getSettingsDoc(true);
  const warnings = Array.isArray(patch.importWarnings ?? existing.importWarnings)
    ? (patch.importWarnings ?? existing.importWarnings ?? []).slice(0, 20).map((w) => clampStr(w, 500))
    : [];
  const payload = {
    schoolName: clampStr(patch.schoolName ?? existing.schoolName ?? SCHOOL_NAME, 200),
    schoolYear: clampStr(patch.schoolYear ?? existing.schoolYear ?? SCHOOL_YEAR, 50),
    isActive: Boolean(patch.isActive ?? existing.isActive),
    isPublic: true,
    confirmedAt: clampOptStr(
      patch.confirmedAt !== undefined ? patch.confirmedAt : existing.confirmedAt ?? null,
      64
    ),
    confirmedBy: clampOptStr(
      patch.confirmedBy !== undefined ? patch.confirmedBy : existing.confirmedBy ?? null,
      120
    ),
    wordFilename: clampOptStr(
      patch.wordFilename !== undefined ? patch.wordFilename : existing.wordFilename ?? null,
      255
    ),
    declaredExamCountInTitle:
      patch.declaredExamCountInTitle !== undefined
        ? patch.declaredExamCountInTitle
        : existing.declaredExamCountInTitle ?? null,
    importWarnings: warnings,
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, 'settings', 'public'), payload);
    invalidateSettingsCaches();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'settings/public');
  }
}

function mapClassDoc(d: FirestoreClassDoc): ClassInfo {
  return {
    name: d.name,
    gradeLevel: normalizeGradeLevel(d.gradeLevel, inferGradeLevelFromClassName(d.name)),
    sortOrder: Number(d.sortOrder) || 1,
    sourceFilename: d.sourceFilename || null,
    studentCount: Number(d.studentCount) || 0,
  };
}

function mapPublicExamDoc(d: FirestoreExamDoc): PublicExam {
  return {
    id: d.id,
    gradeLevel: normalizeGradeLevel(d.gradeLevel, 7),
    examNumber: Number(d.examNumber) || 1,
    title: d.title,
    fullText: d.fullText,
    readingPassage: d.readingPassage,
    questions: sanitizeQuestions(d.questions),
    isValid: Boolean(d.isValid),
    hasRubric: Boolean(d.hasRubric),
  };
}

function mergeSubmissionImages(
  primaryImages: SubmissionImageMeta[] | undefined,
  secondaryImages: SubmissionImageMeta[] | undefined,
  fallbackUrls?: string[] | undefined,
  fallbackIds?: string[] | undefined
): SubmissionImageMeta[] {
  const baseList = Array.isArray(primaryImages) && primaryImages.length > 0
    ? primaryImages
    : Array.isArray(secondaryImages)
      ? secondaryImages
      : [];
  const altList = Array.isArray(secondaryImages) ? secondaryImages : [];
  const urls = Array.isArray(fallbackUrls) ? fallbackUrls : [];
  const ids = Array.isArray(fallbackIds) ? fallbackIds : [];

  return baseList.map((img, idx) => {
    const matchAlt =
      altList.find((a) => a.id && img.id && a.id === img.id) ||
      altList.find((a) => a.questionId === img.questionId && a.pageOrder === img.pageOrder) ||
      altList[idx];

    const rawUrl =
      img.url ||
      matchAlt?.url ||
      urls[idx] ||
      '';
    const resolvedDriveId =
      img.driveFileId ||
      matchAlt?.driveFileId ||
      extractDriveFileIdFromUrl(rawUrl) ||
      ids[idx] ||
      '';
    const resolvedUrl =
      rawUrl ||
      (resolvedDriveId ? getDriveDirectViewUrl(resolvedDriveId) : '');

    return {
      ...img,
      url: resolvedUrl,
      ...(resolvedDriveId ? { driveFileId: resolvedDriveId } : {}),
      storageProvider:
        img.storageProvider ||
        matchAlt?.storageProvider ||
        (resolvedDriveId ? 'google_drive' : undefined),
    };
  });
}

function mapSubmissionDetail(
  d: FirestoreSubmissionDoc,
  options?: {
    teacherPrivateNote?: string;
    rubricText?: string;
    examFullText?: string;
    hydratedImages?: SubmissionImageMeta[];
    gradingPdf?: DriveGradingPdfMeta | null;
  }
): SubmissionDetail {
  const rawImages = options?.hydratedImages
    ? options.hydratedImages
    : Array.isArray(d.images)
      ? d.images
      : [];
  const imagesList = mergeSubmissionImages(rawImages, undefined, d.imageUrls, d.imageFileIds);
  const derivedUrls =
    Array.isArray(d.imageUrls) && d.imageUrls.length > 0
      ? d.imageUrls
      : imagesList.map((img) => img.url).filter(Boolean);
  const derivedIds =
    Array.isArray(d.imageFileIds) && d.imageFileIds.length > 0
      ? d.imageFileIds
      : imagesList
          .map((img) => img.driveFileId || extractDriveFileIdFromUrl(img.url) || '')
          .filter(Boolean);

  const resolvedGradingPdf =
    options?.gradingPdf ??
    d.gradingPdf ??
    (d.pdfFileId && d.pdfUrl
      ? {
          fileId: d.pdfFileId,
          fileName: `${d.className}_${d.studentName}_TronBoChamBai.pdf`,
          url: d.pdfUrl,
          viewUrl: d.pdfUrl,
          downloadUrl: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(d.pdfFileId)}`,
          sizeBytes: 0,
          savedAt: d.updatedAtIso || d.submittedAt || new Date().toISOString(),
        }
      : null);

  return {
    id: d.id,
    studentId: Number(d.studentId) || 1,
    className: d.className,
    studentName: d.studentName,
    examId: d.examId,
    examTitle: d.examTitle,
    status: d.status,
    progressStep: Number(d.progressStep) || 5,
    progressMessage: d.progressMessage || 'Hoàn thành.',
    submittedAt: d.submittedAt,
    durationUsedSec: Number(d.durationUsedSec) || 0,
    typedAnswers: sanitizeTypedAnswers(d.typedAnswers),
    images: imagesList,
    imageUrls: derivedUrls,
    imageFileIds: derivedIds,
    driveFolderUrl: d.driveFolderUrl ?? null,
    pdfUrl: resolvedGradingPdf?.viewUrl || resolvedGradingPdf?.url || d.pdfUrl || null,
    pdfFileId: resolvedGradingPdf?.fileId || d.pdfFileId || null,
    storageMode: d.storageMode || 'firestore',
    ocrResult: d.ocrResult ?? null,
    aiResult: d.aiResult ?? null,
    teacherAdjustedResult: d.teacherAdjustedResult ?? null,
    aiScores: sanitizeScoreSummary(d.aiScores),
    officialScores: sanitizeScoreSummary(d.officialScores),
    teacherPrivateNote: options?.teacherPrivateNote,
    confirmedBy: d.confirmedBy ?? null,
    confirmedAt: d.confirmedAt ?? null,
    adjustmentReason: d.adjustmentReason ?? null,
    errorMessage: d.errorMessage ?? null,
    aiRetryPending: Boolean(d.aiRetryPending),
    aiRetryCount: Number(d.aiRetryCount) || 0,
    nextAiRetryAt: d.nextAiRetryAt ?? null,
    lastAiRetryAt: d.lastAiRetryAt ?? null,
    pendingImageCount: Number(d.pendingImageCount) || 0,
    rubricText: options?.rubricText,
    examFullText: options?.examFullText,
    gradingPdf: resolvedGradingPdf,
  };
}

// ============================================================================
// 1. PUBLIC / STUDENT OPERATIONS
// ============================================================================

export async function getPublicStatusFirestore(forceRefresh = false): Promise<{
  schoolName: string;
  schoolYear: string;
  isActive: boolean;
  classes: ClassInfo[];
  exams: Array<{ id: string; gradeLevel: number; examNumber: number; title: string }>;
}> {
  if (!forceRefresh) {
    const cached = getCachedValue<{
      schoolName: string;
      schoolYear: string;
      isActive: boolean;
      classes: ClassInfo[];
      exams: Array<{ id: string; gradeLevel: number; examNumber: number; title: string }>;
    }>(CACHE_KEYS.PUBLIC_STATUS);
    if (cached) return cached;
  }

  try {
    const settings = await getSettingsDoc(forceRefresh);

    const [classSnap, examSnap] = await Promise.all([
      getDocs(query(collection(db, 'classes'), where('isPublic', '==', true), limit(100))),
      getDocs(query(collection(db, 'exams'), where('isPublished', '==', true), limit(200))),
    ]);

    const classes = classSnap.docs
      .map((s) => mapClassDoc(s.data() as FirestoreClassDoc))
      .sort((a, b) => a.gradeLevel - b.gradeLevel || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

    const rawExamDocs = examSnap.docs.map((s) => s.data() as FirestoreExamDoc);
    // Warm per-exam cache so opening exams uses 0 extra Firestore reads
    for (const ex of rawExamDocs) {
      if (ex.isValid) {
        setCachedValue(
          `${CACHE_KEYS.EXAM_DETAIL_PREFIX}${ex.id}`,
          mapPublicExamDoc(ex),
          CACHE_TTLS_MS.EXAMS
        );
      }
    }

    const exams = rawExamDocs
      .filter((e) => e.isValid)
      .sort((a, b) => a.gradeLevel - b.gradeLevel || a.examNumber - b.examNumber)
      .map((e) => ({
        id: e.id,
        gradeLevel: normalizeGradeLevel(e.gradeLevel, 7),
        examNumber: Number(e.examNumber) || 1,
        title: e.title,
      }));

    const result = {
      schoolName: settings.schoolName || SCHOOL_NAME,
      schoolYear: settings.schoolYear || SCHOOL_YEAR,
      isActive: Boolean(settings.isActive),
      classes,
      exams,
    };
    setCachedValue(CACHE_KEYS.PUBLIC_STATUS, result, CACHE_TTLS_MS.PUBLIC_STATUS);
    return result;
  } catch (err) {
    const stale = getStaleCachedValue<{
      schoolName: string;
      schoolYear: string;
      isActive: boolean;
      classes: ClassInfo[];
      exams: Array<{ id: string; gradeLevel: number; examNumber: number; title: string }>;
    }>(CACHE_KEYS.PUBLIC_STATUS);
    if (stale) return stale;
    handleFirestoreError(err, OperationType.LIST, 'public_status');
  }
}

export async function getPublicStudentsByClassFirestore(
  className: string,
  forceRefresh = false
): Promise<{ students: StudentRecord[] }> {
  const cleanClass = normalizeClassCode(className);
  const cacheKey = `${CACHE_KEYS.STUDENT_PREFIX}${cleanClass}`;
  if (!forceRefresh) {
    const cached = getCachedValue<{ students: StudentRecord[] }>(cacheKey);
    if (cached) return cached;
  }

  try {
    const snap = await getDocs(
      query(
        collection(db, 'students'),
        where('className', '==', cleanClass),
        where('isPublic', '==', true),
        limit(200)
      )
    );
    const students: StudentRecord[] = snap.docs
      .map((s) => {
        const d = s.data() as FirestoreStudentDoc;
        return {
          id: Number(d.numericId) || 1,
          className: d.className,
          orderIndex: Number(d.orderIndex) || 1,
          fullName: d.fullName,
        };
      })
      .sort((a, b) => a.orderIndex - b.orderIndex || a.fullName.localeCompare(b.fullName, 'vi'));
    const payload = { students };
    setCachedValue(cacheKey, payload, CACHE_TTLS_MS.STUDENTS);
    return payload;
  } catch (err) {
    const stale = getStaleCachedValue<{ students: StudentRecord[] }>(cacheKey);
    if (stale) return stale;
    handleFirestoreError(err, OperationType.LIST, 'students');
  }
}

export async function getPublicExamDetailFirestore(
  examId: string,
  forceRefresh = false
): Promise<{ exam: PublicExam }> {
  const cacheKey = `${CACHE_KEYS.EXAM_DETAIL_PREFIX}${examId}`;
  if (!forceRefresh) {
    const cached = getCachedValue<PublicExam>(cacheKey);
    if (cached) return { exam: cached };
    const cachedAdminExams = getCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS);
    const matchedAdmin = cachedAdminExams?.find((e) => e.id === examId);
    if (matchedAdmin) {
      setCachedValue(cacheKey, matchedAdmin, CACHE_TTLS_MS.EXAMS);
      return { exam: matchedAdmin };
    }
  }

  try {
    const snap = await getDoc(doc(db, 'exams', examId));
    if (!snap.exists()) {
      throw new Error('Không tìm thấy đề ôn luyện này.');
    }
    const mapped = mapPublicExamDoc(snap.data() as FirestoreExamDoc);
    setCachedValue(cacheKey, mapped, CACHE_TTLS_MS.EXAMS);
    return { exam: mapped };
  } catch (err) {
    if (err instanceof Error && err.message.includes('Không tìm thấy')) throw err;
    const stale = getStaleCachedValue<PublicExam>(cacheKey);
    if (stale) return { exam: stale };
    handleFirestoreError(err, OperationType.GET, `exams/${examId}`);
  }
}

export interface ResilientSubmissionOutcome {
  submissionId: string;
  accessToken: string;
  storageMode: 'firestore' | 'sheets_fallback';
  driveFolderUrl: string;
  imageUrls: string[];
  message: string;
}

/**
 * 4-Tier Resilient Student Submission:
 * - Tier 1 & 2: Sequential Google Drive upload with 3x Smart Retry (Exponential Backoff + Jitter)
 * - Tier 3: Log safe fallback row to Google Sheets (`logFallbackSubmission`) -> save lightweight (<5KB) doc to Firestore;
 *           if Firestore throws `resource-exhausted` / quota / write error after Sheets/Drive backup succeeds, return `sheets_fallback` success.
 * - Tier 4: If Drive/network is offline or exhausted retries with attachments, throw clearly so UI presents Offline .ZIP Rescue.
 */
export async function submitStudentSubmissionResilientFirestore(params: {
  formData: FormData;
  onProgress?: (current: number, total: number, message: string) => void;
}): Promise<ResilientSubmissionOutcome> {
  const { formData, onProgress } = params;
  const className = normalizeClassCode(String(formData.get('className') || ''));
  const studentNumericId = Number(formData.get('studentId') || 0);
  const examId = String(formData.get('examId') || '').trim();
  const rawDuration = Number(formData.get('durationUsedSec') || 0);
  const durationUsedSec = Number.isFinite(rawDuration)
    ? Math.max(0, Math.min(86400, Math.round(rawDuration)))
    : 0;
  const typedAnswersRaw = String(formData.get('typedAnswers') || '{}');
  const manifestRaw = String(formData.get('imageManifest') || '[]');

  let typedAnswers: Record<QuestionId, string>;
  let manifest: Array<{ questionId: SubmissionAttachmentScope; pageOrder: number }> = [];
  try {
    typedAnswers = sanitizeTypedAnswers(JSON.parse(typedAnswersRaw));
  } catch {
    typedAnswers = sanitizeTypedAnswers({});
  }
  try {
    manifest = JSON.parse(manifestRaw);
  } catch {
    manifest = [];
  }

  onProgress?.(0, 1, 'Đang kiểm tra thông tin lớp và đề ôn luyện...');

  // 1. Validate using 45-min Cache-First settings/classes/students/exam (0 extra reads when cached)
  const [statusData, { students }, { exam: examData }] = await Promise.all([
    getPublicStatusFirestore(),
    getPublicStudentsByClassFirestore(className),
    getPublicExamDetailFirestore(examId),
  ]);

  if (!statusData.isActive) {
    throw new Error('Hệ thống hiện chưa được giáo viên mở cho học sinh nộp bài.');
  }
  const classData = statusData.classes.find((c) => c.name === className);
  if (!classData) {
    throw new Error(`Không tìm thấy lớp ${className}.`);
  }
  if (Number(classData.gradeLevel) !== Number(examData.gradeLevel)) {
    throw new Error(
      `Lớp ${className} (Khối ${classData.gradeLevel}) không được phép nộp bài cho đề của Khối ${examData.gradeLevel}.`
    );
  }

  const studentData = students.find((s) => Number(s.id) === studentNumericId);
  if (!studentData) {
    throw new Error('Không tìm thấy thông tin học sinh trong danh sách lớp.');
  }

  // 2. Collect uploaded images / PDFs (up to 20 files)
  const uploadedFiles = formData
    .getAll('images')
    .filter((f): f is File => typeof f !== 'string' && f instanceof Blob)
    .slice(0, 20);
  const uploadedFileBlobs: Array<{
    blob: Blob;
    name: string;
    scope: SubmissionAttachmentScope;
    pageOrder: number;
  }> = [];
  let fileIndex = 0;
  for (const fileEntry of uploadedFiles) {
    const rawName =
      'name' in fileEntry && typeof fileEntry.name === 'string' && fileEntry.name.trim()
        ? fileEntry.name.trim()
        : `bai_lam_${fileIndex + 1}.jpg`;
    const meta = manifest[fileIndex] || {
      questionId: 'full_submission' as SubmissionAttachmentScope,
      pageOrder: fileIndex + 1,
    };
    const safeScope: SubmissionAttachmentScope = VALID_ATTACHMENT_SCOPES.has(meta.questionId)
      ? meta.questionId
      : 'full_submission';
    uploadedFileBlobs.push({
      blob: fileEntry,
      name: rawName,
      scope: safeScope,
      pageOrder: Math.max(1, Math.min(30, Number(meta.pageOrder) || fileIndex + 1)),
    });
    fileIndex++;
  }

  const submissionId = `sub_${generateRandomHex(12)}`; // 28 chars >= 20
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const safeStudentNumericId = Number.isFinite(Number(studentData.id))
    ? Math.max(1, Math.round(Number(studentData.id)))
    : 1;

  // 3. Tier 1 & Tier 2: Upload files sequentially to Google Drive with 3x Smart Retry
  //    NEVER store base64 images inside Firestore!
  const imagesMeta: SubmissionImageMeta[] = [];
  let imageUrls: string[] = [];
  let imageFileIds: string[] = [];
  let driveFolderUrl = '';
  const driveEnabled = isDriveStorageConfigured();

  if (uploadedFileBlobs.length > 0) {
    if (!driveEnabled) {
      throw new Error(
        'Kho Google Drive chưa được cấu hình. Vui lòng dùng tính năng tải gói bài làm (.ZIP) để gửi cho giáo viên.'
      );
    }

    const seqRes = await uploadImagesSequentiallyWithRetry(uploadedFileBlobs, {
      examName: examData.title || examData.id,
      examId: examData.id,
      className,
      studentName: studentData.fullName,
      submissionId,
      onProgress,
    });

    imageUrls = seqRes.imageUrls;
    imageFileIds = seqRes.imageFileIds;
    driveFolderUrl = seqRes.driveFolderUrl;

    for (const u of seqRes.uploaded) {
      imagesMeta.push({
        id: `img_${u.index + 1}`,
        questionId: u.scope,
        pageOrder: u.pageOrder,
        mimeType: u.mimeType,
        sizeBytes: u.sizeBytes,
        originalName: u.originalName,
        url: u.directUrl || u.fileUrl,
        driveFileId: u.fileId,
        storageProvider: 'google_drive',
      });
    }
  }

  const gradeLevelVal = normalizeGradeLevel(classData.gradeLevel, 7);
  const studentDocId = `${className}_${safeStudentNumericId}`;

  // 4. Tier 3: Always log a safe backup row to Google Sheets before attempting Firestore write
  onProgress?.(
    Math.max(1, uploadedFileBlobs.length),
    Math.max(1, uploadedFileBlobs.length),
    'Đang ghi nhật ký nộp bài an toàn và lưu hồ sơ...'
  );

  let savedToSheetsFallback = false;
  if (driveEnabled) {
    savedToSheetsFallback = await logFallbackSubmissionToSheets({
      submissionId,
      submittedAt: nowMs,
      examId: examData.id,
      examName: clampStr(examData.title, 380),
      className,
      studentName: clampStr(studentData.fullName, 170),
      imageUrls,
      textAnswers: typedAnswers,
      driveFolderUrl,
    });
  }

  const docPayload = {
    id: submissionId,
    studentDocId,
    studentId: safeStudentNumericId,
    gradeLevel: gradeLevelVal,
    className,
    studentName: clampStr(studentData.fullName, 170),
    examId: examData.id,
    examTitle: clampStr(examData.title, 380),
    status: 'needs_teacher_review' as const,
    progressStep: 5,
    progressMessage: 'Đã nộp bài thành công, đang chờ giáo viên chấm điểm.',
    submittedAt: nowIso,
    durationUsedSec,
    typedAnswers,
    images: imagesMeta,
    imageUrls,
    imageFileIds,
    driveFolderUrl: clampOptStr(driveFolderUrl, 500),
    pdfUrl: null,
    pdfFileId: null,
    storageMode: 'firestore' as const,
    updatedAtIso: nowIso,
    ocrResult: null,
    aiResult: null,
    teacherAdjustedResult: null,
    aiScores: { reading: null, paragraph: null, essay: null, total: null },
    officialScores: { reading: null, paragraph: null, essay: null, total: null },
    confirmedBy: null,
    confirmedAt: null,
    adjustmentReason: null,
    errorMessage: null,
    aiRetryPending: false,
    aiRetryCount: 0,
    nextAiRetryAt: null,
    lastAiRetryAt: null,
    pendingImageCount: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };

  // Validate strict no-base64 & < 200KB guard BEFORE touching Firestore
  assertCleanFirestoreSubmissionPayload(`submissions/${submissionId}`, docPayload);

  // Mirror lightweight submission metadata onto Drive index as well (non-fatal)
  let savedToDriveRepo = false;
  if (driveEnabled) {
    try {
      savedToDriveRepo = await saveSubmissionToDriveViaAppsScript({
        id: submissionId,
        studentDocId,
        studentId: safeStudentNumericId,
        gradeLevel: gradeLevelVal,
        className,
        studentName: clampStr(studentData.fullName, 170),
        examId: examData.id,
        examTitle: clampStr(examData.title, 380),
        status: 'needs_teacher_review',
        progressStep: 5,
        progressMessage: 'Đã nộp bài thành công, đang chờ giáo viên chấm điểm.',
        submittedAt: nowIso,
        durationUsedSec,
        typedAnswers,
        images: imagesMeta,
        ocrResult: null,
        aiResult: null,
        teacherAdjustedResult: null,
        aiScores: { reading: null, paragraph: null, essay: null, total: null },
        officialScores: { reading: null, paragraph: null, essay: null, total: null },
        confirmedBy: null,
        confirmedAt: null,
        adjustmentReason: null,
        errorMessage: null,
        storageRepo: 'google_drive',
      });
    } catch (driveMetaErr) {
      console.warn('Could not save submission index to Google Drive:', driveMetaErr);
    }
  }

  let savedToFirestore = false;
  try {
    await setDoc(doc(db, 'submissions', submissionId), docPayload);
    savedToFirestore = true;
  } catch (err) {
    const backupExists = savedToSheetsFallback || savedToDriveRepo;
    if (!backupExists) {
      handleFirestoreError(err, OperationType.CREATE, `submissions/${submissionId}`);
    }
    console.warn('Firestore write failed/quota exceeded; preserved via Google Sheets/Drive fallback:', err);
  }

  // Update deterministic cross-device lookup index when Firestore write succeeded
  const lookupId = makeSubmissionLookupId(className, safeStudentNumericId, examData.id);
  if (savedToFirestore && lookupId.length <= 128) {
    try {
      const lookupRef = doc(db, 'submissionLookups', lookupId);
      const existingLookup = await getDoc(lookupRef);
      if (!existingLookup.exists()) {
        await setDoc(lookupRef, {
          submissionId,
          className,
          studentId: safeStudentNumericId,
          studentName: clampStr(studentData.fullName, 170),
          examId: examData.id,
          examTitle: clampStr(examData.title, 380),
          status: 'needs_teacher_review',
          officialTotal: null,
          submittedAt: nowIso,
          confirmedAt: null,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        const prevLookup = existingLookup.data() as FirestoreSubmissionLookupDoc;
        if (prevLookup.status !== 'confirmed') {
          await updateDoc(lookupRef, {
            submissionId,
            studentName: clampStr(studentData.fullName, 170),
            examTitle: clampStr(examData.title, 380),
            status: 'needs_teacher_review',
            officialTotal: null,
            submittedAt: nowIso,
            confirmedAt: null,
            updatedAt: serverTimestamp(),
          });
        }
      }
    } catch (lookupErr) {
      console.warn('Could not update submissionLookups on submit:', lookupErr);
    }
  }

  invalidateAdminSubmissionsCache();

  if (!savedToFirestore) {
    return {
      submissionId,
      accessToken: submissionId,
      storageMode: 'sheets_fallback',
      driveFolderUrl,
      imageUrls,
      message: 'Nộp bài thành công! Bài của em đã được lưu an toàn trên hệ thống dự phòng của giáo viên.',
    };
  }

  return {
    submissionId,
    accessToken: submissionId,
    storageMode: 'firestore',
    driveFolderUrl,
    imageUrls,
    message: 'Nộp bài thành công! Bài làm của em đã được chuyển đến giáo viên chấm điểm.',
  };
}

export async function submitStudentExamFirestore(
  formData: FormData
): Promise<{ submissionId: string; accessToken: string }> {
  const res = await submitStudentSubmissionResilientFirestore({ formData });
  return { submissionId: res.submissionId, accessToken: res.accessToken };
}

export async function getPublicSubmissionFirestore(
  submissionId: string
): Promise<{ submission: SubmissionDetail }> {
  const [fsResult, driveResult] = await Promise.allSettled([
    getDoc(doc(db, 'submissions', submissionId)),
    isDriveStorageConfigured()
      ? getSubmissionFromDriveViaAppsScript(submissionId)
      : Promise.resolve(null),
  ]);

  let fsDoc: FirestoreSubmissionDoc | null = null;
  if (fsResult.status === 'fulfilled' && fsResult.value.exists()) {
    fsDoc = fsResult.value.data() as FirestoreSubmissionDoc;
  } else if (fsResult.status === 'rejected' && !isDriveStorageConfigured()) {
    handleFirestoreError(fsResult.reason, OperationType.GET, `submissions/${submissionId}`);
  }

  const driveDoc = driveResult.status === 'fulfilled' ? driveResult.value : null;

  if (!fsDoc && !driveDoc) {
    throw new Error('Không tìm thấy bài nộp này.');
  }

  if (!driveDoc && fsDoc) {
    return {
      submission: mapSubmissionDetail({
        ...fsDoc,
        images: mergeSubmissionImages(
          fsDoc.images,
          undefined,
          fsDoc.imageUrls,
          fsDoc.imageFileIds
        ),
      }),
    };
  }

  const base = fsDoc || ({} as FirestoreSubmissionDoc);
  const dr = driveDoc!;
  const driveIsConfirmed = dr.status === 'confirmed';
  const fsIsConfirmed = base.status === 'confirmed';
  const driveNewer =
    !fsDoc ||
    (driveIsConfirmed && !fsIsConfirmed) ||
    Boolean(dr.confirmedAt && (!base.confirmedAt || dr.confirmedAt > base.confirmedAt)) ||
    Boolean(dr.updatedAtIso && !base.confirmedAt && dr.status === 'confirmed');

  const fsHasTyped = Boolean(
    base.typedAnswers && Object.values(base.typedAnswers).some((v) => String(v || '').trim().length > 0)
  );
  const driveHasTyped = Boolean(
    dr.typedAnswers && Object.values(dr.typedAnswers).some((v) => String(v || '').trim().length > 0)
  );

  const primaryScores = driveNewer
    ? (dr.officialScores?.total !== null && dr.officialScores?.total !== undefined
        ? dr.officialScores
        : base.officialScores)
    : (base.officialScores?.total !== null && base.officialScores?.total !== undefined
        ? base.officialScores
        : dr.officialScores);

  const primaryAiScores = driveNewer
    ? (dr.aiScores?.total !== null && dr.aiScores?.total !== undefined ? dr.aiScores : base.aiScores)
    : (base.aiScores?.total !== null && base.aiScores?.total !== undefined ? base.aiScores : dr.aiScores);

  const merged: FirestoreSubmissionDoc = {
    ...base,
    id: dr.id || base.id,
    studentDocId: dr.studentDocId || base.studentDocId || '',
    studentId: dr.studentId || base.studentId,
    gradeLevel: dr.gradeLevel || base.gradeLevel,
    className: dr.className || base.className,
    studentName: dr.studentName || base.studentName,
    examId: dr.examId || base.examId,
    examTitle: dr.examTitle || base.examTitle,
    status: driveNewer ? dr.status : base.status,
    progressStep: driveNewer ? (dr.progressStep ?? 5) : (base.progressStep ?? 5),
    progressMessage: driveNewer
      ? (dr.progressMessage || base.progressMessage || 'Hoàn thành.')
      : (base.progressMessage || dr.progressMessage || 'Hoàn thành.'),
    submittedAt: base.submittedAt || dr.submittedAt,
    durationUsedSec: base.durationUsedSec ?? dr.durationUsedSec,
    typedAnswers: driveNewer
      ? (driveHasTyped ? dr.typedAnswers : base.typedAnswers)
      : (fsHasTyped ? base.typedAnswers : dr.typedAnswers),
    images: mergeSubmissionImages(
      base.images,
      dr.images,
      base.imageUrls,
      base.imageFileIds
    ),
    ocrResult: driveNewer
      ? (dr.ocrResult ?? base.ocrResult ?? null)
      : (base.ocrResult ?? dr.ocrResult ?? null),
    aiResult: driveNewer
      ? (dr.aiResult ?? base.aiResult ?? null)
      : (base.aiResult ?? dr.aiResult ?? null),
    teacherAdjustedResult: driveNewer
      ? (dr.teacherAdjustedResult ?? base.teacherAdjustedResult ?? null)
      : (base.teacherAdjustedResult ?? dr.teacherAdjustedResult ?? null),
    aiScores: sanitizeScoreSummary(primaryAiScores),
    officialScores: sanitizeScoreSummary(primaryScores),
    confirmedBy: driveNewer
      ? (dr.confirmedBy ?? base.confirmedBy ?? null)
      : (base.confirmedBy ?? dr.confirmedBy ?? null),
    confirmedAt: driveNewer
      ? (dr.confirmedAt ?? base.confirmedAt ?? null)
      : (base.confirmedAt ?? dr.confirmedAt ?? null),
    adjustmentReason: driveNewer
      ? (dr.adjustmentReason ?? base.adjustmentReason ?? null)
      : (base.adjustmentReason ?? dr.adjustmentReason ?? null),
    errorMessage: driveNewer
      ? (dr.errorMessage ?? base.errorMessage ?? null)
      : (base.errorMessage ?? dr.errorMessage ?? null),
    gradingPdf: base.gradingPdf ?? dr.gradingPdf ?? null,
    pdfUrl: base.pdfUrl || dr.gradingPdf?.viewUrl || dr.gradingPdf?.url || null,
    pdfFileId: base.pdfFileId || dr.gradingPdf?.fileId || null,
  };

  return { submission: mapSubmissionDetail(merged) };
}

export async function lookupStudentSubmissionFirestore(params: {
  className: string;
  studentId?: number;
  studentName?: string;
  examId: string;
}): Promise<{
  found: boolean;
  status: SubmissionStatus | null;
  officialTotal: number | null;
  confirmedAt: string | null;
  receipt: StudentReceiptRecord | null;
}> {
  const cleanClass = normalizeClassCode(params.className);
  const safeStudentId = Math.max(0, Math.round(Number(params.studentId) || 0));
  const cleanStudentName = String(params.studentName || '').trim();
  const cleanExamId = String(params.examId || '').trim();
  if (!cleanClass || (safeStudentId < 1 && !cleanStudentName) || !cleanExamId) {
    return { found: false, status: null, officialTotal: null, confirmedAt: null, receipt: null };
  }

  const lookupId =
    safeStudentId >= 1 ? makeSubmissionLookupId(cleanClass, safeStudentId, cleanExamId) : '';

  const drivePromise =
    isDriveStorageConfigured() && safeStudentId >= 1
      ? lookupStudentGradeFromDriveViaAppsScript({
          className: cleanClass,
          studentId: safeStudentId,
          examId: cleanExamId,
        })
      : Promise.resolve(null);

  const fsPromise =
    lookupId && /^[a-zA-Z0-9_-]{1,128}$/.test(lookupId)
      ? getDoc(doc(db, 'submissionLookups', lookupId)).catch(() => null)
      : Promise.resolve(null);

  const [fsSnap, initialDriveRec] = await Promise.all([fsPromise, drivePromise]);
  const fsData = fsSnap && fsSnap.exists() ? (fsSnap.data() as FirestoreSubmissionLookupDoc) : null;
  let driveRec = initialDriveRec;

  if (
    isDriveStorageConfigured() &&
    cleanStudentName &&
    (!driveRec || driveRec.status !== 'confirmed') &&
    (!fsData || fsData.status !== 'confirmed')
  ) {
    try {
      const targetName = normalizeVietnameseLookup(cleanStudentName);
      const allDrive = await listSubmissionsFromDriveViaAppsScript();
      const matching = allDrive.filter(
        (r) =>
          normalizeClassCode(r.className || '') === cleanClass &&
          String(r.examId || '') === cleanExamId &&
          normalizeVietnameseLookup(r.studentName || '') === targetName
      );
      if (matching.length > 0) {
        matching.sort((a, b) => {
          const aConf = a.status === 'confirmed' ? 1 : 0;
          const bConf = b.status === 'confirmed' ? 1 : 0;
          if (bConf !== aConf) return bConf - aConf;
          return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
        });
        const bestMatch = matching[0];
        if (!driveRec || (bestMatch.status === 'confirmed' && driveRec.status !== 'confirmed')) {
          driveRec = bestMatch;
        }
      }
    } catch {
      // Non-fatal fallback error
    }
  }

  if (
    driveRec &&
    (!fsData ||
      (driveRec.status === 'confirmed' && fsData.status !== 'confirmed') ||
      (driveRec.confirmedAt && (!fsData.confirmedAt || driveRec.confirmedAt > fsData.confirmedAt)))
  ) {
    return {
      found: true,
      status: driveRec.status,
      officialTotal: driveRec.officialScores?.total ?? null,
      confirmedAt: driveRec.confirmedAt ?? null,
      receipt: {
        submissionId: driveRec.id,
        accessToken: driveRec.id,
        className: driveRec.className,
        studentName: driveRec.studentName,
        examId: driveRec.examId,
        examTitle: driveRec.examTitle,
        submittedAt: driveRec.submittedAt,
      },
    };
  }

  if (fsData) {
    return {
      found: true,
      status: fsData.status,
      officialTotal: fsData.officialTotal ?? null,
      confirmedAt: fsData.confirmedAt ?? null,
      receipt: {
        submissionId: fsData.submissionId,
        accessToken: fsData.submissionId,
        className: fsData.className,
        studentName: fsData.studentName,
        examId: fsData.examId,
        examTitle: fsData.examTitle,
        submittedAt: fsData.submittedAt,
      },
    };
  }

  return { found: false, status: null, officialTotal: null, confirmedAt: null, receipt: null };
}

// ============================================================================
// 2. TEACHER / ADMIN OPERATIONS (Requires Firebase Google Auth)
// ============================================================================

async function fetchAllAdminClasses(forceRefresh = false): Promise<ClassInfo[]> {
  if (!forceRefresh) {
    const cached = getCachedValue<ClassInfo[]>(CACHE_KEYS.ADMIN_CLASSES);
    if (cached) return cached;
  }
  try {
    const snap = await getDocs(query(collection(db, 'classes'), limit(150)));
    const classes = snap.docs
      .map((s) => mapClassDoc(s.data() as FirestoreClassDoc))
      .sort((a, b) => a.gradeLevel - b.gradeLevel || a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    setCachedValue(CACHE_KEYS.ADMIN_CLASSES, classes, CACHE_TTLS_MS.CLASSES);
    return classes;
  } catch (err) {
    const stale = getStaleCachedValue<ClassInfo[]>(CACHE_KEYS.ADMIN_CLASSES);
    if (stale) return stale;
    handleFirestoreError(err, OperationType.LIST, 'classes');
  }
}

async function fetchAllAdminExams(forceRefresh = false): Promise<TeacherExam[]> {
  if (!forceRefresh) {
    const cached = getCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS);
    if (cached) return cached;
  }
  let examDocs: FirestoreExamDoc[] = [];
  const rubricMap = new Map<string, FirestoreRubricDoc>();

  try {
    const [examSnap, rubricSnap] = await Promise.all([
      getDocs(query(collection(db, 'exams'), limit(200))),
      getDocs(query(collection(db, 'examRubrics'), limit(200))),
    ]);
    examDocs = examSnap.docs.map((s) => s.data() as FirestoreExamDoc);
    for (const r of rubricSnap.docs) {
      const data = r.data() as FirestoreRubricDoc;
      rubricMap.set(data.examId || r.id, data);
      setCachedValue(`${CACHE_KEYS.RUBRIC_PREFIX}${data.examId || r.id}`, data.rubricText || '', CACHE_TTLS_MS.RUBRICS);
    }
  } catch (err) {
    const stale = getStaleCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS);
    if (stale) return stale;
    handleFirestoreError(err, OperationType.LIST, 'exams');
  }

  const exams = examDocs
    .sort((a, b) => a.gradeLevel - b.gradeLevel || a.examNumber - b.examNumber)
    .map((e) => {
      const rub = rubricMap.get(e.id);
      const item: TeacherExam = {
        ...mapPublicExamDoc(e),
        rubricText: rub?.rubricText || '',
        sourceFilename: e.sourceFilename || '',
        updatedAt: timestampToIso(e.updatedAt),
      };
      setCachedValue(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${e.id}`, item, CACHE_TTLS_MS.EXAMS);
      return item;
    });
  setCachedValue(CACHE_KEYS.ADMIN_EXAMS, exams, CACHE_TTLS_MS.EXAMS);
  return exams;
}

type MergedAdminSubmission = FirestoreSubmissionDoc & {
  storageRepo?: 'google_drive' | 'firestore' | 'mixed' | 'none';
};

async function fetchAllAdminSubmissions(forceRefresh = false): Promise<MergedAdminSubmission[]> {
  if (!forceRefresh && adminSubmissionsMemCache && adminSubmissionsMemCache.expiresAt > Date.now()) {
    return adminSubmissionsMemCache.rows;
  }

  const [fsResult, driveResult] = await Promise.allSettled([
    getDocs(query(collection(db, 'submissions'), limit(1500))),
    isDriveStorageConfigured() ? listSubmissionsFromDriveViaAppsScript() : Promise.resolve([]),
  ]);

  const mergedMap = new Map<string, MergedAdminSubmission>();

  if (fsResult.status === 'fulfilled') {
    for (const snapDoc of fsResult.value.docs) {
      const d = snapDoc.data() as FirestoreSubmissionDoc;
      mergedMap.set(d.id, {
        ...d,
        storageRepo: resolveSubmissionStorageRepo(d.images, d.pendingImageCount),
      });
    }
  }

  if (driveResult.status === 'fulfilled') {
    for (const dr of driveResult.value) {
      const existing = mergedMap.get(dr.id);
      if (!existing) {
        mergedMap.set(dr.id, {
          id: dr.id,
          studentDocId: dr.studentDocId || '',
          studentId: Number(dr.studentId) || 1,
          gradeLevel: Number(dr.gradeLevel) || 7,
          className: dr.className,
          studentName: dr.studentName,
          examId: dr.examId,
          examTitle: dr.examTitle,
          status: dr.status,
          progressStep: dr.progressStep ?? 5,
          progressMessage: dr.progressMessage || 'Đã nộp trên Google Drive.',
          submittedAt: dr.submittedAt,
          durationUsedSec: Number(dr.durationUsedSec) || 0,
          typedAnswers: sanitizeTypedAnswers(dr.typedAnswers || {}),
          images: Array.isArray(dr.images) ? dr.images : [],
          ocrResult: dr.ocrResult ?? null,
          aiResult: dr.aiResult ?? null,
          teacherAdjustedResult: dr.teacherAdjustedResult ?? null,
          aiScores: sanitizeScoreSummary(dr.aiScores),
          officialScores: sanitizeScoreSummary(dr.officialScores),
          confirmedBy: dr.confirmedBy ?? null,
          confirmedAt: dr.confirmedAt ?? null,
          adjustmentReason: dr.adjustmentReason ?? null,
          errorMessage: dr.errorMessage ?? null,
          pendingImageCount: 0,
          storageRepo: 'google_drive',
        });
      } else {
        // Merge Kho 1 (Firestore) + Kho 2 (Google Drive): prefer confirmed / newer grades from either side!
        const driveIsConfirmed = dr.status === 'confirmed';
        const fsIsConfirmed = existing.status === 'confirmed';
        const driveNewer =
          (driveIsConfirmed && !fsIsConfirmed) ||
          Boolean(dr.confirmedAt && (!existing.confirmedAt || dr.confirmedAt > existing.confirmedAt));

        const mergedImages = mergeSubmissionImages(
          existing.images,
          dr.images,
          existing.imageUrls,
          existing.imageFileIds
        );

        mergedMap.set(dr.id, {
          ...existing,
          images: mergedImages,
          typedAnswers:
            existing.typedAnswers && Object.values(existing.typedAnswers).some((v) => Boolean(v?.trim()))
              ? existing.typedAnswers
              : sanitizeTypedAnswers(dr.typedAnswers || {}),
          status: driveNewer ? dr.status : existing.status,
          officialScores: driveNewer
            ? sanitizeScoreSummary(dr.officialScores)
            : existing.officialScores,
          teacherAdjustedResult: driveNewer
            ? dr.teacherAdjustedResult ?? existing.teacherAdjustedResult
            : existing.teacherAdjustedResult,
          confirmedBy: driveNewer ? dr.confirmedBy ?? existing.confirmedBy : existing.confirmedBy,
          confirmedAt: driveNewer ? dr.confirmedAt ?? existing.confirmedAt : existing.confirmedAt,
          adjustmentReason: driveNewer
            ? dr.adjustmentReason ?? existing.adjustmentReason
            : existing.adjustmentReason,
          storageRepo: resolveSubmissionStorageRepo(
            mergedImages,
            existing.pendingImageCount,
            'google_drive'
          ),
        });
      }
    }
  }

  if (fsResult.status === 'rejected' && driveResult.status === 'rejected') {
    handleFirestoreError(fsResult.reason, OperationType.LIST, 'submissions');
  }

  const sorted = Array.from(mergedMap.values()).sort((a, b) =>
    (b.submittedAt || '').localeCompare(a.submittedAt || '')
  );
  adminSubmissionsMemCache = {
    expiresAt: Date.now() + ADMIN_SUBMISSIONS_CACHE_TTL_MS,
    rows: sorted,
  };
  return sorted;
}

async function buildIntegrityReportFirestore(): Promise<IntegrityReport> {
  const [settings, classes, exams] = await Promise.all([
    getSettingsDoc(),
    fetchAllAdminClasses(),
    fetchAllAdminExams(),
  ]);

  const validExamsCount = exams.filter((e) => e.isValid).length;
  const rubricsExtracted = exams.filter((e) => e.hasRubric || e.rubricText.trim().length > 0).length;
  const c7A5 = classes.find((c) => c.name === '7A5');
  const c7A6 = classes.find((c) => c.name === '7A6');
  const totalStudents = classes.reduce((sum, c) => sum + c.studentCount, 0);

  const issues: IntegrityIssue[] = [];
  if (validExamsCount === 0) {
    issues.push({
      severity: 'error',
      code: 'NO_VALID_EXAMS',
      message: 'Chưa có đề ôn luyện nào hợp lệ trong Firebase Firestore. Vui lòng tải tệp Word đề hoặc thêm đề thủ công.',
    });
  }
  if (totalStudents === 0) {
    issues.push({
      severity: 'error',
      code: 'NO_STUDENTS',
      message: 'Chưa có danh sách học sinh trong các lớp. Vui lòng tải tệp Excel danh sách lớp.',
    });
  }
  if (validExamsCount > 0 && rubricsExtracted < validExamsCount) {
    issues.push({
      severity: 'warning',
      code: 'MISSING_SOME_RUBRICS',
      message: `Có ${validExamsCount - rubricsExtracted} đề chưa có hướng dẫn chấm kèm theo.`,
    });
  }
  for (const w of settings.importWarnings || []) {
    issues.push({ severity: 'warning', code: 'IMPORT_WARNING', message: w });
  }

  const isReadyForActivation = validExamsCount > 0 && totalStudents > 0;

  return {
    examsExtracted: exams.length,
    validExamsCount,
    rubricsExtracted,
    declaredExamCountInTitle: settings.declaredExamCountInTitle ?? null,
    students7A5: c7A5?.studentCount || 0,
    students7A6: c7A6?.studentCount || 0,
    classes,
    wordFilename: settings.wordFilename || null,
    excel7A5Filename: c7A5?.sourceFilename || null,
    excel7A6Filename: c7A6?.sourceFilename || null,
    isReadyForActivation,
    isConfirmedActive: Boolean(settings.isActive),
    confirmedAt: settings.confirmedAt || null,
    confirmedBy: settings.confirmedBy || null,
    issues,
  };
}

export async function getTeacherDashboardFirestore() {
  const [integrity, submissions] = await Promise.all([
    buildIntegrityReportFirestore(),
    fetchAllAdminSubmissions(),
  ]);

  void syncMissingSubmissionLookups(submissions);

  const totalStudents = integrity.classes.reduce((sum, c) => sum + c.studentCount, 0);
  const confirmedCount = submissions.filter((s) => s.status === 'confirmed').length;
  const ungradedList = submissions.filter((s) => s.status !== 'confirmed');
  const awaitingConfirmationCount = ungradedList.length;
  const aiGradedCount = submissions.filter(
    (s) => s.aiScores?.total !== null && s.aiScores?.total !== undefined
  ).length;

  return {
    integrity,
    kpis: {
      students7A5: integrity.students7A5,
      students7A6: integrity.students7A6,
      totalStudents,
      totalSubmissions: submissions.length,
      gradingCount: 0,
      aiGradedCount,
      awaitingConfirmationCount,
      confirmedCount,
      ungradedCount: ungradedList.length,
    },
    congestedSubmissions: [],
    ungradedSubmissions: ungradedList.map((s) => {
      const activeRes = s.teacherAdjustedResult || s.aiResult;
      const alertInfo = extractIntegrityAlert({
        ocrWarnings: [
          ...(s.ocrResult?.warnings || []),
          ...(activeRes?.ocr?.warnings || []),
        ],
        mistakes: activeRes?.summary?.mistakes,
        questionImprovements: activeRes?.questions?.map((q) => q.improvements),
      });
      return {
        id: s.id,
        student_name: s.studentName,
        class_name: s.className,
        exam_id: s.examId,
        exam_title: s.examTitle,
        status: s.status,
        ai_score_total: s.aiScores?.total ?? null,
        official_score_total: s.officialScores?.total ?? null,
        submitted_at: s.submittedAt,
        confirmed_at: s.confirmedAt ?? null,
        pending_image_count: Number(s.pendingImageCount) || 0,
        storage_repo: s.storageRepo || resolveSubmissionStorageRepo(s.images, s.pendingImageCount),
        error_message: s.errorMessage ?? null,
        has_ai_alert: alertInfo.hasAlert,
        integrity_alert_label: alertInfo.hasAlert ? alertInfo.shortLabel : null,
      };
    }),
    recentSubmissions: submissions.slice(0, 20).map((s) => {
      const activeRes = s.teacherAdjustedResult || s.aiResult;
      const alertInfo = extractIntegrityAlert({
        ocrWarnings: [
          ...(s.ocrResult?.warnings || []),
          ...(activeRes?.ocr?.warnings || []),
        ],
        mistakes: activeRes?.summary?.mistakes,
        questionImprovements: activeRes?.questions?.map((q) => q.improvements),
      });
      return {
        id: s.id,
        student_name: s.studentName,
        class_name: s.className,
        exam_id: s.examId,
        exam_title: s.examTitle,
        status: s.status,
        ai_score_total: s.aiScores?.total ?? null,
        official_score_total: s.officialScores?.total ?? null,
        submitted_at: s.submittedAt,
        confirmed_at: s.confirmedAt ?? null,
        ai_retry_pending: false,
        ai_retry_count: 0,
        next_ai_retry_at: null,
        pending_image_count: Number(s.pendingImageCount) || 0,
        storage_repo: s.storageRepo || resolveSubmissionStorageRepo(s.images, s.pendingImageCount),
        error_message: s.errorMessage ?? null,
        has_ai_alert: alertInfo.hasAlert,
        integrity_alert_label: alertInfo.hasAlert ? alertInfo.shortLabel : null,
      };
    }),
  };
}

export async function listTeacherExamsFirestore(): Promise<{ exams: TeacherExam[] }> {
  const exams = await fetchAllAdminExams();
  return { exams };
}

export async function createClassFirestore(
  rawName: string,
  rawGradeLevel?: number
): Promise<{ classes: ClassInfo[] }> {
  const name = normalizeClassCode(rawName);
  if (name.length < 2) {
    throw new Error('Tên lớp phải gồm ít nhất 2 ký tự (ví dụ: 6A1, 7A5, 8A2, 9A1).');
  }
  const gradeLevel = normalizeGradeLevel(rawGradeLevel, inferGradeLevelFromClassName(name));
  const existingClasses = await fetchAllAdminClasses();
  const already = existingClasses.find((c) => c.name === name);

  try {
    if (already) {
      await updateDoc(doc(db, 'classes', name), {
        gradeLevel,
        updatedAt: serverTimestamp(),
      });
    } else {
      const nextSort =
        existingClasses.reduce((max, c) => Math.max(max, c.sortOrder || 0), 0) + 1;
      await setDoc(doc(db, 'classes', name), {
        name,
        gradeLevel,
        sortOrder: nextSort,
        sourceFilename: null,
        studentCount: 0,
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `classes/${name}`);
  }

  invalidateClassAndStudentCaches(name);
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'class_created', 'class', name, {
    gradeLevel,
  });

  const classes = await fetchAllAdminClasses(true);
  return { classes };
}

export async function deleteClassFirestore(className: string): Promise<{ ok: boolean }> {
  const cleanClass = normalizeClassCode(className);
  try {
    const stuSnap = await getDocs(
      query(collection(db, 'students'), where('className', '==', cleanClass), limit(250))
    );
    const batch = writeBatch(db);
    for (const s of stuSnap.docs) {
      batch.delete(s.ref);
    }
    batch.delete(doc(db, 'classes', cleanClass));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `classes/${cleanClass}`);
  }

  invalidateClassAndStudentCaches(cleanClass);
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'class_deleted', 'class', cleanClass);
  return { ok: true };
}

export async function listClassStudentsAdminFirestore(
  className: string
): Promise<{ students: StudentRecord[] }> {
  return getPublicStudentsByClassFirestore(className);
}

export async function importStudentsExcelFirestore(
  className: string,
  formData: FormData
): Promise<{ importedCount: number; warnings: string[] }> {
  const cleanClass = normalizeClassCode(className);
  formData.set('className', cleanClass);

  const parsed = await rawServerJson<{
    students: Array<{ orderIndex: number; fullName: string }>;
    warnings: string[];
    sourceFilename: string;
  }>('/api/ai/parse-students', {
    method: 'POST',
    body: formData,
  });

  const classRef = doc(db, 'classes', cleanClass);
  const classSnap = await getDoc(classRef);
  const gradeLevel = classSnap.exists()
    ? normalizeGradeLevel((classSnap.data() as FirestoreClassDoc).gradeLevel, inferGradeLevelFromClassName(cleanClass))
    : inferGradeLevelFromClassName(cleanClass);

  // Delete old students of this class first in its own batch (so Firestore rules evaluate
  // new student writes as CREATE rather than UPDATE against old immutable fields), then
  // upsert the class document and insert the fresh student list in a second batch.
  try {
    const oldSnap = await getDocs(
      query(collection(db, 'students'), where('className', '==', cleanClass), limit(250))
    );
    if (!oldSnap.empty) {
      const deleteBatch = writeBatch(db);
      for (const oldDoc of oldSnap.docs) {
        deleteBatch.delete(oldDoc.ref);
      }
      await deleteBatch.commit();
    }

    const writeStudentsBatch = writeBatch(db);
    if (classSnap.exists()) {
      writeStudentsBatch.update(classRef, {
        studentCount: Math.min(200, parsed.students.length),
        sourceFilename: clampOptStr(parsed.sourceFilename, 255),
        updatedAt: serverTimestamp(),
      });
    } else {
      writeStudentsBatch.set(classRef, {
        name: cleanClass,
        gradeLevel,
        sortOrder: 10,
        sourceFilename: clampOptStr(parsed.sourceFilename, 255),
        studentCount: Math.min(200, parsed.students.length),
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const batchStamp = Date.now();
    const baseId = Math.floor(batchStamp / 1000) * 1000;
    const limitedStudents = parsed.students.slice(0, 200);
    limitedStudents.forEach((stu, idx) => {
      const orderIdx = Math.max(1, Math.min(200, Number(stu.orderIndex) || idx + 1));
      const numericId = ((baseId + idx + 1) % 900000000) + 1000;
      const stuDocId = `${cleanClass}_${batchStamp}_${idx + 1}`;
      writeStudentsBatch.set(doc(db, 'students', stuDocId), {
        numericId,
        className: cleanClass,
        gradeLevel,
        orderIndex: orderIdx,
        fullName: clampStr(stu.fullName.trim() || `Học sinh ${orderIdx}`, 120),
        isPublic: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    await writeStudentsBatch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `classes/${cleanClass}`);
  }

  invalidateClassAndStudentCaches(cleanClass);
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'students_imported_excel', 'class', cleanClass, {
    importedCount: parsed.students.length,
    filename: parsed.sourceFilename,
  });

  return {
    importedCount: parsed.students.length,
    warnings: parsed.warnings || [],
  };
}

export async function addStudentFirestore(
  className: string,
  body: { fullName: string; orderIndex?: number }
): Promise<{ student: StudentRecord }> {
  const cleanClass = normalizeClassCode(className);
  const fullName = clampStr((body.fullName || '').trim(), 120);
  if (!fullName) throw new Error('Vui lòng nhập họ và tên học sinh.');

  const classSnap = await getDoc(doc(db, 'classes', cleanClass));
  if (!classSnap.exists()) throw new Error(`Lớp ${cleanClass} chưa tồn tại.`);
  const classData = classSnap.data() as FirestoreClassDoc;

  const existing = await getPublicStudentsByClassFirestore(cleanClass, true);
  const orderIndex = Math.max(
    1,
    Math.min(
      200,
      Number(body.orderIndex) ||
        existing.students.reduce((m, s) => Math.max(m, s.orderIndex), 0) + 1
    )
  );
  const numericId = (Math.floor(Date.now() / 10) % 800000000) + 1000;
  const stuDocId = `${cleanClass}_${numericId}`;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'students', stuDocId), {
      numericId,
      className: cleanClass,
      gradeLevel: normalizeGradeLevel(classData.gradeLevel, inferGradeLevelFromClassName(cleanClass)),
      orderIndex,
      fullName,
      isPublic: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'classes', cleanClass), {
      studentCount: Math.min(200, existing.students.length + 1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `students/${stuDocId}`);
  }

  invalidateClassAndStudentCaches(cleanClass);
  return {
    student: {
      id: numericId,
      className: cleanClass,
      orderIndex,
      fullName,
    },
  };
}

export async function updateStudentFirestore(
  studentNumericId: number,
  body: { fullName?: string; orderIndex?: number; className?: string }
): Promise<{ ok: boolean }> {
  try {
    const snap = await getDocs(
      query(collection(db, 'students'), where('numericId', '==', Number(studentNumericId)), limit(1))
    );
    if (snap.empty) throw new Error('Không tìm thấy học sinh.');
    const docSnap = snap.docs[0];
    const current = docSnap.data() as FirestoreStudentDoc;
    await updateDoc(docSnap.ref, {
      fullName: clampStr((body.fullName ?? current.fullName).trim(), 120),
      orderIndex: Math.max(1, Math.min(200, Number(body.orderIndex ?? current.orderIndex) || 1)),
      updatedAt: serverTimestamp(),
    });
    invalidateClassAndStudentCaches(current.className);
    return { ok: true };
  } catch (err) {
    if (err instanceof Error && err.message.includes('Không tìm thấy')) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `students/${studentNumericId}`);
  }
}

export async function deleteStudentFirestore(studentNumericId: number): Promise<{ ok: boolean }> {
  try {
    const snap = await getDocs(
      query(collection(db, 'students'), where('numericId', '==', Number(studentNumericId)), limit(1))
    );
    if (snap.empty) return { ok: true };
    const docSnap = snap.docs[0];
    const current = docSnap.data() as FirestoreStudentDoc;
    const classRef = doc(db, 'classes', current.className);
    const classSnap = await getDoc(classRef);

    const batch = writeBatch(db);
    batch.delete(docSnap.ref);
    if (classSnap.exists()) {
      const cnt = Math.max(0, Number((classSnap.data() as FirestoreClassDoc).studentCount || 1) - 1);
      batch.update(classRef, {
        studentCount: cnt,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
    invalidateClassAndStudentCaches(current.className);
    return { ok: true };
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `students/${studentNumericId}`);
  }
}

export async function importExamsDocxFirestore(formData: FormData): Promise<{
  gradeLevel: number;
  extractedCount: number;
  rubricsCount: number;
  analysisMode: 'ai' | 'fallback';
  aiSummary: string;
  warnings: string[];
}> {
  const gradeLevel = normalizeGradeLevel(formData.get('gradeLevel'), 7);

  const parsed = await rawServerJson<{
    exams: Array<{
      id: string;
      gradeLevel: number;
      examNumber: number;
      title: string;
      fullText: string;
      readingPassage: string;
      questions: ExamQuestion[];
      isValid: boolean;
      hasRubric: boolean;
      rubricText: string;
      encryptedRubric: string;
      sourceFilename: string;
    }>;
    declaredExamCountInTitle: number | null;
    warnings: string[];
    wordFilename: string;
    analysisMode?: 'ai' | 'fallback';
    aiSummary?: string;
  }>('/api/ai/parse-exams', {
    method: 'POST',
    body: formData,
  });

  // Save each exam + its isolated teacher-only rubric atomically in Firestore
  let rubricsCount = 0;
  try {
    const batch = writeBatch(db);
    for (const exam of parsed.exams) {
      const examRef = doc(db, 'exams', exam.id);
      const existingExam = await getDoc(examRef);
      const rubricRef = doc(db, 'examRubrics', exam.id);
      const existingRubric = await getDoc(rubricRef);

      const safeQuestions = sanitizeQuestions(exam.questions);
      const cleanRubric = clampStr(exam.rubricText || '', 60000);
      if (cleanRubric.trim().length > 0) rubricsCount++;

      const examPayload = {
        id: exam.id,
        gradeLevel,
        examNumber: Math.max(1, Math.min(50, Number(exam.examNumber) || 1)),
        title: clampStr(exam.title || `Đề ôn luyện số ${exam.examNumber}`, 300),
        fullText: clampStr(exam.fullText || '', 50000),
        readingPassage: clampStr(exam.readingPassage || '', 35000),
        questions: safeQuestions,
        isValid: Boolean(exam.isValid),
        hasRubric: cleanRubric.trim().length > 0,
        encryptedRubric: clampStr(exam.encryptedRubric || '', 90000),
        sourceFilename: clampStr(exam.sourceFilename || parsed.wordFilename, 255),
        isPublished: true,
        updatedAt: serverTimestamp(),
      };

      if (existingExam.exists()) {
        batch.update(examRef, {
          gradeLevel: examPayload.gradeLevel,
          examNumber: examPayload.examNumber,
          title: examPayload.title,
          fullText: examPayload.fullText,
          readingPassage: examPayload.readingPassage,
          questions: examPayload.questions,
          isValid: examPayload.isValid,
          hasRubric: examPayload.hasRubric,
          encryptedRubric: examPayload.encryptedRubric,
          sourceFilename: examPayload.sourceFilename,
          isPublished: examPayload.isPublished,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(examRef, {
          ...examPayload,
          createdAt: serverTimestamp(),
        });
      }

      if (existingRubric.exists()) {
        batch.update(rubricRef, {
          gradeLevel,
          examNumber: examPayload.examNumber,
          rubricText: cleanRubric,
          sourceFilename: examPayload.sourceFilename,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(rubricRef, {
          examId: exam.id,
          gradeLevel,
          examNumber: examPayload.examNumber,
          rubricText: cleanRubric,
          sourceFilename: examPayload.sourceFilename,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'exams');
  }

  invalidateExamCache();
  await upsertSettingsDoc({
    wordFilename: parsed.wordFilename,
    declaredExamCountInTitle: parsed.declaredExamCountInTitle,
    importWarnings: parsed.warnings || [],
  });

  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'exams_imported_docx', 'grade', String(gradeLevel), {
    extractedCount: parsed.exams.length,
    rubricsCount,
    wordFilename: parsed.wordFilename,
  });

  return {
    gradeLevel,
    extractedCount: parsed.exams.length,
    rubricsCount,
    analysisMode: parsed.analysisMode || 'ai',
    aiSummary:
      parsed.aiSummary ||
      `Đã lưu ${parsed.exams.length} đề và ${rubricsCount} hướng dẫn chấm của Khối ${gradeLevel} lên Firebase Firestore.`,
    warnings: parsed.warnings || [],
  };
}

export async function saveManualExamFirestore(body: {
  id?: string | null;
  examId?: string | null;
  gradeLevel?: number;
  examNumber: number;
  title: string;
  readingPassage?: string;
  fullText?: string;
  questions?: ExamQuestion[];
  rubricText?: string;
}): Promise<{ examId: string }> {
  const gradeLevel = normalizeGradeLevel(body.gradeLevel, 7);
  const examNumber = Math.max(1, Math.min(50, Number(body.examNumber) || 1));
  const numStr = String(examNumber).padStart(2, '0');
  const providedId = body.examId || body.id || '';
  const examId =
    providedId && /^[a-zA-Z0-9_-]{2,64}$/.test(providedId)
      ? providedId
      : gradeLevel === 7
        ? `de-${numStr}`
        : `k${gradeLevel}-de-${numStr}`;

  const rubricText = clampStr((body.rubricText || '').trim(), 60000);
  const { encryptedRubric } = await rawServerJson<{ encryptedRubric: string }>(
    '/api/ai/encrypt-rubric',
    {
      method: 'POST',
      body: JSON.stringify({ rubricText }),
    }
  );

  const safeQuestions = sanitizeQuestions(body.questions);
  const readingPassage = clampStr(body.readingPassage || '', 35000);
  const fullText = clampStr(
    body.fullText ||
      [
        body.title,
        readingPassage ? `PHẦN I. ĐỌC HIỂU\n${readingPassage}` : '',
        safeQuestions.map((q) => `${q.label}: ${q.promptText}`).join('\n'),
      ]
        .filter(Boolean)
        .join('\n\n'),
    50000
  );

  const examRef = doc(db, 'exams', examId);
  const rubricRef = doc(db, 'examRubrics', examId);

  try {
    const [existingExam, existingRubric] = await Promise.all([
      getDoc(examRef),
      getDoc(rubricRef),
    ]);
    const batch = writeBatch(db);

    const commonExam = {
      gradeLevel,
      examNumber,
      title: clampStr((body.title || `Đề ôn luyện số ${examNumber}`).trim(), 300),
      fullText,
      readingPassage,
      questions: safeQuestions,
      isValid: true,
      hasRubric: rubricText.length > 0,
      encryptedRubric: clampStr(encryptedRubric || '', 90000),
      sourceFilename: 'nhap-thu-cong',
      isPublished: true,
      updatedAt: serverTimestamp(),
    };

    if (existingExam.exists()) {
      batch.update(examRef, commonExam);
    } else {
      batch.set(examRef, {
        id: examId,
        ...commonExam,
        createdAt: serverTimestamp(),
      });
    }

    if (existingRubric.exists()) {
      batch.update(rubricRef, {
        gradeLevel,
        examNumber,
        rubricText,
        sourceFilename: 'nhap-thu-cong',
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(rubricRef, {
        examId,
        gradeLevel,
        examNumber,
        rubricText,
        sourceFilename: 'nhap-thu-cong',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `exams/${examId}`);
  }

  invalidateExamCache(examId);
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'exam_saved_manual', 'exam', examId, {
    gradeLevel,
    examNumber,
  });

  return { examId };
}

export async function deleteExamFirestore(examId: string): Promise<{ ok: boolean }> {
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, 'exams', examId));
    batch.delete(doc(db, 'examRubrics', examId));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `exams/${examId}`);
  }
  invalidateExamCache(examId);
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'exam_deleted', 'exam', examId);
  return { ok: true };
}

export async function confirmIntegrityFirestore(
  active = true
): Promise<{ integrity: IntegrityReport }> {
  const report = await buildIntegrityReportFirestore();
  if (active && !report.isReadyForActivation) {
    throw new Error('Cần có ít nhất 1 đề ôn luyện hợp lệ và 1 lớp có học sinh trước khi mở hệ thống.');
  }

  const nowIso = new Date().toISOString();
  await upsertSettingsDoc({
    isActive: Boolean(active),
    confirmedAt: active ? nowIso : null,
    confirmedBy: active ? getCurrentTeacherLabel() : null,
  });

  await writeAuditLog(
    'teacher',
    getCurrentTeacherLabel(),
    active ? 'system_activated' : 'system_paused'
  );
  return { integrity: await buildIntegrityReportFirestore() };
}

export async function listSubmissionsAdminFirestore(params: URLSearchParams) {
  const all = await fetchAllAdminSubmissions();
  const className = params.get('className') || '';
  const examId = params.get('examId') || '';
  const status = params.get('status') || '';
  const search = (params.get('search') || '').trim().toLowerCase();
  const date = params.get('date') || '';

  const filtered = all.filter((s) => {
    if (className && s.className !== className) return false;
    if (examId && s.examId !== examId) return false;
    if (status === 'ungraded') {
      if (s.status === 'confirmed') return false;
    } else if (status === 'congested') {
      if (!s.aiRetryPending) return false;
    } else if (status && s.status !== status) {
      return false;
    }
    if (date && !(s.submittedAt || '').startsWith(date)) return false;
    if (search) {
      const hay = `${s.studentName} ${s.className} ${s.examTitle}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  return {
    submissions: filtered.map((s) => {
      const activeRes = s.teacherAdjustedResult || s.aiResult;
      const alertInfo = extractIntegrityAlert({
        ocrWarnings: [
          ...(s.ocrResult?.warnings || []),
          ...(activeRes?.ocr?.warnings || []),
        ],
        mistakes: activeRes?.summary?.mistakes,
        questionImprovements: activeRes?.questions?.map((q) => q.improvements),
      });
      const mergedImages = mergeSubmissionImages(
        s.images,
        undefined,
        s.imageUrls,
        s.imageFileIds
      );
      const pendingImgCount = Number(s.pendingImageCount) || 0;
      const missingImgCount = mergedImages.filter(
        (img) => !img.url && !img.driveFileId && !extractDriveFileIdFromUrl(img.url)
      ).length;
      const hasEmptyFrames = mergedImages.length > 0 && missingImgCount > 0 && pendingImgCount === 0;
      return {
        id: s.id,
        student_name: s.studentName,
        class_name: s.className,
        exam_id: s.examId,
        exam_title: s.examTitle,
        status: s.status,
        ai_score_total: s.aiScores?.total ?? null,
        official_score_total: s.officialScores?.total ?? null,
        submitted_at: s.submittedAt,
        confirmed_at: s.confirmedAt ?? null,
        ai_retry_pending: Boolean(s.aiRetryPending),
        ai_retry_count: Number(s.aiRetryCount) || 0,
        next_ai_retry_at: s.nextAiRetryAt ?? null,
        last_ai_retry_at: s.lastAiRetryAt ?? null,
        pending_image_count: pendingImgCount,
        image_slot_count: mergedImages.length,
        missing_image_count: missingImgCount,
        has_empty_image_frames: hasEmptyFrames,
        storage_repo: s.storageRepo || resolveSubmissionStorageRepo(s.images, s.pendingImageCount),
        error_message: s.errorMessage ?? null,
        has_ai_alert: alertInfo.hasAlert,
        integrity_alert_label: alertInfo.hasAlert ? alertInfo.shortLabel : null,
      };
    }),
  };
}

function driveRecordToFirestoreSubmissionDoc(dr: DriveSubmissionRecord): FirestoreSubmissionDoc {
  const images = Array.isArray(dr.images) ? dr.images : [];
  return {
    id: dr.id,
    studentDocId: dr.studentDocId || `${dr.className}_${Number(dr.studentId) || 1}`,
    studentId: Number(dr.studentId) || 1,
    gradeLevel: normalizeGradeLevel(dr.gradeLevel, inferGradeLevelFromClassName(dr.className)),
    className: dr.className,
    studentName: dr.studentName,
    examId: dr.examId,
    examTitle: dr.examTitle,
    status: dr.status,
    progressStep: dr.progressStep ?? 5,
    progressMessage: dr.progressMessage || 'Đã lưu trên Google Drive.',
    submittedAt: dr.submittedAt,
    durationUsedSec: Number(dr.durationUsedSec) || 0,
    typedAnswers: sanitizeTypedAnswers(dr.typedAnswers || {}),
    images,
    imageUrls: images.map((img) => img.url).filter(Boolean),
    imageFileIds: images.map((img) => img.driveFileId || extractDriveFileIdFromUrl(img.url) || '').filter(Boolean),
    pdfUrl: dr.gradingPdf?.viewUrl || dr.gradingPdf?.url || null,
    pdfFileId: dr.gradingPdf?.fileId || null,
    gradingPdf: dr.gradingPdf ?? null,
    ocrResult: dr.ocrResult ?? null,
    aiResult: dr.aiResult ?? null,
    teacherAdjustedResult: dr.teacherAdjustedResult ?? null,
    aiScores: sanitizeScoreSummary(dr.aiScores),
    officialScores: sanitizeScoreSummary(dr.officialScores),
    confirmedBy: dr.confirmedBy ?? null,
    confirmedAt: dr.confirmedAt ?? null,
    adjustmentReason: dr.adjustmentReason ?? null,
    errorMessage: dr.errorMessage ?? null,
    aiRetryPending: false,
    aiRetryCount: 0,
    nextAiRetryAt: null,
    lastAiRetryAt: null,
    pendingImageCount: 0,
  };
}

export async function getSubmissionDetailAdminFirestore(
  submissionId: string
): Promise<{
  submission: SubmissionDetail & { storageRepo?: 'google_drive' | 'firestore' | 'mixed' | 'none' };
  history: GradeHistoryEntry[];
}> {
  const [fsSnapResult, driveDocResult] = await Promise.allSettled([
    getDoc(doc(db, 'submissions', submissionId)),
    isDriveStorageConfigured() ? getSubmissionFromDriveViaAppsScript(submissionId) : Promise.resolve(null),
  ]);

  let fsDoc: FirestoreSubmissionDoc | null = null;
  if (fsSnapResult.status === 'fulfilled' && fsSnapResult.value.exists()) {
    fsDoc = fsSnapResult.value.data() as FirestoreSubmissionDoc;
  }
  const driveDoc = driveDocResult.status === 'fulfilled' ? driveDocResult.value : null;

  if (!fsDoc && !driveDoc) {
    if (fsSnapResult.status === 'rejected') {
      handleFirestoreError(fsSnapResult.reason, OperationType.GET, `submissions/${submissionId}`);
    }
    throw new Error('Không tìm thấy bài làm.');
  }

  let subDoc: FirestoreSubmissionDoc = fsDoc
    ? { ...fsDoc }
    : driveRecordToFirestoreSubmissionDoc(driveDoc!);

  if (driveDoc) {
    const driveIsConfirmed = driveDoc.status === 'confirmed';
    const fsIsConfirmed = fsDoc?.status === 'confirmed';
    const driveNewer =
      !fsDoc ||
      (driveIsConfirmed && !fsIsConfirmed) ||
      Boolean(driveDoc.confirmedAt && (!fsDoc.confirmedAt || driveDoc.confirmedAt > fsDoc.confirmedAt)) ||
      Boolean(driveDoc.updatedAtIso && !fsDoc.confirmedAt && driveDoc.status === 'confirmed');

    if (driveNewer) {
      subDoc = {
        ...subDoc,
        status: driveDoc.status,
        ocrResult: driveDoc.ocrResult ?? subDoc.ocrResult ?? null,
        aiResult: driveDoc.aiResult ?? subDoc.aiResult ?? null,
        teacherAdjustedResult: driveDoc.teacherAdjustedResult ?? subDoc.teacherAdjustedResult ?? null,
        aiScores: driveDoc.aiScores ? sanitizeScoreSummary(driveDoc.aiScores) : subDoc.aiScores,
        officialScores: driveDoc.officialScores
          ? sanitizeScoreSummary(driveDoc.officialScores)
          : subDoc.officialScores,
        confirmedBy: driveDoc.confirmedBy ?? subDoc.confirmedBy ?? null,
        confirmedAt: driveDoc.confirmedAt ?? subDoc.confirmedAt ?? null,
        adjustmentReason: driveDoc.adjustmentReason ?? subDoc.adjustmentReason ?? null,
      };
    }
    subDoc.images = mergeSubmissionImages(
      subDoc.images,
      driveDoc.images,
      subDoc.imageUrls,
      subDoc.imageFileIds
    );
  }

  let teacherPrivateNote = driveDoc?.teacherPrivateNote || '';
  let rubricText =
    getCachedValue<string>(`${CACHE_KEYS.RUBRIC_PREFIX}${subDoc.examId}`) ||
    getStaleCachedValue<string>(`${CACHE_KEYS.RUBRIC_PREFIX}${subDoc.examId}`) ||
    '';
  const cachedExam =
    getCachedValue<TeacherExam | PublicExam>(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${subDoc.examId}`) ||
    getStaleCachedValue<TeacherExam | PublicExam>(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${subDoc.examId}`) ||
    getCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS)?.find((e) => e.id === subDoc.examId) ||
    getStaleCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS)?.find((e) => e.id === subDoc.examId);
  let examFullText = cachedExam?.fullText || '';
  let history: GradeHistoryEntry[] = Array.isArray(driveDoc?.history) ? [...driveDoc.history] : [];
  let hydratedImages: SubmissionImageMeta[] = mergeSubmissionImages(
    subDoc.images,
    driveDoc?.images,
    subDoc.imageUrls,
    subDoc.imageFileIds
  );

  const needPendingImagesRead =
    Boolean(fsDoc) &&
    ((Number(fsDoc?.pendingImageCount) || 0) > 0 ||
      hydratedImages.some((img) => !img.url && !img.driveFileId));

  const [noteRes, rubricRes, examRes, pendingImgRes, histRes] = await Promise.allSettled([
    fsDoc ? getDoc(doc(db, 'submissions', submissionId, 'private', 'teacher')) : Promise.resolve(null),
    rubricText ? Promise.resolve(null) : getDoc(doc(db, 'examRubrics', subDoc.examId)),
    examFullText ? Promise.resolve(null) : getDoc(doc(db, 'exams', subDoc.examId)),
    needPendingImagesRead
      ? getDocs(query(collection(db, 'submissions', submissionId, 'pendingImages'), limit(25)))
      : Promise.resolve(null),
    fsDoc
      ? getDocs(query(collection(db, 'gradeHistory'), where('submissionId', '==', submissionId), limit(50)))
      : Promise.resolve(null),
  ]);

  if (noteRes.status === 'fulfilled' && noteRes.value && noteRes.value.exists()) {
    const fsNote = String(noteRes.value.data()?.teacherPrivateNote || '');
    if (fsNote && (!driveDoc?.teacherPrivateNote || subDoc.status === fsDoc?.status)) {
      teacherPrivateNote = fsNote;
    }
  }
  if (rubricRes.status === 'fulfilled' && rubricRes.value && rubricRes.value.exists()) {
    rubricText = String((rubricRes.value.data() as FirestoreRubricDoc).rubricText || '');
    setCachedValue(`${CACHE_KEYS.RUBRIC_PREFIX}${subDoc.examId}`, rubricText, CACHE_TTLS_MS.RUBRICS);
  }
  if (examRes.status === 'fulfilled' && examRes.value && examRes.value.exists()) {
    const examData = examRes.value.data() as FirestoreExamDoc;
    examFullText = String(examData.fullText || '');
    setCachedValue(
      `${CACHE_KEYS.EXAM_DETAIL_PREFIX}${subDoc.examId}`,
      mapPublicExamDoc(examData),
      CACHE_TTLS_MS.EXAMS
    );
  }

  if (pendingImgRes.status === 'rejected') {
    console.warn('Could not read pendingImages subcollection:', pendingImgRes.reason);
  } else if (pendingImgRes.status === 'fulfilled' && pendingImgRes.value) {
    const pendingImgs = pendingImgRes.value.docs
      .map((d) => d.data() as PendingImageDoc)
      .sort((a, b) => (a.pageOrder || 1) - (b.pageOrder || 1));

    if (pendingImgs.length > 0) {
      const usedPendingIds = new Set<string>();
      hydratedImages = hydratedImages.map((img) => {
        if (img.url) return img;
        const match =
          pendingImgs.find(
            (p) =>
              !usedPendingIds.has(p.id) &&
              p.questionId === img.questionId &&
              p.pageOrder === img.pageOrder
          ) ||
          pendingImgs.find((p) => !usedPendingIds.has(p.id) && p.questionId === img.questionId);
        if (!match) return img;
        usedPendingIds.add(match.id);
        return {
          ...img,
          mimeType: match.mimeType || img.mimeType || 'image/jpeg',
          url: `data:${match.mimeType || 'image/jpeg'};base64,${match.base64Data}`,
        };
      });

      for (const orphan of pendingImgs) {
        if (usedPendingIds.has(orphan.id)) continue;
        hydratedImages.push({
          id: orphan.id,
          questionId: orphan.questionId,
          pageOrder: orphan.pageOrder,
          mimeType: orphan.mimeType || 'image/jpeg',
          sizeBytes: Math.round((orphan.base64Data.length * 3) / 4),
          originalName: orphan.originalName,
          url: `data:${orphan.mimeType || 'image/jpeg'};base64,${orphan.base64Data}`,
        });
      }
    }
  }

  if (histRes.status === 'fulfilled' && histRes.value) {
    const fsHistory: GradeHistoryEntry[] = histRes.value.docs.map((h) => {
      const d = h.data();
      return {
        id: Number(d.numericId) || 1,
        submissionId: String(d.submissionId || submissionId),
        action: String(d.action || 'confirmed'),
        aiTotal: d.aiTotal ?? null,
        previousOfficialTotal: d.previousOfficialTotal ?? null,
        newOfficialTotal: d.newOfficialTotal ?? null,
        actor: String(d.actor || ''),
        reason: d.reason ?? null,
        createdAt: timestampToIso(d.createdAt),
      };
    });
    const histMap = new Map<string, GradeHistoryEntry>();
    for (const h of [...history, ...fsHistory]) {
      histMap.set(`${h.id}_${h.action}_${h.newOfficialTotal ?? ''}`, h);
    }
    history = Array.from(histMap.values()).sort((a, b) => b.id - a.id);
  } else {
    history = history.sort((a, b) => b.id - a.id);
  }

  const storageRepo = resolveSubmissionStorageRepo(
    hydratedImages,
    subDoc.pendingImageCount,
    driveDoc ? 'google_drive' : undefined
  );

  const resolvedGradingPdf =
    fsDoc?.gradingPdf ||
    driveDoc?.gradingPdf ||
    (fsDoc?.pdfFileId && fsDoc?.pdfUrl
      ? {
          fileId: fsDoc.pdfFileId,
          fileName: `${subDoc.className}_${subDoc.studentName}_TronBoChamBai.pdf`,
          url: fsDoc.pdfUrl,
          viewUrl: fsDoc.pdfUrl,
          downloadUrl: `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fsDoc.pdfFileId)}`,
          sizeBytes: 0,
          savedAt: fsDoc.updatedAtIso || fsDoc.submittedAt,
        }
      : null);

  return {
    submission: {
      ...mapSubmissionDetail(subDoc, {
        teacherPrivateNote,
        rubricText,
        examFullText,
        hydratedImages,
        gradingPdf: resolvedGradingPdf,
      }),
      storageRepo,
    },
    history,
  };
}

export async function saveGradingPdfMetaAdminFirestore(
  submissionId: string,
  gradingPdf: DriveGradingPdfMeta
): Promise<boolean> {
  if (!isDriveStorageConfigured()) return false;
  const [fsSnapRes, driveDocRes] = await Promise.allSettled([
    getDoc(doc(db, 'submissions', submissionId)),
    getSubmissionFromDriveViaAppsScript(submissionId),
  ]);
  const driveDoc = driveDocRes.status === 'fulfilled' ? driveDocRes.value : null;
  const fsDoc =
    fsSnapRes.status === 'fulfilled' && fsSnapRes.value.exists()
      ? (fsSnapRes.value.data() as FirestoreSubmissionDoc)
      : null;

  // Persist lightweight Drive PDF links (pdfUrl, pdfFileId, gradingPdf) to Firestore so subsequent opens reuse it directly
  if (fsDoc) {
    try {
      const pdfPatch = {
        pdfUrl: clampStr(gradingPdf.viewUrl || gradingPdf.url, 500),
        pdfFileId: clampStr(gradingPdf.fileId, 128),
        gradingPdf,
        updatedAtIso: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      };
      assertCleanFirestoreSubmissionPayload(`submissions/${submissionId}`, pdfPatch);
      await updateDoc(doc(db, 'submissions', submissionId), pdfPatch);
    } catch (fsErr) {
      console.warn('Could not persist pdfUrl/pdfFileId to Firestore (keeping Drive copy):', fsErr);
    }
  }

  const baseRecord: DriveSubmissionRecord | null = driveDoc
    ? { ...driveDoc, gradingPdf }
    : fsDoc
      ? {
          id: fsDoc.id,
          studentDocId: fsDoc.studentDocId,
          studentId: fsDoc.studentId,
          gradeLevel: fsDoc.gradeLevel,
          className: fsDoc.className,
          studentName: fsDoc.studentName,
          examId: fsDoc.examId,
          examTitle: fsDoc.examTitle,
          status: fsDoc.status,
          progressStep: fsDoc.progressStep,
          progressMessage: fsDoc.progressMessage,
          submittedAt: fsDoc.submittedAt,
          durationUsedSec: fsDoc.durationUsedSec,
          typedAnswers: fsDoc.typedAnswers,
          images: Array.isArray(fsDoc.images) ? fsDoc.images : [],
          ocrResult: fsDoc.ocrResult ?? null,
          aiResult: fsDoc.aiResult ?? null,
          teacherAdjustedResult: fsDoc.teacherAdjustedResult ?? null,
          aiScores: sanitizeScoreSummary(fsDoc.aiScores),
          officialScores: sanitizeScoreSummary(fsDoc.officialScores),
          confirmedBy: fsDoc.confirmedBy ?? null,
          confirmedAt: fsDoc.confirmedAt ?? null,
          adjustmentReason: fsDoc.adjustmentReason ?? null,
          errorMessage: fsDoc.errorMessage ?? null,
          gradingPdf,
          storageRepo: 'google_drive',
        }
      : null;

  if (!baseRecord) return Boolean(fsDoc);
  return saveSubmissionToDriveViaAppsScript(baseRecord);
}

/**
 * Spec Section 3.4: Pull unsynced fallback submissions from Google Sheets (`FallbackSubmissions`),
 * deduplicate against existing Firestore docs, import missing records, and markSynced TRUE.
 */
export async function syncSheetsFallbackToFirestoreAdminFirestore(): Promise<{
  totalFetched: number;
  importedCount: number;
  skippedDuplicates: number;
  markedSynced: boolean;
  message: string;
}> {
  if (!isDriveStorageConfigured()) {
    throw new Error('Chưa cấu hình đường dẫn Google Apps Script (/exec).');
  }

  const [sheetItems, fsSnap, classes, exams] = await Promise.all([
    getFallbackSubmissionsFromSheets(),
    getDocs(query(collection(db, 'submissions'), limit(1500))),
    fetchAllAdminClasses(),
    fetchAllAdminExams(),
  ]);

  if (sheetItems.length === 0) {
    return {
      totalFetched: 0,
      importedCount: 0,
      skippedDuplicates: 0,
      markedSynced: true,
      message: 'Google Sheets dự phòng không có bài nộp nào mới cần đồng bộ.',
    };
  }

  const existingById = new Set<string>();
  const existingCompositeKeys = new Set<string>();
  for (const snapDoc of fsSnap.docs) {
    const d = snapDoc.data() as FirestoreSubmissionDoc;
    existingById.add(d.id);
    const normStudent = String(d.studentName || '').trim().toLowerCase();
    const submittedMs = Date.parse(d.submittedAt || '');
    existingCompositeKeys.add(`${d.examId}__${normStudent}__${d.submittedAt || ''}`);
    if (Number.isFinite(submittedMs)) {
      existingCompositeKeys.add(`${d.examId}__${normStudent}__${Math.floor(submittedMs / 60000)}`);
    }
  }

  const classGradeMap = new Map<string, number>();
  for (const c of classes) {
    classGradeMap.set(normalizeClassCode(c.name), c.gradeLevel);
  }
  const examMap = new Map<string, TeacherExam>();
  for (const ex of exams) {
    examMap.set(ex.id, ex);
  }

  const studentRosterCache = new Map<string, StudentRecord[]>();
  let importedCount = 0;
  let skippedDuplicates = 0;
  const processedIds: string[] = [];

  for (const item of sheetItems) {
    const rawSubId = String(item.submissionId || '').trim();
    if (!rawSubId) continue;

    const cleanClass = normalizeClassCode(item.className || '');
    const examObj = examMap.get(item.examId);
    const submittedDate =
      typeof item.submittedAt === 'number'
        ? new Date(item.submittedAt)
        : !Number.isNaN(Number(item.submittedAt)) && Number(item.submittedAt) > 1_000_000_000
          ? new Date(Number(item.submittedAt))
          : new Date(String(item.submittedAt || Date.now()));
    const submittedIso = Number.isNaN(submittedDate.getTime())
      ? new Date().toISOString()
      : submittedDate.toISOString();
    const normStudent = String(item.studentName || '').trim().toLowerCase();
    const compositeMinuteKey = `${item.examId}__${normStudent}__${Math.floor(submittedDate.getTime() / 60000)}`;
    const compositeIsoKey = `${item.examId}__${normStudent}__${submittedIso}`;

    if (
      existingById.has(rawSubId) ||
      existingCompositeKeys.has(compositeMinuteKey) ||
      existingCompositeKeys.has(compositeIsoKey)
    ) {
      skippedDuplicates++;
      processedIds.push(rawSubId);
      continue;
    }

    // Resolve student numeric ID from cached roster if available
    if (cleanClass && !studentRosterCache.has(cleanClass)) {
      try {
        const { students } = await getPublicStudentsByClassFirestore(cleanClass);
        studentRosterCache.set(cleanClass, students);
      } catch {
        studentRosterCache.set(cleanClass, []);
      }
    }
    const roster = studentRosterCache.get(cleanClass) || [];
    const matchedStudent = roster.find(
      (s) => s.fullName.trim().toLowerCase() === normStudent
    );
    const studentNumericId = matchedStudent ? Number(matchedStudent.id) || 1 : 1;
    const safeSubId = rawSubId.length >= 20 ? rawSubId : `${rawSubId}_${generateRandomHex(6)}`;
    const gradeLevelVal =
      classGradeMap.get(cleanClass) ||
      examObj?.gradeLevel ||
      inferGradeLevelFromClassName(cleanClass);

    const urls = Array.isArray(item.imageUrls) ? item.imageUrls.filter(Boolean).slice(0, 20) : [];
    const fileIds = urls.map((u) => extractDriveFileIdFromUrl(u) || '').filter(Boolean);
    const imagesMeta: SubmissionImageMeta[] = urls.map((u, idx) => {
      const fId = extractDriveFileIdFromUrl(u) || undefined;
      return {
        id: `img_${idx + 1}`,
        questionId: 'full_submission',
        pageOrder: idx + 1,
        mimeType: u.toLowerCase().includes('/view') ? 'application/pdf' : 'image/jpeg',
        sizeBytes: 0,
        originalName: `trang_${idx + 1}`,
        url: u,
        driveFileId: fId,
        storageProvider: 'google_drive',
      };
    });

    const syncedDocPayload = {
      id: safeSubId,
      studentDocId: `${cleanClass || '7A1'}_${studentNumericId}`,
      studentId: studentNumericId,
      gradeLevel: normalizeGradeLevel(gradeLevelVal, 7),
      className: cleanClass || '7A1',
      studentName: clampStr(item.studentName || 'Học sinh', 170),
      examId: item.examId || 'de-01',
      examTitle: clampStr(item.examName || examObj?.title || item.examId || 'Đề ôn luyện', 380),
      status: 'needs_teacher_review' as const,
      progressStep: 5,
      progressMessage: 'Đã đồng bộ từ hệ thống dự phòng Google Sheets.',
      submittedAt: submittedIso,
      durationUsedSec: 0,
      typedAnswers: sanitizeTypedAnswers(item.textAnswers || {}),
      images: imagesMeta,
      imageUrls: urls,
      imageFileIds: fileIds,
      driveFolderUrl: clampOptStr(item.driveFolderUrl || '', 500),
      pdfUrl: null,
      pdfFileId: null,
      storageMode: 'synced_from_sheets' as const,
      updatedAtIso: new Date().toISOString(),
      ocrResult: null,
      aiResult: null,
      teacherAdjustedResult: null,
      aiScores: { reading: null, paragraph: null, essay: null, total: null },
      officialScores: { reading: null, paragraph: null, essay: null, total: null },
      confirmedBy: null,
      confirmedAt: null,
      adjustmentReason: null,
      errorMessage: null,
      aiRetryPending: false,
      aiRetryCount: 0,
      nextAiRetryAt: null,
      lastAiRetryAt: null,
      pendingImageCount: 0,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    assertCleanFirestoreSubmissionPayload(`submissions/${safeSubId}`, syncedDocPayload);
    await setDoc(doc(db, 'submissions', safeSubId), syncedDocPayload);

    // Also update deterministic lookup index if student matched
    if (matchedStudent && cleanClass) {
      const lookupId = makeSubmissionLookupId(cleanClass, studentNumericId, syncedDocPayload.examId);
      if (lookupId.length <= 128) {
        try {
          await setDoc(
            doc(db, 'submissionLookups', lookupId),
            {
              submissionId: safeSubId,
              className: cleanClass,
              studentId: studentNumericId,
              studentName: syncedDocPayload.studentName,
              examId: syncedDocPayload.examId,
              examTitle: syncedDocPayload.examTitle,
              status: 'needs_teacher_review',
              officialTotal: null,
              submittedAt: submittedIso,
              confirmedAt: null,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          );
        } catch {
          // Non-fatal lookup sync error
        }
      }
    }

    existingById.add(safeSubId);
    existingCompositeKeys.add(compositeMinuteKey);
    processedIds.push(rawSubId);
    importedCount++;
  }

  let markedSynced = false;
  if (processedIds.length > 0) {
    markedSynced = await markSyncedOnSheets(processedIds);
  }

  invalidateAdminSubmissionsCache();
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'sheets_fallback_synced', 'submissions', null, {
    totalFetched: sheetItems.length,
    importedCount,
    skippedDuplicates,
    markedSynced,
  });

  return {
    totalFetched: sheetItems.length,
    importedCount,
    skippedDuplicates,
    markedSynced,
    message:
      importedCount > 0
        ? `Đã đồng bộ thành công ${importedCount} bài nộp từ Google Sheets về Firestore (bỏ qua ${skippedDuplicates} bài đã có).`
        : `Tất cả ${skippedDuplicates} bài trên Google Sheets đã tồn tại trong Firestore và được đánh dấu đã đồng bộ.`,
  };
}

export async function confirmSubmissionAdminFirestore(
  submissionId: string,
  body: {
    questions?: GradingResult['questions'];
    summary?: GradingResult['summary'];
    officialScores?: { reading: number; paragraph: number; essay: number; total: number };
    teacherAdjustedResult?: GradingResult | null;
    teacherPrivateNote?: string;
    adjustmentReason?: string | null;
    ocrWarnings?: string[];
  }
): Promise<{
  ok: boolean;
  savedTo?: 'both' | 'google_drive' | 'firestore';
  message?: string;
}> {
  const subRef = doc(db, 'submissions', submissionId);
  const [subSnapRes, driveDocRes] = await Promise.allSettled([
    getDoc(subRef),
    isDriveStorageConfigured() ? getSubmissionFromDriveViaAppsScript(submissionId) : Promise.resolve(null),
  ]);

  const fsExists = subSnapRes.status === 'fulfilled' && subSnapRes.value.exists();
  let fsCurrent = fsExists ? (subSnapRes.value.data() as FirestoreSubmissionDoc) : null;
  let driveCurrent = driveDocRes.status === 'fulfilled' ? driveDocRes.value : null;

  if (!fsCurrent && !driveCurrent && adminSubmissionsMemCache) {
    const cachedRow = adminSubmissionsMemCache.rows.find((r) => r.id === submissionId);
    if (cachedRow) {
      fsCurrent = cachedRow;
    }
  }

  if (!fsCurrent && !driveCurrent && isDriveStorageConfigured()) {
    try {
      const allDrive = await listSubmissionsFromDriveViaAppsScript();
      const match = allDrive.find((d) => d.id === submissionId);
      if (match) driveCurrent = match;
    } catch {
      // Ignore
    }
  }

  if (!fsCurrent && !driveCurrent) {
    throw new Error('Không tìm thấy bài nộp trong hệ thống.');
  }

  const current: FirestoreSubmissionDoc = fsCurrent
    ? {
        ...fsCurrent,
        images: fsCurrent.images?.length ? fsCurrent.images : driveCurrent?.images || [],
        officialScores:
          driveCurrent?.status === 'confirmed' && fsCurrent.status !== 'confirmed'
            ? sanitizeScoreSummary(driveCurrent.officialScores)
            : fsCurrent.officialScores,
        teacherAdjustedResult:
          driveCurrent?.status === 'confirmed' && fsCurrent.status !== 'confirmed'
            ? driveCurrent.teacherAdjustedResult ?? fsCurrent.teacherAdjustedResult
            : fsCurrent.teacherAdjustedResult,
      }
    : driveRecordToFirestoreSubmissionDoc(driveCurrent!);

  const prevOfficial = current.officialScores?.total ?? null;
  const incomingOcrWarnings = Array.isArray(body.ocrWarnings)
    ? body.ocrWarnings.map((w) => clampStr(String(w || ''), 400)).filter(Boolean).slice(0, 10)
    : null;

  let officialScores = sanitizeScoreSummary(body.officialScores || current.aiScores);
  let teacherAdjustedResult: GradingResult | null =
    body.teacherAdjustedResult ?? current.teacherAdjustedResult ?? null;

  if (!teacherAdjustedResult && !Array.isArray(body.questions) && current.aiResult) {
    teacherAdjustedResult = {
      ...current.aiResult,
      reviewStatus: 'Đã giáo viên xác nhận',
    };
  }

  if (Array.isArray(body.questions) && body.questions.length > 0) {
    let reading = 0;
    let maxReading = 0;
    let paragraph = 0;
    let maxParagraph = 0;
    let essay = 0;
    let maxEssay = 0;
    for (const q of body.questions) {
      const qMax = Math.max(0, Number(q.maxScore) || 0);
      const val = Math.max(0, Math.min(qMax || 10, Number(q.score) || 0));
      if (q.questionId.startsWith('reading_')) {
        reading += val;
        maxReading += qMax;
      } else if (q.questionId === 'writing_paragraph') {
        paragraph = val;
        maxParagraph = qMax;
      } else if (q.questionId === 'writing_essay') {
        essay = val;
        maxEssay = qMax;
      }
    }
    reading = Math.round(reading * 100) / 100;
    if (maxReading > 0) reading = Math.min(Math.round(maxReading * 100) / 100, reading);
    paragraph = Math.round(paragraph * 100) / 100;
    if (maxParagraph > 0) paragraph = Math.min(Math.round(maxParagraph * 100) / 100, paragraph);
    essay = Math.round(essay * 100) / 100;
    if (maxEssay > 0) essay = Math.min(Math.round(maxEssay * 100) / 100, essay);
    const maxTotal = Math.round((maxReading + maxParagraph + maxEssay) * 100) / 100 || 10;
    const rawTotal = Math.round((reading + paragraph + essay) * 100) / 100;
    const total = Math.min(maxTotal, Math.round(rawTotal * 4) / 4);

    officialScores = { reading, paragraph, essay, total };
    const baseResult = current.teacherAdjustedResult || current.aiResult;
    const resolvedWarnings =
      incomingOcrWarnings !== null
        ? incomingOcrWarnings
        : baseResult?.ocr?.warnings || current.ocrResult?.warnings || [];
    teacherAdjustedResult = {
      student: baseResult?.student || {
        class: current.className,
        fullName: current.studentName,
      },
      exam: baseResult?.exam || {
        examId: current.examId,
        examTitle: current.examTitle,
      },
      ocr: {
        status:
          resolvedWarnings.length > 0
            ? 'warning'
            : baseResult?.ocr?.status || current.ocrResult?.status || 'ok',
        warnings: resolvedWarnings,
        needsTeacherImageCheck:
          resolvedWarnings.length > 0 ||
          Boolean(baseResult?.ocr?.needsTeacherImageCheck ?? current.ocrResult?.needsTeacherImageCheck),
      },
      scores: { reading, paragraph, essay, rawTotal, total },
      questions: body.questions,
      summary: body.summary || baseResult?.summary || {
        strengths: '',
        mistakes: '',
        studySuggestions: '',
        encouragement: '',
      },
      reviewStatus: 'Đã giáo viên xác nhận',
    };
  }

  const actor = getCurrentTeacherLabel();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const reason = clampOptStr(body.adjustmentReason ?? null, 1000);
  const privateNote = clampStr(body.teacherPrivateNote || '', 4000);

  const histId = `gh_${nowMs}_${generateRandomHex(4)}`;
  const histEntry: GradeHistoryEntry = {
    id: nowMs,
    submissionId,
    action: prevOfficial === null ? 'confirmed' : 'adjusted',
    aiTotal: current.aiScores?.total ?? null,
    previousOfficialTotal: prevOfficial,
    newOfficialTotal: officialScores.total,
    actor,
    reason,
    createdAt: nowIso,
  };

  const nextOcrResult =
    incomingOcrWarnings !== null
      ? {
          status:
            incomingOcrWarnings.length > 0
              ? ('warning' as const)
              : current.ocrResult?.status || ('ok' as const),
          warnings: incomingOcrWarnings,
          needsTeacherImageCheck:
            incomingOcrWarnings.length > 0 || Boolean(current.ocrResult?.needsTeacherImageCheck),
          byQuestion: current.ocrResult?.byQuestion || ({} as OcrResult['byQuestion']),
        }
      : current.ocrResult;

  // 1. Always try saving confirmed grade directly to Google Drive (Kho 2) first so it NEVER fails on Firestore quota!
  let savedToDrive = false;
  let driveSaveErr: unknown = null;
  const driveConfigured = isDriveStorageConfigured();
  if (driveConfigured) {
    try {
      const mergedDriveHistory = [
        histEntry,
        ...(Array.isArray(driveCurrent?.history) ? driveCurrent.history : []),
      ].slice(0, 30);

      savedToDrive = await saveGradeToDriveViaAppsScript({
        submission: {
          id: current.id,
          studentDocId: current.studentDocId,
          studentId: current.studentId,
          gradeLevel: current.gradeLevel,
          className: current.className,
          studentName: current.studentName,
          examId: current.examId,
          examTitle: current.examTitle,
          status: 'confirmed',
          progressStep: 5,
          progressMessage: 'Đã giáo viên chấm và xác nhận điểm chính thức.',
          submittedAt: current.submittedAt,
          durationUsedSec: current.durationUsedSec,
          typedAnswers: current.typedAnswers,
          images: Array.isArray(current.images) ? current.images : [],
          ocrResult: nextOcrResult ?? null,
          aiResult: current.aiResult ?? null,
          teacherAdjustedResult,
          aiScores: sanitizeScoreSummary(current.aiScores),
          officialScores,
          confirmedBy: actor,
          confirmedAt: nowIso,
          adjustmentReason: reason,
          teacherPrivateNote: privateNote,
          errorMessage: null,
          updatedAtIso: nowIso,
          history: mergedDriveHistory,
          gradingPdf: driveCurrent?.gradingPdf ?? null,
          storageRepo: 'google_drive',
        },
        historyEntry: histEntry,
      });
    } catch (err) {
      driveSaveErr = err;
      console.warn('Could not save confirmed grade to Google Drive:', err);
    }
  }

  // 2. Save to Firestore (Kho 1) in parallel/sequence; if Firestore hits quota AND Drive succeeded, DO NOT throw!
  let savedToFirestore = false;
  let firestoreSaveErr: unknown = null;
  try {
    const noteRef = doc(db, 'submissions', submissionId, 'private', 'teacher');
    const lookupId = makeSubmissionLookupId(current.className, current.studentId, current.examId);
    const lookupRef = lookupId.length <= 128 ? doc(db, 'submissionLookups', lookupId) : null;
    const lookupSnap = lookupRef ? await getDoc(lookupRef).catch(() => null) : null;

    const batch = writeBatch(db);
    if (fsExists) {
      const updatePatch = {
        status: 'confirmed',
        teacherAdjustedResult,
        ...(incomingOcrWarnings !== null ? { ocrResult: nextOcrResult } : {}),
        officialScores,
        confirmedBy: actor,
        confirmedAt: nowIso,
        adjustmentReason: reason,
        aiRetryPending: false,
        nextAiRetryAt: null,
        updatedAt: serverTimestamp(),
      };
      assertCleanFirestoreSubmissionPayload(`submissions/${submissionId}`, updatePatch);
      batch.update(subRef, updatePatch);
    } else {
      const createPayload = {
        id: current.id,
        studentDocId: current.studentDocId || `${current.className}_${Number(current.studentId) || 1}`,
        studentId: Math.max(1, Math.round(Number(current.studentId) || 1)),
        gradeLevel: normalizeGradeLevel(current.gradeLevel, inferGradeLevelFromClassName(current.className)),
        className: normalizeClassCode(current.className),
        studentName: clampStr(current.studentName, 170),
        examId: current.examId,
        examTitle: clampStr(current.examTitle, 380),
        status: 'confirmed',
        progressStep: 5,
        progressMessage: 'Đã giáo viên chấm và xác nhận điểm chính thức.',
        submittedAt: clampStr(current.submittedAt || nowIso, 64),
        durationUsedSec: Math.max(0, Math.min(86400, Number(current.durationUsedSec) || 0)),
        typedAnswers: sanitizeTypedAnswers(current.typedAnswers),
        images: Array.isArray(current.images) ? current.images : [],
        ocrResult: nextOcrResult ?? null,
        aiResult: current.aiResult ?? null,
        teacherAdjustedResult,
        aiScores: sanitizeScoreSummary(current.aiScores),
        officialScores,
        confirmedBy: actor,
        confirmedAt: nowIso,
        adjustmentReason: reason,
        errorMessage: null,
        aiRetryPending: false,
        aiRetryCount: 0,
        nextAiRetryAt: null,
        lastAiRetryAt: null,
        pendingImageCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      assertCleanFirestoreSubmissionPayload(`submissions/${submissionId}`, createPayload);
      batch.set(subRef, createPayload);
    }

    // Use batch.set without prior getDoc(noteRef) read — valid for both create & update per firestore.rules!
    batch.set(noteRef, {
      teacherPrivateNote: privateNote,
      updatedAt: serverTimestamp(),
    });

    if (lookupRef) {
      if (lookupSnap && lookupSnap.exists()) {
        batch.update(lookupRef, {
          submissionId,
          studentName: clampStr(current.studentName, 170),
          examTitle: clampStr(current.examTitle, 380),
          status: 'confirmed',
          officialTotal: officialScores.total,
          submittedAt: clampStr(current.submittedAt, 64),
          confirmedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(lookupRef, {
          submissionId,
          className: normalizeClassCode(current.className),
          studentId: Math.max(1, Math.round(Number(current.studentId) || 1)),
          studentName: clampStr(current.studentName, 170),
          examId: current.examId,
          examTitle: clampStr(current.examTitle, 380),
          status: 'confirmed',
          officialTotal: officialScores.total,
          submittedAt: clampStr(current.submittedAt, 64),
          confirmedAt: nowIso,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    batch.set(doc(db, 'gradeHistory', histId), {
      numericId: nowMs,
      submissionId,
      action: prevOfficial === null ? 'confirmed' : 'adjusted',
      aiTotal: current.aiScores?.total ?? null,
      previousOfficialTotal: prevOfficial,
      newOfficialTotal: officialScores.total,
      actor,
      reason,
      createdAt: serverTimestamp(),
    });

    await batch.commit();
    savedToFirestore = true;
  } catch (err) {
    firestoreSaveErr = err;
    console.warn('Firestore grade confirmation write failed:', err);
  }

  invalidateAdminSubmissionsCache();

  if (savedToFirestore) {
    void writeAuditLog('teacher', actor, 'submission_confirmed', 'submission', submissionId, {
      officialTotal: officialScores.total,
      keptPendingImages: Number(current.pendingImageCount) || 0,
      savedToDrive,
    });
    return {
      ok: true,
      savedTo: savedToDrive ? 'both' : 'firestore',
      message: savedToDrive
        ? 'Đã lưu & đồng bộ điểm chính thức vào CẢ 2 KHO (Firebase Firestore + Google Drive).'
        : 'Đã lưu và xác nhận điểm chính thức vào sổ điểm lớp.',
    };
  }

  if (savedToDrive) {
    return {
      ok: true,
      savedTo: 'google_drive',
      message:
        'Đã lưu điểm thành công vào Kho Google Drive (Firestore đang tạm hết hạn mức). Điểm vẫn hiển thị ngay cho giáo viên và học sinh!',
    };
  }

  if (!driveConfigured) {
    throw new Error(
      'Firestore đang tạm hết hạn mức ghi và chưa gắn link Kho Google Drive (/exec). Cô/thầy vào mục "Tài khoản & Lưu trữ" -> dán link Apps Script (/exec) để lưu điểm trực tiếp sang Google Drive.'
    );
  }

  if (firestoreSaveErr) {
    handleFirestoreError(firestoreSaveErr, OperationType.UPDATE, `submissions/${submissionId}`);
  }
  throw driveSaveErr instanceof Error ? driveSaveErr : new Error('Không thể lưu điểm vào hệ thống.');
}

/**
 * Saves an AI-graded draft (status: 'awaiting_confirmation') from the sequential Gemini Skill queue
 * to both Google Drive and Firestore so teachers can review individually OR confirm in bulk.
 * Never overwrites an already-confirmed submission.
 */
export async function saveAiDraftAdminFirestore(
  submissionId: string,
  body: {
    questions: GradingResult['questions'];
    summary: GradingResult['summary'];
    scores: { reading: number; paragraph: number; essay: number; rawTotal: number; total: number };
    ocrWarnings?: string[];
    skillCommand?: string;
  }
): Promise<{ ok: boolean; skippedConfirmed?: boolean; savedTo?: 'both' | 'google_drive' | 'firestore' }> {
  const subRef = doc(db, 'submissions', submissionId);
  const [subSnapRes, driveDocRes] = await Promise.allSettled([
    getDoc(subRef),
    isDriveStorageConfigured() ? getSubmissionFromDriveViaAppsScript(submissionId) : Promise.resolve(null),
  ]);

  const fsExists = subSnapRes.status === 'fulfilled' && subSnapRes.value.exists();
  const fsCurrent = fsExists ? (subSnapRes.value.data() as FirestoreSubmissionDoc) : null;
  const driveCurrent = driveDocRes.status === 'fulfilled' ? driveDocRes.value : null;

  if (fsCurrent?.status === 'confirmed' || driveCurrent?.status === 'confirmed') {
    return { ok: true, skippedConfirmed: true };
  }

  const current: FirestoreSubmissionDoc | null = fsCurrent
    ? {
        ...fsCurrent,
        images: fsCurrent.images?.length ? fsCurrent.images : driveCurrent?.images || [],
      }
    : driveCurrent
      ? driveRecordToFirestoreSubmissionDoc(driveCurrent)
      : null;

  if (!current) {
    throw new Error('Không tìm thấy bài nộp để lưu nháp điểm AI.');
  }

  const nowIso = new Date().toISOString();
  const warnings = Array.isArray(body.ocrWarnings)
    ? body.ocrWarnings.map((w) => clampStr(String(w || ''), 400)).filter(Boolean).slice(0, 10)
    : [];
  const nextOcrResult: OcrResult = {
    status: warnings.length > 0 ? 'warning' : current.ocrResult?.status || 'ok',
    warnings,
    needsTeacherImageCheck:
      warnings.length > 0 || Boolean(current.ocrResult?.needsTeacherImageCheck),
    byQuestion: current.ocrResult?.byQuestion || ({} as OcrResult['byQuestion']),
  };

  const aiScores = sanitizeScoreSummary({
    reading: body.scores.reading,
    paragraph: body.scores.paragraph,
    essay: body.scores.essay,
    total: body.scores.total,
  });

  const aiResult: GradingResult = {
    student: {
      class: current.className,
      fullName: current.studentName,
    },
    exam: {
      examId: current.examId,
      examTitle: current.examTitle,
    },
    ocr: {
      status: nextOcrResult.status,
      warnings: nextOcrResult.warnings,
      needsTeacherImageCheck: nextOcrResult.needsTeacherImageCheck,
    },
    scores: body.scores,
    questions: body.questions,
    summary: body.summary,
    reviewStatus: 'Chờ giáo viên xác nhận',
  };

  const progressMessage = `Đã có điểm AI tạm thời (${body.skillCommand || '@cham-ngu-van-thcs'}) — chờ giáo viên xác nhận.`;

  let savedToDrive = false;
  if (isDriveStorageConfigured()) {
    try {
      savedToDrive = await saveSubmissionToDriveViaAppsScript({
        id: current.id,
        studentDocId: current.studentDocId,
        studentId: current.studentId,
        gradeLevel: current.gradeLevel,
        className: current.className,
        studentName: current.studentName,
        examId: current.examId,
        examTitle: current.examTitle,
        status: 'awaiting_confirmation',
        progressStep: 4,
        progressMessage,
        submittedAt: current.submittedAt,
        durationUsedSec: current.durationUsedSec,
        typedAnswers: current.typedAnswers,
        images: Array.isArray(current.images) ? current.images : [],
        ocrResult: nextOcrResult,
        aiResult,
        teacherAdjustedResult: null,
        aiScores,
        officialScores: sanitizeScoreSummary(current.officialScores),
        confirmedBy: null,
        confirmedAt: null,
        adjustmentReason: null,
        errorMessage: null,
        updatedAtIso: nowIso,
        history: Array.isArray(driveCurrent?.history) ? driveCurrent.history : [],
        gradingPdf: driveCurrent?.gradingPdf ?? current.gradingPdf ?? null,
        storageRepo: 'google_drive',
      });
    } catch (err) {
      console.warn('Could not save AI draft to Google Drive:', err);
    }
  }

  let savedToFirestore = false;
  try {
    const lookupId = makeSubmissionLookupId(current.className, current.studentId, current.examId);
    const lookupRef = lookupId.length <= 128 ? doc(db, 'submissionLookups', lookupId) : null;
    const lookupSnap = lookupRef ? await getDoc(lookupRef).catch(() => null) : null;

    const batch = writeBatch(db);
    if (fsExists) {
      const updatePatch = {
        status: 'awaiting_confirmation',
        progressStep: 4,
        progressMessage: clampStr(progressMessage, 500),
        ocrResult: nextOcrResult,
        aiResult,
        aiScores,
        errorMessage: null,
        aiRetryPending: false,
        nextAiRetryAt: null,
        updatedAt: serverTimestamp(),
      };
      assertCleanFirestoreSubmissionPayload(`submissions/${submissionId}`, updatePatch);
      batch.update(subRef, updatePatch);
    } else {
      const createPayload = {
        id: current.id,
        studentDocId: current.studentDocId || `${current.className}_${Number(current.studentId) || 1}`,
        studentId: Math.max(1, Math.round(Number(current.studentId) || 1)),
        gradeLevel: normalizeGradeLevel(current.gradeLevel, inferGradeLevelFromClassName(current.className)),
        className: normalizeClassCode(current.className),
        studentName: clampStr(current.studentName, 170),
        examId: current.examId,
        examTitle: clampStr(current.examTitle, 380),
        status: 'awaiting_confirmation',
        progressStep: 4,
        progressMessage: clampStr(progressMessage, 500),
        submittedAt: clampStr(current.submittedAt || nowIso, 64),
        durationUsedSec: Math.max(0, Math.min(86400, Number(current.durationUsedSec) || 0)),
        typedAnswers: sanitizeTypedAnswers(current.typedAnswers),
        images: Array.isArray(current.images) ? current.images : [],
        ocrResult: nextOcrResult,
        aiResult,
        teacherAdjustedResult: null,
        aiScores,
        officialScores: { reading: 0, paragraph: 0, essay: 0, total: 0 },
        confirmedBy: null,
        confirmedAt: null,
        adjustmentReason: null,
        errorMessage: null,
        aiRetryPending: false,
        aiRetryCount: 0,
        nextAiRetryAt: null,
        lastAiRetryAt: null,
        pendingImageCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      assertCleanFirestoreSubmissionPayload(`submissions/${submissionId}`, createPayload);
      batch.set(subRef, createPayload);
    }

    if (lookupRef && lookupSnap?.exists() && lookupSnap.data()?.status !== 'confirmed') {
      batch.update(lookupRef, {
        submissionId,
        status: 'awaiting_confirmation',
        updatedAt: serverTimestamp(),
      });
    }

    await batch.commit();
    savedToFirestore = true;
  } catch (err) {
    console.warn('Could not save AI draft to Firestore:', err);
  }

  invalidateAdminSubmissionsCache();

  if (!savedToDrive && !savedToFirestore) {
    throw new Error('Không thể lưu điểm AI tạm vào Google Drive hoặc Firebase.');
  }

  return {
    ok: true,
    savedTo: savedToDrive && savedToFirestore ? 'both' : savedToDrive ? 'google_drive' : 'firestore',
  };
}

export interface ExamImageStorageSummary {
  examId: string;
  examTitle: string;
  submissionCount: number;
  totalImages: number;
  confirmedCount: number;
  unconfirmedCount: number;
  expired30dCount: number;
}

const IMAGE_RETENTION_DAYS = 30;
const AUTO_PURGE_THROTTLE_KEY = 'nguvan_last_30d_image_purge_at';
const AUTO_PURGE_THROTTLE_MS = 12 * 60 * 60 * 1000;

function isOlderThanDays(submittedAtIso: string | undefined, createdAtTs: unknown, days: number): boolean {
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  if (submittedAtIso) {
    const ms = Date.parse(submittedAtIso);
    if (Number.isFinite(ms)) return ms <= cutoff;
  }
  const tsIso = timestampToIso(createdAtTs);
  if (tsIso) {
    const ms = Date.parse(tsIso);
    if (Number.isFinite(ms)) return ms <= cutoff;
  }
  return false;
}

function collectSubmissionImageStats(s: MergedAdminSubmission): {
  driveFileIds: string[];
  dataImgCount: number;
  pendingCount: number;
  totalActualImages: number;
} {
  const mergedImgs = mergeSubmissionImages(
    s.images,
    undefined,
    s.imageUrls,
    s.imageFileIds
  );
  const driveIdSet = new Set<string>();
  let dataImgCount = 0;
  for (const img of mergedImgs) {
    const did = img.driveFileId || extractDriveFileIdFromUrl(img.url);
    if (did) {
      driveIdSet.add(did);
    } else if (String(img.url || '').startsWith('data:')) {
      dataImgCount += 1;
    }
  }
  const pendingCount = Number(s.pendingImageCount) || 0;
  const totalActualImages = Math.max(pendingCount, driveIdSet.size + dataImgCount);
  return {
    driveFileIds: Array.from(driveIdSet),
    dataImgCount,
    pendingCount,
    totalActualImages,
  };
}

async function purgeImagesAcrossStores(
  targets: MergedAdminSubmission[]
): Promise<{ clearedSubmissions: number; clearedImages: number }> {
  if (targets.length === 0) {
    return { clearedSubmissions: 0, clearedImages: 0 };
  }

  let clearedSubmissions = 0;
  let clearedImages = 0;
  const driveConfigured = isDriveStorageConfigured();

  let batch = writeBatch(db);
  let opsInBatch = 0;

  const flushBatch = async () => {
    if (opsInBatch === 0) return;
    await batch.commit();
    batch = writeBatch(db);
    opsInBatch = 0;
  };

  for (const item of targets) {
    const stats = collectSubmissionImageStats(item);
    if (stats.totalActualImages <= 0 && stats.driveFileIds.length === 0) {
      continue;
    }

    let itemDeletedDriveFiles = 0;
    let driveDeleteFailed = false;

    // 1. Delete handwriting photo files stored on Google Drive
    if (driveConfigured && stats.driveFileIds.length > 0) {
      try {
        const delRes = await deleteDriveFilesViaAppsScript(stats.driveFileIds);
        itemDeletedDriveFiles = delRes.deletedCount;
      } catch (err) {
        driveDeleteFailed = true;
        console.warn('Could not delete submission images from Google Drive:', item.id, err);
      }
    }

    // Update Drive metadata JSON (preserve scores, OCR, graded feedback & typed answers; clear photo list)
    if (
      driveConfigured &&
      !driveDeleteFailed &&
      (item.storageRepo === 'google_drive' ||
        item.storageRepo === 'mixed' ||
        stats.driveFileIds.length > 0)
    ) {
      try {
        const existingDrive = await getSubmissionFromDriveViaAppsScript(item.id);
        const baseDriveRecord: DriveSubmissionRecord = existingDrive || {
          id: item.id,
          studentDocId: item.studentDocId,
          studentId: item.studentId,
          gradeLevel: item.gradeLevel,
          className: item.className,
          studentName: item.studentName,
          examId: item.examId,
          examTitle: item.examTitle,
          status: item.status,
          progressStep: item.progressStep,
          progressMessage: item.progressMessage,
          submittedAt: item.submittedAt,
          durationUsedSec: item.durationUsedSec,
          typedAnswers: sanitizeTypedAnswers(item.typedAnswers),
          images: [],
          ocrResult: item.ocrResult ?? null,
          aiResult: item.aiResult ?? null,
          teacherAdjustedResult: item.teacherAdjustedResult ?? null,
          aiScores: sanitizeScoreSummary(item.aiScores),
          officialScores: sanitizeScoreSummary(item.officialScores),
          confirmedBy: item.confirmedBy ?? null,
          confirmedAt: item.confirmedAt ?? null,
          adjustmentReason: item.adjustmentReason ?? null,
          errorMessage: item.errorMessage ?? null,
          gradingPdf: item.gradingPdf ?? null,
          storageRepo: 'google_drive',
        };
        await saveSubmissionToDriveViaAppsScript({
          ...baseDriveRecord,
          images: [],
          updatedAtIso: new Date().toISOString(),
        });
      } catch (err) {
        console.warn('Could not clear image list in Drive JSON:', item.id, err);
      }
    }

    // 2. Delete Firestore pendingImages subcollection & clear image pointers on submission doc
    let itemDeletedFsFiles = 0;
    try {
      const subRef = doc(db, 'submissions', item.id);
      const [subSnap, pendingSnap] = await Promise.all([
        getDoc(subRef),
        getDocs(query(collection(db, 'submissions', item.id, 'pendingImages'), limit(30))),
      ]);

      for (const pDoc of pendingSnap.docs) {
        batch.delete(pDoc.ref);
        opsInBatch += 1;
        itemDeletedFsFiles += 1;
        if (opsInBatch >= 420) await flushBatch();
      }

      if (subSnap.exists() && !driveDeleteFailed) {
        batch.update(subRef, {
          images: [],
          imageUrls: [],
          imageFileIds: [],
          pendingImageCount: 0,
          updatedAt: serverTimestamp(),
        });
        opsInBatch += 1;
        if (opsInBatch >= 420) await flushBatch();
      }
    } catch (err) {
      console.warn('Could not clear Firestore pendingImages for submission:', item.id, err);
    }

    const itemCleared = Math.max(
      itemDeletedDriveFiles + itemDeletedFsFiles,
      !driveDeleteFailed ? stats.totalActualImages : itemDeletedFsFiles
    );
    if (itemCleared > 0) {
      clearedImages += itemCleared;
      clearedSubmissions += 1;
    }
  }

  await flushBatch();
  invalidateAdminSubmissionsCache();
  return { clearedSubmissions, clearedImages };
}

export async function getExamImageStorageStatsFirestore(): Promise<ExamImageStorageSummary[]> {
  try {
    const allSubs = await fetchAllAdminSubmissions();
    const byExam = new Map<string, ExamImageStorageSummary>();
    for (const s of allSubs) {
      const { totalActualImages } = collectSubmissionImageStats(s);
      if (totalActualImages <= 0) continue;
      const existing = byExam.get(s.examId) || {
        examId: s.examId,
        examTitle: s.examTitle || s.examId,
        submissionCount: 0,
        totalImages: 0,
        confirmedCount: 0,
        unconfirmedCount: 0,
        expired30dCount: 0,
      };
      existing.submissionCount += 1;
      existing.totalImages += totalActualImages;
      if (s.status === 'confirmed') existing.confirmedCount += 1;
      else existing.unconfirmedCount += 1;
      if (isOlderThanDays(s.submittedAt, s.createdAt, IMAGE_RETENTION_DAYS)) {
        existing.expired30dCount += 1;
      }
      byExam.set(s.examId, existing);
    }
    return Array.from(byExam.values()).sort((a, b) => b.totalImages - a.totalImages);
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'submissions');
  }
}

export async function autoPurgeExpiredPendingImagesFirestore(
  maxAgeDays = IMAGE_RETENTION_DAYS
): Promise<{ ran: boolean; clearedSubmissions: number; clearedImages: number }> {
  if (typeof window !== 'undefined') {
    try {
      const lastRun = Number(window.localStorage.getItem(AUTO_PURGE_THROTTLE_KEY) || '0');
      if (lastRun > 0 && Date.now() - lastRun < AUTO_PURGE_THROTTLE_MS) {
        return { ran: false, clearedSubmissions: 0, clearedImages: 0 };
      }
    } catch {
      // Ignore storage access errors
    }
  }

  let expiredSubs: MergedAdminSubmission[] = [];
  try {
    const allSubs = await fetchAllAdminSubmissions(true);
    expiredSubs = allSubs.filter((item) => {
      const { totalActualImages } = collectSubmissionImageStats(item);
      return totalActualImages > 0 && isOlderThanDays(item.submittedAt, item.createdAt, maxAgeDays);
    });
  } catch {
    return { ran: false, clearedSubmissions: 0, clearedImages: 0 };
  }

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(AUTO_PURGE_THROTTLE_KEY, String(Date.now()));
    } catch {
      // Ignore storage quota errors
    }
  }

  if (expiredSubs.length === 0) {
    return { ran: true, clearedSubmissions: 0, clearedImages: 0 };
  }

  const { clearedSubmissions, clearedImages } = await purgeImagesAcrossStores(expiredSubs);

  if (clearedSubmissions > 0) {
    await writeAuditLog(
      'system',
      getCurrentTeacherLabel(),
      'auto_purged_30d_images',
      'submissions',
      'retention_30d',
      {
        maxAgeDays,
        clearedSubmissions,
        clearedImages,
      }
    );
  }

  return { ran: true, clearedSubmissions, clearedImages };
}

export async function purgeExamPendingImagesAdminFirestore(
  examId: string
): Promise<{ ok: boolean; clearedSubmissions: number; clearedImages: number }> {
  const cleanExamId = String(examId || '').trim();
  if (!cleanExamId) {
    throw new Error('Thiếu mã đề thi để dọn ảnh.');
  }

  const allSubs = await fetchAllAdminSubmissions(true);
  const targets = allSubs.filter((item) => {
    if (item.examId !== cleanExamId) return false;
    const { totalActualImages } = collectSubmissionImageStats(item);
    return totalActualImages > 0;
  });

  const { clearedSubmissions, clearedImages } = await purgeImagesAcrossStores(targets);

  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'exam_images_purged', 'exam', cleanExamId, {
    clearedSubmissions,
    clearedImages,
  });

  return { ok: true, clearedSubmissions, clearedImages };
}

export async function regradeSubmissionAdminFirestore(
  submissionId: string,
  options?: { isAutoRetry?: boolean }
): Promise<{ ok: boolean; outcome: 'graded' | 'congested'; message?: string; aiTotal?: number | null }> {
  const isAutoRetry = Boolean(options?.isAutoRetry);
  const subRef = doc(db, 'submissions', submissionId);
  const [subSnapRes, driveDocRes] = await Promise.allSettled([
    getDoc(subRef),
    isDriveStorageConfigured() ? getSubmissionFromDriveViaAppsScript(submissionId) : Promise.resolve(null),
  ]);
  const fsExists = subSnapRes.status === 'fulfilled' && subSnapRes.value.exists();
  const driveDoc = driveDocRes.status === 'fulfilled' ? driveDocRes.value : null;
  if (!fsExists && !driveDoc) throw new Error('Không tìm thấy bài nộp.');
  const sub = fsExists
    ? (subSnapRes.value.data() as FirestoreSubmissionDoc)
    : driveRecordToFirestoreSubmissionDoc(driveDoc!);

  const cachedExam =
    getCachedValue<TeacherExam | PublicExam>(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${sub.examId}`) ||
    getStaleCachedValue<TeacherExam | PublicExam>(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${sub.examId}`) ||
    getCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS)?.find((e) => e.id === sub.examId) ||
    getStaleCachedValue<TeacherExam[]>(CACHE_KEYS.ADMIN_EXAMS)?.find((e) => e.id === sub.examId);
  const cachedRubric =
    getCachedValue<string>(`${CACHE_KEYS.RUBRIC_PREFIX}${sub.examId}`) ??
    getStaleCachedValue<string>(`${CACHE_KEYS.RUBRIC_PREFIX}${sub.examId}`);

  const [examSnapRes, rubricSnapRes, pendingImgSnapRes] = await Promise.allSettled([
    cachedExam ? Promise.resolve(null) : getDoc(doc(db, 'exams', sub.examId)),
    cachedRubric !== null ? Promise.resolve(null) : getDoc(doc(db, 'examRubrics', sub.examId)),
    fsExists && (Number(sub.pendingImageCount) || 0) > 0
      ? getDocs(query(collection(db, 'submissions', submissionId, 'pendingImages'), limit(25)))
      : Promise.resolve(null),
  ]);

  let examObj: Pick<FirestoreExamDoc, 'id' | 'title' | 'fullText' | 'questions'> & { encryptedRubric?: string } | null =
    cachedExam
      ? {
          id: cachedExam.id,
          title: cachedExam.title,
          fullText: cachedExam.fullText,
          questions: cachedExam.questions,
          encryptedRubric: '',
        }
      : null;

  if (examSnapRes.status === 'fulfilled' && examSnapRes.value && examSnapRes.value.exists()) {
    const d = examSnapRes.value.data() as FirestoreExamDoc;
    examObj = d;
    setCachedValue(`${CACHE_KEYS.EXAM_DETAIL_PREFIX}${sub.examId}`, mapPublicExamDoc(d), CACHE_TTLS_MS.EXAMS);
  }
  if (!examObj) throw new Error('Không tìm thấy đề thi gốc của bài nộp này.');

  let rubricText = cachedRubric ?? '';
  if (rubricSnapRes.status === 'fulfilled' && rubricSnapRes.value && rubricSnapRes.value.exists()) {
    rubricText = String((rubricSnapRes.value.data() as FirestoreRubricDoc).rubricText || '');
    setCachedValue(`${CACHE_KEYS.RUBRIC_PREFIX}${sub.examId}`, rubricText, CACHE_TTLS_MS.RUBRICS);
  }

  let pendingImages: PendingImageDoc[] =
    pendingImgSnapRes.status === 'fulfilled' && pendingImgSnapRes.value
      ? pendingImgSnapRes.value.docs
          .map((d) => d.data() as PendingImageDoc)
          .sort((a, b) => (a.pageOrder || 1) - (b.pageOrder || 1))
      : [];

  // Hydrate images stored on Google Drive when pendingImages is empty
  if (pendingImages.length === 0 && Array.isArray(sub.images) && sub.images.length > 0) {
    for (const img of sub.images) {
      const driveId = img.driveFileId || extractDriveFileIdFromUrl(img.url);
      if (driveId) {
        try {
          const fetched = await fetchFileFromDriveViaAppsScript(driveId);
          if (fetched.mimeType.startsWith('image/')) {
            const commaIdx = fetched.dataUrl.indexOf(',');
            const b64 = commaIdx >= 0 ? fetched.dataUrl.slice(commaIdx + 1) : '';
            if (b64) {
              pendingImages.push({
                id: img.id,
                questionId: img.questionId,
                pageOrder: img.pageOrder,
                mimeType:
                  fetched.mimeType === 'image/png' || fetched.mimeType === 'image/webp'
                    ? fetched.mimeType
                    : 'image/jpeg',
                originalName: img.originalName || fetched.fileName,
                base64Data: b64,
              });
            }
          }
        } catch (driveErr) {
          console.warn('Could not fetch Drive image for regrade:', driveId, driveErr);
        }
      } else if (img.url && img.url.startsWith('data:image/')) {
        const commaIdx = img.url.indexOf(',');
        const b64 = commaIdx >= 0 ? img.url.slice(commaIdx + 1) : '';
        if (b64) {
          pendingImages.push({
            id: img.id,
            questionId: img.questionId,
            pageOrder: img.pageOrder,
            mimeType: img.mimeType === 'image/png' ? 'image/png' : 'image/jpeg',
            originalName: img.originalName || 'trang.jpg',
            base64Data: b64,
          });
        }
      }
    }
  }

  const hasTypedText = Object.values(sub.typedAnswers || {}).some(
    (v) => typeof v === 'string' && v.trim().length > 0
  );
  if (pendingImages.length === 0 && !hasTypedText) {
    throw new Error(
      'Ảnh bài làm của kỳ thi này đã được dọn sau khi kết thúc thi và bài không có phần gõ chữ, nên hệ thống chặn chấm lại để tránh ghi 0 điểm.'
    );
  }

  type RegradeServerResponse = {
    status: 'awaiting_confirmation' | 'needs_teacher_review' | 'error';
    progressStep: number;
    progressMessage: string;
    ocrResult?: OcrResult | null;
    aiResult: GradingResult | null;
    aiScores: {
      reading: number | null;
      paragraph: number | null;
      essay: number | null;
      total: number | null;
    };
    errorMessage: string | null;
    queuedForRetry?: boolean;
    retryReason?: string | null;
  };

  let aiOutcome: RegradeServerResponse;
  try {
    aiOutcome = await rawServerJson<RegradeServerResponse>('/api/ai/regrade-submission', {
      method: 'POST',
      timeoutMs: 52000,
      body: JSON.stringify({
        className: sub.className,
        studentName: sub.studentName,
        exam: {
          id: examObj.id,
          title: examObj.title,
          fullText: examObj.fullText,
          questions: sanitizeQuestions(examObj.questions),
        },
        rubricText,
        encryptedRubric: examObj.encryptedRubric || '',
        typedAnswers: sub.typedAnswers || {},
        ocrResult: sub.ocrResult || null,
        pendingImages: pendingImages.map((img) => ({
          id: img.id,
          questionId: img.questionId,
          pageOrder: img.pageOrder,
          mimeType: img.mimeType,
          originalName: img.originalName,
          base64Data: img.base64Data,
        })),
      }),
    });
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err || '');
    if (/API_KEY_INVALID|PERMISSION_DENIED|GEMINI_API_KEY/i.test(rawMsg)) {
      throw err;
    }
    aiOutcome = {
      status: 'needs_teacher_review',
      progressStep: 2,
      progressMessage: 'AI vẫn đang nghẽn tạm thời.',
      aiResult: null,
      aiScores: { reading: null, paragraph: null, essay: null, total: null },
      errorMessage: 'AI gemini-4-hydrogen vẫn đang nghẽn tạm thời. Hệ thống đã dời lịch tự chấm lại thêm 60 phút.',
      queuedForRetry: true,
      retryReason: 'AI gemini-4-hydrogen vẫn đang nghẽn tạm thời. Hệ thống đã dời lịch tự chấm lại thêm 60 phút.',
    };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (aiOutcome.queuedForRetry) {
    const prevCount = Number(sub.aiRetryCount) || 0;
    const nextCount = isAutoRetry ? Math.min(5, prevCount + 1) : prevCount;
    const reachedLimit = nextCount >= MAX_AUTO_AI_RETRIES;
    const nextRetryAt = reachedLimit ? null : new Date(nowMs + AI_RETRY_INTERVAL_MS).toISOString();
    const reasonMsg = reachedLimit
      ? `Đã tự động thử chấm lại ${MAX_AUTO_AI_RETRIES} lần nhưng AI vẫn nghẽn. Giáo viên vui lòng bấm "Chấm lại ngay" hoặc "Chấm lại các bài bị nghẽn".`
      : clampOptStr(aiOutcome.retryReason || aiOutcome.errorMessage, 1000) ||
        'AI đang tạm nghẽn — đã hẹn tự động chấm lại sau 60 phút.';

    if (fsExists) {
      try {
        await updateDoc(subRef, {
          status: 'needs_teacher_review',
          progressStep: 2,
          progressMessage: clampStr(reasonMsg, 300),
          errorMessage: clampOptStr(reasonMsg, 1000),
          aiRetryPending: true,
          aiRetryCount: nextCount,
          nextAiRetryAt: nextRetryAt,
          lastAiRetryAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        if (!driveDoc) handleFirestoreError(err, OperationType.UPDATE, `submissions/${submissionId}`);
      }
    }

    invalidateAdminSubmissionsCache();
    return { ok: false, outcome: 'congested', message: reasonMsg };
  }

  const sanitizedAiScores = sanitizeScoreSummary(aiOutcome.aiScores);
  let savedRegradeToDrive = false;
  if (isDriveStorageConfigured()) {
    try {
      savedRegradeToDrive = await saveSubmissionToDriveViaAppsScript({
        id: sub.id,
        studentDocId: sub.studentDocId,
        studentId: sub.studentId,
        gradeLevel: sub.gradeLevel,
        className: sub.className,
        studentName: sub.studentName,
        examId: sub.examId,
        examTitle: sub.examTitle,
        status: aiOutcome.status,
        progressStep: 5,
        progressMessage: clampStr(aiOutcome.progressMessage || 'Đã chấm lại bằng AI gemini-4-hydrogen.', 300),
        submittedAt: sub.submittedAt,
        durationUsedSec: sub.durationUsedSec,
        typedAnswers: sub.typedAnswers,
        images: Array.isArray(sub.images) ? sub.images : [],
        ocrResult: aiOutcome.ocrResult ?? sub.ocrResult ?? null,
        aiResult: aiOutcome.aiResult ?? null,
        teacherAdjustedResult: sub.teacherAdjustedResult ?? null,
        aiScores: sanitizedAiScores,
        officialScores: sanitizeScoreSummary(sub.officialScores),
        confirmedBy: sub.confirmedBy ?? null,
        confirmedAt: sub.confirmedAt ?? null,
        adjustmentReason: sub.adjustmentReason ?? null,
        errorMessage: clampOptStr(aiOutcome.errorMessage, 1000),
        updatedAtIso: nowIso,
        gradingPdf: driveDoc?.gradingPdf ?? null,
        storageRepo: 'google_drive',
      });
    } catch {
      // Non-fatal
    }
  }

  if (fsExists) {
    try {
      await updateDoc(subRef, {
        status: aiOutcome.status,
        progressStep: 5,
        progressMessage: clampStr(aiOutcome.progressMessage || 'Đã chấm lại bằng AI gemini-4-hydrogen.', 300),
        ocrResult: aiOutcome.ocrResult ?? sub.ocrResult ?? null,
        aiResult: aiOutcome.aiResult ?? null,
        aiScores: sanitizedAiScores,
        errorMessage: clampOptStr(aiOutcome.errorMessage, 1000),
        aiRetryPending: false,
        aiRetryCount: isAutoRetry ? Math.min(5, (Number(sub.aiRetryCount) || 0) + 1) : Number(sub.aiRetryCount) || 0,
        nextAiRetryAt: null,
        lastAiRetryAt: nowIso,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      if (!savedRegradeToDrive) {
        handleFirestoreError(err, OperationType.UPDATE, `submissions/${submissionId}`);
      }
    }
  }

  invalidateAdminSubmissionsCache();
  void writeAuditLog(
    'teacher',
    getCurrentTeacherLabel(),
    isAutoRetry ? 'submission_auto_regraded' : 'submission_regraded',
    'submission',
    submissionId,
    {
      aiTotal: aiOutcome.aiScores?.total ?? null,
    }
  );

  return { ok: true, outcome: 'graded', aiTotal: aiOutcome.aiScores?.total ?? null };
}

export async function deleteSubmissionAdminFirestore(submissionId: string): Promise<{ ok: boolean }> {
  const [subSnapRes, pendingSnapRes, driveDocRes] = await Promise.allSettled([
    getDoc(doc(db, 'submissions', submissionId)),
    getDocs(query(collection(db, 'submissions', submissionId, 'pendingImages'), limit(25))),
    isDriveStorageConfigured() ? getSubmissionFromDriveViaAppsScript(submissionId) : Promise.resolve(null),
  ]);

  const fsSubData =
    subSnapRes.status === 'fulfilled' && subSnapRes.value.exists()
      ? (subSnapRes.value.data() as FirestoreSubmissionDoc)
      : null;
  const driveDoc = driveDocRes.status === 'fulfilled' ? driveDocRes.value : null;

  // Collect any Google Drive File IDs associated with this submission so we clean Drive storage too
  const driveFileIds = new Set<string>();
  for (const img of [...(fsSubData?.images || []), ...(driveDoc?.images || [])]) {
    const id = img.driveFileId || extractDriveFileIdFromUrl(img.url);
    if (id) driveFileIds.add(id);
  }
  if (driveDoc?.gradingPdf?.fileId) {
    driveFileIds.add(driveDoc.gradingPdf.fileId);
  }

  let deletedDrive = false;
  if (isDriveStorageConfigured() && (driveFileIds.size > 0 || Boolean(driveDoc))) {
    try {
      await deleteSubmissionFromDriveViaAppsScript(submissionId, Array.from(driveFileIds));
      deletedDrive = true;
    } catch (driveErr) {
      console.warn('Could not delete submission files from Google Drive:', driveErr);
    }
  }

  let deletedFirestore = false;
  try {
    const batch = writeBatch(db);
    if (pendingSnapRes.status === 'fulfilled') {
      for (const pDoc of pendingSnapRes.value.docs) {
        batch.delete(pDoc.ref);
      }
    }
    if (fsSubData) {
      const lookupId = makeSubmissionLookupId(fsSubData.className, fsSubData.studentId, fsSubData.examId);
      if (lookupId.length <= 128) {
        const lookupRef = doc(db, 'submissionLookups', lookupId);
        const lookupSnap = await getDoc(lookupRef).catch(() => null);
        if (lookupSnap && lookupSnap.exists() && (lookupSnap.data() as FirestoreSubmissionLookupDoc).submissionId === submissionId) {
          batch.delete(lookupRef);
        }
      }
    }
    batch.delete(doc(db, 'submissions', submissionId, 'private', 'teacher'));
    batch.delete(doc(db, 'submissions', submissionId));
    await batch.commit();
    deletedFirestore = true;
  } catch (err) {
    if (!deletedDrive) {
      handleFirestoreError(err, OperationType.DELETE, `submissions/${submissionId}`);
    }
  }

  invalidateAdminSubmissionsCache();
  if (deletedFirestore) {
    void writeAuditLog('teacher', getCurrentTeacherLabel(), 'submission_deleted', 'submission', submissionId);
  }
  return { ok: true };
}

export async function auditEmptyImageSubmissionsAdminFirestore(
  submissionIds: string[]
): Promise<string[]> {
  const uniqueIds = Array.from(new Set(submissionIds.map((x) => String(x || '').trim()).filter(Boolean)));
  const emptyIds: string[] = [];
  for (const id of uniqueIds) {
    try {
      const snap = await getDocs(query(collection(db, 'submissions', id, 'pendingImages'), limit(5)));
      const hasValidBase64 = snap.docs.some((d) => {
        const b64 = String((d.data() as PendingImageDoc)?.base64Data || '');
        return b64.length >= 20;
      });
      if (!hasValidBase64) {
        emptyIds.push(id);
      }
    } catch {
      // Skip if unreadable
    }
  }
  return emptyIds;
}

export async function syncDriveGradesToFirestoreAdminFirestore(): Promise<{
  syncedCount: number;
  totalDriveSubmissions: number;
}> {
  if (!isDriveStorageConfigured()) {
    throw new Error('Chưa cấu hình đường dẫn Web App Google Apps Script (/exec).');
  }
  const driveSubs = await listSubmissionsFromDriveViaAppsScript();
  let syncedCount = 0;

  for (const drSummary of driveSubs) {
    try {
      const subRef = doc(db, 'submissions', drSummary.id);
      const snap = await getDoc(subRef);
      const fsData = snap.exists() ? (snap.data() as FirestoreSubmissionDoc) : null;
      const driveIsConfirmed = drSummary.status === 'confirmed';
      const fsIsConfirmed = fsData?.status === 'confirmed';
      const fsMissingFeedback = Boolean(
        driveIsConfirmed &&
        fsData &&
        !fsData.teacherAdjustedResult &&
        !fsData.aiResult
      );
      const shouldPush =
        !fsData ||
        (driveIsConfirmed && !fsIsConfirmed) ||
        fsMissingFeedback ||
        Boolean(drSummary.confirmedAt && (!fsData.confirmedAt || drSummary.confirmedAt > fsData.confirmedAt));

      if (!shouldPush) continue;

      const fullDrive = (await getSubmissionFromDriveViaAppsScript(drSummary.id)) || drSummary;

      const batch = writeBatch(db);
      const officialScores = sanitizeScoreSummary(fullDrive.officialScores);
      if (!fsData) {
        batch.set(subRef, {
          ...driveRecordToFirestoreSubmissionDoc(fullDrive),
          officialScores,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(subRef, {
          status: fullDrive.status,
          officialScores,
          ocrResult: fullDrive.ocrResult ?? fsData.ocrResult ?? null,
          aiResult: fullDrive.aiResult ?? fsData.aiResult ?? null,
          teacherAdjustedResult:
            fullDrive.teacherAdjustedResult ?? fsData.teacherAdjustedResult ?? null,
          confirmedBy: fullDrive.confirmedBy ?? fsData.confirmedBy ?? null,
          confirmedAt: fullDrive.confirmedAt ?? fsData.confirmedAt ?? null,
          adjustmentReason: fullDrive.adjustmentReason ?? fsData.adjustmentReason ?? null,
          updatedAt: serverTimestamp(),
        });
      }

      const lookupId = makeSubmissionLookupId(fullDrive.className, fullDrive.studentId, fullDrive.examId);
      if (lookupId.length <= 128) {
        const lookupRef = doc(db, 'submissionLookups', lookupId);
        const lookupSnap = await getDoc(lookupRef).catch(() => null);
        if (lookupSnap && lookupSnap.exists()) {
          batch.update(lookupRef, {
            submissionId: fullDrive.id,
            studentName: clampStr(fullDrive.studentName, 170),
            examTitle: clampStr(fullDrive.examTitle, 380),
            status: fullDrive.status,
            officialTotal: officialScores.total,
            submittedAt: clampStr(fullDrive.submittedAt, 64),
            confirmedAt: fullDrive.confirmedAt ?? null,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(lookupRef, {
            submissionId: fullDrive.id,
            className: normalizeClassCode(fullDrive.className),
            studentId: Math.max(1, Math.round(Number(fullDrive.studentId) || 1)),
            studentName: clampStr(fullDrive.studentName, 170),
            examId: fullDrive.examId,
            examTitle: clampStr(fullDrive.examTitle, 380),
            status: fullDrive.status,
            officialTotal: officialScores.total,
            submittedAt: clampStr(fullDrive.submittedAt, 64),
            confirmedAt: fullDrive.confirmedAt ?? null,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }

      await batch.commit();
      syncedCount++;
    } catch (err) {
      console.warn('Could not sync Drive submission to Firestore:', drSummary.id, err);
    }
  }

  invalidateAdminSubmissionsCache();
  return { syncedCount, totalDriveSubmissions: driveSubs.length };
}

// ============================================================================
// 3. GRADEBOOK, ANALYTICS, AUDIT LOGS, EXCEL EXPORT & BACKUP
// ============================================================================

function toDisplayStatus(
  subStatus: SubmissionStatus | null,
  officialScore: number | null
): GradebookRow['displayStatus'] {
  if (!subStatus) return 'Chưa thi';
  if (subStatus === 'confirmed' && officialScore !== null) return 'Đã xác nhận';
  if (subStatus === 'needs_teacher_review' || subStatus === 'error') return 'Cần GV kiểm tra';
  if (subStatus === 'awaiting_confirmation') return 'Chờ xác nhận';
  return 'Đang chấm';
}

export async function getClassExamGradebookFirestore(
  className: string,
  examId: string
): Promise<{ rows: GradebookRow[]; stats: ClassExamStats }> {
  const cleanClass = normalizeClassCode(className);
  const [{ students }, allSubs] = await Promise.all([
    getPublicStudentsByClassFirestore(cleanClass),
    fetchAllAdminSubmissions(),
  ]);

  const subsForClassExam = allSubs.filter(
    (s) => s.className === cleanClass && s.examId === examId
  );

  // Pick latest submission per student
  const latestByStudent = new Map<number, FirestoreSubmissionDoc>();
  for (const s of subsForClassExam) {
    if (!latestByStudent.has(s.studentId)) {
      latestByStudent.set(s.studentId, s);
    }
  }

  const rows: GradebookRow[] = students.map((stu, idx) => {
    const sub = latestByStudent.get(stu.id) || null;
    const officialScore = sub?.officialScores?.total ?? null;
    const aiScore = sub?.aiScores?.total ?? null;
    return {
      stt: stu.orderIndex || idx + 1,
      studentId: stu.id,
      fullName: stu.fullName,
      className: cleanClass,
      submissionId: sub?.id || null,
      submissionStatus: sub?.status || null,
      aiScore,
      officialScore,
      displayStatus: toDisplayStatus(sub?.status || null, officialScore),
      submittedAt: sub?.submittedAt || null,
      confirmedAt: sub?.confirmedAt || null,
    };
  });

  const submittedRows = rows.filter((r) => r.submissionId !== null);
  const confirmedScores = rows
    .map((r) => r.officialScore)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

  const stats: ClassExamStats = {
    totalStudents: rows.length,
    submittedCount: submittedRows.length,
    notSubmittedCount: rows.length - submittedRows.length,
    gradingCount: rows.filter((r) => r.displayStatus === 'Đang chấm').length,
    awaitingConfirmationCount: rows.filter(
      (r) => r.displayStatus === 'Chờ xác nhận' || r.displayStatus === 'Cần GV kiểm tra'
    ).length,
    confirmedCount: rows.filter((r) => r.displayStatus === 'Đã xác nhận').length,
    averageOfficialScore:
      confirmedScores.length > 0
        ? Math.round((confirmedScores.reduce((a, b) => a + b, 0) / confirmedScores.length) * 100) / 100
        : null,
    highestOfficialScore: confirmedScores.length > 0 ? Math.max(...confirmedScores) : null,
    lowestOfficialScore: confirmedScores.length > 0 ? Math.min(...confirmedScores) : null,
  };

  return { rows, stats };
}

export async function getClassSummaryGradebookFirestore(className: string): Promise<{
  exams: Array<{ id: string; examNumber: number; title: string }>;
  rows: SummaryGradebookRow[];
}> {
  const cleanClass = normalizeClassCode(className);
  const [classes, allExams, { students }, allSubs] = await Promise.all([
    fetchAllAdminClasses(),
    fetchAllAdminExams(),
    getPublicStudentsByClassFirestore(cleanClass),
    fetchAllAdminSubmissions(),
  ]);

  const cls = classes.find((c) => c.name === cleanClass);
  const gradeLevel = cls?.gradeLevel ?? inferGradeLevelFromClassName(cleanClass);
  const gradeExams = allExams
    .filter((e) => e.gradeLevel === gradeLevel)
    .sort((a, b) => a.examNumber - b.examNumber);

  const classSubs = allSubs.filter((s) => s.className === cleanClass);
  const latestMap = new Map<string, FirestoreSubmissionDoc>();
  for (const s of classSubs) {
    const key = `${s.studentId}__${s.examId}`;
    if (!latestMap.has(key)) latestMap.set(key, s);
  }

  const rows: SummaryGradebookRow[] = students.map((stu, idx) => {
    const scoresByExam: Record<string, number | null> = {};
    for (const exam of gradeExams) {
      const sub = latestMap.get(`${stu.id}__${exam.id}`);
      scoresByExam[exam.id] = sub?.officialScores?.total ?? null;
    }
    return {
      stt: stu.orderIndex || idx + 1,
      studentId: stu.id,
      fullName: stu.fullName,
      className: cleanClass,
      scoresByExam,
    };
  });

  return {
    exams: gradeExams.map((e) => ({ id: e.id, examNumber: e.examNumber, title: e.title })),
    rows,
  };
}

export async function getTeacherAnalyticsFirestore(): Promise<{ analytics: AnalyticsSummary }> {
  const [classes, exams, submissions] = await Promise.all([
    fetchAllAdminClasses(),
    fetchAllAdminExams(),
    fetchAllAdminSubmissions(),
  ]);

  const avg = (nums: number[]): number | null =>
    nums.length > 0 ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100 : null;

  const byClass = classes.map((cls) => {
    const subs = submissions.filter((s) => s.className === cls.name);
    const confirmed = subs.filter((s) => s.status === 'confirmed' && s.officialScores?.total !== null);
    return {
      className: cls.name,
      gradeLevel: cls.gradeLevel,
      totalStudents: cls.studentCount,
      submittedCount: subs.length,
      confirmedCount: confirmed.length,
      averageOfficialScore: avg(confirmed.map((s) => Number(s.officialScores.total))),
    };
  });

  const byExam = exams.map((exam) => {
    const subs = submissions.filter((s) => s.examId === exam.id);
    const confirmed = subs.filter((s) => s.status === 'confirmed' && s.officialScores?.total !== null);
    return {
      examId: exam.id,
      gradeLevel: exam.gradeLevel,
      examTitle: exam.title,
      submittedCount: subs.length,
      confirmedCount: confirmed.length,
      averageOfficialScore: avg(confirmed.map((s) => Number(s.officialScores.total))),
    };
  });

  const confirmedSubs = submissions.filter((s) => s.status === 'confirmed');
  const scoreSource = confirmedSubs.length > 0 ? confirmedSubs : submissions;
  const readingScores = scoreSource
    .map((s) => s.officialScores?.reading ?? s.aiScores?.reading)
    .filter((v): v is number => typeof v === 'number');
  const paragraphScores = scoreSource
    .map((s) => s.officialScores?.paragraph ?? s.aiScores?.paragraph)
    .filter((v): v is number => typeof v === 'number');
  const essayScores = scoreSource
    .map((s) => s.officialScores?.essay ?? s.aiScores?.essay)
    .filter((v): v is number => typeof v === 'number');

  const commonWeakQuestions = QUESTION_DEFINITIONS.map((def) => {
    const scores: number[] = [];
    const maxScores: number[] = [];
    const issues: string[] = [];
    for (const sub of scoreSource) {
      const res = sub.teacherAdjustedResult || sub.aiResult;
      const q = res?.questions?.find((item) => item.questionId === def.id);
      if (q) {
        scores.push(Number(q.score) || 0);
        maxScores.push(Number(q.maxScore) || def.defaultMaxScore);
        if (q.improvements && issues.length < 3) {
          issues.push(q.improvements);
        }
      }
    }
    const avgScore = avg(scores) ?? 0;
    const avgMax = avg(maxScores) ?? def.defaultMaxScore;
    return {
      questionId: def.id,
      label: def.label,
      averageRatio: avgMax > 0 ? Math.round((avgScore / avgMax) * 100) / 100 : 0,
      averageScore: avgScore,
      maxScore: avgMax,
      sampleCount: scores.length,
      frequentIssues: issues,
    };
  }).sort((a, b) => a.averageRatio - b.averageRatio);

  return {
    analytics: {
      byClass,
      byExam,
      bySection: {
        readingAvg: avg(readingScores),
        paragraphAvg: avg(paragraphScores),
        essayAvg: avg(essayScores),
      },
      commonWeakQuestions,
    },
  };
}

export async function listAuditLogsFirestore(): Promise<{ logs: AuditLogEntry[] }> {
  try {
    const snap = await getDocs(query(collection(db, 'auditLogs'), limit(100)));
    const logs: AuditLogEntry[] = snap.docs
      .map((s) => {
        const d = s.data();
        return {
          id: Number(d.numericId) || 1,
          actorType: (d.actorType || 'teacher') as AuditLogEntry['actorType'],
          actorName: String(d.actorName || ''),
          action: String(d.action || ''),
          targetType: d.targetType ?? null,
          targetId: d.targetId ?? null,
          details: d.details ?? null,
          createdAt: timestampToIso(d.createdAt),
        };
      })
      .sort((a, b) => b.id - a.id);
    return { logs };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'auditLogs');
  }
}

export async function downloadGradebookExcelFirestore(
  url: string,
  fallbackFilename: string
): Promise<void> {
  const queryPart = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
  const qs = new URLSearchParams(queryPart);
  const className = normalizeClassCode(qs.get('className') || '');
  const mode = qs.get('mode') === 'exam' ? 'exam' : 'summary';
  const examId = qs.get('examId') || '';

  let payload: Record<string, unknown>;
  if (mode === 'exam' && examId) {
    const [{ rows }, exams] = await Promise.all([
      getClassExamGradebookFirestore(className, examId),
      fetchAllAdminExams(),
    ]);
    const exam = exams.find((e) => e.id === examId);
    payload = {
      mode: 'exam',
      className,
      examTitle: exam?.title || examId,
      examNumber: exam?.examNumber || 1,
      rows,
    };
  } else {
    const { exams, rows } = await getClassSummaryGradebookFirestore(className);
    payload = {
      mode: 'summary',
      className,
      examIds: exams.map((e) => ({ id: e.id, examNumber: e.examNumber })),
      rows,
    };
  }

  const response = await fetch('/api/ai/export-excel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    let msg = 'Không thể xuất tệp Excel.';
    try {
      const json = await response.json();
      if (json?.error) msg = json.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="([^"]+)"/i);
  const filename = match ? match[1] : fallbackFilename;

  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export async function downloadBackupJsonFirestore(fallbackFilename: string): Promise<void> {
  const [settings, classes, exams, submissions] = await Promise.all([
    getSettingsDoc(),
    fetchAllAdminClasses(),
    fetchAllAdminExams(),
    fetchAllAdminSubmissions(),
  ]);

  const studentSnap = await getDocs(query(collection(db, 'students'), limit(500)));
  const students = studentSnap.docs.map((s) => s.data());

  const backup = {
    exportedAt: new Date().toISOString(),
    source: 'Firebase Firestore',
    school: settings.schoolName || SCHOOL_NAME,
    schoolYear: settings.schoolYear || SCHOOL_YEAR,
    classes,
    students,
    exams,
    submissions,
  };

  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: 'application/json; charset=utf-8',
  });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fallbackFilename || `SaoLuu_NguVan_Firestore_${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

// ============================================================================
// 4. ONE-CLICK LOCAL SQLITE -> FIRESTORE MIGRATION HELPER
// ============================================================================

export interface LocalSeedCheckResult {
  available: boolean;
  classesCount: number;
  studentsCount: number;
  examsCount: number;
}

export async function checkLocalSeedAvailable(): Promise<LocalSeedCheckResult> {
  try {
    const res = await rawServerJson<{
      available: boolean;
      classes?: unknown[];
      students?: unknown[];
      exams?: unknown[];
    }>('/api/local-seed-export');
    return {
      available: Boolean(res.available),
      classesCount: res.classes?.length || 0,
      studentsCount: res.students?.length || 0,
      examsCount: res.exams?.length || 0,
    };
  } catch {
    return { available: false, classesCount: 0, studentsCount: 0, examsCount: 0 };
  }
}

export async function syncLocalSqliteSeedToFirestore(): Promise<{
  classesSynced: number;
  studentsSynced: number;
  examsSynced: number;
}> {
  const seed = await rawServerJson<{
    available: boolean;
    wordFilename?: string | null;
    declaredExamCountInTitle?: number | null;
    isActive?: boolean;
    classes: Array<{
      name: string;
      gradeLevel: number;
      sortOrder: number;
      sourceFilename: string | null;
    }>;
    students: Array<{
      id: number;
      className: string;
      orderIndex: number;
      fullName: string;
    }>;
    exams: Array<{
      id: string;
      gradeLevel: number;
      examNumber: number;
      title: string;
      fullText: string;
      readingPassage: string;
      questions: ExamQuestion[];
      isValid: boolean;
      hasRubric: boolean;
      rubricText: string;
      encryptedRubric: string;
      sourceFilename: string;
    }>;
  }>('/api/local-seed-export');

  if (!seed.available) {
    throw new Error('Không tìm thấy dữ liệu cục bộ để đồng bộ.');
  }

  // Count students per class
  const countByClass = new Map<string, number>();
  for (const s of seed.students) {
    const cls = normalizeClassCode(s.className);
    countByClass.set(cls, (countByClass.get(cls) || 0) + 1);
  }

  // Batch 1: Classes + Students (chunked <= 400 ops per batch)
  const ops: Array<() => Promise<void>> = [];

  try {
    const classBatch = writeBatch(db);
    for (const c of seed.classes) {
      const code = normalizeClassCode(c.name);
      const ref = doc(db, 'classes', code);
      const snap = await getDoc(ref);
      const stuCount = countByClass.get(code) || 0;
      if (snap.exists()) {
        classBatch.update(ref, {
          gradeLevel: normalizeGradeLevel(c.gradeLevel, inferGradeLevelFromClassName(code)),
          sortOrder: Number(c.sortOrder) || 1,
          sourceFilename: clampOptStr(c.sourceFilename, 255),
          studentCount: Math.min(200, stuCount),
          isPublic: true,
          updatedAt: serverTimestamp(),
        });
      } else {
        classBatch.set(ref, {
          name: code,
          gradeLevel: normalizeGradeLevel(c.gradeLevel, inferGradeLevelFromClassName(code)),
          sortOrder: Number(c.sortOrder) || 1,
          sourceFilename: clampOptStr(c.sourceFilename, 255),
          studentCount: Math.min(200, stuCount),
          isPublic: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    await classBatch.commit();

    // Sync students in chunks of 300
    for (let i = 0; i < seed.students.length; i += 300) {
      const chunk = seed.students.slice(i, i + 300);
      const batch = writeBatch(db);
      for (const s of chunk) {
        const cls = normalizeClassCode(s.className);
        const stuDocId = `${cls}_${String(s.orderIndex).padStart(3, '0')}_${s.id}`;
        const ref = doc(db, 'students', stuDocId);
        const snap = await getDoc(ref);
        const gradeLevel = inferGradeLevelFromClassName(cls);
        if (snap.exists()) {
          batch.update(ref, {
            className: cls,
            gradeLevel,
            orderIndex: Math.max(1, Math.min(200, Number(s.orderIndex) || 1)),
            fullName: clampStr(s.fullName, 120),
            isPublic: true,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(ref, {
            numericId: Math.max(1, Number(s.id) || i + 1),
            className: cls,
            gradeLevel,
            orderIndex: Math.max(1, Math.min(200, Number(s.orderIndex) || 1)),
            fullName: clampStr(s.fullName, 120),
            isPublic: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
      }
      await batch.commit();
    }

    // Sync exams + teacher-only rubrics
    const examBatch = writeBatch(db);
    for (const e of seed.exams) {
      const examRef = doc(db, 'exams', e.id);
      const rubricRef = doc(db, 'examRubrics', e.id);
      const [examSnap, rubricSnap] = await Promise.all([getDoc(examRef), getDoc(rubricRef)]);
      const gradeLevel = normalizeGradeLevel(e.gradeLevel, 7);
      const rubricText = clampStr(e.rubricText || '', 60000);

      const examFields = {
        gradeLevel,
        examNumber: Math.max(1, Math.min(50, Number(e.examNumber) || 1)),
        title: clampStr(e.title, 300),
        fullText: clampStr(e.fullText, 50000),
        readingPassage: clampStr(e.readingPassage, 35000),
        questions: sanitizeQuestions(e.questions),
        isValid: Boolean(e.isValid),
        hasRubric: rubricText.trim().length > 0,
        encryptedRubric: clampStr(e.encryptedRubric || '', 90000),
        sourceFilename: clampStr(e.sourceFilename || 'de-ngu-van.docx', 255),
        isPublished: true,
        updatedAt: serverTimestamp(),
      };

      if (examSnap.exists()) {
        examBatch.update(examRef, examFields);
      } else {
        examBatch.set(examRef, {
          id: e.id,
          ...examFields,
          createdAt: serverTimestamp(),
        });
      }

      if (rubricSnap.exists()) {
        examBatch.update(rubricRef, {
          gradeLevel,
          examNumber: examFields.examNumber,
          rubricText,
          sourceFilename: examFields.sourceFilename,
          updatedAt: serverTimestamp(),
        });
      } else {
        examBatch.set(rubricRef, {
          examId: e.id,
          gradeLevel,
          examNumber: examFields.examNumber,
          rubricText,
          sourceFilename: examFields.sourceFilename,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    await examBatch.commit();

    // Activate settings/public if we synced valid exams and students
    await upsertSettingsDoc({
      wordFilename: seed.wordFilename || null,
      declaredExamCountInTitle: seed.declaredExamCountInTitle ?? null,
      isActive: seed.exams.length > 0 && seed.students.length > 0,
      confirmedAt: new Date().toISOString(),
      confirmedBy: getCurrentTeacherLabel(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'local-seed-sync');
  }

  void ops;
  invalidateSettingsCaches();
  invalidateClassAndStudentCaches();
  invalidateExamCaches();
  await writeAuditLog('teacher', getCurrentTeacherLabel(), 'local_seed_synced_to_firestore', 'system', 'seed', {
    classes: seed.classes.length,
    students: seed.students.length,
    exams: seed.exams.length,
  });

  return {
    classesSynced: seed.classes.length,
    studentsSynced: seed.students.length,
    examsSynced: seed.exams.length,
  };
}
