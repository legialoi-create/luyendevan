import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FastForward,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import { formatVnScore } from '../../lib/draftDb.ts';

export type QueueItemState =
  | 'queued'
  | 'preparing_pdf'
  | 'grading'
  | 'saving'
  | 'done'
  | 'skipped'
  | 'error';

export interface BatchQueueItem {
  id: string;
  studentName: string;
  className: string;
  examTitle: string;
  state: QueueItemState;
  scoreTotal?: number | null;
  maxTotal?: number | null;
  hasAlert?: boolean;
  note?: string;
}

export interface BulkConfirmCandidate {
  id: string;
  studentName: string;
  className: string;
  examTitle: string;
  aiScoreTotal: number;
  hasAiAlert: boolean;
  alertLabel?: string | null;
}

interface BatchQueuePanelProps {
  items: BatchQueueItem[];
  running: boolean;
  paused: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onTogglePause: () => void;
  onSkipCurrent: () => void;
  onStop: () => void;
  onRetryFailed: () => void;
  onOpenSubmission: (id: string) => void;
  onClose: () => void;
}

const STATE_LABEL: Record<QueueItemState, string> = {
  queued: 'Chờ lượt',
  preparing_pdf: 'Đang tạo PDF...',
  grading: 'Đang chờ Gemini...',
  saving: 'Đang lưu nháp điểm...',
  done: 'Đã lưu điểm tạm',
  skipped: 'Đã bỏ qua',
  error: 'Lỗi',
};

export function BatchQueuePanel({
  items,
  running,
  paused,
  expanded,
  onToggleExpand,
  onTogglePause,
  onSkipCurrent,
  onStop,
  onRetryFailed,
  onOpenSubmission,
  onClose,
}: BatchQueuePanelProps) {
  if (items.length === 0) return null;

  const doneCount = items.filter((i) => i.state === 'done').length;
  const errCount = items.filter((i) => i.state === 'error').length;
  const skippedCount = items.filter((i) => i.state === 'skipped').length;
  const processedCount = doneCount + errCount + skippedCount;
  const progressPct = Math.round((processedCount / Math.max(1, items.length)) * 100);
  const current = items.find(
    (i) => i.state === 'preparing_pdf' || i.state === 'grading' || i.state === 'saving'
  );

  return (
    <div className="bg-white border-2 border-indigo-300 rounded-2xl shadow-sm overflow-hidden">
      <div className="px-4 py-3 bg-indigo-50/90 border-b border-indigo-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-indigo-950">
            {running && !paused ? (
              <Loader2 className="w-4 h-4 animate-spin text-indigo-700 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            )}
            <span>
              Hàng đợi AI chấm lần lượt: {processedCount}/{items.length} bài
              {paused ? ' (Đang tạm dừng)' : ''}
            </span>
            <span className="text-xs font-semibold text-emerald-800 bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded-md tabular-nums">
              Xong: {doneCount}
            </span>
            {errCount > 0 && (
              <span className="text-xs font-semibold text-red-800 bg-red-100 border border-red-200 px-2 py-0.5 rounded-md tabular-nums">
                Lỗi: {errCount}
              </span>
            )}
            {skippedCount > 0 && (
              <span className="text-xs font-semibold text-amber-900 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-md tabular-nums">
                Bỏ qua: {skippedCount}
              </span>
            )}
          </div>
          <p className="text-xs text-indigo-900 truncate">
            {current
              ? `Đang xử lý: ${current.studentName} (${current.className}) — ${STATE_LABEL[current.state]}`
              : running && paused
                ? 'Đã tạm dừng sau bài hiện tại. Bấm "Tiếp tục" để chấm các bài còn lại.'
                : 'Đã hoàn tất hàng đợi. Cô/thầy có thể mở từng bài kiểm tra lại hoặc bấm "Xác nhận đồng loạt".'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {running && (
            <>
              <button
                type="button"
                onClick={onTogglePause}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white hover:bg-indigo-100 border border-indigo-300 text-indigo-900 text-xs font-bold cursor-pointer"
              >
                {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span>{paused ? 'Tiếp tục' : 'Tạm dừng'}</span>
              </button>
              <button
                type="button"
                onClick={onSkipCurrent}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold cursor-pointer"
              >
                <FastForward className="w-3.5 h-3.5" />
                <span>Bỏ qua bài này</span>
              </button>
              <button
                type="button"
                onClick={onStop}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Dừng</span>
              </button>
            </>
          )}
          {!running && errCount > 0 && (
            <button
              type="button"
              onClick={onRetryFailed}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Chấm lại {errCount} bài lỗi</span>
            </button>
          )}
          <button
            type="button"
            onClick={onToggleExpand}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 text-xs font-semibold cursor-pointer"
          >
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{expanded ? 'Thu gọn' : 'Chi tiết'}</span>
          </button>
          {!running && (
            <button
              type="button"
              aria-label="Đóng bảng hàng đợi"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-indigo-100 text-indigo-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <div className="h-1.5 bg-indigo-100 w-full">
        <div
          className="h-full bg-indigo-600 transition-all duration-300"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {expanded && (
        <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 text-xs">
          {items.map((item, idx) => (
            <div
              key={item.id}
              className={`px-4 py-2 flex flex-wrap items-center justify-between gap-2 ${
                item.state === 'error'
                  ? 'bg-red-50/60'
                  : item.state === 'done'
                    ? 'bg-emerald-50/40'
                    : item.state === 'grading' || item.state === 'preparing_pdf' || item.state === 'saving'
                      ? 'bg-indigo-50/60'
                      : ''
              }`}
            >
              <div className="min-w-0">
                <span className="font-mono text-slate-400 mr-2 tabular-nums">{idx + 1}.</span>
                <span className="font-bold text-slate-900">{item.studentName}</span>
                <span className="text-slate-500"> · {item.className} · {item.examTitle}</span>
                {item.note && (
                  <p className="text-[11px] text-slate-600 mt-0.5 ml-5">{item.note}</p>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {item.scoreTotal !== null && item.scoreTotal !== undefined && (
                  <span className="font-mono font-bold text-blue-900 tabular-nums">
                    AI: {formatVnScore(item.scoreTotal)}
                    {item.maxTotal ? `/${formatVnScore(item.maxTotal)}` : ''}
                  </span>
                )}
                {item.hasAlert && (
                  <span className="px-1.5 py-0.5 rounded bg-red-100 border border-red-300 text-red-800 font-bold text-[10px]">
                    Cảnh báo
                  </span>
                )}
                <span
                  className={`px-2 py-0.5 rounded-md font-bold ${
                    item.state === 'done'
                      ? 'bg-emerald-100 text-emerald-800'
                      : item.state === 'error'
                        ? 'bg-red-100 text-red-800'
                        : item.state === 'skipped'
                          ? 'bg-amber-100 text-amber-900'
                          : item.state === 'queued'
                            ? 'bg-slate-100 text-slate-600'
                            : 'bg-indigo-100 text-indigo-800'
                  }`}
                >
                  {STATE_LABEL[item.state]}
                </span>
                <button
                  type="button"
                  onClick={() => onOpenSubmission(item.id)}
                  className="text-blue-700 hover:underline font-semibold cursor-pointer"
                >
                  Mở
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface BulkConfirmModalProps {
  open: boolean;
  candidates: BulkConfirmCandidate[];
  selectedIds: Set<string>;
  confirming: boolean;
  progress: { done: number; total: number } | null;
  onToggleId: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onExecute: () => void;
  onClose: () => void;
}

export function BulkConfirmModal({
  open,
  candidates,
  selectedIds,
  confirming,
  progress,
  onToggleId,
  onToggleAll,
  onExecute,
  onClose,
}: BulkConfirmModalProps) {
  if (!open) return null;

  const alertCount = candidates.filter((c) => c.hasAiAlert).length;
  const allChecked = candidates.length > 0 && selectedIds.size === candidates.length;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-slate-900">
              Xác nhận đồng loạt điểm chính thức
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Chốt điểm từ kết quả AI đã lưu nháp sang bảng điểm chính thức trên cả Google Drive và Firebase. Học sinh sẽ xem được ngay đầy đủ điểm và nhận xét.
            </p>
          </div>
          <button
            type="button"
            disabled={confirming}
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3 flex-1">
          {alertCount > 0 && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>
                Có <strong>{alertCount} bài đang có cảnh báo nghi vấn AI / vi phạm</strong> đã được{' '}
                <strong>tự động bỏ chọn sẵn</strong> để cô/thầy mở kiểm tra riêng trước khi chốt điểm.
              </span>
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
              <input
                type="checkbox"
                checked={allChecked}
                disabled={confirming || candidates.length === 0}
                onChange={(e) => onToggleAll(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300"
              />
              <span>Chọn tất cả ({candidates.length} bài có điểm AI tạm)</span>
            </label>
            <span className="font-bold text-emerald-800 tabular-nums">
              Đã chọn: {selectedIds.size} bài
            </span>
          </div>

          <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 max-h-72 overflow-y-auto">
            {candidates.map((c) => {
              const checked = selectedIds.has(c.id);
              return (
                <label
                  key={c.id}
                  className={`px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs cursor-pointer ${
                    c.hasAiAlert ? 'bg-red-50/50 hover:bg-red-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={confirming}
                      onChange={() => onToggleId(c.id)}
                      className="w-4 h-4 rounded border-slate-300 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="font-bold text-slate-900 truncate">
                        {c.studentName} · Lớp {c.className}
                      </p>
                      <p className="text-slate-500 truncate">{c.examTitle}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {c.hasAiAlert && (
                      <span className="px-1.5 py-0.5 rounded bg-red-100 border border-red-300 text-red-800 font-bold text-[10px]">
                        {c.alertLabel || 'Cảnh báo'}
                      </span>
                    )}
                    <span className="font-mono font-bold text-blue-900 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded tabular-nums">
                      {formatVnScore(c.aiScoreTotal)}
                    </span>
                  </div>
                </label>
              );
            })}
          </div>

          {progress && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>
                Đang xác nhận điểm chính thức... ({progress.done}/{progress.total} bài)
              </span>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            disabled={confirming}
            onClick={onClose}
            className="min-h-[40px] px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-sm font-semibold hover:bg-slate-100 cursor-pointer"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={confirming || selectedIds.size === 0}
            onClick={onExecute}
            className="min-h-[40px] inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold disabled:opacity-50 cursor-pointer"
          >
            {confirming ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Đang xác nhận...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>Xác nhận {selectedIds.size} bài đã chọn</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
