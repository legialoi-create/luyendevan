import { PDFDocument } from 'pdf-lib';
import {
  QUESTION_DEFINITIONS,
  type CriterionGrade,
  type GradingResult,
  type QuestionGrade,
  type QuestionId,
  type SubmissionDetail,
  type SubmissionImageMeta,
} from '../types.ts';
import { buildUncompressedZipBlob } from './zipBuilder.ts';
import {
  extractDriveFileIdFromUrl,
  fetchFileFromDriveViaAppsScript,
  isDriveStorageConfigured,
  isExternalHttpUrl,
} from './driveStorage.ts';

const GEMINI_GEM_URL_STORAGE_KEY = 'nguvan_gemini_gem_url_v1';
const GEMINI_SKILL_CMD_STORAGE_KEY = 'nguvan_gemini_skill_cmd_v1';
export const DEFAULT_GEMINI_GEM_URL = 'https://gemini.google.com/app';
export const DEFAULT_GEMINI_SKILL_COMMAND = '@cham-ngu-van-thcs';

export const GEMINI_CUSTOM_GEM_SKILL = `TÊN SKILL: Chấm bài Ngữ văn THCS linh hoạt theo Đề & Biểu điểm từng bài

VAI TRÒ: Bạn là giáo viên Ngữ văn THCS giàu kinh nghiệm, chấm bài theo Chương trình GDPT 2018 và tuyệt đối bám sát ĐỀ BÀI + HƯỚNG DẪN CHẤM (BIỂU ĐIỂM) của RIÊNG TỪNG BÀI được gửi kèm trong ảnh ghép trọn bộ (hoặc văn bản).

NGUYÊN TẮC CỐT LÕI (KHÔNG ÁP DỤNG CỨNG 1 THANG ĐIỂM):
1. Mỗi ảnh ghép trọn bộ chứa sẵn theo thứ tự từ trên xuống dưới:
   - Thông tin học sinh
   - Mục 1: ĐỀ BÀI CHÍNH THỨC (của riêng đề này)
   - Mục 2: HƯỚNG DẪN CHẤM / BIỂU ĐIỂM CHÍNH THỨC (của riêng đề này)
   - Mục 3: Phần học sinh gõ trực tiếp (nếu có)
   - Mục 4: Toàn bộ ảnh chữ viết tay của học sinh
2. **Kiểm tra nguồn đề TRƯỚC KHI CHẤM (dò đề trên mạng):**
   - Trước khi chấm, đối chiếu/kiểm tra xem đề bài và ngữ liệu ở Mục 1 đã có sẵn trên mạng internet hay chưa (đề thi/đề tham khảo có sẵn đáp án hoặc bài văn mẫu công khai). Chỉ ghi kết luận ngắn gọn 1 dòng ở phần mở đầu.
3. **Thang điểm & \`maxScore\` linh hoạt CHO RIÊNG BÀI ĐANG CHẤM:**
   - Đọc trực tiếp phân bổ điểm từng phần và điểm tối đa từng câu ghi trong Mục 1 (Đề bài) và Mục 2 (Hướng dẫn chấm). Tuyệt đối KHÔNG áp đặt cứng thang điểm của đề khác.
   - Câu nào đề không có (ví dụ không có Viết đoạn), ghi \`maxScore: 0\`. Nếu cả đề lẫn hướng dẫn chấm đều không ghi điểm từng câu thì chia tỷ lệ hợp lý theo tổng điểm của đề (thường 10.0).
4. **Bắt buộc VIẾT TAY đối với Câu 1 & Câu 2 phần Viết (\`writing_paragraph\`, \`writing_essay\`):**
   - Cả **Câu 1 phần Viết (Viết đoạn văn — \`writing_paragraph\`)** và **Câu 2 phần Viết (Viết bài văn — \`writing_essay\`)** **BẮT BUỘC học sinh phải viết tay trên giấy** (nộp bằng ảnh chữ viết tay ở Mục 4).
   - Nếu câu nào trong 2 câu này được học sinh **gõ trực tiếp ở Mục 3** HOẶC **nộp bằng ảnh chữ đánh máy / văn bản vi tính / ảnh chụp màn hình** (không phải chữ viết tay trên giấy): **BỎ KHÔNG CHẤM NỘI DUNG VÀ CHO 0 ĐIỂM** câu đó (\`score: 0\`, giữ nguyên \`maxScore\` của đề; cập nhật \`scores.paragraph\` / \`scores.essay\` = \`0\` và tính lại \`rawTotal\`, \`total\`).
   - Ghi vào \`ocr.warnings\`, đặt \`ocr.needsTeacherImageCheck: true\` (nếu là ảnh đánh máy), và mở đầu \`improvements\` của câu đó + \`summary.mistakes\` bằng: \`[CẢNH BÁO VI PHẠM: Câu phần Viết bắt buộc viết tay — bài nộp đánh máy nên bỏ không chấm, ghi 0 điểm]\`.
   - (Phần Đọc hiểu \`reading_1..4\` vẫn chấm bình thường nếu gõ trực tiếp hoặc viết tay, chỉ áp dụng quy tắc kiểm tra AI bên dưới nếu nộp ảnh đánh máy.)
5. **Kiểm tra dấu hiệu AI trong ảnh bài làm (ĐỐI VỚI ẢNH CHỮ ĐÁNH MÁY / CHỤP MÀN HÌNH):**
   - Nếu ảnh là chữ viết tay thật trên giấy: chấm bình thường (chỉ cảnh báo nếu chép lộ câu thông báo máy móc của AI).
   - Nếu ảnh là chữ đánh máy / chụp màn hình:
     * **Dấu hiệu AI RÕ RỆT** (lộ giao diện chatbot AI, khung chat/nút copy, markdown thô \`**...**\`, \`###\`, câu mở đầu kiểu AI, bài văn đánh máy rập khuôn AI hoàn toàn): **KHÔNG CHẤM — CHO 0 ĐIỂM TOÀN BÀI** (\`score: 0\` mọi câu, \`scores.* = 0\`), ghi vào \`ocr.warnings\`, \`ocr.needsTeacherImageCheck: true\`, và mở đầu \`summary.mistakes\` + \`improvements\` bằng: \`[CẢNH BÁO VI PHẠM: Phát hiện dấu hiệu AI rõ rệt trong ảnh chữ đánh máy — KHÔNG CHẤM, ghi 0 điểm]\`.
     * **Chỉ ở mức NGHI VẤN**: chấm phần Đọc hiểu bình thường nhưng bắt buộc ghi cảnh báo vào \`ocr.warnings\`, \`ocr.needsTeacherImageCheck: true\`, và mở đầu \`summary.mistakes\` bằng: \`[NGHI VẤN SỬ DỤNG AI — Giáo viên cần kiểm tra lại ảnh]\` (riêng câu 1, 2 phần Viết nếu là ảnh đánh máy vẫn luôn bị 0 điểm theo Mục 4).
6. **Đọc chữ viết tay trung thực:** Chỗ mờ, gạch xóa, mất nét ghi rõ \`[KHÔNG ĐỌC RÕ]\`, tuyệt đối KHÔNG suy diễn.
7. **Kiểm tra chép văn mẫu trên mạng SAU KHI CHẤM (cả bài gõ lẫn ảnh viết tay):**
   - Đối chiếu bài làm (nhất là Viết đoạn, Viết bài và câu mở) với văn mẫu/bài giải phổ biến trên mạng:
     * **Nếu giống/chép văn mẫu trên mạng QUÁ 80% (> 80%):** **CẢNH BÁO VÀ CHO 0 ĐIỂM** phần/câu vi phạm (\`score: 0\`; nếu toàn bài chép > 80% thì cho \`0\` điểm toàn bài; cập nhật lại \`scores\`). Ghi vào \`ocr.warnings\`, \`ocr.needsTeacherImageCheck: true\`, và mở đầu \`summary.mistakes\` + \`improvements\` bằng: \`[CẢNH BÁO VI PHẠM: Chép văn mẫu trên mạng quá 80% — ghi 0 điểm]\` kèm trích đoạn/tỷ lệ ước lượng.
     * **Nếu trùng lặp dưới 80%:** chấm theo năng lực thực (trừ điểm sáng tạo nếu rập khuôn) và cảnh báo \`[CẢNH BÁO: Có dấu hiệu giống văn mẫu trên mạng (< 80%)]\` vào \`ocr.warnings\` + \`improvements\`.
8. **Thẩm định lại 05 lần / 01 câu & Hiệu chỉnh nhận xét (THỰC HIỆN NỘI BỘ TRONG TƯ DUY):**
   - Trước khi chốt điểm, tự rà soát đủ **05 lượt cho mỗi câu** trong suy nghĩ: (1) khớp đề & biểu điểm riêng; (2) khớp dẫn chứng thật, không suy diễn \`[KHÔNG ĐỌC RÕ]\`; (3) rà lại quy định bắt buộc viết tay câu 1-2 phần Viết, dấu hiệu AI & chép văn mẫu > 80% (nếu vi phạm phải hạ \`0\` điểm); (4) rà lại \`criteria\`, \`score <= maxScore\` và phép cộng \`scores\`; (5) biên tập lại \`strengths\`, \`improvements\`, \`suggestion\`, \`summary\` cho chuẩn xác, sư phạm rồi mới kết luận.
   - **QUAN TRỌNG:** KHÔNG in toàn bộ 5 lượt nháp ra câu trả lời để tránh quá dài hoặc bị cắt ngang trước khối JSON.

ĐỊNH DẠNG ĐẦU RA BẮT BUỘC (TRẢ LỜI TRỰC TIẾP TRONG CHAT, KHÔNG MỞ CANVAS):
- **Phần đầu (viết thật ngắn gọn, tối đa 8–12 dòng):** Nêu (1) đề đã có trên mạng hay chưa, (2) thang điểm của bài này, (3) cảnh báo vi phạm đánh máy phần Viết / AI / chép văn mẫu > 80% / chữ mờ (nếu có), (4) xác nhận đã thẩm định đủ 05 lần/câu + bảng điểm tóm tắt từng câu.
- **Phần cuối (BẮT BUỘC PHẢI ĐẦY ĐỦ VÀ KHÔNG BỊ CẮT NGANG):** Kết thúc bằng **DUY NHẤT 1 khối \`\`\`json ... \`\`\` hoàn chỉnh** tuân thủ nghiêm ngặt cú pháp JSON:
  - Số thập phân dùng dấu chấm (\`1.5\`, không dùng \`1,5\`).
  - Bên trong chuỗi JSON (\`"..."\`), khi trích dẫn câu văn/thơ của học sinh hãy dùng dấu nháy đơn \`'...'\` hoặc thoát \`\\"\`, **TUYỆT ĐỐI KHÔNG dùng dấu ngoặc kép \`"\` trần chưa thoát**, không xuống dòng thô trong chuỗi, không chèn chú thích \`[1]\` hay dấu phẩy thừa cuối dòng.
  - Xuất đủ 6 mã câu trong \`questions\` với đúng \`maxScore\` thực tế của đề (nếu bị 0 điểm do đánh máy phần Viết, phát hiện AI hoặc chép văn mẫu > 80%, giữ nguyên \`maxScore\` của đề và đặt \`score: 0\` ở câu vi phạm). \`scores.reading\` = tổng \`reading_*\`; \`scores.paragraph\` = \`writing_paragraph\`; \`scores.essay\` = \`writing_essay\`; \`scores.rawTotal\` = tổng thực; \`scores.total\` = làm tròn 0.25 gần nhất.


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
      "label": "Câu 1 (ghi đúng tên/mức điểm theo đề)",
      "maxScore": 0.0,
      "score": 0.0,
      "criteria": [
        { "name": "Tiêu chí theo hướng dẫn chấm của đề", "maxScore": 0.0, "score": 0.0, "evidence": "", "comment": "" }
      ],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "reading_2",
      "label": "Câu 2",
      "maxScore": 0.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "reading_3",
      "label": "Câu 3",
      "maxScore": 0.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "reading_4",
      "label": "Câu 4",
      "maxScore": 0.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "writing_paragraph",
      "label": "Viết đoạn văn (nếu đề có, nếu không để maxScore: 0)",
      "maxScore": 0.0,
      "score": 0.0,
      "criteria": [],
      "strengths": "",
      "improvements": "",
      "suggestion": ""
    },
    {
      "questionId": "writing_essay",
      "label": "Viết bài văn",
      "maxScore": 0.0,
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

export function getSavedGeminiSkillCommand(): string {
  if (typeof window === 'undefined') return DEFAULT_GEMINI_SKILL_COMMAND;
  try {
    const saved = (window.localStorage.getItem(GEMINI_SKILL_CMD_STORAGE_KEY) || '').trim();
    if (!saved || saved === '@@cham-ngu-van-thcs') {
      if (saved === '@@cham-ngu-van-thcs') {
        window.localStorage.setItem(GEMINI_SKILL_CMD_STORAGE_KEY, DEFAULT_GEMINI_SKILL_COMMAND);
      }
      return DEFAULT_GEMINI_SKILL_COMMAND;
    }
    return saved;
  } catch {
    return DEFAULT_GEMINI_SKILL_COMMAND;
  }
}

export function saveGeminiSkillCommand(cmd: string): string {
  const clean = cmd.trim();
  const normalized = !clean || clean === '@@cham-ngu-van-thcs' ? DEFAULT_GEMINI_SKILL_COMMAND : clean;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(GEMINI_SKILL_CMD_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage quota errors
    }
  }
  return normalized;
}

export function probeGeminiExtension(timeoutMs = 1400): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const timers: number[] = [];

    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      for (const id of timers) window.clearTimeout(id);
      window.removeEventListener('message', onMsg);
      resolve(ok);
    };

    const onMsg = (event: MessageEvent) => {
      if (event.source !== window) return;
      const d = event.data;
      if (d && typeof d === 'object' && d.source === 'NGU_VAN_EXT' && d.type === 'EXTENSION_READY') {
        finish(true);
      }
    };

    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'NGU_VAN_APP', type: 'PING_EXTENSION' }, '*');
    timers.push(
      window.setTimeout(() => {
        if (!done) window.postMessage({ source: 'NGU_VAN_APP', type: 'PING_EXTENSION' }, '*');
      }, 300),
      window.setTimeout(() => {
        if (!done) window.postMessage({ source: 'NGU_VAN_APP', type: 'PING_EXTENSION' }, '*');
      }, 750),
      window.setTimeout(() => finish(false), timeoutMs)
    );
  });
}

const EXTENSION_FILENAMES = [
  'manifest.json',
  'background.js',
  'app_bridge.js',
  'gemini_automator.js',
  'README.txt',
];

export async function downloadChromeExtensionZip(): Promise<void> {
  const entries = await Promise.all(
    EXTENSION_FILENAMES.map(async (filename) => {
      const res = await fetch(`/chrome-extension/${filename}`, { cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`Không tải được tệp tiện ích ${filename}.`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      return {
        name: `nguvan_gemini_skill_extension/${filename}`,
        content: bytes,
      };
    })
  );
  const zipBlob = buildUncompressedZipBlob(entries);
  downloadBlobFile(zipBlob, 'nguvan_gemini_skill_extension.zip');
}

export function buildGeminiManualSubmissionPrompt(detail: SubmissionDetail): string {
  const scopeLabelMap = new Map<string, string>(
    QUESTION_DEFINITIONS.map((q) => [q.id, q.shortLabel])
  );
  scopeLabelMap.set('full_submission', 'Trọn bài');

  const typedLines = QUESTION_DEFINITIONS.map((def) => {
    const typed = (detail.typedAnswers?.[def.id] || '').trim();
    return `- ${def.label}: ${typed || '(Không gõ trực tiếp — xem ảnh viết tay bên dưới)'}`;
  }).join('\n');

  const imageList = (detail.images || [])
    .filter((i) => i.mimeType.startsWith('image/'))
    .map(
      (img, idx) =>
        `Trang ${idx + 1}: ${scopeLabelMap.get(img.questionId) || img.questionId} (tờ ${img.pageOrder})`
    );

  const parts: string[] = [
    'Chấm bài Ngữ văn THCS theo ĐÚNG Đề bài & Biểu điểm riêng của bài này và xuất khối ```json ... ``` ở cuối câu trả lời.',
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
      '(Chưa có văn bản biểu điểm riêng — trích xuất thang điểm từng câu trực tiếp từ Đề bài ở trên để chấm chuẩn theo đúng đề này)'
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
    '=== 6. YÊU CẦU KIỂM TRA & ĐẦU RA JSON BẮT BUỘC ===',
    '1) Trước khi chấm: Dò xem đề đã có trên mạng chưa. 2) Lấy đúng maxScore từng câu theo đề/biểu điểm bài này. 3) Câu 1 & 2 phần Viết (writing_paragraph, writing_essay) BẮT BUỘC phải viết tay trên giấy — nếu đánh máy (gõ trực tiếp ở Mục 4 hoặc ảnh chữ đánh máy/chụp màn hình) thì BỎ KHÔNG CHẤM và cho 0 điểm câu đó. 4) Ảnh đánh máy/chụp màn hình có dấu hiệu AI rõ rệt -> 0 điểm toàn bài; nghi vấn -> chấm kèm cảnh báo. 5) Sau khi chấm: Dò chép văn mẫu trên mạng — nếu > 80% thì cảnh báo nổi bật và cho 0 điểm phần/bài vi phạm. 6) Tự thẩm định ngầm 05 lần / 01 câu, hiệu chỉnh nhận xét rồi mới kết luận (viết phần đầu thật ngắn gọn 8-12 dòng, không mở Canvas). Kết thúc bằng DUY NHẤT 1 khối ```json ... ``` chuẩn cú pháp (dùng dấu nháy đơn \'...\' nếu trích dẫn trong chuỗi JSON, số thập phân dùng dấu chấm) gồm: ocr (status, warnings, needsTeacherImageCheck), scores (reading, paragraph, essay, rawTotal, total), questions (mã: reading_1, reading_2, reading_3, reading_4, writing_paragraph, writing_essay; mỗi câu ghi đúng maxScore, score, criteria, strengths, improvements, suggestion) và summary (strengths, mistakes, studySuggestions, encouragement).'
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
  extensionDataUrl: string;
  extensionFileExt: 'jpg' | 'png';
  pageCount: number;
  rotatedPageCount: number;
  width: number;
  height: number;
  croppedBlankPercent: number;
  preservedNativeResolution: boolean;
}

export interface SubmissionPdfPackageResult {
  blob: Blob;
  dataUrl: string;
  fileName: string;
  totalPages: number;
  photoPageCount: number;
  studentPdfPageCount: number;
  rotatedCount: number;
  croppedBlankPercent: number;
  byteSize: number;
}

function getOrderedImageAttachments(images: SubmissionImageMeta[]): SubmissionImageMeta[] {
  const scopeRank = new Map<string, number>([
    ['full_submission', 0],
    ...QUESTION_DEFINITIONS.map((q, idx) => [q.id, idx + 1] as const),
  ]);
  return images
    .filter((img) => img.mimeType.startsWith('image/') && Boolean(img.url || img.driveFileId))
    .slice()
    .sort((a, b) => {
      const ra = scopeRank.get(a.questionId) ?? 99;
      const rb = scopeRank.get(b.questionId) ?? 99;
      if (ra !== rb) return ra - rb;
      return (a.pageOrder || 1) - (b.pageOrder || 1);
    });
}

function getOrderedPdfAttachments(images: SubmissionImageMeta[]): SubmissionImageMeta[] {
  const scopeRank = new Map<string, number>([
    ['full_submission', 0],
    ...QUESTION_DEFINITIONS.map((q, idx) => [q.id, idx + 1] as const),
  ]);
  return images
    .filter((img) => img.mimeType === 'application/pdf' && Boolean(img.url || img.driveFileId))
    .slice()
    .sort((a, b) => {
      const ra = scopeRank.get(a.questionId) ?? 99;
      const rb = scopeRank.get(b.questionId) ?? 99;
      if (ra !== rb) return ra - rb;
      return (a.pageOrder || 1) - (b.pageOrder || 1);
    });
}

async function loadImageElement(
  metaOrSrc: string | SubmissionImageMeta,
  token: string
): Promise<{
  img: HTMLImageElement;
  cleanup: () => void;
}> {
  const src = typeof metaOrSrc === 'string' ? metaOrSrc : metaOrSrc.url || '';
  const explicitDriveId = typeof metaOrSrc === 'string' ? undefined : metaOrSrc.driveFileId;
  const driveId = explicitDriveId || extractDriveFileIdFromUrl(src);

  let finalSrc = src;
  let objectUrl: string | null = null;

  if (driveId && isDriveStorageConfigured()) {
    // Always fetch Drive-hosted files via Apps Script so Canvas getImageData() never taints or hits Drive CORS!
    const fetched = await fetchFileFromDriveViaAppsScript(driveId);
    objectUrl = URL.createObjectURL(fetched.blob);
    finalSrc = objectUrl;
  } else if (!src.startsWith('data:') && !src.startsWith('blob:')) {
    const fetchOpts =
      token && !isExternalHttpUrl(src)
        ? { headers: { Authorization: `Bearer ${token}` } }
        : undefined;
    const res = await fetch(src, fetchOpts);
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

function getSourceDimensions(source: HTMLImageElement | HTMLCanvasElement): {
  width: number;
  height: number;
} {
  if (source instanceof HTMLCanvasElement) {
    return {
      width: Math.max(1, source.width || 1),
      height: Math.max(1, source.height || 1),
    };
  }
  return {
    width: Math.max(1, source.naturalWidth || source.width || 1),
    height: Math.max(1, source.naturalHeight || source.height || 1),
  };
}

function computeProfileModulationScore(values: Int32Array, start: number, end: number): number {
  const count = end - start + 1;
  if (count < 8) return 0;

  // Smooth with [1, 2, 1] / 4 to suppress single-row noise
  const smoothed = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const prev = values[Math.max(start, idx - 1)];
    const cur = values[idx];
    const next = values[Math.min(end, idx + 1)];
    const v = 0.25 * prev + 0.5 * cur + 0.25 * next;
    smoothed[i] = v;
    sum += v;
  }

  const mean = sum / count;
  if (mean <= 0.15) return 0;

  let sqDiff = 0;
  let valleyCount = 0;
  const valleyThresh = mean * 0.28;
  for (let i = 0; i < count; i++) {
    const d = smoothed[i] - mean;
    sqDiff += d * d;
    if (smoothed[i] <= valleyThresh) valleyCount++;
  }
  const stdDev = Math.sqrt(sqDiff / count);
  const cv = stdDev / mean;
  const valleyFrac = valleyCount / count;
  return cv * (0.55 + valleyFrac);
}

/**
 * Detects whether a handwritten notebook photo was captured sideways (±90 degrees).
 * Compares horizontal vs vertical ink-line projection profiles inside the writing bounding box,
 * ruled-line orientation, and left-margin alignment / red notebook margin to pick +90° (CW) vs -90° (270°).
 * Leaves image at 0° whenever upright or ambiguous ("không thì để nguyên để chấm cho chính xác").
 */
export function detectImageOrientation90(img: HTMLImageElement): 0 | 90 | 270 {
  const natW = Math.max(1, img.naturalWidth || img.width || 1);
  const natH = Math.max(1, img.naturalHeight || img.height || 1);
  if (natW < 220 || natH < 220) return 0;

  const maxDim = 512;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const aW = Math.max(32, Math.round(natW * scale));
  const aH = Math.max(32, Math.round(natH * scale));

  const aCanvas = document.createElement('canvas');
  aCanvas.width = aW;
  aCanvas.height = aH;
  const aCtx = aCanvas.getContext('2d', { willReadFrequently: true });
  if (!aCtx) return 0;

  aCtx.fillStyle = '#FFFFFF';
  aCtx.fillRect(0, 0, aW, aH);
  aCtx.drawImage(img, 0, 0, aW, aH);

  let pixels: Uint8ClampedArray;
  try {
    pixels = aCtx.getImageData(0, 0, aW, aH).data;
  } catch {
    return 0;
  }

  const totalPx = aW * aH;
  const lum = new Float32Array(totalPx);
  const sat = new Uint8Array(totalPx);
  const redMargin = new Uint8Array(totalPx);

  for (let i = 0, p = 0; i < totalPx; i++, p += 4) {
    const r = pixels[p];
    const g = pixels[p + 1];
    const b = pixels[p + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
    if (r > g + 22 && r > b + 20 && r > 110) {
      redMargin[i] = 1;
    }
  }

  const cellSize = 16;
  const gridW = Math.ceil(aW / cellSize);
  const gridH = Math.ceil(aH / cellSize);
  const cellMax = new Float32Array(gridW * gridH);

  for (let gy = 0; gy < gridH; gy++) {
    const y0 = gy * cellSize;
    const y1 = Math.min(aH, y0 + cellSize);
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = gx * cellSize;
      const x1 = Math.min(aW, x0 + cellSize);
      let mx = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * aW;
        for (let x = x0; x < x1; x++) {
          const v = lum[rowOff + x];
          if (v > mx) mx = v;
        }
      }
      cellMax[gy * gridW + gx] = mx;
    }
  }

  const smoothBg = new Float32Array(gridW * gridH);
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      let mx = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny >= gridH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= gridW) continue;
          const v = cellMax[ny * gridW + nx];
          if (v > mx) mx = v;
        }
      }
      smoothBg[gy * gridW + gx] = mx;
    }
  }

  const strokeMask = new Uint8Array(totalPx);
  let totalStrokes = 0;
  let minX = aW;
  let maxX = -1;
  let minY = aH;
  let maxY = -1;

  for (let y = 2; y < aH - 2; y++) {
    const gy = y >> 4;
    const rowOff = y * aW;
    for (let x = 2; x < aW - 2; x++) {
      const idx = rowOff + x;
      const localBg = smoothBg[gy * gridW + (x >> 4)];
      const contrast = localBg - lum[idx];
      const dx = Math.abs(lum[idx + 1] - lum[idx - 1]);
      const dy = Math.abs(lum[idx + aW] - lum[idx - aW]);
      if ((dx >= 12 && dy >= 8) || contrast >= 34 || (sat[idx] >= 28 && contrast >= 15)) {
        strokeMask[idx] = 1;
        totalStrokes++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (totalStrokes < 80 || maxX - minX < 36 || maxY - minY < 36) {
    return 0;
  }

  const rowInk = new Int32Array(aH);
  const colInk = new Int32Array(aW);
  for (let y = minY; y <= maxY; y++) {
    const rowOff = y * aW;
    for (let x = minX; x <= maxX; x++) {
      if (strokeMask[rowOff + x]) {
        rowInk[y]++;
        colInk[x]++;
      }
    }
  }

  const rowScore = computeProfileModulationScore(rowInk, minY, maxY);
  const colScore = computeProfileModulationScore(colInk, minX, maxX);
  const isLandscape = natW > natH * 1.18;

  const clearlySideways =
    (colScore > rowScore * 1.42 && colScore >= 0.48) ||
    (isLandscape && colScore > rowScore * 1.22 && colScore >= 0.42);

  if (!clearlySideways) {
    return 0;
  }

  // Decide +90° (CW: top of notebook is on the LEFT of image, left-margin is near bottom maxY)
  // vs 270° (-90° CCW: top of notebook is on the RIGHT of image, left-margin is near top minY).
  const boxH = Math.max(1, maxY - minY + 1);
  const activeCols: number[] = [];
  for (let x = minX; x <= maxX; x++) {
    if (colInk[x] >= 3) activeCols.push(x);
  }

  // Group active columns into vertical text lines along X
  const lineBands: Array<{ x0: number; x1: number }> = [];
  if (activeCols.length > 0) {
    let b0 = activeCols[0];
    let b1 = activeCols[0];
    for (let i = 1; i < activeCols.length; i++) {
      if (activeCols[i] - b1 <= 6) {
        b1 = activeCols[i];
      } else {
        lineBands.push({ x0: b0, x1: b1 });
        b0 = activeCols[i];
        b1 = activeCols[i];
      }
    }
    lineBands.push({ x0: b0, x1: b1 });
  }

  const distFromBottomMaxY: number[] = [];
  const distFromTopMinY: number[] = [];
  for (const band of lineBands) {
    let ly0 = aH;
    let ly1 = -1;
    for (let x = band.x0; x <= band.x1; x++) {
      for (let y = minY; y <= maxY; y++) {
        if (strokeMask[y * aW + x]) {
          if (y < ly0) ly0 = y;
          if (y > ly1) ly1 = y;
        }
      }
    }
    if (ly1 > ly0 && ly1 - ly0 >= boxH * 0.08) {
      distFromBottomMaxY.push(maxY - ly1);
      distFromTopMinY.push(ly0 - minY);
    }
  }

  let cwScore = 0; // +90° (bottom maxY becomes left margin)
  let ccwScore = 0; // 270° (top minY becomes left margin)

  if (distFromBottomMaxY.length >= 2) {
    const marginThresh = boxH * 0.14;
    const cwAligned = distFromBottomMaxY.filter((d) => d <= marginThresh).length;
    const ccwAligned = distFromTopMinY.filter((d) => d <= marginThresh).length;
    if (cwAligned > ccwAligned) cwScore += 2;
    else if (ccwAligned > cwAligned) ccwScore += 2;

    const std = (arr: number[]) => {
      const m = arr.reduce((a, b) => a + b, 0) / arr.length;
      return Math.sqrt(arr.reduce((s, v) => s + (v - m) * (v - m), 0) / arr.length);
    };
    const stdCw = std(distFromBottomMaxY);
    const stdCcw = std(distFromTopMinY);
    if (stdCw + 4 < stdCcw) cwScore += 1.5;
    else if (stdCcw + 4 < stdCw) ccwScore += 1.5;
  }

  // Check red vertical margin rule (in sideways image it runs horizontally near top vs bottom)
  let redTop = 0;
  let redBottom = 0;
  const bandEdge = Math.max(8, Math.round(aH * 0.28));
  for (let y = 4; y < bandEdge; y++) {
    const rowOff = y * aW;
    for (let x = minX; x <= maxX; x++) {
      if (redMargin[rowOff + x]) redTop++;
    }
  }
  for (let y = aH - bandEdge; y < aH - 4; y++) {
    const rowOff = y * aW;
    for (let x = minX; x <= maxX; x++) {
      if (redMargin[rowOff + x]) redBottom++;
    }
  }
  if (redBottom > redTop * 1.4 && redBottom > 18) cwScore += 2.5;
  else if (redTop > redBottom * 1.4 && redTop > 18) ccwScore += 2.5;

  // Mild tie-breaker: standard phone landscape capture most commonly puts top of page on left (+90° CW)
  return ccwScore > cwScore + 0.5 ? 270 : 90;
}

export function renderRotatedCanvasIfNeeded(
  img: HTMLImageElement,
  deg: 0 | 90 | 270
): HTMLImageElement | HTMLCanvasElement {
  if (deg === 0) return img;
  const natW = Math.max(1, img.naturalWidth || img.width || 1);
  const natH = Math.max(1, img.naturalHeight || img.height || 1);
  const canvas = document.createElement('canvas');
  canvas.width = natH;
  canvas.height = natW;
  const ctx = canvas.getContext('2d');
  if (!ctx) return img;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  if (deg === 90) {
    ctx.translate(canvas.width, 0);
    ctx.rotate(Math.PI / 2);
  } else {
    ctx.translate(0, canvas.height);
    ctx.rotate(-Math.PI / 2);
  }
  ctx.drawImage(img, 0, 0, natW, natH);
  ctx.restore();
  return canvas;
}

interface TextSliceRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

interface CroppedImageAnalysis {
  slices: TextSliceRect[];
  cropW: number;
  totalCropH: number;
  originalArea: number;
  keptArea: number;
}

/**
 * Detects ink/handwriting strokes using local adaptive paper luminance + stroke gradients,
 * crops outer empty margins (left/right/top/bottom) and collapses tall blank vertical bands
 * inside a page while keeping every written line at 100% native captured pixel resolution.
 */
function extractCroppedTextSlices(source: HTMLImageElement | HTMLCanvasElement): CroppedImageAnalysis {
  const { width: natW, height: natH } = getSourceDimensions(source);
  const originalArea = natW * natH;
  const fallback: CroppedImageAnalysis = {
    slices: [{ sx: 0, sy: 0, sw: natW, sh: natH }],
    cropW: natW,
    totalCropH: natH,
    originalArea,
    keptArea: originalArea,
  };

  if (natW < 180 || natH < 180) return fallback;

  const maxAnalysisDim = 720;
  const scale = Math.min(1, maxAnalysisDim / Math.max(natW, natH));
  const aW = Math.max(32, Math.round(natW * scale));
  const aH = Math.max(32, Math.round(natH * scale));

  const aCanvas = document.createElement('canvas');
  aCanvas.width = aW;
  aCanvas.height = aH;
  const aCtx = aCanvas.getContext('2d', { willReadFrequently: true });
  if (!aCtx) return fallback;

  aCtx.fillStyle = '#FFFFFF';
  aCtx.fillRect(0, 0, aW, aH);
  aCtx.drawImage(source, 0, 0, aW, aH);

  let pixels: Uint8ClampedArray;
  try {
    pixels = aCtx.getImageData(0, 0, aW, aH).data;
  } catch {
    return fallback;
  }

  const totalPx = aW * aH;
  const lum = new Float32Array(totalPx);
  const sat = new Uint8Array(totalPx);

  for (let i = 0, p = 0; i < totalPx; i++, p += 4) {
    const r = pixels[p];
    const g = pixels[p + 1];
    const b = pixels[p + 2];
    lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    sat[i] = Math.max(r, g, b) - Math.min(r, g, b);
  }

  // Compute local paper background luminance in 16x16 blocks, smoothed by 3x3 block max
  // so shadowed corners of white paper still estimate local paper brightness accurately.
  const cellSize = 16;
  const gridW = Math.ceil(aW / cellSize);
  const gridH = Math.ceil(aH / cellSize);
  const cellMax = new Float32Array(gridW * gridH);

  for (let gy = 0; gy < gridH; gy++) {
    const y0 = gy * cellSize;
    const y1 = Math.min(aH, y0 + cellSize);
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = gx * cellSize;
      const x1 = Math.min(aW, x0 + cellSize);
      let mx = 0;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * aW;
        for (let x = x0; x < x1; x++) {
          const v = lum[rowOff + x];
          if (v > mx) mx = v;
        }
      }
      cellMax[gy * gridW + gx] = mx;
    }
  }

  const smoothBg = new Float32Array(gridW * gridH);
  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      let mx = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = gy + dy;
        if (ny < 0 || ny >= gridH) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = gx + dx;
          if (nx < 0 || nx >= gridW) continue;
          const v = cellMax[ny * gridW + nx];
          if (v > mx) mx = v;
        }
      }
      smoothBg[gy * gridW + gx] = mx;
    }
  }

  const inkMask = new Uint8Array(totalPx);
  const strokeMask = new Uint8Array(totalPx);

  for (let y = 2; y < aH - 2; y++) {
    const gy = y >> 4;
    const rowOff = y * aW;
    for (let x = 2; x < aW - 2; x++) {
      const idx = rowOff + x;
      const localBg = smoothBg[gy * gridW + (x >> 4)];
      const contrast = localBg - lum[idx];
      const dx = Math.abs(lum[idx + 1] - lum[idx - 1]);
      const dy = Math.abs(lum[idx + aW] - lum[idx - aW]);

      const isInk =
        contrast >= 28 ||
        (dx >= 17 && contrast >= 13) ||
        (sat[idx] >= 26 && contrast >= 15);
      if (!isInk) continue;

      inkMask[idx] = 1;
      // Stroke mask rejects straight horizontal ruled lines (dx ~ 0) and straight vertical borders (dy ~ 0)
      if ((dx >= 12 && dy >= 8) || contrast >= 34 || sat[idx] >= 28) {
        strokeMask[idx] = 1;
      }
    }
  }

  // Denoise: drop isolated 1-pixel specks
  const cleanStroke = new Uint8Array(totalPx);
  for (let y = 2; y < aH - 2; y++) {
    const rowOff = y * aW;
    for (let x = 2; x < aW - 2; x++) {
      const idx = rowOff + x;
      if (!strokeMask[idx]) continue;
      let neighbors = 0;
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (ox === 0 && oy === 0) continue;
          if (inkMask[idx + oy * aW + ox]) {
            neighbors++;
            break;
          }
        }
        if (neighbors > 0) break;
      }
      if (neighbors > 0) cleanStroke[idx] = 1;
    }
  }

  // Find horizontal bounding box of actual writing strokes
  const colCounts = new Int32Array(aW);
  for (let y = 2; y < aH - 2; y++) {
    const rowOff = y * aW;
    for (let x = 2; x < aW - 2; x++) {
      if (cleanStroke[rowOff + x]) colCounts[x]++;
    }
  }

  let minX = aW;
  let maxX = -1;
  for (let x = 2; x < aW - 2; x++) {
    if (colCounts[x] >= 2) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }

  if (maxX <= minX || maxX - minX < 16) return fallback;

  const padX = Math.max(12, Math.round(aW * 0.028));
  minX = Math.max(0, minX - padX);
  maxX = Math.min(aW - 1, maxX + padX);

  // Scan rows within [minX, maxX] to detect non-blank text bands
  const activeRows: number[] = [];
  for (let y = 2; y < aH - 2; y++) {
    const rowOff = y * aW;
    let cnt = 0;
    for (let x = minX; x <= maxX; x++) {
      if (cleanStroke[rowOff + x]) cnt++;
    }
    if (cnt >= 3) activeRows.push(y);
  }

  if (activeRows.length < 3) return fallback;

  const bridgeGapA = Math.max(24, Math.round(aH * 0.045));
  const padYA = Math.max(11, Math.round(aH * 0.024));

  const rawBands: Array<{ y0: number; y1: number }> = [];
  let bandStart = activeRows[0];
  let bandEnd = activeRows[0];
  for (let i = 1; i < activeRows.length; i++) {
    const ry = activeRows[i];
    if (ry - bandEnd <= bridgeGapA) {
      bandEnd = ry;
    } else {
      rawBands.push({ y0: bandStart, y1: bandEnd });
      bandStart = ry;
      bandEnd = ry;
    }
  }
  rawBands.push({ y0: bandStart, y1: bandEnd });

  const paddedBands: Array<{ y0: number; y1: number }> = [];
  for (const b of rawBands) {
    const py0 = Math.max(0, b.y0 - padYA);
    const py1 = Math.min(aH - 1, b.y1 + padYA);
    const prev = paddedBands[paddedBands.length - 1];
    if (prev && py0 - prev.y1 <= 10) {
      prev.y1 = Math.max(prev.y1, py1);
    } else {
      paddedBands.push({ y0: py0, y1: py1 });
    }
  }

  const sx = Math.max(0, Math.floor(minX / scale));
  const sw = Math.min(natW - sx, Math.max(1, Math.ceil((maxX - minX + 1) / scale)));
  const slices: TextSliceRect[] = paddedBands.map((b) => {
    const sy = Math.max(0, Math.floor(b.y0 / scale));
    const sh = Math.min(natH - sy, Math.max(1, Math.ceil((b.y1 - b.y0 + 1) / scale)));
    return { sx, sy, sw, sh };
  });

  const totalCropH = slices.reduce((sum, s) => sum + s.sh, 0);
  const keptArea = sw * totalCropH;

  // Safety guard: never over-crop if ink was extremely faint
  if (sw < 120 || totalCropH < Math.min(180, natH * 0.12) || keptArea < originalArea * 0.08) {
    return fallback;
  }

  // If almost nothing was blank, keep exact full photo
  if (slices.length === 1 && sw >= natW * 0.94 && totalCropH >= natH * 0.92) {
    return fallback;
  }

  return {
    slices,
    cropW: sw,
    totalCropH,
    originalArea,
    keptArea,
  };
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error('Không thể chuyển đổi tệp sang DataURL.'));
    reader.readAsDataURL(blob);
  });
}

interface RenderTextSection {
  title: string;
  body: string;
}

function buildTextSectionsForComposite(detail: SubmissionDetail): RenderTextSection[] {
  const typedText = QUESTION_DEFINITIONS.map((def) => {
    const typed = (detail.typedAnswers?.[def.id] || '').trim();
    return `• ${def.label}: ${typed || '(Không gõ trực tiếp — xem ảnh viết tay bên dưới)'}`;
  }).join('\n');

  return [
    {
      title: `HỒ SƠ BÀI LÀM · ${detail.studentName.toUpperCase()} · LỚP ${detail.className}`,
      body: `Đề: ${detail.examTitle}\nYêu cầu Gemini: (1) Trước khi chấm: Dò xem đề đã có sẵn trên mạng chưa. (2) Đọc Mục 1-4; tự lấy thang điểm & maxScore từng câu theo ĐÚNG Đề và Biểu điểm riêng của bài này. (3) Câu 1 & 2 phần Viết (Viết đoạn, Viết bài) BẮT BUỘC viết tay trên giấy — nếu đánh máy (gõ trực tiếp ở Mục 3 hoặc ảnh đánh máy) thì BỎ KHÔNG CHẤM, cho 0 điểm câu đó. (4) Ảnh chữ đánh máy/chụp màn hình có dấu hiệu AI rõ rệt -> KHÔNG chấm, cho 0 điểm; nghi vấn -> chấm kèm cảnh báo. (5) Sau khi chấm: Dò chép văn mẫu trên mạng (> 80% -> cảnh báo & cho 0 điểm); không suy diễn chỗ [KHÔNG ĐỌC RÕ]. (6) Thẩm định ngầm 05 lần / 01 câu, chỉnh nhận xét rồi mới kết luận (viết phần đầu thật ngắn gọn, không mở Canvas). Kết thúc bằng DUY NHẤT 1 khối \`\`\`json ... \`\`\` hoàn chỉnh, hợp lệ (dùng \'...\' khi trích dẫn trong chuỗi JSON).`,
    },
    {
      title: '1. ĐỀ BÀI CHÍNH THỨC',
      body: (detail.examFullText || detail.examTitle || '').trim(),
    },
    {
      title: '2. HƯỚNG DẪN CHẤM / BIỂU ĐIỂM CHÍNH THỨC',
      body: (
        detail.rubricText ||
        '(Chưa có văn bản biểu điểm riêng — bám sát phân bổ điểm từng câu ghi trực tiếp trong Mục 1. ĐỀ BÀI CHÍNH THỨC ở trên)'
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
 * into a SINGLE vertical lossless PNG image at the captured photo's native resolution,
 * automatically cropping blank non-text margins & empty bands so Gemini reads handwriting accurately.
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
    source: HTMLImageElement | HTMLCanvasElement;
    rotatedDeg: 0 | 90 | 270;
    analysis: CroppedImageAnalysis;
    cleanup: () => void;
  }> = [];

  try {
    let rotatedPageCount = 0;
    for (let i = 0; i < ordered.length; i++) {
      const meta = ordered[i];
      const loaded = await loadImageElement(meta, token);
      const scopeName = scopeTitleMap.get(meta.questionId) || meta.questionId;
      const rotatedDeg = detectImageOrientation90(loaded.img);
      if (rotatedDeg !== 0) rotatedPageCount++;
      const oriented = renderRotatedCanvasIfNeeded(loaded.img, rotatedDeg);
      const analysis = extractCroppedTextSlices(oriented);
      const rotateTag = rotatedDeg !== 0 ? ' · đã xoay thẳng' : '';
      loadedPages.push({
        meta,
        label: `4.${i + 1} · ẢNH BÀI LÀM (${i + 1}/${ordered.length}) · ${scopeName} (tờ ${meta.pageOrder || 1}${rotateTag})`,
        source: oriented,
        rotatedDeg,
        analysis,
        cleanup: loaded.cleanup,
      });
    }

    const totalOrigArea = loadedPages.reduce((sum, p) => sum + p.analysis.originalArea, 0);
    const totalKeptArea = loadedPages.reduce((sum, p) => sum + p.analysis.keptArea, 0);
    const croppedBlankPercent =
      totalOrigArea > 0
        ? Math.max(0, Math.min(90, Math.round((1 - totalKeptArea / totalOrigArea) * 100)))
        : 0;

    // Match the native cropped width of captured handwriting photos (never downscale below 1:1 up to 2600px)
    const maxNativeCropW = loadedPages.reduce((m, p) => Math.max(m, p.analysis.cropW), 0);
    const canvasWidth = Math.max(1200, Math.min(2600, maxNativeCropW || 1200));
    const textScale = Math.max(1, Math.min(1.55, canvasWidth / 1120));

    const padX = Math.round(28 * textScale);
    const textMaxWidth = canvasWidth - padX * 2;
    const sectionHeaderH = Math.round(42 * textScale);
    const bodyFontSize = Math.round(18 * textScale);
    const headerFontSize = Math.round(19 * textScale);
    const bodyFont = `${bodyFontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const headerFont = `bold ${headerFontSize}px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
    const lineHeight = Math.round(26 * textScale);
    const blockPadY = Math.round(16 * textScale);
    const gapHeight = Math.round(14 * textScale);
    const sliceDividerH = Math.max(10, Math.round(12 * textScale));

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

    // Keep photos at exact 1:1 native pixel resolution unless total composite height approaches browser canvas limits
    const maxCanvasHeight = 24000;
    const pageOverhead =
      loadedPages.reduce(
        (sum, p) =>
          sum + sectionHeaderH + Math.max(0, p.analysis.slices.length - 1) * sliceDividerH,
        0
      ) +
      Math.max(0, loadedPages.length - 1) * gapHeight;

    const rawPageHeights = loadedPages.map((p) => {
      const baseScale = p.analysis.cropW > canvasWidth ? canvasWidth / p.analysis.cropW : 1;
      return Math.round(p.analysis.totalCropH * baseScale);
    });
    const rawSumPhotos = rawPageHeights.reduce((a, b) => a + b, 0);
    const remainingBudgetForPhotos = Math.max(
      2400,
      maxCanvasHeight - textBlocksTotalHeight - pageOverhead
    );
    const photoScale =
      rawSumPhotos > remainingBudgetForPhotos
        ? Math.max(0.65, remainingBudgetForPhotos / Math.max(1, rawSumPhotos))
        : 1;

    const drawnPages = loadedPages.map((p) => {
      const nativeFitScale = p.analysis.cropW > canvasWidth ? canvasWidth / p.analysis.cropW : 1;
      const finalScale = nativeFitScale * photoScale;
      const slices = p.analysis.slices.map((s) => ({
        ...s,
        drawW: Math.max(200, Math.round(s.sw * finalScale)),
        drawH: Math.max(24, Math.round(s.sh * finalScale)),
      }));
      const totalDrawH =
        slices.reduce((sum, s) => sum + s.drawH, 0) +
        Math.max(0, slices.length - 1) * sliceDividerH;
      return { ...p, slices, totalDrawH };
    });

    const photosTotalHeight =
      drawnPages.length > 0
        ? drawnPages.reduce((sum, p) => sum + sectionHeaderH + p.totalDrawH, 0) +
          Math.max(0, drawnPages.length - 1) * gapHeight
        : 0;

    const canvasHeight =
      textBlocksTotalHeight + photosTotalHeight + (drawnPages.length === 0 ? 0 : 8);

    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Trình duyệt không khởi tạo được bộ ghép ảnh Canvas.');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    let y = 0;

    for (let i = 0; i < textSections.length; i++) {
      const sec = textSections[i];

      ctx.fillStyle = i === 0 ? '#1E3A8A' : '#1E293B';
      ctx.fillRect(0, y, canvasWidth, sectionHeaderH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = headerFont;
      ctx.textBaseline = 'middle';
      ctx.fillText(sec.title, padX, y + sectionHeaderH / 2);
      y += sectionHeaderH;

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

    for (let i = 0; i < drawnPages.length; i++) {
      const page = drawnPages[i];

      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, y, canvasWidth, sectionHeaderH);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = headerFont;
      ctx.textBaseline = 'middle';
      ctx.fillText(page.label, padX, y + sectionHeaderH / 2);
      y += sectionHeaderH;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, y, canvasWidth, page.totalDrawH);

      for (let sIdx = 0; sIdx < page.slices.length; sIdx++) {
        const sl = page.slices[sIdx];
        const offsetX = Math.round((canvasWidth - sl.drawW) / 2);
        ctx.drawImage(page.source, sl.sx, sl.sy, sl.sw, sl.sh, offsetX, y, sl.drawW, sl.drawH);
        y += sl.drawH;

        if (sIdx < page.slices.length - 1) {
          ctx.fillStyle = '#F8FAFC';
          ctx.fillRect(0, y, canvasWidth, sliceDividerH);
          ctx.save();
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 1.5;
          ctx.setLineDash([8, 8]);
          ctx.beginPath();
          ctx.moveTo(padX, y + sliceDividerH / 2);
          ctx.lineTo(canvasWidth - padX, y + sliceDividerH / 2);
          ctx.stroke();
          ctx.restore();
          y += sliceDividerH;
        }
      }

      if (i < drawnPages.length - 1) {
        y += gapHeight;
      }
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (!blob) {
      throw new Error('Không thể xuất ảnh ghép trọn bộ PNG.');
    }

    let extensionDataUrl = '';
    let extensionFileExt: 'jpg' | 'png' = 'png';
    if (blob.size <= 6_500_000) {
      extensionDataUrl = await blobToDataUrl(blob);
      extensionFileExt = 'png';
    } else {
      extensionDataUrl = canvas.toDataURL('image/jpeg', 0.94);
      if (extensionDataUrl.length > 8_500_000) {
        extensionDataUrl = canvas.toDataURL('image/jpeg', 0.88);
      }
      extensionFileExt = 'jpg';
    }

    const preservedNativeResolution =
      photoScale >= 0.99 && loadedPages.every((p) => p.analysis.cropW <= canvasWidth);

    return {
      blob,
      dataUrl: extensionDataUrl,
      extensionDataUrl,
      extensionFileExt,
      pageCount: drawnPages.length,
      rotatedPageCount,
      width: canvasWidth,
      height: canvasHeight,
      croppedBlankPercent,
      preservedNativeResolution,
    };
  } finally {
    for (const p of loadedPages) {
      p.cleanup();
    }
  }
}

async function canvasToBytes(
  canvas: HTMLCanvasElement,
  mimeType: 'image/png' | 'image/jpeg',
  quality?: number
): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), mimeType, quality)
  );
  if (!blob) {
    throw new Error('Không thể mã hóa trang PDF từ Canvas.');
  }
  return new Uint8Array(await blob.arrayBuffer());
}

function renderA4TextPagesToCanvases(detail: SubmissionDetail): HTMLCanvasElement[] {
  const pageW = 1654; // ~200 DPI A4 width
  const pageH = 2339; // ~200 DPI A4 height
  const padX = 72;
  const topMargin = 64;
  const bottomMargin = 64;
  const maxContentY = pageH - bottomMargin;
  const textMaxW = pageW - padX * 2;
  const headerH = 54;
  const bodyFont = '27px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const headerFont = 'bold 28px system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  const lineH = 40;
  const blockPadY = 20;
  const sectionGap = 24;

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('Trình duyệt không khởi tạo được Canvas dựng trang PDF.');
  }
  measureCtx.font = bodyFont;

  const sections = buildTextSectionsForComposite(detail).map((sec) => ({
    title: sec.title,
    lines: wrapTextLines(measureCtx, sec.body, textMaxW),
  }));

  const pages: HTMLCanvasElement[] = [];

  const createA4Page = (): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = pageW;
    pageCanvas.height = pageH;
    const pageCtx = pageCanvas.getContext('2d');
    if (!pageCtx) {
      throw new Error('Trình duyệt không khởi tạo được trang PDF.');
    }
    pageCtx.fillStyle = '#FFFFFF';
    pageCtx.fillRect(0, 0, pageW, pageH);
    pages.push(pageCanvas);
    return { canvas: pageCanvas, ctx: pageCtx };
  };

  let cur = createA4Page();
  let y = topMargin;

  for (let sIdx = 0; sIdx < sections.length; sIdx++) {
    const sec = sections[sIdx];
    // Ensure section header + at least 2 lines fit on current page
    if (y + headerH + blockPadY + lineH * 2 > maxContentY) {
      cur = createA4Page();
      y = topMargin;
    }

    const drawHeader = (titleText: string) => {
      cur.ctx.fillStyle = sIdx === 0 ? '#1E3A8A' : '#1E293B';
      cur.ctx.fillRect(padX, y, textMaxW, headerH);
      cur.ctx.fillStyle = '#FFFFFF';
      cur.ctx.font = headerFont;
      cur.ctx.textBaseline = 'middle';
      cur.ctx.fillText(titleText, padX + 20, y + headerH / 2);
      y += headerH + blockPadY;
    };

    drawHeader(sec.title);

    for (const line of sec.lines) {
      if (y + lineH > maxContentY) {
        cur = createA4Page();
        y = topMargin;
        drawHeader(`${sec.title} (tiếp)`);
      }
      if (line) {
        cur.ctx.fillStyle = '#0F172A';
        cur.ctx.font = bodyFont;
        cur.ctx.textBaseline = 'top';
        cur.ctx.fillText(line, padX + 12, y);
      }
      y += lineH;
    }

    y += sectionGap;
  }

  return pages;
}

/**
 * Packages Student Info + Exam + Official Rubric + Typed Answers + All Auto-Rotated & Cropped
 * Handwriting Photos + Any Student-Uploaded PDFs into ONE high-resolution PDF file for Gemini.
 */
export async function buildSubmissionGradingPdf(
  detail: SubmissionDetail,
  token: string
): Promise<SubmissionPdfPackageResult> {
  if (typeof document === 'undefined') {
    throw new Error('Chức năng đóng gói PDF chỉ hoạt động trên trình duyệt.');
  }

  const orderedImages = getOrderedImageAttachments(detail.images || []);
  const orderedPdfs = getOrderedPdfAttachments(detail.images || []);
  const scopeTitleMap = new Map<string, string>(
    QUESTION_DEFINITIONS.map((q) => [q.id, q.shortLabel])
  );
  scopeTitleMap.set('full_submission', 'Trọn bài');

  const loadedImages: Array<{
    meta: SubmissionImageMeta;
    label: string;
    source: HTMLImageElement | HTMLCanvasElement;
    rotatedDeg: 0 | 90 | 270;
    analysis: CroppedImageAnalysis;
    cleanup: () => void;
  }> = [];

  try {
    let rotatedCount = 0;
    for (let i = 0; i < orderedImages.length; i++) {
      const meta = orderedImages[i];
      const loaded = await loadImageElement(meta, token);
      const scopeName = scopeTitleMap.get(meta.questionId) || meta.questionId;
      const rotatedDeg = detectImageOrientation90(loaded.img);
      if (rotatedDeg !== 0) rotatedCount++;
      const oriented = renderRotatedCanvasIfNeeded(loaded.img, rotatedDeg);
      const analysis = extractCroppedTextSlices(oriented);
      const rotateTag = rotatedDeg !== 0 ? ` · Đã tự xoay thẳng ${rotatedDeg === 90 ? '+90°' : '-90°'}` : '';
      loadedImages.push({
        meta,
        label: `ẢNH BÀI LÀM (${i + 1}/${orderedImages.length}) · ${scopeName} · Tờ ${meta.pageOrder || 1}${rotateTag}`,
        source: oriented,
        rotatedDeg,
        analysis,
        cleanup: loaded.cleanup,
      });
    }

    const totalOrigArea = loadedImages.reduce((sum, p) => sum + p.analysis.originalArea, 0);
    const totalKeptArea = loadedImages.reduce((sum, p) => sum + p.analysis.keptArea, 0);
    const croppedBlankPercent =
      totalOrigArea > 0
        ? Math.max(0, Math.min(90, Math.round((1 - totalKeptArea / totalOrigArea) * 100)))
        : 0;

    const textCanvases = renderA4TextPagesToCanvases(detail);

    const buildPdfWithPhotoQuality = async (
      maxPhotoWidth: number,
      jpegQuality: number
    ): Promise<{ bytes: Uint8Array; studentPdfPageCount: number }> => {
      const pdfDoc = await PDFDocument.create();
      const A4_W_PT = 595.28;
      const A4_H_PT = 841.89;

      // 1. Add crisp A4 text pages (Exam + Rubric + Typed answers)
      for (const tc of textCanvases) {
        const pngBytes = await canvasToBytes(tc, 'image/png');
        const embedded = await pdfDoc.embedPng(pngBytes);
        const page = pdfDoc.addPage([A4_W_PT, A4_H_PT]);
        page.drawImage(embedded, { x: 0, y: 0, width: A4_W_PT, height: A4_H_PT });
      }

      // 2. Add each cropped, auto-rotated student handwriting page at native clarity
      for (const item of loadedImages) {
        const cropW = item.analysis.cropW;
        const fitScale = cropW > maxPhotoWidth ? maxPhotoWidth / cropW : 1;
        const pageCanvasW = Math.max(960, Math.min(maxPhotoWidth, Math.round(cropW * fitScale)));
        const textScale = Math.max(1, Math.min(1.5, pageCanvasW / 1120));
        const headerH = Math.round(44 * textScale);
        const padX = Math.round(24 * textScale);
        const sliceDividerH = Math.max(10, Math.round(12 * textScale));

        const slices = item.analysis.slices.map((s) => ({
          ...s,
          drawW: Math.max(120, Math.round(s.sw * fitScale)),
          drawH: Math.max(20, Math.round(s.sh * fitScale)),
        }));
        const bodyH =
          slices.reduce((sum, s) => sum + s.drawH, 0) +
          Math.max(0, slices.length - 1) * sliceDividerH;
        const pageCanvasH = headerH + bodyH;

        const pCanvas = document.createElement('canvas');
        pCanvas.width = pageCanvasW;
        pCanvas.height = pageCanvasH;
        const pCtx = pCanvas.getContext('2d');
        if (!pCtx) {
          throw new Error('Trình duyệt không khởi tạo được trang ảnh PDF.');
        }

        pCtx.imageSmoothingEnabled = true;
        pCtx.imageSmoothingQuality = 'high';
        pCtx.fillStyle = '#FFFFFF';
        pCtx.fillRect(0, 0, pageCanvasW, pageCanvasH);

        pCtx.fillStyle = '#0F172A';
        pCtx.fillRect(0, 0, pageCanvasW, headerH);
        pCtx.fillStyle = '#FFFFFF';
        pCtx.font = `bold ${Math.round(18 * textScale)}px system-ui, -apple-system, sans-serif`;
        pCtx.textBaseline = 'middle';
        pCtx.fillText(item.label, padX, headerH / 2);

        let curY = headerH;
        for (let sIdx = 0; sIdx < slices.length; sIdx++) {
          const sl = slices[sIdx];
          const offsetX = Math.round((pageCanvasW - sl.drawW) / 2);
          pCtx.drawImage(item.source, sl.sx, sl.sy, sl.sw, sl.sh, offsetX, curY, sl.drawW, sl.drawH);
          curY += sl.drawH;

          if (sIdx < slices.length - 1) {
            pCtx.fillStyle = '#F8FAFC';
            pCtx.fillRect(0, curY, pageCanvasW, sliceDividerH);
            pCtx.save();
            pCtx.strokeStyle = '#94A3B8';
            pCtx.lineWidth = 1.5;
            pCtx.setLineDash([8, 8]);
            pCtx.beginPath();
            pCtx.moveTo(padX, curY + sliceDividerH / 2);
            pCtx.lineTo(pageCanvasW - padX, curY + sliceDividerH / 2);
            pCtx.stroke();
            pCtx.restore();
            curY += sliceDividerH;
          }
        }

        const jpgBytes = await canvasToBytes(pCanvas, 'image/jpeg', jpegQuality);
        const embedded = await pdfDoc.embedJpg(jpgBytes);
        const pdfPageH = A4_W_PT * (pageCanvasH / pageCanvasW);
        const page = pdfDoc.addPage([A4_W_PT, pdfPageH]);
        page.drawImage(embedded, { x: 0, y: 0, width: A4_W_PT, height: pdfPageH });
      }

      // 3. Merge any student-uploaded PDF files directly into the grading PDF
      let studentPdfPageCount = 0;
      for (const pdfMeta of orderedPdfs) {
        try {
          const pdfDriveId = pdfMeta.driveFileId || extractDriveFileIdFromUrl(pdfMeta.url);
          let rawBytes: ArrayBuffer;
          if (pdfDriveId && isDriveStorageConfigured()) {
            const fetched = await fetchFileFromDriveViaAppsScript(pdfDriveId);
            rawBytes = await fetched.blob.arrayBuffer();
          } else {
            const res = await fetch(
              pdfMeta.url,
              token &&
                !pdfMeta.url.startsWith('data:') &&
                !pdfMeta.url.startsWith('blob:') &&
                !isExternalHttpUrl(pdfMeta.url)
                ? { headers: { Authorization: `Bearer ${token}` } }
                : undefined
            );
            if (!res.ok) continue;
            rawBytes = await res.arrayBuffer();
          }
          const studentPdf = await PDFDocument.load(rawBytes, { ignoreEncryption: true });
          const indices = studentPdf.getPageIndices();
          if (indices.length > 0) {
            const copied = await pdfDoc.copyPages(studentPdf, indices);
            for (const p of copied) {
              pdfDoc.addPage(p);
            }
            studentPdfPageCount += copied.length;
          }
        } catch (err) {
          console.warn('Could not merge student uploaded PDF attachment:', pdfMeta.id, err);
        }
      }

      const bytes = await pdfDoc.save();
      return { bytes, studentPdfPageCount };
    };

    // Pass 1: Maximum native resolution up to 2600px at JPEG 0.92
    let built = await buildPdfWithPhotoQuality(2600, 0.92);

    // Pass 2 & 3 (multi-page edge cases): keep PDF comfortably under ~7.5 MB for Chrome extension & Gemini transfer
    if (built.bytes.byteLength > 7_500_000) {
      built = await buildPdfWithPhotoQuality(1900, 0.85);
    }
    if (built.bytes.byteLength > 7_500_000) {
      built = await buildPdfWithPhotoQuality(1450, 0.76);
    }

    const pdfCopy = new Uint8Array(built.bytes);
    const blob = new Blob([pdfCopy.buffer], { type: 'application/pdf' });
    const dataUrl = await blobToDataUrl(blob);
    const safeStudent = detail.studentName.replace(/\s+/g, '_');
    const fileName = `${detail.className}_${safeStudent}_tron_bo_bai_lam.pdf`;

    return {
      blob,
      dataUrl,
      fileName,
      totalPages: textCanvases.length + loadedImages.length + built.studentPdfPageCount,
      photoPageCount: loadedImages.length,
      studentPdfPageCount: built.studentPdfPageCount,
      rotatedCount,
      croppedBlankPercent,
      byteSize: blob.size,
    };
  } finally {
    for (const p of loadedImages) {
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
  if (/^(?:cau|câu)[_\s.-]*1\b|^c1\b|(?:đọc hiểu|doc hieu)[^\d]*1\b/.test(s)) return 'reading_1';
  if (/^(?:cau|câu)[_\s.-]*2\b|^c2\b|(?:đọc hiểu|doc hieu)[^\d]*2\b/.test(s)) return 'reading_2';
  if (/^(?:cau|câu)[_\s.-]*3\b|^c3\b|(?:đọc hiểu|doc hieu)[^\d]*3\b/.test(s)) return 'reading_3';
  if (/^(?:cau|câu)[_\s.-]*4\b|^c4\b|(?:đọc hiểu|doc hieu)[^\d]*4\b/.test(s)) return 'reading_4';
  if (/(paragraph|doan[_\s-]?van|đoạn[_\s-]?văn|viết đoạn|viet doan)/.test(s)) {
    return 'writing_paragraph';
  }
  if (/(essay|bai[_\s-]?van|bài[_\s-]?văn|viết bài|viet bai)/.test(s)) {
    return 'writing_essay';
  }
  return QUESTION_DEFINITIONS[idx]?.id ?? null;
}

function extractBalancedBraceSpans(text: string): string[] {
  const spans: string[] = [];
  const stack: number[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push(i);
    } else if (ch === '}' && stack.length > 0) {
      const start = stack.pop()!;
      if (i - start >= 30) {
        spans.push(text.slice(start, i + 1));
      }
    }
  }
  return spans;
}

function repairRawJsonStringControlChars(snippet: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < snippet.length; i++) {
    const ch = snippet[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }
  return out;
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

  const braceSpans = extractBalancedBraceSpans(rawText);
  for (let i = braceSpans.length - 1; i >= 0; i--) {
    candidates.push(braceSpans[i].trim());
  }

  const parsedObjects: Record<string, unknown>[] = [];
  for (const snippet of candidates) {
    const cleaned = snippet
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u00A0\u200B\uFEFF]/g, ' ')
      .replace(/^\s*\/\/.*$/gm, '');
    const newlineSafe = repairRawJsonStringControlChars(cleaned);
    const attempts = [
      cleaned,
      cleaned.replace(/,\s*([}\]])/g, '$1'),
      newlineSafe,
      newlineSafe.replace(/,\s*([}\]])/g, '$1'),
      newlineSafe
        .replace(/:\s*(\d+),(\d+)(\s*[,}\]])/g, ': $1.$2$3')
        .replace(/,\s*([}\]])/g, '$1'),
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
  maxScores: {
    reading: number;
    paragraph: number;
    essay: number;
    total: number;
  };
  ocrWarnings: string[];
  scoreWarning: string | null;
}

const AI_ALERT_PATTERN =
  /(nghi vấn\s*(?:sử dụng|dùng)?\s*ai|dấu hiệu\s*ai|sử dụng\s*ai|dùng\s*ai|chatbot\s*ai|mô hình ngôn ngữ|phát hiện[^.\n]{0,30}\bai\b)/i;
const VIOLATION_ALERT_PATTERN =
  /(cảnh báo vi phạm|chép văn mẫu|bắt buộc viết tay|bài nộp đánh máy|không chấm[^\n]{0,25}0 điểm|ghi 0 điểm)/i;

export function isIntegrityWarningText(text: string | null | undefined): boolean {
  const s = (text || '').trim();
  if (!s) return false;
  return AI_ALERT_PATTERN.test(s) || VIOLATION_ALERT_PATTERN.test(s);
}

export interface IntegrityAlertSummary {
  hasAlert: boolean;
  hasAiAlert: boolean;
  isHardViolation: boolean;
  title: string;
  shortLabel: string;
  reasons: string[];
}

export function extractIntegrityAlert(input: {
  ocrWarnings?: Array<string | null | undefined> | null;
  mistakes?: string | null;
  questionImprovements?: Array<string | null | undefined>;
}): IntegrityAlertSummary {
  const candidates: string[] = [];
  for (const w of input.ocrWarnings || []) {
    const clean = (w || '').trim();
    if (clean && isIntegrityWarningText(clean)) candidates.push(clean);
  }
  const mistakes = (input.mistakes || '').trim();
  if (mistakes && isIntegrityWarningText(mistakes)) {
    candidates.push(mistakes);
  }
  for (const imp of input.questionImprovements || []) {
    const clean = (imp || '').trim();
    if (clean && isIntegrityWarningText(clean)) candidates.push(clean);
  }

  const reasons = Array.from(new Set(candidates));
  const combined = reasons.join('\n');
  const hasAiAlert = AI_ALERT_PATTERN.test(combined);
  const isHardViolation = VIOLATION_ALERT_PATTERN.test(combined);
  const hasAlert = reasons.length > 0;

  let title = '';
  let shortLabel = '';
  if (hasAiAlert && isHardViolation) {
    title = 'CẢNH BÁO ĐỎ: PHÁT HIỆN SỬ DỤNG AI / VI PHẠM QUY ĐỊNH LÀM BÀI';
    shortLabel = 'Cảnh báo AI / Vi phạm';
  } else if (hasAiAlert) {
    title = 'CẢNH BÁO: NGHI VẤN SỬ DỤNG AI TRONG BÀI LÀM';
    shortLabel = 'Nghi vấn sử dụng AI';
  } else if (hasAlert) {
    title = 'CẢNH BÁO VI PHẠM QUY ĐỊNH LÀM BÀI';
    shortLabel = 'Cảnh báo vi phạm';
  }

  return { hasAlert, hasAiAlert, isHardViolation, title, shortLabel, reasons };
}

export function parseGeminiManualResultJson(
  rawText: string,
  expectedMaxScore = 10
): ParsedGeminiManualGrade {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Vui lòng dán kết quả từ Google Gemini vào ô bên trên trước khi áp dụng.');
  }

  const objects = extractCandidateJsonObjects(trimmed);
  const payload =
    objects.find(
      (obj) => Array.isArray(obj.questions) || (obj.scores && typeof obj.scores === 'object')
    ) || objects[0];

  if (!payload) {
    throw new Error(
      'Không tìm thấy khối dữ liệu ```json ... ``` hợp lệ trong nội dung vừa dán. Hãy bảo Gemini xuất kèm khối JSON ở cuối câu trả lời.'
    );
  }

  const questionById = new Map<QuestionId, Record<string, unknown>>();
  if (Array.isArray(payload.questions)) {
    payload.questions.forEach((item, idx) => {
      if (!item || typeof item !== 'object') return;
      const rec = item as Record<string, unknown>;
      const qId = normalizeQuestionId(rec.questionId ?? rec.id ?? rec.label, idx);
      if (qId && !questionById.has(qId)) {
        questionById.set(qId, rec);
      }
    });
  } else if (payload.questions && typeof payload.questions === 'object') {
    Object.entries(payload.questions as Record<string, unknown>).forEach(([key, val], idx) => {
      if (!val || typeof val !== 'object') return;
      const rec = val as Record<string, unknown>;
      const qId = normalizeQuestionId(rec.questionId ?? rec.id ?? key, idx);
      if (qId && !questionById.has(qId)) {
        questionById.set(qId, rec);
      }
    });
  }

  const hasQuestionList = questionById.size > 0;
  const anomalyNotes: string[] = [];

  const questions: QuestionGrade[] = QUESTION_DEFINITIONS.map((def) => {
    if (!hasQuestionList) {
      return {
        questionId: def.id,
        label: def.label,
        maxScore: def.defaultMaxScore,
        score: 0,
        criteria: [],
        strengths: '',
        improvements: '',
        suggestion: '',
      };
    }

    const rawQ = questionById.get(def.id);
    const parsedMax = rawQ ? parseFlexibleScore(rawQ.maxScore) : null;
    const maxScore =
      parsedMax !== null && parsedMax >= 0
        ? roundToTwo(parsedMax)
        : rawQ
          ? def.defaultMaxScore
          : 0;
    const rawScoreVal = rawQ ? parseFlexibleScore(rawQ.score) : null;
    if (rawScoreVal !== null && rawScoreVal < 0) {
      anomalyNotes.push(`${def.shortLabel} có điểm âm (${rawScoreVal}), đã đưa về 0`);
    } else if (rawScoreVal !== null && rawScoreVal > maxScore + 0.01) {
      anomalyNotes.push(
        `${def.shortLabel} vượt điểm tối đa (${rawScoreVal} > ${maxScore}), đã giới hạn về ${maxScore}`
      );
    }
    const score =
      rawScoreVal !== null ? Math.max(0, Math.min(maxScore, roundToTwo(rawScoreVal))) : 0;
    const rawLabel = rawQ && typeof rawQ.label === 'string' ? rawQ.label.trim() : '';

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
      label: rawLabel || def.label,
      maxScore,
      score,
      criteria,
      strengths: String(rawQ?.strengths || '').trim(),
      improvements: String(rawQ?.improvements || '').trim(),
      suggestion: String(rawQ?.suggestion || '').trim(),
    };
  });

  const maxReading = roundToTwo(
    questions
      .filter((q) => q.questionId.startsWith('reading_'))
      .reduce((sum, q) => sum + (Number(q.maxScore) || 0), 0)
  );
  const maxParagraph = roundToTwo(
    questions.find((q) => q.questionId === 'writing_paragraph')?.maxScore ?? 0
  );
  const maxEssay = roundToTwo(
    questions.find((q) => q.questionId === 'writing_essay')?.maxScore ?? 0
  );
  const safeExpectedMax = expectedMaxScore > 0 ? roundToTwo(expectedMaxScore) : 10;
  const maxTotal = roundToTwo(maxReading + maxParagraph + maxEssay) || safeExpectedMax;

  const readingSum = roundToTwo(
    questions
      .filter((q) => q.questionId.startsWith('reading_'))
      .reduce((sum, q) => sum + q.score, 0)
  );
  const reading = maxReading > 0 ? Math.min(maxReading, readingSum) : readingSum;
  const paragraphVal = roundToTwo(
    questions.find((q) => q.questionId === 'writing_paragraph')?.score ?? 0
  );
  const paragraph = maxParagraph > 0 ? Math.min(maxParagraph, paragraphVal) : paragraphVal;
  const essayVal = roundToTwo(
    questions.find((q) => q.questionId === 'writing_essay')?.score ?? 0
  );
  const essay = maxEssay > 0 ? Math.min(maxEssay, essayVal) : essayVal;

  const effectiveCeiling = Math.min(maxTotal, safeExpectedMax > 0 ? safeExpectedMax : maxTotal);
  const rawTotal = roundToTwo(reading + paragraph + essay);
  if (rawTotal > effectiveCeiling + 0.01) {
    anomalyNotes.push(
      `Tổng điểm thành phần (${rawTotal}) vượt thang điểm tối đa (${effectiveCeiling}), đã tự động giới hạn`
    );
  }
  const total = Math.min(effectiveCeiling, Math.round(rawTotal * 4) / 4);

  const rawScoresObj =
    payload.scores && typeof payload.scores === 'object'
      ? (payload.scores as Record<string, unknown>)
      : null;
  if (rawScoresObj) {
    const reportedReading = parseFlexibleScore(rawScoresObj.reading);
    const reportedParagraph = parseFlexibleScore(rawScoresObj.paragraph);
    const reportedEssay = parseFlexibleScore(rawScoresObj.essay);
    const reportedTotal = parseFlexibleScore(rawScoresObj.total);
    const reportedRawTotal = parseFlexibleScore(rawScoresObj.rawTotal);

    if (reportedReading !== null && Math.abs(reportedReading - reading) > 0.05) {
      anomalyNotes.push(
        `Điểm Đọc hiểu Gemini ghi (${reportedReading}) lệch với tổng 4 câu Đọc hiểu (${reading})`
      );
    }
    if (reportedParagraph !== null && Math.abs(reportedParagraph - paragraph) > 0.05) {
      anomalyNotes.push(
        `Điểm Viết đoạn Gemini ghi (${reportedParagraph}) khác với câu Viết đoạn (${paragraph})`
      );
    }
    if (reportedEssay !== null && Math.abs(reportedEssay - essay) > 0.05) {
      anomalyNotes.push(
        `Điểm Viết bài Gemini ghi (${reportedEssay}) khác với câu Viết bài (${essay})`
      );
    }
    if (reportedRawTotal !== null && Math.abs(reportedRawTotal - rawTotal) > 0.05) {
      anomalyNotes.push(
        `Tổng thực Gemini ghi (${reportedRawTotal}) không khớp tổng thành phần (${rawTotal})`
      );
    }
    if (reportedTotal !== null && Math.abs(reportedTotal - total) > 0.15) {
      anomalyNotes.push(
        `Tổng điểm Gemini trả về (${reportedTotal}) khác với tổng tính lại (${total})`
      );
    }
  }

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

  const scoreWarning =
    anomalyNotes.length > 0
      ? `Hệ thống đã tự động kiểm tra và chuẩn hóa lại điểm từ các câu thành phần: ${anomalyNotes.join('; ')}.`
      : null;

  return {
    questions,
    summary,
    scores: { reading, paragraph, essay, rawTotal, total },
    maxScores: {
      reading: maxReading,
      paragraph: maxParagraph,
      essay: maxEssay,
      total: maxTotal,
    },
    ocrWarnings,
    scoreWarning,
  };
}
