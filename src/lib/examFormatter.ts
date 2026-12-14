import type { PublicExam, QuestionId } from '../types.ts';
import { QUESTION_DEFINITIONS } from '../types.ts';

export interface ParsedExamQuestionBlock {
  id: QuestionId;
  section: 'reading' | 'writing';
  displayLabel: string;
  scoreLabel: string;
  bodyText: string;
  rawText: string;
}

export interface ParsedExamStructure {
  parsedCleanly: boolean;
  schoolLine: string;
  examHeading: string;
  subjectMeta: string;
  readingSectionTitle: string;
  readingIntro: string;
  isPoem: boolean;
  passageBlocks: string[][]; // array of stanzas (for poem) or single-line paragraphs (for prose)
  citationLine: string;
  footnoteLines: string[];
  readingQuestions: ParsedExamQuestionBlock[];
  writingSectionTitle: string;
  writingQuestions: ParsedExamQuestionBlock[];
  extraLines: string[];
}

const READING_HEADER_RE = /^(?:PHẦN\s+)?I\s*[\.\:\-–]\s*ĐỌC\s*HIỂU/i;
const WRITING_HEADER_RE = /^(?:PHẦN\s+)?II\s*[\.\:\-–]\s*(?:TẬP\s+LÀM\s+VĂN|VIẾT)/i;
const QUESTION_LINE_RE = /^(Câu\s+\d+)\s*(?:\(([^)]*điểm[^)]*)\))?\s*[\:\.\-–]?\s*(.*)$/i;
const FOOTER_END_RE = /^[-–—\s]*HẾT[-–—\s]*$/i;

function splitQuestionHeader(rawBlock: string, fallbackLabel: string, fallbackScore: number): {
  displayLabel: string;
  scoreLabel: string;
  bodyText: string;
} {
  const lines = rawBlock.split('\n');
  const firstLine = (lines[0] || '').trim();
  const rest = lines.slice(1).join('\n').trim();
  const match = firstLine.match(QUESTION_LINE_RE);
  if (match) {
    const label = match[1].trim();
    const score = match[2] ? match[2].trim() : `${fallbackScore.toFixed(1).replace('.', ',')} điểm`;
    const firstBody = (match[3] || '').trim();
    const bodyText = [firstBody, rest].filter(Boolean).join('\n');
    return {
      displayLabel: label,
      scoreLabel: score,
      bodyText: bodyText || rawBlock.trim(),
    };
  }
  return {
    displayLabel: fallbackLabel,
    scoreLabel: `${fallbackScore.toFixed(1).replace('.', ',')} điểm`,
    bodyText: rawBlock.trim(),
  };
}

function groupPoemStanzas(lines: string[]): string[][] {
  // If explicit blank lines exist, respect them first
  const hasBlankSeparator = lines.some((l) => l.trim() === '');
  if (hasBlankSeparator) {
    const stanzas: string[][] = [];
    let current: string[] = [];
    for (const l of lines) {
      if (l.trim() === '') {
        if (current.length > 0) {
          stanzas.push(current);
          current = [];
        }
      } else {
        current.push(l.trim());
      }
    }
    if (current.length > 0) stanzas.push(current);
    // If all verses landed in one 8/12/16-line block, split cleanly into 4-line stanzas when lines end with sentence punctuation
    if (stanzas.length === 1 && stanzas[0].length >= 8 && stanzas[0].length % 4 === 0) {
      const flat = stanzas[0];
      const chunked: string[][] = [];
      for (let i = 0; i < flat.length; i += 4) {
        chunked.push(flat.slice(i, i + 4));
      }
      return chunked;
    }
    return stanzas;
  }

  const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
  if (nonEmpty.length >= 8 && nonEmpty.length % 4 === 0) {
    const chunked: string[][] = [];
    for (let i = 0; i < nonEmpty.length; i += 4) {
      chunked.push(nonEmpty.slice(i, i + 4));
    }
    return chunked;
  }
  return nonEmpty.length > 0 ? [nonEmpty] : [];
}

/**
 * Parses an exam's verbatim fullText into clean display sections (masthead, reading passage/poem,
 * citation, footnotes, and individual Part I & Part II questions) without altering a single word.
 */
export function parseExamStructure(exam: PublicExam): ParsedExamStructure {
  const rawLines = (exam.fullText || '').replace(/\r\n?/g, '\n').split('\n');

  let readingIdx = -1;
  let writingIdx = -1;
  for (let i = 0; i < rawLines.length; i++) {
    const t = rawLines[i].trim();
    if (readingIdx === -1 && READING_HEADER_RE.test(t)) {
      readingIdx = i;
    } else if (writingIdx === -1 && WRITING_HEADER_RE.test(t)) {
      writingIdx = i;
    }
  }

  // Header lines before Part I
  const headerLines = (readingIdx > 0 ? rawLines.slice(0, readingIdx) : [])
    .map((l) => l.trim())
    .filter(Boolean);

  let schoolLine = 'Trường THCS Nam Cửa Việt';
  let examHeading = exam.title;
  let subjectMeta = 'Môn: Ngữ văn – Lớp 7 · Thời gian làm bài: 90 phút';

  for (const h of headerLines) {
    if (/^TRƯỜNG\s+/i.test(h)) {
      schoolLine = h;
    } else if (/^ĐỀ\s+/i.test(h)) {
      examHeading = h;
    } else if (/^Môn\s*:/i.test(h) || /Thời gian/i.test(h)) {
      subjectMeta = h.replace(/\s*\|\s*/g, ' · ');
    }
  }

  if (readingIdx === -1 || writingIdx === -1 || writingIdx <= readingIdx) {
    return {
      parsedCleanly: false,
      schoolLine,
      examHeading,
      subjectMeta,
      readingSectionTitle: 'I. ĐỌC HIỂU (4,0 điểm)',
      readingIntro: '',
      isPoem: false,
      passageBlocks: [],
      citationLine: '',
      footnoteLines: [],
      readingQuestions: QUESTION_DEFINITIONS.filter((d) => d.section === 'reading').map((d) => {
        const q = exam.questions.find((x) => x.id === d.id);
        return {
          id: d.id,
          section: 'reading',
          displayLabel: d.label,
          scoreLabel: `${(q?.maxScore ?? d.defaultMaxScore).toFixed(1).replace('.', ',')} điểm`,
          bodyText: q?.promptText || '',
          rawText: q?.promptText || '',
        };
      }),
      writingSectionTitle: 'II. VIẾT (6,0 điểm)',
      writingQuestions: QUESTION_DEFINITIONS.filter((d) => d.section === 'writing').map((d) => {
        const q = exam.questions.find((x) => x.id === d.id);
        return {
          id: d.id,
          section: 'writing',
          displayLabel: d.label,
          scoreLabel: `${(q?.maxScore ?? d.defaultMaxScore).toFixed(1).replace('.', ',')} điểm`,
          bodyText: q?.promptText || '',
          rawText: q?.promptText || '',
        };
      }),
      extraLines: [],
    };
  }

  const readingSectionTitle = rawLines[readingIdx].trim();
  const writingSectionTitle = rawLines[writingIdx].trim();

  // Split Part I into passage area and reading questions
  const part1Lines = rawLines.slice(readingIdx + 1, writingIdx);
  let firstQ1Idx = -1;
  for (let i = 0; i < part1Lines.length; i++) {
    if (/^Câu\s*1\b/i.test(part1Lines[i].trim())) {
      firstQ1Idx = i;
      break;
    }
  }

  const passageAreaLines = firstQ1Idx !== -1 ? part1Lines.slice(0, firstQ1Idx) : part1Lines;
  const part1QuestionLines = firstQ1Idx !== -1 ? part1Lines.slice(firstQ1Idx) : [];

  // Extract reading intro, citation, footnotes, and body
  let readingIntro = '';
  let citationLine = '';
  const footnoteLines: string[] = [];
  const bodyLines: string[] = [];

  for (let i = 0; i < passageAreaLines.length; i++) {
    const trimmed = passageAreaLines[i].trim();
    if (!trimmed) {
      if (bodyLines.length > 0 && footnoteLines.length === 0) {
        bodyLines.push('');
      }
      continue;
    }
    if (
      !readingIntro &&
      bodyLines.length === 0 &&
      /^Đọc\s+(?:ngữ liệu|đoạn|văn bản|bài thơ)/i.test(trimmed)
    ) {
      readingIntro = trimmed;
      continue;
    }
    if (/^Chú\s*thích\s*[:\.]/i.test(trimmed) || footnoteLines.length > 0) {
      footnoteLines.push(trimmed);
      continue;
    }
    if (/^\((?:Trích|Theo|Nguồn)\b/i.test(trimmed) && !citationLine) {
      citationLine = trimmed;
      continue;
    }
    bodyLines.push(trimmed);
  }

  // Trim trailing blank lines in bodyLines
  while (bodyLines.length > 0 && bodyLines[bodyLines.length - 1] === '') {
    bodyLines.pop();
  }

  const nonEmptyBody = bodyLines.filter((l) => l.trim().length > 0);
  const avgLineLen =
    nonEmptyBody.length > 0
      ? nonEmptyBody.reduce((acc, l) => acc + l.length, 0) / nonEmptyBody.length
      : 0;
  const isPoem =
    /\bThơ\b/i.test(readingIntro) ||
    (nonEmptyBody.length >= 6 && avgLineLen > 0 && avgLineLen < 42);

  const passageBlocks: string[][] = isPoem
    ? groupPoemStanzas(bodyLines)
    : nonEmptyBody.map((p) => [p]);

  // Group Part I questions into reading_1..reading_4
  const readingQuestionIds: QuestionId[] = ['reading_1', 'reading_2', 'reading_3', 'reading_4'];
  const readingBuckets: string[][] = [];
  let currentBucket: string[] = [];

  for (const line of part1QuestionLines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^Câu\s+[1-4]\b/i.test(trimmed)) {
      if (currentBucket.length > 0) {
        readingBuckets.push(currentBucket);
      }
      currentBucket = [trimmed];
    } else if (currentBucket.length > 0) {
      currentBucket.push(trimmed);
    }
  }
  if (currentBucket.length > 0) {
    readingBuckets.push(currentBucket);
  }

  const readingQuestions: ParsedExamQuestionBlock[] = readingQuestionIds.map((qId, idx) => {
    const def = QUESTION_DEFINITIONS.find((d) => d.id === qId)!;
    const examQ = exam.questions.find((q) => q.id === qId);
    const raw = readingBuckets[idx]?.join('\n') || examQ?.promptText || '';
    const parsed = splitQuestionHeader(raw, def.label, examQ?.maxScore ?? def.defaultMaxScore);
    return {
      id: qId,
      section: 'reading',
      displayLabel: parsed.displayLabel,
      scoreLabel: parsed.scoreLabel,
      bodyText: parsed.bodyText,
      rawText: raw,
    };
  });

  // Group Part II questions into writing_paragraph & writing_essay
  const part2Lines = rawLines
    .slice(writingIdx + 1)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !FOOTER_END_RE.test(l));

  const writingBuckets: string[][] = [];
  let curW: string[] = [];
  for (const line of part2Lines) {
    if (/^Câu\s+[1-2]\b/i.test(line)) {
      if (curW.length > 0) writingBuckets.push(curW);
      curW = [line];
    } else if (curW.length > 0) {
      curW.push(line);
    } else {
      curW = [line];
    }
  }
  if (curW.length > 0) writingBuckets.push(curW);

  const writingIds: QuestionId[] = ['writing_paragraph', 'writing_essay'];
  const writingQuestions: ParsedExamQuestionBlock[] = writingIds.map((qId, idx) => {
    const def = QUESTION_DEFINITIONS.find((d) => d.id === qId)!;
    const examQ = exam.questions.find((q) => q.id === qId);
    const raw = writingBuckets[idx]?.join('\n') || examQ?.promptText || '';
    const parsed = splitQuestionHeader(
      raw,
      idx === 0 ? 'Câu 1 (Viết đoạn văn)' : 'Câu 2 (Viết bài văn)',
      examQ?.maxScore ?? def.defaultMaxScore
    );
    return {
      id: qId,
      section: 'writing',
      displayLabel: parsed.displayLabel,
      scoreLabel: parsed.scoreLabel,
      bodyText: parsed.bodyText,
      rawText: raw,
    };
  });

  const parsedCleanly =
    readingQuestions.every((q) => q.bodyText.trim().length > 0) &&
    writingQuestions.every((q) => q.bodyText.trim().length > 0);

  return {
    parsedCleanly,
    schoolLine,
    examHeading,
    subjectMeta,
    readingSectionTitle,
    readingIntro,
    isPoem,
    passageBlocks,
    citationLine,
    footnoteLines,
    readingQuestions,
    writingSectionTitle,
    writingQuestions,
    extraLines: [],
  };
}
