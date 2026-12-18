import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  ExternalLink,
  FileText,
  History,
  Image as ImageIcon,
  Loader2,
  Puzzle,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DriveGradingPdfMeta,
  GradeHistoryEntry,
  QuestionGrade,
  SubmissionDetail,
} from '../../types.ts';
import { QUESTION_DEFINITIONS } from '../../types.ts';
import { apiJson, downloadProtectedFile } from '../../lib/api.ts';
import {
  deleteCachedGradingPdf,
  formatVnDateTime,
  formatVnScore,
  getCachedGradingPdf,
  saveCachedGradingPdf,
} from '../../lib/draftDb.ts';
import {
  fetchFileFromDriveViaAppsScript,
  isDriveStorageConfigured,
  uploadGradingPdfToDriveViaAppsScript,
} from '../../lib/driveStorage.ts';
import { saveGradingPdfMetaAdminFirestore } from '../../lib/firestoreStore.ts';
import {
  blobToDataUrl,
  buildSubmissionGradingPdf,
  copyImageBlobToClipboard,
  copyTextToClipboard,
  downloadBlobFile,
  downloadChromeExtensionZip,
  extractIntegrityAlert,
  getSavedGeminiGemUrl,
  getSavedGeminiSkillCommand,
  isIntegrityWarningText,
  parseGeminiManualResultJson,
  probeGeminiExtension,
  stitchSubmissionPackageToComposite,
  type StitchedCompositeResult,
  type SubmissionPdfPackageResult,
} from '../../lib/geminiManualBridge.ts';
import { ProtectedImage } from '../common/ProtectedImage.tsx';

interface TeacherSubmissionReviewModalProps {
  submissionId: string;
  token: string;
  onClose: () => void;
  onUpdated: () => void;
}

export function TeacherSubmissionReviewModal({
  submissionId,
  token,
  onClose,
  onUpdated,
}: TeacherSubmissionReviewModalProps) {
  const [detail, setDetail] = useState<(SubmissionDetail & { storageRepo?: string }) | null>(null);
  const [history, setHistory] = useState<GradeHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [leftTab, setLeftTab] = useState<'images' | 'ocr' | 'rubric'>('images');
  const [editableQuestions, setEditableQuestions] = useState<QuestionGrade[]>([]);
  const [summaryStrengths, setSummaryStrengths] = useState('');
  const [summaryMistakes, setSummaryMistakes] = useState('');
  const [summarySuggestions, setSummarySuggestions] = useState('');
  const [summaryEncouragement, setSummaryEncouragement] = useState('');
  const [privateNote, setPrivateNote] = useState('');
  const [adjustmentReason, setAdjustmentReason] = useState('');

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  // Method 2: Google Gemini Skill + 1-click Chrome Extension bridge state
  const [gemUrl] = useState(() => getSavedGeminiGemUrl());
  const [skillCommand] = useState(() => getSavedGeminiSkillCommand());
  const [extensionReady, setExtensionReady] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState<string | null>(null);
  const extensionVersionRef = useRef<string | null>(null);
  const allResponderKeysRef = useRef<Set<string>>(new Set());
  const v2ResponderIdsRef = useRef<Set<string>>(new Set());
  const preferredExtIdRef = useRef<string | null>(null);
  const lastDispatchAtRef = useRef<number>(0);
  const [skillAutoPending, setSkillAutoPending] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const startingAutoGradeRef = useRef(false);
  const jobStartTimeoutRef = useRef<number | null>(null);
  const completionTimeoutRef = useRef<number | null>(null);
  const [downloadingExt, setDownloadingExt] = useState(false);
  const [stitchingImage, setStitchingImage] = useState(false);
  const [stitchedComposite, setStitchedComposite] = useState<StitchedCompositeResult | null>(null);
  const [packagedPdf, setPackagedPdf] = useState<SubmissionPdfPackageResult | null>(null);
  const [savedGradingPdf, setSavedGradingPdf] = useState<DriveGradingPdfMeta | null>(null);
  const [savingGradingPdf, setSavingGradingPdf] = useState(false);
  const uploadedPdfSessionRef = useRef<string | null>(null);
  const prewarmPromiseRef = useRef<{
    submissionId: string;
    promise: Promise<{ pkg: SubmissionPdfPackageResult; source: 'memory' | 'drive' | 'fresh' }>;
  } | null>(null);
  const [bridgeFeedback, setBridgeFeedback] = useState<{
    tone: 'success' | 'warning' | 'danger' | 'info';
    text: string;
    needsExtensionHelp?: boolean;
    canRetryAutoGrade?: boolean;
    canManualDownloadPdf?: boolean;
    canProceedWithoutPhotos?: boolean;
  } | null>(null);
  const [geminiOcrWarnings, setGeminiOcrWarnings] = useState<string[]>([]);
  const [scoreWarning, setScoreWarning] = useState<string | null>(null);
  const [showGeminiImportBox, setShowGeminiImportBox] = useState(false);
  const [geminiPasteText, setGeminiPasteText] = useState('');
  const [geminiParseError, setGeminiParseError] = useState<string | null>(null);

  const loadDetail = async () => {
    setLoading(true);
    setError(null);
    setStitchedComposite(null);
    setPackagedPdf(null);
    prewarmPromiseRef.current = null;
    setBridgeFeedback(null);
    setScoreWarning(null);
    try {
      const res = await apiJson<{ submission: SubmissionDetail; history: GradeHistoryEntry[] }>(
        `/api/teacher/submissions/${encodeURIComponent(submissionId)}`,
        {},
        token
      );
      setDetail(res.submission);
      setSavedGradingPdf(res.submission.gradingPdf ?? null);
      setHistory(res.history);
      setPrivateNote(res.submission.teacherPrivateNote || '');
      setAdjustmentReason(res.submission.adjustmentReason || '');

      const sourceGrading = res.submission.teacherAdjustedResult || res.submission.aiResult;
      const initialWarnings =
        sourceGrading?.ocr?.warnings?.length
          ? sourceGrading.ocr.warnings
          : res.submission.ocrResult?.warnings || [];
      setGeminiOcrWarnings(initialWarnings);
      if (sourceGrading) {
        setEditableQuestions(sourceGrading.questions);
        setSummaryStrengths(sourceGrading.summary.strengths || '');
        setSummaryMistakes(sourceGrading.summary.mistakes || '');
        setSummarySuggestions(sourceGrading.summary.studySuggestions || '');
        setSummaryEncouragement(sourceGrading.summary.encouragement || '');
        setShowGeminiImportBox(false);
      } else {
        setEditableQuestions(
          QUESTION_DEFINITIONS.map((def) => ({
            questionId: def.id,
            label: def.label,
            maxScore: def.defaultMaxScore,
            score: 0,
            criteria: [],
            strengths: '',
            improvements: '',
            suggestion: '',
          }))
        );
        setShowGeminiImportBox(true);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể tải chi tiết bài nộp.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail();
  }, [submissionId, token]);

  const expectedMaxScore = useMemo(() => {
    const sum = editableQuestions.reduce((acc, q) => acc + (Number(q.maxScore) || 0), 0);
    return sum > 0 ? Math.round(sum * 100) / 100 : 10;
  }, [editableQuestions]);

  useEffect(() => {
    let mounted = true;
    void probeGeminiExtension(800).then((ok) => {
      if (mounted) setExtensionReady(ok);
    });

    const clearAllJobTimers = () => {
      if (jobStartTimeoutRef.current !== null) {
        window.clearTimeout(jobStartTimeoutRef.current);
        jobStartTimeoutRef.current = null;
      }
      if (completionTimeoutRef.current !== null) {
        window.clearTimeout(completionTimeoutRef.current);
        completionTimeoutRef.current = null;
      }
    };

    const onExtMessage = (event: MessageEvent) => {
      if (event.source !== window) return;
      const d = event.data;
      if (!d || typeof d !== 'object' || d.source !== 'NGU_VAN_EXT') return;

      if (d.type === 'EXTENSION_READY') {
        setExtensionReady(true);
        const ver = typeof d.version === 'string' && d.version ? d.version : null;
        const extId = typeof d.extId === 'string' && d.extId ? d.extId : null;
        const responderKey = extId || `legacy:${ver || 'unknown'}`;
        allResponderKeysRef.current.add(responderKey);

        if (d.protocol === 'v2' && extId) {
          v2ResponderIdsRef.current.add(extId);
          if (!preferredExtIdRef.current) {
            preferredExtIdRef.current = extId;
          }
        }

        if (ver) {
          const curVer = extensionVersionRef.current;
          if (!curVer || curVer.localeCompare(ver, undefined, { numeric: true }) < 0) {
            extensionVersionRef.current = ver;
            setExtensionVersion(ver);
            if (d.protocol === 'v2' && extId) {
              preferredExtIdRef.current = extId;
            }
          }
        }
        return;
      }

      if (d.type === 'EXTENSION_STALE') {
        setExtensionReady(false);
        return;
      }

      if (d.type === 'JOB_STARTED') {
        if (jobStartTimeoutRef.current !== null) {
          window.clearTimeout(jobStartTimeoutRef.current);
          jobStartTimeoutRef.current = null;
        }
        return;
      }

      if (d.type === 'JOB_START_FAILED') {
        clearAllJobTimers();
        const curJobId = activeJobIdRef.current || activeJobId;
        if (!curJobId || d.jobId === curJobId) {
          setSkillAutoPending(false);
          setBridgeFeedback({
            tone: 'warning',
            canRetryAutoGrade: true,
            text: d.error || 'Không khởi động được tiện ích Chrome.',
          });
        }
        return;
      }

      if (d.type === 'GEMINI_SKILL_ERROR' || d.type === 'GEMINI_JOB_ERROR') {
        const curJobId = activeJobIdRef.current || activeJobId;
        if (d.submissionId === submissionId || (curJobId && d.jobId === curJobId)) {
          clearAllJobTimers();
          setSkillAutoPending(false);
          setBridgeFeedback({
            tone: 'warning',
            canRetryAutoGrade: true,
            text: d.error || 'Tác vụ tự động trên Gemini đã dừng hoặc quá thời gian.',
          });
        }
        return;
      }

      if (d.type === 'GEMINI_SKILL_RESULT' || d.type === 'GEMINI_RESULT_READY') {
        const curJobId = activeJobIdRef.current || activeJobId;
        if (d.submissionId !== submissionId && (!curJobId || d.jobId !== curJobId)) {
          return;
        }
        clearAllJobTimers();
        setSkillAutoPending(false);
        const raw = String(d.rawText || '');
        setGeminiPasteText(raw);
        setGeminiParseError(null);
        try {
          const parsed = parseGeminiManualResultJson(raw, expectedMaxScore);
          const warningsText = parsed.ocrWarnings.length > 0 ? parsed.ocrWarnings.join(' | ') : '';
          const alertCheck = extractIntegrityAlert({
            ocrWarnings: parsed.ocrWarnings,
            mistakes: parsed.summary.mistakes,
            questionImprovements: parsed.questions.map((q) => q.improvements),
          });
          setGeminiOcrWarnings(parsed.ocrWarnings);
          setScoreWarning(parsed.scoreWarning);
          setEditableQuestions(parsed.questions);
          setSummaryStrengths(parsed.summary.strengths);
          setSummaryMistakes(
            parsed.summary.mistakes ||
              (warningsText ? `Cảnh báo kiểm tra ảnh: ${warningsText}` : '')
          );
          setSummarySuggestions(parsed.summary.studySuggestions);
          setSummaryEncouragement(parsed.summary.encouragement);
          setAdjustmentReason((prev) =>
            prev.trim() ? prev : `Chấm tự động bằng Skill ${skillCommand} trên Google Gemini`
          );
          setSaveMessage(
            `Đã tự động lấy điểm từ ${skillCommand} trên Google Gemini (Tổng: ${formatVnScore(parsed.scores.total)}/${formatVnScore(parsed.maxScores.total)}).${warningsText ? ` Cảnh báo: ${warningsText}` : ''} Cô/thầy rà lại rồi bấm "XÁC NHẬN ĐIỂM CHÍNH THỨC".`
          );
          setBridgeFeedback({
            tone: alertCheck.hasAlert ? 'danger' : warningsText ? 'warning' : 'success',
            text: alertCheck.hasAlert
              ? `${alertCheck.title}: ${alertCheck.reasons.join(' | ')}`
              : warningsText
                ? `Đã nhận điểm (${formatVnScore(parsed.scores.total)}/${formatVnScore(parsed.maxScores.total)}) kèm cảnh báo từ ${skillCommand}: ${warningsText}`
                : `Đã nhận điểm tự động từ ${skillCommand} (${formatVnScore(parsed.scores.total)}/${formatVnScore(parsed.maxScores.total)}) và điền sẵn theo đúng biểu điểm của đề.`,
          });
          setShowGeminiImportBox(false);
        } catch (err) {
          setShowGeminiImportBox(true);
          setGeminiParseError(
            err instanceof Error
              ? err.message
              : 'Đã nhận phản hồi từ Gemini nhưng chưa trích được JSON điểm.'
          );
        }
      }
    };

    window.addEventListener('message', onExtMessage);
    return () => {
      mounted = false;
      clearAllJobTimers();
      window.removeEventListener('message', onExtMessage);
    };
  }, [submissionId, skillCommand, expectedMaxScore]);

  const imageAttachmentCount = useMemo(
    () =>
      (detail?.images || []).filter(
        (i) =>
          (i.mimeType.startsWith('image/') || i.mimeType === 'application/pdf') &&
          (Boolean(i.url) || Boolean(i.driveFileId))
      ).length,
    [detail]
  );

  const missingAttachmentCount = useMemo(
    () => (detail?.images || []).filter((i) => !i.url && !i.driveFileId).length,
    [detail]
  );

  // Live auto-recalculated section & total scores using each exam's dynamic maxScore
  const calculatedScores = useMemo(() => {
    const readingQuestions = editableQuestions.filter((q) => q.questionId.startsWith('reading_'));
    const paragraphQuestion = editableQuestions.find((q) => q.questionId === 'writing_paragraph');
    const essayQuestion = editableQuestions.find((q) => q.questionId === 'writing_essay');

    const maxReading =
      Math.round(readingQuestions.reduce((acc, q) => acc + (Number(q.maxScore) || 0), 0) * 100) /
      100;
    const maxParagraph = paragraphQuestion
      ? Math.round((Number(paragraphQuestion.maxScore) || 0) * 100) / 100
      : 2.0;
    const maxEssay = essayQuestion
      ? Math.round((Number(essayQuestion.maxScore) || 0) * 100) / 100
      : 4.0;
    const maxTotal =
      Math.round((maxReading + maxParagraph + maxEssay) * 100) / 100 || 10.0;

    const rawReading =
      Math.round(readingQuestions.reduce((acc, q) => acc + (Number(q.score) || 0), 0) * 100) /
      100;
    const reading = maxReading > 0 ? Math.min(maxReading, rawReading) : rawReading;

    const rawParagraph = Number(paragraphQuestion?.score) || 0;
    const paragraph = maxParagraph > 0 ? Math.min(maxParagraph, rawParagraph) : rawParagraph;

    const rawEssay = Number(essayQuestion?.score) || 0;
    const essay = maxEssay > 0 ? Math.min(maxEssay, rawEssay) : rawEssay;

    const rawTotal = Math.round((reading + paragraph + essay) * 100) / 100;
    const total = Math.min(maxTotal, Math.round(rawTotal * 4) / 4);
    return {
      reading,
      paragraph,
      essay,
      rawTotal,
      total,
      maxReading: maxReading || 4.0,
      maxParagraph,
      maxEssay: maxEssay || 4.0,
      maxTotal,
    };
  }, [editableQuestions]);

  function updateQuestionField(
    qId: string,
    field: keyof QuestionGrade,
    value: string | number
  ) {
    setEditableQuestions((prev) =>
      prev.map((q) => (q.questionId === qId ? { ...q, [field]: value } : q))
    );
  }

  async function handleConfirmGrades() {
    setSaving(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await apiJson<{ ok: boolean; savedTo?: string; message?: string }>(
        `/api/teacher/submissions/${encodeURIComponent(submissionId)}/confirm`,
        {
          method: 'PUT',
          body: JSON.stringify({
            questions: editableQuestions,
            summary: {
              strengths: summaryStrengths,
              mistakes: summaryMistakes,
              studySuggestions: summarySuggestions,
              encouragement: summaryEncouragement,
            },
            teacherPrivateNote: privateNote,
            adjustmentReason,
            ocrWarnings: geminiOcrWarnings,
          }),
        },
        token
      );
      setSaveMessage(res?.message || 'Đã lưu và xác nhận điểm chính thức vào sổ điểm lớp.');
      await loadDetail().catch(() => {});
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi xác nhận điểm.');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteSubmission() {
    setDeleting(true);
    setError(null);
    try {
      await apiJson(
        `/api/teacher/submissions/${encodeURIComponent(submissionId)}`,
        { method: 'DELETE' },
        token
      );
      onUpdated();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể xóa bài nộp.');
      setDeleting(false);
    }
  }

  async function handleCopyAllAsSingleImage() {
    if (!detail) return;
    setStitchingImage(true);
    setBridgeFeedback(null);
    try {
      const result =
        stitchedComposite || (await stitchSubmissionPackageToComposite(detail, token));
      setStitchedComposite(result);
      try {
        await copyImageBlobToClipboard(result.blob);
        const rotateNote =
          result.rotatedPageCount > 0 ? `, tự xoay thẳng ${result.rotatedPageCount} ảnh` : '';
        const cropNote =
          result.croppedBlankPercent > 0
            ? `, cắt ${result.croppedBlankPercent}% vùng trống`
            : '';
        setBridgeFeedback({
          tone: 'success',
          text:
            result.pageCount > 0
              ? `Đã ghép Đề + Đáp án + Bài gõ + ${result.pageCount} trang ảnh ở độ phân giải gốc (${result.width}×${result.height}px${rotateNote}${cropNote}) và chép sẵn vào khay nhớ tạm.`
              : `Đã ghép Đề + Đáp án + Bài gõ (${result.width}×${result.height}px) và chép sẵn vào khay nhớ tạm.`,
        });
      } catch {
        const safeStudent = detail.studentName.replace(/\s+/g, '_');
        downloadBlobFile(result.blob, `${detail.className}_${safeStudent}_tron_bo_bai_lam.png`);
        setBridgeFeedback({
          tone: 'warning',
          text: 'Trình duyệt không cho chép ảnh trực tiếp nên hệ thống đã tự tải ảnh trọn bộ xuống máy.',
        });
      }
    } catch (err) {
      setBridgeFeedback({
        tone: 'warning',
        text: err instanceof Error ? err.message : 'Không thể ghép trọn bộ thành 1 ảnh.',
      });
    } finally {
      setStitchingImage(false);
    }
  }

  async function persistGradingPdfToDrive(
    subDetail: SubmissionDetail,
    pdfPkg: SubmissionPdfPackageResult
  ): Promise<DriveGradingPdfMeta | null> {
    if (!isDriveStorageConfigured()) return null;
    const dedupKey = `${subDetail.id}:${pdfPkg.fileName}:${pdfPkg.byteSize}`;
    if (uploadedPdfSessionRef.current === dedupKey && savedGradingPdf) return savedGradingPdf;
    uploadedPdfSessionRef.current = dedupKey;
    setSavingGradingPdf(true);
    try {
      const meta = await uploadGradingPdfToDriveViaAppsScript({
        blob: pdfPkg.blob,
        fileName: pdfPkg.fileName,
        className: subDetail.className,
        examId: subDetail.examId,
        examName: subDetail.examTitle,
        studentName: subDetail.studentName,
        submissionId: subDetail.id,
      });
      await saveGradingPdfMetaAdminFirestore(subDetail.id, meta).catch(() => false);
      setSavedGradingPdf(meta);
      return meta;
    } catch (drivePdfErr) {
      uploadedPdfSessionRef.current = null;
      console.warn('Could not save grading PDF to Google Drive:', drivePdfErr);
      return null;
    } finally {
      setSavingGradingPdf(false);
    }
  }

  function getPdfCacheSignature(subDetail: SubmissionDetail): string {
    const imgKey = (subDetail.images || [])
      .map((img) => `${img.id}:${img.driveFileId || img.url || 'missing'}`)
      .join('|');
    return `${subDetail.submittedAt || ''}:${subDetail.images.length}:${subDetail.pdfFileId || ''}:${imgKey}`;
  }

  async function ensureGradingPdfPrepared(
    subDetail: SubmissionDetail,
    forceRegenerate = false
  ): Promise<{ pkg: SubmissionPdfPackageResult; source: 'memory' | 'drive' | 'fresh' }> {
    const cacheSignature = getPdfCacheSignature(subDetail);

    if (forceRegenerate) {
      prewarmPromiseRef.current = null;
      await deleteCachedGradingPdf(subDetail.id);
    } else if (packagedPdf && detail?.id === subDetail.id) {
      return { pkg: packagedPdf, source: 'memory' };
    } else if (
      prewarmPromiseRef.current &&
      prewarmPromiseRef.current.submissionId === subDetail.id
    ) {
      return prewarmPromiseRef.current.promise;
    }

    const workPromise = (async (): Promise<{
      pkg: SubmissionPdfPackageResult;
      source: 'memory' | 'drive' | 'fresh';
    }> => {
      if (!forceRegenerate) {
        const localCached = await getCachedGradingPdf(subDetail.id, cacheSignature);
        if (localCached) {
          const cachedPkg: SubmissionPdfPackageResult = {
            blob: localCached.blob,
            dataUrl: localCached.dataUrl,
            fileName: localCached.fileName,
            totalPages: localCached.totalPages,
            photoPageCount: localCached.photoPageCount,
            studentPdfPageCount: localCached.studentPdfPageCount,
            rotatedCount: localCached.rotatedCount,
            croppedBlankPercent: localCached.croppedBlankPercent,
            byteSize: localCached.byteSize,
          };
          setPackagedPdf(cachedPkg);
          return { pkg: cachedPkg, source: 'memory' };
        }

        const existingDrivePdfId = savedGradingPdf?.fileId || subDetail.pdfFileId || null;
        if (existingDrivePdfId && isDriveStorageConfigured()) {
          try {
            const fetched = await fetchFileFromDriveViaAppsScript(existingDrivePdfId);
            const dataUrl = await blobToDataUrl(fetched.blob);
            const fallbackName =
              savedGradingPdf?.fileName ||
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
            setPackagedPdf(drivePkg);
            void saveCachedGradingPdf({
              submissionId: subDetail.id,
              signature: cacheSignature,
              ...drivePkg,
              cachedAt: Date.now(),
            });
            return { pkg: drivePkg, source: 'drive' };
          } catch (reuseErr) {
            console.warn('Could not reuse existing Drive PDF, rebuilding fresh PDF:', reuseErr);
          }
        }
      }

      const freshPkg = await buildSubmissionGradingPdf(subDetail, token);
      setPackagedPdf(freshPkg);
      void saveCachedGradingPdf({
        submissionId: subDetail.id,
        signature: cacheSignature,
        ...freshPkg,
        cachedAt: Date.now(),
      });
      void persistGradingPdfToDrive(subDetail, freshPkg);
      return { pkg: freshPkg, source: 'fresh' };
    })();

    prewarmPromiseRef.current = {
      submissionId: subDetail.id,
      promise: workPromise,
    };

    try {
      return await workPromise;
    } catch (err) {
      if (prewarmPromiseRef.current?.promise === workPromise) {
        prewarmPromiseRef.current = null;
      }
      throw err;
    }
  }

  // Silently pre-warm PDF into RAM/IndexedDB cache + Google Drive as soon as modal opens
  // so clicking "AI chấm" pushes directly to Gemini without delay or Save-As prompts.
  useEffect(() => {
    if (!detail) return;
    if (detail.images.length > 0 && imageAttachmentCount === 0) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      if (cancelled) return;
      void ensureGradingPdfPrepared(detail, false).catch(() => {
        // Non-blocking prewarm: full error handling runs on explicit click
      });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [detail?.id, detail?.submittedAt, detail?.images.length, detail?.pdfFileId, imageAttachmentCount]);

  async function handleOneClickAutoGradeViaExtension(
    forceRegenerate = false,
    allowMissingImages = false
  ) {
    if (!detail || startingAutoGradeRef.current) return;
    if (skillAutoPending && !forceRegenerate) return;
    if (!forceRegenerate && !allowMissingImages && Date.now() - lastDispatchAtRef.current < 2500) return;

    if (
      detail.images.length > 0 &&
      imageAttachmentCount === 0 &&
      !allowMissingImages &&
      detail.status !== 'confirmed'
    ) {
      setBridgeFeedback({
        tone: 'danger',
        canProceedWithoutPhotos: true,
        text: `Bài nộp này ghi nhận ${detail.images.length} ảnh nhưng KHÔNG tìm thấy tệp ảnh thật trên Google Drive hay Firebase (do lỗi tải ảnh lúc học sinh nộp trước đó). Nếu tạo PDF lúc này, tệp PDF sẽ thiếu phần ảnh viết tay của học sinh. Cô/thầy nên yêu cầu học sinh nộp lại ảnh rõ nét hoặc bấm nút bên dưới nếu vẫn muốn chấm riêng phần đã gõ chữ.`,
      });
      return;
    }

    startingAutoGradeRef.current = true;
    setStitchingImage(true);
    setBridgeFeedback(null);
    setSaveMessage(null);
    try {
      const [extProbeResult, prepared] = await Promise.all([
        extensionReady ? Promise.resolve(true) : probeGeminiExtension(1100),
        ensureGradingPdfPrepared(detail, forceRegenerate),
      ]);

      const isExtReady = extProbeResult;
      if (isExtReady !== extensionReady) {
        setExtensionReady(isExtReady);
      }

      const { pkg: pdfPkg, source: pdfSource } = prepared;
      const detailNotes: string[] = [];
      if (pdfSource === 'memory') detailNotes.push('lấy nhanh từ bộ nhớ đệm');
      else if (pdfSource === 'drive') detailNotes.push('dùng lại PDF đã lưu trên Drive');
      if (pdfPkg.rotatedCount > 0) detailNotes.push(`tự xoay thẳng ${pdfPkg.rotatedCount} trang`);
      if (pdfPkg.croppedBlankPercent > 0) detailNotes.push(`cắt ${pdfPkg.croppedBlankPercent}% lề trống`);
      if (pdfPkg.studentPdfPageCount > 0) detailNotes.push(`gộp ${pdfPkg.studentPdfPageCount} trang PDF nộp`);
      const summaryDetails = detailNotes.length > 0 ? ` (${detailNotes.join(', ')})` : '';

      const detectedVersion = extensionVersionRef.current || extensionVersion;
      const isOutdatedExt =
        isExtReady &&
        detectedVersion !== null &&
        detectedVersion.localeCompare('2.2.1', undefined, { numeric: true }) < 0;

      const promptText = `${skillCommand} Hãy chấm bài làm trong tệp PDF đính kèm theo đúng Đề bài, Biểu điểm và trả về DUY NHẤT 1 khối \`\`\`json ... \`\`\`.`;

      if (!isExtReady) {
        try {
          await copyTextToClipboard(promptText);
        } catch {
          // Ignore clipboard write errors
        }
        setBridgeFeedback({
          tone: 'warning',
          needsExtensionHelp: true,
          canRetryAutoGrade: true,
          canManualDownloadPdf: true,
          text: `Đã tạo & lưu PDF trọn bộ ${pdfPkg.totalPages} trang${summaryDetails} vào bộ nhớ đệm (và đang đồng bộ lên Google Drive), KHÔNG tự tải xuống gây hỏi lưu file. Chưa phát hiện Tiện ích Chrome trên tab này: cô/thầy bấm "Tải Tiện ích 1 chạm (Chrome)" (nếu đã cài hãy bấm F5 tải lại trang web), hoặc bấm "Tải PDF thủ công" nếu muốn kéo thả tay sang Gemini.`,
        });
        return;
      }

      const jobId = `job_${submissionId}_${Date.now()}`;
      activeJobIdRef.current = jobId;
      setActiveJobId(jobId);
      setSkillAutoPending(true);

      if (jobStartTimeoutRef.current !== null) {
        window.clearTimeout(jobStartTimeoutRef.current);
      }
      if (completionTimeoutRef.current !== null) {
        window.clearTimeout(completionTimeoutRef.current);
      }

      jobStartTimeoutRef.current = window.setTimeout(() => {
        jobStartTimeoutRef.current = null;
        if (completionTimeoutRef.current !== null) {
          window.clearTimeout(completionTimeoutRef.current);
          completionTimeoutRef.current = null;
        }
        setSkillAutoPending(false);
        setBridgeFeedback({
          tone: 'warning',
          needsExtensionHelp: true,
          canRetryAutoGrade: true,
          text: 'Tiện ích chưa phản hồi để mở tab Gemini (thường do vừa cập nhật/tải lại tiện ích). Cô/thầy bấm F5 tải lại trang web này rồi bấm lại "AI chấm" nhé!',
        });
      }, 12000);

      completionTimeoutRef.current = window.setTimeout(() => {
        completionTimeoutRef.current = null;
        setSkillAutoPending(false);
        setBridgeFeedback({
          tone: 'warning',
          canRetryAutoGrade: true,
          text: 'Quá 90 giây nhưng chưa nhận được JSON điểm tự động từ Gemini (có thể Gemini đang trả lời chậm hoặc mất kết nối). Cô/thầy có thể bấm "Thử chấm lại" hoặc dán thủ công kết quả vào ô bên phải.',
        });
      }, 90000);

      lastDispatchAtRef.current = Date.now();
      const useV2Protocol = v2ResponderIdsRef.current.size > 0;
      const hasDuplicateLegacyExts =
        allResponderKeysRef.current.size >= 2 && !useV2Protocol;

      window.postMessage(
        {
          source: 'NGU_VAN_APP',
          type: useV2Protocol ? 'START_GEMINI_SKILL_GRADE_V2' : 'START_GEMINI_SKILL_GRADE',
          targetExtId: useV2Protocol ? preferredExtIdRef.current || undefined : undefined,
          jobId,
          submissionId,
          studentName: detail.studentName,
          className: detail.className,
          examTitle: detail.examTitle,
          expectedMaxScore,
          pdfUrl: savedGradingPdf?.viewUrl || savedGradingPdf?.url || detail.pdfUrl || '',
          pdfBase64: pdfPkg.dataUrl,
          geminiUrl: gemUrl,
          skillCommand,
          promptText,
          fileDataUrl: pdfPkg.dataUrl,
          fileName: pdfPkg.fileName,
          fileMimeType: 'application/pdf',
          imageDataUrl: pdfPkg.dataUrl,
          imageFileName: pdfPkg.fileName,
        },
        '*'
      );

      const outdatedNote = hasDuplicateLegacyExts
        ? ' (Lưu ý: Đang bật 2 bản Tiện ích cũ cùng lúc trong chrome://extensions nên dễ mở 2 tab — hãy xóa bớt bản cũ và cập nhật lên v2.2.1).'
        : isOutdatedExt
          ? ` (Gợi ý: Tiện ích đang ở bản ${detectedVersion}, có thể cập nhật lên v2.2.1 để tự động tái sử dụng đúng 1 tab Gemini).`
          : '';

      setBridgeFeedback({
        tone: hasDuplicateLegacyExts ? 'warning' : 'info',
        needsExtensionHelp: hasDuplicateLegacyExts,
        text: `Đã sẵn sàng PDF ${pdfPkg.totalPages} trang${summaryDetails}. Đang đẩy thẳng sang Google Gemini kèm ${skillCommand}... Khi Gemini chấm xong, điểm sẽ tự động đổ về lại bài này.${outdatedNote}`,
      });
    } catch (err) {
      if (jobStartTimeoutRef.current !== null) {
        window.clearTimeout(jobStartTimeoutRef.current);
        jobStartTimeoutRef.current = null;
      }
      if (completionTimeoutRef.current !== null) {
        window.clearTimeout(completionTimeoutRef.current);
        completionTimeoutRef.current = null;
      }
      setSkillAutoPending(false);
      setBridgeFeedback({
        tone: 'warning',
        canRetryAutoGrade: true,
        text: err instanceof Error ? err.message : 'Không thể đóng gói PDF gửi sang Google Gemini.',
      });
    } finally {
      startingAutoGradeRef.current = false;
      setStitchingImage(false);
    }
  }

  async function handleDownloadExtensionFromModal() {
    setDownloadingExt(true);
    setBridgeFeedback(null);
    try {
      await downloadChromeExtensionZip();
      setBridgeFeedback({
        tone: 'info',
        text: 'Đã tải nguvan_gemini_skill_extension.zip (v2.2.1). Giải nén ra thư mục cố định (ví dụ D:\\NguVanExtension, KHÔNG xóa) -> mở chrome://extensions -> xóa bản cũ -> bật Developer mode -> Load unpacked -> F5 lại trang này.',
      });
    } catch (err) {
      setBridgeFeedback({
        tone: 'warning',
        text: err instanceof Error ? err.message : 'Không thể tải gói tiện ích Chrome.',
      });
    } finally {
      setDownloadingExt(false);
    }
  }

  function handleApplyGeminiJson() {
    setGeminiParseError(null);
    setSaveMessage(null);
    try {
      const parsed = parseGeminiManualResultJson(geminiPasteText, expectedMaxScore);
      const warningsText = parsed.ocrWarnings.length > 0 ? parsed.ocrWarnings.join(' | ') : '';
      const alertCheck = extractIntegrityAlert({
        ocrWarnings: parsed.ocrWarnings,
        mistakes: parsed.summary.mistakes,
        questionImprovements: parsed.questions.map((q) => q.improvements),
      });
      setGeminiOcrWarnings(parsed.ocrWarnings);
      setScoreWarning(parsed.scoreWarning);
      setEditableQuestions(parsed.questions);
      setSummaryStrengths(parsed.summary.strengths);
      setSummaryMistakes(
        parsed.summary.mistakes ||
          (warningsText ? `Cảnh báo kiểm tra ảnh: ${warningsText}` : '')
      );
      setSummarySuggestions(parsed.summary.studySuggestions);
      setSummaryEncouragement(parsed.summary.encouragement);
      if (!adjustmentReason.trim()) {
        setAdjustmentReason('Chấm qua Google Gemini (Phương án 2)');
      }
      setSaveMessage(
        `Đã tự động điền điểm từ Google Gemini (Tổng sau làm tròn 0,25: ${formatVnScore(parsed.scores.total)}/${formatVnScore(parsed.maxScores.total)}).${warningsText ? ` Cảnh báo: ${warningsText}` : ''} Cô/thầy có thể chỉnh sửa lại từng câu rồi bấm "XÁC NHẬN ĐIỂM CHÍNH THỨC".`
      );
      if (alertCheck.hasAlert || warningsText) {
        setBridgeFeedback({
          tone: alertCheck.hasAlert ? 'danger' : 'warning',
          text: alertCheck.hasAlert
            ? `${alertCheck.title}: ${alertCheck.reasons.join(' | ')}`
            : `Cảnh báo từ Gemini: ${warningsText || parsed.summary.mistakes}`,
        });
      }
      setShowGeminiImportBox(false);
    } catch (err) {
      setGeminiParseError(
        err instanceof Error ? err.message : 'Không đọc được kết quả JSON từ Google Gemini.'
      );
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-2 sm:p-4">
      <div className="bg-white rounded-2xl w-full max-w-7xl h-[92vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200">
        {/* Top Modal Bar */}
        <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {detail
                ? `${detail.studentName} · Lớp ${detail.className} · ${detail.examTitle}`
                : 'Kiểm tra và xác nhận bài làm'}
            </h2>
            {detail && (
              <div className="flex flex-wrap items-center gap-2 mt-0.5">
                <p className="text-xs text-slate-500 tabular-nums">
                  Nộp lúc {formatVnDateTime(detail.submittedAt)} · Điểm AI ban đầu:{' '}
                  <strong>
                    {detail.aiScores.total !== null ? formatVnScore(detail.aiScores.total) : 'Chưa có'}
                  </strong>{' '}
                  · Điểm chính thức:{' '}
                  <strong className="text-blue-800">
                    {detail.officialScores.total !== null
                      ? formatVnScore(detail.officialScores.total)
                      : 'Chưa xác nhận'}
                  </strong>
                </p>
                {detail.storageRepo === 'google_drive' ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-semibold">
                    Kho Google Drive
                  </span>
                ) : detail.storageRepo === 'mixed' ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-blue-50 border border-blue-200 text-blue-800 text-[11px] font-semibold">
                    Cả 2 kho (Drive + Firestore)
                  </span>
                ) : detail.storageRepo === 'firestore' ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-semibold">
                    Kho Firestore
                  </span>
                ) : null}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => void handleDeleteSubmission()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 bg-red-50 text-xs font-semibold text-red-700 hover:bg-red-100 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Xóa bài nộp
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-slate-200 text-slate-600 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center gap-2 text-sm text-slate-500">
            <Loader2 className="w-5 h-5 animate-spin text-blue-700" />
            Đang tải chi tiết bài làm...
          </div>
        ) : !detail ? (
          <div className="p-6 text-sm text-red-700">{error || 'Không tìm thấy bài nộp.'}</div>
        ) : (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
            {/* LEFT PANEL: Original Photos, OCR Text, Secret Rubric */}
            <div className="lg:col-span-6 border-r border-slate-200 flex flex-col overflow-hidden bg-slate-50/50">
              <div className="px-4 py-2.5 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      [
                        'images',
                        missingAttachmentCount > 0
                          ? `Bài làm gốc (${imageAttachmentCount}/${detail.images.length})`
                          : `Bài làm gốc (${detail.images.length})`,
                      ],
                      ['ocr', 'Văn bản OCR'],
                      ['rubric', 'Hướng dẫn chấm (Mật)'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setLeftTab(key)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap ${
                        leftTab === key
                          ? 'bg-blue-700 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Method 2: 2-Button Streamlined Bar ('AI chấm' + 'Chép trọn bộ') */}
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <Sparkles className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                    <span>Hỗ trợ chấm qua Google Gemini ({skillCommand})</span>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {packagedPdf
                      ? `PDF ${packagedPdf.totalPages} trang${
                          packagedPdf.rotatedCount > 0
                            ? ` · tự xoay ${packagedPdf.rotatedCount} trang`
                            : ''
                        }${
                          packagedPdf.croppedBlankPercent > 0
                            ? ` · cắt ${packagedPdf.croppedBlankPercent}% vùng trống`
                            : ''
                        }`
                      : stitchedComposite
                        ? `${stitchedComposite.width}×${stitchedComposite.height}px · nguyên nét${
                            stitchedComposite.croppedBlankPercent > 0
                              ? ` · cắt ${stitchedComposite.croppedBlankPercent}% vùng trống`
                              : ''
                          }`
                        : imageAttachmentCount > 0
                          ? `Đóng gói PDF: Đề + Đáp án + ${imageAttachmentCount} tệp (tự xoay 90° & cắt lề thừa)`
                          : detail.status === 'confirmed'
                            ? 'Bài đã chốt (ảnh đã dọn sau kỳ thi)'
                            : 'Đóng gói PDF: Đề + Đáp án + Bài gõ sẵn'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={stitchingImage || skillAutoPending}
                    onClick={() => void handleOneClickAutoGradeViaExtension(false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs sm:text-sm font-bold whitespace-nowrap disabled:opacity-60 cursor-pointer"
                  >
                    {stitchingImage || skillAutoPending ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Sparkles className="w-4 h-4" />
                    )}
                    <span>
                      {stitchingImage
                        ? 'Đang chuẩn bị PDF trọn bộ...'
                        : skillAutoPending
                          ? 'Đang chờ Gemini trả điểm...'
                          : 'AI chấm'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={stitchingImage}
                    onClick={() => void handleCopyAllAsSingleImage()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs sm:text-sm font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {stitchingImage ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ImageIcon className="w-4 h-4" />
                    )}
                    <span>Chép trọn bộ</span>
                  </button>
                </div>

                {(savingGradingPdf || savedGradingPdf) && (
                  <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-emerald-50/80 border border-emerald-200 text-[11px] text-emerald-900">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      {savingGradingPdf ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-700 shrink-0" />
                          <span>Đang lưu tệp PDF chấm lên Google Drive...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                          <span>
                            Đã lưu PDF chấm trên Google Drive ({savedGradingPdf?.fileName})
                          </span>
                        </>
                      )}
                    </span>
                    {savedGradingPdf && !savingGradingPdf && (
                      <div className="flex flex-wrap items-center gap-2.5">
                        <a
                          href={savedGradingPdf.viewUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-bold text-emerald-800 hover:underline"
                        >
                          <span>Mở Drive</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadProtectedFile(
                              savedGradingPdf.downloadUrl,
                              token,
                              savedGradingPdf.fileName,
                              savedGradingPdf.fileId
                            ).catch((err) =>
                              setError(
                                err instanceof Error
                                  ? err.message
                                  : 'Không thể tải tệp PDF chấm từ Drive.'
                              )
                            )
                          }
                          className="inline-flex items-center gap-1 font-bold text-blue-800 hover:underline cursor-pointer"
                        >
                          <Download className="w-3 h-3" />
                          <span>Tải PDF</span>
                        </button>
                        <button
                          type="button"
                          disabled={stitchingImage || skillAutoPending}
                          onClick={() => void handleOneClickAutoGradeViaExtension(true)}
                          className="inline-flex items-center gap-1 font-bold text-slate-700 hover:text-blue-800 hover:underline cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Tạo lại PDF mới</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {bridgeFeedback && (
                  <div
                    className={`text-xs leading-relaxed px-2.5 py-2 rounded-lg border space-y-2 ${
                      bridgeFeedback.tone === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : bridgeFeedback.tone === 'danger'
                          ? 'bg-red-50 border-2 border-red-400 text-red-900 font-semibold'
                          : bridgeFeedback.tone === 'info'
                            ? 'bg-blue-50 border-blue-200 text-blue-950'
                            : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    <p>{bridgeFeedback.text}</p>
                    {(bridgeFeedback.canRetryAutoGrade ||
                      bridgeFeedback.needsExtensionHelp ||
                      bridgeFeedback.canManualDownloadPdf ||
                      bridgeFeedback.canProceedWithoutPhotos) && (
                      <div className="flex flex-wrap items-center gap-2">
                        {bridgeFeedback.canProceedWithoutPhotos && (
                          <button
                            type="button"
                            disabled={stitchingImage || skillAutoPending}
                            onClick={() => void handleOneClickAutoGradeViaExtension(true, true)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-red-700 hover:bg-red-800 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                          >
                            <Sparkles className="w-3 h-3" />
                            <span>Vẫn tạo PDF & chấm phần đã gõ chữ</span>
                          </button>
                        )}
                        {bridgeFeedback.canRetryAutoGrade && (
                          <button
                            type="button"
                            disabled={stitchingImage || skillAutoPending}
                            onClick={() => void handleOneClickAutoGradeViaExtension(false)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Thử chấm lại</span>
                          </button>
                        )}
                        {bridgeFeedback.canManualDownloadPdf && packagedPdf && (
                          <button
                            type="button"
                            onClick={() => downloadBlobFile(packagedPdf.blob, packagedPdf.fileName)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-[11px] font-bold cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>Tải PDF thủ công</span>
                          </button>
                        )}
                        {bridgeFeedback.needsExtensionHelp && (
                          <>
                            <button
                              type="button"
                              disabled={downloadingExt}
                              onClick={() => void handleDownloadExtensionFromModal()}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 text-[11px] font-bold cursor-pointer disabled:opacity-50"
                            >
                              {downloadingExt ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Puzzle className="w-3 h-3" />
                              )}
                              <span>Tải Tiện ích 1 chạm (Chrome)</span>
                            </button>
                            <a
                              href={gemUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold"
                            >
                              <span>Mở Google Gemini</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {(() => {
                  const leftAlert = extractIntegrityAlert({
                    ocrWarnings: [
                      ...(detail.ocrResult?.warnings || []),
                      ...geminiOcrWarnings,
                    ],
                    mistakes: summaryMistakes,
                    questionImprovements: editableQuestions.map((q) => q.improvements),
                  });
                  if (leftAlert.hasAlert) {
                    return (
                      <div className="p-3.5 rounded-xl bg-red-50 border-2 border-red-400 text-xs text-red-950 flex items-start gap-2.5">
                        <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                        <div className="space-y-1">
                          <p className="font-bold text-red-800">{leftAlert.title}</p>
                          {leftAlert.reasons.map((w, idx) => (
                            <p key={idx} className="font-medium text-red-900 whitespace-pre-wrap">
                              • {w}
                            </p>
                          ))}
                        </div>
                      </div>
                    );
                  }
                  if (detail.ocrResult?.needsTeacherImageCheck) {
                    return (
                      <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold">Cảnh báo OCR – Cần giáo viên đối chiếu ảnh gốc</p>
                          {detail.ocrResult.warnings.map((w, idx) => (
                            <p key={idx} className="mt-0.5">
                              • {w}
                            </p>
                          ))}
                        </div>
                      </div>
                    );
                  }
                  return null;
                })()}

                {leftTab === 'images' && (() => {
                  const fullFiles = detail.images.filter((i) => i.questionId === 'full_submission');
                  const renderAttachmentItem = (
                    item: SubmissionDetail['images'][number],
                    labelPrefix: string
                  ) => {
                    const isImg = item.mimeType.startsWith('image/');
                    if (isImg) {
                      return (
                        <div key={item.id} className="space-y-1">
                          <p className="text-xs font-medium text-slate-500">
                            {labelPrefix} · Trang {item.pageOrder}
                          </p>
                          <ProtectedImage
                            src={item.url}
                            driveFileId={item.driveFileId}
                            status={detail.status}
                            token={token}
                            alt={`${labelPrefix} – Trang ${item.pageOrder}`}
                            className="w-full rounded-lg border border-slate-200 object-contain bg-slate-100 max-h-[520px]"
                          />
                        </div>
                      );
                    }
                    const isPdf = item.mimeType === 'application/pdf';
                    const fallbackName =
                      item.originalName ||
                      `${detail.studentName}_${detail.examTitle}.${isPdf ? 'pdf' : 'docx'}`;
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <FileText className="w-5 h-5 text-blue-700 shrink-0" />
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-900 truncate">
                              {isPdf ? 'Tệp PDF bài làm' : 'Tệp Word bài làm'} (
                              {Math.max(1, Math.round(item.sizeBytes / 1024))} KB)
                            </p>
                            <p className="text-xs text-slate-500 truncate">{fallbackName}</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            void downloadProtectedFile(
                              item.url,
                              token,
                              fallbackName,
                              item.driveFileId
                            ).catch((err) =>
                              setError(
                                err instanceof Error ? err.message : 'Không thể tải tệp bài làm.'
                              )
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-800 hover:bg-slate-100 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          Tải tệp
                        </button>
                      </div>
                    );
                  };

                  return (
                    <>
                      {missingAttachmentCount > 0 && detail.status !== 'confirmed' && (
                        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-1">
                          <p className="font-bold text-amber-900">
                            Thiếu {missingAttachmentCount}/{detail.images.length} tệp ảnh thật trên Google Drive / Firebase
                          </p>
                          <p className="leading-relaxed">
                            Bài nộp này được gửi lúc mạng/kho cũ bị gián đoạn (ảnh gốc nặng &gt; 1MB nên chưa lưu được lên máy chủ). Hệ thống chỉ hiển thị được phần chữ đã gõ và không thể ghép ảnh vào PDF — cô/thầy vui lòng nhắc học sinh nộp lại ảnh bài làm.
                          </p>
                        </div>
                      )}
                      {fullFiles.length > 0 && (
                        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                          <h4 className="text-sm font-bold text-blue-900">
                            Bài nộp trọn đề ({fullFiles.length} tệp / ảnh)
                          </h4>
                          {fullFiles.map((item) => renderAttachmentItem(item, 'Trọn bài'))}
                        </div>
                      )}

                      {QUESTION_DEFINITIONS.map((def) => {
                        const qImgs = detail.images.filter((i) => i.questionId === def.id);
                        const qTyped = detail.typedAnswers[def.id] || '';
                        if (fullFiles.length > 0 && qImgs.length === 0 && !qTyped.trim()) {
                          return null;
                        }
                        return (
                          <div
                            key={def.id}
                            className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                          >
                            <h4 className="text-sm font-bold text-slate-900">{def.label}</h4>
                            {qImgs.length === 0 && !qTyped.trim() ? (
                              <p className="text-xs text-slate-400">Học sinh bỏ trống câu này.</p>
                            ) : (
                              <>
                                {qImgs.map((img) => renderAttachmentItem(img, def.label))}
                                {qTyped.trim() && (
                                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800 whitespace-pre-wrap">
                                    <p className="font-semibold text-slate-500 mb-1">
                                      Nội dung học sinh nhập trực tiếp:
                                    </p>
                                    {qTyped}
                                  </div>
                                )}
                              </>
                            )}
                          </div>
                        );
                      })}
                    </>
                  );
                })()}

                {leftTab === 'ocr' &&
                  QUESTION_DEFINITIONS.map((def) => {
                    const qOcr = detail.ocrResult?.byQuestion?.[def.id];
                    return (
                      <div
                        key={def.id}
                        className="bg-white border border-slate-200 rounded-xl p-4 space-y-2"
                      >
                        <div className="flex items-center justify-between">
                          <h4 className="text-sm font-bold text-slate-900">{def.label}</h4>
                          <span className="text-xs text-slate-500">{qOcr?.status || 'trống'}</span>
                        </div>
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                          {qOcr?.combinedAnswer?.trim() || '(Trống)'}
                        </div>
                      </div>
                    );
                  })}

                {leftTab === 'rubric' && (
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                    <p className="text-xs font-bold text-blue-800">
                      HƯỚNG DẪN CHẤM CHÍNH THỨC (CHỈ HIỂN THỊ CHO GIÁO VIÊN)
                    </p>
                    <div className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
                      {detail.rubricText || 'Chưa có hướng dẫn chấm cho đề này.'}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT PANEL: Editable Scores, Comments, Confirm & Grade History */}
            <div className="lg:col-span-6 flex flex-col overflow-hidden bg-white">
              {/* Live Score Summary Bar */}
              <div className="px-5 py-3 border-b border-slate-200 bg-blue-50/70 grid grid-cols-4 gap-2 text-center">
                <div>
                  <p className="text-xs text-slate-600">Đọc hiểu</p>
                  <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                    {formatVnScore(calculatedScores.reading)}/{formatVnScore(calculatedScores.maxReading)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-600">Viết đoạn</p>
                  <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                    {formatVnScore(calculatedScores.paragraph)}/{formatVnScore(calculatedScores.maxParagraph)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-600">Viết bài</p>
                  <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                    {formatVnScore(calculatedScores.essay)}/{formatVnScore(calculatedScores.maxEssay)}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-blue-800 font-semibold">Tổng (0,25)</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-blue-900">
                    {formatVnScore(calculatedScores.total)}/{formatVnScore(calculatedScores.maxTotal)}
                  </p>
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-5 space-y-5">
                {error && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">
                    {error}
                  </div>
                )}
                {saveMessage && (
                  <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800">
                    {saveMessage}
                  </div>
                )}
                {scoreWarning && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-xs sm:text-sm text-amber-950 flex items-start justify-between gap-2.5">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">Cảnh báo đối chiếu điểm số từ Gemini</p>
                        <p className="mt-0.5 text-xs leading-relaxed">{scoreWarning}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      aria-label="Ẩn cảnh báo điểm"
                      onClick={() => setScoreWarning(null)}
                      className="p-1 rounded-lg hover:bg-amber-100 text-amber-800 shrink-0 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}
                {(() => {
                  const rightAlert = extractIntegrityAlert({
                    ocrWarnings: [
                      ...(detail.ocrResult?.warnings || []),
                      ...geminiOcrWarnings,
                    ],
                    mistakes: summaryMistakes,
                    questionImprovements: editableQuestions.map((q) => q.improvements),
                  });
                  if (!rightAlert.hasAlert) return null;
                  return (
                    <div className="p-3.5 rounded-xl bg-red-50 border-2 border-red-400 text-xs sm:text-sm text-red-950 flex items-start gap-2.5">
                      <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
                      <div className="space-y-1">
                        <p className="font-bold text-red-800">{rightAlert.title}</p>
                        {rightAlert.reasons.map((r, idx) => (
                          <p key={idx} className="text-xs font-medium text-red-900 whitespace-pre-wrap">
                            • {r}
                          </p>
                        ))}
                      </div>
                    </div>
                  );
                })()}

                {/* Method 2: Paste Google Gemini Result & Auto-Fill Scores */}
                <div className="border border-slate-200 rounded-xl overflow-hidden bg-slate-50/70">
                  <button
                    type="button"
                    onClick={() => setShowGeminiImportBox((prev) => !prev)}
                    className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left bg-white hover:bg-slate-50 cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 text-xs sm:text-sm font-bold text-blue-900">
                      <ClipboardPaste className="w-4 h-4 text-blue-700 shrink-0" />
                      <span>Nhận kết quả từ Google Gemini (tự điền điểm & nhận xét)</span>
                    </span>
                    <span className="text-xs font-semibold text-blue-700 shrink-0">
                      {showGeminiImportBox ? 'Thu gọn' : 'Mở ô dán'}
                    </span>
                  </button>

                  {showGeminiImportBox && (
                    <div className="p-4 border-t border-slate-200 space-y-3">
                      <p className="text-xs text-slate-600 leading-relaxed">
                        Dán câu trả lời từ Google Gemini (có chứa khối <code className="px-1 py-0.5 bg-slate-200/70 rounded text-[11px]">```json ... ```</code>) vào đây rồi bấm áp dụng. Sau khi điền, cô/thầy vẫn chỉnh sửa lại từng câu bình thường.
                      </p>
                      <textarea
                        rows={5}
                        value={geminiPasteText}
                        onChange={(e) => {
                          setGeminiPasteText(e.target.value);
                          if (geminiParseError) setGeminiParseError(null);
                        }}
                        placeholder={'Dán toàn bộ kết quả chấm từ Google Gemini vào đây...'}
                        className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600"
                      />
                      {geminiParseError && (
                        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                          {geminiParseError}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setGeminiPasteText('');
                            setGeminiParseError(null);
                          }}
                          className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                        >
                          Xóa trắng
                        </button>
                        <button
                          type="button"
                          onClick={handleApplyGeminiJson}
                          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold whitespace-nowrap cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Áp dụng điểm & nhận xét</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {editableQuestions.map((q) => {
                  const qHasAlert = isIntegrityWarningText(q.improvements);
                  return (
                  <div
                    key={q.questionId}
                    className={`rounded-xl p-4 space-y-3 border ${
                      qHasAlert
                        ? 'border-2 border-red-300 bg-red-50/30'
                        : 'border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <h4 className="text-sm font-bold text-slate-900">{q.label}</h4>
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-slate-600">Điểm:</label>
                        <input
                          type="number"
                          step="0.25"
                          min={0}
                          max={q.maxScore}
                          value={q.score}
                          onChange={(e) =>
                            updateQuestionField(
                              q.questionId,
                              'score',
                              Math.min(q.maxScore, Math.max(0, Number(e.target.value) || 0))
                            )
                          }
                          className="w-20 px-2.5 py-1 rounded-lg border border-slate-300 font-mono tabular-nums text-sm font-bold text-right focus:outline-none focus:ring-2 focus:ring-blue-600"
                        />
                        <span className="text-xs font-mono text-slate-500">
                          / {formatVnScore(q.maxScore)}
                        </span>
                      </div>
                    </div>

                    {q.criteria.length > 0 && (
                      <div className="bg-slate-50 rounded-lg p-2.5 space-y-1.5 text-xs">
                        {q.criteria.map((c, idx) => (
                          <div key={idx} className="flex items-start justify-between gap-2">
                            <div>
                              <span className="font-semibold text-slate-800">{c.name}: </span>
                              <span className="text-slate-600">{c.comment || c.evidence}</span>
                            </div>
                            <span className="font-mono tabular-nums text-slate-700 shrink-0">
                              {formatVnScore(c.score)}/{formatVnScore(c.maxScore)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="grid grid-cols-1 gap-2 text-xs">
                      <textarea
                        rows={2}
                        value={q.strengths}
                        onChange={(e) =>
                          updateQuestionField(q.questionId, 'strengths', e.target.value)
                        }
                        placeholder="Phần làm tốt..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
                      />
                      <textarea
                        rows={2}
                        value={q.improvements}
                        onChange={(e) =>
                          updateQuestionField(q.questionId, 'improvements', e.target.value)
                        }
                        placeholder="Phần cần cải thiện..."
                        className={`w-full px-3 py-2 rounded-lg border focus:outline-none focus:ring-1 ${
                          qHasAlert
                            ? 'border-red-300 bg-red-50 text-red-950 font-medium focus:ring-red-600'
                            : 'border-slate-200 focus:ring-blue-600'
                        }`}
                      />
                      <textarea
                        rows={2}
                        value={q.suggestion}
                        onChange={(e) =>
                          updateQuestionField(q.questionId, 'suggestion', e.target.value)
                        }
                        placeholder="Gợi ý sửa cụ thể..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
                      />
                    </div>
                  </div>
                  );
                })}

                {/* Overall Summary Feedback Sent to Student */}
                <div className="border border-slate-200 rounded-xl p-4 space-y-2.5 bg-white">
                  <h4 className="text-sm font-bold text-slate-900">
                    Nhận xét chung gửi học sinh
                  </h4>
                  <div className="grid grid-cols-1 gap-2 text-xs">
                    <textarea
                      rows={2}
                      value={summaryStrengths}
                      onChange={(e) => setSummaryStrengths(e.target.value)}
                      placeholder="Ưu điểm nổi bật của bài làm..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
                    />
                    <textarea
                      rows={2}
                      value={summaryMistakes}
                      onChange={(e) => setSummaryMistakes(e.target.value)}
                      placeholder="Lỗi cần khắc phục..."
                      className={`w-full px-3 py-2 rounded-lg border focus:outline-none focus:ring-1 ${
                        isIntegrityWarningText(summaryMistakes)
                          ? 'border-red-300 bg-red-50 text-red-950 font-medium focus:ring-red-600'
                          : 'border-slate-200 focus:ring-blue-600'
                      }`}
                    />
                    <textarea
                      rows={2}
                      value={summarySuggestions}
                      onChange={(e) => setSummarySuggestions(e.target.value)}
                      placeholder="Định hướng ôn tập tiếp theo..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
                    />
                    <textarea
                      rows={2}
                      value={summaryEncouragement}
                      onChange={(e) => setSummaryEncouragement(e.target.value)}
                      placeholder="Lời động viên học sinh..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
                    />
                  </div>
                </div>

                {/* Teacher Private Note & Adjustment Reason */}
                <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-slate-50/70">
                  <h4 className="text-sm font-bold text-slate-900">
                    Xác nhận & Ghi chú riêng của giáo viên
                  </h4>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Lý do điều chỉnh điểm (nếu khác điểm AI ban đầu)
                    </label>
                    <input
                      type="text"
                      value={adjustmentReason}
                      onChange={(e) => setAdjustmentReason(e.target.value)}
                      placeholder="Ví dụ: Đọc ảnh gốc câu 3 rõ ý hơn bản OCR..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Ghi chú riêng của giáo viên (học sinh không nhìn thấy)
                    </label>
                    <textarea
                      rows={2}
                      value={privateNote}
                      onChange={(e) => setPrivateNote(e.target.value)}
                      placeholder="Ghi chú theo dõi học sinh..."
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-sm"
                    />
                  </div>
                </div>

                {/* Grade History */}
                {history.length > 0 && (
                  <div className="border border-slate-200 rounded-xl p-4 space-y-2">
                    <h4 className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <History className="w-4 h-4 text-slate-500" />
                      Lịch sử chấm và điều chỉnh điểm
                    </h4>
                    <div className="divide-y divide-slate-100 text-xs">
                      {history.map((h) => (
                        <div key={h.id} className="py-2 flex items-start justify-between gap-3">
                          <div>
                            <p className="font-semibold text-slate-800">
                              {h.actor} · {h.action}
                            </p>
                            {h.reason && <p className="text-slate-600 mt-0.5">{h.reason}</p>}
                          </div>
                          <div className="text-right font-mono tabular-nums shrink-0 text-slate-600">
                            <p>
                              {h.newOfficialTotal !== null
                                ? `Chính thức: ${formatVnScore(h.newOfficialTotal)}`
                                : h.aiTotal !== null
                                  ? `AI: ${formatVnScore(h.aiTotal)}`
                                  : ''}
                            </p>
                            <p className="text-[11px] text-slate-400">
                              {formatVnDateTime(h.createdAt)}
                            </p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Sticky Bottom Confirm Bar */}
              <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 space-y-2">
                {error && (
                  <div className="px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {error}
                  </div>
                )}
                {saveMessage && (
                  <div className="px-3 py-2 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                    {saveMessage}
                  </div>
                )}
                <div className="flex items-center justify-between gap-3">
                  <p className="text-xs text-slate-500">
                    Xác nhận sẽ cập nhật điểm chính thức vào sổ điểm lớp {detail.className}.
                  </p>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleConfirmGrades()}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {saving ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4" />
                    )}
                    XÁC NHẬN ĐIỂM CHÍNH THỨC
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
