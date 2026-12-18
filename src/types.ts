export type ClassName = string;

export const GRADE_LEVELS = [6, 7, 8, 9] as const;
export type GradeLevel = number;

export interface ClassInfo {
  name: string;
  gradeLevel: GradeLevel;
  studentCount: number;
  sourceFilename: string | null;
  sortOrder: number;
}

export type QuestionId =
  | 'reading_1'
  | 'reading_2'
  | 'reading_3'
  | 'reading_4'
  | 'writing_paragraph'
  | 'writing_essay';

export interface QuestionMeta {
  id: QuestionId;
  section: 'reading' | 'writing';
  sectionLabel: string;
  label: string;
  shortLabel: string;
  defaultMaxScore: number;
}

export const QUESTION_DEFINITIONS: QuestionMeta[] = [
  {
    id: 'reading_1',
    section: 'reading',
    sectionLabel: 'PHẦN I. ĐỌC HIỂU (4,0 điểm)',
    label: 'Câu 1',
    shortLabel: 'ĐH Câu 1',
    defaultMaxScore: 1.0,
  },
  {
    id: 'reading_2',
    section: 'reading',
    sectionLabel: 'PHẦN I. ĐỌC HIỂU (4,0 điểm)',
    label: 'Câu 2',
    shortLabel: 'ĐH Câu 2',
    defaultMaxScore: 1.0,
  },
  {
    id: 'reading_3',
    section: 'reading',
    sectionLabel: 'PHẦN I. ĐỌC HIỂU (4,0 điểm)',
    label: 'Câu 3',
    shortLabel: 'ĐH Câu 3',
    defaultMaxScore: 1.0,
  },
  {
    id: 'reading_4',
    section: 'reading',
    sectionLabel: 'PHẦN I. ĐỌC HIỂU (4,0 điểm)',
    label: 'Câu 4',
    shortLabel: 'ĐH Câu 4',
    defaultMaxScore: 1.0,
  },
  {
    id: 'writing_paragraph',
    section: 'writing',
    sectionLabel: 'PHẦN II. VIẾT (6,0 điểm)',
    label: 'Câu 1: Viết đoạn văn (khoảng 150 chữ)',
    shortLabel: 'Viết đoạn',
    defaultMaxScore: 2.0,
  },
  {
    id: 'writing_essay',
    section: 'writing',
    sectionLabel: 'PHẦN II. VIẾT (6,0 điểm)',
    label: 'Câu 2: Viết bài văn (khoảng 500 chữ)',
    shortLabel: 'Viết bài',
    defaultMaxScore: 4.0,
  },
];

export interface ExamQuestion {
  id: QuestionId;
  section: 'reading' | 'writing';
  label: string;
  promptText: string;
  maxScore: number;
}

export interface PublicExam {
  id: string;
  gradeLevel: GradeLevel;
  examNumber: number;
  title: string;
  fullText: string;
  readingPassage: string;
  questions: ExamQuestion[];
  isValid: boolean;
  hasRubric: boolean;
}

export interface TeacherExam extends PublicExam {
  rubricText: string;
  sourceFilename: string;
  updatedAt: string;
}

export interface StudentRecord {
  id: number;
  className: ClassName;
  orderIndex: number;
  fullName: string;
}

export interface IntegrityIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

export interface IntegrityReport {
  examsExtracted: number;
  validExamsCount: number;
  rubricsExtracted: number;
  declaredExamCountInTitle: number | null;
  students7A5: number;
  students7A6: number;
  classes: ClassInfo[];
  wordFilename: string | null;
  excel7A5Filename: string | null;
  excel7A6Filename: string | null;
  isReadyForActivation: boolean;
  isConfirmedActive: boolean;
  confirmedAt: string | null;
  confirmedBy: string | null;
  issues: IntegrityIssue[];
}

export type SubmissionAttachmentScope = QuestionId | 'full_submission';

export interface SubmissionImageMeta {
  id: string;
  questionId: SubmissionAttachmentScope;
  pageOrder: number;
  mimeType: string;
  sizeBytes: number;
  originalName?: string;
  url: string;
  driveFileId?: string;
  storageProvider?: 'google_drive' | 'firestore_fallback' | 'firestore';
}

export interface OcrQuestionResult {
  questionId: QuestionId;
  status: 'empty' | 'ok' | 'partial_unclear' | 'failed';
  typedText: string;
  ocrText: string;
  combinedAnswer: string;
  perPageTexts: string[];
  uncertainSegments: string[];
  needsTeacherImageCheck: boolean;
}

export interface OcrResult {
  status: 'ok' | 'warning' | 'failed';
  warnings: string[];
  needsTeacherImageCheck: boolean;
  byQuestion: Record<QuestionId, OcrQuestionResult>;
}

export interface CriterionGrade {
  name: string;
  maxScore: number;
  score: number;
  evidence: string;
  comment: string;
}

export interface QuestionGrade {
  questionId: QuestionId;
  label: string;
  maxScore: number;
  score: number;
  criteria: CriterionGrade[];
  strengths: string;
  improvements: string;
  suggestion: string;
}

export interface GradingResult {
  student: {
    class: ClassName;
    fullName: string;
  };
  exam: {
    examId: string;
    examTitle: string;
  };
  ocr: {
    status: string;
    warnings: string[];
    needsTeacherImageCheck: boolean;
  };
  scores: {
    reading: number;
    paragraph: number;
    essay: number;
    rawTotal: number;
    total: number;
  };
  questions: QuestionGrade[];
  summary: {
    strengths: string;
    mistakes: string;
    studySuggestions: string;
    encouragement: string;
  };
  reviewStatus: string;
}

export type SubmissionStatus =
  | 'pending_ocr'
  | 'ocr_processing'
  | 'reconstructing'
  | 'grading'
  | 'generating_feedback'
  | 'awaiting_confirmation'
  | 'needs_teacher_review'
  | 'confirmed'
  | 'synced_from_sheet'
  | 'error';

export type SubmissionStorageMode = 'firestore' | 'sheets_fallback' | 'synced_from_sheets';

export interface DriveGradingPdfMeta {
  fileId: string;
  fileName: string;
  url: string;
  viewUrl: string;
  downloadUrl: string;
  sizeBytes: number;
  savedAt: string;
}

export interface SubmissionDetail {
  id: string;
  studentId: number;
  className: ClassName;
  studentName: string;
  examId: string;
  examTitle: string;
  status: SubmissionStatus;
  progressStep: number;
  progressMessage: string;
  submittedAt: string;
  durationUsedSec: number;
  typedAnswers: Record<QuestionId, string>;
  images: SubmissionImageMeta[];
  imageUrls?: string[];
  imageFileIds?: string[];
  driveFolderUrl?: string | null;
  pdfUrl?: string | null;
  pdfFileId?: string | null;
  storageMode?: SubmissionStorageMode;
  storageRepo?: 'google_drive' | 'firestore' | 'mixed' | 'none';
  ocrResult: OcrResult | null;
  aiResult: GradingResult | null;
  teacherAdjustedResult: GradingResult | null;
  aiScores: {
    reading: number | null;
    paragraph: number | null;
    essay: number | null;
    total: number | null;
  };
  officialScores: {
    reading: number | null;
    paragraph: number | null;
    essay: number | null;
    total: number | null;
  };
  teacherPrivateNote?: string;
  confirmedBy: string | null;
  confirmedAt: string | null;
  adjustmentReason: string | null;
  errorMessage: string | null;
  aiRetryPending?: boolean;
  aiRetryCount?: number;
  nextAiRetryAt?: string | null;
  lastAiRetryAt?: string | null;
  pendingImageCount?: number;
  rubricText?: string;
  examFullText?: string;
  gradingPdf?: DriveGradingPdfMeta | null;
}

export interface GradebookRow {
  stt: number;
  studentId: number;
  fullName: string;
  className: ClassName;
  submissionId: string | null;
  submissionStatus: SubmissionStatus | null;
  aiScore: number | null;
  officialScore: number | null;
  displayStatus: 'Chưa thi' | 'Đang chấm' | 'Chờ xác nhận' | 'Đã xác nhận' | 'Cần GV kiểm tra';
  submittedAt: string | null;
  confirmedAt: string | null;
}

export interface SummaryGradebookRow {
  stt: number;
  studentId: number;
  fullName: string;
  className: ClassName;
  scoresByExam: Record<string, number | null>;
}

export interface ClassExamStats {
  totalStudents: number;
  submittedCount: number;
  notSubmittedCount: number;
  gradingCount: number;
  awaitingConfirmationCount: number;
  confirmedCount: number;
  averageOfficialScore: number | null;
  highestOfficialScore: number | null;
  lowestOfficialScore: number | null;
}

export interface GradeHistoryEntry {
  id: number;
  submissionId: string;
  action: string;
  aiTotal: number | null;
  previousOfficialTotal: number | null;
  newOfficialTotal: number | null;
  actor: string;
  reason: string | null;
  createdAt: string;
}

export interface AuditLogEntry {
  id: number;
  actorType: 'teacher' | 'student' | 'system';
  actorName: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: string | null;
  createdAt: string;
}

export interface AnalyticsSummary {
  byClass: Array<{
    className: ClassName;
    gradeLevel: GradeLevel;
    totalStudents: number;
    submittedCount: number;
    confirmedCount: number;
    averageOfficialScore: number | null;
  }>;
  byExam: Array<{
    examId: string;
    gradeLevel: GradeLevel;
    examTitle: string;
    submittedCount: number;
    confirmedCount: number;
    averageOfficialScore: number | null;
  }>;
  bySection: {
    readingAvg: number | null;
    paragraphAvg: number | null;
    essayAvg: number | null;
  };
  commonWeakQuestions: Array<{
    questionId: QuestionId;
    label: string;
    averageRatio: number;
    averageScore: number;
    maxScore: number;
    sampleCount: number;
    frequentIssues: string[];
  }>;
}
