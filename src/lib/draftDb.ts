import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { ClassName, QuestionId } from '../types.ts';
import { detectImageOrientation90, renderRotatedCanvasIfNeeded } from './geminiManualBridge.ts';

export interface DraftImageItem {
  id: string;
  blob: Blob;
  name: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
  pageOrder: number;
}

export interface DraftDocumentItem {
  id: string;
  blob: Blob;
  name: string;
  mimeType: string;
  sizeBytes: number;
  kind: 'word' | 'pdf';
}

export interface StudentDraft {
  key: 'current';
  className: ClassName;
  studentId: number;
  studentName: string;
  examId: string;
  examTitle: string;
  clientSubmissionKey: string;
  remainingSeconds: number;
  typedAnswers: Record<QuestionId, string>;
  imagesByQuestion: Record<QuestionId, DraftImageItem[]>;
  documentsByQuestion?: Record<QuestionId, DraftDocumentItem[]>;
  fullPaperImages?: DraftImageItem[];
  documentFiles?: DraftDocumentItem[];
  updatedAt: string;
}

export interface StudentReceiptRecord {
  submissionId: string;
  accessToken: string;
  className: ClassName;
  studentName: string;
  examId: string;
  examTitle: string;
  submittedAt: string;
  storageMode?: 'firestore' | 'sheets_fallback';
  fallbackMessage?: string;
}

interface NguVan7DB extends DBSchema {
  drafts: {
    key: string;
    value: StudentDraft;
  };
  receipts: {
    key: string;
    value: StudentReceiptRecord;
  };
}

let dbPromise: Promise<IDBPDatabase<NguVan7DB>> | null = null;

function getDraftDb(): Promise<IDBPDatabase<NguVan7DB>> {
  if (!dbPromise) {
    dbPromise = openDB<NguVan7DB>('nguvan7_student_store', 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('drafts')) {
          db.createObjectStore('drafts', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('receipts')) {
          db.createObjectStore('receipts', { keyPath: 'submissionId' });
        }
      },
    });
  }
  return dbPromise;
}

export async function saveStudentDraft(draft: StudentDraft): Promise<void> {
  const db = await getDraftDb();
  await db.put('drafts', { ...draft, key: 'current', updatedAt: new Date().toISOString() });
}

export async function loadStudentDraft(): Promise<StudentDraft | null> {
  const db = await getDraftDb();
  const found = await db.get('drafts', 'current');
  return found ?? null;
}

export async function clearStudentDraft(): Promise<void> {
  const db = await getDraftDb();
  await db.delete('drafts', 'current');
}

export async function saveSubmissionReceipt(receipt: StudentReceiptRecord): Promise<void> {
  const db = await getDraftDb();
  await db.put('receipts', receipt);
}

export async function listSubmissionReceipts(): Promise<StudentReceiptRecord[]> {
  const db = await getDraftDb();
  const all = await db.getAll('receipts');
  return all.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

export function createEmptyTypedAnswers(): Record<QuestionId, string> {
  return {
    reading_1: '',
    reading_2: '',
    reading_3: '',
    reading_4: '',
    writing_paragraph: '',
    writing_essay: '',
  };
}

export function createEmptyImagesMap(): Record<QuestionId, DraftImageItem[]> {
  return {
    reading_1: [],
    reading_2: [],
    reading_3: [],
    reading_4: [],
    writing_paragraph: [],
    writing_essay: [],
  };
}

export function createEmptyDocumentsMap(): Record<QuestionId, DraftDocumentItem[]> {
  return {
    reading_1: [],
    reading_2: [],
    reading_3: [],
    reading_4: [],
    writing_paragraph: [],
    writing_essay: [],
  };
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
const ALLOWED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

export async function compressImageForUpload(
  file: Blob,
  options: { maxWidth?: number; quality?: number } = {}
): Promise<{
  blob: Blob;
  mimeType: string;
  width: number;
  height: number;
} | null> {
  const maxDim = options.maxWidth ?? 1400;
  const primaryQuality = options.quality ?? 0.75;
  const mime = (file.type || 'image/jpeg').toLowerCase();

  return await new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const origW = img.naturalWidth;
      const origH = img.naturalHeight;
      if (origW < 120 || origH < 120) {
        URL.revokeObjectURL(url);
        resolve(null);
        return;
      }

      const rotatedDeg = detectImageOrientation90(img);
      const oriented = renderRotatedCanvasIfNeeded(img, rotatedDeg);
      const sourceW =
        oriented instanceof HTMLCanvasElement ? oriented.width : oriented.naturalWidth || oriented.width;
      const sourceH =
        oriented instanceof HTMLCanvasElement ? oriented.height : oriented.naturalHeight || oriented.height;

      const needsResize = sourceW > maxDim || sourceH > maxDim || rotatedDeg !== 0;
      const needsCompress = file.size > 260 * 1024 || rotatedDeg !== 0 || mime !== 'image/jpeg';
      if (!needsResize && !needsCompress) {
        URL.revokeObjectURL(url);
        resolve({ blob: file, mimeType: mime, width: sourceW, height: sourceH });
        return;
      }

      let targetW = sourceW;
      let targetH = sourceH;
      if (sourceW > maxDim || sourceH > maxDim) {
        const ratio = Math.min(maxDim / sourceW, maxDim / sourceH);
        targetW = Math.max(120, Math.round(sourceW * ratio));
        targetH = Math.max(120, Math.round(sourceH * ratio));
      }

      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        URL.revokeObjectURL(url);
        resolve({ blob: file, mimeType: mime, width: sourceW, height: sourceH });
        return;
      }
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(oriented, 0, 0, targetW, targetH);
      URL.revokeObjectURL(url);

      const qSteps = primaryQuality < 0.75 ? [primaryQuality] : [primaryQuality, 0.68];
      const tryQuality = (qList: number[], idx: number) => {
        const q = qList[idx];
        canvas.toBlob(
          (compressedBlob) => {
            if (!compressedBlob) {
              resolve({ blob: file, mimeType: mime, width: origW, height: origH });
              return;
            }
            if (compressedBlob.size <= 320 * 1024 || idx >= qList.length - 1) {
              resolve({
                blob: compressedBlob,
                mimeType: 'image/jpeg',
                width: targetW,
                height: targetH,
              });
            } else {
              tryQuality(qList, idx + 1);
            }
          },
          'image/jpeg',
          q
        );
      };
      tryQuality(qSteps, 0);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export async function validateAndPrepareImage(file: File | Blob, fallbackName = 'anh-bai-lam.jpg'): Promise<{
  ok: boolean;
  error?: string;
  item?: Omit<DraftImageItem, 'pageOrder'>;
}> {
  const mime = (file.type || 'image/jpeg').toLowerCase();
  if (!ALLOWED_TYPES.has(mime)) {
    return {
      ok: false,
      error: 'Định dạng ảnh không hỗ trợ. Vui lòng chọn ảnh JPG, PNG hoặc WEBP.',
    };
  }
  if (file.size === 0) {
    return { ok: false, error: 'Tệp ảnh bị rỗng, vui lòng chụp lại.' };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return {
      ok: false,
      error: 'Dung lượng ảnh vượt quá 10MB. Vui lòng chọn ảnh nhỏ hơn.',
    };
  }

  // Compress handwriting photos on-device to <= 1400px JPEG (0.75) -> ~150-250KB/page
  // for fast, resilient mobile uploads over Drive/Apps Script while keeping text sharp.
  const prepared = await compressImageForUpload(file, { maxWidth: 1400, quality: 0.75 });

  if (!prepared) {
    return {
      ok: false,
      error: 'Ảnh quá nhỏ hoặc không đọc được (tối thiểu 120×120px). Vui lòng chụp lại rõ nét.',
    };
  }

  const rawName = 'name' in file && file.name ? file.name : fallbackName;
  const name =
    prepared.mimeType === 'image/jpeg' && !/\.jpe?g$/i.test(rawName)
      ? rawName.replace(/\.[^.]+$/, '') + '.jpg'
      : rawName;
  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

  return {
    ok: true,
    item: {
      id,
      blob: prepared.blob,
      name,
      mimeType: prepared.mimeType,
      sizeBytes: prepared.blob.size,
      width: prepared.width,
      height: prepared.height,
    },
  };
}

const MAX_DOC_BYTES = 15 * 1024 * 1024; // 15MB

export function validateDocumentFile(file: File): {
  ok: boolean;
  error?: string;
  item?: DraftDocumentItem;
} {
  const lowerName = (file.name || '').toLowerCase();
  const mime = (file.type || '').toLowerCase();
  const isPdf = mime === 'application/pdf' || lowerName.endsWith('.pdf');
  const isWord =
    mime.includes('wordprocessingml') ||
    mime === 'application/msword' ||
    lowerName.endsWith('.docx') ||
    lowerName.endsWith('.doc');

  if (!isPdf && !isWord) {
    return {
      ok: false,
      error: 'Chỉ hỗ trợ đính kèm tệp Word (.docx, .doc) hoặc PDF (.pdf).',
    };
  }
  if (file.size === 0) {
    return { ok: false, error: 'Tệp đính kèm bị rỗng, vui lòng chọn lại.' };
  }
  if (file.size > MAX_DOC_BYTES) {
    return { ok: false, error: 'Dung lượng tệp vượt quá 15MB. Vui lòng chọn tệp nhỏ hơn.' };
  }

  const normalizedMime = isPdf
    ? 'application/pdf'
    : lowerName.endsWith('.doc')
      ? 'application/msword'
      : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  const id =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

  return {
    ok: true,
    item: {
      id,
      blob: file,
      name: file.name || (isPdf ? 'bai-lam.pdf' : 'bai-lam.docx'),
      mimeType: normalizedMime,
      sizeBytes: file.size,
      kind: isPdf ? 'pdf' : 'word',
    },
  };
}

export function formatVnScore(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '';
  return val.toFixed(2).replace('.', ',');
}

export function formatVnDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

// =============================================================================
// Temporary Grading PDF Cache (In-Memory LRU + IndexedDB, zero Save-As prompt)
// =============================================================================

export interface CachedGradingPdfRecord {
  submissionId: string;
  signature: string;
  blob: Blob;
  dataUrl: string;
  fileName: string;
  totalPages: number;
  photoPageCount: number;
  studentPdfPageCount: number;
  rotatedCount: number;
  croppedBlankPercent: number;
  byteSize: number;
  cachedAt: number;
}

const PDF_CACHE_DB_NAME = 'nguvan_teacher_pdf_cache_v1';
const PDF_CACHE_STORE = 'grading_pdfs';
const MAX_RAM_PDF_CACHE = 10;
const MAX_IDB_PDF_CACHE = 15;
const ramPdfCache = new Map<string, CachedGradingPdfRecord>();

function openPdfCacheDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(PDF_CACHE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PDF_CACHE_STORE)) {
        db.createObjectStore(PDF_CACHE_STORE, { keyPath: 'submissionId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Cannot open PDF cache DB'));
  });
}

function putRamPdfCache(record: CachedGradingPdfRecord) {
  if (ramPdfCache.has(record.submissionId)) {
    ramPdfCache.delete(record.submissionId);
  }
  ramPdfCache.set(record.submissionId, record);
  while (ramPdfCache.size > MAX_RAM_PDF_CACHE) {
    const oldestKey = ramPdfCache.keys().next().value;
    if (!oldestKey) break;
    ramPdfCache.delete(oldestKey);
  }
}

export async function getCachedGradingPdf(
  submissionId: string,
  expectedSignature: string
): Promise<CachedGradingPdfRecord | null> {
  if (!submissionId) return null;
  const inRam = ramPdfCache.get(submissionId);
  if (inRam && inRam.signature === expectedSignature && inRam.dataUrl) {
    putRamPdfCache(inRam); // refresh LRU
    return inRam;
  }

  try {
    const db = await openPdfCacheDb();
    const record = await new Promise<CachedGradingPdfRecord | null>((resolve) => {
      const tx = db.transaction(PDF_CACHE_STORE, 'readonly');
      const req = tx.objectStore(PDF_CACHE_STORE).get(submissionId);
      req.onsuccess = () => resolve((req.result as CachedGradingPdfRecord) || null);
      req.onerror = () => resolve(null);
    });
    if (record && record.signature === expectedSignature && record.dataUrl && record.blob) {
      putRamPdfCache(record);
      return record;
    }
  } catch {
    // Ignore IndexedDB unavailability
  }
  return null;
}

export async function saveCachedGradingPdf(record: CachedGradingPdfRecord): Promise<void> {
  if (!record.submissionId || !record.dataUrl) return;
  putRamPdfCache(record);
  try {
    const db = await openPdfCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(PDF_CACHE_STORE, 'readwrite');
      const store = tx.objectStore(PDF_CACHE_STORE);
      store.put(record);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const all = (getAllReq.result as CachedGradingPdfRecord[]) || [];
        if (all.length > MAX_IDB_PDF_CACHE) {
          all.sort((a, b) => (a.cachedAt || 0) - (b.cachedAt || 0));
          const excess = all.length - MAX_IDB_PDF_CACHE;
          for (let i = 0; i < excess; i++) {
            if (all[i]?.submissionId && all[i].submissionId !== record.submissionId) {
              store.delete(all[i].submissionId);
            }
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // RAM cache still holds the entry even if IndexedDB fails
  }
}

export async function deleteCachedGradingPdf(submissionId: string): Promise<void> {
  if (!submissionId) return;
  ramPdfCache.delete(submissionId);
  try {
    const db = await openPdfCacheDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(PDF_CACHE_STORE, 'readwrite');
      tx.objectStore(PDF_CACHE_STORE).delete(submissionId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore storage error
  }
}

