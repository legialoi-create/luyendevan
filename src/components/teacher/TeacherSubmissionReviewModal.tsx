import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  FileText,
  History,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  GradeHistoryEntry,
  QuestionGrade,
  SubmissionDetail,
} from '../../types.ts';
import { QUESTION_DEFINITIONS } from '../../types.ts';
import { apiJson, downloadProtectedFile } from '../../lib/api.ts';
import { formatVnDateTime, formatVnScore } from '../../lib/draftDb.ts';
import {
  buildGeminiManualSubmissionPrompt,
  copyImageBlobToClipboard,
  copyTextToClipboard,
  downloadBlobFile,
  getSavedGeminiGemUrl,
  parseGeminiManualResultJson,
  stitchSubmissionPackageToComposite,
  type StitchedCompositeResult,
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
  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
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
  const [regrading, setRegrading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  // Method 2: Manual Google Gemini (Custom Gem) bridge state
  const [gemUrl] = useState(() => getSavedGeminiGemUrl());
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [stitchingImage, setStitchingImage] = useState(false);
  const [stitchedComposite, setStitchedComposite] = useState<StitchedCompositeResult | null>(null);
  const [bridgeFeedback, setBridgeFeedback] = useState<{
    tone: 'success' | 'warning' | 'info';
    text: string;
  } | null>(null);
  const [showGeminiImportBox, setShowGeminiImportBox] = useState(false);
  const [geminiPasteText, setGeminiPasteText] = useState('');
  const [geminiParseError, setGeminiParseError] = useState<string | null>(null);

  const loadDetail = async () => {
    setLoading(true);
    setError(null);
    setStitchedComposite(null);
    setBridgeFeedback(null);
    try {
      const res = await apiJson<{ submission: SubmissionDetail; history: GradeHistoryEntry[] }>(
        `/api/teacher/submissions/${encodeURIComponent(submissionId)}`,
        {},
        token
      );
      setDetail(res.submission);
      setHistory(res.history);
      setPrivateNote(res.submission.teacherPrivateNote || '');
      setAdjustmentReason(res.submission.adjustmentReason || '');

      const sourceGrading = res.submission.teacherAdjustedResult || res.submission.aiResult;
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

  const imageAttachmentCount = useMemo(
    () => (detail?.images || []).filter((i) => i.mimeType.startsWith('image/') && Boolean(i.url)).length,
    [detail]
  );

  // Live auto-recalculated section & total scores (Section L3 + Section I rounding)
  const calculatedScores = useMemo(() => {
    const reading = Math.min(
      4.0,
      Math.round(
        editableQuestions
          .filter((q) => q.questionId.startsWith('reading_'))
          .reduce((acc, q) => acc + (Number(q.score) || 0), 0) * 100
      ) / 100
    );
    const paragraph = Math.min(
      2.0,
      Number(editableQuestions.find((q) => q.questionId === 'writing_paragraph')?.score) || 0
    );
    const essay = Math.min(
      4.0,
      Number(editableQuestions.find((q) => q.questionId === 'writing_essay')?.score) || 0
    );
    const rawTotal = Math.round((reading + paragraph + essay) * 100) / 100;
    const total = Math.min(10, Math.round(rawTotal * 4) / 4);
    return { reading, paragraph, essay, rawTotal, total };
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
      await apiJson(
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
          }),
        },
        token
      );
      setSaveMessage('Đã lưu và xác nhận điểm chính thức vào sổ điểm lớp.');
      await loadDetail();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi xác nhận điểm.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRegrade() {
    setRegrading(true);
    setError(null);
    setSaveMessage(null);
    try {
      const res = await apiJson<{
        ok?: boolean;
        outcome?: 'graded' | 'congested';
        message?: string;
        aiTotal?: number | null;
      }>(
        `/api/teacher/submissions/${encodeURIComponent(submissionId)}/regrade`,
        { method: 'POST' },
        token
      );
      if (res.outcome === 'congested') {
        setError(
          res.message ||
            'AI gemini-4-hydrogen vẫn đang nghẽn tạm thời. Bài vẫn được giữ trong danh sách chờ tự chấm lại sau 60 phút.'
        );
      } else {
        setSaveMessage(
          res.aiTotal !== null && res.aiTotal !== undefined
            ? `Đã chấm lại xong bằng AI gemini-4-hydrogen (tổng điểm AI đề xuất: ${formatVnScore(res.aiTotal)}).`
            : 'Đã chấm lại xong bằng AI gemini-4-hydrogen.'
        );
      }
      await loadDetail();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Lỗi yêu cầu AI chấm lại.');
    } finally {
      setRegrading(false);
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

  async function handleCopyTextOnlyFallback() {
    if (!detail) return;
    setBridgeFeedback(null);
    try {
      const prompt = buildGeminiManualSubmissionPrompt(detail);
      await copyTextToClipboard(prompt);
      setCopiedPrompt(true);
      setBridgeFeedback({
        tone: 'success',
        text: 'Đã chép phần chữ (Đề + Đáp án + Bài gõ sẵn) vào khay nhớ tạm.',
      });
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch (err) {
      setBridgeFeedback({
        tone: 'warning',
        text: err instanceof Error ? err.message : 'Không thể sao chép nội dung chữ.',
      });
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
        setBridgeFeedback({
          tone: 'success',
          text:
            result.pageCount > 0
              ? `Đã ghép Đề + Đáp án + Bài gõ + ${result.pageCount} trang ảnh thành 1 ảnh duy nhất và chép sẵn vào khay nhớ tạm. Cô/thầy chỉ cần bấm Ctrl+V vào khung chat Google Gemini.`
              : 'Đã ghép Đề + Đáp án + Bài gõ thành 1 ảnh duy nhất và chép sẵn vào khay nhớ tạm. Cô/thầy chỉ cần bấm Ctrl+V vào khung chat Google Gemini.',
        });
      } catch {
        const safeStudent = detail.studentName.replace(/\s+/g, '_');
        downloadBlobFile(result.blob, `${detail.className}_${safeStudent}_tron_bo_bai_lam.png`);
        setBridgeFeedback({
          tone: 'warning',
          text: 'Trình duyệt/điện thoại không cho chép ảnh trực tiếp nên hệ thống đã tự tải tệp ảnh trọn bộ xuống máy. Cô/thầy chọn hoặc kéo ảnh vừa tải vào Google Gemini.',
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

  async function handleDownloadStitchedImage() {
    if (!detail) return;
    setStitchingImage(true);
    try {
      const result =
        stitchedComposite || (await stitchSubmissionPackageToComposite(detail, token));
      setStitchedComposite(result);
      const safeStudent = detail.studentName.replace(/\s+/g, '_');
      downloadBlobFile(result.blob, `${detail.className}_${safeStudent}_tron_bo_bai_lam.png`);
    } catch (err) {
      setBridgeFeedback({
        tone: 'warning',
        text: err instanceof Error ? err.message : 'Không thể tải ảnh ghép trọn bộ.',
      });
    } finally {
      setStitchingImage(false);
    }
  }

  function handleApplyGeminiJson() {
    setGeminiParseError(null);
    setSaveMessage(null);
    try {
      const parsed = parseGeminiManualResultJson(geminiPasteText);
      setEditableQuestions(parsed.questions);
      setSummaryStrengths(parsed.summary.strengths);
      setSummaryMistakes(parsed.summary.mistakes);
      setSummarySuggestions(parsed.summary.studySuggestions);
      setSummaryEncouragement(parsed.summary.encouragement);
      if (!adjustmentReason.trim()) {
        setAdjustmentReason('Chấm qua Google Gemini (Phương án 2)');
      }
      setSaveMessage(
        `Đã tự động điền điểm từ Google Gemini (Tổng sau làm tròn 0,25: ${formatVnScore(parsed.scores.total)}/10,0). Cô/thầy có thể chỉnh sửa lại từng câu rồi bấm "XÁC NHẬN ĐIỂM CHÍNH THỨC".`
      );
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
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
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
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={regrading}
              onClick={() => void handleRegrade()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${regrading ? 'animate-spin' : ''}`} />
              Chấm lại AI
            </button>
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
                      ['images', `Bài làm gốc (${detail.images.length})`],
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

              {/* Method 2: Manual Google Gemini (Custom Gem) 1-Click Export Bar */}
              <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <Sparkles className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                    <span>Phương án 2 · Chấm qua Google Gemini (1 lần chép)</span>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {detail.status === 'confirmed'
                      ? 'Bài đã chốt (ảnh tạm đã tự xóa)'
                      : imageAttachmentCount > 0
                        ? `Đề + Đáp án + ${imageAttachmentCount} ảnh bài làm`
                        : 'Đề + Đáp án + Bài gõ sẵn'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={stitchingImage}
                    onClick={() => void handleCopyAllAsSingleImage()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    {stitchingImage ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ImageIcon className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {stitchingImage
                        ? 'Đang ghép trọn bộ...'
                        : '1. Chép trọn bộ (1 ảnh: Đề + Đáp án + Bài)'}
                    </span>
                  </button>

                  <a
                    href={gemUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold whitespace-nowrap"
                  >
                    <span>2. Mở Google Gemini</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>

                  <button
                    type="button"
                    disabled={stitchingImage}
                    onClick={() => void handleDownloadStitchedImage()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold whitespace-nowrap disabled:opacity-50 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Tải ảnh ghép</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyTextOnlyFallback()}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold whitespace-nowrap cursor-pointer"
                  >
                    {copiedPrompt ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                    )}
                    <span>{copiedPrompt ? 'Đã chép chữ' : 'Chép chữ riêng'}</span>
                  </button>
                </div>

                {bridgeFeedback && (
                  <p
                    className={`text-xs leading-relaxed px-2.5 py-1.5 rounded-lg border ${
                      bridgeFeedback.tone === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-amber-50 border-amber-200 text-amber-900'
                    }`}
                  >
                    {bridgeFeedback.text}
                  </p>
                )}
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-4">
                {detail.ocrResult?.needsTeacherImageCheck && (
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
                )}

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
                            void downloadProtectedFile(item.url, token, fallbackName).catch((err) =>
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
                    {formatVnScore(calculatedScores.reading)}/4,0
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-600">Viết đoạn</p>
                  <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                    {formatVnScore(calculatedScores.paragraph)}/2,0
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-600">Viết bài</p>
                  <p className="text-base font-bold font-mono tabular-nums text-slate-900">
                    {formatVnScore(calculatedScores.essay)}/4,0
                  </p>
                </div>
                <div>
                  <p className="text-xs text-blue-800 font-semibold">Tổng (0,25)</p>
                  <p className="text-lg font-bold font-mono tabular-nums text-blue-900">
                    {formatVnScore(calculatedScores.total)}/10,0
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

                {editableQuestions.map((q) => (
                  <div
                    key={q.questionId}
                    className="border border-slate-200 rounded-xl p-4 space-y-3"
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
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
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
                ))}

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
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 focus:outline-none focus:ring-1 focus:ring-blue-600"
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
              <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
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
        )}
      </div>
    </div>
  );
}
