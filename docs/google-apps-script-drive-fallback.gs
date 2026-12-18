/**
 * GOOGLE APPS SCRIPT — KHO LƯU TRỮ GOOGLE DRIVE & GOOGLE SHEETS DỰ PHÒNG (UNIFIED v2.2)
 * Dự án: Hệ thống Luyện tập & AI Chấm bài Ngữ văn THCS — Trường THCS Nam Cửa Việt
 *
 * HƯỚNG DẪN TRIỂN KHAI:
 * 1. Mở Google Sheets -> Tiện ích mở rộng (Extensions) -> Apps Script.
 *    (Hoặc mở https://script.google.com trên tài khoản Gmail kho lưu trữ -> Tạo dự án mới).
 * 2. Dán toàn bộ mã này vào Code.gs và Lưu (Ctrl+S).
 * 3. Bấm "Triển khai" (Deploy) -> "Quản lý các bản triển khai" (hoặc Triển khai mới) -> "Ứng dụng web" (Web app):
 *    - Thực thi dưới danh nghĩa (Execute as): Tôi (Me)
 *    - Ai có quyền truy cập (Who has access): Bất kỳ ai (Anyone)
 * 4. Cấp quyền Google Drive & Google Sheets -> Copy URL .../exec.
 *
 * Cấu trúc thư mục tự động trên Google Drive:
 *   Kho_Bai_Lam_NguVan7/
 *     ├── [MaDe_Hoac_TenDe]/
 *     │     └── [Ten_Lop]/
 *     │           ├── [HoTen]_[Timestamp]_trang1.jpg
 *     │           └── [HoTen]_[Timestamp]_TronBoChamBai.pdf
 *     └── _HeThong_DuLieu/ (chỉ mục dự phòng & bảng điểm CSV)
 */

const ROOT_FOLDER_NAME = "Kho_Bai_Lam_NguVan7";
const SHEET_NAME = "FallbackSubmissions";
const SYSTEM_SUBFOLDER_NAME = "_HeThong_DuLieu";
const INDEX_FILE_NAME = "submissions_index.json";
const CSV_FILE_NAME = "BangDiem_KhoDrive.csv";
const FOLDER_PROP_KEY = "NGUVAN_ROOT_FOLDER_ID_V2";
const SHEET_PROP_KEY = "NGUVAN_FALLBACK_SHEET_ID";

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function sanitizeSegment(name, fallback) {
  const cleaned = String(name || fallback || "Khac")
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || (fallback || "Khac");
}

function getOrCreateFolder(parent, name) {
  const safeName = sanitizeSegment(name, "Khac");
  const folders = parent.getFoldersByName(safeName);
  while (folders.hasNext()) {
    const f = folders.next();
    if (!f.isTrashed()) return f;
  }
  return parent.createFolder(safeName);
}

function getOrCreateRootFolder(preferredName) {
  const targetName = sanitizeSegment(preferredName || ROOT_FOLDER_NAME, ROOT_FOLDER_NAME);
  const props = PropertiesService.getScriptProperties();
  if (targetName === ROOT_FOLDER_NAME) {
    const cachedId = props.getProperty(FOLDER_PROP_KEY);
    if (cachedId) {
      try {
        const existing = DriveApp.getFolderById(cachedId);
        if (existing && !existing.isTrashed()) return existing;
      } catch (e) {}
    }
  }
  const iter = DriveApp.getFoldersByName(targetName);
  while (iter.hasNext()) {
    const f = iter.next();
    if (!f.isTrashed()) {
      if (targetName === ROOT_FOLDER_NAME) props.setProperty(FOLDER_PROP_KEY, f.getId());
      return f;
    }
  }
  const created = DriveApp.createFolder(targetName);
  if (targetName === ROOT_FOLDER_NAME) props.setProperty(FOLDER_PROP_KEY, created.getId());
  return created;
}

function getTargetFolder(examName, className, rootOverride) {
  const root = getOrCreateRootFolder(rootOverride || ROOT_FOLDER_NAME);
  const examLabel = sanitizeSegment(examName || "De_Chung", "De_Chung");
  const classLabel = sanitizeSegment(className || "Lop_Chung", "Lop_Chung");
  const examFolder = getOrCreateFolder(root, examLabel);
  return getOrCreateFolder(examFolder, classLabel);
}

function getSystemDataFolder(rootFolder) {
  return getOrCreateFolder(rootFolder, SYSTEM_SUBFOLDER_NAME);
}

function getFallbackSpreadsheet() {
  try {
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
  } catch (e) {}

  const props = PropertiesService.getScriptProperties();
  const cachedSheetId = props.getProperty(SHEET_PROP_KEY);
  if (cachedSheetId) {
    try {
      const opened = SpreadsheetApp.openById(cachedSheetId);
      if (opened) return opened;
    } catch (e) {}
  }

  const root = getOrCreateRootFolder(ROOT_FOLDER_NAME);
  const ssName = "NguVan7_FallbackSubmissions";
  const existingFiles = root.getFilesByName(ssName);
  while (existingFiles.hasNext()) {
    const file = existingFiles.next();
    if (!file.isTrashed()) {
      props.setProperty(SHEET_PROP_KEY, file.getId());
      return SpreadsheetApp.openById(file.getId());
    }
  }

  const created = SpreadsheetApp.create(ssName);
  const createdId = created.getId();
  props.setProperty(SHEET_PROP_KEY, createdId);
  try {
    const file = DriveApp.getFileById(createdId);
    file.moveTo(root);
  } catch (moveErr) {}
  return created;
}

function ensureFallbackSheet(ss) {
  const sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow([
      "submissionId",
      "submittedAt",
      "examId",
      "examName",
      "className",
      "studentName",
      "imageUrlsJson",
      "textAnswersJson",
      "driveFolderUrl",
      "synced"
    ]);
  }
  return sheet;
}

function upsertTextFile(folder, fileName, content, mimeType) {
  const iter = folder.getFilesByName(fileName);
  while (iter.hasNext()) {
    const existing = iter.next();
    if (!existing.isTrashed()) {
      existing.setContent(content);
      return existing;
    }
  }
  return folder.createFile(fileName, content, mimeType || MimeType.PLAIN_TEXT);
}

function readJsonFile(folder, fileName, fallbackVal) {
  const iter = folder.getFilesByName(fileName);
  while (iter.hasNext()) {
    const f = iter.next();
    if (!f.isTrashed()) {
      try {
        const raw = f.getBlob().getDataAsString("UTF-8");
        if (raw) return JSON.parse(raw);
      } catch (e) {
        return fallbackVal;
      }
    }
  }
  return fallbackVal;
}

function buildCompactIndexItem(sub) {
  return {
    id: String(sub.id || ""),
    studentDocId: sub.studentDocId || "",
    studentId: Number(sub.studentId) || 1,
    gradeLevel: Number(sub.gradeLevel) || 7,
    className: String(sub.className || ""),
    studentName: String(sub.studentName || ""),
    examId: String(sub.examId || ""),
    examTitle: String(sub.examTitle || ""),
    status: String(sub.status || "needs_teacher_review"),
    submittedAt: String(sub.submittedAt || ""),
    durationUsedSec: Number(sub.durationUsedSec) || 0,
    images: Array.isArray(sub.images) ? sub.images : [],
    gradingPdf: sub.gradingPdf || null,
    aiScores: sub.aiScores || { reading: null, paragraph: null, essay: null, total: null },
    officialScores: sub.officialScores || { reading: null, paragraph: null, essay: null, total: null },
    confirmedBy: sub.confirmedBy || null,
    confirmedAt: sub.confirmedAt || null,
    adjustmentReason: sub.adjustmentReason || null,
    errorMessage: sub.errorMessage || null,
    updatedAtIso: sub.updatedAtIso || new Date().toISOString(),
    storageRepo: "google_drive"
  };
}

function csvCell(val) {
  const s = val === null || val === undefined ? "" : String(val);
  return '"' + s.replace(/"/g, '""') + '"';
}

function writeGradebookCsv(rootFolder, indexList) {
  try {
    const header = [
      "STT", "Lop", "HoTen", "DeThi", "TrangThai",
      "DocHieu", "VietDoan", "VietBai", "TongDiem",
      "ThoiGianNop", "ThoiGianCham", "NguoiCham", "MaBaiNop"
    ];
    const lines = [header.map(csvCell).join(",")];
    for (let i = 0; i < indexList.length; i++) {
      const s = indexList[i];
      const sc = s.officialScores || {};
      lines.push([
        i + 1,
        s.className,
        s.studentName,
        s.examTitle,
        s.status === "confirmed" ? "Da xac nhan" : "Cho cham",
        sc.reading !== null && sc.reading !== undefined ? sc.reading : "",
        sc.paragraph !== null && sc.paragraph !== undefined ? sc.paragraph : "",
        sc.essay !== null && sc.essay !== undefined ? sc.essay : "",
        sc.total !== null && sc.total !== undefined ? sc.total : "",
        s.submittedAt,
        s.confirmedAt || "",
        s.confirmedBy || "",
        s.id
      ].map(csvCell).join(","));
    }
    const csvText = "\uFEFF" + lines.join("\r\n");
    upsertTextFile(rootFolder, CSV_FILE_NAME, csvText, "text/csv");
  } catch (e) {}
}

function getEffectiveOwnerHint() {
  try {
    return Session.getEffectiveUser().getEmail() || "";
  } catch (e) {
    return "";
  }
}

function handleGetFileById(fileId) {
  if (!fileId) return jsonResponse({ ok: false, error: "Thieu fileId." });
  const file = DriveApp.getFileById(fileId);
  if (!file || file.isTrashed()) {
    return jsonResponse({ ok: false, error: "Tep khong ton tai hoac da bi xoa." });
  }
  const blob = file.getBlob();
  const mimeType = blob.getContentType() || "image/jpeg";
  const bytes = blob.getBytes();
  const base64Data = Utilities.base64Encode(bytes);
  return jsonResponse({
    ok: true,
    fileId: file.getId(),
    fileName: file.getName(),
    mimeType: mimeType,
    sizeBytes: bytes.length,
    base64Data: base64Data,
    dataUrl: "data:" + mimeType + ";base64," + base64Data
  });
}

function handleGetFallbackSubmissions() {
  const ss = getFallbackSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet || sheet.getLastRow() <= 1) {
    return jsonResponse({ ok: true, items: [] });
  }

  const rows = sheet.getDataRange().getValues();
  const items = rows.slice(1)
    .map(function(r, idx) {
      let parsedImages = [];
      let parsedTextAnswers = {};
      try { parsedImages = JSON.parse(r[6] || "[]"); } catch (e) {}
      try { parsedTextAnswers = JSON.parse(r[7] || "{}"); } catch (e) {}
      return {
        rowIndex: idx + 2,
        submissionId: String(r[0] || ""),
        submittedAt: Number(r[1] || 0) || String(r[1] || ""),
        examId: String(r[2] || ""),
        examName: String(r[3] || ""),
        className: String(r[4] || ""),
        studentName: String(r[5] || ""),
        imageUrls: Array.isArray(parsedImages) ? parsedImages : [],
        textAnswers: parsedTextAnswers && typeof parsedTextAnswers === "object" ? parsedTextAnswers : {},
        driveFolderUrl: String(r[8] || ""),
        synced: String(r[9]).toUpperCase() === "TRUE"
      };
    })
    .filter(function(item) {
      return Boolean(item.submissionId) && !item.synced;
    });

  return jsonResponse({ ok: true, items: items });
}

function handleBinaryUpload(data, forcedMimeType) {
  const base64 = String(data.base64Data || "");
  if (!base64) {
    return jsonResponse({ ok: false, error: "Thieu du lieu base64Data." });
  }
  const cleanBase64 = base64.indexOf(",") >= 0 && base64.indexOf("data:") === 0
    ? base64.slice(base64.indexOf(",") + 1)
    : base64;
  const mimeType = forcedMimeType || String(data.mimeType || "image/jpeg");
  const isPdf = mimeType === "application/pdf";
  const fileName = sanitizeSegment(
    data.fileName || (isPdf ? "TronBoChamBai_" + Date.now() + ".pdf" : "bai_lam_" + Date.now() + ".jpg"),
    isPdf ? "TronBoChamBai.pdf" : "bai_lam.jpg"
  );

  const examFolderLabel = data.examName || data.examId || "De_Chung";
  const classFolderLabel = data.className || "Lop_Chung";
  const folder = getTargetFolder(examFolderLabel, classFolderLabel, data.folderName);

  const bytes = Utilities.base64Decode(cleanBase64);
  const blob = Utilities.newBlob(bytes, mimeType, fileName);
  const file = folder.createFile(blob);

  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (shareErr) {}

  try {
    file.setDescription(JSON.stringify({
      submissionId: data.submissionId || "",
      studentName: data.studentName || "",
      className: data.className || "",
      examId: data.examId || "",
      examName: data.examName || "",
      questionId: data.questionId || "",
      pageOrder: data.pageOrder || 1,
      uploadedAt: new Date().toISOString()
    }));
  } catch (descErr) {}

  const fileId = file.getId();
  const directUrl = isPdf
    ? "https://drive.google.com/file/d/" + encodeURIComponent(fileId) + "/view"
    : "https://drive.google.com/thumbnail?id=" + encodeURIComponent(fileId) + "&sz=w2400";
  const viewUrl = "https://drive.google.com/file/d/" + encodeURIComponent(fileId) + "/view";
  const downloadUrl = "https://drive.google.com/uc?export=download&id=" + encodeURIComponent(fileId);

  return jsonResponse({
    ok: true,
    fileId: fileId,
    name: file.getName(),
    mimeType: mimeType,
    sizeBytes: bytes.length,
    fileUrl: file.getUrl(),
    url: directUrl,
    directUrl: directUrl,
    viewUrl: viewUrl,
    downloadUrl: downloadUrl,
    folderUrl: folder.getUrl()
  });
}

function doGet(e) {
  try {
    const params = (e && e.parameter) ? e.parameter : {};
    const action = String(params.action || "ping");

    if (action === "getFallbackSubmissions") {
      return handleGetFallbackSubmissions();
    }
    if (action === "get" && params.fileId) {
      return handleGetFileById(String(params.fileId));
    }

    const root = getOrCreateRootFolder(params.folderName || ROOT_FOLDER_NAME);
    return jsonResponse({
      ok: true,
      status: "Apps Script Ready",
      service: "NguVanTHCS_DriveBridge",
      version: "2.2",
      folderId: root.getId(),
      folderName: root.getName(),
      folderUrl: root.getUrl(),
      ownerEmail: getEffectiveOwnerHint()
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.toString() });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
    const data = JSON.parse(raw);
    const action = String(data.action || "ping");

    if (action === "ping") {
      const rootPing = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      return jsonResponse({
        ok: true,
        version: "2.2",
        folderId: rootPing.getId(),
        folderName: rootPing.getName(),
        folderUrl: rootPing.getUrl(),
        ownerEmail: getEffectiveOwnerHint()
      });
    }

    if (action === "get") {
      return handleGetFileById(String(data.fileId || ""));
    }

    if (action === "uploadImage") {
      return handleBinaryUpload(data, "image/jpeg");
    }

    if (action === "uploadPdf") {
      return handleBinaryUpload(data, "application/pdf");
    }

    if (action === "upload") {
      return handleBinaryUpload(data, null);
    }

    if (action === "logFallbackSubmission") {
      const lockLog = LockService.getScriptLock();
      lockLog.waitLock(12000);
      try {
        const ss = getFallbackSpreadsheet();
        const sheet = ensureFallbackSheet(ss);
        const subId = String(data.submissionId || ("sub_" + Date.now()));
        sheet.appendRow([
          subId,
          data.submittedAt || Date.now(),
          data.examId || "",
          data.examName || "",
          data.className || "",
          data.studentName || "",
          JSON.stringify(data.imageUrls || []),
          JSON.stringify(data.textAnswers || {}),
          data.driveFolderUrl || "",
          "FALSE"
        ]);
        return jsonResponse({ ok: true, submissionId: subId });
      } finally {
        lockLog.releaseLock();
      }
    }

    if (action === "getFallbackSubmissions") {
      return handleGetFallbackSubmissions();
    }

    if (action === "markSynced") {
      const ids = {};
      const arr = Array.isArray(data.submissionIds) ? data.submissionIds : [];
      for (let i = 0; i < arr.length; i++) {
        ids[String(arr[i])] = true;
      }
      const lockSync = LockService.getScriptLock();
      lockSync.waitLock(12000);
      try {
        const ss = getFallbackSpreadsheet();
        const sheet = ss.getSheetByName(SHEET_NAME);
        let updatedCount = 0;
        if (sheet && sheet.getLastRow() > 1) {
          const range = sheet.getDataRange();
          const values = range.getValues();
          for (let r = 1; r < values.length; r++) {
            const rowSubId = String(values[r][0] || "");
            if (ids[rowSubId] && String(values[r][9]).toUpperCase() !== "TRUE") {
              sheet.getRange(r + 1, 10).setValue("TRUE");
              updatedCount++;
            }
          }
        }
        return jsonResponse({ ok: true, updatedCount: updatedCount });
      } finally {
        lockSync.releaseLock();
      }
    }

    if (action === "delete") {
      const ids = Array.isArray(data.fileIds) ? data.fileIds : (data.fileId ? [data.fileId] : []);
      let deletedCount = 0;
      let failedCount = 0;
      for (let d = 0; d < ids.length; d++) {
        try {
          const fDel = DriveApp.getFileById(String(ids[d]));
          if (fDel && !fDel.isTrashed()) {
            fDel.setTrashed(true);
            deletedCount++;
          }
        } catch (delErr) {
          failedCount++;
        }
      }
      return jsonResponse({ ok: true, deletedCount: deletedCount, failedCount: failedCount });
    }

    if (action === "list_submissions") {
      const rootList = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      const sysList = getSystemDataFolder(rootList);
      const idxArr = readJsonFile(sysList, INDEX_FILE_NAME, []);
      return jsonResponse({ ok: true, submissions: Array.isArray(idxArr) ? idxArr : [] });
    }

    if (action === "get_submission") {
      const subIdGet = String(data.submissionId || "").trim();
      if (!subIdGet) return jsonResponse({ ok: true, found: false, submission: null });
      const rootGet = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      const sysGet = getSystemDataFolder(rootGet);
      const subObj = readJsonFile(sysGet, "sub_" + subIdGet + ".json", null);
      return jsonResponse({ ok: true, found: Boolean(subObj), submission: subObj });
    }

    if (action === "lookup_submission") {
      const lClass = String(data.className || "").trim().toUpperCase();
      const lStudentId = Number(data.studentId) || 0;
      const lExamId = String(data.examId || "").trim();
      const rootLk = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
      const sysLk = getSystemDataFolder(rootLk);
      const lkArr = readJsonFile(sysLk, INDEX_FILE_NAME, []);
      let best = null;
      for (let k = 0; k < lkArr.length; k++) {
        const row = lkArr[k];
        if (
          String(row.className || "").toUpperCase() === lClass &&
          Number(row.studentId) === lStudentId &&
          String(row.examId || "") === lExamId
        ) {
          if (!best) {
            best = row;
          } else if (row.status === "confirmed" && best.status !== "confirmed") {
            best = row;
          } else if (String(row.submittedAt || "") > String(best.submittedAt || "")) {
            best = row;
          }
        }
      }
      return jsonResponse({ ok: true, found: Boolean(best), submission: best });
    }

    if (action === "save_submission" || action === "save_grade") {
      const subPayload = data.submission;
      if (!subPayload || !subPayload.id) {
        return jsonResponse({ ok: false, error: "Thieu du lieu bai nop." });
      }
      const lock = LockService.getScriptLock();
      lock.waitLock(12000);
      try {
        const rootSave = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
        const sysSave = getSystemDataFolder(rootSave);
        const detailFileName = "sub_" + String(subPayload.id) + ".json";
        const existingDetail = readJsonFile(sysSave, detailFileName, null);

        const merged = existingDetail ? Object.assign({}, existingDetail, subPayload) : Object.assign({}, subPayload);
        merged.storageRepo = "google_drive";
        merged.updatedAtIso = new Date().toISOString();

        const existingHist = Array.isArray(merged.history) ? merged.history : [];
        if (data.historyEntry && data.historyEntry.id) {
          existingHist.unshift(data.historyEntry);
          merged.history = existingHist.slice(0, 30);
        }

        upsertTextFile(sysSave, detailFileName, JSON.stringify(merged), MimeType.PLAIN_TEXT);

        let currentIndex = readJsonFile(sysSave, INDEX_FILE_NAME, []);
        if (!Array.isArray(currentIndex)) currentIndex = [];
        const compact = buildCompactIndexItem(merged);
        let replaced = false;
        for (let idx = 0; idx < currentIndex.length; idx++) {
          if (currentIndex[idx] && currentIndex[idx].id === compact.id) {
            currentIndex[idx] = compact;
            replaced = true;
            break;
          }
        }
        if (!replaced) {
          currentIndex.unshift(compact);
        }
        currentIndex.sort(function(a, b) {
          return String(b.submittedAt || "").localeCompare(String(a.submittedAt || ""));
        });
        upsertTextFile(sysSave, INDEX_FILE_NAME, JSON.stringify(currentIndex), MimeType.PLAIN_TEXT);

        if (action === "save_grade") {
          writeGradebookCsv(rootSave, currentIndex);
        }
        return jsonResponse({ ok: true, submissionId: compact.id });
      } finally {
        lock.releaseLock();
      }
    }

    if (action === "delete_submission") {
      const delSubId = String(data.submissionId || "").trim();
      const delFileIds = Array.isArray(data.fileIds) ? data.fileIds : [];
      const lockDel = LockService.getScriptLock();
      lockDel.waitLock(12000);
      try {
        for (let df = 0; df < delFileIds.length; df++) {
          try {
            const fileObj = DriveApp.getFileById(String(delFileIds[df]));
            if (fileObj && !fileObj.isTrashed()) fileObj.setTrashed(true);
          } catch (eFile) {}
        }
        if (delSubId) {
          const rootDel = getOrCreateRootFolder(data.folderName || ROOT_FOLDER_NAME);
          const sysDel = getSystemDataFolder(rootDel);
          const jsonIter = sysDel.getFilesByName("sub_" + delSubId + ".json");
          while (jsonIter.hasNext()) {
            const jf = jsonIter.next();
            if (!jf.isTrashed()) jf.setTrashed(true);
          }
          const idxNow = readJsonFile(sysDel, INDEX_FILE_NAME, []);
          if (Array.isArray(idxNow)) {
            const nextIdx = idxNow.filter(function(item) { return item && item.id !== delSubId; });
            upsertTextFile(sysDel, INDEX_FILE_NAME, JSON.stringify(nextIdx), MimeType.PLAIN_TEXT);
            writeGradebookCsv(rootDel, nextIdx);
          }
        }
        return jsonResponse({ ok: true });
      } finally {
        lockDel.releaseLock();
      }
    }

    return jsonResponse({ ok: false, error: "Thao tac khong hop le: " + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.toString() });
  }
}
