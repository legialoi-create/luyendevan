import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  Check,
  CheckCircle2,
  Clock,
  CloudUpload,
  Copy,
  Database,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  HardDrive,
  LayoutDashboard,
  Loader2,
  LogOut,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  X,
} from 'lucide-react';
import type { AnalyticsSummary, ClassInfo, IntegrityReport, SubmissionDetail, TeacherExam } from '../../types.ts';
import { GRADE_LEVELS, QUESTION_DEFINITIONS } from '../../types.ts';
import { apiJson } from '../../lib/api.ts';
import {
  auditEmptyImageSubmissionsAdminFirestore,
  autoPurgeExpiredPendingImagesFirestore,
  checkLocalSeedAvailable,
  confirmSubmissionAdminFirestore,
  getExamImageStorageStatsFirestore,
  getSubmissionDetailAdminFirestore,
  purgeExamPendingImagesAdminFirestore,
  saveAiDraftAdminFirestore,
  saveGradingPdfMetaAdminFirestore,
  syncDriveGradesToFirestoreAdminFirestore,
  syncLocalSqliteSeedToFirestore,
  syncSheetsFallbackToFirestoreAdminFirestore,
  type ExamImageStorageSummary,
  type LocalSeedCheckResult,
} from '../../lib/firestoreStore.ts';
import {
  DEFAULT_DRIVE_SCRIPT_URL,
  DRIVE_ROOT_FOLDER_NAME,
  fetchFileFromDriveViaAppsScript,
  getEffectiveDriveScriptUrl,
  GOOGLE_APPS_SCRIPT_CODE,
  isDriveStorageConfigured,
  pingGoogleDriveAppsScript,
  sanitizeDriveScriptUrl,
  saveLocalDriveScriptUrlOverride,
  uploadGradingPdfToDriveViaAppsScript,
} from '../../lib/driveStorage.ts';
import {
  flushDriveSyncQueue,
  getDriveSyncQueueSnapshot,
  subscribeDriveSyncQueue,
  type DriveSyncQueueSnapshot,
} from '../../lib/driveSyncQueue.ts';
import {
  deleteCachedGradingPdf,
  formatVnDateTime,
  formatVnScore,
  getCachedGradingPdf,
  saveCachedGradingPdf,
} from '../../lib/draftDb.ts';
import {
  blobToDataUrl,
  buildSubmissionGradingPdf,
  copyTextToClipboard,
  DEFAULT_GEMINI_GEM_URL,
  DEFAULT_GEMINI_SKILL_COMMAND,
  downloadChromeExtensionZip,
  extractIntegrityAlert,
  GEMINI_CUSTOM_GEM_SKILL,
  getSavedGeminiGemUrl,
  getSavedGeminiSkillCommand,
  parseGeminiManualResultJson,
  probeGeminiExtension,
  saveGeminiGemUrl,
  saveGeminiSkillCommand,
  type SubmissionPdfPackageResult,
} from '../../lib/geminiManualBridge.ts';
import {
  BatchQueuePanel,
  BulkConfirmModal,
  type BatchQueueItem,
  type BulkConfirmCandidate,
} from './BatchGradingPanel.tsx';
import { TeacherDataImportTab } from './TeacherDataImportTab.tsx';
import { TeacherGradebookTab } from './TeacherGradebookTab.tsx';
import { TeacherSubmissionReviewModal } from './TeacherSubmissionReviewModal.tsx';

interface UngradedSubmissionRow {
  id: string;
  student_name: string;
  class_name: string;
  exam_id: string;
  exam_title: string;
  status: string;
  ai_score_total: number | null;
  official_score_total: number | null;
  submitted_at: string;
  confirmed_at: string | null;
  pending_image_count: number;
  storage_repo?: 'google_drive' | 'firestore' | 'mixed' | 'none';
  error_message: string | null;
  has_ai_alert?: boolean;
  integrity_alert_label?: string | null;
}

interface DashboardData {
  integrity: IntegrityReport;
  kpis: {
    students7A5: number;
    students7A6: number;
    totalStudents: number;
    totalSubmissions: number;
    gradingCount: number;
    aiGradedCount: number;
    awaitingConfirmationCount: number;
    confirmedCount: number;
    ungradedCount?: number;
  };
  ungradedSubmissions?: UngradedSubmissionRow[];
  recentSubmissions: Array<{
    id: string;
    student_name: string;
    class_name: string;
    exam_id: string;
    exam_title: string;
    status: string;
    ai_score_total: number | null;
    official_score_total: number | null;
    submitted_at: string;
    confirmed_at: string | null;
    ai_retry_pending?: boolean;
    ai_retry_count?: number;
    next_ai_retry_at?: string | null;
    pending_image_count?: number;
    storage_repo?: 'google_drive' | 'firestore' | 'mixed' | 'none';
    error_message?: string | null;
    has_ai_alert?: boolean;
    integrity_alert_label?: string | null;
  }>;
}

interface SubmissionRow {
  id: string;
  student_name: string;
  class_name: string;
  exam_id: string;
  exam_title: string;
  status: string;
  ai_score_total: number | null;
  official_score_total: number | null;
  submitted_at: string;
  confirmed_at?: string | null;
  ai_retry_pending?: boolean;
  ai_retry_count?: number;
  next_ai_retry_at?: string | null;
  last_ai_retry_at?: string | null;
  pending_image_count?: number;
  image_slot_count?: number;
  missing_image_count?: number;
  has_empty_image_frames?: boolean;
  storage_repo?: 'google_drive' | 'firestore' | 'mixed' | 'none';
  error_message?: string | null;
  has_ai_alert?: boolean;
  integrity_alert_label?: string | null;
}

interface TeacherPortalProps {
  token: string;
  username: string;
  onLogout: () => void;
}

type TeacherTab =
  | 'dashboard'
  | 'gradebook'
  | 'submissions'
  | 'analytics'
  | 'data'
  | 'security';

function statusVietnamese(status: string): string {
  switch (status) {
    case 'confirmed':
      return 'Đã chấm & xác nhận';
    case 'awaiting_confirmation':
      return 'Đã có điểm tạm · Chờ xác nhận';
    case 'needs_teacher_review':
    case 'error':
    default:
      return 'Chưa chấm · Chờ GV chấm';
  }
}

function renderStorageRepoBadge(repo?: string) {
  if (repo === 'google_drive') {
    return (
      <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
        Kho Drive
      </span>
    );
  }
  if (repo === 'mixed') {
    return (
      <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800 text-[10px] font-semibold">
        Kho Drive + Firestore
      </span>
    );
  }
  if (repo === 'firestore') {
    return (
      <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-semibold">
        Kho Firestore
      </span>
    );
  }
  return null;
}

export function TeacherPortal({ token, username, onLogout }: TeacherPortalProps) {
  const [activeTab, setActiveTab] = useState<TeacherTab>('dashboard');
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [exams, setExams] = useState<TeacherExam[]>([]);
  const [analytics, setAnalytics] = useState<AnalyticsSummary | null>(null);

  // Submissions filter state (Section L2)
  const [subClassFilter, setSubClassFilter] = useState('');
  const [subExamFilter, setSubExamFilter] = useState('');
  const [subStatusFilter, setSubStatusFilter] = useState('');
  const [subSearch, setSubSearch] = useState('');
  const [subDate, setSubDate] = useState('');
  const [submissions, setSubmissions] = useState<SubmissionRow[]>([]);

  // Review modal state
  const [reviewingSubmissionId, setReviewingSubmissionId] = useState<string | null>(null);
  const [gradebookRefreshNonce, setGradebookRefreshNonce] = useState(0);

  // Local SQLite -> Firestore one-click migration state
  const [localSeedInfo, setLocalSeedInfo] = useState<LocalSeedCheckResult | null>(null);
  const [syncingSeed, setSyncingSeed] = useState(false);
  const [syncErr, setSyncErr] = useState<string | null>(null);

  // Quick Add Class modal state (accessible from any teacher tab)
  const [showAddClassModal, setShowAddClassModal] = useState(false);
  const [newClassGrade, setNewClassGrade] = useState<number>(7);
  const [newClassName, setNewClassName] = useState('');
  const [newClassExcelFile, setNewClassExcelFile] = useState<File | null>(null);
  const [addingClass, setAddingClass] = useState(false);
  const [addClassErr, setAddClassErr] = useState<string | null>(null);
  const [portalNotice, setPortalNotice] = useState<string | null>(null);

  // Confirm delete class modal state
  const [classToDelete, setClassToDelete] = useState<ClassInfo | null>(null);
  const [deletingClass, setDeletingClass] = useState(false);
  const [deleteClassErr, setDeleteClassErr] = useState<string | null>(null);

  // Method 2: Skill setup modal, saved Gemini URL, Skill command & Chrome extension status
  const [showGemSkillModal, setShowGemSkillModal] = useState(false);
  const [gemUrlInput, setGemUrlInput] = useState(() => getSavedGeminiGemUrl());
  const [skillCmdInput, setSkillCmdInput] = useState(() => getSavedGeminiSkillCommand());
  const [extensionReady, setExtensionReady] = useState(false);
  const [downloadingExtZip, setDownloadingExtZip] = useState(false);
  const [copiedGemSkill, setCopiedGemSkill] = useState(false);
  const [gemSetupFeedback, setGemSetupFeedback] = useState<string | null>(null);

  // Per-exam image storage cleanup ("Kết thúc thi & Xóa ảnh của đề")
  const [examImageStats, setExamImageStats] = useState<ExamImageStorageSummary[]>([]);
  const [examToEndImages, setExamToEndImages] = useState<ExamImageStorageSummary | null>(null);
  const [purgingExamImages, setPurgingExamImages] = useState(false);
  const [purgeExamImagesErr, setPurgeExamImagesErr] = useState<string | null>(null);

  // Google Drive 15 GB Web App Storage & Backup Grade Repo State (never stored in Firestore)
  const [driveUrlInput, setDriveUrlInput] = useState(() => getEffectiveDriveScriptUrl());
  const [driveTesting, setDriveTesting] = useState(false);
  const [copiedDriveScript, setCopiedDriveScript] = useState(false);
  const [driveFeedback, setDriveFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger';
    text: string;
  } | null>(null);
  const [syncingDriveToFs, setSyncingDriveToFs] = useState(false);
  const [syncingSheetsFallback, setSyncingSheetsFallback] = useState(false);
  const [sheetsSyncMessage, setSheetsSyncMessage] = useState<{
    tone: 'success' | 'warning';
    text: string;
  } | null>(null);

  const [showCleanupModal, setShowCleanupModal] = useState(false);
  const [cleanupMode, setCleanupMode] = useState<'combined' | 'before_cutoff' | 'empty_images'>('combined');
  const [cleanupCutoffLocal, setCleanupCutoffLocal] = useState('2026-12-18T15:10');
  const [cleanupLoading, setCleanupLoading] = useState(false);
  const [cleanupAllSubs, setCleanupAllSubs] = useState<SubmissionRow[]>([]);
  const [cleanupAuditedEmptyIds, setCleanupAuditedEmptyIds] = useState<Set<string>>(new Set());
  const [cleanupSelectedIds, setCleanupSelectedIds] = useState<Set<string>>(new Set());
  const [cleanupDeleting, setCleanupDeleting] = useState(false);
  const [cleanupProgress, setCleanupProgress] = useState<{ done: number; total: number } | null>(null);
  const [cleanupErr, setCleanupErr] = useState<string | null>(null);

  // Sequential AI grading queue & bulk confirm state
  const [selectedSubIds, setSelectedSubIds] = useState<Set<string>>(new Set());
  const [queueItems, setQueueItems] = useState<BatchQueueItem[]>([]);
  const [queueRunning, setQueueRunning] = useState(false);
  const [queuePaused, setQueuePaused] = useState(false);
  const [queueExpanded, setQueueExpanded] = useState(true);
  const queuePausedRef = useRef(false);
  const queueStoppedRef = useRef(false);
  const queueSkipResolverRef = useRef<(() => void) | null>(null);
  const preferredExtIdRef = useRef<string | null>(null);
  const extVersionRef = useRef<string | null>(null);
  const hasV2ExtRef = useRef(false);
  const pendingExtJobRef = useRef<{
    jobId: string;
    submissionId: string;
    resolve: (rawText: string) => void;
    reject: (err: Error) => void;
    startTimer: number | null;
    totalTimer: number | null;
  } | null>(null);

  const [showBulkConfirmModal, setShowBulkConfirmModal] = useState(false);
  const [bulkConfirmCandidates, setBulkConfirmCandidates] = useState<BulkConfirmCandidate[]>([]);
  const [bulkConfirmSelectedIds, setBulkConfirmSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirming, setBulkConfirming] = useState(false);
  const [bulkConfirmProgress, setBulkConfirmProgress] = useState<{ done: number; total: number } | null>(null);
  const [quickConfirmingId, setQuickConfirmingId] = useState<string | null>(null);
  const [driveSyncSnap, setDriveSyncSnap] = useState<DriveSyncQueueSnapshot>(() =>
    getDriveSyncQueueSnapshot()
  );

  const unmountedRef = useRef(false);

  useEffect(() => {
    unmountedRef.current = false;
    const unsubSync = subscribeDriveSyncQueue(setDriveSyncSnap);
    return () => {
      unmountedRef.current = true;
      unsubSync();
    };
  }, []);

  const refreshCore = useCallback(async () => {
    const [dashRes, examsRes] = await Promise.all([
      apiJson<DashboardData>('/api/teacher/dashboard', {}, token),
      apiJson<{ exams: TeacherExam[] }>('/api/teacher/exams', {}, token),
    ]);
    setDashboard(dashRes);
    setExams(examsRes.exams);
  }, [token]);

  const loadSubmissions = useCallback(async () => {
    const qs = new URLSearchParams();
    if (subClassFilter) qs.set('className', subClassFilter);
    if (subExamFilter) qs.set('examId', subExamFilter);
    if (subStatusFilter) qs.set('status', subStatusFilter);
    if (subSearch.trim()) qs.set('search', subSearch.trim());
    if (subDate) qs.set('date', subDate);
    const res = await apiJson<{ submissions: SubmissionRow[] }>(
      `/api/teacher/submissions?${qs.toString()}`,
      {},
      token
    );
    setSubmissions(res.submissions);
  }, [token, subClassFilter, subExamFilter, subStatusFilter, subSearch, subDate]);

  const loadAnalytics = useCallback(async () => {
    const res = await apiJson<{ analytics: AnalyticsSummary }>(
      '/api/teacher/analytics',
      {},
      token
    );
    setAnalytics(res.analytics);
  }, [token]);

  const loadExamImageStats = useCallback(async () => {
    try {
      const stats = await getExamImageStorageStatsFirestore();
      setExamImageStats(stats);
    } catch {
      // Non-fatal
    }
  }, []);

  useEffect(() => {
    void refreshCore();
    checkLocalSeedAvailable()
      .then((info) => setLocalSeedInfo(info))
      .catch(() => setLocalSeedInfo(null));
    void probeGeminiExtension(800).then((ok) => setExtensionReady(ok));
    const purgeTimer = window.setTimeout(() => {
      if (unmountedRef.current) return;
      void autoPurgeExpiredPendingImagesFirestore(30)
        .then((res) => {
          if (res.clearedImages > 0 && !unmountedRef.current) {
            setPortalNotice(
              `Hệ thống đã tự động xóa ${res.clearedImages} ảnh bài làm quá hạn 1 tháng / 30 ngày (${res.clearedSubmissions} bài) trên Google Drive & Firebase. Điểm số, bài gõ và nhận xét vẫn được giữ nguyên.`
            );
            void loadExamImageStats();
          }
        })
        .catch(() => {
          // Non-fatal
        });
    }, 4000);
    return () => {
      window.clearTimeout(purgeTimer);
    };
  }, [refreshCore, loadExamImageStats]);

  useEffect(() => {
    if (activeTab === 'submissions') {
      void loadSubmissions();
      void loadExamImageStats();
    } else if (activeTab === 'security') {
      void loadExamImageStats();
    } else if (activeTab === 'analytics') {
      void loadAnalytics();
    }
  }, [activeTab, loadSubmissions, loadAnalytics, loadExamImageStats]);

  const ungradedSubmissions = useMemo(
    () =>
      dashboard?.ungradedSubmissions ??
      (dashboard?.recentSubmissions || []).filter((s) => s.status !== 'confirmed'),
    [dashboard?.ungradedSubmissions, dashboard?.recentSubmissions]
  );
  const ungradedCount = dashboard?.kpis.ungradedCount ?? ungradedSubmissions.length;

  async function handleSyncLocalSeedToFirestore() {
    setSyncErr(null);
    setSyncingSeed(true);
    try {
      const res = await syncLocalSqliteSeedToFirestore();
      setPortalNotice(
        `Đã đồng bộ thành công lên Firebase Firestore: ${res.classesSynced} lớp, ${res.studentsSynced} học sinh và ${res.examsSynced} đề thi kèm hướng dẫn chấm.`
      );
      await refreshCore();
    } catch (err) {
      setSyncErr(err instanceof Error ? err.message : 'Không thể đồng bộ dữ liệu lên Firestore.');
    } finally {
      setSyncingSeed(false);
    }
  }

  function openAddClassModal() {
    setNewClassGrade(7);
    setNewClassName('');
    setNewClassExcelFile(null);
    setAddClassErr(null);
    setShowAddClassModal(true);
  }

  function handleQuickClassNameChange(val: string) {
    setNewClassName(val);
    if (addClassErr) setAddClassErr(null);
    const m = val.trim().match(/^(?:l[ớo]p\s*)?([6-9])/i);
    if (m) {
      setNewClassGrade(Number(m[1]));
    }
  }

  async function handleQuickAddClass(e: React.FormEvent) {
    e.preventDefault();
    setAddClassErr(null);
    const trimmed = newClassName.trim();
    if (!trimmed) {
      setAddClassErr('Vui lòng nhập tên lớp mới (ví dụ: 6A1, 7A7, 8A1, 9A1).');
      return;
    }

    setAddingClass(true);
    try {
      const res = await apiJson<{ classes: ClassInfo[] }>(
        '/api/teacher/classes',
        { method: 'POST', body: JSON.stringify({ name: trimmed, gradeLevel: newClassGrade }) },
        token
      );
      const createdName =
        res.classes.find((c) => c.name.toUpperCase() === trimmed.replace(/^l[ớo]p\s+/i, '').toUpperCase().replace(/\s+/g, ''))?.name ||
        trimmed.replace(/^l[ớo]p\s+/i, '').toUpperCase().replace(/\s+/g, '');

      let noticeText = `Đã thêm lớp ${createdName} (Khối ${newClassGrade}) thành công.`;

      if (newClassExcelFile) {
        const formData = new FormData();
        formData.append('file', newClassExcelFile);
        const excelRes = await apiJson<{ importedCount: number }>(
          `/api/teacher/classes/${encodeURIComponent(createdName)}/import-excel`,
          { method: 'POST', body: formData },
          token
        );
        noticeText = `Đã thêm lớp ${createdName} (Khối ${newClassGrade}) và nhập ${excelRes.importedCount} học sinh từ tệp Excel.`;
      }

      await refreshCore();
      setShowAddClassModal(false);
      setNewClassName('');
      setNewClassExcelFile(null);
      setPortalNotice(noticeText);
    } catch (err) {
      setAddClassErr(err instanceof Error ? err.message : 'Không thể thêm lớp mới.');
    } finally {
      setAddingClass(false);
    }
  }

  async function handleConfirmDeleteClass() {
    if (!classToDelete) return;
    setDeletingClass(true);
    setDeleteClassErr(null);
    try {
      await apiJson(
        `/api/teacher/classes/${encodeURIComponent(classToDelete.name)}`,
        { method: 'DELETE' },
        token
      );
      const removedName = classToDelete.name;
      setClassToDelete(null);
      setPortalNotice(`Đã xóa lớp ${removedName}.`);
      await refreshCore();
    } catch (err) {
      setDeleteClassErr(err instanceof Error ? err.message : 'Không thể xóa lớp này.');
    } finally {
      setDeletingClass(false);
    }
  }

  const [activatingSystem, setActivatingSystem] = useState(false);

  async function handleQuickActivateSystem() {
    setActivatingSystem(true);
    setSyncErr(null);
    try {
      await apiJson(
        '/api/teacher/integrity/confirm',
        { method: 'POST', body: JSON.stringify({ active: true }) },
        token
      );
      setPortalNotice(
        'Đã kích hoạt vận hành chính thức! Học sinh đã có thể chọn khối, lớp, họ tên và làm bài ngay.'
      );
      await refreshCore();
    } catch (err) {
      setSyncErr(err instanceof Error ? err.message : 'Không thể kích hoạt hệ thống.');
    } finally {
      setActivatingSystem(false);
    }
  }

  async function handleSyncFromSheetsFallback() {
    setSyncingSheetsFallback(true);
    setSheetsSyncMessage(null);
    try {
      const res = await syncSheetsFallbackToFirestoreAdminFirestore();
      setSheetsSyncMessage({
        tone: 'success',
        text: res.message,
      });
      setPortalNotice(res.message);
      await Promise.all([
        refreshCore(),
        loadExamImageStats(),
        activeTab === 'submissions' ? loadSubmissions() : Promise.resolve(),
      ]);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Chưa thể đồng bộ bài nộp từ Google Sheets dự phòng.';
      setSheetsSyncMessage({ tone: 'warning', text: msg });
    } finally {
      setSyncingSheetsFallback(false);
    }
  }

  function isGradedProtectedRow(s: SubmissionRow): boolean {
    return (
      s.status === 'confirmed' ||
      s.official_score_total !== null ||
      Boolean(s.confirmed_at)
    );
  }

  function parseCleanupCutoffMs(localStr: string): number {
    if (!localStr) return Number.NaN;
    const ms = new Date(`${localStr}:00+07:00`).getTime();
    return Number.isFinite(ms) ? ms : Number.NaN;
  }

  function computeMatchingCleanupIds(
    rows: SubmissionRow[],
    mode: 'combined' | 'before_cutoff' | 'empty_images',
    cutoffLocal: string,
    auditedEmpty: Set<string>
  ): Set<string> {
    const cutoffMs = parseCleanupCutoffMs(cutoffLocal);
    const next = new Set<string>();
    for (const s of rows) {
      if (isGradedProtectedRow(s)) continue;
      const isEmptyFrame = Boolean(s.has_empty_image_frames) || auditedEmpty.has(s.id);
      const subMs = Date.parse(s.submitted_at || '');
      const isBefore = Number.isFinite(cutoffMs) && Number.isFinite(subMs) && subMs < cutoffMs;
      if (
        (mode === 'combined' && (isBefore || isEmptyFrame)) ||
        (mode === 'before_cutoff' && isBefore) ||
        (mode === 'empty_images' && isEmptyFrame)
      ) {
        next.add(s.id);
      }
    }
    return next;
  }

  async function openCleanupModal() {
    setShowCleanupModal(true);
    setCleanupLoading(true);
    setCleanupErr(null);
    setCleanupProgress(null);
    try {
      const res = await apiJson<{ submissions: SubmissionRow[] }>('/api/teacher/submissions', {}, token);
      const allRows = res.submissions || [];
      const pendingAuditTargets = allRows
        .filter((r) => !isGradedProtectedRow(r) && (r.pending_image_count || 0) > 0)
        .map((r) => r.id);
      const auditedEmptyArr =
        pendingAuditTargets.length > 0
          ? await auditEmptyImageSubmissionsAdminFirestore(pendingAuditTargets)
          : [];
      const auditedSet = new Set(auditedEmptyArr);
      setCleanupAllSubs(allRows);
      setCleanupAuditedEmptyIds(auditedSet);
      setCleanupSelectedIds(
        computeMatchingCleanupIds(allRows, cleanupMode, cleanupCutoffLocal, auditedSet)
      );
    } catch (err) {
      setCleanupErr(err instanceof Error ? err.message : 'Không thể tải danh sách bài nộp.');
    } finally {
      setCleanupLoading(false);
    }
  }

  function updateCleanupCriteria(
    nextMode: 'combined' | 'before_cutoff' | 'empty_images',
    nextCutoff: string
  ) {
    setCleanupMode(nextMode);
    setCleanupCutoffLocal(nextCutoff);
    setCleanupSelectedIds(
      computeMatchingCleanupIds(cleanupAllSubs, nextMode, nextCutoff, cleanupAuditedEmptyIds)
    );
  }

  async function handleExecuteBulkCleanup() {
    const ids = Array.from(cleanupSelectedIds);
    if (ids.length === 0 || cleanupDeleting) return;
    setCleanupDeleting(true);
    setCleanupErr(null);
    setCleanupProgress({ done: 0, total: ids.length });
    let deletedOk = 0;
    let failedCount = 0;

    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      try {
        await apiJson<{ ok: boolean }>(
          `/api/teacher/submissions/${encodeURIComponent(id)}`,
          { method: 'DELETE' },
          token
        );
        void deleteCachedGradingPdf(id).catch(() => {});
        deletedOk++;
      } catch {
        failedCount++;
      }
      if (!unmountedRef.current) {
        setCleanupProgress({ done: i + 1, total: ids.length });
      }
    }

    if (unmountedRef.current) return;

    setCleanupDeleting(false);
    setShowCleanupModal(false);
    setGradebookRefreshNonce((p) => p + 1);
    setPortalNotice(
      failedCount === 0
        ? `Đã xóa sạch ${deletedOk} bài chưa có điểm / khung ảnh trống trên cả Firebase và Google Drive. Toàn bộ danh sách bài đã có điểm vẫn được giữ nguyên.`
        : `Đã xóa ${deletedOk} bài (${failedCount} bài lỗi). Toàn bộ bài đã có điểm vẫn được giữ nguyên.`
    );
    await Promise.all([refreshCore(), loadSubmissions(), loadExamImageStats()]);
  }

  const cleanupKeptGradedCount = useMemo(
    () => cleanupAllSubs.filter((s) => isGradedProtectedRow(s)).length,
    [cleanupAllSubs]
  );

  const cleanupUngradedRows = useMemo(
    () => cleanupAllSubs.filter((s) => !isGradedProtectedRow(s)),
    [cleanupAllSubs]
  );

  const classes = dashboard?.integrity.classes || [];

  // Listen to single Chrome extension responses for the sequential AI grading queue
  useEffect(() => {
    const clearPendingTimers = () => {
      const pending = pendingExtJobRef.current;
      if (!pending) return;
      if (pending.startTimer !== null) window.clearTimeout(pending.startTimer);
      if (pending.totalTimer !== null) window.clearTimeout(pending.totalTimer);
      pending.startTimer = null;
      pending.totalTimer = null;
    };

    const onExtMsg = (event: MessageEvent) => {
      if (event.source !== window) return;
      const d = event.data;
      if (!d || typeof d !== 'object' || d.source !== 'NGU_VAN_EXT') return;

      if (d.type === 'EXTENSION_READY') {
        setExtensionReady(true);
        const ver = typeof d.version === 'string' && d.version ? d.version : null;
        const extId = typeof d.extId === 'string' && d.extId ? d.extId : null;
        if (d.protocol === 'v2' && extId) {
          hasV2ExtRef.current = true;
          if (!preferredExtIdRef.current) preferredExtIdRef.current = extId;
        }
        if (ver) {
          const cur = extVersionRef.current;
          if (!cur || cur.localeCompare(ver, undefined, { numeric: true }) < 0) {
            extVersionRef.current = ver;
            if (d.protocol === 'v2' && extId) preferredExtIdRef.current = extId;
          }
        }
        return;
      }

      if (d.type === 'EXTENSION_STALE') {
        setExtensionReady(false);
        return;
      }

      const pending = pendingExtJobRef.current;
      if (!pending) return;

      if (d.type === 'JOB_STARTED' && (!d.jobId || d.jobId === pending.jobId)) {
        if (pending.startTimer !== null) {
          window.clearTimeout(pending.startTimer);
          pending.startTimer = null;
        }
        return;
      }

      if (
        d.type === 'JOB_START_FAILED' &&
        (!d.jobId || d.jobId === pending.jobId)
      ) {
        clearPendingTimers();
        pendingExtJobRef.current = null;
        pending.reject(new Error(d.error || 'Tiện ích Chrome không khởi động được.'));
        return;
      }

      if (
        (d.type === 'GEMINI_SKILL_ERROR' || d.type === 'GEMINI_JOB_ERROR') &&
        (d.submissionId === pending.submissionId || d.jobId === pending.jobId)
      ) {
        clearPendingTimers();
        pendingExtJobRef.current = null;
        pending.reject(new Error(d.error || 'Tác vụ chấm trên Gemini đã dừng hoặc quá thời gian.'));
        return;
      }

      if (
        (d.type === 'GEMINI_SKILL_RESULT' || d.type === 'GEMINI_RESULT_READY') &&
        (d.submissionId === pending.submissionId || d.jobId === pending.jobId)
      ) {
        clearPendingTimers();
        pendingExtJobRef.current = null;
        pending.resolve(String(d.rawText || ''));
      }
    };

    window.addEventListener('message', onExtMsg);
    return () => {
      window.removeEventListener('message', onExtMsg);
      clearPendingTimers();
    };
  }, []);

  // Keep selectedSubIds trimmed to visible submission rows when filters change
  useEffect(() => {
    setSelectedSubIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(submissions.map((s) => s.id));
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [submissions]);

  const ungradedListForDashboard = dashboard?.ungradedSubmissions || [];
  const dashPendingAiRows = useMemo(
    () =>
      ungradedListForDashboard.filter(
        (s) => s.status !== 'confirmed' && s.ai_score_total === null
      ),
    [ungradedListForDashboard]
  );
  const dashReadyToConfirmRows = useMemo(
    () =>
      ungradedListForDashboard.filter(
        (s) => s.status !== 'confirmed' && s.ai_score_total !== null
      ),
    [ungradedListForDashboard]
  );

  const subPendingAiRows = useMemo(() => {
    const base =
      selectedSubIds.size > 0
        ? submissions.filter((s) => selectedSubIds.has(s.id))
        : submissions;
    return base.filter((s) => s.status !== 'confirmed' && s.ai_score_total === null);
  }, [submissions, selectedSubIds]);

  const subReadyToConfirmRows = useMemo(() => {
    const base =
      selectedSubIds.size > 0
        ? submissions.filter((s) => selectedSubIds.has(s.id))
        : submissions;
    return base.filter((s) => s.status !== 'confirmed' && s.ai_score_total !== null);
  }, [submissions, selectedSubIds]);

  const subSelectableIds = useMemo(
    () => submissions.filter((s) => s.status !== 'confirmed').map((s) => s.id),
    [submissions]
  );

  async function prepareGradingPdfForQueue(
    subDetail: SubmissionDetail
  ): Promise<SubmissionPdfPackageResult> {
    const imgKey = (subDetail.images || [])
      .map((img) => `${img.id}:${img.driveFileId || img.url || 'missing'}`)
      .join('|');
    const cacheSig = `${subDetail.submittedAt || ''}:${subDetail.images.length}:${subDetail.pdfFileId || ''}:${imgKey}`;

    const cached = await getCachedGradingPdf(subDetail.id, cacheSig);
    if (cached) {
      return {
        blob: cached.blob,
        dataUrl: cached.dataUrl,
        fileName: cached.fileName,
        totalPages: cached.totalPages,
        photoPageCount: cached.photoPageCount,
        studentPdfPageCount: cached.studentPdfPageCount,
        rotatedCount: cached.rotatedCount,
        croppedBlankPercent: cached.croppedBlankPercent,
        byteSize: cached.byteSize,
      };
    }

    const existingDrivePdfId = subDetail.gradingPdf?.fileId || subDetail.pdfFileId || null;
    if (existingDrivePdfId && isDriveStorageConfigured()) {
      try {
        const fetched = await fetchFileFromDriveViaAppsScript(existingDrivePdfId);
        const dataUrl = await blobToDataUrl(fetched.blob);
        const fallbackName =
          subDetail.gradingPdf?.fileName ||
          `${subDetail.className}_${subDetail.studentName.replace(/\s+/g, '_')}_tron_bo_bai_lam.pdf`;
        const drivePkg: SubmissionPdfPackageResult = {
          blob: fetched.blob,
          dataUrl,
          fileName: fetched.fileName || fallbackName,
          totalPages: subDetail.images.length + 1,
          photoPageCount: subDetail.images.length,
          studentPdfPageCount: 0,
          rotatedCount: 0,
          croppedBlankPercent: 0,
          byteSize: fetched.blob.size,
        };
        void saveCachedGradingPdf({ submissionId: subDetail.id, signature: cacheSig, ...drivePkg, cachedAt: Date.now() });
        return drivePkg;
      } catch {
        // Fallback to building fresh PDF
      }
    }

    const freshPkg = await buildSubmissionGradingPdf(subDetail, token);
    void saveCachedGradingPdf({ submissionId: subDetail.id, signature: cacheSig, ...freshPkg, cachedAt: Date.now() });
    if (isDriveStorageConfigured()) {
      void uploadGradingPdfToDriveViaAppsScript({
        blob: freshPkg.blob,
        fileName: freshPkg.fileName,
        className: subDetail.className,
        examId: subDetail.examId,
        examName: subDetail.examTitle,
        studentName: subDetail.studentName,
        submissionId: subDetail.id,
      })
        .then((meta) => saveGradingPdfMetaAdminFirestore(subDetail.id, meta))
        .catch(() => {});
    }
    return freshPkg;
  }

  function dispatchQueueJobToExtension(
    subDetail: SubmissionDetail,
    pdfPkg: SubmissionPdfPackageResult,
    expectedMaxScore: number,
    skillCmd: string
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const jobId = `batch_${subDetail.id}_${Date.now()}`;
      const startTimer = window.setTimeout(() => {
        const cur = pendingExtJobRef.current;
        if (cur && cur.jobId === jobId) {
          if (cur.totalTimer !== null) window.clearTimeout(cur.totalTimer);
          pendingExtJobRef.current = null;
          reject(new Error('Tiện ích Chrome không phản hồi mở tab Gemini (thử bấm F5 lại trang web).'));
        }
      }, 25000);
      const totalTimer = window.setTimeout(() => {
        const cur = pendingExtJobRef.current;
        if (cur && cur.jobId === jobId) {
          if (cur.startTimer !== null) window.clearTimeout(cur.startTimer);
          pendingExtJobRef.current = null;
          reject(new Error('Quá 6 phút chờ phản hồi JSON từ Google Gemini.'));
        }
      }, 360000);

      pendingExtJobRef.current = {
        jobId,
        submissionId: subDetail.id,
        resolve,
        reject,
        startTimer,
        totalTimer,
      };
      queueSkipResolverRef.current = () => {
        const cur = pendingExtJobRef.current;
        if (cur && cur.jobId === jobId) {
          if (cur.startTimer !== null) window.clearTimeout(cur.startTimer);
          if (cur.totalTimer !== null) window.clearTimeout(cur.totalTimer);
          pendingExtJobRef.current = null;
          reject(new Error('__SKIPPED_BY_TEACHER__'));
        }
      };

      const useV2 = hasV2ExtRef.current && Boolean(preferredExtIdRef.current);
      window.postMessage(
        {
          source: 'NGU_VAN_APP',
          type: useV2 ? 'START_GEMINI_SKILL_GRADE_V2' : 'START_GEMINI_SKILL_GRADE',
          targetExtId: useV2 ? preferredExtIdRef.current || undefined : undefined,
          jobId,
          submissionId: subDetail.id,
          studentName: subDetail.studentName,
          className: subDetail.className,
          examTitle: subDetail.examTitle,
          expectedMaxScore,
          pdfUrl: subDetail.gradingPdf?.viewUrl || subDetail.gradingPdf?.url || subDetail.pdfUrl || '',
          geminiUrl: getSavedGeminiGemUrl(),
          skillCommand: skillCmd,
          fileDataUrl: pdfPkg.dataUrl,
          fileName: pdfPkg.fileName,
          fileMimeType: 'application/pdf',
        },
        '*'
      );
    });
  }

  async function runBatchQueue(seedItems: BatchQueueItem[]) {
    if (queueRunning || seedItems.length === 0) return;

    const extOk = extensionReady ? true : await probeGeminiExtension(1200);
    setExtensionReady(extOk);
    if (!extOk) {
      setPortalNotice(
        'Chưa phát hiện Tiện ích Chrome v2.3.1 để chạy hàng đợi AI chấm tự động. Cô/thầy cài tiện ích (hoặc bấm F5 nếu vừa cài) rồi bấm lại "AI chấm tất cả".'
      );
      return;
    }

    const skillCmd = getSavedGeminiSkillCommand();
    queueStoppedRef.current = false;
    queuePausedRef.current = false;
    setQueuePaused(false);
    setQueueExpanded(true);
    setQueueItems(seedItems);
    setQueueRunning(true);

    const patchItem = (id: string, patch: Partial<BatchQueueItem>) => {
      setQueueItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    };

    try {
      for (let i = 0; i < seedItems.length; i++) {
        if (queueStoppedRef.current || unmountedRef.current) break;

        while (queuePausedRef.current && !queueStoppedRef.current && !unmountedRef.current) {
          await new Promise((r) => setTimeout(r, 350));
        }
        if (queueStoppedRef.current || unmountedRef.current) break;

        const target = seedItems[i];
        patchItem(target.id, { state: 'preparing_pdf', note: undefined });

        try {
          const detailRes = await getSubmissionDetailAdminFirestore(target.id);
          const subDetail = detailRes.submission;

          if (subDetail.status === 'confirmed') {
            patchItem(target.id, { state: 'skipped', note: 'Bài này đã được xác nhận điểm chính thức.' });
            continue;
          }

          const usableAttachments = (subDetail.images || []).filter(
            (img) =>
              (img.mimeType.startsWith('image/') || img.mimeType === 'application/pdf') &&
              (Boolean(img.url) || Boolean(img.driveFileId))
          );
          if (subDetail.images.length > 0 && usableAttachments.length === 0) {
            patchItem(target.id, {
              state: 'skipped',
              note: `Thiếu ảnh thật (${subDetail.images.length} khung ảnh rỗng) — nên yêu cầu HS nộp lại.`,
            });
            continue;
          }

          const pdfPkg = await prepareGradingPdfForQueue(subDetail);
          if (queueStoppedRef.current || unmountedRef.current) break;

          const expectedMax =
            QUESTION_DEFINITIONS.reduce((sum, q) => sum + (Number(q.defaultMaxScore) || 0), 0) || 10;

          patchItem(target.id, { state: 'grading', note: `Đang gửi PDF ${pdfPkg.totalPages} trang sang ${skillCmd}...` });

          const rawReply = await dispatchQueueJobToExtension(subDetail, pdfPkg, expectedMax, skillCmd);

          patchItem(target.id, { state: 'saving', note: 'Đang kiểm tra JSON và lưu nháp điểm...' });

          const parsed = parseGeminiManualResultJson(rawReply, expectedMax);
          const alertInfo = extractIntegrityAlert({
            ocrWarnings: parsed.ocrWarnings,
            mistakes: parsed.summary.mistakes,
            questionImprovements: parsed.questions.map((q) => q.improvements),
          });

          await saveAiDraftAdminFirestore(subDetail.id, {
            questions: parsed.questions,
            summary: parsed.summary,
            scores: parsed.scores,
            ocrWarnings: parsed.ocrWarnings,
            skillCommand: skillCmd,
          });

          patchItem(target.id, {
            state: 'done',
            scoreTotal: parsed.scores.total,
            maxTotal: parsed.maxScores.total,
            hasAlert: alertInfo.hasAlert,
            note: alertInfo.hasAlert
              ? alertInfo.shortLabel
              : parsed.ocrWarnings.length > 0
                ? parsed.ocrWarnings.join(' | ')
                : 'Đã lưu nháp điểm, sẵn sàng xác nhận.',
          });

          // Refresh live tables so teachers can confirm individually even while queue continues
          void refreshCore();
          if (activeTab === 'submissions') void loadSubmissions();
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Lỗi không xác định khi chấm bài.';
          if (msg === '__SKIPPED_BY_TEACHER__') {
            patchItem(target.id, { state: 'skipped', note: 'Giáo viên đã bỏ qua bài này.' });
          } else {
            patchItem(target.id, { state: 'error', note: msg });
          }
        } finally {
          queueSkipResolverRef.current = null;
        }

        // Cooldown between submissions so Gemini resets cleanly before opening the next paper
        if (i < seedItems.length - 1 && !queueStoppedRef.current && !unmountedRef.current) {
          patchItem(seedItems[i + 1].id, {
            note: 'Chờ vài giây để Gemini ổn định rồi tự chuyển sang chấm...',
          });
          for (let step = 0; step < 8; step++) {
            if (queueStoppedRef.current || unmountedRef.current) break;
            await new Promise((r) => setTimeout(r, 500));
          }
        }
      }
    } finally {
      queueSkipResolverRef.current = null;
      setQueueRunning(false);
      setQueuePaused(false);
      queuePausedRef.current = false;
      void refreshCore();
      void loadSubmissions();
      setGradebookRefreshNonce((p) => p + 1);
    }
  }

  function handleStartBatchAiFromRows(
    rows: Array<{ id: string; student_name: string; class_name: string; exam_title: string }>
  ) {
    if (rows.length === 0) return;
    const seed: BatchQueueItem[] = rows.map((r) => ({
      id: r.id,
      studentName: r.student_name,
      className: r.class_name,
      examTitle: r.exam_title,
      state: 'queued',
    }));
    void runBatchQueue(seed);
  }

  function handleRetryFailedQueueItems() {
    const failed = queueItems.filter((it) => it.state === 'error');
    if (failed.length === 0) return;
    void runBatchQueue(failed.map((it) => ({ ...it, state: 'queued', note: undefined })));
  }

  function openBulkConfirmModal(
    rows: Array<{
      id: string;
      student_name: string;
      class_name: string;
      exam_title: string;
      ai_score_total: number | null;
      has_ai_alert?: boolean;
      integrity_alert_label?: string | null;
    }>
  ) {
    const candidates: BulkConfirmCandidate[] = rows
      .filter((r) => r.ai_score_total !== null)
      .map((r) => ({
        id: r.id,
        studentName: r.student_name,
        className: r.class_name,
        examTitle: r.exam_title,
        aiScoreTotal: r.ai_score_total as number,
        hasAiAlert: Boolean(r.has_ai_alert),
        alertLabel: r.integrity_alert_label,
      }));
    if (candidates.length === 0) return;
    setBulkConfirmCandidates(candidates);
    // Pre-uncheck flagged AI/violation submissions so teachers manually review them first
    setBulkConfirmSelectedIds(
      new Set(candidates.filter((c) => !c.hasAiAlert).map((c) => c.id))
    );
    setBulkConfirmProgress(null);
    setShowBulkConfirmModal(true);
  }

  async function handleExecuteBulkConfirm() {
    const ids = Array.from(bulkConfirmSelectedIds);
    if (ids.length === 0) return;
    setBulkConfirming(true);
    setBulkConfirmProgress({ done: 0, total: ids.length });
    let okCount = 0;
    let errCount = 0;
    for (let i = 0; i < ids.length; i++) {
      try {
        await confirmSubmissionAdminFirestore(ids[i], {
          adjustmentReason: 'Giáo viên xác nhận đồng loạt từ điểm AI tạm',
        });
        okCount++;
      } catch {
        errCount++;
      }
      setBulkConfirmProgress({ done: i + 1, total: ids.length });
    }
    setBulkConfirming(false);
    setShowBulkConfirmModal(false);
    setBulkConfirmProgress(null);
    setSelectedSubIds(new Set());
    setPortalNotice(
      errCount === 0
        ? `Đã xác nhận đồng loạt thành công ${okCount} bài điểm chính thức trên Firebase (đang sao lưu dự phòng ngầm sang Google Drive).`
        : `Đã xác nhận ${okCount} bài (${errCount} bài lỗi). Cô/thầy kiểm tra lại các bài còn chờ.`
    );
    setGradebookRefreshNonce((p) => p + 1);
    await Promise.all([refreshCore(), loadSubmissions(), loadExamImageStats()]);
  }

  async function handleQuickConfirmSingle(submissionId: string) {
    setQuickConfirmingId(submissionId);
    try {
      await confirmSubmissionAdminFirestore(submissionId, {
        adjustmentReason: 'Giáo viên xác nhận nhanh từ điểm AI tạm',
      });
      setPortalNotice('Đã xác nhận điểm chính thức ngay trên Firebase (đang sao lưu dự phòng ngầm sang Google Drive).');
      setGradebookRefreshNonce((p) => p + 1);
      await Promise.all([refreshCore(), loadSubmissions()]);
    } catch (err) {
      setPortalNotice(err instanceof Error ? err.message : 'Không thể xác nhận điểm.');
    } finally {
      setQuickConfirmingId(null);
    }
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Teacher Sub-Header & Navigation */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <p className="text-xs font-semibold text-blue-700">
            Khu vực quản trị giáo viên · Tài khoản {username}
          </p>
          <h1 className="text-xl font-bold text-slate-900 mt-0.5">
            Quản lý Luyện tập Ngữ văn 7 – Trường THCS Nam Cửa Việt
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ['dashboard', 'Tổng quan', LayoutDashboard],
              ['gradebook', 'Sổ điểm theo lớp', Table2],
              ['submissions', 'Bài nộp', FileCheck2],
              ['analytics', 'Thống kê', BarChart3],
              ['data', 'Đề & Danh sách lớp', Database],
              ['security', 'Tài khoản & Lưu trữ', ShieldCheck],
            ] as const
          ).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              onClick={() => setActiveTab(key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === key
                  ? 'bg-blue-700 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
              {key === 'submissions' && ungradedCount > 0 && (
                <span
                  className={`ml-0.5 px-1.5 py-0.5 rounded-full text-[11px] font-bold tabular-nums leading-none ${
                    activeTab === 'submissions'
                      ? 'bg-white text-red-700'
                      : 'bg-red-600 text-white'
                  }`}
                >
                  {ungradedCount}
                </span>
              )}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setGemSetupFeedback(null);
              setShowGemSkillModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-900 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-blue-700" />
            Skill Gemini
          </button>
          <button
            type="button"
            onClick={openAddClassModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Thêm lớp
          </button>
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            Đăng xuất
          </button>
        </div>
      </div>

      {portalNotice && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3 text-sm text-emerald-900">
          <span>{portalNotice}</span>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => setPortalNotice(null)}
            className="p-1 rounded-lg hover:bg-emerald-100 text-emerald-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {driveSyncSnap.pendingCount > 0 && (
        <div className="px-4 py-2.5 rounded-xl bg-blue-50/80 border border-blue-200 flex flex-wrap items-center justify-between gap-3 text-xs sm:text-sm text-blue-900">
          <div className="flex items-center gap-2">
            {driveSyncSnap.syncing ? (
              <Loader2 className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
            ) : (
              <HardDrive className="w-4 h-4 text-blue-700 shrink-0" />
            )}
            <span>
              {driveSyncSnap.syncing
                ? `Đang sao lưu ngầm ${driveSyncSnap.pendingCount} bản ghi sang Google Drive...`
                : `Còn ${driveSyncSnap.pendingCount} bản sao dự phòng đang chờ đồng bộ ngầm sang Google Drive${
                    driveSyncSnap.retryingCount > 0 ? ' (sẽ tự thử lại)' : ''
                  }.`}
            </span>
          </div>
          {!driveSyncSnap.syncing && (
            <button
              type="button"
              onClick={() => void flushDriveSyncQueue({ forceRetryAll: true })}
              className="px-2.5 py-1 rounded-lg bg-white border border-blue-200 hover:bg-blue-100 text-blue-800 text-xs font-semibold cursor-pointer"
            >
              Đồng bộ ngay
            </button>
          )}
        </div>
      )}

      {queueItems.length > 0 && (
        <BatchQueuePanel
          items={queueItems}
          running={queueRunning}
          paused={queuePaused}
          expanded={queueExpanded}
          onToggleExpand={() => setQueueExpanded((p) => !p)}
          onTogglePause={() => {
            const next = !queuePausedRef.current;
            queuePausedRef.current = next;
            setQueuePaused(next);
          }}
          onSkipCurrent={() => {
            queueSkipResolverRef.current?.();
          }}
          onStop={() => {
            queueStoppedRef.current = true;
            queuePausedRef.current = false;
            setQueuePaused(false);
            queueSkipResolverRef.current?.();
          }}
          onRetryFailed={handleRetryFailedQueueItems}
          onOpenSubmission={(id) => setReviewingSubmissionId(id)}
          onClose={() => setQueueItems([])}
        />
      )}

      {/* TAB 1: DASHBOARD (Section L1) */}
      {activeTab === 'dashboard' && dashboard && (
        <div className="space-y-6">
          {localSeedInfo?.available &&
            (dashboard.integrity.examsExtracted === 0 || dashboard.kpis.totalStudents === 0) && (
              <div className="p-5 rounded-2xl bg-blue-50 border border-blue-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <p className="font-bold text-blue-950">
                    Phát hiện dữ liệu đã nhập trước đó ({localSeedInfo.examsCount} đề,{' '}
                    {localSeedInfo.classesCount} lớp, {localSeedInfo.studentsCount} học sinh)
                  </p>
                  <p className="text-sm text-blue-900 mt-0.5">
                    Bấm một lần để đẩy toàn bộ đề thi, hướng dẫn chấm và danh sách học sinh này lên
                    Firebase Firestore lưu trữ lâu dài (dùng chung cho cả AI Studio và Vercel).
                  </p>
                  {syncErr && <p className="text-xs text-red-700 mt-1">{syncErr}</p>}
                </div>
                <button
                  type="button"
                  disabled={syncingSeed}
                  onClick={() => void handleSyncLocalSeedToFirestore()}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                >
                  {syncingSeed ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Đang đồng bộ lên Firestore...</span>
                    </>
                  ) : (
                    <>
                      <CloudUpload className="w-4 h-4" />
                      <span>Đồng bộ lên Firebase Firestore</span>
                    </>
                  )}
                </button>
              </div>
            )}

          {!dashboard.integrity.isConfirmedActive && (
            <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="font-bold text-amber-950">
                  Hệ thống chưa kích hoạt vận hành chính thức cho học sinh
                </p>
                <p className="text-sm text-amber-900 mt-0.5">
                  {dashboard.integrity.isReadyForActivation
                    ? 'Bộ đề và danh sách học sinh đã sẵn sàng. Hãy bấm nút kích hoạt bên phải để mở phần chọn khối, lớp, tên và đề cho học sinh.'
                    : 'Hãy vào mục "Đề & Danh sách lớp" để tải tệp Word đề thi và tệp Excel danh sách học sinh trước khi kích hoạt.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {dashboard.integrity.isReadyForActivation && (
                  <button
                    type="button"
                    disabled={activatingSystem}
                    onClick={() => void handleQuickActivateSystem()}
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {activatingSystem ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    <span>Xác nhận & Kích hoạt ngay</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('data')}
                  className="px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold whitespace-nowrap cursor-pointer"
                >
                  Đề & Danh sách lớp
                </button>
              </div>
            </div>
          )}

          {/* KPI Grid (Section L1) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
            {[
              ['Học sinh 7A5', dashboard.kpis.students7A5, false],
              ['Học sinh 7A6', dashboard.kpis.students7A6, false],
              ['Tổng học sinh', dashboard.kpis.totalStudents, false],
              ['Tổng bài đã nộp', dashboard.kpis.totalSubmissions, false],
              ['Bài chưa chấm', ungradedCount, ungradedCount > 0],
              ['Đã chấm & xác nhận', dashboard.kpis.confirmedCount, false],
            ].map(([label, val, highlight]) => (
              <div
                key={String(label)}
                className={`rounded-2xl p-4 border ${
                  highlight
                    ? 'bg-red-50 border-red-300'
                    : 'bg-white border-slate-200'
                }`}
              >
                <p className={`text-xs ${highlight ? 'text-red-800 font-bold' : 'text-slate-500'}`}>
                  {label}
                </p>
                <p
                  className={`text-2xl font-bold font-mono tabular-nums mt-1.5 ${
                    highlight ? 'text-red-700' : 'text-slate-900'
                  }`}
                >
                  {val}
                </p>
              </div>
            ))}
          </div>

          {/* Ungraded Submissions Alert & Pending Teacher Grading Queue */}
          {ungradedSubmissions.length > 0 ? (
            <div className="bg-white border-2 border-amber-300 rounded-2xl overflow-hidden shadow-sm">
              <div className="px-5 py-4 bg-amber-50/90 border-b border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-amber-950 font-bold text-base">
                    <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
                    <span>
                      Thông báo: Có {ungradedCount} bài học sinh chưa chấm (Đang chờ giáo viên chấm)
                    </span>
                  </div>
                  <p className="text-xs text-amber-900 leading-relaxed">
                    Hệ thống đã tắt tự động chấm. Mọi bài học sinh nộp đều chuyển vào danh sách chờ giáo viên chấm bằng Skill Gemini hoặc nhập điểm trực tiếp.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {dashPendingAiRows.length > 0 && (
                    <button
                      type="button"
                      disabled={queueRunning}
                      onClick={() => handleStartBatchAiFromRows(dashPendingAiRows)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-xs sm:text-sm font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                    >
                      {queueRunning ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Sparkles className="w-4 h-4" />
                      )}
                      <span>AI chấm tất cả ({dashPendingAiRows.length})</span>
                    </button>
                  )}
                  {dashReadyToConfirmRows.length > 0 && (
                    <button
                      type="button"
                      disabled={bulkConfirming}
                      onClick={() => openBulkConfirmModal(dashReadyToConfirmRows)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Xác nhận đồng loạt ({dashReadyToConfirmRows.length})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSubStatusFilter('ungraded');
                      setActiveTab('submissions');
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-700 hover:bg-amber-800 text-white text-xs sm:text-sm font-bold whitespace-nowrap cursor-pointer"
                  >
                    <BookOpenCheck className="w-4 h-4" />
                    <span>Xem tất cả ({ungradedCount})</span>
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs">
                      <th className="py-2.5 px-4 text-left font-semibold">Học sinh · Lớp</th>
                      <th className="py-2.5 px-4 text-left font-semibold">Đề</th>
                      <th className="py-2.5 px-4 text-left font-semibold">Giờ nộp &amp; Ảnh bài làm</th>
                      <th className="py-2.5 px-4 text-left font-semibold">Trạng thái</th>
                      <th className="py-2.5 px-4 text-right font-semibold">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {ungradedSubmissions.slice(0, 15).map((item) => (
                      <tr
                        key={item.id}
                        className={item.has_ai_alert ? 'bg-red-50/50 hover:bg-red-50/80' : 'hover:bg-amber-50/30'}
                      >
                        <td className="py-3 px-4">
                          <p className="font-semibold text-slate-900">{item.student_name}</p>
                          <p className="text-xs text-slate-500">Lớp {item.class_name}</p>
                        </td>
                        <td className="py-3 px-4 text-slate-700 text-xs sm:text-sm">
                          {item.exam_title}
                        </td>
                        <td className="py-3 px-4 text-xs text-slate-600 tabular-nums">
                          <p>{formatVnDateTime(item.submitted_at)}</p>
                          {(item.pending_image_count ?? 0) > 0 && (
                            <p className="text-blue-800 font-semibold mt-0.5">
                              {item.pending_image_count} ảnh bài làm đã lưu
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs font-semibold">
                          <span className="inline-flex items-center gap-1.5 text-amber-900">
                            <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                            <span>{statusVietnamese(item.status)}</span>
                          </span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {renderStorageRepoBadge(item.storage_repo)}
                            {item.has_ai_alert && (
                              <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-100 border border-red-300 text-red-800 text-[11px] font-bold">
                                {item.integrity_alert_label || 'Cảnh báo sử dụng AI'}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            {item.ai_score_total !== null && (
                              <span className="px-2 py-1 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 font-mono text-xs font-bold tabular-nums">
                                AI: {formatVnScore(item.ai_score_total)}
                              </span>
                            )}
                            {item.ai_score_total !== null && !item.has_ai_alert && (
                              <button
                                type="button"
                                disabled={quickConfirmingId === item.id}
                                onClick={() => void handleQuickConfirmSingle(item.id)}
                                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                              >
                                {quickConfirmingId === item.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Check className="w-3.5 h-3.5" />
                                )}
                                <span>Xác nhận</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setReviewingSubmissionId(item.id)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                            >
                              <BookOpenCheck className="w-3.5 h-3.5" />
                              <span>{item.ai_score_total !== null ? 'Xem & sửa' : 'Chấm bài ngay'}</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {ungradedSubmissions.length > 15 && (
                <div className="px-5 py-2.5 bg-slate-50 border-t border-slate-200 text-xs text-slate-600 flex items-center justify-between">
                  <span>Đang hiện 15/{ungradedSubmissions.length} bài chưa chấm mới nhất.</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSubStatusFilter('ungraded');
                      setActiveTab('submissions');
                    }}
                    className="font-bold text-blue-700 hover:underline cursor-pointer"
                  >
                    Xem đủ {ungradedSubmissions.length} bài →
                  </button>
                </div>
              )}
            </div>
          ) : dashboard.kpis.totalSubmissions > 0 ? (
            <div className="px-5 py-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5 text-sm text-emerald-900 font-semibold">
              <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
              <span>Tất cả bài nộp ({dashboard.kpis.totalSubmissions} bài) đều đã được giáo viên chấm và xác nhận điểm.</span>
            </div>
          ) : null}

          {/* All Classes Overview */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900">Các lớp đang quản lý</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={openAddClassModal}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-bold cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Thêm lớp
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('data')}
                  className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs sm:text-sm font-semibold text-slate-700 cursor-pointer"
                >
                  Nhập Excel danh sách
                </button>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {classes.map((c) => (
                <div
                  key={c.name}
                  className="p-3.5 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-blue-50/20 transition-colors flex flex-col justify-between gap-2.5 bg-white"
                >
                  <button
                    type="button"
                    onClick={() => setActiveTab('gradebook')}
                    className="text-left w-full cursor-pointer"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-bold text-slate-900">Lớp {c.name}</p>
                      <span className="text-xs font-bold text-blue-800">Khối {c.gradeLevel}</span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {c.studentCount} học sinh
                    </p>
                  </button>

                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => setActiveTab('gradebook')}
                      className="text-xs font-semibold text-blue-800 hover:underline cursor-pointer"
                    >
                      Xem sổ điểm
                    </button>
                    <button
                      type="button"
                      aria-label={`Xóa lớp ${c.name}`}
                      onClick={() => {
                        setDeleteClassErr(null);
                        setClassToDelete(c);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Xóa lớp</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Recent Submissions */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Bài nộp mới nhất</h2>
              <button
                type="button"
                onClick={() => setActiveTab('submissions')}
                className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
              >
                Xem tất cả bài nộp
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-2.5 px-4 text-left font-semibold">Học sinh</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Lớp</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Đề</th>
                    <th className="py-2.5 px-4 text-right font-semibold">Điểm AI</th>
                    <th className="py-2.5 px-4 text-right font-semibold">Điểm chính thức</th>
                    <th className="py-2.5 px-4 text-left font-semibold">Trạng thái</th>
                    <th className="py-2.5 px-4 text-right font-semibold">Kiểm tra</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {dashboard.recentSubmissions.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        Chưa có học sinh nào nộp bài.
                      </td>
                    </tr>
                  ) : (
                    dashboard.recentSubmissions.map((s) => {
                      const isUngraded = s.status !== 'confirmed';
                      return (
                        <tr
                          key={s.id}
                          className={
                            s.has_ai_alert
                              ? 'bg-red-50/50 hover:bg-red-50/80'
                              : isUngraded
                                ? 'bg-amber-50/30 hover:bg-amber-50/60'
                                : 'hover:bg-slate-50/70'
                          }
                        >
                          <td className="py-2.5 px-4 font-medium text-slate-900">{s.student_name}</td>
                          <td className="py-2.5 px-4 text-slate-700">{s.class_name}</td>
                          <td className="py-2.5 px-4 text-slate-700">{s.exam_title}</td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                            {s.ai_score_total !== null ? formatVnScore(s.ai_score_total) : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums font-bold text-blue-900">
                            {s.official_score_total !== null
                              ? formatVnScore(s.official_score_total)
                              : '—'}
                          </td>
                          <td className="py-2.5 px-4 text-xs font-semibold text-slate-700">
                            <span className={isUngraded ? 'text-red-700 font-bold' : 'text-emerald-700'}>
                              {statusVietnamese(s.status)}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {renderStorageRepoBadge(s.storage_repo)}
                              {s.has_ai_alert && (
                                <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-100 border border-red-300 text-red-800 text-[11px] font-bold">
                                  {s.integrity_alert_label || 'Cảnh báo sử dụng AI'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => setReviewingSubmissionId(s.id)}
                              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                                isUngraded
                                  ? 'bg-red-600 hover:bg-red-700 text-white font-bold'
                                  : 'bg-blue-50 hover:bg-blue-100 text-blue-800'
                              }`}
                            >
                              <Eye className="w-3.5 h-3.5" />
                              {isUngraded ? 'Chấm bài' : 'Mở bài'}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: GRADEBOOKS (Sections P2-P7) */}
      {activeTab === 'gradebook' && (
        <TeacherGradebookTab
          token={token}
          classes={classes}
          exams={exams}
          onOpenSubmission={(id) => setReviewingSubmissionId(id)}
          onAddClass={openAddClassModal}
          refreshNonce={gradebookRefreshNonce}
        />
      )}

      {/* TAB 3: FILTERED SUBMISSIONS LIST (Section L2) */}
      {activeTab === 'submissions' && (
        <div className="space-y-4">
          {ungradedCount > 0 && (
            <div className="p-4 rounded-2xl bg-red-50 border-2 border-red-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-sm text-red-950">
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-bold">
                    Thông báo: Hiện có {ungradedCount} bài nộp chưa chấm điểm
                  </p>
                  <p className="text-xs text-red-900 mt-0.5">
                    Hệ thống đã tắt tự động chấm. Bấm &ldquo;Chấm bài&rdquo; ở từng dòng để chấm bằng Skill Gemini hoặc nhập điểm trực tiếp.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {subPendingAiRows.length > 0 && (
                  <button
                    type="button"
                    disabled={queueRunning}
                    onClick={() => handleStartBatchAiFromRows(subPendingAiRows)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {queueRunning ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {selectedSubIds.size > 0
                        ? `AI chấm đã chọn (${subPendingAiRows.length})`
                        : `AI chấm tất cả (${subPendingAiRows.length})`}
                    </span>
                  </button>
                )}
                {subReadyToConfirmRows.length > 0 && (
                  <button
                    type="button"
                    disabled={bulkConfirming}
                    onClick={() => openBulkConfirmModal(subReadyToConfirmRows)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {selectedSubIds.size > 0
                        ? `Xác nhận đã chọn (${subReadyToConfirmRows.length})`
                        : `Xác nhận đồng loạt (${subReadyToConfirmRows.length})`}
                    </span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setSubStatusFilter((prev) => (prev === 'ungraded' ? '' : 'ungraded'))
                  }
                  className={`px-3.5 py-2 rounded-xl border text-xs font-bold whitespace-nowrap cursor-pointer ${
                    subStatusFilter === 'ungraded'
                      ? 'bg-red-600 border-red-700 text-white'
                      : 'bg-white border-red-300 text-red-800 hover:bg-red-100'
                  }`}
                >
                  {subStatusFilter === 'ungraded' ? 'Hiện tất cả bài nộp' : `Chỉ xem bài chưa chấm (${ungradedCount})`}
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <select
                value={subClassFilter}
                onChange={(e) => setSubClassFilter(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="">Tất cả các lớp</option>
                {classes.map((c) => (
                  <option key={c.name} value={c.name}>
                    Lớp {c.name} (Khối {c.gradeLevel})
                  </option>
                ))}
              </select>

              <select
                value={subExamFilter}
                onChange={(e) => setSubExamFilter(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="">Tất cả các đề</option>
                {exams.map((ex) => (
                  <option key={ex.id} value={ex.id}>
                    Khối {ex.gradeLevel} · Đề {String(ex.examNumber).padStart(2, '0')} – {ex.title}
                  </option>
                ))}
              </select>

              <select
                value={subStatusFilter}
                onChange={(e) => setSubStatusFilter(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              >
                <option value="">Tất cả trạng thái</option>
                <option value="ungraded">Chưa chấm (Chờ GV chấm)</option>
                <option value="needs_teacher_review">Mới nộp · Chờ GV chấm</option>
                <option value="awaiting_confirmation">Đã có điểm tạm · Chờ xác nhận</option>
                <option value="confirmed">Đã chấm &amp; xác nhận</option>
              </select>

              <input
                type="date"
                value={subDate}
                onChange={(e) => setSubDate(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-300 text-sm bg-white"
              />

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="Tên học sinh..."
                  value={subSearch}
                  onChange={(e) => setSubSearch(e.target.value)}
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-300 text-sm"
                />
              </div>
            </div>

            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-600">
                Nếu học sinh nộp vào giờ cao điểm khi Firestore quá tải, bài được ghi an toàn vào Google Sheets dự phòng.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {subPendingAiRows.length > 0 && ungradedCount === 0 && (
                  <button
                    type="button"
                    disabled={queueRunning}
                    onClick={() => handleStartBatchAiFromRows(subPendingAiRows)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>AI chấm tất cả ({subPendingAiRows.length})</span>
                  </button>
                )}
                {subReadyToConfirmRows.length > 0 && ungradedCount === 0 && (
                  <button
                    type="button"
                    disabled={bulkConfirming}
                    onClick={() => openBulkConfirmModal(subReadyToConfirmRows)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Xác nhận đồng loạt ({subReadyToConfirmRows.length})</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void openCleanupModal()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-800 text-xs font-bold whitespace-nowrap cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Dọn bài chưa điểm / khung ảnh trống</span>
                </button>
                <button
                  type="button"
                  disabled={syncingSheetsFallback}
                  onClick={() => void handleSyncFromSheetsFallback()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                >
                  {syncingSheetsFallback ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  <span>Đồng bộ bài từ Google Sheets dự phòng</span>
                </button>
              </div>
            </div>

            {sheetsSyncMessage && (
              <div
                className={`px-3 py-2 rounded-xl border text-xs ${
                  sheetsSyncMessage.tone === 'success'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                {sheetsSyncMessage.text}
              </div>
            )}
          </div>

          {examImageStats.length > 0 && (
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    Kết thúc kỳ thi &amp; Dọn ảnh bài làm theo từng đề
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Ảnh bài làm trên <strong>Google Drive &amp; Firebase</strong> được giữ nguyên sau khi xác nhận để tránh mất ảnh nếu chấm lại, và sẽ <strong>tự động xóa sau 1 tháng (30 ngày)</strong> nếu giáo viên không bấm kết thúc và dọn ảnh đề này. Khi đã hoàn tất cả đề, có thể bấm xóa ngay bên dưới (điểm, bài gõ và nhận xét vẫn giữ nguyên).
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {examImageStats
                  .filter((st) => !subExamFilter || st.examId === subExamFilter)
                  .map((st) => (
                    <div
                      key={st.examId}
                      className="flex flex-wrap items-center gap-2.5 px-3 py-2 rounded-xl bg-white border border-slate-200 text-xs"
                    >
                      <span className="font-bold text-slate-900">{st.examTitle}</span>
                      <span className="text-slate-600 tabular-nums">
                        {st.totalImages} ảnh ({st.submissionCount} bài
                        {st.unconfirmedCount > 0 ? ` · ${st.unconfirmedCount} bài chưa chốt` : ''})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setPurgeExamImagesErr(null);
                          setExamToEndImages(st);
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 font-bold whitespace-nowrap cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Kết thúc thi &amp; Dọn ảnh đề này</span>
                      </button>
                    </div>
                  ))}
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="py-3 px-3 text-center w-10">
                      <input
                        type="checkbox"
                        aria-label="Chọn tất cả bài chưa xác nhận"
                        checked={
                          subSelectableIds.length > 0 &&
                          subSelectableIds.every((id) => selectedSubIds.has(id))
                        }
                        onChange={(e) => {
                          if (e.target.checked) setSelectedSubIds(new Set(subSelectableIds));
                          else setSelectedSubIds(new Set());
                        }}
                        className="w-4 h-4 rounded border-slate-300"
                      />
                    </th>
                    <th className="py-3 px-3 text-center w-12 font-semibold">STT</th>
                    <th className="py-3 px-4 text-left font-semibold">Họ tên</th>
                    <th className="py-3 px-4 text-left font-semibold">Lớp</th>
                    <th className="py-3 px-4 text-left font-semibold">Đề</th>
                    <th className="py-3 px-4 text-left font-semibold">Thời gian nộp</th>
                    <th className="py-3 px-4 text-right font-semibold">Điểm AI</th>
                    <th className="py-3 px-4 text-left font-semibold">Trạng thái</th>
                    <th className="py-3 px-4 text-right font-semibold">Chi tiết</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {submissions.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-10 text-center text-slate-500">
                        Không có bài nộp nào khớp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    submissions.map((s, idx) => {
                      const isUngraded = s.status !== 'confirmed';
                      return (
                        <tr
                          key={s.id}
                          className={
                            s.has_ai_alert
                              ? 'bg-red-50/50 hover:bg-red-50/80'
                              : isUngraded
                                ? 'bg-amber-50/35 hover:bg-amber-50/70'
                                : 'hover:bg-slate-50/70'
                          }
                        >
                          <td className="py-3 px-3 text-center">
                            {isUngraded && (
                              <input
                                type="checkbox"
                                aria-label={`Chọn bài của ${s.student_name}`}
                                checked={selectedSubIds.has(s.id)}
                                onChange={(e) => {
                                  setSelectedSubIds((prev) => {
                                    const next = new Set(prev);
                                    if (e.target.checked) next.add(s.id);
                                    else next.delete(s.id);
                                    return next;
                                  });
                                }}
                                className="w-4 h-4 rounded border-slate-300"
                              />
                            )}
                          </td>
                          <td className="py-3 px-3 text-center font-mono tabular-nums text-slate-500">
                            {idx + 1}
                          </td>
                          <td className="py-3 px-4 font-medium text-slate-900">{s.student_name}</td>
                          <td className="py-3 px-4 text-slate-700">{s.class_name}</td>
                          <td className="py-3 px-4 text-slate-700">{s.exam_title}</td>
                          <td className="py-3 px-4 text-xs text-slate-500 tabular-nums">
                            {formatVnDateTime(s.submitted_at)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-800">
                            {s.ai_score_total !== null ? formatVnScore(s.ai_score_total) : '—'}
                          </td>
                          <td className="py-3 px-4 text-xs font-semibold text-slate-700">
                            <p className={isUngraded ? 'text-red-700 font-bold' : 'text-emerald-700'}>
                              {statusVietnamese(s.status)}
                            </p>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {renderStorageRepoBadge(s.storage_repo)}
                              {isUngraded && s.has_empty_image_frames && (
                                <span className="mt-1 inline-flex items-center px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-bold">
                                  Khung ảnh trống ({s.missing_image_count})
                                </span>
                              )}
                              {s.has_ai_alert && (
                                <span className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-100 border border-red-300 text-red-800 text-[11px] font-bold">
                                  {s.integrity_alert_label || 'Cảnh báo sử dụng AI'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              {isUngraded && s.ai_score_total !== null && !s.has_ai_alert && (
                                <button
                                  type="button"
                                  disabled={quickConfirmingId === s.id}
                                  onClick={() => void handleQuickConfirmSingle(s.id)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                                >
                                  {quickConfirmingId === s.id ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Check className="w-3.5 h-3.5" />
                                  )}
                                  <span>Xác nhận</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setReviewingSubmissionId(s.id)}
                                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                                  isUngraded
                                    ? 'bg-red-600 hover:bg-red-700 text-white font-bold'
                                    : 'bg-blue-50 hover:bg-blue-100 text-blue-800'
                                }`}
                              >
                                <BookOpenCheck className="w-3.5 h-3.5" />
                                {isUngraded
                                  ? s.ai_score_total !== null
                                    ? 'Xem & sửa'
                                    : 'Chấm bài'
                                  : 'Xem lại'}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: ANALYTICS (Section L4) */}
      {activeTab === 'analytics' && analytics && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-xs text-slate-500">Điểm TB Phần I. Đọc hiểu (tối đa 4,0)</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-blue-900 mt-1">
                {analytics.bySection.readingAvg !== null
                  ? formatVnScore(analytics.bySection.readingAvg)
                  : '—'}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-xs text-slate-500">Điểm TB Viết đoạn văn (tối đa 2,0)</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-blue-900 mt-1">
                {analytics.bySection.paragraphAvg !== null
                  ? formatVnScore(analytics.bySection.paragraphAvg)
                  : '—'}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <p className="text-xs text-slate-500">Điểm TB Viết bài văn (tối đa 4,0)</p>
              <p className="text-2xl font-bold font-mono tabular-nums text-blue-900 mt-1">
                {analytics.bySection.essayAvg !== null
                  ? formatVnScore(analytics.bySection.essayAvg)
                  : '—'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <h3 className="text-base font-bold text-slate-900">Thống kê theo lớp</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 text-xs">
                    <th className="py-2 text-left">Lớp</th>
                    <th className="py-2 text-right">Sĩ số</th>
                    <th className="py-2 text-right">Bài nộp</th>
                    <th className="py-2 text-right">Đã xác nhận</th>
                    <th className="py-2 text-right">Điểm TB chính thức</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {analytics.byClass.map((c) => (
                    <tr key={c.className}>
                      <td className="py-2.5 font-semibold text-slate-900">{c.className}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{c.totalStudents}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{c.submittedCount}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">{c.confirmedCount}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-bold text-blue-900">
                        {c.averageOfficialScore !== null
                          ? formatVnScore(c.averageOfficialScore)
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
              <h3 className="text-base font-bold text-slate-900">Điểm trung bình theo đề</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 text-xs">
                    <th className="py-2 text-left">Đề ôn luyện</th>
                    <th className="py-2 text-right">Bài nộp</th>
                    <th className="py-2 text-right">Đã xác nhận</th>
                    <th className="py-2 text-right">TB chính thức</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {analytics.byExam.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-slate-500 text-xs">
                        Chưa có dữ liệu đề ôn luyện.
                      </td>
                    </tr>
                  ) : (
                    analytics.byExam.map((ex) => (
                      <tr key={ex.examId}>
                        <td className="py-2.5 font-medium text-slate-900">{ex.examTitle}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {ex.submittedCount}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {ex.confirmedCount}
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums font-bold text-blue-900">
                          {ex.averageOfficialScore !== null
                            ? formatVnScore(ex.averageOfficialScore)
                            : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Weak Questions & Knowledge Gaps */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4">
            <h3 className="text-base font-bold text-slate-900">
              Những câu học sinh thường mắc lỗi & Kiến thức cần ôn tập thêm
            </h3>
            <div className="space-y-3">
              {analytics.commonWeakQuestions.map((q) => (
                <div
                  key={q.questionId}
                  className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-bold text-slate-900">{q.label}</p>
                    <span className="text-xs font-mono tabular-nums text-slate-700">
                      {q.sampleCount > 0
                        ? `TB ${formatVnScore(q.averageScore)} / ${formatVnScore(q.maxScore)} (${q.averageRatio}%) · ${q.sampleCount} bài`
                        : 'Chưa có bài chấm'}
                    </span>
                  </div>
                  {q.frequentIssues.length > 0 && (
                    <ul className="text-xs text-slate-600 space-y-1">
                      {q.frequentIssues.map((iss, idx) => (
                        <li key={idx}>• {iss}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: DATA IMPORT, EXAMS & DYNAMIC CLASSES */}
      {activeTab === 'data' && (
        <TeacherDataImportTab
          token={token}
          report={dashboard?.integrity || null}
          exams={exams}
          onRefreshAll={refreshCore}
        />
      )}

      {/* TAB 6: ACCOUNT & FIRESTORE STORAGE */}
      {activeTab === 'security' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
          <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5">
            <div className="space-y-1">
              <h2 className="text-lg font-bold text-slate-900">
                Tài khoản quản trị & Lưu trữ Firebase Firestore
              </h2>
              <p className="text-sm text-slate-600">
                Tài khoản Google đang đăng nhập: <strong>{username}</strong>.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-900 space-y-1">
              <p className="font-bold">Lưu trữ đám mây lâu dài đã kích hoạt</p>
              <p>
                Toàn bộ đề thi, hướng dẫn chấm (bảo mật riêng cho giáo viên), lớp học, danh sách học
                sinh, bài làm và điểm số đều được lưu trực tiếp trên Firebase Firestore, đồng bộ giữa
                mọi thiết bị và bản triển khai Vercel. Ảnh nén bài làm được giữ nguyên ngay cả sau
                khi xác nhận điểm (tránh mất ảnh nếu lỡ bấm chấm lại), chỉ xóa khi giáo viên bấm{' '}
                <strong>Kết thúc thi &amp; Dọn ảnh đề này</strong> hoặc{' '}
                <strong>tự động dọn sau 30 ngày</strong> kể từ lúc nộp bài khi giáo viên mở cổng quản trị.
              </p>
            </div>

            {examImageStats.length > 0 && (
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="text-sm font-bold text-slate-900">
                  Dung lượng ảnh đang lưu theo từng đề ({examImageStats.reduce((s, x) => s + x.totalImages, 0)} ảnh)
                </p>
                <div className="space-y-2">
                  {examImageStats.map((st) => (
                    <div
                      key={st.examId}
                      className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-white border border-slate-200 text-xs"
                    >
                      <div>
                        <p className="font-bold text-slate-900">{st.examTitle}</p>
                        <p className="text-slate-600 tabular-nums mt-0.5">
                          {st.totalImages} ảnh · {st.submissionCount} bài (Đã chốt: {st.confirmedCount}, Chưa chốt: {st.unconfirmedCount})
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setPurgeExamImagesErr(null);
                          setExamToEndImages(st);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 font-bold whitespace-nowrap cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Kết thúc thi &amp; Dọn ảnh</span>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {localSeedInfo?.available && (
              <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 space-y-3">
                <div className="text-sm text-blue-950">
                  <p className="font-bold">Đồng bộ dữ liệu cục bộ sẵn có lên Firestore</p>
                  <p className="text-blue-900 mt-0.5">
                    Có sẵn {localSeedInfo.classesCount} lớp, {localSeedInfo.studentsCount} học sinh và{' '}
                    {localSeedInfo.examsCount} đề thi cục bộ. Bạn có thể đẩy toàn bộ lên Firestore bất
                    cứ lúc nào.
                  </p>
                </div>
                {syncErr && <p className="text-xs text-red-700">{syncErr}</p>}
                <button
                  type="button"
                  disabled={syncingSeed}
                  onClick={() => void handleSyncLocalSeedToFirestore()}
                  className="min-h-[42px] inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-60 cursor-pointer"
                >
                  {syncingSeed ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Đang đồng bộ...</span>
                    </>
                  ) : (
                    <>
                      <CloudUpload className="w-4 h-4" />
                      <span>Đồng bộ dữ liệu lên Firebase Firestore</span>
                    </>
                  )}
                </button>
              </div>
            )}

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
              <div className="space-y-1">
                <p className="text-sm font-bold text-slate-900">
                  Đồng bộ 2 kho: Kho Google Drive &harr; Firebase Firestore
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Hệ thống tự động gộp và hiển thị điểm của <strong>cả 2 kho</strong> (Kho cũ trên Firestore + Kho mới trên Google Drive của Gmail khác). Nếu giáo viên chấm điểm khi Firestore hết hạn mức, điểm sẽ lưu an toàn sang <strong>Kho Google Drive</strong> trước và có thể đồng bộ ngược về Firestore bất cứ lúc nào khi hạn mức mở lại.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={syncingDriveToFs}
                  onClick={() => {
                    setSyncingDriveToFs(true);
                    setDriveFeedback(null);
                    void syncDriveGradesToFirestoreAdminFirestore()
                      .then(async (res) => {
                        setPortalNotice(
                          `Đã kiểm tra ${res.totalDriveSubmissions} bài trên Kho Google Drive và đồng bộ ${res.syncedCount} bài/điểm mới nhất về Firestore.`
                        );
                        await refreshCore();
                      })
                      .catch((err) => {
                        setDriveFeedback({
                          tone: 'warning',
                          text: err instanceof Error ? err.message : 'Chưa thể đồng bộ từ Kho Drive về Firestore.',
                        });
                      })
                      .finally(() => setSyncingDriveToFs(false));
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs sm:text-sm font-bold disabled:opacity-50 cursor-pointer"
                >
                  {syncingDriveToFs ? (
                    <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
                  ) : (
                    <RefreshCw className="w-4 h-4 text-blue-700" />
                  )}
                  <span>Đồng bộ điểm từ Kho Drive về Firestore</span>
                </button>

                <button
                  type="button"
                  disabled={syncingSheetsFallback}
                  onClick={() => void handleSyncFromSheetsFallback()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold disabled:opacity-50 cursor-pointer"
                >
                  {syncingSheetsFallback ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4" />
                  )}
                  <span>Đồng bộ bài từ Google Sheets dự phòng</span>
                </button>
              </div>
              {sheetsSyncMessage && (
                <div
                  className={`p-3 rounded-xl border text-xs ${
                    sheetsSyncMessage.tone === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {sheetsSyncMessage.text}
                </div>
              )}
            </div>

            <div className="pt-1">
              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                Đăng xuất tài khoản Google
              </button>
            </div>
          </div>

          <div className="space-y-6">
            {/* Google Drive 15 GB Storage & Backup Grade Repo Card (NO Firestore config reads/writes) */}
            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <HardDrive className="w-5 h-5 text-emerald-700 shrink-0" />
                  <span>Kho lưu trữ ảnh &amp; điểm Google Drive (15 GB miễn phí)</span>
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Đường dẫn Google Apps Script mặc định được <strong>gắn cứng trực tiếp vào mã nguồn</strong> (<code className="text-xs px-1 py-0.5 bg-slate-100 rounded">src/lib/driveStorage.ts</code>) và bật sẵn (<strong>không đọc/ghi cấu hình qua Firestore</strong>). Mọi ảnh bài làm và bảng điểm dự phòng (<code className="text-xs px-1 py-0.5 bg-slate-100 rounded">BangDiem_KhoDrive.csv</code>) có thể lưu sang <strong>Google Drive của một Gmail khác</strong> để giảm ~99% hạn mức Firestore và vẫn chấm lưu điểm bình thường ngay cả khi Firestore hết quota.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {getEffectiveDriveScriptUrl() ? (
                  <span className="inline-flex items-center px-3 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold">
                    Đang bật mặc định (Google Drive)
                  </span>
                ) : (
                  <span className="inline-flex items-center px-3 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs font-bold">
                    Chưa gắn link /exec — đang nén dự phòng 150–200 KB vào Firestore
                  </span>
                )}
                {!sanitizeDriveScriptUrl(DEFAULT_DRIVE_SCRIPT_URL) && sanitizeDriveScriptUrl(driveUrlInput) && (
                  <span className="text-xs text-blue-800 font-medium">
                    Đang chạy link lưu thử trên máy này (hãy dán vào DEFAULT_DRIVE_SCRIPT_URL để mọi học sinh cùng dùng)
                  </span>
                )}
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <p className="text-xs sm:text-sm font-bold text-slate-900">
                  Mã Google Apps Script đang kết nối (dùng khi triển khai trên Gmail khác hoặc cập nhật lại):
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextToClipboard(GOOGLE_APPS_SCRIPT_CODE)
                        .then(() => {
                          setCopiedDriveScript(true);
                          setDriveFeedback({
                            tone: 'success',
                            text: 'Đã sao chép toàn bộ mã Google Apps Script (Code.gs). Hãy mở script.google.com trên tài khoản Gmail muốn chứa kho bài làm, dán vào và Deploy dạng Web App (Execute as: Me, Anyone).',
                          });
                          setTimeout(() => setCopiedDriveScript(false), 2500);
                        })
                        .catch((err) =>
                          setDriveFeedback({
                            tone: 'danger',
                            text: err instanceof Error ? err.message : 'Không thể sao chép mã Apps Script.',
                          })
                        );
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold cursor-pointer"
                  >
                    {copiedDriveScript ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedDriveScript ? 'Đã sao chép mã' : 'Sao chép mã Apps Script'}</span>
                  </button>
                  <a
                    href="https://script.google.com"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 text-xs sm:text-sm font-semibold"
                  >
                    <span>Mở script.google.com</span>
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>

                <details className="text-xs text-slate-700">
                  <summary className="font-semibold cursor-pointer hover:text-slate-900 select-none">
                    Xem / chép thủ công mã Apps Script (thư mục {DRIVE_ROOT_FOLDER_NAME})
                  </summary>
                  <textarea
                    readOnly
                    rows={10}
                    value={GOOGLE_APPS_SCRIPT_CODE}
                    className="mt-2 w-full p-3 rounded-xl border border-slate-300 bg-white font-mono text-[11px] text-slate-800 leading-relaxed focus:outline-none"
                  />
                </details>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-800">
                  Đường dẫn Web app Google Apps Script (/exec) —{' '}
                  {sanitizeDriveScriptUrl(DEFAULT_DRIVE_SCRIPT_URL)
                    ? 'Mặc định đã gắn sẵn trong mã nguồn'
                    : 'Dán đường dẫn .../exec để kiểm tra ngay'}
                </label>
                <input
                  type="url"
                  value={driveUrlInput}
                  onChange={(e) => setDriveUrlInput(e.target.value)}
                  placeholder="https://script.google.com/macros/s/.../exec"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 font-mono text-xs sm:text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={driveTesting}
                    onClick={() => {
                      const clean = sanitizeDriveScriptUrl(driveUrlInput);
                      if (!clean) {
                        setDriveFeedback({
                          tone: 'warning',
                          text: 'Vui lòng nhập đúng đường dẫn https://script.google.com/macros/s/.../exec trước khi kiểm tra.',
                        });
                        return;
                      }
                      setDriveTesting(true);
                      setDriveFeedback(null);
                      void pingGoogleDriveAppsScript(clean)
                        .then((info) => {
                          setDriveFeedback({
                            tone: 'success',
                            text: `Kết nối thành công tới Google Drive${info.ownerEmail ? ` (Gmail: ${info.ownerEmail})` : ''}! Thư mục lưu trữ: "${info.folderName}" (${info.version || 'v2'}).`,
                          });
                        })
                        .catch((err) => {
                          setDriveFeedback({
                            tone: 'danger',
                            text:
                              err instanceof Error
                                ? err.message
                                : 'Không kết nối được tới Google Apps Script.',
                          });
                        })
                        .finally(() => setDriveTesting(false));
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 text-xs sm:text-sm font-bold disabled:opacity-50 cursor-pointer"
                  >
                    {driveTesting ? (
                      <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    )}
                    <span>Kiểm tra kết nối</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const saved = saveLocalDriveScriptUrlOverride(driveUrlInput);
                      setDriveUrlInput(saved);
                      if (saved) {
                        setDriveFeedback({
                          tone: 'success',
                          text: 'Đã lưu tạm trên trình duyệt này & bật kho Google Drive (không ghi Firestore). Để mọi học sinh tự động lưu vào Gmail này, hãy dán link /exec vào DEFAULT_DRIVE_SCRIPT_URL trong src/lib/driveStorage.ts và build/deploy lại.',
                        });
                        void refreshCore();
                      } else {
                        setDriveFeedback({
                          tone: 'warning',
                          text: 'Đã xóa link thử trên máy này (hoặc link không hợp lệ). Hệ thống dùng link mặc định trong mã nguồn.',
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold cursor-pointer"
                  >
                    <CloudUpload className="w-4 h-4" />
                    <span>Lưu trên máy &amp; Bật Drive</span>
                  </button>
                </div>
              </div>

              {driveFeedback && (
                <div
                  className={`p-3 rounded-xl border text-xs leading-relaxed ${
                    driveFeedback.tone === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                      : driveFeedback.tone === 'danger'
                        ? 'bg-red-50 border-red-200 text-red-800'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                  }`}
                >
                  {driveFeedback.text}
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-blue-700" />
                  Chấm bài bằng Skill trên Google Gemini
                </h2>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Mọi bài học sinh nộp đều chờ giáo viên chấm. Khi mở từng bài, bấm nút <strong>AI chấm</strong> để Tiện ích Chrome tự mở Gemini, dán ảnh trọn bộ, gọi <strong>{skillCmdInput}</strong> và tự kéo kết quả JSON về cho giáo viên duyệt.
                </p>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700">
                  Lệnh gọi Skill trong khung chat Gemini
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={skillCmdInput}
                    onChange={(e) => setSkillCmdInput(e.target.value)}
                    placeholder={DEFAULT_GEMINI_SKILL_COMMAND}
                    className="flex-1 px-3 py-2 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const saved = saveGeminiSkillCommand(skillCmdInput);
                      setSkillCmdInput(saved);
                      setPortalNotice(`Đã lưu lệnh gọi Skill: ${saved}`);
                    }}
                    className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold whitespace-nowrap cursor-pointer"
                  >
                    Lưu lệnh
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={downloadingExtZip}
                  onClick={() => {
                    setDownloadingExtZip(true);
                    void downloadChromeExtensionZip()
                      .then(() =>
                        setPortalNotice(
                          'Đã tải gói nguvan_gemini_skill_extension.zip (v2.3.1). Hãy giải nén vào thư mục cố định (ví dụ D:\\NguVanExtension, KHÔNG xóa), xóa hết bản cũ trong chrome://extensions và chỉ giữ duy nhất v2.3.1.'
                        )
                      )
                      .finally(() => setDownloadingExtZip(false));
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-bold disabled:opacity-50 cursor-pointer"
                >
                  {downloadingExtZip ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Puzzle className="w-4 h-4" />
                  )}
                  <span>Tải Tiện ích Chrome (.zip)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGemSetupFeedback(null);
                    setShowGemSkillModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-semibold cursor-pointer"
                >
                  <Copy className="w-4 h-4" />
                  Cấu hình &amp; hướng dẫn cài
                </button>
                <a
                  href={DEFAULT_GEMINI_GEM_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-900 text-xs sm:text-sm font-semibold"
                >
                  <span>Mở Google Gemini</span>
                  <ExternalLink className="w-4 h-4" />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Quick Add Class Modal */}
      {showAddClassModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !addingClass && setShowAddClassModal(false)}
        >
          <div
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <h3 className="text-lg font-bold text-slate-900">Thêm lớp mới</h3>
              <button
                type="button"
                disabled={addingClass}
                aria-label="Đóng"
                onClick={() => setShowAddClassModal(false)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleQuickAddClass} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                <div className="sm:col-span-5">
                  <label
                    htmlFor="quick-new-class-grade"
                    className="block text-sm font-bold text-slate-800 mb-1.5"
                  >
                    Chọn khối
                  </label>
                  <select
                    id="quick-new-class-grade"
                    value={newClassGrade}
                    onChange={(e) => setNewClassGrade(Number(e.target.value))}
                    className="w-full min-h-[44px] px-3 py-2.5 rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700 cursor-pointer"
                  >
                    {GRADE_LEVELS.map((g) => (
                      <option key={g} value={g}>
                        Khối {g}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="sm:col-span-7">
                  <label
                    htmlFor="quick-new-class-name"
                    className="block text-sm font-bold text-slate-800 mb-1.5"
                  >
                    Tên lớp mới
                  </label>
                  <input
                    id="quick-new-class-name"
                    type="text"
                    autoFocus
                    required
                    placeholder={`Ví dụ: ${newClassGrade}A1, ${newClassGrade}A2...`}
                    value={newClassName}
                    onChange={(e) => handleQuickClassNameChange(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2.5 rounded-xl border border-slate-300 text-base text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-700"
                  />
                </div>
              </div>

              <div>
                <label className="block text-sm font-bold text-slate-800 mb-1.5">
                  Danh sách học sinh Excel (không bắt buộc)
                </label>
                <label className="w-full min-h-[48px] px-3.5 py-2.5 rounded-xl border border-dashed border-slate-300 bg-slate-50 hover:bg-blue-50/40 hover:border-blue-400 flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer transition-colors">
                  <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0" />
                  <span className="truncate">
                    {newClassExcelFile
                      ? newClassExcelFile.name
                      : 'Chọn tệp Excel (.xls / .xlsx) để nhập luôn danh sách lớp'}
                  </span>
                  <input
                    type="file"
                    accept=".xls,.xlsx"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setNewClassExcelFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              {addClassErr && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                  {addClassErr}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={addingClass}
                  onClick={() => setShowAddClassModal(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={addingClass}
                  className="min-h-[44px] inline-flex items-center justify-center gap-2 px-5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
                >
                  {addingClass ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Đang lưu...</span>
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" />
                      <span>Thêm lớp</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Confirm Delete Class Modal */}
      {classToDelete && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !deletingClass && setClassToDelete(null)}
        >
          <div
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <h3 className="text-lg font-bold text-slate-900">Xác nhận xóa lớp</h3>
              <button
                type="button"
                disabled={deletingClass}
                aria-label="Đóng"
                onClick={() => setClassToDelete(null)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-sm text-slate-700 leading-relaxed">
              Cô/thầy có chắc chắn muốn xóa{' '}
              <strong>
                Lớp {classToDelete.name} (Khối {classToDelete.gradeLevel})
              </strong>{' '}
              gồm <strong className="tabular-nums">{classToDelete.studentCount} học sinh</strong>{' '}
              không? Danh sách học sinh và bài nộp thuộc lớp này cũng sẽ bị xóa khỏi hệ thống.
            </p>

            {deleteClassErr && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                {deleteClassErr}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deletingClass}
                onClick={() => setClassToDelete(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={deletingClass}
                onClick={() => void handleConfirmDeleteClass()}
                className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
              >
                {deletingClass ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang xóa...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Xóa lớp</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Method 2: Skill Setup Modal */}
      {showGemSkillModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setShowGemSkillModal(false)}
        >
          <div
            className="bg-white w-full sm:max-w-3xl max-h-[90vh] flex flex-col rounded-t-3xl sm:rounded-2xl overflow-hidden shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-blue-700 shrink-0" />
                <div>
                  <h3 className="text-base sm:text-lg font-bold text-slate-900">
                    Thiết lập Skill chấm trên Google Gemini
                  </h3>
                  <p className="text-xs text-slate-500">
                    Tiện ích Chrome giúp giáo viên bấm 1 nút AI chấm để tự động gửi đề, đáp án, bài làm sang Gemini và kéo kết quả về.
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Đóng"
                onClick={() => setShowGemSkillModal(false)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-200 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="p-4 rounded-xl bg-blue-50 border border-blue-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-bold text-blue-950 flex items-center gap-1.5">
                      <Puzzle className="w-4 h-4 text-blue-700" />
                      <span>Tiện ích Google Chrome 1 chạm (Cài 1 lần trên máy tính)</span>
                    </p>
                    <p className="text-xs text-blue-900 mt-0.5">
                      {extensionReady
                        ? `Trạng thái: Đã cài và đang hoạt động! Khi chấm bài sẽ tự mở Gemini, dán ảnh, gõ ${skillCmdInput} và kéo điểm về.`
                        : 'Trạng thái: Chưa phát hiện tiện ích trên trình duyệt này. Tải về để bấm 1 nút tự mở Gemini, dán ảnh và lấy điểm về.'}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={downloadingExtZip}
                    onClick={() => {
                      setDownloadingExtZip(true);
                      setGemSetupFeedback(null);
                      void downloadChromeExtensionZip()
                        .then(() =>
                          setGemSetupFeedback(
                            'Đã tải nguvan_gemini_skill_extension.zip (v2.3.1)! Giải nén vào thư mục cố định (ví dụ D:\\NguVanExtension, KHÔNG xóa) -> mở chrome://extensions xóa hết bản cũ -> chỉ giữ duy nhất v2.3.1 -> F5 trang này.'
                          )
                        )
                        .catch((err) =>
                          setGemSetupFeedback(
                            err instanceof Error ? err.message : 'Không thể tải gói tiện ích.'
                          )
                        )
                        .finally(() => setDownloadingExtZip(false));
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {downloadingExtZip ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Download className="w-3.5 h-3.5" />
                    )}
                    <span>Tải Tiện ích Chrome (.zip)</span>
                  </button>
                </div>

                <ol className="text-xs text-blue-950 space-y-1 list-decimal list-inside">
                  <li>
                    Giải nén tệp <strong>nguvan_gemini_skill_extension.zip</strong> vào <strong>thư mục cố định</strong> (ví dụ <code className="px-1 py-0.5 bg-white rounded border border-blue-200">D:\NguVanExtension</code> hoặc <code className="px-1 py-0.5 bg-white rounded border border-blue-200">Documents\NguVanExtension</code> — <strong>không xóa thư mục</strong> sau khi cài để hôm sau không bị mất).
                  </li>
                  <li>
                    Mở tab Chrome mới vào <code className="px-1 py-0.5 bg-white rounded border border-blue-200">chrome://extensions</code>, bật <strong>Chế độ dành cho nhà phát triển (Developer mode)</strong> ở góc phải.
                  </li>
                  <li>
                    Bấm <strong>Tải tiện ích đã giải nén (Load unpacked)</strong> chọn thư mục vừa giải nén (nếu đã cài bản cũ thì xóa bản cũ trước), rồi bấm <strong>F5</strong> tải lại trang quản trị này.
                  </li>
                </ol>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Lệnh gọi Skill trong chat Gemini
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={skillCmdInput}
                      onChange={(e) => setSkillCmdInput(e.target.value)}
                      placeholder={DEFAULT_GEMINI_SKILL_COMMAND}
                      className="flex-1 px-3 py-2 rounded-xl border border-slate-300 font-mono text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const saved = saveGeminiSkillCommand(skillCmdInput);
                        setSkillCmdInput(saved);
                        setGemSetupFeedback(`Đã lưu lệnh gọi Skill: ${saved}`);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                    >
                      Lưu lệnh
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-bold text-slate-700">
                    Link Google Gemini (mặc định https://gemini.google.com/app)
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="url"
                      value={gemUrlInput}
                      onChange={(e) => setGemUrlInput(e.target.value)}
                      placeholder={DEFAULT_GEMINI_GEM_URL}
                      className="flex-1 px-3 py-2 rounded-xl border border-slate-300 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const saved = saveGeminiGemUrl(gemUrlInput);
                        setGemUrlInput(saved);
                        setGemSetupFeedback(`Đã lưu link Google Gemini: ${saved}`);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                    >
                      Lưu link
                    </button>
                  </div>
                </div>
              </div>

              {gemSetupFeedback && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                  {gemSetupFeedback}
                </div>
              )}

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-800">
                    Nội dung Skill chấm Ngữ văn THCS (tự động bám theo thang điểm &amp; biểu điểm của từng đề trong ảnh)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(GEMINI_CUSTOM_GEM_SKILL)
                          .then(() => {
                            setCopiedGemSkill(true);
                            setGemSetupFeedback('Đã sao chép toàn bộ nội dung Skill.');
                            setTimeout(() => setCopiedGemSkill(false), 2500);
                          })
                          .catch((err) =>
                            setGemSetupFeedback(
                              err instanceof Error ? err.message : 'Không thể sao chép Skill.'
                            )
                          );
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                    >
                      {copiedGemSkill ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedGemSkill ? 'Đã sao chép Skill' : 'Sao chép Skill'}</span>
                    </button>
                    <a
                      href={DEFAULT_GEMINI_GEM_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 text-xs font-semibold whitespace-nowrap"
                    >
                      <span>Mở Google Gemini</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>

                <textarea
                  readOnly
                  rows={11}
                  value={GEMINI_CUSTOM_GEM_SKILL}
                  className="w-full p-3 rounded-xl border border-slate-300 bg-slate-50 text-xs font-mono text-slate-800 leading-relaxed focus:outline-none"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Confirm End Exam & Purge Photos Modal */}
      {examToEndImages && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !purgingExamImages && setExamToEndImages(null)}
        >
          <div
            className="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <h3 className="text-lg font-bold text-slate-900">
                Kết thúc thi &amp; Xóa ảnh bài làm
              </h3>
              <button
                type="button"
                disabled={purgingExamImages}
                onClick={() => setExamToEndImages(null)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2.5 text-sm text-slate-700 leading-relaxed">
              <p>
                Xác nhận kết thúc kỳ thi cho đề{' '}
                <strong className="text-slate-900">{examToEndImages.examTitle}</strong> và xóa sạch{' '}
                <strong className="text-red-700 tabular-nums">
                  {examToEndImages.totalImages} ảnh chữ viết tay ({examToEndImages.submissionCount} bài nộp)
                </strong>
                ?
              </p>
              {examToEndImages.unconfirmedCount > 0 && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950">
                  <strong>Lưu ý:</strong> Đề này vẫn còn{' '}
                  <strong className="tabular-nums">{examToEndImages.unconfirmedCount} bài chưa xác nhận điểm chính thức</strong>. Nên chấm xong hết trước khi xóa ảnh.
                </div>
              )}
              <p className="text-xs text-slate-600">
                Điểm số, phần bài làm gõ chữ, văn bản OCR và toàn bộ nhận xét của giáo viên/AI vẫn được giữ nguyên lâu dài; chỉ xóa tệp ảnh trên Google Drive &amp; Firebase để giải phóng dung lượng.
              </p>
            </div>

            {purgeExamImagesErr && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                {purgeExamImagesErr}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={purgingExamImages}
                onClick={() => setExamToEndImages(null)}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={purgingExamImages}
                onClick={() => {
                  const target = examToEndImages;
                  setPurgingExamImages(true);
                  setPurgeExamImagesErr(null);
                  void purgeExamPendingImagesAdminFirestore(target.examId)
                    .then(async (res) => {
                      setExamToEndImages(null);
                      setPortalNotice(
                        `Đã kết thúc thi & dọn sạch ${res.clearedImages} ảnh (${res.clearedSubmissions} bài) của đề "${target.examTitle}". Điểm số, bài gõ và nhận xét vẫn giữ nguyên.`
                      );
                      await Promise.all([
                        loadExamImageStats(),
                        activeTab === 'submissions' ? loadSubmissions() : Promise.resolve(),
                      ]);
                    })
                    .catch((err) => {
                      setPurgeExamImagesErr(
                        err instanceof Error ? err.message : 'Không thể dọn ảnh của đề thi.'
                      );
                    })
                    .finally(() => setPurgingExamImages(false));
                }}
                className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
              >
                {purgingExamImages ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang dọn ảnh...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Kết thúc thi &amp; Xóa ảnh</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Cleanup Pre-Cutoff & Empty-Image Ungraded Submissions Modal */}
      {showCleanupModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !cleanupDeleting && setShowCleanupModal(false)}
        >
          <div
            className="bg-white w-full sm:max-w-3xl max-h-[92vh] flex flex-col rounded-t-3xl sm:rounded-2xl shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-slate-900">
                  Dọn bài chưa chấm &amp; bài khung ảnh trống (giữ nguyên danh sách điểm)
                </h3>
                <p className="text-xs text-slate-600 mt-0.5">
                  Xóa đồng bộ trên cả Firebase và Google Drive; tuyệt đối không đụng đến bài đã xác nhận điểm.
                </p>
              </div>
              <button
                type="button"
                disabled={cleanupDeleting}
                onClick={() => setShowCleanupModal(false)}
                className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto flex-1 space-y-4">
              <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-2.5 text-xs sm:text-sm text-emerald-950">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" />
                <span>
                  Đang bảo vệ &amp; giữ nguyên{' '}
                  <strong className="tabular-nums">{cleanupKeptGradedCount} bài đã có điểm chính thức</strong>{' '}
                  trong sổ điểm (kể cả các bài đã chấm từ hôm trước).
                </span>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      ['combined', 'Trước mốc giờ + Bài khung ảnh trống'],
                      ['before_cutoff', 'Chỉ bài trước mốc giờ'],
                      ['empty_images', 'Chỉ bài có khung ảnh trống'],
                    ] as const
                  ).map(([modeKey, label]) => (
                    <button
                      key={modeKey}
                      type="button"
                      disabled={cleanupDeleting || cleanupLoading}
                      onClick={() => updateCleanupCriteria(modeKey, cleanupCutoffLocal)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                        cleanupMode === modeKey
                          ? 'bg-blue-700 border-blue-700 text-white'
                          : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {cleanupMode !== 'empty_images' && (
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label htmlFor="cleanup-cutoff-input" className="font-semibold text-slate-700">
                      Xóa bài chưa điểm nộp trước (giờ VN):
                    </label>
                    <input
                      id="cleanup-cutoff-input"
                      type="datetime-local"
                      disabled={cleanupDeleting || cleanupLoading}
                      value={cleanupCutoffLocal}
                      onChange={(e) => updateCleanupCriteria(cleanupMode, e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-900 font-medium"
                    />
                    <button
                      type="button"
                      disabled={cleanupDeleting || cleanupLoading}
                      onClick={() => updateCleanupCriteria(cleanupMode, '2026-12-18T15:10')}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                    >
                      18/12 15:10
                    </button>
                    <button
                      type="button"
                      disabled={cleanupDeleting || cleanupLoading}
                      onClick={() => updateCleanupCriteria(cleanupMode, '2026-12-18T15:15')}
                      className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold cursor-pointer"
                    >
                      18/12 15:15
                    </button>
                  </div>
                )}
              </div>

              {cleanupErr && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                  {cleanupErr}
                </div>
              )}

              {cleanupLoading ? (
                <div className="py-10 text-center space-y-2">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-700 mx-auto" />
                  <p className="text-xs text-slate-600">Đang kiểm tra toàn bộ bài nộp và dữ liệu ảnh...</p>
                </div>
              ) : cleanupUngradedRows.length === 0 ? (
                <div className="py-8 text-center text-sm text-slate-500">
                  Không còn bài nộp chưa chấm điểm nào trong hệ thống.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span>
                      Đang chọn xóa{' '}
                      <strong className="text-red-700 tabular-nums">{cleanupSelectedIds.size}</strong> /{' '}
                      {cleanupUngradedRows.length} bài chưa có điểm chính thức
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={cleanupDeleting}
                        onClick={() =>
                          setCleanupSelectedIds(
                            computeMatchingCleanupIds(
                              cleanupAllSubs,
                              cleanupMode,
                              cleanupCutoffLocal,
                              cleanupAuditedEmptyIds
                            )
                          )
                        }
                        className="text-blue-700 hover:underline font-semibold cursor-pointer"
                      >
                        Chọn theo bộ lọc
                      </button>
                      <span>·</span>
                      <button
                        type="button"
                        disabled={cleanupDeleting}
                        onClick={() => setCleanupSelectedIds(new Set())}
                        className="text-slate-600 hover:underline cursor-pointer"
                      >
                        Bỏ chọn tất cả
                      </button>
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-72 overflow-y-auto">
                    {cleanupUngradedRows.map((s) => {
                      const checked = cleanupSelectedIds.has(s.id);
                      const isEmptyFrame =
                        Boolean(s.has_empty_image_frames) || cleanupAuditedEmptyIds.has(s.id);
                      const cutoffMs = parseCleanupCutoffMs(cleanupCutoffLocal);
                      const subMs = Date.parse(s.submitted_at || '');
                      const isBefore =
                        Number.isFinite(cutoffMs) && Number.isFinite(subMs) && subMs < cutoffMs;
                      return (
                        <label
                          key={s.id}
                          className={`flex items-center gap-3 px-3.5 py-2.5 text-xs cursor-pointer ${
                            checked ? 'bg-red-50/50' : 'bg-white hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            disabled={cleanupDeleting}
                            checked={checked}
                            onChange={(e) => {
                              setCleanupSelectedIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(s.id);
                                else next.delete(s.id);
                                return next;
                              });
                            }}
                            className="w-4 h-4 accent-red-600 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-slate-900 truncate">
                              {s.student_name} · Lớp {s.class_name}
                            </p>
                            <p className="text-slate-500 truncate">
                              {s.exam_title} · Nộp lúc {formatVnDateTime(s.submitted_at)}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                            {isBefore && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-semibold">
                                Trước mốc giờ
                              </span>
                            )}
                            {isEmptyFrame && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 font-bold">
                                Khung ảnh trống
                              </span>
                            )}
                            {s.ai_score_total !== null && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-800 font-semibold">
                                AI tạm: {formatVnScore(s.ai_score_total)}
                              </span>
                            )}
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {cleanupProgress && (
                <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900 font-semibold flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>
                    Đang xóa sạch dữ liệu... ({cleanupProgress.done}/{cleanupProgress.total} bài)
                  </span>
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={cleanupDeleting}
                onClick={() => setShowCleanupModal(false)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-100 cursor-pointer"
              >
                Đóng
              </button>
              <button
                type="button"
                disabled={cleanupDeleting || cleanupLoading || cleanupSelectedIds.size === 0}
                onClick={() => void handleExecuteBulkCleanup()}
                className="min-h-[42px] inline-flex items-center justify-center gap-1.5 px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
              >
                {cleanupDeleting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang xóa...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Xóa {cleanupSelectedIds.size} bài đã chọn</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk Confirm Modal */}
      <BulkConfirmModal
        open={showBulkConfirmModal}
        candidates={bulkConfirmCandidates}
        selectedIds={bulkConfirmSelectedIds}
        confirming={bulkConfirming}
        progress={bulkConfirmProgress}
        onToggleId={(id) => {
          setBulkConfirmSelectedIds((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
          });
        }}
        onToggleAll={(checked) => {
          setBulkConfirmSelectedIds(
            checked ? new Set(bulkConfirmCandidates.map((c) => c.id)) : new Set()
          );
        }}
        onExecute={() => void handleExecuteBulkConfirm()}
        onClose={() => setShowBulkConfirmModal(false)}
      />

      {/* Submission Review Modal */}
      {reviewingSubmissionId && (
        <TeacherSubmissionReviewModal
          submissionId={reviewingSubmissionId}
          token={token}
          onClose={() => setReviewingSubmissionId(null)}
          onUpdated={() => {
            setGradebookRefreshNonce((p) => p + 1);
            void refreshCore();
            void loadExamImageStats();
            if (activeTab === 'submissions') void loadSubmissions();
            if (activeTab === 'analytics') void loadAnalytics();
          }}
        />
      )}
    </div>
  );
}
