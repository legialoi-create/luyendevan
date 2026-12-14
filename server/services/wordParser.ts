import { ThinkingLevel, Type } from '@google/genai';
import mammoth from 'mammoth';
import type { ExamQuestion, QuestionId } from '../../src/types.js';
import { QUESTION_DEFINITIONS } from '../../src/types.js';
import { createAiClientForKey, getGeminiApiKeys } from './geminiGrading.js';

const GEMINI_DOC_MODEL = 'gemini-4-hydrogen';

export interface ParsedExamEntry {
  examNumber: number;
  id: string;
  title: string;
  fullText: string;
  readingPassage: string;
  questions: ExamQuestion[];
  rubricText: string;
  hasRubric: boolean;
  isValid: boolean;
  warnings: string[];
}

export interface WordParseResult {
  declaredExamCountInTitle: number | null;
  exams: ParsedExamEntry[];
  warnings: string[];
  rawTextLength: number;
  analysisMode: 'ai' | 'fallback';
  aiSummary: string;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * Convert mammoth HTML to structured plain text while preserving tables,
 * poem line breaks, indentation, footnotes, and paragraph spacing.
 */
function htmlToStructuredText(html: string): string {
  let text = html;

  // Convert table rows to pipe-separated readable rows so rubric tables stay intact
  text = text.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, (_, rowContent: string) => {
    const cells: string[] = [];
    const cellRegex = /<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
    let m: RegExpExecArray | null;
    while ((m = cellRegex.exec(rowContent)) !== null) {
      const cellText = decodeHtmlEntities(
        m[1]
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/p>/gi, '\n')
          .replace(/<[^>]+>/g, '')
      )
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{2,}/g, '\n')
        .trim();
      cells.push(cellText);
    }
    return '\n' + cells.join(' | ') + '\n';
  });

  text = text
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|table)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '');

  text = decodeHtmlEntities(text);

  const lines = text.split(/\r?\n/).map((line) => line.replace(/[ \t]+$/g, ''));
  const normalized: string[] = [];
  let emptyRun = 0;
  for (const line of lines) {
    if (line.trim() === '') {
      emptyRun += 1;
      if (emptyRun <= 1) {
        normalized.push('');
      }
    } else {
      emptyRun = 0;
      normalized.push(line);
    }
  }
  return normalized.join('\n').trim();
}

function detectDeclaredExamCount(introText: string): number | null {
  const head = introText.slice(0, 1500);
  const patterns = [
    /(?:bộ|gồm|tuyển tập|tổng hợp)\s+(\d{1,2})\s+đề\b/i,
    /(\d{1,2})\s+đề\s+(?:ôn\s*luyện|ôn\s*tập|kiểm\s*tra|tham\s*khảo|minh\s*họa|thi)\b/i,
  ];
  for (const regex of patterns) {
    const match = head.match(regex);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n >= 1 && n <= 30) {
        return n;
      }
    }
  }
  return null;
}

function parseScoreFromText(text: string, fallback: number): number {
  const m = text.match(/\(?\s*(\d+(?:[.,]\d+)?)\s*(?:điểm|đ)\s*\)?/i);
  if (!m) return fallback;
  const val = parseFloat(m[1].replace(',', '.'));
  if (!Number.isFinite(val) || val <= 0 || val > 10) return fallback;
  return val;
}

function extractQuestionsFromExamText(examText: string): {
  readingPassage: string;
  questions: ExamQuestion[];
} {
  const part2Regex =
    /^\s*(?:PHẦN\s*(?:II|2)|II\s*[.:]|B\s*[.:])[^\n]*(?:VIẾT|LÀM\s*VĂN|TẠP\s*LÀM\s*VĂN|TẬP\s*LÀM\s*VĂN)/im;
  const part2Match = part2Regex.exec(examText);

  const part1Text = part2Match ? examText.slice(0, part2Match.index).trim() : examText;
  const part2Text = part2Match ? examText.slice(part2Match.index).trim() : '';

  const qRegex = /^\s*(?:Câu|Bài)\s*([1-4])\s*(?:[.:)]|\s*\()/gim;
  const part1Matches: Array<{ num: number; index: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = qRegex.exec(part1Text)) !== null) {
    const num = parseInt(m[1], 10);
    if (!part1Matches.some((x) => x.num === num)) {
      part1Matches.push({ num, index: m.index });
    }
  }

  let readingPassage = part1Text;
  if (part1Matches.length > 0) {
    readingPassage = part1Text.slice(0, part1Matches[0].index).trim();
  }

  const readingQuestions: Record<number, string> = {};
  for (let i = 0; i < part1Matches.length; i++) {
    const curr = part1Matches[i];
    const nextIdx = i + 1 < part1Matches.length ? part1Matches[i + 1].index : part1Text.length;
    readingQuestions[curr.num] = part1Text.slice(curr.index, nextIdx).trim();
  }

  const part2QRegex = /^\s*(?:Câu|Bài)\s*([1256])\s*(?:[.:)]|\s*\()/gim;
  const part2Matches: Array<{ num: number; index: number }> = [];
  while ((m = part2QRegex.exec(part2Text)) !== null) {
    const num = parseInt(m[1], 10);
    if (!part2Matches.some((x) => x.num === num)) {
      part2Matches.push({ num, index: m.index });
    }
  }

  let paragraphPrompt = '';
  let essayPrompt = '';
  if (part2Matches.length >= 2) {
    paragraphPrompt = part2Text.slice(part2Matches[0].index, part2Matches[1].index).trim();
    essayPrompt = part2Text.slice(part2Matches[1].index).trim();
  } else if (part2Matches.length === 1) {
    essayPrompt = part2Text.slice(part2Matches[0].index).trim();
  } else if (part2Text.length > 0) {
    essayPrompt = part2Text;
  }

  const promptById: Record<QuestionId, string> = {
    reading_1: readingQuestions[1] || '',
    reading_2: readingQuestions[2] || '',
    reading_3: readingQuestions[3] || '',
    reading_4: readingQuestions[4] || '',
    writing_paragraph: paragraphPrompt,
    writing_essay: essayPrompt,
  };

  const questions: ExamQuestion[] = QUESTION_DEFINITIONS.map((def) => {
    const promptText = promptById[def.id];
    const maxScore =
      def.id === 'writing_paragraph'
        ? 2.0
        : def.id === 'writing_essay'
          ? 4.0
          : parseScoreFromText(promptText, def.defaultMaxScore);
    return {
      id: def.id,
      section: def.section,
      label: def.label,
      promptText,
      maxScore,
    };
  });

  const readingSum = questions
    .filter((q) => q.section === 'reading')
    .reduce((acc, q) => acc + q.maxScore, 0);
  if (Math.abs(readingSum - 4.0) > 0.01) {
    const explicitCount = [1, 2, 3, 4].filter((n) =>
      /\(\s*\d+(?:[.,]\d+)?\s*(?:điểm|đ)\s*\)/i.test(readingQuestions[n] || '')
    ).length;
    if (explicitCount < 4) {
      questions.forEach((q) => {
        if (q.section === 'reading') {
          const def = QUESTION_DEFINITIONS.find((d) => d.id === q.id)!;
          q.maxScore = def.defaultMaxScore;
        }
      });
    }
  }

  return { readingPassage, questions };
}

interface AiDocSplitResponse {
  declaredExamCountInTitle: number;
  summary: string;
  warnings: string[];
  exams: Array<{
    examNumber: number;
    title: string;
    examStartLine: number;
    examEndLine: number;
    rubricStartLine: number;
    rubricEndLine: number;
    warnings: string[];
  }>;
}

/**
 * Use Gemini AI to analyze the numbered Word document lines and return exact
 * line boundaries for every exam and its corresponding rubric/answer key.
 * Slicing the original lines guarantees 100% verbatim preservation with zero paraphrasing.
 */
async function analyzeDocxWithGemini(
  lines: string[],
  fallbackDeclaredCount: number | null
): Promise<WordParseResult | null> {
  let apiKeys: string[];
  try {
    apiKeys = getGeminiApiKeys();
  } catch {
    return null;
  }

  const numberedDoc = lines.map((line, idx) => `L${idx + 1}: ${line}`).join('\n');

  const prompt = `Bạn là chuyên gia phân tích cấu trúc đề thi môn Ngữ văn THCS (Việt Nam).
Dưới đây là toàn bộ nội dung trích xuất từ tệp Word (.docx) của giáo viên, mỗi dòng được đánh số L1 đến L${lines.length}.

NHIỆM VỤ:
Hãy đọc toàn bộ tài liệu và XÁC ĐỊNH CHÍNH XÁC PHẠM VI DÒNG (examStartLine..examEndLine và rubricStartLine..rubricEndLine) để tách từng ĐỀ ÔN LUYỆN / ĐỀ THI và HƯỚNG DẪN CHẤM / ĐÁP ÁN tương ứng.

QUY TẮC NGHIÊM NGẶT:
1. Bỏ qua phần lý thuyết / đề cương ôn tập chung ở đầu tài liệu (nếu có); chỉ tách các ĐỀ THỰC TẾ.
2. Không tự bịa thêm đề hoặc đáp án không có trong tài liệu.
3. Đề và Hướng dẫn chấm có thể nằm xen kẽ (Đề 1 -> Đáp án/Hướng dẫn chấm 1 -> Đề 2 -> Đáp án 2...) HOẶC nằm tách riêng (tất cả Đề 1..N trước, sau đó mới tới phần Hướng dẫn chấm cho Đề 1..N). Hãy ghép ĐÚNG Hướng dẫn chấm với ĐÚNG số đề tương ứng!
4. examStartLine..examEndLine phải bao trọn NGUYÊN VĂN đề thi (tiêu đề đề, Phần I Đọc hiểu, ngữ liệu/đoạn trích/khổ thơ, chú thích tác giả, nguồn trích dẫn, tất cả câu hỏi, thang điểm, Phần II Viết) và KHÔNG lẫn phần Hướng dẫn chấm vào đề thi.
5. rubricStartLine..rubricEndLine phải bao trọn NGUYÊN VĂN Hướng dẫn chấm / Đáp án / Biểu điểm của đề đó (kể cả các dòng bảng biểu có dấu |). Nếu một đề KHÔNG có hướng dẫn chấm trong tệp, đặt rubricStartLine = 0 và rubricEndLine = 0.
6. Nếu tiêu đề hoặc lời giới thiệu tài liệu ghi số lượng đề (ví dụ "Bộ 8 đề ôn luyện...") hãy ghi vào declaredExamCountInTitle (nếu không ghi thì đặt 0). Nếu số lượng ghi ở tiêu đề khác với số đề thực tế, ghi rõ cảnh báo vào mảng warnings.
7. Đánh số examNumber theo đúng thứ tự thực tế trong tài liệu (1, 2, 3...).

=== NỘI DUNG TỆP WORD ĐÃ ĐÁNH SỐ DÒNG (TỔNG ${lines.length} DÒNG) ===
${numberedDoc}`;

  let response: { text?: string } | undefined;
  let lastDocErr: unknown;
  for (const key of apiKeys) {
    const ai = createAiClientForKey(key);
    try {
      response = await ai.models.generateContent({
        model: GEMINI_DOC_MODEL,
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              declaredExamCountInTitle: {
                type: Type.INTEGER,
                description: 'Số lượng đề ghi trên tiêu đề tài liệu (0 nếu không nêu rõ).',
              },
              summary: {
                type: Type.STRING,
                description: 'Tóm tắt ngắn gọn bằng tiếng Việt về cấu trúc tài liệu và kết quả tách.',
              },
              warnings: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              exams: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    examNumber: { type: Type.INTEGER },
                    title: { type: Type.STRING },
                    examStartLine: { type: Type.INTEGER },
                    examEndLine: { type: Type.INTEGER },
                    rubricStartLine: { type: Type.INTEGER },
                    rubricEndLine: { type: Type.INTEGER },
                    warnings: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                  },
                  required: [
                    'examNumber',
                    'title',
                    'examStartLine',
                    'examEndLine',
                    'rubricStartLine',
                    'rubricEndLine',
                    'warnings',
                  ],
                },
              },
            },
            required: ['declaredExamCountInTitle', 'summary', 'warnings', 'exams'],
          },
        },
      });
      lastDocErr = undefined;
      break;
    } catch (err) {
      lastDocErr = err;
      const msg = err instanceof Error ? err.message : String(err || '');
      if (!/429|503|RESOURCE_EXHAUSTED|UNAVAILABLE|quota|rate.?limit/i.test(msg)) {
        throw err;
      }
    }
  }
  if (lastDocErr || !response) {
    throw lastDocErr instanceof Error ? lastDocErr : new Error('Không thể gọi AI tách đề từ tệp Word.');
  }

  const parsed = JSON.parse((response.text || '{}').trim()) as AiDocSplitResponse;
  if (!Array.isArray(parsed.exams) || parsed.exams.length === 0) {
    return null;
  }

  const totalLines = lines.length;
  const usedNumbers = new Set<number>();
  const exams: ParsedExamEntry[] = [];
  const docWarnings: string[] = Array.isArray(parsed.warnings)
    ? parsed.warnings.filter((w) => typeof w === 'string' && w.trim().length > 0)
    : [];

  for (let idx = 0; idx < parsed.exams.length; idx++) {
    const item = parsed.exams[idx];
    let examNum = Number(item.examNumber);
    if (!Number.isInteger(examNum) || examNum < 1 || examNum > 50 || usedNumbers.has(examNum)) {
      examNum = idx + 1;
      while (usedNumbers.has(examNum)) examNum += 1;
    }
    usedNumbers.add(examNum);

    const eStart = Math.max(1, Math.min(totalLines, Math.floor(Number(item.examStartLine) || 1)));
    const eEnd = Math.max(eStart, Math.min(totalLines, Math.floor(Number(item.examEndLine) || eStart)));
    const examText = lines.slice(eStart - 1, eEnd).join('\n').trim();
    if (examText.length < 60) {
      continue;
    }

    let rubricText = '';
    const rStart = Math.floor(Number(item.rubricStartLine) || 0);
    const rEnd = Math.floor(Number(item.rubricEndLine) || 0);
    if (rStart >= 1 && rStart <= totalLines && rEnd >= rStart) {
      const clampedREnd = Math.min(totalLines, rEnd);
      rubricText = lines.slice(rStart - 1, clampedREnd).join('\n').trim();
    }

    const { readingPassage, questions } = extractQuestionsFromExamText(examText);
    const hasRubric = rubricText.length >= 30;
    const examWarnings: string[] = Array.isArray(item.warnings)
      ? item.warnings.filter((w) => typeof w === 'string' && w.trim().length > 0)
      : [];

    if (!hasRubric) {
      examWarnings.push(`Đề ${examNum} chưa tìm thấy Hướng dẫn chấm tương ứng trong tệp Word.`);
    }

    const cleanTitle =
      (item.title || '').trim() || `Đề ôn luyện số ${String(examNum).padStart(2, '0')}`;

    exams.push({
      examNumber: examNum,
      id: `de-${String(examNum).padStart(2, '0')}`,
      title: cleanTitle,
      fullText: examText,
      readingPassage,
      questions,
      rubricText,
      hasRubric,
      isValid: examText.length >= 100 && hasRubric,
      warnings: examWarnings,
    });
  }

  if (exams.length === 0) {
    return null;
  }

  exams.sort((a, b) => a.examNumber - b.examNumber);

  const aiDeclared =
    Number.isInteger(parsed.declaredExamCountInTitle) && parsed.declaredExamCountInTitle > 0
      ? parsed.declaredExamCountInTitle
      : fallbackDeclaredCount;

  if (aiDeclared !== null && aiDeclared !== exams.length) {
    const mismatchMsg = `Mâu thuẫn số lượng đề: Tiêu đề tài liệu ghi ${aiDeclared} đề nhưng AI trích xuất được ${exams.length} đề thực tế.`;
    if (!docWarnings.some((w) => w.includes(String(aiDeclared)))) {
      docWarnings.push(mismatchMsg);
    }
  }

  return {
    declaredExamCountInTitle: aiDeclared,
    exams,
    warnings: docWarnings,
    rawTextLength: lines.join('\n').length,
    analysisMode: 'ai',
    aiSummary:
      (parsed.summary || '').trim() ||
      `AI đã phân tích và tách nguyên văn ${exams.length} đề ôn luyện cùng ${exams.filter((e) => e.hasRubric).length} hướng dẫn chấm.`,
  };
}

/**
 * Deterministic fallback parser when Gemini API is unavailable.
 */
function parseExamsWithRegexFallback(
  lines: string[],
  declaredExamCountInTitle: number[],
  baseWarnings: string[]
): WordParseResult {
  const warnings = [...baseWarnings];
  const declared = declaredExamCountInTitle[0] ?? null;

  const examHeaderRegex =
    /^\s*(?:ĐỀ(?:\s+(?:ÔN\s*LUYỆN|ÔN\s*TẬP|KIỂM\s*TRA|THAM\s*KHẢO|MINH\s*HỌA|LUYỆN\s*TẬP))?(?:\s+SỐ)?)\s*0?(\d{1,2})(?:\s*[:.\-–—]|\s*$)/i;

  const rubricHeaderRegex =
    /^\s*(?:(?:PHẦN\s*[A-Z0-9]+\s*[:.\-–—]\s*)?(?:HƯỚNG\s*DẪN\s*CHẤM|ĐÁP\s*ÁN(?:\s*(?:VÀ|[-–—&])\s*(?:HƯỚNG\s*DẪN\s*CHẤM|BIỂU\s*ĐIỂM))?|BIỂU\s*ĐIỂM(?:\s*CHẤM)?))(?:\s+(?:ĐỀ(?:\s+(?:ÔN\s*LUYỆN|ÔN\s*TẬP|SỐ))?\s*0?(\d{1,2})))?/i;

  interface Marker {
    lineIndex: number;
    kind: 'exam' | 'rubric_section' | 'rubric_exam';
    examNumber: number | null;
    lineText: string;
  }

  const markers: Marker[] = [];
  let inGlobalRubricZone = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.length > 130) continue;

    const rMatch = rubricHeaderRegex.exec(trimmed);
    if (rMatch) {
      const explicitNum = rMatch[1] ? parseInt(rMatch[1], 10) : null;
      const trailingNumMatch = trimmed.match(/ĐỀ(?:\s+\S+){0,3}?\s*0?(\d{1,2})\b/i);
      const num = explicitNum ?? (trailingNumMatch ? parseInt(trailingNumMatch[1], 10) : null);

      if (num !== null) {
        markers.push({ lineIndex: i, kind: 'rubric_exam', examNumber: num, lineText: trimmed });
      } else {
        markers.push({ lineIndex: i, kind: 'rubric_section', examNumber: null, lineText: trimmed });
      }
      continue;
    }

    const eMatch = examHeaderRegex.exec(trimmed);
    if (eMatch) {
      const num = parseInt(eMatch[1], 10);
      if (num >= 1 && num <= 30) {
        const prevMarker = markers[markers.length - 1];
        const alreadySawExamNum = markers.some((mk) => mk.kind === 'exam' && mk.examNumber === num);
        if (
          inGlobalRubricZone ||
          (prevMarker && prevMarker.kind === 'rubric_section' && alreadySawExamNum) ||
          alreadySawExamNum
        ) {
          inGlobalRubricZone = true;
          markers.push({ lineIndex: i, kind: 'rubric_exam', examNumber: num, lineText: trimmed });
        } else {
          markers.push({ lineIndex: i, kind: 'exam', examNumber: num, lineText: trimmed });
        }
      }
    }
  }

  const examTexts = new Map<number, { title: string; text: string }>();
  const rubricTexts = new Map<number, string>();

  for (let i = 0; i < markers.length; i++) {
    const curr = markers[i];
    const nextLineIndex = i + 1 < markers.length ? markers[i + 1].lineIndex : lines.length;
    const blockText = lines.slice(curr.lineIndex, nextLineIndex).join('\n').trim();

    if (curr.kind === 'exam' && curr.examNumber !== null) {
      const cleanTitle =
        curr.lineText.length >= 4
          ? curr.lineText
          : `Đề ôn luyện số ${String(curr.examNumber).padStart(2, '0')}`;
      if (!examTexts.has(curr.examNumber)) {
        examTexts.set(curr.examNumber, { title: cleanTitle, text: blockText });
      }
    } else if (curr.kind === 'rubric_exam' && curr.examNumber !== null) {
      const existing = rubricTexts.get(curr.examNumber);
      rubricTexts.set(curr.examNumber, existing ? `${existing}\n\n${blockText}` : blockText);
    } else if (curr.kind === 'rubric_section') {
      const nextMarker = markers[i + 1];
      if (nextMarker && nextMarker.kind === 'rubric_exam') {
        continue;
      }
      let targetExamNum: number | null = null;
      for (let j = i - 1; j >= 0; j--) {
        if (markers[j].kind === 'exam' && markers[j].examNumber !== null) {
          targetExamNum = markers[j].examNumber;
          break;
        }
      }
      if (targetExamNum !== null) {
        const existing = rubricTexts.get(targetExamNum);
        rubricTexts.set(targetExamNum, existing ? `${existing}\n\n${blockText}` : blockText);
      }
    }
  }

  const sortedNumbers = Array.from(examTexts.keys()).sort((a, b) => a - b);
  const exams: ParsedExamEntry[] = sortedNumbers.map((num) => {
    const entry = examTexts.get(num)!;
    const rubric = (rubricTexts.get(num) || '').trim();
    const { readingPassage, questions } = extractQuestionsFromExamText(entry.text);
    const examWarnings: string[] = [];

    const hasRubric = rubric.length >= 30;
    if (!hasRubric) {
      examWarnings.push(`Đề ${num} chưa tìm thấy Hướng dẫn chấm tương ứng trong tệp Word.`);
    }
    if (entry.text.length < 150) {
      examWarnings.push(`Nội dung Đề ${num} quá ngắn, vui lòng kiểm tra lại định dạng gốc.`);
    }

    return {
      examNumber: num,
      id: `de-${String(num).padStart(2, '0')}`,
      title: entry.title,
      fullText: entry.text,
      readingPassage,
      questions,
      rubricText: rubric,
      hasRubric,
      isValid: entry.text.length >= 100 && hasRubric,
      warnings: examWarnings,
    };
  });

  if (exams.length === 0) {
    warnings.push(
      'Không nhận diện được các mốc tiêu đề đề thi trong tệp Word. Vui lòng kiểm tra lại cấu trúc tệp hoặc cấu hình GEMINI_API_KEY để AI phân tích.'
    );
  }

  if (declared !== null && declared !== exams.length) {
    warnings.push(
      `Mâu thuẫn số lượng đề: Tiêu đề tài liệu ghi ${declared} đề nhưng hệ thống chỉ trích xuất được ${exams.length} đề thực tế.`
    );
  }

  return {
    declaredExamCountInTitle: declared,
    exams,
    warnings,
    rawTextLength: lines.join('\n').length,
    analysisMode: 'fallback',
    aiSummary: `Trích xuất theo cấu trúc tiêu đề được ${exams.length} đề và ${exams.filter((e) => e.hasRubric).length} hướng dẫn chấm.`,
  };
}

/**
 * Primary Word (.docx) importer: extracts exact structured text via mammoth,
 * then invokes Gemini AI to intelligently separate all exams and rubrics
 * by exact line boundaries (preserving 100% verbatim source content).
 */
export async function parseExamsFromDocx(buffer: Buffer): Promise<WordParseResult> {
  const htmlResult = await mammoth.convertToHtml({ buffer });
  const structuredText = htmlToStructuredText(htmlResult.value || '');
  const baseWarnings: string[] = [];

  if (htmlResult.messages.length > 0) {
    const seriousWarnings = htmlResult.messages
      .filter((msg) => msg.type === 'warning' || msg.type === 'error')
      .slice(0, 5);
    for (const w of seriousWarnings) {
      baseWarnings.push(`Lưu ý đọc định dạng Word: ${w.message}`);
    }
  }

  const declaredCount = detectDeclaredExamCount(structuredText);

  if (!structuredText || structuredText.length < 80) {
    return {
      declaredExamCountInTitle: declaredCount,
      exams: [],
      warnings: ['Tệp Word không có nội dung văn bản đọc được hoặc tệp bị trống.'],
      rawTextLength: structuredText.length,
      analysisMode: 'fallback',
      aiSummary: '',
    };
  }

  const lines = structuredText.split('\n');

  // Step 1: Try AI-powered verbatim splitting first
  try {
    const aiResult = await analyzeDocxWithGemini(lines, declaredCount);
    if (aiResult && aiResult.exams.length > 0) {
      aiResult.warnings = [...baseWarnings, ...aiResult.warnings];
      return aiResult;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    baseWarnings.push(
      `Không thể dùng AI phân tích tự động (${msg.slice(0, 120)}); đã chuyển sang bộ tách theo tiêu đề.`
    );
  }

  // Step 2: Deterministic regex fallback
  return parseExamsWithRegexFallback(lines, declaredCount !== null ? [declaredCount] : [], baseWarnings);
}
