import type {
  DriveGradingPdfMeta,
  GradeHistoryEntry,
  GradingResult,
  OcrResult,
  QuestionId,
  SubmissionAttachmentScope,
  SubmissionImageMeta,
  SubmissionStatus,
} from '../types.ts';

/**
 * HARDCODED GOOGLE APPS SCRIPT WEB APP URL (/exec)
 * - Tuyệt đối KHÔNG đọc/ghi đường dẫn này từ Firestore để tránh lỗi hết quota.
 * - Đường dẫn Web App trên tài khoản Google Drive dùng làm kho lưu trữ (thuyloi1979@gmail.com)
 *   đã gắn cứng trực tiếp vào mã nguồn để mọi học sinh & giáo viên tự động dùng chung.
 */
export const DEFAULT_DRIVE_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbxE9ppD2lAzvuM5bCFVOYexxx8BOnO39xPJdXjDZnHGUpiaABeYs9ynPVjSgXCnwfUJQw/exec';

const LEGACY_DRIVE_SCRIPT_URL =
  'https://script.google.com/macros/s/AKfycbylEi-EeSz5ZaMyqOTUzUe_KrM-AvCXOdF1w5dxPGxHH2JYfipYbs60-r3-ZI5qmQ/exec';

export const DRIVE_STORAGE_ENABLED_BY_DEFAULT = true;
export const DRIVE_ROOT_FOLDER_NAME = 'Kho_Bai_Lam_NguVan7';

const LOCAL_DRIVE_URL_OVERRIDE_KEY = 'nguvan_drive_script_url_override_v1';
const RETRY_DELAYS_MS = [2000, 5000, 9000] as const; // Exponential Backoff: 2s -> 5s -> 9s (+ jitter)

// Session cache for Drive file fetches so opening modals / building PDFs never double-fetches
const driveFileCache = new Map<string, { blob: Blob; dataUrl: string; mimeType: string; fileName: string }>();
const MAX_DRIVE_CACHE_ENTRIES = 60;

export function sanitizeDriveScriptUrl(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'script.google.com' || parsed.hostname === 'script.googleusercontent.com')
    ) {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed URL
  }
  return '';
}

export function getLocalDriveScriptUrlOverride(): string {
  if (typeof window === 'undefined') return '';
  try {
    const saved = sanitizeDriveScriptUrl(window.localStorage.getItem(LOCAL_DRIVE_URL_OVERRIDE_KEY));
    if (saved && saved === LEGACY_DRIVE_SCRIPT_URL) {
      window.localStorage.removeItem(LOCAL_DRIVE_URL_OVERRIDE_KEY);
      return '';
    }
    return saved;
  } catch {
    return '';
  }
}

export function saveLocalDriveScriptUrlOverride(rawUrl: string): string {
  const clean = sanitizeDriveScriptUrl(rawUrl);
  if (typeof window !== 'undefined') {
    try {
      if (clean) {
        window.localStorage.setItem(LOCAL_DRIVE_URL_OVERRIDE_KEY, clean);
      } else {
        window.localStorage.removeItem(LOCAL_DRIVE_URL_OVERRIDE_KEY);
      }
    } catch {
      // Ignore storage quota errors
    }
  }
  return clean;
}

export function getEffectiveDriveScriptUrl(): string {
  const override = getLocalDriveScriptUrlOverride();
  if (override) return override;
  return sanitizeDriveScriptUrl(DEFAULT_DRIVE_SCRIPT_URL);
}

export function isDriveStorageConfigured(): boolean {
  return DRIVE_STORAGE_ENABLED_BY_DEFAULT && Boolean(getEffectiveDriveScriptUrl());
}

export function getDriveDirectViewUrl(fileId: string): string {
  return `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w2400`;
}

export function extractDriveFileIdFromUrl(url: string | null | undefined): string | null {
  const raw = String(url || '').trim();
  if (!raw || raw.startsWith('data:') || raw.startsWith('blob:')) return null;
  try {
    const parsed = new URL(raw);
    if (
      !parsed.hostname.includes('drive.google.com') &&
      !parsed.hostname.includes('googleusercontent.com')
    ) {
      return null;
    }
    const idParam = parsed.searchParams.get('id');
    if (idParam) return idParam;
    const dMatch = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
    if (dMatch) return dMatch[1];
  } catch {
    // Ignore non-URL strings
  }
  return null;
}

export function isExternalHttpUrl(url: string | null | undefined): boolean {
  return /^https?:\/\//i.test(String(url || '').trim());
}

function stripDataUrlPrefix(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (trimmed.startsWith('data:')) {
    const comma = trimmed.indexOf(',');
    return comma >= 0 ? trimmed.slice(comma + 1) : '';
  }
  return trimmed;
}

async function blobToBase64Raw(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Không thể đọc dữ liệu tệp để tải lên Drive.'));
    reader.readAsDataURL(blob);
  });
}

function base64ToBlob(base64Data: string, mimeType: string): Blob {
  const bin = atob(base64Data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType || 'application/octet-stream' });
}

function sleepWithJitter(baseDelayMs: number): Promise<void> {
  const jitter = Math.floor(Math.random() * 550);
  return new Promise((resolve) => setTimeout(resolve, baseDelayMs + jitter));
}

function isUnknownAppsScriptActionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /thao tac khong hop le|unknown action/i.test(msg);
}

/**
 * Simple CORS-safe POST (Content-Type: text/plain;charset=utf-8)
 * so Google Apps Script Web App never blocks on OPTIONS preflight.
 */
async function postAppsScriptJson<T>(
  payload: Record<string, unknown>,
  options?: { scriptUrl?: string; timeoutMs?: number }
): Promise<T> {
  const targetUrl = sanitizeDriveScriptUrl(options?.scriptUrl) || getEffectiveDriveScriptUrl();
  if (!targetUrl) {
    throw new Error('Chưa gắn đường dẫn Web App Google Apps Script (/exec).');
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = options?.timeoutMs ?? 28000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify(payload),
      redirect: 'follow',
      signal: controller ? controller.signal : undefined,
    });

    const text = await res.text();
    let data: (T & { ok?: boolean; error?: string }) | null = null;
    try {
      data = JSON.parse(text) as T & { ok?: boolean; error?: string };
    } catch {
      throw new Error(
        `Google Apps Script trả về dữ liệu không hợp lệ (HTTP ${res.status}). Hãy kiểm tra quyền truy cập "Bất kỳ ai (Anyone)" và đường dẫn /exec.`
      );
    }

    if (!res.ok || !data || data.ok === false) {
      throw new Error(
        (data && typeof data.error === 'string' && data.error) ||
          `Google Apps Script báo lỗi (HTTP ${res.status}).`
      );
    }
    return data;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error('Kết nối Google Drive quá thời gian chờ. Hệ thống tự chuyển sang dự phòng.');
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function getAppsScriptJson<T>(
  params: Record<string, string>,
  options?: { scriptUrl?: string; timeoutMs?: number }
): Promise<T> {
  const targetUrl = sanitizeDriveScriptUrl(options?.scriptUrl) || getEffectiveDriveScriptUrl();
  if (!targetUrl) {
    throw new Error('Chưa gắn đường dẫn Web App Google Apps Script (/exec).');
  }
  const url = new URL(targetUrl);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutMs = options?.timeoutMs ?? 20000;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: controller ? controller.signal : undefined,
    });
    const text = await res.text();
    let data: (T & { ok?: boolean; error?: string }) | null = null;
    try {
      data = JSON.parse(text) as T & { ok?: boolean; error?: string };
    } catch {
      throw new Error(`Google Apps Script trả về dữ liệu không hợp lệ (HTTP ${res.status}).`);
    }
    if (!res.ok || !data || data.ok === false) {
      throw new Error(
        (data && typeof data.error === 'string' && data.error) ||
          `Google Apps Script báo lỗi (HTTP ${res.status}).`
      );
    }
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function pingGoogleDriveAppsScript(customUrl?: string): Promise<{
  ok: boolean;
  folderName: string;
  folderId?: string;
  folderUrl?: string;
  ownerEmail?: string;
  version?: string;
}> {
  return postAppsScriptJson(
    { action: 'ping', folderName: DRIVE_ROOT_FOLDER_NAME },
    { scriptUrl: customUrl, timeoutMs: 12000 }
  );
}

/**
 * Keeps handwriting crisp for Drive uploads while protecting against multi-megabyte raw PNG bitmaps.
 */
async function prepareCrispUploadBlob(blob: Blob): Promise<{ blob: Blob; mimeType: string }> {
  const mime = blob.type || 'image/jpeg';
  if (!mime.startsWith('image/')) {
    return { blob, mimeType: mime };
  }
  if (blob.size <= 1_800_000 && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')) {
    return { blob, mimeType: mime };
  }
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return { blob, mimeType: mime };
  }

  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image_decode_failed'));
      el.src = objUrl;
    });

    const maxDim = 1400;
    let w = img.naturalWidth || img.width || 1200;
    let h = img.naturalHeight || img.height || 1200;
    if (w > maxDim || h > maxDim) {
      const ratio = Math.min(maxDim / w, maxDim / h);
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob, mimeType: mime };
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);

    const encoded = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.75)
    );
    if (encoded && encoded.size > 0) {
      return { blob: encoded, mimeType: 'image/jpeg' };
    }
    return { blob, mimeType: mime };
  } catch {
    return { blob, mimeType: mime };
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

export interface DriveUploadResult {
  ok: true;
  fileId: string;
  fileUrl: string;
  directUrl: string;
  url: string;
  viewUrl: string;
  downloadUrl: string;
  folderUrl: string;
  mimeType: string;
  sizeBytes: number;
}

interface RawAppsScriptUploadResp {
  ok: boolean;
  fileId?: string;
  fileUrl?: string;
  directUrl?: string;
  url?: string;
  viewUrl?: string;
  downloadUrl?: string;
  folderUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
}

function normalizeDriveUploadResult(
  res: RawAppsScriptUploadResp,
  fallbackMime: string,
  fallbackSizeBytes: number
): DriveUploadResult {
  if (!res.fileId) {
    throw new Error('Google Drive không trả về File ID.');
  }
  const fileId = String(res.fileId);
  const isPdf = fallbackMime === 'application/pdf' || res.mimeType === 'application/pdf';
  const viewUrl = res.viewUrl || `https://drive.google.com/file/d/${encodeURIComponent(fileId)}/view`;
  const directUrl = res.directUrl || res.url || (isPdf ? viewUrl : getDriveDirectViewUrl(fileId));
  return {
    ok: true,
    fileId,
    fileUrl: res.fileUrl || viewUrl,
    directUrl,
    url: isPdf ? viewUrl : directUrl,
    viewUrl,
    downloadUrl:
      res.downloadUrl ||
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`,
    folderUrl: res.folderUrl || '',
    mimeType: res.mimeType || fallbackMime,
    sizeBytes: res.sizeBytes || fallbackSizeBytes,
  };
}

/**
 * Spec Section 3.2 Action 1: uploadImage
 * Automatically falls back once to legacy `upload` if the live /exec script hasn't been redeployed yet.
 */
export async function uploadImageToDrive(params: {
  blob?: Blob;
  base64Data?: string;
  mimeType?: string;
  fileName: string;
  examName: string;
  className: string;
  studentName: string;
  examId?: string;
  submissionId?: string;
  questionId?: string;
  pageOrder?: number;
}): Promise<DriveUploadResult> {
  let mimeType = params.mimeType || 'image/jpeg';
  let sizeBytes = 0;
  let base64 = params.base64Data ? stripDataUrlPrefix(params.base64Data) : '';

  if (!base64 && params.blob) {
    const prepared = await prepareCrispUploadBlob(params.blob);
    mimeType = prepared.mimeType;
    sizeBytes = prepared.blob.size;
    base64 = await blobToBase64Raw(prepared.blob);
  } else if (base64) {
    sizeBytes = Math.round((base64.length * 3) / 4);
  }

  if (!base64) {
    throw new Error('Không có dữ liệu ảnh để tải lên Google Drive.');
  }

  const basePayload = {
    folderName: DRIVE_ROOT_FOLDER_NAME,
    fileName: params.fileName,
    mimeType,
    base64Data: base64,
    examName: params.examName || params.examId || 'De_Chung',
    examId: params.examId || '',
    className: params.className,
    studentName: params.studentName,
    submissionId: params.submissionId || '',
    questionId: params.questionId || 'full_submission',
    pageOrder: params.pageOrder || 1,
  };

  try {
    const res = await postAppsScriptJson<RawAppsScriptUploadResp>(
      { action: 'uploadImage', ...basePayload },
      { timeoutMs: 28000 }
    );
    return normalizeDriveUploadResult(res, mimeType, sizeBytes);
  } catch (err) {
    if (isUnknownAppsScriptActionError(err)) {
      const legacyRes = await postAppsScriptJson<RawAppsScriptUploadResp>(
        { action: 'upload', ...basePayload },
        { timeoutMs: 28000 }
      );
      return normalizeDriveUploadResult(legacyRes, mimeType, sizeBytes);
    }
    throw err;
  }
}

/**
 * Spec Section 3.2 Action 2: uploadPdf
 * Uploads merged grading PDF to Kho_Bai_Lam_NguVan7/[examName]/[className]/.
 */
export async function uploadPdfToDrive(params: {
  blob?: Blob;
  base64Data?: string;
  fileName: string;
  examName: string;
  className: string;
  studentName: string;
  examId?: string;
  submissionId?: string;
}): Promise<DriveUploadResult> {
  let sizeBytes = 0;
  let base64 = params.base64Data ? stripDataUrlPrefix(params.base64Data) : '';
  if (!base64 && params.blob) {
    sizeBytes = params.blob.size;
    base64 = await blobToBase64Raw(params.blob);
  } else if (base64) {
    sizeBytes = Math.round((base64.length * 3) / 4);
  }
  if (!base64) {
    throw new Error('Không có dữ liệu PDF để tải lên Google Drive.');
  }

  const basePayload = {
    folderName: DRIVE_ROOT_FOLDER_NAME,
    fileName: params.fileName,
    mimeType: 'application/pdf',
    base64Data: base64,
    examName: params.examName || params.examId || 'De_Chung',
    examId: params.examId || '',
    className: params.className,
    studentName: params.studentName,
    submissionId: params.submissionId || '',
    questionId: 'grading_pdf',
    pageOrder: 1,
  };

  try {
    const res = await postAppsScriptJson<RawAppsScriptUploadResp>(
      { action: 'uploadPdf', ...basePayload },
      { timeoutMs: 35000 }
    );
    return normalizeDriveUploadResult(res, 'application/pdf', sizeBytes);
  } catch (err) {
    if (isUnknownAppsScriptActionError(err)) {
      const legacyRes = await postAppsScriptJson<RawAppsScriptUploadResp>(
        { action: 'upload', ...basePayload },
        { timeoutMs: 35000 }
      );
      return normalizeDriveUploadResult(legacyRes, 'application/pdf', sizeBytes);
    }
    throw err;
  }
}

export interface SequentialUploadItemInput {
  blob: Blob;
  name: string;
  scope: SubmissionAttachmentScope;
  pageOrder: number;
}

export interface SequentialUploadResultItem {
  index: number;
  scope: SubmissionAttachmentScope;
  pageOrder: number;
  originalName: string;
  fileId: string;
  fileUrl: string;
  directUrl: string;
  folderUrl: string;
  mimeType: string;
  sizeBytes: number;
}

/**
 * Spec Section 3.2: Sequential per-file upload + 3x Smart Retry (Exponential Backoff + Jitter: 2s -> 5s -> 9s).
 */
export async function uploadImagesSequentiallyWithRetry(
  items: SequentialUploadItemInput[],
  options: {
    examName: string;
    examId: string;
    className: string;
    studentName: string;
    submissionId: string;
    onProgress?: (current: number, total: number, message: string) => void;
  }
): Promise<{
  uploaded: SequentialUploadResultItem[];
  imageUrls: string[];
  imageFileIds: string[];
  driveFolderUrl: string;
}> {
  const uploaded: SequentialUploadResultItem[] = [];
  const total = items.length;
  let driveFolderUrl = '';
  const tsStamp = Date.now();
  const safeStudentSlug = options.studentName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'HocSinh';

  for (let i = 0; i < total; i++) {
    const item = items[i];
    const pageNum = i + 1;
    const isPdfDoc = item.blob.type === 'application/pdf' || item.name.toLowerCase().endsWith('.pdf');
    const isWordDoc = item.name.toLowerCase().endsWith('.docx') || item.name.toLowerCase().endsWith('.doc');
    const uploadName =
      isPdfDoc || isWordDoc
        ? `${options.className}_${safeStudentSlug}_${tsStamp}_${item.name}`
        : `${options.className}_${safeStudentSlug}_${tsStamp}_trang${pageNum}.jpg`;

    let lastErr: unknown = null;
    let successRes: DriveUploadResult | null = null;

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
      try {
        const msg =
          attempt === 0
            ? `Đang tải trang ${pageNum}/${total} lên Google Drive...`
            : `Đang tự động thử lại trang ${pageNum}/${total} (lần ${attempt}/${RETRY_DELAYS_MS.length})...`;
        options.onProgress?.(pageNum, total, msg);

        if (isPdfDoc) {
          successRes = await uploadPdfToDrive({
            blob: item.blob,
            fileName: uploadName,
            examName: options.examName,
            examId: options.examId,
            className: options.className,
            studentName: options.studentName,
            submissionId: options.submissionId,
          });
        } else {
          successRes = await uploadImageToDrive({
            blob: item.blob,
            fileName: uploadName,
            examName: options.examName,
            examId: options.examId,
            className: options.className,
            studentName: options.studentName,
            submissionId: options.submissionId,
            questionId: item.scope,
            pageOrder: item.pageOrder,
          });
        }
        break;
      } catch (err) {
        lastErr = err;
        if (attempt < RETRY_DELAYS_MS.length) {
          const delayMs = RETRY_DELAYS_MS[attempt];
          options.onProgress?.(
            pageNum,
            total,
            `Mạng chậm ở trang ${pageNum}/${total}, tự động thử lại sau ${Math.round(delayMs / 1000)}s...`
          );
          await sleepWithJitter(delayMs);
        }
      }
    }

    if (!successRes) {
      const reason = lastErr instanceof Error ? lastErr.message : 'Không thể kết nối Google Drive.';
      throw new Error(`Không thể tải trang ${pageNum}/${total} lên Google Drive sau 3 lần thử lại: ${reason}`);
    }

    if (!driveFolderUrl && successRes.folderUrl) {
      driveFolderUrl = successRes.folderUrl;
    }

    uploaded.push({
      index: i,
      scope: item.scope,
      pageOrder: item.pageOrder,
      originalName: item.name,
      fileId: successRes.fileId,
      fileUrl: successRes.fileUrl,
      directUrl: successRes.directUrl,
      folderUrl: successRes.folderUrl,
      mimeType: successRes.mimeType,
      sizeBytes: successRes.sizeBytes,
    });
  }

  return {
    uploaded,
    imageUrls: uploaded.map((u) => u.directUrl || u.fileUrl),
    imageFileIds: uploaded.map((u) => u.fileId),
    driveFolderUrl,
  };
}

export async function uploadFileToDriveViaAppsScript(params: {
  blob: Blob;
  fileName: string;
  className: string;
  examId: string;
  examName?: string;
  studentName: string;
  submissionId: string;
  questionId: string;
  pageOrder: number;
}): Promise<{
  fileId: string;
  url: string;
  viewUrl: string;
  downloadUrl: string;
  folderUrl?: string;
  mimeType: string;
  sizeBytes: number;
}> {
  const isPdf = params.blob.type === 'application/pdf' || params.fileName.toLowerCase().endsWith('.pdf');
  const res = isPdf
    ? await uploadPdfToDrive({
        blob: params.blob,
        fileName: params.fileName,
        examName: params.examName || params.examId || 'De_Chung',
        examId: params.examId,
        className: params.className,
        studentName: params.studentName,
        submissionId: params.submissionId,
      })
    : await uploadImageToDrive({
        blob: params.blob,
        fileName: params.fileName,
        examName: params.examName || params.examId || 'De_Chung',
        examId: params.examId,
        className: params.className,
        studentName: params.studentName,
        submissionId: params.submissionId,
        questionId: params.questionId,
        pageOrder: params.pageOrder,
      });

  return {
    fileId: res.fileId,
    url: res.url,
    viewUrl: res.viewUrl,
    downloadUrl: res.downloadUrl,
    folderUrl: res.folderUrl,
    mimeType: res.mimeType,
    sizeBytes: res.sizeBytes,
  };
}

export interface FallbackSheetSubmissionItem {
  rowIndex?: number;
  submissionId: string;
  submittedAt: number | string;
  examId: string;
  examName: string;
  className: string;
  studentName: string;
  imageUrls: string[];
  textAnswers: Record<string, string>;
  driveFolderUrl: string;
  synced: boolean;
}

/**
 * Spec Section 3.2 Action 3: logFallbackSubmission
 * Writes a backup row into Google Sheets FallbackSubmissions tab.
 */
export async function logFallbackSubmissionToSheets(payload: {
  submissionId: string;
  submittedAt: number | string;
  examId: string;
  examName: string;
  className: string;
  studentName: string;
  imageUrls: string[];
  textAnswers: Record<string, string>;
  driveFolderUrl?: string;
}): Promise<boolean> {
  if (!isDriveStorageConfigured()) return false;
  for (let attempt = 0; attempt <= 2; attempt++) {
    try {
      await postAppsScriptJson(
        {
          action: 'logFallbackSubmission',
          submissionId: payload.submissionId,
          submittedAt: payload.submittedAt,
          examId: payload.examId,
          examName: payload.examName,
          className: payload.className,
          studentName: payload.studentName,
          imageUrls: payload.imageUrls,
          textAnswers: payload.textAnswers,
          driveFolderUrl: payload.driveFolderUrl || '',
        },
        { timeoutMs: 18000 }
      );
      return true;
    } catch (err) {
      if (isUnknownAppsScriptActionError(err)) {
        // Live /exec hasn't been updated with Sheets handler yet; fail softly
        console.warn('Apps Script endpoint does not implement logFallbackSubmission yet.');
        return false;
      }
      if (attempt < 2) {
        await sleepWithJitter(RETRY_DELAYS_MS[attempt]);
      } else {
        console.warn('logFallbackSubmission failed after retries:', err);
        return false;
      }
    }
  }
  return false;
}

/**
 * Spec Section 3.2 Action 4: getFallbackSubmissions
 */
export async function getFallbackSubmissionsFromSheets(): Promise<FallbackSheetSubmissionItem[]> {
  if (!isDriveStorageConfigured()) return [];
  try {
    const res = await getAppsScriptJson<{ ok: boolean; items?: FallbackSheetSubmissionItem[] }>({
      action: 'getFallbackSubmissions',
    });
    return Array.isArray(res.items) ? res.items : [];
  } catch (err) {
    // Fallback to POST if GET returns error or old version
    try {
      const postRes = await postAppsScriptJson<{ ok: boolean; items?: FallbackSheetSubmissionItem[] }>(
        { action: 'getFallbackSubmissions' },
        { timeoutMs: 18000 }
      );
      return Array.isArray(postRes.items) ? postRes.items : [];
    } catch {
      if (isUnknownAppsScriptActionError(err)) {
        throw new Error(
          'Web App Apps Script (/exec) hiện tại chưa có mã đồng bộ Google Sheets mới. Cô/thầy vui lòng cập nhật mã từ file docs/google-apps-script-drive-fallback.gs.'
        );
      }
      throw err;
    }
  }
}

/**
 * Spec Section 3.2 Action 5: markSynced
 */
export async function markSyncedOnSheets(submissionIds: string[]): Promise<boolean> {
  const cleanIds = Array.from(new Set(submissionIds.map((x) => String(x || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0 || !isDriveStorageConfigured()) return false;
  try {
    await postAppsScriptJson(
      { action: 'markSynced', submissionIds: cleanIds },
      { timeoutMs: 18000 }
    );
    return true;
  } catch (err) {
    if (isUnknownAppsScriptActionError(err)) return false;
    throw err;
  }
}

export async function fetchFileFromDriveViaAppsScript(fileId: string): Promise<{
  blob: Blob;
  dataUrl: string;
  mimeType: string;
  fileName: string;
}> {
  const cleanId = String(fileId || '').trim();
  if (!cleanId) {
    throw new Error('Thiếu mã file Google Drive.');
  }

  const cached = driveFileCache.get(cleanId);
  if (cached) {
    return cached;
  }

  const res = await postAppsScriptJson<{
    ok: boolean;
    fileId: string;
    fileName?: string;
    mimeType?: string;
    base64Data?: string;
    dataUrl?: string;
  }>(
    {
      action: 'get',
      fileId: cleanId,
    },
    { timeoutMs: 25000 }
  );

  const mimeType = res.mimeType || 'image/jpeg';
  let base64Data = res.base64Data || '';
  if (!base64Data && res.dataUrl) {
    const idx = res.dataUrl.indexOf(',');
    base64Data = idx >= 0 ? res.dataUrl.slice(idx + 1) : '';
  }
  if (!base64Data) {
    throw new Error('Không đọc được nội dung tệp từ Google Drive.');
  }

  const dataUrl = res.dataUrl || `data:${mimeType};base64,${base64Data}`;
  const blob = base64ToBlob(base64Data, mimeType);
  const entry = {
    blob,
    dataUrl,
    mimeType,
    fileName: res.fileName || `bai_lam_${cleanId}`,
  };

  if (driveFileCache.size >= MAX_DRIVE_CACHE_ENTRIES) {
    const oldestKey = driveFileCache.keys().next().value;
    if (oldestKey) driveFileCache.delete(oldestKey);
  }
  driveFileCache.set(cleanId, entry);
  return entry;
}

export async function deleteDriveFilesViaAppsScript(fileIds: string[]): Promise<{
  deletedCount: number;
  failedCount: number;
}> {
  const cleanIds = Array.from(new Set(fileIds.map((x) => String(x || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0 || !isDriveStorageConfigured()) {
    return { deletedCount: 0, failedCount: 0 };
  }
  const res = await postAppsScriptJson<{
    ok: boolean;
    deletedCount?: number;
    failedCount?: number;
  }>(
    {
      action: 'delete',
      fileIds: cleanIds,
    },
    { timeoutMs: 18000 }
  );
  for (const id of cleanIds) {
    driveFileCache.delete(id);
  }
  return {
    deletedCount: Number(res.deletedCount) || 0,
    failedCount: Number(res.failedCount) || 0,
  };
}

// ============================================================================
// DUAL-REPO GRADE & SUBMISSION SYNC ON GOOGLE DRIVE (Works even when Firestore hits quota!)
// ============================================================================

export interface DriveSubmissionRecord {
  id: string;
  studentDocId?: string;
  studentId: number;
  gradeLevel: number;
  className: string;
  studentName: string;
  examId: string;
  examTitle: string;
  status: SubmissionStatus;
  progressStep?: number;
  progressMessage?: string;
  submittedAt: string;
  durationUsedSec: number;
  typedAnswers: Record<QuestionId, string>;
  images: SubmissionImageMeta[];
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
  teacherPrivateNote?: string;
  errorMessage?: string | null;
  updatedAtIso?: string;
  history?: GradeHistoryEntry[];
  gradingPdf?: DriveGradingPdfMeta | null;
  storageRepo?: 'google_drive';
}

export async function uploadGradingPdfToDriveViaAppsScript(params: {
  blob: Blob;
  fileName: string;
  className: string;
  examId: string;
  examName?: string;
  studentName: string;
  submissionId: string;
}): Promise<DriveGradingPdfMeta> {
  const safeName = params.fileName.endsWith('_TronBoChamBai.pdf') || params.fileName.startsWith('ChamPDF_')
    ? params.fileName
    : `ChamPDF_${params.fileName}`;
  const res = await uploadPdfToDrive({
    blob: params.blob,
    fileName: safeName,
    className: params.className,
    examId: params.examId,
    examName: params.examName || params.examId,
    studentName: params.studentName,
    submissionId: params.submissionId,
  });
  return {
    fileId: res.fileId,
    fileName: safeName,
    url: res.viewUrl || res.url,
    viewUrl: res.viewUrl,
    downloadUrl: res.downloadUrl,
    sizeBytes: res.sizeBytes,
    savedAt: new Date().toISOString(),
  };
}

export async function saveSubmissionToDriveViaAppsScript(
  record: DriveSubmissionRecord
): Promise<boolean> {
  if (!isDriveStorageConfigured()) return false;
  await postAppsScriptJson(
    {
      action: 'save_submission',
      folderName: DRIVE_ROOT_FOLDER_NAME,
      submission: record,
    },
    { timeoutMs: 18000 }
  );
  return true;
}

export async function saveGradeToDriveViaAppsScript(params: {
  submission: DriveSubmissionRecord;
  historyEntry?: GradeHistoryEntry;
}): Promise<boolean> {
  if (!isDriveStorageConfigured()) return false;
  await postAppsScriptJson(
    {
      action: 'save_grade',
      folderName: DRIVE_ROOT_FOLDER_NAME,
      submission: params.submission,
      historyEntry: params.historyEntry || null,
    },
    { timeoutMs: 35000 }
  );
  return true;
}

export async function listSubmissionsFromDriveViaAppsScript(): Promise<DriveSubmissionRecord[]> {
  if (!isDriveStorageConfigured()) return [];
  const res = await postAppsScriptJson<{
    ok: boolean;
    submissions?: DriveSubmissionRecord[];
  }>(
    {
      action: 'list_submissions',
      folderName: DRIVE_ROOT_FOLDER_NAME,
    },
    { timeoutMs: 15000 }
  );
  return Array.isArray(res.submissions) ? res.submissions : [];
}

export async function getSubmissionFromDriveViaAppsScript(
  submissionId: string
): Promise<DriveSubmissionRecord | null> {
  if (!isDriveStorageConfigured()) return null;
  try {
    const res = await postAppsScriptJson<{
      ok: boolean;
      found?: boolean;
      submission?: DriveSubmissionRecord | null;
    }>(
      {
        action: 'get_submission',
        folderName: DRIVE_ROOT_FOLDER_NAME,
        submissionId,
      },
      { timeoutMs: 15000 }
    );
    return res.found && res.submission ? res.submission : null;
  } catch {
    return null;
  }
}

export async function deleteSubmissionFromDriveViaAppsScript(
  submissionId: string,
  fileIds: string[] = []
): Promise<void> {
  if (!isDriveStorageConfigured()) return;
  await postAppsScriptJson(
    {
      action: 'delete_submission',
      folderName: DRIVE_ROOT_FOLDER_NAME,
      submissionId,
      fileIds: Array.from(new Set(fileIds.map((x) => String(x || '').trim()).filter(Boolean))),
    },
    { timeoutMs: 18000 }
  );
  for (const id of fileIds) {
    driveFileCache.delete(id);
  }
}

export async function lookupStudentGradeFromDriveViaAppsScript(params: {
  className: string;
  studentId: number;
  examId: string;
}): Promise<DriveSubmissionRecord | null> {
  if (!isDriveStorageConfigured()) return null;
  try {
    const res = await postAppsScriptJson<{
      ok: boolean;
      found?: boolean;
      submission?: DriveSubmissionRecord | null;
    }>(
      {
        action: 'lookup_submission',
        folderName: DRIVE_ROOT_FOLDER_NAME,
        className: params.className,
        studentId: params.studentId,
        examId: params.examId,
      },
      { timeoutMs: 12000 }
    );
    return res.found && res.submission ? res.submission : null;
  } catch {
    return null;
  }
}

/**
 * Complete Google Apps Script (Code.gs) ready to deploy on ANY Gmail account
 * (bound to Google Sheets or standalone). Synchronized with docs/google-apps-script-drive-fallback.gs.
 */
export const GOOGLE_APPS_SCRIPT_CODE = `/**
 * GOOGLE APPS SCRIPT — KHO LƯU TRỮ GOOGLE DRIVE & GOOGLE SHEETS DỰ PHÒNG (UNIFIED v2.2)
 * Hệ thống Luyện tập & AI Chấm bài Ngữ văn THCS — Trường THCS Nam Cửa Việt
 *
 * HƯỚNG DẪN TRIỂN KHAI:
 * 1. Mở Google Sheets -> Tiện ích mở rộng -> Apps Script (hoặc mở https://script.google.com).
 * 2. Dán toàn bộ mã này vào Code.gs và Lưu (Ctrl+S).
 * 3. Triển khai -> Tùy chọn triển khai mới -> Ứng dụng web:
 *    - Thực thi dưới danh nghĩa: Tôi (Me)
 *    - Ai có quyền truy cập: Bất kỳ ai (Anyone)
 * 4. Cấp quyền Drive & Sheets -> Copy đường dẫn .../exec.
 */

var ROOT_FOLDER_NAME = '${DRIVE_ROOT_FOLDER_NAME}';
var SHEET_NAME = 'FallbackSubmissions';
var SYSTEM_SUBFOLDER_NAME = '_HeThong_DuLieu';
var INDEX_FILE_NAME = 'submissions_index.json';
var CSV_FILE_NAME = 'BangDiem_KhoDrive.csv';
var FOLDER_PROP_KEY = 'NGUVAN_ROOT_FOLDER_ID_V2';
var SHEET_PROP_KEY = 'NGUVAN_FALLBACK_SHEET_ID';

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function sanitizeSegment(name, fallback) {
  var cleaned = String(name || fallback || 'Khac')
    .replace(/[\\\\/:*?"<>|]/g, '_')
    .replace(/\\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || (fallback || 'Khac');
}

function getOrCreateFolder(parent, name) {
  var safeName = sanitizeSegment(name, 'Khac');
  var folders = parent.getFoldersByName(safeName);
  while (folders.hasNext()) {
    var f = folders.next();
    if (!f.isTrashed()) return f;
  }
  return parent.createFolder(safeName);
}

function getOrCreateRootFolder(preferredName) {
  var targetName = sanitizeSegment(preferredName || ROOT_FOLDER_NAME, ROOT_FOLDER_NAME);
  var props = PropertiesService.getScriptProperties();
  if (targetName === ROOT_FOLDER_NAME) {
    var cachedId = props.getProperty(FOLDER_PROP_KEY);
    if (cachedId) {
      try {
        var existing = DriveApp.getFolderById(cachedId);
        if (existing && !existing.isTrashed()) return existing;
      } catch (e) {}
    }
  }
  var iter = DriveApp.getFoldersByName(targetName);
  while (iter.hasNext()) {
    var f = iter.next();
    if (!f.isTrashed()) {
      if (targetName === ROOT_FOLDER_NAME) props.setProperty(FOLDER_PROP_KEY, f.getId());
      return f;
    }
  }
  var created = DriveApp.createFolder(targetName);
  if (targetName === ROOT_FOLDER_NAME) props.setProperty(FOLDER_PROP_KEY, created.getId());
  return created;
}

function getTargetFolder(examName, className, rootOverride) {
  var root = getOrCreateRootFolder(rootOverride || ROOT_FOLDER_NAME);
  var examFolder = getOrCreateFolder(root, examName || 'De_Chung');
  return getOrCreateFolder(examFolder, className || 'Lop_Chung');
}

function getSystemDataFolder(rootFolder) {
  return getOrCreateFolder(rootFolder, SYSTEM_SUBFOLDER_NAME);
}

function getFallbackSpreadsheet() {
  try {
    var active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (e) {}

  var props = PropertiesService.getScriptProperties();
  var cachedSheetId = props.getProperty(SHEET_PROP_KEY);
  if (cachedSheetId) {
    try {
      var opened = SpreadsheetApp.openById(cachedSheetId);
      if (opened) return opened;
    } catch (e) {}
  }

  var root = getOrCreateRootFolder(ROOT_FOLDER_NAME);
  var ssName = 'NguVan7_FallbackSubmissions';
  var existingFiles = root.getFilesByName(ssName);
  while (existingFiles.hasNext()) {
    var file = existingFiles.next();
    if (!file.isTrashed()) {
      props.setProperty(SHEET_PROP_KEY, file.getId());
      return SpreadsheetApp.openById(file.getId());
    }
  }
  var created = SpreadsheetApp.create(ssName);
  var createdId = created.getId();
  props.setProperty(SHEET_PROP_KEY, createdId);
  try { DriveApp.getFileById(createdId).moveTo(root); } catch (e) {}
  return created;
}

function ensureFallbackSheet(ss) {
  var sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow([
      'submissionId', 'submittedAt', 'examId', 'examName',
      'className', 'studentName', 'imageUrlsJson',
      'textAnswersJson', 'driveFolderUrl', 'synced'
    ]);
  }
  return sheet;
}

function upsertTextFile(folder, fileName, content, mimeType) {
  var iter = folder.getFilesByName(fileName);
  while (iter.hasNext()) {
    var existing = iter.next();
    if (!existing.isTrashed()) {
      existing.setContent(content);
      return existing;
    }
  }
  return folder.createFile(fileName, content, mimeType || MimeType.PLAIN_TEXT);
}

function readJsonFile(folder, fileName, fallbackVal) {
  var iter = folder.getFilesByName(fileName);
  while (iter.hasNext()) {
    var f = iter.next();
    if (!f.isTrashed()) {
      try {
        var raw = f.getBlob().getDataAsString('UTF-8');
        if (raw) return JSON.parse(raw);
      } catch (e) {
        return fallbackVal;
      }
    }
  }
  return fallbackVal;
}

function buildCompactIndexItem(sub) {
  return {
    id: String(sub.id || ''),
    studentDocId: sub.studentDocId || '',
    studentId: Number(sub.studentId) || 1,
    gradeLevel: Number(sub.gradeLevel) || 7,
    className: String(sub.className || ''),
    studentName: String(sub.studentName || ''),
    examId: String(sub.examId || ''),
    examTitle: String(sub.examTitle || ''),
    status: String(sub.status || 'needs_teacher_review'),
    submittedAt: String(sub.submittedAt || ''),
    durationUsedSec: Number(sub.durationUsedSec) || 0,
    images: Array.isArray(sub.images) ? sub.images : [],
    gradingPdf: sub.gradingPdf || null,
    aiScores: sub.aiScores || { reading: null, paragraph: null, essay: null, total: null },
    officialScores: sub.officialScores || { reading: null, paragraph: null, essay: null, total: null },
    confirmedBy: sub.confirmedBy || null,
    confirmedAt: sub.confirmedAt || null,
    adjustmentReason: sub.adjustmentReason || null,
    errorMessage: sub.errorMessage || null,
    updatedAtIso: sub.updatedAtIso || new Date().toISOString(),
    storageRepo: 'google_drive'
  };
}

function csvCell(val) {
  var s = val === null || val === undefined ? '' : String(val);
  return '"' + s.replace(/"/g, '""') + '"';
}

function writeGradebookCsv(rootFolder, indexList) {
  try {
    var header = ['STT', 'Lop', 'HoTen', 'DeThi', 'TrangThai', 'DocHieu', 'VietDoan', 'VietBai', 'TongDiem', 'ThoiGianNop', 'ThoiGianCham', 'NguoiCham', 'MaBaiNop'];
    var lines = [header.map(csvCell).join(',')];
    for (var i = 0; i < indexList.length; i++) {
      var s = indexList[i];
      var sc = s.officialScores || {};
      lines.push([
        i + 1, s.className, s.studentName, s.examTitle,
        s.status === 'confirmed' ? 'Da xac nhan' : 'Cho cham',
        sc.reading !== null && sc.reading !== undefined ? sc.reading : '',
        sc.paragraph !== null && sc.paragraph !== undefined ? sc.paragraph : '',
        sc.essay !== null && sc.essay !== undefined ? sc.essay : '',
        sc.total !== null && sc.total !== undefined ? sc.total : '',
        s.submittedAt, s.confirmedAt || '', s.confirmedBy || '', s.id
      ].map(csvCell).join(','));
    }
    var csvText = '\\uFEFF' + lines.join('\\r\\n');
    upsertTextFile(rootFolder, CSV_FILE_NAME, csvText, 'text/csv');
  } catch (e) {}
}

function getEffectiveOwnerHint() {
  try { return Session.getEffectiveUser().getEmail() || ''; } catch (e) { return ''; }
}

function handleGetFileById(fileId) {
  if (!fileId) return jsonResponse({ ok: false, error: 'Thieu fileId.' });
  var file = DriveApp.getFileById(fileId);
  if (!file || file.isTrashed()) return jsonResponse({ ok: false, error: 'Tep khong ton tai hoac da bi xoa.' });
  var blob = file.getBlob();
  var mimeType = blob.getContentType() || 'image/jpeg';
  var bytes = blob.getBytes();
  var base64Data = Utilities.base64Encode(bytes);
  return jsonResponse({
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    mimeType: mimeType,
    sizeBytes: bytes.length,
    base64Data: base64Data,
    dataUrl: 'data:' + mimeType + ';base64,' + base64Data
  });
}

function handleGetFallbackSubmissions() {
  var ss = getFallbackSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) return jsonResponse({ ok: true, items: [] });
  var rows = sheet.getDataRange().getValues();
  var items = rows.slice(1)
    .map(function(r, idx) {
      var parsedImages = [];
      var parsedTextAnswers = {};
      try { parsedImages = JSON.parse(r[6] || '[]'); } catch (e) {}
      try { parsedTextAnswers = JSON.parse(r[7] || '{}'); } catch (e) {}
      return {
        rowIndex: idx + 2,
        submissionId: String(r[0] || ''),
        submittedAt: Number(r[1] || 0) || String(r[1] || ''),
        examId: String(r[2] || ''),
        examName: String(r[3] || ''),
        className: String(r[4] || ''),
        studentName: String(r[5] || ''),
        imageUrls: Array.isArray(parsedImages) ? parsedImages : [],
        textAnswers: parsedTextAnswers && typeof parsedTextAnswers === 'object' ? parsedTextAnswers : {},
        driveFolderUrl: String(r[8] || ''),
        synced: String(r[9]).toUpperCase() === 'TRUE'
      };
    })
    .filter(function(item) { return Boolean(item.submissionId) && !item.synced; });
  return jsonResponse({ ok: true, items: items });
}

function handleBinaryUpload(data, forcedMimeType) {
  var base64 = String(data.base64Data || '');
  if (!base64) return jsonResponse({ ok: false, error: 'Thieu du lieu base64Data.' });
  var cleanBase64 = base64.indexOf(',') >= 0 && base64.indexOf('data:') === 0 ? base64.slice(base64.indexOf(',') + 1) : base64;
  var mimeType = forcedMimeType || String(data.mimeType || 'image/jpeg');
  var isPdf = mimeType === 'application/pdf';
  var fileName = sanitizeSegment(
    data.fileName || (isPdf ? 'TronBoChamBai_' + Date.now() + '.pdf' : 'bai_lam_' + Date.now() + '.jpg'),
    isPdf ? 'TronBoChamBai.pdf' : 'bai_lam.jpg'
  );
  var folder = getTargetFolder(data.examName || data.examId || 'De_Chung', data.className || 'Lop_Chung', data.folderName);
  var bytes = Utilities.base64Decode(cleanBase64);
  var blob = Utilities.newBlob(bytes, mimeType, fileName);
  var file = folder.createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  try {
    file.setDescription(JSON.stringify({
      submissionId: data.submissionId || '',
      studentName: data.studentName || '',
      className: data.className || '',
      examId: data.examId || '',
      examName: data.examName || '',
      questionId: data.questionId || '',
      pageOrder: data.pageOrder || 1,
      uploadedAt: new Date().toISOString()
    }));
  } catch (e) {}
  var fileId = file.getId();
  var viewUrl = 'https://drive.google.com/file/d/' + encodeURIComponent(fileId) + '/view';
  var directUrl = isPdf ? viewUrl : 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w2400';
  return jsonResponse({
    ok: true,
    fileId: fileId,
    name: file.getName(),
    mimeType: mimeType,
    sizeBytes: bytes.length,
    fileUrl: file.getUrl(),
    url: directUrl,
    directUrl: directUrl,
    viewUrl: viewUrl,
    downloadUrl: 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(fileId),
    folderUrl: folder.getUrl()
  });
}

function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var action = String(params.action || 'ping');
    if (action === 'getFallbackSubmissions') return handleGetFallbackSubmissions();
    if (action === 'get' && params.fileId) return handleGetFileById(String(params.fileId));
    var root = getOrCreateRootFolder(params.folderName || ROOT_FOLDER_NAME);
    return jsonResponse({
      ok: true,
      status: 'Apps Script Ready',
      service: 'NguVanTHCS_DriveBridge',
      version: '2.2',
      folderId: root.getId(),
      folderName: root.getName(),
      folderUrl: root.getUrl(),
      ownerEmail: getEffectiveOwnerHint()
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.toString() });
  }
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var data = JSON.parse(raw);
    var action = String(data.action || 'ping');
    if (action === 'ping') {
      var rootPing = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      return jsonResponse({
        ok: true, version: '2.2', folderId: rootPing.getId(),
        folderName: rootPing.getName(), folderUrl: rootPing.getUrl(),
        ownerEmail: getEffectiveOwnerHint()
      });
    }
    if (action === 'get') return handleGetFileById(String(data.fileId || ''));
    if (action === 'uploadImage') return handleBinaryUpload(data, 'image/jpeg');
    if (action === 'uploadPdf') return handleBinaryUpload(data, 'application/pdf');
    if (action === 'upload') return handleBinaryUpload(data, null);
    if (action === 'logFallbackSubmission') {
      var lockLog = LockService.getScriptLock();
      lockLog.waitLock(12000);
      try {
        var ss = getFallbackSpreadsheet();
        var sheet = ensureFallbackSheet(ss);
        var subId = String(data.submissionId || ('sub_' + Date.now()));
        sheet.appendRow([
          subId, data.submittedAt || Date.now(), data.examId || '', data.examName || '',
          data.className || '', data.studentName || '', JSON.stringify(data.imageUrls || []),
          JSON.stringify(data.textAnswers || {}), data.driveFolderUrl || '', 'FALSE'
        ]);
        return jsonResponse({ ok: true, submissionId: subId });
      } finally { lockLog.releaseLock(); }
    }
    if (action === 'getFallbackSubmissions') return handleGetFallbackSubmissions();
    if (action === 'markSynced') {
      var ids = {};
      var arr = Array.isArray(data.submissionIds) ? data.submissionIds : [];
      for (var i = 0; i < arr.length; i++) ids[String(arr[i])] = true;
      var lockSync = LockService.getScriptLock();
      lockSync.waitLock(12000);
      try {
        var ssSync = getFallbackSpreadsheet();
        var sheetSync = ssSync.getSheetByName(SHEET_NAME);
        var updatedCount = 0;
        if (sheetSync && sheetSync.getLastRow() > 1) {
          var values = sheetSync.getDataRange().getValues();
          for (var r = 1; r < values.length; r++) {
            if (ids[String(values[r][0] || '')] && String(values[r][9]).toUpperCase() !== 'TRUE') {
              sheetSync.getRange(r + 1, 10).setValue('TRUE');
              updatedCount++;
            }
          }
        }
        return jsonResponse({ ok: true, updatedCount: updatedCount });
      } finally { lockSync.releaseLock(); }
    }
    if (action === 'delete') {
      var idsDel = Array.isArray(data.fileIds) ? data.fileIds : (data.fileId ? [data.fileId] : []);
      var deletedCount = 0;
      var failedCount = 0;
      for (var d = 0; d < idsDel.length; d++) {
        try {
          var fDel = DriveApp.getFileById(String(idsDel[d]));
          if (fDel && !fDel.isTrashed()) { fDel.setTrashed(true); deletedCount++; }
        } catch (delErr) { failedCount++; }
      }
      return jsonResponse({ ok: true, deletedCount: deletedCount, failedCount: failedCount });
    }
    if (action === 'list_submissions') {
      var rootList = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      var sysList = getSystemDataFolder(rootList);
      var idxArr = readJsonFile(sysList, INDEX_FILE_NAME, []);
      return jsonResponse({ ok: true, submissions: Array.isArray(idxArr) ? idxArr : [] });
    }
    if (action === 'get_submission') {
      var subIdGet = String(data.submissionId || '').trim();
      if (!subIdGet) return jsonResponse({ ok: true, found: false, submission: null });
      var rootGet = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      var sysGet = getSystemDataFolder(rootGet);
      var subObj = readJsonFile(sysGet, 'sub_' + subIdGet + '.json', null);
      return jsonResponse({ ok: true, found: Boolean(subObj), submission: subObj });
    }
    if (action === 'lookup_submission') {
      var lClass = String(data.className || '').trim().toUpperCase();
      var lStudentId = Number(data.studentId) || 0;
      var lExamId = String(data.examId || '').trim();
      var rootLk = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      var sysLk = getSystemDataFolder(rootLk);
      var lkArr = readJsonFile(sysLk, INDEX_FILE_NAME, []);
      var best = null;
      for (var k = 0; k < lkArr.length; k++) {
        var row = lkArr[k];
        if (String(row.className || '').toUpperCase() === lClass && Number(row.studentId) === lStudentId && String(row.examId || '') === lExamId) {
          if (!best || (row.status === 'confirmed' && best.status !== 'confirmed') || String(row.submittedAt || '') > String(best.submittedAt || '')) {
            best = row;
          }
        }
      }
      return jsonResponse({ ok: true, found: Boolean(best), submission: best });
    }
    if (action === 'save_submission' || action === 'save_grade') {
      var subPayload = data.submission;
      if (!subPayload || !subPayload.id) return jsonResponse({ ok: false, error: 'Thieu du lieu bai nop.' });
      var lock = LockService.getScriptLock();
      lock.waitLock(12000);
      try {
        var rootSave = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
        var sysSave = getSystemDataFolder(rootSave);
        var detailFileName = 'sub_' + String(subPayload.id) + '.json';
        var existingDetail = readJsonFile(sysSave, detailFileName, null);
        var merged = existingDetail ? Object.assign({}, existingDetail, subPayload) : Object.assign({}, subPayload);
        merged.storageRepo = 'google_drive';
        merged.updatedAtIso = new Date().toISOString();
        var existingHist = Array.isArray(merged.history) ? merged.history : [];
        if (data.historyEntry && data.historyEntry.id) {
          existingHist.unshift(data.historyEntry);
          merged.history = existingHist.slice(0, 30);
        }
        upsertTextFile(sysSave, detailFileName, JSON.stringify(merged), MimeType.PLAIN_TEXT);
        var currentIndex = readJsonFile(sysSave, INDEX_FILE_NAME, []);
        if (!Array.isArray(currentIndex)) currentIndex = [];
        var compact = buildCompactIndexItem(merged);
        var replaced = false;
        for (var idx = 0; idx < currentIndex.length; idx++) {
          if (currentIndex[idx] && currentIndex[idx].id === compact.id) { currentIndex[idx] = compact; replaced = true; break; }
        }
        if (!replaced) currentIndex.unshift(compact);
        currentIndex.sort(function(a, b) { return String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')); });
        upsertTextFile(sysSave, INDEX_FILE_NAME, JSON.stringify(currentIndex), MimeType.PLAIN_TEXT);
        if (action === 'save_grade') writeGradebookCsv(rootSave, currentIndex);
        return jsonResponse({ ok: true, submissionId: compact.id });
      } finally { lock.releaseLock(); }
    }
    if (action === 'delete_submission') {
      var delSubId = String(data.submissionId || '').trim();
      var delFileIds = Array.isArray(data.fileIds) ? data.fileIds : [];
      var lockDel = LockService.getScriptLock();
      lockDel.waitLock(12000);
      try {
        for (var df = 0; df < delFileIds.length; df++) {
          try {
            var fileObj = DriveApp.getFileById(String(delFileIds[df]));
            if (fileObj && !fileObj.isTrashed()) fileObj.setTrashed(true);
          } catch (eFile) {}
        }
        if (delSubId) {
          var rootDel = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
          var sysDel = getSystemDataFolder(rootDel);
          var jsonIter = sysDel.getFilesByName('sub_' + delSubId + '.json');
          while (jsonIter.hasNext()) { var jf = jsonIter.next(); if (!jf.isTrashed()) jf.setTrashed(true); }
          var idxNow = readJsonFile(sysDel, INDEX_FILE_NAME, []);
          if (Array.isArray(idxNow)) {
            var nextIdx = idxNow.filter(function(item) { return item && item.id !== delSubId; });
            upsertTextFile(sysDel, INDEX_FILE_NAME, JSON.stringify(nextIdx), MimeType.PLAIN_TEXT);
            writeGradebookCsv(rootDel, nextIdx);
          }
        }
        return jsonResponse({ ok: true });
      } finally { lockDel.releaseLock(); }
    }
    return jsonResponse({ ok: false, error: 'Thao tac khong hop le: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.toString() });
  }
}
`;

