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

export function probeGeminiExtension(timeoutMs = 700): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const onMsg = (event: MessageEvent) => {
      if (event.source !== window) return;
      const d = event.data;
      if (d && typeof d === 'object' && d.source === 'NGU_VAN_EXT' && d.type === 'EXTENSION_READY') {
        done = true;
        window.removeEventListener('message', onMsg);
        resolve(true);
      }
    };
    window.addEventListener('message', onMsg);
    window.postMessage({ source: 'NGU_VAN_APP', type: 'PING_EXTENSION' }, '*');
    setTimeout(() => {
      if (!done) {
        window.removeEventListener('message', onMsg);
        resolve(false);
      }
    }, timeoutMs);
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

    // Use compact JPEG for Chrome extension IPC/storage (8-12x smaller than lossless PNG, crisp dark-on-white text)
    let extensionDataUrl = canvas.toDataURL('image/jpeg', 0.88);
    if (extensionDataUrl.length > 3_200_000) {
      extensionDataUrl = canvas.toDataURL('image/jpeg', 0.78);
    }
    const extensionFileExt: 'jpg' | 'png' = extensionDataUrl.startsWith('data:image/jpeg')
      ? 'jpg'
      : 'png';

    return {
      blob,
      dataUrl: extensionDataUrl,
      extensionDataUrl,
      extensionFileExt,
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
    const attempts = [
      cleaned,
      cleaned.replace(/,\s*([}\]])/g, '$1'),
      cleaned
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

export function parseGeminiManualResultJson(rawText: string): ParsedGeminiManualGrade {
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
    // Use exam-specific maxScore returned by Gemini (including 0 when an exam omits a question);
    // fall back to defaultMaxScore only when Gemini omitted maxScore.
    const maxScore =
      parsedMax !== null && parsedMax >= 0
        ? roundToTwo(parsedMax)
        : rawQ
          ? def.defaultMaxScore
          : 0;
    const rawScoreVal = rawQ ? parseFlexibleScore(rawQ.score) : null;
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
  const maxTotal = roundToTwo(maxReading + maxParagraph + maxEssay) || 10;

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

  const rawTotal = roundToTwo(reading + paragraph + essay);
  const total = Math.min(maxTotal, Math.round(rawTotal * 4) / 4);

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
    maxScores: {
      reading: maxReading,
      paragraph: maxParagraph,
      essay: maxEssay,
      total: maxTotal,
    },
    ocrWarnings,
  };
}
