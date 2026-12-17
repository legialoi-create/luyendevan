import type {
  DriveGradingPdfMeta,
  GradeHistoryEntry,
  GradingResult,
  OcrResult,
  QuestionId,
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
  'https://script.google.com/macros/s/AKfycbylEi-EeSz5ZaMyqOTUzUe_KrM-AvCXOdF1w5dxPGxHH2JYfipYbs60-r3-ZI5qmQ/exec';

export const DRIVE_STORAGE_ENABLED_BY_DEFAULT = true;
export const DRIVE_ROOT_FOLDER_NAME = 'NguVanTHCS_BaiLam';

const LOCAL_DRIVE_URL_OVERRIDE_KEY = 'nguvan_drive_script_url_override_v1';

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
    return sanitizeDriveScriptUrl(window.localStorage.getItem(LOCAL_DRIVE_URL_OVERRIDE_KEY));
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
  const hardcoded = sanitizeDriveScriptUrl(DEFAULT_DRIVE_SCRIPT_URL);
  if (hardcoded) return hardcoded;
  return getLocalDriveScriptUrlOverride();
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
  const timeoutMs = options?.timeoutMs ?? 25000;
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

export async function pingGoogleDriveAppsScript(customUrl?: string): Promise<{
  ok: boolean;
  folderName: string;
  folderId?: string;
  ownerEmail?: string;
  version?: string;
}> {
  return postAppsScriptJson(
    { action: 'ping', folderName: DRIVE_ROOT_FOLDER_NAME },
    { scriptUrl: customUrl, timeoutMs: 12000 }
  );
}

/**
 * Keeps full handwriting clarity (up to 2600px, JPEG 0.92) when shrinking huge camera PNGs/HEIC-like bitmaps,
 * or keeps smaller native JPEGs/PDFs untouched for fast upload to Google Drive.
 */
async function prepareCrispUploadBlob(blob: Blob): Promise<{ blob: Blob; mimeType: string }> {
  const mime = blob.type || 'image/jpeg';
  if (!mime.startsWith('image/')) {
    return { blob, mimeType: mime };
  }
  // Already compact and web-friendly (< 2.8 MB JPEG/WebP/PNG) -> upload crisp original bytes
  if (blob.size <= 2_800_000 && (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')) {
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

    const maxDim = 2600;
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
      canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.92)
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

export async function uploadFileToDriveViaAppsScript(params: {
  blob: Blob;
  fileName: string;
  className: string;
  examId: string;
  studentName: string;
  submissionId: string;
  questionId: string;
  pageOrder: number;
}): Promise<{
  fileId: string;
  url: string;
  viewUrl: string;
  downloadUrl: string;
  mimeType: string;
  sizeBytes: number;
}> {
  const prepared = await prepareCrispUploadBlob(params.blob);
  const base64Data = await blobToBase64Raw(prepared.blob);

  const res = await postAppsScriptJson<{
    ok: boolean;
    fileId: string;
    url?: string;
    viewUrl?: string;
    downloadUrl?: string;
    mimeType?: string;
    sizeBytes?: number;
  }>(
    {
      action: 'upload',
      folderName: DRIVE_ROOT_FOLDER_NAME,
      fileName: params.fileName,
      mimeType: prepared.mimeType,
      base64Data,
      className: params.className,
      examId: params.examId,
      studentName: params.studentName,
      submissionId: params.submissionId,
      questionId: params.questionId,
      pageOrder: params.pageOrder,
    },
    { timeoutMs: 28000 }
  );

  if (!res.fileId) {
    throw new Error('Google Drive không trả về File ID.');
  }

  return {
    fileId: res.fileId,
    url: res.url || getDriveDirectViewUrl(res.fileId),
    viewUrl: res.viewUrl || `https://drive.google.com/file/d/${encodeURIComponent(res.fileId)}/view`,
    downloadUrl:
      res.downloadUrl ||
      `https://drive.google.com/uc?export=download&id=${encodeURIComponent(res.fileId)}`,
    mimeType: res.mimeType || prepared.mimeType,
    sizeBytes: res.sizeBytes || prepared.blob.size,
  };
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
  studentName: string;
  submissionId: string;
}): Promise<DriveGradingPdfMeta> {
  const safeName = params.fileName.startsWith('ChamPDF_')
    ? params.fileName
    : `ChamPDF_${params.fileName}`;
  const res = await uploadFileToDriveViaAppsScript({
    blob: params.blob,
    fileName: safeName,
    className: params.className,
    examId: params.examId,
    studentName: params.studentName,
    submissionId: params.submissionId,
    questionId: 'grading_pdf',
    pageOrder: 1,
  });
  return {
    fileId: res.fileId,
    fileName: safeName,
    url: res.url,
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
    { timeoutMs: 20000 }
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
 * (e.g. a dedicated secondary Gmail account separate from the Firebase admin email).
 */
export const GOOGLE_APPS_SCRIPT_CODE = `/**
 * CẦU NỐI LƯU TRỮ GOOGLE DRIVE (15 GB MIỄN PHÍ) + KHO ĐIỂM DỰ PHÒNG SONG SONG
 * Hệ thống Luyện tập Ngữ văn THCS — Trường THCS Nam Cửa Việt
 *
 * HƯỚNG DẪN TRIỂN KHAI (trên tài khoản Gmail phụ muốn dùng làm kho lưu trữ):
 * 1. Đăng nhập tài khoản Gmail muốn làm KHO LƯU TRỮ, mở https://script.google.com -> Dự án mới.
 * 2. Xóa code mặc định, dán toàn bộ đoạn mã này vào và bấm Lưu (Ctrl+S).
 * 3. Bấm "Triển khai" (Deploy) -> "Tùy chọn triển khai mới" (New deployment) -> chọn loại "Ứng dụng web" (Web app).
 *    - Thực thi dưới danh nghĩa (Execute as): Tôi (Me - chính Gmail đang mở)
 *    - Ai có quyền truy cập (Who has access): Bất kỳ ai (Anyone)
 * 4. Cấp quyền Google Drive -> Copy đường dẫn .../exec dán vào hằng số DEFAULT_DRIVE_SCRIPT_URL
 *    trong file src/lib/driveStorage.ts (hoặc dán vào mục "Kho lưu trữ ảnh Google Drive" trong cổng GV để kiểm tra ngay).
 */

var DEFAULT_FOLDER_NAME = '${DRIVE_ROOT_FOLDER_NAME}';
var FOLDER_PROP_KEY = 'NGUVAN_ROOT_FOLDER_ID';
var SYSTEM_SUBFOLDER_NAME = '_HeThong_DuLieu';
var INDEX_FILE_NAME = 'submissions_index.json';
var CSV_FILE_NAME = 'BangDiem_KhoDrive.csv';

function jsonOutput(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreateRootFolder(preferredName) {
  var name = String(preferredName || DEFAULT_FOLDER_NAME).trim() || DEFAULT_FOLDER_NAME;
  var props = PropertiesService.getScriptProperties();
  var cachedId = props.getProperty(FOLDER_PROP_KEY);
  if (cachedId) {
    try {
      var existing = DriveApp.getFolderById(cachedId);
      if (existing && !existing.isTrashed()) {
        return existing;
      }
    } catch (e) {
      // Folder was deleted or inaccessible, recreate below
    }
  }

  var iter = DriveApp.getFoldersByName(name);
  while (iter.hasNext()) {
    var f = iter.next();
    if (!f.isTrashed()) {
      props.setProperty(FOLDER_PROP_KEY, f.getId());
      return f;
    }
  }

  var created = DriveApp.createFolder(name);
  props.setProperty(FOLDER_PROP_KEY, created.getId());
  return created;
}

function getOrCreateSubFolder(parentFolder, subName) {
  var clean = String(subName || 'Chung').replace(/[^a-zA-Z0-9_\\-\\.]/g, '_').slice(0, 60) || 'Chung';
  var iter = parentFolder.getFoldersByName(clean);
  while (iter.hasNext()) {
    var f = iter.next();
    if (!f.isTrashed()) return f;
  }
  return parentFolder.createFolder(clean);
}

function getSystemDataFolder(rootFolder) {
  return getOrCreateSubFolder(rootFolder, SYSTEM_SUBFOLDER_NAME);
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
        i + 1,
        s.className,
        s.studentName,
        s.examTitle,
        s.status === 'confirmed' ? 'Da xac nhan' : 'Cho cham',
        sc.reading !== null && sc.reading !== undefined ? sc.reading : '',
        sc.paragraph !== null && sc.paragraph !== undefined ? sc.paragraph : '',
        sc.essay !== null && sc.essay !== undefined ? sc.essay : '',
        sc.total !== null && sc.total !== undefined ? sc.total : '',
        s.submittedAt,
        s.confirmedAt || '',
        s.confirmedBy || '',
        s.id
      ].map(csvCell).join(','));
    }
    var csvText = '\\uFEFF' + lines.join('\\r\\n');
    upsertTextFile(rootFolder, CSV_FILE_NAME, csvText, 'text/csv');
  } catch (e) {
    // Non-fatal CSV mirror error
  }
}

function getEffectiveOwnerHint() {
  try {
    return Session.getEffectiveUser().getEmail() || '';
  } catch (e) {
    return '';
  }
}

function handleGetFileById(fileId) {
  if (!fileId) return jsonOutput({ ok: false, error: 'Thieu fileId.' });
  var file = DriveApp.getFileById(fileId);
  if (!file || file.isTrashed()) {
    return jsonOutput({ ok: false, error: 'Tep khong ton tai hoac da bi xoa.' });
  }
  var blob = file.getBlob();
  var mimeType = blob.getContentType() || 'image/jpeg';
  var bytes = blob.getBytes();
  var base64Data = Utilities.base64Encode(bytes);
  return jsonOutput({
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    mimeType: mimeType,
    sizeBytes: bytes.length,
    base64Data: base64Data,
    dataUrl: 'data:' + mimeType + ';base64,' + base64Data
  });
}

function doGet(e) {
  try {
    var params = (e && e.parameter) ? e.parameter : {};
    var action = String(params.action || 'ping');
    if (action === 'get' && params.fileId) {
      return handleGetFileById(String(params.fileId));
    }
    var root = getOrCreateRootFolder(params.folderName || DEFAULT_FOLDER_NAME);
    return jsonOutput({
      ok: true,
      service: 'NguVanTHCS_DriveBridge',
      version: '2.0',
      folderId: root.getId(),
      folderName: root.getName(),
      ownerEmail: getEffectiveOwnerHint()
    });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    var data = JSON.parse(raw);
    var action = String(data.action || 'ping');

    if (action === 'ping') {
      var rootPing = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
      return jsonOutput({
        ok: true,
        version: '2.0',
        folderId: rootPing.getId(),
        folderName: rootPing.getName(),
        ownerEmail: getEffectiveOwnerHint()
      });
    }

    if (action === 'get') {
      return handleGetFileById(String(data.fileId || ''));
    }

    if (action === 'upload') {
      var base64 = String(data.base64Data || '');
      if (!base64) return jsonOutput({ ok: false, error: 'Thieu du lieu anh base64.' });
      var mimeType = String(data.mimeType || 'image/jpeg');
      var fileName = String(data.fileName || ('bai_lam_' + Date.now() + '.jpg'));
      var rootUpload = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
      var classSub = data.className ? ('Lop_' + data.className) : 'BaiLam_Chung';
      var targetFolder = getOrCreateSubFolder(rootUpload, classSub);

      var decodedBytes = Utilities.base64Decode(base64);
      var blob = Utilities.newBlob(decodedBytes, mimeType, fileName);
      var file = targetFolder.createFile(blob);

      try {
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      } catch (shareErr) {
        // Fallback: action=get still serves crisp bytes via Script owner permissions
      }

      try {
        file.setDescription(JSON.stringify({
          submissionId: data.submissionId || '',
          studentName: data.studentName || '',
          className: data.className || '',
          examId: data.examId || '',
          questionId: data.questionId || '',
          pageOrder: data.pageOrder || 1,
          uploadedAt: new Date().toISOString()
        }));
      } catch (descErr) {}

      var fileId = file.getId();
      return jsonOutput({
        ok: true,
        fileId: fileId,
        name: file.getName(),
        mimeType: mimeType,
        sizeBytes: decodedBytes.length,
        url: 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w2400',
        viewUrl: 'https://drive.google.com/file/d/' + encodeURIComponent(fileId) + '/view',
        downloadUrl: 'https://drive.google.com/uc?export=download&id=' + encodeURIComponent(fileId)
      });
    }

    if (action === 'delete') {
      var ids = Array.isArray(data.fileIds) ? data.fileIds : (data.fileId ? [data.fileId] : []);
      var deletedCount = 0;
      var failedCount = 0;
      for (var d = 0; d < ids.length; d++) {
        try {
          var fDel = DriveApp.getFileById(String(ids[d]));
          if (fDel && !fDel.isTrashed()) {
            fDel.setTrashed(true);
            deletedCount++;
          }
        } catch (delErr) {
          failedCount++;
        }
      }
      return jsonOutput({ ok: true, deletedCount: deletedCount, failedCount: failedCount });
    }

    if (action === 'list_submissions') {
      var rootList = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
      var sysList = getSystemDataFolder(rootList);
      var idxArr = readJsonFile(sysList, INDEX_FILE_NAME, []);
      return jsonOutput({ ok: true, submissions: Array.isArray(idxArr) ? idxArr : [] });
    }

    if (action === 'get_submission') {
      var subIdGet = String(data.submissionId || '').trim();
      if (!subIdGet) return jsonOutput({ ok: true, found: false, submission: null });
      var rootGet = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
      var sysGet = getSystemDataFolder(rootGet);
      var subObj = readJsonFile(sysGet, 'sub_' + subIdGet + '.json', null);
      return jsonOutput({ ok: true, found: Boolean(subObj), submission: subObj });
    }

    if (action === 'lookup_submission') {
      var lClass = String(data.className || '').trim().toUpperCase();
      var lStudentId = Number(data.studentId) || 0;
      var lExamId = String(data.examId || '').trim();
      var rootLk = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
      var sysLk = getSystemDataFolder(rootLk);
      var lkArr = readJsonFile(sysLk, INDEX_FILE_NAME, []);
      var best = null;
      for (var k = 0; k < lkArr.length; k++) {
        var row = lkArr[k];
        if (
          String(row.className || '').toUpperCase() === lClass &&
          Number(row.studentId) === lStudentId &&
          String(row.examId || '') === lExamId
        ) {
          if (!best) {
            best = row;
          } else if (row.status === 'confirmed' && best.status !== 'confirmed') {
            best = row;
          } else if (String(row.submittedAt || '') > String(best.submittedAt || '')) {
            best = row;
          }
        }
      }
      return jsonOutput({ ok: true, found: Boolean(best), submission: best });
    }

    if (action === 'save_submission' || action === 'save_grade') {
      var subPayload = data.submission;
      if (!subPayload || !subPayload.id) {
        return jsonOutput({ ok: false, error: 'Thieu du lieu bai nop.' });
      }
      var lock = LockService.getScriptLock();
      lock.waitLock(12000);
      try {
        var rootSave = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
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
          if (currentIndex[idx] && currentIndex[idx].id === compact.id) {
            currentIndex[idx] = compact;
            replaced = true;
            break;
          }
        }
        if (!replaced) {
          currentIndex.unshift(compact);
        }
        currentIndex.sort(function(a, b) {
          return String(b.submittedAt || '').localeCompare(String(a.submittedAt || ''));
        });
        upsertTextFile(sysSave, INDEX_FILE_NAME, JSON.stringify(currentIndex), MimeType.PLAIN_TEXT);

        if (action === 'save_grade') {
          writeGradebookCsv(rootSave, currentIndex);
        }
        return jsonOutput({ ok: true, submissionId: compact.id });
      } finally {
        lock.releaseLock();
      }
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
          var rootDel = getOrCreateRootFolder(data.folderName || DEFAULT_FOLDER_NAME);
          var sysDel = getSystemDataFolder(rootDel);
          var jsonIter = sysDel.getFilesByName('sub_' + delSubId + '.json');
          while (jsonIter.hasNext()) {
            var jf = jsonIter.next();
            if (!jf.isTrashed()) jf.setTrashed(true);
          }
          var idxNow = readJsonFile(sysDel, INDEX_FILE_NAME, []);
          if (Array.isArray(idxNow)) {
            var nextIdx = idxNow.filter(function(item) { return item && item.id !== delSubId; });
            upsertTextFile(sysDel, INDEX_FILE_NAME, JSON.stringify(nextIdx), MimeType.PLAIN_TEXT);
            writeGradebookCsv(rootDel, nextIdx);
          }
        }
        return jsonOutput({ ok: true });
      } finally {
        lockDel.releaseLock();
      }
    }

    return jsonOutput({ ok: false, error: 'Thao tac khong hop le: ' + action });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err) });
  }
}
`;
