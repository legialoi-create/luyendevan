import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Camera,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Download,
  Eye,
  FileText,
  FileUp,
  ImagePlus,
  Loader2,
  Save,
  Send,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  PublicExam,
  QuestionId,
  StudentRecord,
  SubmissionAttachmentScope,
} from '../../types.ts';
import { QUESTION_DEFINITIONS } from '../../types.ts';
import { apiJson } from '../../lib/api.ts';
import { submitStudentSubmissionResilientFirestore } from '../../lib/firestoreStore.ts';
import { buildUncompressedZipBlob, type ZipEntryInput } from '../../lib/zipBuilder.ts';
import {
  clearStudentDraft,
  createEmptyDocumentsMap,
  createEmptyImagesMap,
  createEmptyTypedAnswers,
  saveStudentDraft,
  saveSubmissionReceipt,
  validateAndPrepareImage,
  validateDocumentFile,
  type DraftDocumentItem,
  type DraftImageItem,
  type StudentDraft,
  type StudentReceiptRecord,
} from '../../lib/draftDb.ts';
import {
  parseExamStructure,
  type ParsedExamQuestionBlock,
} from '../../lib/examFormatter.ts';
import { CameraCaptureModal } from './CameraCaptureModal.tsx';

interface ExamWorkspaceProps {
  className: string;
  student: StudentRecord;
  exam: PublicExam;
  initialDraft?: StudentDraft | null;
  onSubmitted: (receipt: StudentReceiptRecord) => void;
  onExit: () => void;
}

const DEFAULT_DURATION_SEC = 90 * 60; // 90 minutes

function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ExamWorkspace({
  className,
  student,
  exam,
  initialDraft,
  onSubmitted,
  onExit,
}: ExamWorkspaceProps) {
  const [typedAnswers, setTypedAnswers] = useState<Record<QuestionId, string>>(
    () => initialDraft?.typedAnswers || createEmptyTypedAnswers()
  );
  const [imagesByQuestion, setImagesByQuestion] = useState<Record<QuestionId, DraftImageItem[]>>(
    () => initialDraft?.imagesByQuestion || createEmptyImagesMap()
  );
  const [documentsByQuestion, setDocumentsByQuestion] = useState<
    Record<QuestionId, DraftDocumentItem[]>
  >(() => initialDraft?.documentsByQuestion || createEmptyDocumentsMap());

  // Optional whole-exam files (if a student prefers submitting one Word/PDF or photo set for the entire paper)
  const [fullPaperImages, setFullPaperImages] = useState<DraftImageItem[]>(
    () => initialDraft?.fullPaperImages || []
  );
  const [fullPaperDocuments, setFullPaperDocuments] = useState<DraftDocumentItem[]>(
    () => initialDraft?.documentFiles || []
  );

  const [remainingSeconds, setRemainingSeconds] = useState<number>(
    () => initialDraft?.remainingSeconds ?? DEFAULT_DURATION_SEC
  );
  const [clientSubmissionKey] = useState<string>(
    () =>
      initialDraft?.clientSubmissionKey ||
      (typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`)
  );

  // Reading & modal states (18px default is optically ideal for Times New Roman)
  const [fontSize, setFontSize] = useState<number>(18);
  const [activeSheetScope, setActiveSheetScope] = useState<SubmissionAttachmentScope | null>(null);
  const [showCameraModal, setShowCameraModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  const [addingPhotos, setAddingPhotos] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [lightboxImage, setLightboxImage] = useState<{ url: string; title: string } | null>(null);

  const [saveNotice, setSaveNotice] = useState<string>('Tự động lưu trên máy');
  const [submitting, setSubmitting] = useState(false);
  const [submitProgress, setSubmitProgress] = useState<{
    current: number;
    total: number;
    message: string;
  } | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [offlineRescueError, setOfflineRescueError] = useState<string | null>(null);
  const [exportingZip, setExportingZip] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const wakeLockSentinelRef = useRef<{ release: () => Promise<void>; released?: boolean } | null>(null);
  const submittedRef = useRef(false);

  const releaseScreenWakeLock = useCallback(async () => {
    const sentinel = wakeLockSentinelRef.current;
    wakeLockSentinelRef.current = null;
    if (sentinel && !sentinel.released) {
      try {
        await sentinel.release();
      } catch {
        // Ignore release errors when browser already released the lock
      }
    }
  }, []);

  const structuredExam = useMemo(() => parseExamStructure(exam), [exam]);

  // Maintain object URLs for all photos
  useEffect(() => {
    const nextUrls: Record<string, string> = {};
    for (const item of fullPaperImages) {
      nextUrls[item.id] = URL.createObjectURL(item.blob);
    }
    for (const def of QUESTION_DEFINITIONS) {
      for (const item of imagesByQuestion[def.id] || []) {
        nextUrls[item.id] = URL.createObjectURL(item.blob);
      }
    }
    setPreviewUrls(nextUrls);
    return () => {
      Object.values(nextUrls).forEach((u) => URL.revokeObjectURL(u));
    };
  }, [fullPaperImages, imagesByQuestion]);

  // Lock background scroll while sheet/confirm/camera/offline-rescue modal is open
  useEffect(() => {
    if (!activeSheetScope && !showConfirmModal && !showCameraModal && !offlineRescueError) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [activeSheetScope, showConfirmModal, showCameraModal, offlineRescueError]);

  // Countdown timer
  useEffect(() => {
    const timer = window.setInterval(() => {
      setRemainingSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Keep mobile screen awake while taking the exam until submitted or exited
  useEffect(() => {
    let active = true;
    const nav = navigator as Navigator & {
      wakeLock?: {
        request: (type: 'screen') => Promise<{
          release: () => Promise<void>;
          released?: boolean;
          addEventListener?: (event: string, listener: () => void) => void;
        }>;
      };
    };

    if (!nav.wakeLock || typeof nav.wakeLock.request !== 'function') {
      return;
    }

    const requestWakeLock = async () => {
      if (!active || submittedRef.current) return;
      if (document.visibilityState !== 'visible') return;
      if (wakeLockSentinelRef.current && !wakeLockSentinelRef.current.released) return;

      try {
        const sentinel = await nav.wakeLock!.request('screen');
        if (!active || submittedRef.current) {
          await sentinel.release().catch(() => {});
          return;
        }
        wakeLockSentinelRef.current = sentinel;
        sentinel.addEventListener?.('release', () => {
          if (wakeLockSentinelRef.current === sentinel) {
            wakeLockSentinelRef.current = null;
          }
        });
      } catch {
        // Silently ignore (e.g. battery saver / browser requires gesture / unsupported in iframe)
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void requestWakeLock();
      }
    };

    const handleUserGesture = () => {
      if (!wakeLockSentinelRef.current || wakeLockSentinelRef.current.released) {
        void requestWakeLock();
      }
    };

    void requestWakeLock();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleVisibilityChange);
    document.addEventListener('pointerdown', handleUserGesture, { passive: true });
    document.addEventListener('keydown', handleUserGesture, { passive: true });

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleVisibilityChange);
      document.removeEventListener('pointerdown', handleUserGesture);
      document.removeEventListener('keydown', handleUserGesture);
      void releaseScreenWakeLock();
    };
  }, [releaseScreenWakeLock]);

  const getQuestionStats = useCallback(
    (qId: QuestionId) => {
      const photos = imagesByQuestion[qId] || [];
      const docs = documentsByQuestion[qId] || [];
      const hasTyped = (typedAnswers[qId] || '').trim().length > 0;
      return {
        photos,
        docs,
        hasTyped,
        isDone: photos.length > 0 || docs.length > 0 || hasTyped,
      };
    },
    [imagesByQuestion, documentsByQuestion, typedAnswers]
  );

  const completedQuestionsCount = useMemo(
    () => QUESTION_DEFINITIONS.filter((d) => getQuestionStats(d.id).isDone).length,
    [getQuestionStats]
  );

  const unansweredQuestions = useMemo(
    () => QUESTION_DEFINITIONS.filter((d) => !getQuestionStats(d.id).isDone),
    [getQuestionStats]
  );

  const totalPhotosCount = useMemo(() => {
    const perQ = QUESTION_DEFINITIONS.reduce(
      (acc, d) => acc + (imagesByQuestion[d.id]?.length || 0),
      0
    );
    return perQ + fullPaperImages.length;
  }, [imagesByQuestion, fullPaperImages.length]);

  const totalDocsCount = useMemo(() => {
    const perQ = QUESTION_DEFINITIONS.reduce(
      (acc, d) => acc + (documentsByQuestion[d.id]?.length || 0),
      0
    );
    return perQ + fullPaperDocuments.length;
  }, [documentsByQuestion, fullPaperDocuments.length]);

  const hasAnyContent =
    completedQuestionsCount > 0 || fullPaperImages.length > 0 || fullPaperDocuments.length > 0;

  // Persist draft to IndexedDB + lightweight sync to server when online
  const persistDraft = useCallback(
    async (showMessage = false) => {
      const draft: StudentDraft = {
        key: 'current',
        className,
        studentId: student.id,
        studentName: student.fullName,
        examId: exam.id,
        examTitle: exam.title,
        clientSubmissionKey,
        remainingSeconds,
        typedAnswers,
        imagesByQuestion,
        documentsByQuestion,
        fullPaperImages,
        documentFiles: fullPaperDocuments,
        updatedAt: new Date().toISOString(),
      };
      await saveStudentDraft(draft);
      if (showMessage) {
        setSaveNotice(`Đã lưu lúc ${new Date().toLocaleTimeString('vi-VN')}`);
      } else {
        setSaveNotice('Đã lưu tạm trên máy');
      }

      if (navigator.onLine) {
        apiJson('/api/public/drafts/sync', {
          method: 'POST',
          body: JSON.stringify({
            studentId: student.id,
            className,
            examId: exam.id,
            typedAnswers,
            remainingSeconds,
            imageCount: totalPhotosCount + totalDocsCount,
          }),
        }).catch(() => {
          // Offline or temporary network error; IndexedDB already holds the draft
        });
      }
    },
    [
      className,
      student.id,
      student.fullName,
      exam.id,
      exam.title,
      clientSubmissionKey,
      remainingSeconds,
      typedAnswers,
      imagesByQuestion,
      documentsByQuestion,
      fullPaperImages,
      fullPaperDocuments,
      totalPhotosCount,
      totalDocsCount,
    ]
  );

  // Auto-save whenever answers, photos, or docs change
  useEffect(() => {
    const handle = window.setTimeout(() => {
      void persistDraft(false);
    }, 800);
    return () => window.clearTimeout(handle);
  }, [
    typedAnswers,
    imagesByQuestion,
    documentsByQuestion,
    fullPaperImages,
    fullPaperDocuments,
    persistDraft,
  ]);

  // Periodic sync every 25s and on reconnect
  useEffect(() => {
    const interval = window.setInterval(() => {
      void persistDraft(false);
    }, 25000);
    const onOnline = () => void persistDraft(true);
    window.addEventListener('online', onOnline);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', onOnline);
    };
  }, [persistDraft]);

  const addPhotosToScope = useCallback(
    async (scope: SubmissionAttachmentScope, files: File[] | Blob[]) => {
      if (!files || files.length === 0) return;
      const currentTotal = totalPhotosCount + totalDocsCount;
      const remainingSlots = Math.max(0, 20 - currentTotal);
      if (remainingSlots === 0) {
        setAttachmentError('Mỗi bài nộp hỗ trợ tối đa 20 ảnh/tệp đính kèm. Em hãy gộp gọn hoặc xóa bớt ảnh thừa nhé.');
        return;
      }

      setAddingPhotos(true);
      setAttachmentError(null);
      setSubmitError(null);

      const prepared: Omit<DraftImageItem, 'pageOrder'>[] = [];
      const errors: string[] = [];

      const slicedFiles = Array.from(files).slice(0, remainingSlots);
      if (files.length > remainingSlots) {
        errors.push(`Đã giữ ${remainingSlots} ảnh đầu tiên để đảm bảo giới hạn tối đa 20 tệp/ảnh mỗi bài.`);
      }

      for (const f of slicedFiles) {
        const res = await validateAndPrepareImage(f);
        if (res.ok && res.item) {
          prepared.push(res.item);
        } else if (res.error) {
          errors.push(res.error);
        }
      }

      if (prepared.length > 0) {
        if (scope === 'full_submission') {
          setFullPaperImages((prev) => [
            ...prev,
            ...prepared.map((item, idx) => ({
              ...item,
              pageOrder: prev.length + idx + 1,
            })),
          ]);
        } else {
          setImagesByQuestion((prev) => {
            const existing = prev[scope] || [];
            return {
              ...prev,
              [scope]: [
                ...existing,
                ...prepared.map((item, idx) => ({
                  ...item,
                  pageOrder: existing.length + idx + 1,
                })),
              ],
            };
          });
        }
      }

      if (errors.length > 0) {
        setAttachmentError(errors[0]);
      }
      setAddingPhotos(false);
    },
    [totalPhotosCount, totalDocsCount]
  );

  const addDocsToScope = useCallback(
    (scope: SubmissionAttachmentScope, files: File[]) => {
      if (!files || files.length === 0) return;
      const currentTotal = totalPhotosCount + totalDocsCount;
      const remainingSlots = Math.max(0, 20 - currentTotal);
      if (remainingSlots === 0) {
        setAttachmentError('Mỗi bài nộp hỗ trợ tối đa 20 ảnh/tệp đính kèm.');
        return;
      }
      setAttachmentError(null);
      setSubmitError(null);

      const validDocs: DraftDocumentItem[] = [];
      const errors: string[] = [];

      for (const f of files.slice(0, remainingSlots)) {
        const res = validateDocumentFile(f);
        if (res.ok && res.item) {
          validDocs.push(res.item);
        } else if (res.error) {
          errors.push(res.error);
        }
      }

      if (validDocs.length > 0) {
        if (scope === 'full_submission') {
          setFullPaperDocuments((prev) => [...prev, ...validDocs]);
        } else {
          setDocumentsByQuestion((prev) => ({
            ...prev,
            [scope]: [...(prev[scope] || []), ...validDocs],
          }));
        }
      }
      if (errors.length > 0) {
        setAttachmentError(errors[0]);
      }
    },
    [totalPhotosCount, totalDocsCount]
  );

  // Desktop Ctrl+V clipboard paste when submit sheet is open
  useEffect(() => {
    if (!activeSheetScope) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          const f = items[i].getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault();
        void addPhotosToScope(activeSheetScope, imageFiles);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [activeSheetScope, addPhotosToScope]);

  async function handleClipboardPasteClick(scope: SubmissionAttachmentScope) {
    setAttachmentError(null);
    if (!navigator.clipboard || !('read' in navigator.clipboard)) {
      setAttachmentError('Hãy nhấn tổ hợp phím Ctrl + V để dán ảnh bài làm.');
      return;
    }
    try {
      const clipboardItems = await navigator.clipboard.read();
      const blobs: Blob[] = [];
      for (const item of clipboardItems) {
        const imgType = item.types.find((t) => t.startsWith('image/'));
        if (imgType) {
          blobs.push(await item.getType(imgType));
        }
      }
      if (blobs.length === 0) {
        setAttachmentError('Không tìm thấy ảnh nào trong bộ nhớ tạm (clipboard).');
      } else {
        await addPhotosToScope(scope, blobs);
      }
    } catch {
      setAttachmentError('Trình duyệt yêu cầu dán trực tiếp bằng phím Ctrl + V.');
    }
  }

  function removePhotoFromScope(scope: SubmissionAttachmentScope, imageId: string) {
    if (scope === 'full_submission') {
      setFullPaperImages((prev) =>
        prev.filter((i) => i.id !== imageId).map((i, idx) => ({ ...i, pageOrder: idx + 1 }))
      );
    } else {
      setImagesByQuestion((prev) => ({
        ...prev,
        [scope]: (prev[scope] || [])
          .filter((i) => i.id !== imageId)
          .map((i, idx) => ({ ...i, pageOrder: idx + 1 })),
      }));
    }
  }

  function movePhotoInScope(scope: SubmissionAttachmentScope, index: number, dir: -1 | 1) {
    const reorder = (list: DraftImageItem[]) => {
      const next = [...list];
      const target = index + dir;
      if (target < 0 || target >= next.length) return list;
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next.map((i, idx) => ({ ...i, pageOrder: idx + 1 }));
    };
    if (scope === 'full_submission') {
      setFullPaperImages(reorder);
    } else {
      setImagesByQuestion((prev) => ({ ...prev, [scope]: reorder(prev[scope] || []) }));
    }
  }

  function removeDocFromScope(scope: SubmissionAttachmentScope, docId: string) {
    if (scope === 'full_submission') {
      setFullPaperDocuments((prev) => prev.filter((d) => d.id !== docId));
    } else {
      setDocumentsByQuestion((prev) => ({
        ...prev,
        [scope]: (prev[scope] || []).filter((d) => d.id !== docId),
      }));
    }
  }

  async function handleDownloadOfflineRescueZip() {
    setExportingZip(true);
    try {
      const entries: ZipEntryInput[] = [];
      const summaryLines: string[] = [
        'PHIẾU BÀI LÀM HỌC SINH (NỘP NGOẠI TUYẾN)',
        `Họ và tên: ${student.fullName}`,
        `Lớp: ${className}`,
        `Đề số ${String(exam.examNumber).padStart(2, '0')}: ${exam.title}`,
        `Thời gian xuất gói: ${new Date().toLocaleString('vi-VN')}`,
        `Số ảnh đính kèm: ${totalPhotosCount}`,
        `Số tệp Word/PDF: ${totalDocsCount}`,
        '',
        '=== NỘI DUNG GÕ TRỰC TIẾP THEO TỪNG CÂU ===',
      ];

      for (const def of QUESTION_DEFINITIONS) {
        const ans = (typedAnswers[def.id] || '').trim();
        summaryLines.push(`\n[${def.label}]`);
        summaryLines.push(ans || '(Không có nội dung gõ trực tiếp)');

        const imgs = [...(imagesByQuestion[def.id] || [])].sort(
          (a, b) => a.pageOrder - b.pageOrder
        );
        for (let i = 0; i < imgs.length; i++) {
          const item = imgs[i];
          const buf = new Uint8Array(await item.blob.arrayBuffer());
          const safeFile = item.name || `${def.id}_trang_${i + 1}.jpg`;
          entries.push({
            name: `${def.id}/trang_${String(i + 1).padStart(2, '0')}_${safeFile}`,
            content: buf,
          });
        }
        const docs = documentsByQuestion[def.id] || [];
        for (let i = 0; i < docs.length; i++) {
          const docItem = docs[i];
          const buf = new Uint8Array(await docItem.blob.arrayBuffer());
          entries.push({
            name: `${def.id}/${docItem.name || `tep_${i + 1}.pdf`}`,
            content: buf,
          });
        }
      }

      const fullImgs = [...fullPaperImages].sort((a, b) => a.pageOrder - b.pageOrder);
      for (let i = 0; i < fullImgs.length; i++) {
        const item = fullImgs[i];
        const buf = new Uint8Array(await item.blob.arrayBuffer());
        entries.push({
          name: `tron_bai/trang_${String(i + 1).padStart(2, '0')}_${item.name || 'anh.jpg'}`,
          content: buf,
        });
      }
      for (let i = 0; i < fullPaperDocuments.length; i++) {
        const docItem = fullPaperDocuments[i];
        const buf = new Uint8Array(await docItem.blob.arrayBuffer());
        entries.push({
          name: `tron_bai/${docItem.name || `tep_${i + 1}.pdf`}`,
          content: buf,
        });
      }

      entries.unshift({
        name: 'thong_tin_bai_nop.txt',
        content: summaryLines.join('\n'),
      });

      const zipBlob = buildUncompressedZipBlob(entries);
      const safeToken = (val: string) =>
        val
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .replace(/đ/g, 'd')
          .replace(/Đ/g, 'D')
          .replace(/[^a-zA-Z0-9_-]+/g, '_')
          .replace(/^_+|_+$/g, '');
      const fileName = `${safeToken(className)}_${safeToken(student.fullName)}_De${String(
        exam.examNumber
      ).padStart(2, '0')}.zip`;

      const url = URL.createObjectURL(zipBlob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = fileName;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } finally {
      setExportingZip(false);
    }
  }

  async function handleFinalSubmit() {
    if (!hasAnyContent) {
      setSubmitError('Em hãy nộp bài cho ít nhất một câu (chụp ảnh, đính kèm Word/PDF hoặc gõ chữ) trước khi gửi.');
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setOfflineRescueError(null);
    setSubmitProgress({
      current: 0,
      total: Math.max(1, totalPhotosCount + totalDocsCount),
      message: 'Đang nén ảnh và chuẩn bị hồ sơ...',
    });

    try {
      await persistDraft(false);

      const formData = new FormData();
      formData.append('studentId', String(student.id));
      formData.append('className', className);
      formData.append('examId', exam.id);
      formData.append('clientSubmissionKey', clientSubmissionKey);
      formData.append(
        'durationUsedSec',
        String(Math.max(0, DEFAULT_DURATION_SEC - remainingSeconds))
      );
      formData.append('typedAnswers', JSON.stringify(typedAnswers));

      const manifest: Array<{ questionId: SubmissionAttachmentScope; pageOrder: number }> = [];

      // 1. Per-question photos and Word/PDF documents
      for (const def of QUESTION_DEFINITIONS) {
        let qOrder = 1;
        const imgs = [...(imagesByQuestion[def.id] || [])].sort(
          (a, b) => a.pageOrder - b.pageOrder
        );
        for (const item of imgs) {
          manifest.push({ questionId: def.id, pageOrder: qOrder });
          formData.append('images', item.blob, item.name || `${def.id}_trang_${qOrder}.jpg`);
          qOrder++;
        }
        const docs = documentsByQuestion[def.id] || [];
        for (const doc of docs) {
          manifest.push({ questionId: def.id, pageOrder: qOrder });
          formData.append('images', doc.blob, doc.name);
          qOrder++;
        }
      }

      // 2. Optional whole-exam photos and Word/PDF documents
      let fullOrder = 1;
      for (const item of [...fullPaperImages].sort((a, b) => a.pageOrder - b.pageOrder)) {
        manifest.push({ questionId: 'full_submission', pageOrder: fullOrder });
        formData.append('images', item.blob, item.name || `tron_bai_trang_${fullOrder}.jpg`);
        fullOrder++;
      }
      for (const doc of fullPaperDocuments) {
        manifest.push({ questionId: 'full_submission', pageOrder: fullOrder });
        formData.append('images', doc.blob, doc.name);
        fullOrder++;
      }

      formData.append('imageManifest', JSON.stringify(manifest));

      const res = await submitStudentSubmissionResilientFirestore({
        formData,
        onProgress: (current, total, message) => {
          setSubmitProgress({ current, total, message });
        },
      });

      const receipt: StudentReceiptRecord = {
        submissionId: res.submissionId,
        accessToken: res.accessToken,
        className,
        studentName: student.fullName,
        examId: exam.id,
        examTitle: exam.title,
        submittedAt: new Date().toISOString(),
        storageMode: res.storageMode,
        fallbackMessage: res.message,
      };

      await saveSubmissionReceipt(receipt);
      await clearStudentDraft();
      submittedRef.current = true;
      await releaseScreenWakeLock();
      setShowConfirmModal(false);
      setActiveSheetScope(null);
      onSubmitted(receipt);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể nộp bài. Vui lòng thử lại.';
      const isPolicyValidationError =
        msg.includes('chưa được giáo viên mở') ||
        msg.includes('không được phép nộp bài') ||
        msg.includes('Không tìm thấy thông tin học sinh');

      if (isPolicyValidationError) {
        setSubmitError(msg);
      } else {
        setShowConfirmModal(false);
        setOfflineRescueError(msg);
      }
    } finally {
      setSubmitting(false);
      setSubmitProgress(null);
    }
  }

  // Metadata for whichever question/scope is currently open in the bottom sheet
  const activeSheetMeta = useMemo(() => {
    if (!activeSheetScope) return null;
    if (activeSheetScope === 'full_submission') {
      return {
        title: 'Nộp trọn bài (Word / PDF / Ảnh chụp)',
        subtitle: 'AI sẽ tự đọc và tách nội dung vào đủ 6 câu hỏi của đề',
        promptText: '',
        photos: fullPaperImages,
        docs: fullPaperDocuments,
        questionId: null as QuestionId | null,
        isWritingHandwrittenOnly: false,
      };
    }
    const allParsed = [...structuredExam.readingQuestions, ...structuredExam.writingQuestions];
    const found = allParsed.find((q) => q.id === activeSheetScope);
    const def = QUESTION_DEFINITIONS.find((d) => d.id === activeSheetScope)!;
    const sectionPrefix = def.section === 'reading' ? 'Phần I. Đọc hiểu' : 'Phần II. Viết';
    return {
      title: `Nộp bài · ${sectionPrefix} – ${found?.displayLabel || def.label}`,
      subtitle: found?.scoreLabel || `${def.defaultMaxScore.toFixed(1).replace('.', ',')} điểm`,
      promptText: found?.bodyText || '',
      photos: imagesByQuestion[activeSheetScope] || [],
      docs: documentsByQuestion[activeSheetScope] || [],
      questionId: activeSheetScope,
      isWritingHandwrittenOnly: def.section === 'writing',
    };
  }, [
    activeSheetScope,
    structuredExam,
    fullPaperImages,
    fullPaperDocuments,
    imagesByQuestion,
    documentsByQuestion,
  ]);

  const renderQuestionCard = (q: ParsedExamQuestionBlock) => {
    const stats = getQuestionStats(q.id);
    const sectionTag = q.section === 'reading' ? 'Đọc hiểu' : 'Viết';
    const buttonLabel =
      q.section === 'writing'
        ? q.id === 'writing_paragraph'
          ? 'Nộp bài Câu 1 (Viết đoạn)'
          : 'Nộp bài Câu 2 (Viết bài)'
        : `Nộp bài ${q.displayLabel}`;
    const editLabel =
      q.section === 'writing'
        ? q.id === 'writing_paragraph'
          ? 'Xem / Sửa bài Câu 1'
          : 'Xem / Sửa bài Câu 2'
        : `Xem / Sửa bài ${q.displayLabel}`;

    const summaryItems: string[] = [];
    if (stats.photos.length > 0) summaryItems.push(`${stats.photos.length} ảnh`);
    if (stats.docs.length > 0) summaryItems.push(`${stats.docs.length} tệp Word/PDF`);
    if (stats.hasTyped) summaryItems.push('Đã gõ chữ');

    return (
      <div
        key={q.id}
        className={`bg-white rounded-xl border p-3.5 sm:p-4 space-y-2.5 transition-colors ${
          stats.isDone ? 'border-blue-300 bg-blue-50/15' : 'border-slate-200'
        }`}
      >
        {/* Question Header */}
        <div className="flex flex-wrap items-baseline justify-between gap-2 pb-1.5 border-b border-slate-100">
          <div className="flex items-baseline gap-2">
            <h3 className="text-base sm:text-[17px] font-bold text-blue-950">{q.displayLabel}</h3>
            <span className="text-sm italic text-slate-600 tabular-nums">
              ({q.scoreLabel})
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-sm">
            {stats.isDone ? (
              <span className="inline-flex items-center gap-1.5 text-emerald-700 font-bold">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Đã đính kèm: {summaryItems.join(' · ')}</span>
              </span>
            ) : (
              <span className="italic text-slate-400">Chưa nộp bài</span>
            )}
          </div>
        </div>

        {/* Verbatim Question Prompt */}
        <div
          className="literary-text text-slate-900 whitespace-pre-wrap break-words"
          style={{ fontSize: `${fontSize}px`, lineHeight: 1.5 }}
        >
          {q.bodyText}
        </div>

        {/* Quick Inline Preview of Already Attached Photos / Docs for This Question */}
        {stats.isDone && (
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            {stats.photos.map((img, idx) => {
              const url = previewUrls[img.id];
              return url ? (
                <button
                  key={img.id}
                  type="button"
                  onClick={() =>
                    setLightboxImage({
                      url,
                      title: `${sectionTag} – ${q.displayLabel} · Trang ${idx + 1}`,
                    })
                  }
                  className="relative group rounded-lg overflow-hidden border border-slate-200 bg-slate-100 w-14 h-16 shrink-0 cursor-pointer"
                >
                  <img
                    src={url}
                    alt={`${q.displayLabel} – Trang ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute bottom-0 inset-x-0 bg-slate-900/70 text-white text-[11px] text-center leading-4">
                    Tr.{idx + 1}
                  </span>
                </button>
              ) : null;
            })}

            {stats.docs.map((doc) => (
              <div
                key={doc.id}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-sm text-slate-700 max-w-[240px]"
              >
                <FileText
                  className={`w-4 h-4 shrink-0 ${
                    doc.kind === 'pdf' ? 'text-red-600' : 'text-blue-800'
                  }`}
                />
                <span className="truncate font-bold">{doc.name}</span>
              </div>
            ))}
          </div>
        )}

        {/* Per-Question Submit Button */}
        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
          <button
            type="button"
            onClick={() => {
              setAttachmentError(null);
              setSubmitError(null);
              setActiveSheetScope(q.id);
            }}
            className={`w-full sm:w-auto min-h-[40px] inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-all duration-150 active:scale-[0.99] whitespace-nowrap cursor-pointer ${
              stats.isDone
                ? 'bg-white border border-blue-700 text-blue-800 hover:bg-blue-50'
                : 'bg-blue-800 hover:bg-blue-900 text-white shadow-xs'
            }`}
          >
            {stats.isDone ? (
              <>
                <Upload className="w-4 h-4" />
                <span>{editLabel}</span>
              </>
            ) : (
              <>
                <Camera className="w-4 h-4" />
                <span>{buttonLabel}</span>
              </>
            )}
          </button>

          {q.section === 'writing' ? (
            <span className="text-xs sm:text-sm italic font-medium text-red-600">
              Bắt buộc chụp ảnh bài viết tay (đánh máy sẽ 0 điểm)
            </span>
          ) : (
            <span className="text-xs sm:text-sm italic text-slate-500">
              Chụp ảnh · Đính kèm Word, PDF hoặc gõ chữ
            </span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-[calc(100vh-56px)] flex flex-col bg-slate-50">
      {/* Slim Sticky Workspace Toolbar */}
      <div className="sticky top-0 z-20 bg-white/95 backdrop-blur-md border-b border-slate-200 px-3 sm:px-5 h-12 flex items-center">
        <div className="max-w-4xl w-full mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              aria-label="Quay lại chọn đề"
              onClick={() => {
                void persistDraft(false);
                void releaseScreenWakeLock();
                onExit();
              }}
              className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 truncate leading-tight">
                {student.fullName} · {className}
              </p>
              <p className="text-xs text-slate-500 truncate leading-tight">
                Đề {String(exam.examNumber).padStart(2, '0')} · Đã làm{' '}
                <span className="tabular-nums font-bold text-blue-800">
                  {completedQuestionsCount}/6
                </span>{' '}
                câu
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border tabular-nums text-sm font-bold ${
                remainingSeconds < 600
                  ? 'bg-red-50 border-red-200 text-red-700'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>{formatCountdown(remainingSeconds)}</span>
            </div>

            <button
              type="button"
              onClick={() => {
                setSubmitError(null);
                setShowConfirmModal(true);
              }}
              className="min-h-[36px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-800 hover:bg-blue-900 active:scale-[0.99] text-white text-sm font-bold transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Gửi bài</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Structured Exam Document */}
      <div className="max-w-4xl w-full mx-auto px-3 sm:px-5 pt-2.5 pb-6 flex-1 space-y-3.5">
        {/* Authentic Vietnamese Exam Paper Masthead */}
        <header className="bg-white border border-slate-200 rounded-xl px-4 py-3 sm:px-6 sm:py-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs sm:text-sm font-bold tracking-wide text-blue-900">
              {structuredExam.schoolLine}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                aria-label="Giảm cỡ chữ"
                onClick={() => setFontSize((f) => Math.max(15, f - 1))}
                className="min-h-[30px] min-w-[30px] rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                A-
              </button>
              <span className="text-xs text-slate-500 tabular-nums px-1 hidden sm:inline">
                {fontSize}px
              </span>
              <button
                type="button"
                aria-label="Tăng cỡ chữ"
                onClick={() => setFontSize((f) => Math.min(26, f + 1))}
                className="min-h-[30px] min-w-[30px] rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                A+
              </button>
            </div>
          </div>

          <div className="pt-1.5 border-t border-slate-100 text-center space-y-1">
            <h1 className="text-lg sm:text-xl font-bold text-slate-950 leading-tight">
              {structuredExam.examHeading}
            </h1>
            <p className="text-sm sm:text-[15px] italic text-slate-600 leading-snug">
              {structuredExam.subjectMeta}
            </p>
          </div>
        </header>

        {/* PART I: READING COMPREHENSION */}
        <section className="space-y-2.5">
          <div className="flex items-baseline justify-between gap-3 pb-1 border-b border-slate-200 px-1">
            <h2 className="text-base sm:text-lg font-bold text-blue-950">
              {structuredExam.readingSectionTitle}
            </h2>
            <span className="text-xs sm:text-sm italic text-slate-500">4 câu hỏi</span>
          </div>

          {/* Reading Passage / Poem Box */}
          {structuredExam.parsedCleanly && structuredExam.passageBlocks.length > 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-4 space-y-2.5">
              {structuredExam.readingIntro && (
                <p className="text-sm sm:text-[15px] italic text-slate-700 leading-snug">
                  {structuredExam.readingIntro}
                </p>
              )}

              <div
                className={`rounded-lg bg-[#FCFBF7] border border-amber-200/80 px-4 py-3.5 sm:px-6 sm:py-4 literary-text text-slate-950 ${
                  structuredExam.isPoem ? 'text-center' : 'space-y-2 text-justify'
                }`}
                style={{ fontSize: `${fontSize}px`, lineHeight: 1.5 }}
              >
                {structuredExam.isPoem ? (
                  <div className="inline-block text-left space-y-3 mx-auto">
                    {structuredExam.passageBlocks.map((stanza, sIdx) => (
                      <div key={sIdx} className="space-y-0.5">
                        {stanza.map((verse, vIdx) => (
                          <p key={vIdx}>{verse}</p>
                        ))}
                      </div>
                    ))}
                  </div>
                ) : (
                  structuredExam.passageBlocks.map((para, pIdx) => (
                    <p key={pIdx} className="indent-7 leading-[1.5]">
                      {para.join(' ')}
                    </p>
                  ))
                )}

                {structuredExam.citationLine && (
                  <p className="text-right italic text-slate-700 text-sm sm:text-[15px] pt-1.5">
                    {structuredExam.citationLine}
                  </p>
                )}
              </div>

              {structuredExam.footnoteLines.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-0.5 text-sm text-slate-600 leading-snug">
                  {structuredExam.footnoteLines.map((note, idx) => (
                    <p key={idx}>{note}</p>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-3.5 sm:p-5">
              <div
                className="literary-text whitespace-pre-wrap text-slate-900 break-words"
                style={{ fontSize: `${fontSize}px`, lineHeight: 1.5 }}
              >
                {exam.fullText}
              </div>
            </div>
          )}

          {/* Individual Part I Question Cards */}
          <div className="space-y-2.5">
            {structuredExam.readingQuestions.map((q) => renderQuestionCard(q))}
          </div>
        </section>

        {/* PART II: WRITING */}
        <section className="space-y-2.5 pt-1">
          <div className="flex items-baseline justify-between gap-3 pb-1 border-b border-slate-200 px-1">
            <h2 className="text-base sm:text-lg font-bold text-blue-950">
              {structuredExam.writingSectionTitle}
            </h2>
            <span className="text-xs sm:text-sm italic text-slate-500">2 câu hỏi</span>
          </div>

          <div className="space-y-2.5">
            {structuredExam.writingQuestions.map((q) => renderQuestionCard(q))}
          </div>

          <p className="text-center text-xs italic text-slate-400 tracking-widest pt-1">
            — HẾT —
          </p>
        </section>

        {/* Bottom Whole-Exam Submission Summary & Final AI Grading Trigger */}
        <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-[15px] text-slate-600">
                Đã có bài làm ở{' '}
                <strong className="tabular-nums text-slate-900">
                  {completedQuestionsCount}/6 câu
                </strong>
                {totalPhotosCount > 0 ? ` · ${totalPhotosCount} ảnh chụp` : ''}
                {totalDocsCount > 0 ? ` · ${totalDocsCount} tệp Word/PDF` : ''}
                {' · '}
                <span className="italic">{saveNotice}</span>
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setSubmitError(null);
                setShowConfirmModal(true);
              }}
              className="w-full sm:w-auto min-h-[52px] inline-flex items-center justify-center gap-2 px-7 py-3 rounded-xl bg-blue-800 hover:bg-blue-900 active:scale-[0.99] text-white text-base font-bold transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              <Send className="w-5 h-5" />
              <span>Nộp bài chờ GV chấm</span>
            </button>
          </div>

          {/* Quick draft save and switch exam */}
          <div className="pt-3.5 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2.5">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void persistDraft(true)}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-slate-300 text-[15px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <Save className="w-4 h-4 text-slate-500" />
                Lưu nháp
              </button>
              <button
                type="button"
                onClick={() => {
                  void persistDraft(false);
                  onExit();
                }}
                className="min-h-[44px] inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-slate-300 text-[15px] font-bold text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4 text-slate-500" />
                Đổi đề
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* PER-QUESTION (OR WHOLE-PAPER) SUBMIT SHEET: Camera + Word/PDF + Optional Text */}
      {activeSheetScope && activeSheetMeta && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => setActiveSheetScope(null)}
        >
          <div
            className="bg-white w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl max-h-[92vh] sm:max-h-[88vh] flex flex-col overflow-hidden shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile grab handle */}
            <div className="sm:hidden pt-2.5 pb-1 flex justify-center shrink-0">
              <div className="w-10 h-1.5 rounded-full bg-slate-300" />
            </div>

            {/* Sheet Header */}
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-bold text-slate-900 truncate">
                  {activeSheetMeta.title}
                </h2>
                <p className="text-xs text-slate-500 truncate">{activeSheetMeta.subtitle}</p>
              </div>
              <button
                type="button"
                aria-label="Đóng"
                onClick={() => setActiveSheetScope(null)}
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
              {activeSheetMeta.promptText && (
                <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs sm:text-sm text-slate-700 leading-relaxed literary-text">
                  {activeSheetMeta.promptText}
                </div>
              )}

              {attachmentError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700">
                  {attachmentError}
                </div>
              )}

              {activeSheetMeta.isWritingHandwrittenOnly && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-300 text-xs sm:text-sm text-red-700 font-medium leading-relaxed">
                  Lưu ý bắt buộc: Câu 1 và Câu 2 phần Viết phải viết tay ra giấy rồi chụp ảnh bài viết tay để nộp. Nếu đánh máy hoặc nộp văn bản đánh máy sẽ không được chấm (0 điểm).
                </div>
              )}

              {/* 1. CAMERA / PHOTOS */}
              <section className="space-y-3">
                <div className="flex items-baseline justify-between">
                  <h3 className="text-sm font-bold text-slate-900">
                    {activeSheetMeta.isWritingHandwrittenOnly
                      ? 'Chụp ảnh bài viết tay'
                      : '1. Chụp ảnh bài làm'}
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {activeSheetMeta.photos.length} ảnh
                  </span>
                </div>

                <input
                  ref={cameraInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    if (list.length > 0) void addPhotosToScope(activeSheetScope, list);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={galleryInputRef}
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    if (list.length > 0) void addPhotosToScope(activeSheetScope, list);
                    e.target.value = '';
                  }}
                />

                <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={addingPhotos}
                    onClick={() => {
                      setAttachmentError(null);
                      setShowCameraModal(true);
                    }}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    {addingPhotos ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Camera className="w-4 h-4" />
                    )}
                    <span>Chụp ảnh</span>
                  </button>

                  <button
                    type="button"
                    disabled={addingPhotos}
                    onClick={() => galleryInputRef.current?.click()}
                    className="min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <ImagePlus className="w-4 h-4 text-blue-700" />
                    <span>Chọn ảnh</span>
                  </button>

                  <button
                    type="button"
                    disabled={addingPhotos}
                    onClick={() => void handleClipboardPasteClick(activeSheetScope)}
                    className="hidden sm:inline-flex min-h-[48px] items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    <ClipboardPaste className="w-4 h-4 text-slate-500" />
                    <span>Dán ảnh (Ctrl+V)</span>
                  </button>
                </div>

                {activeSheetMeta.photos.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {activeSheetMeta.photos.map((img, idx) => {
                      const url = previewUrls[img.id];
                      return (
                        <div
                          key={img.id}
                          className="flex items-center gap-3 p-2.5 rounded-xl bg-slate-50 border border-slate-200"
                        >
                          {url ? (
                            <img
                              src={url}
                              alt={`Trang ${idx + 1}`}
                              referrerPolicy="no-referrer"
                              onClick={() => setLightboxImage({ url, title: `Trang ${idx + 1}` })}
                              className="w-14 h-18 object-cover rounded-lg border border-slate-200 bg-white shrink-0 cursor-pointer"
                            />
                          ) : (
                            <div className="w-14 h-18 rounded-lg bg-slate-200 shrink-0" />
                          )}
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <p className="text-xs font-bold text-slate-900">
                              Trang {idx + 1} ·{' '}
                              <span className="font-normal text-slate-500">
                                {formatFileSize(img.sizeBytes)}
                              </span>
                            </p>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                aria-label="Xem phóng to"
                                onClick={() =>
                                  url && setLightboxImage({ url, title: `Trang ${idx + 1}` })
                                }
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-blue-700 cursor-pointer"
                              >
                                <Eye className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                aria-label="Đưa lên trước"
                                disabled={idx === 0}
                                onClick={() => movePhotoInScope(activeSheetScope, idx, -1)}
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-blue-700 disabled:opacity-35 cursor-pointer"
                              >
                                <ArrowUp className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                aria-label="Đưa xuống sau"
                                disabled={idx === activeSheetMeta.photos.length - 1}
                                onClick={() => movePhotoInScope(activeSheetScope, idx, 1)}
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-white border border-slate-200 text-slate-600 hover:text-blue-700 disabled:opacity-35 cursor-pointer"
                              >
                                <ArrowDown className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                aria-label="Xóa ảnh"
                                onClick={() => removePhotoFromScope(activeSheetScope, img.id)}
                                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg bg-white border border-slate-200 text-red-600 hover:bg-red-50 cursor-pointer"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {(!activeSheetMeta.isWritingHandwrittenOnly || activeSheetMeta.docs.length > 0) && (
                <>
                  <hr className="border-slate-100" />

                  {/* 2. ATTACH WORD / PDF */}
                  <section className="space-y-3">
                    <div className="flex items-baseline justify-between">
                      <h3 className="text-sm font-bold text-slate-900">
                        2. Đính kèm tệp Word (.docx) hoặc PDF (.pdf)
                      </h3>
                      <span className="text-xs text-slate-500 tabular-nums">
                        {activeSheetMeta.docs.length} tệp
                      </span>
                    </div>

                    {!activeSheetMeta.isWritingHandwrittenOnly && (
                      <>
                        <input
                          ref={docInputRef}
                          type="file"
                          accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            const list = e.target.files ? Array.from(e.target.files) : [];
                            if (list.length > 0) addDocsToScope(activeSheetScope, list);
                            e.target.value = '';
                          }}
                        />

                        <button
                          type="button"
                          onClick={() => docInputRef.current?.click()}
                          className="w-full min-h-[60px] px-4 py-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 hover:bg-blue-50/50 hover:border-blue-400 transition-colors flex items-center justify-center gap-3 text-left cursor-pointer"
                        >
                          <FileUp className="w-5 h-5 text-blue-700 shrink-0" />
                          <div>
                            <p className="text-sm font-semibold text-slate-900">
                              Chọn tệp Word hoặc PDF từ thiết bị
                            </p>
                            <p className="text-xs text-slate-500">Hỗ trợ .docx, .doc, .pdf (tối đa 15MB)</p>
                          </div>
                        </button>
                      </>
                    )}

                    {activeSheetMeta.docs.length > 0 && (
                      <div className="space-y-2">
                        {activeSheetMeta.docs.map((doc) => (
                          <div
                            key={doc.id}
                            className="flex items-center justify-between gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <FileText
                                className={`w-5 h-5 shrink-0 ${
                                  doc.kind === 'pdf' ? 'text-red-600' : 'text-blue-700'
                                }`}
                              />
                              <div className="min-w-0">
                                <p className="text-sm font-semibold text-slate-900 truncate">
                                  {doc.name}
                                </p>
                                <p className="text-xs text-slate-500 tabular-nums">
                                  {doc.kind === 'pdf' ? 'Tệp PDF' : 'Tệp Word'} ·{' '}
                                  {formatFileSize(doc.sizeBytes)}
                                </p>
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label={`Xóa tệp ${doc.name}`}
                              onClick={() => removeDocFromScope(activeSheetScope, doc.id)}
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg bg-white border border-slate-200 text-red-600 hover:bg-red-50 shrink-0 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              )}

              {/* 3. DIRECT TEXT INPUT FOR THIS QUESTION */}
              {activeSheetMeta.questionId && !activeSheetMeta.isWritingHandwrittenOnly && (
                <>
                  <hr className="border-slate-100" />
                  <section className="space-y-2">
                    <label
                      htmlFor="sheet-typed-answer"
                      className="block text-sm font-bold text-slate-900"
                    >
                      3. Hoặc gõ trực tiếp câu trả lời (không bắt buộc)
                    </label>
                    <textarea
                      id="sheet-typed-answer"
                      rows={3}
                      value={typedAnswers[activeSheetMeta.questionId] || ''}
                      onChange={(e) => {
                        const qId = activeSheetMeta.questionId!;
                        setTypedAnswers((prev) => ({ ...prev, [qId]: e.target.value }));
                      }}
                      placeholder="Gõ nội dung bài làm cho câu này nếu em không chụp ảnh..."
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600 resize-y"
                    />
                  </section>
                </>
              )}
            </div>

            {/* Sticky Sheet Footer */}
            <div className="px-4 sm:px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3 shrink-0">
              <p className="text-xs text-slate-500">
                Bài làm của câu này tự động lưu tạm trên thiết bị.
              </p>
              <button
                type="button"
                onClick={() => setActiveSheetScope(null)}
                className="min-h-[46px] inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold whitespace-nowrap cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Lưu câu này</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FINAL SUBMIT CONFIRMATION MODAL */}
      {showConfirmModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          onClick={() => !submitting && setShowConfirmModal(false)}
        >
          <div
            className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl border border-slate-200"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sm:hidden pb-1 flex justify-center">
              <div className="w-10 h-1.5 rounded-full bg-slate-300" />
            </div>

            <h3 className="text-lg font-bold text-slate-900">Xác nhận nộp toàn bài</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Sau khi nộp, bài làm của em (<strong>{student.fullName}</strong> – Lớp{' '}
              <strong>{className}</strong>) sẽ được khóa chỉnh sửa và chuyển đến giáo viên để chấm
              điểm, nhận xét.
            </p>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-sm space-y-1.5">
              <p className="text-slate-700">
                Số câu đã nộp bài:{' '}
                <strong className="font-mono tabular-nums">{completedQuestionsCount}/6 câu</strong>
              </p>
              <p className="text-slate-700">
                Ảnh chụp bài làm:{' '}
                <strong className="font-mono tabular-nums">{totalPhotosCount} ảnh</strong>
              </p>
              <p className="text-slate-700">
                Tệp Word / PDF đính kèm:{' '}
                <strong className="font-mono tabular-nums">{totalDocsCount} tệp</strong>
              </p>
            </div>

            {unansweredQuestions.length > 0 &&
              fullPaperImages.length === 0 &&
              fullPaperDocuments.length === 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-sm text-amber-950 space-y-1">
                  <div className="flex items-center gap-2 font-semibold">
                    <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                    <span>Còn {unansweredQuestions.length} câu chưa nộp bài:</span>
                  </div>
                  <p className="text-xs text-amber-900">
                    {unansweredQuestions.map((q) => q.shortLabel).join(', ')}
                  </p>
                </div>
              )}

            {submitting && submitProgress && (
              <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs font-semibold text-blue-900">
                  <span className="truncate">{submitProgress.message}</span>
                  {submitProgress.total > 0 && (
                    <span className="tabular-nums shrink-0">
                      {Math.min(
                        100,
                        Math.round((submitProgress.current / submitProgress.total) * 100)
                      )}
                      %
                    </span>
                  )}
                </div>
                <div className="w-full h-2 rounded-full bg-blue-100 overflow-hidden">
                  <div
                    className="h-full bg-blue-700 transition-all duration-300"
                    style={{
                      width: `${
                        submitProgress.total > 0
                          ? Math.max(
                              12,
                              Math.min(
                                100,
                                Math.round((submitProgress.current / submitProgress.total) * 100)
                              )
                            )
                          : 30
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            {submitError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 break-words overflow-hidden space-y-1">
                {submitError.includes('Missing or insufficient permissions') ? (
                  <>
                    <p className="font-semibold">
                      Không thể lưu bài lên hệ thống lúc này. Em hãy tải lại trang (F5 / vuốt tải lại) rồi bấm gửi lại nhé — bài làm đã được tự động lưu nháp trên máy.
                    </p>
                    <p className="text-[11px] text-red-600/80 break-all font-mono">
                      {submitError}
                    </p>
                  </>
                ) : (
                  <p className="break-words">{submitError}</p>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setShowConfirmModal(false)}
                className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-50 cursor-pointer disabled:opacity-50"
              >
                Kiểm tra lại
              </button>
              <button
                type="button"
                disabled={submitting || !hasAnyContent}
                onClick={() => void handleFinalSubmit()}
                className="flex-1 sm:flex-none min-h-[46px] inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{submitProgress?.message || 'Đang gửi bài...'}</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>Xác nhận nộp bài</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TIER 4: OFFLINE SUBMISSION RESCUE MODAL */}
      {offlineRescueError && (
        <div className="fixed inset-0 z-[55] bg-slate-900/65 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4">
          <div
            className="bg-white w-full sm:max-w-lg rounded-t-3xl sm:rounded-2xl p-5 sm:p-6 space-y-4 shadow-2xl border border-amber-300"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
                <WifiOff className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-slate-900">
                  Cứu hộ nộp bài ngoại tuyến
                </h3>
                <p className="text-sm text-slate-600 leading-relaxed">
                  Mạng hiện đang gián đoạn nên chưa gửi trực tiếp lên máy chủ được.{' '}
                  <strong className="text-slate-900">
                    Toàn bộ ảnh chụp và câu trả lời của em vẫn được lưu an toàn trên máy này.
                  </strong>
                </p>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 break-words">
              Chi tiết tạm thời: {offlineRescueError}
            </div>

            <div className="space-y-2.5 pt-1">
              <button
                type="button"
                disabled={exportingZip}
                onClick={() => void handleDownloadOfflineRescueZip()}
                className="w-full min-h-[48px] inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-sm font-bold cursor-pointer disabled:opacity-50"
              >
                {exportingZip ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang đóng gói bài làm (.ZIP)...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    <span>Tải gói bài làm (.ZIP) gửi Zalo cho Thầy/Cô</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  void persistDraft(true);
                  setOfflineRescueError(null);
                  setShowConfirmModal(true);
                }}
                className="w-full min-h-[46px] inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-sm font-semibold cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>Giữ bài trên máy &amp; Thử nộp lại sau</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Lightbox Image Preview Modal */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[60] bg-slate-950/85 flex items-center justify-center p-3 sm:p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">{lightboxImage.title}</span>
              <button
                type="button"
                aria-label="Đóng xem ảnh"
                onClick={() => setLightboxImage(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-slate-100 text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-3 sm:p-4 overflow-auto flex-1 bg-slate-100 flex items-center justify-center">
              <img
                src={lightboxImage.url}
                alt={lightboxImage.title}
                referrerPolicy="no-referrer"
                className="max-w-full max-h-[75vh] object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
      {/* Live Camera Capture Modal (Desktop Webcam & Mobile Camera) */}
      <CameraCaptureModal
        open={showCameraModal && Boolean(activeSheetScope)}
        title={activeSheetMeta?.title || 'Chụp ảnh bài làm'}
        onCapture={async (file) => {
          if (activeSheetScope) {
            await addPhotosToScope(activeSheetScope, [file]);
          }
        }}
        onFallbackFilePick={() => {
          cameraInputRef.current?.click();
        }}
        onClose={() => setShowCameraModal(false)}
      />
    </div>
  );
}
