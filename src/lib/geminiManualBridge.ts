import {
  QUESTION_DEFINITIONS,
  type CriterionGrade,
  type GradingResult,
  type QuestionGrade,
  type QuestionId,
  type SubmissionDetail,
  type SubmissionImageMeta,
} from '../types.ts';

const GEMINI_GEM_URL_STORAGE_KEY = 'nguvan_gemini_gem_url_v1';
export const DEFAULT_GEMINI_GEM_URL = 'https://gemini.google.com/app';

export const GEMINI_CUSTOM_GEM_SKILL = `Bạn là giáo viên Ngữ văn THCS giàu kinh nghiệm, chấm bài theo Chương trình GDPT 2018 và tuyệt đối bám sát Đề bài + Hướng dẫn chấm (Biểu điểm) do giáo viên cung cấp trong từng lượt chat (có thể nằm trong ảnh ghép trọn bộ hoặc văn bản).

NHIỆM VỤ KHI NHẬN ẢNH GHÉP TRỌN BỘ HOẶC VĂN BẢN BÀI LÀM:
1. Đọc kỹ phần Thông tin học sinh, Đề bài, Hướng dẫn chấm (Biểu điểm), Phần chữ học sinh gõ sẵn (nếu có) và toàn bộ các trang ảnh bài viết tay từ trên xuống dưới.
2. Đọc chữ viết tay trung thực. Chỗ nào chữ mờ, gạch xóa, mất nét hoặc không đọc chắc chắn thì ghi rõ [KHÔNG ĐỌC RÕ], tuyệt đối KHÔNG suy diễn hay tự viết thêm ý học sinh không viết.
3. Chấm điểm công bằng, chuẩn xác theo đúng 6 câu của đề Ngữ văn THCS (thang 10,0):
   - reading_1 (Đọc hiểu Câu 1): tối đa 0.5 điểm
   - reading_2 (Đọc hiểu Câu 2): tối đa 1.0 điểm
   - reading_3 (Đọc hiểu Câu 3): tối đa 1.0 điểm
   - reading_4 (Đọc hiểu Câu 4): tối đa 1.5 điểm
   - writing_paragraph (Viết đoạn văn ~150 chữ): tối đa 2.0 điểm
   - writing_essay (Viết bài văn ~500 chữ): tối đa 4.0 điểm
4. Tổng điểm làm tròn đến 0.25 gần nhất (ví dụ: 6.15 -> 6.25; 6.375 -> 6.5; 7.1 -> 7.0).
5. Nhận xét ngắn gọn, súc tích, chỉ rõ dẫn chứng trong bài làm, điểm làm tốt, lỗi cần sửa và gợi ý cải thiện cụ thể cho học sinh.

ĐỊNH DẠNG ĐẦU RA BẮT BUỘC:
- Phần đầu: Tóm tắt ngắn gọn kết quả đọc chữ tay (nếu có chỗ mờ) và bảng điểm tóm tắt để giáo viên rà nhanh.
- Phần cuối: LUÔN kết thúc bằng DUY NHẤT một khối \`\`\`json ... \`\`\` hợp lệ (số thập phân dùng dấu chấm, không dùng dấu phẩy trong JSON) theo đúng cấu trúc sau để hệ thống tự động điền vào sổ điểm:

\`\`\`json
{
  "ocr": {
    "status": "ok",
    "warnings": [],
    "needsTeacherImageCheck": false
  },
  "scores": {
    "reading": 0.0,
    "paragraph": 0.0,
    "essay": 0.0,
    "rawTotal": 0.0,
    "total": 0.0
  },
  "questions": [
    {
      "questionId": "reading_1",
      "label": "Câu 1",
      "maxScore": 0.5,
      "score": 0.0,
      "criteria": [
        { "name": "Nội dung theo đáp án", "maxScore": 0.5, "score": 0.0, "evidence": "", "comment": "" }
      ],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "reading_2",
      "label": "Câu 2",
      "maxScore": 1.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "reading_3",
      "label": "Câu 3",
      "maxScore": 1.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "reading_4",
      "label": "Câu 4",
      "maxScore": 1.5,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "writing_paragraph",
      "label": "Câu 1: Viết đoạn văn (khoảng 150 chữ)",
      "maxScore": 2.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "writing_essay",
      "label": "Câu 2: Viết bài văn (khoảng 500 chữ)",
      "maxScore": 4.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    }
  ],
  "summary": {
    "strengths": "",
    "mistakes": "",
    "studySuggestions": "",
    "encouragement": ""
  }
}
\`\`\``;

export function sanitizeGeminiGemUrl(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return DEFAULT_GEMINI_GEM_URL;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'gemini.google.com' || parsed.hostname === 'aistudio.google.com')
    ) {
      return parsed.toString();
    }
  } catch {
    // Ignore malformed URL
  }
  return DEFAULT_GEMINI_GEM_URL;
}

export function getSavedGeminiGemUrl(): string {
  if (typeof window === 'undefined') return DEFAULT_GEMINI_GEM_URL;
  try {
    return sanitizeGeminiGemUrl(window.localStorage.getItem(GEMINI_GEM_URL_STORAGE_KEY));
  } catch {
    return DEFAULT_GEMINI_GEM_URL;
  }
}

export function saveGeminiGemUrl(url: string): string {
  const safeUrl = sanitizeGeminiGemUrl(url);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(GEMINI_GEM_URL_STORAGE_KEY, safeUrl);
    } catch {
      // Ignore storage quota errors
    }
  }
  return safeUrl;
}

export function buildGeminiManualSubmissionPrompt(detail: SubmissionDetail): string {
  const scopeLabelMap = new Map<string, string>(
    QUESTION_DEFINITIONS.map((q) => [q.id, q.shortLabel])
  );
  scopeLabelMap.set('full_submission', 'Trọn bài');

  const typedLines = QUESTION_DEFINITIONS.map((def) => {
    const typed = (detail.typedAnswers?.[def.id] || '').trim();
    return `- ${def.label} (tối đa ${def.defaultMaxScore}đ): ${typed || '(Không gõ trực tiếp — xem ảnh viết tay bên dưới)'}`;
  }).join('\n');

  const imageList = (detail.images || [])
    .filter((i) => i.mimeType.startsWith('image/'))
    .map(
      (img, idx) =>
        `Trang ${idx + 1}: ${scopeLabelMap.get(img.questionId) || img.questionId} (tờ ${img.pageOrder})`
    );

  const parts: string[] = [
    'Chấm bài Ngữ văn THCS theo ĐÚNG Đề bài, Hướng dẫn chấm (Biểu điểm) và xuất khối ```json ... ``` ở cuối câu trả lời.',
    '',
    '=== 1. THÔNG TIN HỌC SINH ===',
    `Học sinh: ${detail.studentName} | Lớp: ${detail.className} | Đề: ${detail.examTitle}`,
    '',
    '=== 2. ĐỀ BÀI CHÍNH THỨC ===',
    (detail.examFullText || detail.examTitle || '').trim(),
    '',
    '=== 3. HƯỚNG DẪN CHẤM / BIỂU ĐIỂM CHÍNH THỨC ===',
    (
      detail.rubricText ||
      '(Chưa có văn bản biểu điểm riêng — chấm chuẩn theo thang 4,0 Đọc hiểu + 2,0 Viết đoạn + 4,0 Viết bài)'
    ).trim(),
    '',
    '=== 4. BÀI LÀM HỌC SINH GÕ TRỰC TIẾP ===',
    typedLines,
  ];

  if (imageList.length > 0) {
    parts.push(
      '',
      `=== 5. ẢNH CHỮ VIẾT TAY (${imageList.length} trang ghép nối tiếp ngay bên dưới) ===`,
      imageList.join(' | ')
    );
  }

  parts.push(
    '',
    '=== 6. YÊU CẦU ĐẦU RA JSON BẮT BUỘC ===',
    'Kết thúc câu trả lời bằng 1 khối ```json ... ``` hợp lệ gồm: ocr (status, warnings, needsTeacherImageCheck), scores (reading, paragraph, essay, rawTotal, total làm tròn 0.25), questions (đủ 6 mã: reading_1, reading_2, reading_3, reading_4, writing_paragraph, writing_essay; mỗi câu gồm score, maxScore, criteria, strengths, improvements, suggestion) và summary (strengths, mistakes, studySuggestions, encouragement).'
  );

  return parts.join('\n');
}

export async function copyTextToClipboard(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  if (typeof document === 'undefined') {
    throw new Error('Trình duyệt không hỗ trợ sao chép.');
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.left = '-9999px';
  document.body.appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(ta);
  if (!ok) {
    throw new Error('Không thể sao chép vào khay nhớ tạm.');
  }
}

export interface StitchedCompositeResult {
  blob: Blob;
  dataUrl: string;
  pageCount: number;
  width: number;
  height: number;
}

function getOrderedImageAttachments(images: SubmissionImageMeta[]): SubmissionImageMeta[] {
  const scopeRank = new Map<string, number>([
    ['full_submission', 0],
    ...QUESTION_DEFINITIONS.map((q, idx) => [q.id, idx + 1] as const),
  ]);
  return images
    .filter((img) => img.mimeType.startsWith('image/') && Boolean(img.url))
    .slice()
    .sort((a, b) => {
      const ra = scopeRank.get(a.questionId) ?? 99;
      const rb = scopeRank.get(b.questionId) ?? 99;
      if (ra !== rb) return ra - rb;
      return (a.pageOrder || 1) - (b.pageOrder || 1);
    });
}

async function loadImageElement(src: string, token: string): Promise<{
  img: HTMLImageElement;
  cleanup: () => void;
}> {
  let finalSrc = src;
  let objectUrl: string | null = null;

  if (!src.startsWith('data:') && !src.startsWith('blob:')) {
    const res = await fetch(src, token ? { headers: { Authorization: `Bearer ${token}` } } : undefined);
    if (!res.ok) {
      throw new Error('Không thể tải ảnh gốc để ghép.');
    }
    const blob = await res.blob();
    objectUrl = URL.createObjectURL(blob);
    finalSrc = objectUrl;
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể giải mã một trang ảnh bài làm.'));
      el.src = finalSrc;
    });
    return {
      img,
      cleanup: () => {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

interface RenderTextSection {
  title: string;
  body: string;
}

function buildTextSectionsForComposite(detail: SubmissionDetail): RenderTextSection[] {
  const typedText = QUESTION_DEFINITIONS.map((def) => {
    const typed = (detail.typedAnswers?.[def.id] || '').trim();
    return `• ${def.label} (tối đa ${def.defaultMaxScore}đ): ${typed || '(Không gõ trực tiếp — xem ảnh viết tay bên dưới)'}`;
  }).join('\n');

  return [
    {
      title: `HỒ SƠ BÀI LÀM · ${detail.studentName.toUpperCase()} · LỚP ${detail.className}`,
      body: `Đề: ${detail.examTitle}\nYêu cầu Gemini: Đọc kỹ Đề bài, Hướng dẫn chấm, Bài gõ trực tiếp và toàn bộ các trang ảnh viết tay nối tiếp bên dưới. Chấm chuẩn 6 câu (reading_1..4, writing_paragraph, writing_essay) theo biểu điểm, không suy diễn khi chữ mờ [KHÔNG ĐỌC RÕ]. Kết thúc bằng DUY NHẤT 1 khối \`\`\`json ... \`\`\` hợp lệ (scores, questions, summary, ocr).`,
    },
    {
      title: '1. ĐỀ BÀI CHÍNH THỨC',
      body: (detail.examFullText || detail.examTitle || '').trim(),
    },
    {
      title: '2. HƯỚNG DẪN CHẤM / BIỂU ĐIỂM CHÍNH THỨC',
      body: (
        detail.rubricText ||
        '(Chưa có văn bản biểu điểm riêng — chấm theo thang 4,0 Đọc hiểu + 2,0 Viết đoạn + 4,0 Viết bài)'
      ).trim(),
    },
    {
      title: '3. PHẦN HỌC SINH GÕ TRỰC TIẾP',
      body: typedText,
    },
  ];
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const lines: string[] = [];
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');

  for (const para of paragraphs) {
    const trimmedRight = para.replace(/\s+$/, '');
    if (!trimmedRight) {
      lines.push('');
      continue;
    }

    const words = trimmedRight.split(/\s+/);
    let current = '';

    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
        continue;
      }

      if (current) {
        lines.push(current);
        current = '';
      }

      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        // Hard-wrap extraordinarily long unbroken tokens (URLs/dashes)
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      }
    }

    if (current) {
      lines.push(current);
    }
  }

  return lines;
}

/**
 * Stitches ALL content (Student Info + Full Exam + Official Rubric + Typed Answers + All Handwritten Photos)
 * into a SINGLE vertical PNG image so the teacher only needs 1 click to copy & paste into Google Gemini.
 */
export async function stitchSubmissionPackageToComposite(
  detail: SubmissionDetail,
  token: string
): Promise<StitchedCompositeResult> {
  if (typeof document === 'undefined') {
    throw new Error('Chức năng ghép trọn bộ chỉ hoạt động trên trình duyệt.');
  }

  const ordered = getOrderedImageAttachments(detail.images || []);
  const scopeTitleMap = new Map<string, string>(
    QUESTION_DEFINITIONS.map((q) => [q.id, q.shortLabel])
  );
  scopeTitleMap.set('full_submission', 'Trọn bài');

  const loadedPages: Array<{
    meta: SubmissionImageMeta;
    label: string;
    img: HTMLImageElement;
    cleanup: () => void;
  }> = [];

  try {
    for (let i = 0; i < ordered.length; i++) {
      const meta = ordered[i];
      const loaded = await loadImageElement(meta.url, token);
      const scopeName = scopeTitleMap.get(meta.questionId) || meta.questionId;
      loadedPages.push({
        meta,
        label: `4.${i + 1} · ẢNH BÀI LÀM (${i + 1}/${ordered.length}) · ${scopeName} (tờ ${meta.pageOrder || 1})`,
        img: loaded.img,
        cleanup: loaded.cleanup,
      });
    }

    const canvasWidth = 1080;
    const padX = 28;
    const textMaxWidth = canvasWidth - padX * 2;
    const sectionHeaderH = 42;
    const bodyFont = '18px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    const headerFont = 'bold 19px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
    const lineHeight = 26;
    const blockPadY = 16;
    const gapHeight = 14;

    // Measure text sections using an offscreen measurement canvas
    const measureCanvas = document.createElement('canvas');
    const measureCtx = measureCanvas.getContext('2d');
    if (!measureCtx) {
      throw new Error('Trình duyệt không khởi tạo được bộ dựng ảnh Canvas.');
    }
    measureCtx.font = bodyFont;

    const textSections = buildTextSectionsForComposite(detail).map((sec) => {
      const wrapped = wrapTextLines(measureCtx, sec.body, textMaxWidth);
      const bodyHeight = Math.max(lineHeight, wrapped.length * lineHeight) + blockPadY * 2;
      return {
        title: sec.title,
        lines: wrapped,
        totalHeight: sectionHeaderH + bodyHeight,
      };
    });

    const textBlocksTotalHeight =
      textSections.reduce((sum, s) => sum + s.totalHeight, 0) +
      textSections.length * gapHeight;

    // Compute photo heights, gracefully scaling photos if many pages risk exceeding browser max canvas height
    const maxCanvasHeight = 14500;
    const pageOverhead =
      loadedPages.length * sectionHeaderH + Math.max(0, loadedPages.length - 1) * gapHeight;
    const rawPhotoHeights = loadedPages.map((p) => {
      const natW = Math.max(1, p.img.naturalWidth || p.img.width || canvasWidth);
      const natH = Math.max(1, p.img.naturalHeight || p.img.height || canvasWidth);
      return Math.round((natH / natW) * canvasWidth);
    });
    const rawSumPhotos = rawPhotoHeights.reduce((a, b) => a + b, 0);
    const remainingBudgetForPhotos = Math.max(1800, maxCanvasHeight - textBlocksTotalHeight - pageOverhead);
    const photoScale =
      rawSumPhotos > remainingBudgetForPhotos
        ? Math.max(0.45, remainingBudgetForPhotos / Math.max(1, rawSumPhotos))
        : 1;

    const drawnPhotos = loadedPages.map((p, idx) => {
      const drawW = Math.max(520, Math.round(canvasWidth * photoScale));
      const drawH = Math.max(120, Math.round(rawPhotoHeights[idx] * photoScale));
      return { ...p, drawW, drawH };
    });

    const photosTotalHeight =
      drawnPhotos.length > 0
        ? drawnPhotos.reduce((sum, p) => sum + sectionHeaderH + p.drawH, 0) +
          Math.max(0, drawnPhotos.length - 1) * gapHeight
        : 0;

    const canvasHeight = textBlocksTotalHeight + photosTotalHeight + (drawnPhotos.length === 0 ? 0 : 8);

    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Trình duyệt không khởi tạo được bộ ghép ảnh Canvas.');
    }

    // Light slate canvas gutter
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    let y = 0;

    // Draw all text sections cleanly at top of the composite image
    for (let i = 0; i < textSections.length; i++) {
      const sec = textSections[i];

      // Section header strip
      ctx.fillStyle = i === 0 ? '#1E3A8A' : '#1E293B';
      ctx.fillRect(0, y, canvasWidth, sectionHeaderH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = headerFont;
      ctx.textBaseline = 'middle';
      ctx.fillText(sec.title, padX, y + sectionHeaderH / 2);
      y += sectionHeaderH;

      // Crisp white reading surface
      const bodyHeight = Math.max(lineHeight, sec.lines.length * lineHeight) + blockPadY * 2;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, y, canvasWidth, bodyHeight);

      ctx.fillStyle = '#0F172A';
      ctx.font = bodyFont;
      ctx.textBaseline = 'top';
      let lineY = y + blockPadY;
      for (const line of sec.lines) {
        if (line) {
          ctx.fillText(line, padX, lineY);
        }
        lineY += lineHeight;
      }
      y += bodyHeight + gapHeight;
    }

    // Draw all student handwriting pages sequentially below
    for (let i = 0; i < drawnPhotos.length; i++) {
      const page = drawnPhotos[i];

      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, y, canvasWidth, sectionHeaderH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = headerFont;
      ctx.textBaseline = 'middle';
      ctx.fillText(page.label, padX, y + sectionHeaderH / 2);
      y += sectionHeaderH;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, y, canvasWidth, page.drawH);
      const offsetX = Math.round((canvasWidth - page.drawW) / 2);
      ctx.drawImage(page.img, offsetX, y, page.drawW, page.drawH);
      y += page.drawH;

      if (i < drawnPhotos.length - 1) {
        y += gapHeight;
      }
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) {
      throw new Error('Không thể xuất ảnh ghép trọn bộ PNG.');
    }
    const dataUrl = canvas.toDataURL('image/png');

    return {
      blob,
      dataUrl,
      pageCount: drawnPhotos.length,
      width: canvasWidth,
      height: canvasHeight,
    };
  } finally {
    for (const p of loadedPages) {
      p.cleanup();
    }
  }
}

export async function copyImageBlobToClipboard(blob: Blob): Promise<void> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard?.write ||
    typeof ClipboardItem === 'undefined'
  ) {
    throw new Error('Trình duyệt hiện tại không cho phép chép ảnh trực tiếp vào khay nhớ tạm.');
  }
  await navigator.clipboard.write([new ClipboardItem({ [blob.type || 'image/png']: blob })]);
}

export function downloadBlobFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function parseFlexibleScore(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const cleaned = val.trim().replace(',', '.').replace(/[^0-9.\-]/g, '');
    if (!cleaned) return null;
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function roundToTwo(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalizeQuestionId(rawId: unknown, idx: number): QuestionId | null {
  const s = String(rawId || '')
    .trim()
    .toLowerCase();
  if (
    s === 'reading_1' ||
    s === 'reading_2' ||
    s === 'reading_3' ||
    s === 'reading_4' ||
    s === 'writing_paragraph' ||
    s === 'writing_essay'
  ) {
    return s;
  }
  if (/^(cau[_\s-]?1|c1|đọc hiểu.*1|doc hieu.*1)$/.test(s)) return 'reading_1';
  if (/^(cau[_\s-]?2|c2|đọc hiểu.*2|doc hieu.*2)$/.test(s)) return 'reading_2';
  if (/^(cau[_\s-]?3|c3|đọc hiểu.*3|doc hieu.*3)$/.test(s)) return 'reading_3';
  if (/^(cau[_\s-]?4|c4|đọc hiểu.*4|doc hieu.*4)$/.test(s)) return 'reading_4';
  if (/(paragraph|doan[_\s-]?van|viết đoạn)/.test(s)) return 'writing_paragraph';
  if (/(essay|bai[_\s-]?van|viết bài)/.test(s)) return 'writing_essay';
  return QUESTION_DEFINITIONS[idx]?.id ?? null;
}

function extractCandidateJsonObjects(rawText: string): Record<string, unknown>[] {
  const candidates: string[] = [];

  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(rawText)) !== null) {
    if (match[1]?.trim()) {
      candidates.push(match[1].trim());
    }
  }
  candidates.reverse();

  const firstBrace = rawText.indexOf('{');
  const lastBrace = rawText.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(rawText.slice(firstBrace, lastBrace + 1).trim());
  }

  const parsedObjects: Record<string, unknown>[] = [];
  for (const snippet of candidates) {
    const attempts = [
      snippet,
      snippet.replace(/:\s*(\d+),(\d+)(\s*[,}\]])/g, ': $1.$2$3'),
    ];
    for (const textAttempt of attempts) {
      try {
        const obj = JSON.parse(textAttempt) as unknown;
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
          parsedObjects.push(obj as Record<string, unknown>);
          break;
        }
      } catch {
        // Continue trying next attempt
      }
    }
  }

  return parsedObjects;
}

export interface ParsedGeminiManualGrade {
  questions: QuestionGrade[];
  summary: GradingResult['summary'];
  scores: {
    reading: number;
    paragraph: number;
    essay: number;
    rawTotal: number;
    total: number;
  };
  ocrWarnings: string[];
}

export function parseGeminiManualResultJson(rawText: string): ParsedGeminiManualGrade {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Vui lòng dán kết quả từ Google Gemini vào ô bên trên trước khi áp dụng.');
  }

  const objects = extractCandidateJsonObjects(trimmed);
  const payload = objects.find(
    (obj) => Array.isArray(obj.questions) || (obj.scores && typeof obj.scores === 'object')
  );

  if (!payload) {
    throw new Error(
      'Không tìm thấy khối dữ liệu ```json ... ``` hợp lệ trong nội dung vừa dán. Hãy bảo Gemini xuất kèm khối JSON ở cuối câu trả lời.'
    );
  }

  const rawQuestions = Array.isArray(payload.questions) ? payload.questions : [];
  const questionById = new Map<QuestionId, Record<string, unknown>>();

  rawQuestions.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const rec = item as Record<string, unknown>;
    const qId = normalizeQuestionId(rec.questionId ?? rec.id ?? rec.label, idx);
    if (qId && !questionById.has(qId)) {
      questionById.set(qId, rec);
    }
  });

  if (questionById.size === 0) {
    throw new Error(
      'Khối JSON không chứa danh sách 6 câu hỏi (reading_1..4, writing_paragraph, writing_essay).'
    );
  }

  const questions: QuestionGrade[] = QUESTION_DEFINITIONS.map((def) => {
    const rawQ = questionById.get(def.id);
    const maxScore = def.defaultMaxScore;
    const rawScoreVal = rawQ ? parseFlexibleScore(rawQ.score) : null;
    const score =
      rawScoreVal !== null ? Math.max(0, Math.min(maxScore, roundToTwo(rawScoreVal))) : 0;

    const criteria: CriterionGrade[] = Array.isArray(rawQ?.criteria)
      ? (rawQ?.criteria as Array<Record<string, unknown>>)
          .filter((c) => c && typeof c === 'object')
          .slice(0, 8)
          .map((c) => {
            const cMax = Math.max(0, roundToTwo(parseFlexibleScore(c.maxScore) ?? maxScore));
            const cScore = Math.max(
              0,
              Math.min(cMax || maxScore, roundToTwo(parseFlexibleScore(c.score) ?? 0))
            );
            return {
              name: String(c.name || 'Tiêu chí').trim(),
              maxScore: cMax || maxScore,
              score: cScore,
              evidence: String(c.evidence || '').trim(),
              comment: String(c.comment || '').trim(),
            };
          })
      : [];

    return {
      questionId: def.id,
      label: def.label,
      maxScore,
      score,
      criteria,
      strengths: String(rawQ?.strengths || '').trim(),
      improvements: String(rawQ?.improvements || '').trim(),
      suggestion: String(rawQ?.suggestion || '').trim(),
    };
  });

  const reading = Math.min(
    4,
    roundToTwo(
      questions
        .filter((q) => q.questionId.startsWith('reading_'))
        .reduce((sum, q) => sum + q.score, 0)
    )
  );
  const paragraph = Math.min(
    2,
    roundToTwo(questions.find((q) => q.questionId === 'writing_paragraph')?.score ?? 0)
  );
  const essay = Math.min(
    4,
    roundToTwo(questions.find((q) => q.questionId === 'writing_essay')?.score ?? 0)
  );
  const rawTotal = roundToTwo(reading + paragraph + essay);
  const total = Math.min(10, Math.round(rawTotal * 4) / 4);

  const rawSummary =
    payload.summary && typeof payload.summary === 'object'
      ? (payload.summary as Record<string, unknown>)
      : {};

  const summary: GradingResult['summary'] = {
    strengths: String(rawSummary.strengths || '').trim(),
    mistakes: String(rawSummary.mistakes || '').trim(),
    studySuggestions: String(rawSummary.studySuggestions || '').trim(),
    encouragement: String(rawSummary.encouragement || '').trim(),
  };

  const rawOcr =
    payload.ocr && typeof payload.ocr === 'object'
      ? (payload.ocr as Record<string, unknown>)
      : {};
  const ocrWarnings = Array.isArray(rawOcr.warnings)
    ? rawOcr.warnings.map((w) => String(w || '').trim()).filter(Boolean)
    : [];

  return {
    questions,
    summary,
    scores: { reading, paragraph, essay, rawTotal, total },
    ocrWarnings,
  };
}
