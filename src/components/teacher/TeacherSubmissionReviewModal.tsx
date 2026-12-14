import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileText,
  History,
  Loader2,
  RefreshCw,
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

  const loadDetail = async () => {
    setLoading(true);
    setError(null);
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
              <div className="px-4 py-2.5 border-b border-slate-200 bg-white flex items-center gap-1.5">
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
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      leftTab === key
                        ? 'bg-blue-700 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                ))}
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
