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
   - Trước khi bắt đầu chấm, hãy dò/kiểm tra (sử dụng tìm kiếm trên mạng nếu có hoặc đối chiếu kho đề phổ biến) xem đề bài và ngữ liệu ở Mục 1 đã xuất hiện sẵn trên mạng internet hay chưa (đề thi, đề tham khảo, bài đăng có sẵn đáp án hoặc bài văn mẫu công khai trên mạng).
   - Nêu ngắn gọn kết quả dò nguồn đề (đề đã có sẵn trên mạng kèm nguồn/tình trạng phổ biến, hay chưa tìm thấy/đề mới tự biên soạn) ngay ở phần mở đầu nhận xét để giáo viên nắm bối cảnh trước khi rà điểm.
3. Xác định thang điểm & điểm tối đa (\`maxScore\`) CHO RIÊNG BÀI ĐANG CHẤM:
   - Đọc trực tiếp phân bổ điểm từng phần và điểm tối đa từng câu ghi trong Mục 1 (Đề bài) và Mục 2 (Hướng dẫn chấm) trong ảnh.
   - Ví dụ: Có đề Đọc hiểu 4,0đ (1,0 - 1,0 - 1,0 - 1,0) + Viết đoạn 2,0đ + Viết bài 4,0đ; nhưng cũng có đề Đọc hiểu 3,0đ (0,5 - 0,5 - 1,0 - 1,0) hoặc Viết bài 5,0đ hoặc phân điểm khác hoàn toàn. LUÔN lấy đúng thang điểm & mức điểm từng câu của ĐÚNG ĐỀ TRONG ẢNH, tuyệt đối không áp đặt cứng thang điểm của đề khác.
   - Nếu đề trong ảnh không có phần Viết đoạn (hoặc gộp khác), ghi đúng \`maxScore: 0\` cho mã câu không xuất hiện trong đề đó.
   - Chỉ khi cả Đề bài lẫn Hướng dẫn chấm đều không ghi điểm từng câu thì mới chia tỷ lệ hợp lý theo tổng điểm của đề (thường 10,0).
4. Kiểm tra dấu hiệu sử dụng AI trong ảnh bài làm (ĐỐI VỚI ẢNH CHỮ ĐÁNH MÁY / CHỤP MÀN HÌNH):
   - Trước khi chấm ảnh ở Mục 4, kiểm tra xem ảnh bài làm là **chữ viết tay trên giấy** hay **chữ đánh máy / văn bản vi tính / ảnh chụp màn hình** (chụp màn hình điện thoại, máy tính, tệp Word, trang web, ứng dụng chat AI...).
   - **Trường hợp 1 — Có dấu hiệu AI RÕ RỆT trong ảnh chữ đánh máy:**
     * Ví dụ: chụp lộ giao diện chatbot AI (ChatGPT, Gemini, Claude, Copilot...), có khung chat/nút copy, ký tự định dạng markdown thô (\`**...**\`, \`###\`), lời chào/lời mở đầu đặc trưng của AI ("Dưới đây là...", "Chắc chắn rồi...", "Là một mô hình ngôn ngữ..."), hoặc bài văn đánh máy sáo rỗng rập khuôn hoàn toàn kiểu AI vượt xa lứa tuổi THCS.
     * **Xử lý:** **KHÔNG CHẤM ĐIỂM NỘI DUNG — CHO 0 ĐIỂM TOÀN BÀI** (\`score: 0\` ở tất cả các câu, \`scores.reading = 0\`, \`scores.paragraph = 0\`, \`scores.essay = 0\`, \`scores.rawTotal = 0\`, \`scores.total = 0\`).
     * Ghi rõ vào \`ocr.warnings\`, đặt \`ocr.needsTeacherImageCheck: true\`, và ghi nổi bật vào \`summary.mistakes\` + \`improvements\` từng câu bị ảnh hưởng: \`[CẢNH BÁO VI PHẠM: Phát hiện dấu hiệu AI rõ rệt trong ảnh chữ đánh máy — KHÔNG CHẤM, ghi 0 điểm]\` kèm dẫn chứng nhìn thấy trong ảnh.
   - **Trường hợp 2 — Chỉ ở mức NGHI VẤN (ảnh chữ đánh máy có nhiều nét giống AI nhưng chưa đủ bằng chứng khẳng định 100%):**
     * Vẫn chấm bình thường theo đúng biểu điểm của đề, NHƯNG **bắt buộc ghi cảnh báo rõ ràng** vào \`ocr.warnings\`, đặt \`ocr.needsTeacherImageCheck: true\`, và mở đầu phần \`summary.mistakes\` / nhận xét câu liên quan bằng: \`[NGHI VẤN SỬ DỤNG AI — Giáo viên cần kiểm tra lại ảnh]\` kèm lý do nghi vấn.
   - **Trường hợp 3 — Ảnh chữ viết tay thật trên giấy:** Chấm bình thường theo biểu điểm (chỉ cảnh báo nếu học sinh chép lộ nguyên câu thông báo máy móc của AI).
5. Đọc chữ viết tay trung thực:
   - Chỗ nào chữ mờ, gạch xóa, mất nét hoặc không đọc chắc chắn thì ghi rõ \`[KHÔNG ĐỌC RÕ]\`, tuyệt đối KHÔNG suy diễn hay tự bịa ý học sinh không viết.
6. **Kiểm tra chép văn mẫu trên mạng SAU KHI CHẤM (áp dụng cho cả gõ trực tiếp và ảnh viết tay):**
   - Sau khi đọc và chấm xong nội dung bài làm, đối chiếu bài viết của học sinh (nhất là phần Viết đoạn văn, Viết bài văn và các câu mở) để dò xem học sinh có chép văn mẫu / bài giải mẫu sẵn có trên mạng hay không (đặc biệt lưu ý nếu đề bài đã có sẵn trên mạng ở Bước 2).
   - **Nếu tỷ lệ sao chép / giống văn mẫu trên mạng QUÁ 80% (> 80%):**
     * **BẮT BUỘC CẢNH BÁO VÀ CHO 0 ĐIỂM** câu/phần vi phạm (\`score: 0\` cho câu chép văn mẫu > 80%; nếu toàn bài làm chép > 80% thì ghi \`0\` điểm toàn bài; tính lại \`scores.reading\`, \`scores.paragraph\`, \`scores.essay\`, \`scores.rawTotal\`, \`scores.total\` cho khớp).
     * Ghi rõ vào \`ocr.warnings\`, đặt \`ocr.needsTeacherImageCheck: true\`, và mở đầu \`summary.mistakes\` + \`improvements\` của câu vi phạm bằng: \`[CẢNH BÁO VI PHẠM: Chép văn mẫu trên mạng quá 80% — ghi 0 điểm]\` kèm ước lượng tỷ lệ giống và trích đoạn / nguồn văn mẫu tương đồng để giáo viên đối chứng.
   - **Nếu có dấu hiệu tham khảo / trùng lặp văn mẫu dưới 80%:**
     * Chấm theo phần thực chất bài làm (trừ điểm diễn đạt/sáng tạo nếu phụ thuộc khuôn mẫu), đồng thời ghi cảnh báo vào \`ocr.warnings\` và \`improvements\` câu liên quan: \`[CẢNH BÁO: Có dấu hiệu giống văn mẫu trên mạng (< 80%)]\` kèm đoạn trùng lặp.
7. **Thẩm định lại 05 lần / 01 câu & Hiệu chỉnh nhận xét trước khi kết luận:**
   - Sau khi chấm sơ bộ và dò AI / văn mẫu xong, BẮT BUỘC thực hiện rà soát & thẩm định chéo lại **đủ 05 lần cho MỖI CÂU (05 lượt / 01 câu)** rồi mới chốt kết luận cuối cùng:
     * **Lần 1 — Rà đề & biểu điểm:** Đối chiếu lại từng ý của câu đó với đúng Đề bài và Biểu điểm riêng của bài đang chấm.
     * **Lần 2 — Rà dẫn chứng gốc:** Kiểm tra lại trong ảnh và bài gõ xem dẫn chứng trích cho học sinh có hoàn toàn có thật, không suy diễn chỗ \`[KHÔNG ĐỌC RÕ]\`.
     * **Lần 3 — Rà vi phạm (AI & văn mẫu > 80%):** Xác minh lại lần nữa dấu hiệu AI trong ảnh đánh máy và tỷ lệ chép văn mẫu trên mạng của từng câu; nếu vượt ngưỡng vi phạm phải hạ về \`0\` điểm đúng quy định.
     * **Lần 4 — Rà điểm số & phép cộng:** Kiểm tra từng mục \`criteria\`, bảo đảm \`score\` khớp tổng \`criteria\`, không vượt \`maxScore\`, và \`rawTotal\` / \`total\` cộng chính xác tuyệt đối.
     * **Lần 5 — Chỉnh sửa câu chữ nhận xét:** Biên tập, điều chỉnh lại \`strengths\`, \`improvements\`, \`suggestion\` của từng câu và \`summary\` cho nhất quán tuyệt đối với điểm số sau thẩm định, rõ ràng, sư phạm, chỉ ra điểm đạt được, thiếu sót và hướng sửa cụ thể — **chỉ sau khi xong đủ 05 lượt thẩm định/câu mới đưa ra kết luận và xuất JSON**.

ĐỊNH DẠNG ĐẦU RA BẮT BUỘC:
- Phần đầu: Nêu ngắn gọn (1) kết quả dò nguồn đề trên mạng (đã có sẵn trên mạng hay chưa), (2) thang điểm trích từ đề/biểu điểm của bài này, (3) cảnh báo chữ mờ, cảnh báo dấu hiệu AI trong ảnh chữ đánh máy và kết quả dò chép văn mẫu trên mạng (nếu > 80% ghi rõ cảnh báo & hạ 0 điểm), (4) xác nhận đã thẩm định lại 05 lần/câu và bảng điểm tóm tắt theo từng câu để giáo viên rà nhanh.
- Phần cuối: LUÔN kết thúc bằng DUY NHẤT một khối \`\`\`json ... \`\`\` hợp lệ (số thập phân dùng dấu chấm, không dùng dấu phẩy trong JSON). Trong đó:
  - Mỗi phần tử trong \`questions\` PHẢI ghi đúng \`maxScore\` thực tế của câu đó theo đề/biểu điểm trong ảnh (các số \`0.0\` dưới đây chỉ là khung mẫu, không phải điểm cố định). Nếu câu hoặc toàn bài bị 0 điểm do phát hiện AI rõ rệt hoặc chép văn mẫu trên mạng > 80%, vẫn xuất đủ \`questions\` với \`score: 0\` ở câu vi phạm và giữ đúng \`maxScore\` của đề.
  - \`scores.reading\` = tổng điểm các câu \`reading_*\`; \`scores.paragraph\` = điểm \`writing_paragraph\`; \`scores.essay\` = điểm \`writing_essay\`; \`scores.rawTotal\` = tổng thực; \`scores.total\` = tổng điểm làm tròn đến 0.25 gần nhất (nếu biểu điểm đề không quy định khác).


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
    '1) Trước khi chấm: Dò lại xem đề bài này đã có sẵn trên mạng chưa và nêu rõ kết quả dò đề. 2) Xác định maxScore từng câu đúng theo Đề bài và Biểu điểm riêng của bài này. 3) Kiểm tra AI trong ảnh chữ đánh máy/chụp màn hình (rõ rệt -> KHÔNG chấm, ghi 0 điểm; nghi vấn -> chấm kèm cảnh báo). 4) Sau khi chấm: Dò xem học sinh có chép văn mẫu trên mạng không — nếu chép văn mẫu quá 80% thì cảnh báo nổi bật và cho 0 điểm phần/bài vi phạm (ghi rõ vào ocr.warnings, summary.mistakes, improvements). 5) Sau khi chấm, tự thẩm định lại 05 lần / 01 câu, chỉnh sửa lại nhận xét chuẩn xác rồi mới kết luận. Kết thúc bằng 1 khối ```json ... ``` hợp lệ gồm: ocr (status, warnings, needsTeacherImageCheck), scores (reading, paragraph, essay, rawTotal, total), questions (mã: reading_1, reading_2, reading_3, reading_4, writing_paragraph, writing_essay; mỗi câu ghi đúng maxScore thực tế của đề, score, criteria, strengths, improvements, suggestion) và summary (strengths, mistakes, studySuggestions, encouragement).'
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
      body: `Đề: ${detail.examTitle}\nYêu cầu Gemini: (1) Trước khi chấm: Dò xem đề này đã có sẵn trên mạng chưa. (2) Đọc kỹ Mục 1 (Đề bài), Mục 2 (Hướng dẫn chấm / Biểu điểm), Mục 3 (Bài gõ trực tiếp) và ảnh bài làm Mục 4; tự lấy thang điểm & maxScore từng câu theo ĐÚNG Đề và Biểu điểm riêng của bài này. (3) Kiểm tra dấu hiệu AI nếu ảnh là chữ đánh máy/chụp màn hình (rõ rệt -> KHÔNG chấm, cho 0 điểm; nghi vấn -> chấm kèm cảnh báo). (4) Sau khi chấm: Dò xem học sinh có chép văn mẫu trên mạng không — nếu chép văn mẫu > 80% thì cảnh báo nổi bật và cho 0 điểm; không suy diễn khi chữ mờ [KHÔNG ĐỌC RÕ]. (5) Thẩm định lại 05 lần / 01 câu, chỉnh lại nhận xét rồi mới kết luận. Kết thúc bằng DUY NHẤT 1 khối \`\`\`json ... \`\`\` hợp lệ (scores, questions kèm đúng maxScore thực tế của đề, summary, ocr).`,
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
      .replace(/[\u00A0\u200B\uFEFF]/g, ' ');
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
