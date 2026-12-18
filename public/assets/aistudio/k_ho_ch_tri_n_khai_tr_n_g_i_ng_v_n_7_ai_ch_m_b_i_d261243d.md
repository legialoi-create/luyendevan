# BẢN ĐẶC TẢ KỸ THUẬT & KẾ HOẠCH TRIỂN KHAI TRỌN GÓI
**Dự án:** Hệ thống Luyện tập & AI Chấm bài Ngữ văn 7 (`https://ai.studio/apps/74c5226a-5a1b-4818-a955-4aae46092c35`)

> **Hướng dẫn dành cho AI Coder (Google AI Studio):**
> Hãy đọc kỹ toàn bộ bản đặc tả này và thực hiện nâng cấp đồng bộ trên toàn bộ dự án hiện tại. Đảm bảo giữ nguyên giao diện tiếng Việt thân thiện, không làm hỏng các tính năng đang hoạt động tốt, và tuân thủ tuyệt đối nguyên tắc phân tách lưu trữ dưới đây.

---

## 1. MỤC TIÊU KIẾN TRÚC CỐT LÕI

1. **Tốc độ siêu nhanh & Chống nghẽn Firestore:**
   - **Firestore** chỉ lưu dữ liệu văn bản nhẹ (đề bài, câu hỏi, biểu điểm mã hóa, danh sách lớp/học sinh, điểm số, nhận xét chấm bài, trạng thái nộp, và **đường link Google Drive**).
   - **TUYỆT ĐỐI KHÔNG** lưu chuỗi ảnh Base64 (`data:image/...`) hay nội dung file PDF vào Firebase Firestore.
2. **Lưu trữ file nặng trên Google Drive:**
   - Toàn bộ ảnh bài làm học sinh chụp/tải lên và file PDF ghép trọn bộ để chấm AI đều được lưu trên **Google Drive** thông qua Google Apps Script Web App (`/exec`).
   - Tự động phân loại thư mục theo cấu trúc:
     ```text
     Kho_Bai_Lam_NguVan7/
     └── [MaDe_Hoac_TenDe]/
         └── [Ten_Lop]/
             ├── [HoTen_HocSinh]_[Timestamp]_trang1.jpg
             ├── [HoTen_HocSinh]_[Timestamp]_trang2.jpg
             └── [HoTen_HocSinh]_[Timestamp]_TronBoChamBai.pdf
     ```
3. **Dự phòng 4 tầng – Đảm bảo 100% học sinh luôn nộp được bài:**
   - Nén ảnh & gửi tuần tự -> Tự động thử lại (Smart Retry) -> Lưu dự phòng sang Google Sheets khi Firestore hết Quota -> Cứu hộ ngoại tuyến tải file `.ZIP` về máy khi mất mạng hoàn toàn.
4. **Chuẩn hóa Chrome Extension chấm bài AI:**
   - Tối ưu quy trình giao tiếp giữa Web App và `public/chrome-extension/` để tự động tải/đính kèm đúng file PDF chuẩn, gửi prompt chấm bám sát biểu điểm, trích xuất JSON kết quả sạch 100% và đẩy ngược về hệ thống không lỗi.

---

## 2. PHÂN HOẠCH DỮ LIỆU & MODULE XỬ LÝ

| Loại dữ liệu | Nơi lưu trữ | Module chịu trách nhiệm |
| :--- | :--- | :--- |
| Đề bài, câu hỏi, biểu điểm mã hóa (`rubricCrypto.ts`), DS lớp/HS | **Firestore** + Cache `localStorage` | `src/lib/firestoreStore.ts`, `src/lib/firestoreCache.ts`, `TeacherDataImportTab.tsx` |
| Metadata bài nộp, bài làm văn bản, điểm số, nhận xét chấm bài | **Firestore** (mỗi bản ghi < 5 KB) | `src/lib/firestoreStore.ts`, `TeacherGradebookTab.tsx`, `StudentResultView.tsx` |
| Ảnh chụp bài viết tay của học sinh | **Google Drive** (qua Apps Script `/exec`) | `CameraCaptureModal.tsx`, `ExamWorkspace.tsx`, `src/lib/driveStorage.ts` |
| File PDF ghép trọn bộ (Đề + Biểu điểm + Bài làm) | **Google Drive** (chỉ lưu `pdfUrl`, `pdfFileId` vào Firestore) | `src/lib/geminiManualBridge.ts`, `TeacherSubmissionReviewModal.tsx`, `src/lib/driveStorage.ts` |
| Sổ nhật ký nộp bài dự phòng (khi Firestore lỗi/hết quota) | **Google Sheets** (cùng Apps Script `/exec`) | `src/lib/driveStorage.ts`, `TeacherPortal.tsx` |
| Bản nháp bài làm & gói cứu hộ khi mất mạng | **IndexedDB** & File `.ZIP` tải về máy | `src/lib/draftDb.ts`, `src/lib/zipBuilder.ts` |

---

## 3. YÊU CẦU CHI TIẾT CHO TỪNG MODULE TRONG MÃ NGUỒN

### 3.1. Tối ưu Firestore & Bộ nhớ đệm (`src/lib/firestoreCache.ts` & `src/lib/firestoreStore.ts`)
- **Mở rộng `src/lib/firestoreCache.ts`:**
  - Triển khai cơ chế **Cache-First with TTL** (mặc định 45 phút) lưu tại `localStorage` cho danh sách lớp/học sinh (`StudentHome.tsx`), danh sách đề thi và chi tiết đề thi (`ExamWorkspace.tsx`).
  - Kiểm tra theo trường `updatedAt` / `version`: học sinh F5 tải lại trang sẽ đọc thẳng từ cache trình duyệt, giảm 75–85% lượt đọc (Reads) Firestore.
  - Cung cấp hàm `invalidateExamCache()` tự động gọi khi giáo viên thêm/sửa/xóa đề trong `TeacherPortal.tsx` hoặc `TeacherDataImportTab.tsx`.
- **Rà soát & làm sạch `src/lib/firestoreStore.ts`:**
  - Chặn triệt để mọi lệnh ghi có chứa chuỗi `data:image/` hoặc `data:application/pdf` vào Firestore. Nếu phát hiện dữ liệu quá lớn (> 200KB/document), tự động báo lỗi an toàn hoặc chuyển hướng qua `driveStorage.ts`.
  - Chuẩn hóa schema bản ghi bài nộp (`SubmissionRecord`):
    ```ts
    interface SubmissionRecord {
      id: string;
      examId: string;
      studentId: string;
      studentName: string;
      className: string;
      textAnswers?: Record<string, string>;
      imageUrls: string[];         // Mảng link ảnh trên Google Drive
      imageFileIds?: string[];     // Danh sách File ID trên Google Drive
      driveFolderUrl?: string;     // Link thư mục bài làm trên Drive
      pdfUrl?: string;             // Link file PDF ghép trọn bộ trên Drive
      pdfFileId?: string;          // File ID của file PDF trên Drive
      score?: number | null;
      gradingJson?: any;
      status: 'submitted' | 'graded' | 'synced_from_sheet';
      storageMode?: 'firestore' | 'sheets_fallback' | 'synced_from_sheets';
      submittedAt: number;
    }
    ```

### 3.2. Nâng cấp kết nối Google Drive & Google Sheets (`src/lib/driveStorage.ts`)
- Hỗ trợ đầy đủ 5 hành động (actions) gọi tới Google Apps Script Web App (`/exec`):
  1. `uploadImage`: Nhận 1 ảnh đã nén (Base64), `examName`, `className`, `studentName`, `fileName`. Trả về `{ ok, fileId, fileUrl, directUrl, folderUrl }`.
  2. `uploadPdf`: Nhận file PDF ghép trọn bộ (Base64), lưu vào đúng thư mục của học sinh. Trả về `{ ok, fileId, fileUrl, directUrl, folderUrl }`.
  3. `logFallbackSubmission`: Ghi 1 dòng hoàn chỉnh vào Google Sheets dự phòng (`FallbackSubmissions`).
  4. `getFallbackSubmissions`: Lấy danh sách bài nộp đang ở trạng thái chưa đồng bộ (`synced === false`) để giáo viên đồng bộ bù vào Firestore.
  5. `markSynced`: Đánh dấu các dòng đã đồng bộ xong sang Firestore thành `TRUE`.
- **Cơ chế gửi tuần tự & Smart Retry:**
  - Gửi **từng ảnh một** (tuần tự) kèm callback cập nhật tiến trình (`onProgress(current, total, message)`).
  - Nếu gặp lỗi mạng hoặc Apps Script báo bận, tự động thử lại tối đa **3 lần** với độ trễ giãn cách ngẫu nhiên (Exponential Backoff + Jitter: `2s -> 5s -> 9s`).

### 3.3. Nén ảnh & Luồng nộp bài dự phòng 4 tầng (`CameraCaptureModal.tsx`, `ExamWorkspace.tsx`, `draftDb.ts`, `zipBuilder.ts`)
- **Nén ảnh tại trình duyệt:** Trước khi lưu/gửi, vẽ ảnh qua `<canvas>` thu gọn chiều ngang tối đa `1400px`, xuất định dạng `image/jpeg`, chất lượng `0.75` (dung lượng còn ~150KB–250KB/trang, chữ viết tay vẫn sắc nét cho AI đọc).
- **Lưu nháp liên tục (`draftDb.ts`):** Mọi thay đổi (gõ văn bản, thêm/xóa/xoay ảnh) được lưu ngay vào IndexedDB, tự động khôi phục nếu học sinh bị văng trình duyệt.
- **Quy trình bấm nút "Nộp bài" (Dự phòng 4 tầng):**
  - **Tầng 1 (Nén & Tải tuần tự):** Hiển thị thanh tiến trình rõ ràng (*"Đang nén ảnh..."* -> *"Đang tải trang 2/4 lên Google Drive..."*).
  - **Tầng 2 (Smart Retry):** Tự động thử lại tối đa 3 lần cho từng ảnh nếu gặp lỗi nghẽn mạng.
  - **Tầng 3 (Dự phòng Firestore hết Quota – Google Sheets Fallback):**
    - Sau khi tải xong ảnh lên Drive, luôn gọi `logFallbackSubmission` ghi 1 bản sao an toàn vào Google Sheets.
    - Tiến hành ghi bản ghi nhẹ (chứa `imageUrls`, bài làm văn bản, điểm trắc nghiệm nếu có) vào **Firestore**.
    - Nếu Firestore báo lỗi `resource-exhausted` (hết quota) hoặc lỗi ghi: **KHÔNG báo lỗi thất bại**. Đánh dấu `storageMode: 'sheets_fallback'`, xóa nháp và hiển thị thông báo: *"Nộp bài thành công! Bài của em đã được lưu an toàn trên hệ thống dự phòng của giáo viên."*
  - **Tầng 4 (Cứu hộ ngoại tuyến khi mất mạng hoàn toàn):**
    - Nếu không thể kết nối tới cả Google Drive lẫn Firestore sau khi đã Retry, bật hộp thoại **Cứu hộ nộp bài ngoại tuyến** với 2 nút lớn:
      1. **"Tải gói bài làm (.ZIP) gửi Zalo cho Thầy/Cô"**: Dùng `src/lib/zipBuilder.ts` đóng gói toàn bộ ảnh bài làm + file `thong_tin_bai_nop.txt` (Tên, Lớp, Đề, Bài viết text, Thời gian) thành 1 file `[Lop]_[HoTen]_[MaDe].zip` tải ngay về máy.
      2. **"Giữ bài trên máy & Thử nộp lại sau"**: Giữ nguyên dữ liệu trong `draftDb.ts` để khi có mạng lại bấm nộp tiếp 1 chạm.

### 3.4. Tạo file PDF chấm bài & Đồng bộ bù cho Giáo viên (`TeacherPortal.tsx`, `TeacherSubmissionReviewModal.tsx`, `geminiManualBridge.ts`)
- **Nút "Đồng bộ bài từ Google Sheets dự phòng" (`TeacherPortal.tsx`):**
  - Đặt ở tab quản lý bài nộp / cài đặt của Giáo viên.
  - Gọi `getFallbackSubmissions`, tự động kiểm tra trùng lặp theo `submissionId` (hoặc `examId + studentName + submittedAt`), ghi bù các bài còn thiếu vào Firestore và gọi `markSynced` cập nhật trạng thái trên Google Sheets.
- **Lưu file PDF ghép trọn bộ lên Google Drive (`geminiManualBridge.ts` & `TeacherSubmissionReviewModal.tsx`):**
  - Khi giáo viên bấm tạo PDF ghép (Đề bài + Biểu điểm + Ảnh bài làm học sinh), sau khi tạo xong ở trình duyệt thì tự động đẩy lên Google Drive qua `driveStorage.ts` (`uploadPdf`) và cập nhật `pdfUrl`, `pdfFileId` vào Firestore.
  - Lần sau mở lại bài này, nếu đã có `pdfUrl`, ưu tiên dùng trực tiếp link Drive thay vì ghép lại PDF từ đầu.

---

## 4. CHUẨN HÓA CHROME EXTENSION CHẤM BÀI AI (`public/chrome-extension/`)

Rà soát và nâng cấp đồng bộ 4 file `manifest.json`, `background.js`, `app_bridge.js`, `gemini_automator.js` cùng `src/lib/geminiManualBridge.ts`:

1. **Cầu nối dữ liệu chuẩn (`app_bridge.js` & `background.js`):**
   - Truyền trọn gói payload rõ ràng gồm: `submissionId`, `studentName`, `className`, `examTitle`, `pdfBase64` (hoặc `pdfUrl`), `promptText` (đã ghép sẵn đề, biểu điểm chi tiết và yêu cầu định dạng JSON bắt buộc), `expectedMaxScore`.
   - Thêm cơ chế xác nhận `ACK` (handshake) để Web App biết chắc chắn Extension đã cài đặt, đang hoạt động và đã nhận đúng bài cần chấm.
2. **Tự động hóa thao tác trên Gemini (`gemini_automator.js`):**
   - **Đính kèm file PDF chắc chắn:** Đợi ô nhập liệu sẵn sàng, đính kèm file PDF bằng `DataTransfer` / sự kiện `paste` hoặc input file, và **chờ xác nhận thẻ file PDF đã tải xong 100%** trước khi dán prompt và bấm gửi.
   - **Chống cắt ngang & Theo dõi sinh văn bản ổn định:** Theo dõi trạng thái nút Stop/Send và sự ổn định của DOM trong ít nhất `2.5 giây` liên tục sau khi Gemini ngừng gõ để đảm bảo lấy đủ 100% câu trả lời.
   - **Cơ chế Timeout & Retry:** Nếu quá 90 giây chưa có phản hồi hoặc gặp lỗi mạng trên tab Gemini, gửi thông báo lỗi rõ ràng về `background.js` để Web App hiển thị nút "Thử chấm lại" thay vì treo vĩnh viễn.
3. **Bộ trích xuất & kiểm định JSON chấm bài (`gemini_automator.js` + `geminiManualBridge.ts`):**
   - Tự động bóc tách khối JSON nằm trong cặp ```` ```json ... ``` ```` hoặc cặp ngoặc nhọn `{ ... }` ngoài cùng hợp lệ.
   - Tự động sửa các lỗi JSON vặt hay gặp của LLM (dấu phẩy thừa cuối mảng/object, ký tự xuống dòng chưa escape trong chuỗi nhận xét).
   - **Kiểm định điểm số (Validation):** Kiểm tra tổng điểm từng ý phải khớp với `totalScore`, không vượt quá `expectedMaxScore` và không âm. Nếu sai lệch, tự động cộng lại từ điểm thành phần hoặc gắn cờ cảnh báo màu vàng cho giáo viên kiểm tra nhanh trong `TeacherSubmissionReviewModal.tsx`.
4. **Đẩy kết quả ngược về Web App & Lưu Firestore:**
   - Gửi JSON hợp lệ qua `background.js` -> `app_bridge.js` -> `TeacherSubmissionReviewModal.tsx` để tự động điền điểm, nhận xét từng tiêu chí, nhận xét chung, lưu gọn nhẹ vào Firestore và cập nhật bảng điểm `TeacherGradebookTab.tsx`.

---

## 5. MÃ NGUỒN GOOGLE APPS SCRIPT (BACKEND DRIVE + SHEETS DỰ PHÒNG)

> Lưu mã này thành file `docs/google-apps-script-drive-fallback.gs` trong dự án để giáo viên copy dán vào **Google Sheets -> Tiện ích mở rộng -> Apps Script -> Triển khai (Deploy) -> Web App -> Execute as: Me -> Who has access: Anyone** để lấy đường dẫn `/exec`.

```javascript
const ROOT_FOLDER_NAME = "Kho_Bai_Lam_NguVan7";
const SHEET_NAME = "FallbackSubmissions";

function getOrCreateFolder(parent, name) {
  const safeName = String(name || "Khac").replace(/[\\/:*?"<>|]/g, "_").trim();
  const folders = parent.getFoldersByName(safeName);
  return folders.hasNext() ? folders.next() : parent.createFolder(safeName);
}

function getTargetFolder(examName, className) {
  const root = getOrCreateFolder(DriveApp, ROOT_FOLDER_NAME);
  const examFolder = getOrCreateFolder(root, examName);
  return getOrCreateFolder(examFolder, className);
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);
    const action = data.action;

    if (action === "uploadImage" || action === "uploadPdf") {
      const folder = getTargetFolder(data.examName, data.className);
      const bytes = Utilities.base64Decode(data.base64Data);
      const mimeType = action === "uploadPdf" ? "application/pdf" : "image/jpeg";
      const blob = Utilities.newBlob(bytes, mimeType, data.fileName);
      const file = folder.createFile(blob);
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

      return jsonResponse({
        ok: true,
        fileId: file.getId(),
        fileUrl: file.getUrl(),
        directUrl: action === "uploadPdf"
          ? `https://drive.google.com/file/d/${file.getId()}/view`
          : `https://lh3.googleusercontent.com/d/${file.getId()}`,
        folderUrl: folder.getUrl()
      });
    }

    if (action === "logFallbackSubmission") {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = ss.getSheetByName(SHEET_NAME) || ss.insertSheet(SHEET_NAME);
      if (sheet.getLastRow() === 0) {
        sheet.appendRow([
          "submissionId", "submittedAt", "examId", "examName",
          "className", "studentName", "imageUrlsJson",
          "textAnswersJson", "driveFolderUrl", "synced"
        ]);
      }
      sheet.appendRow([
        data.submissionId || ("sub_" + Date.now()),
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
      return jsonResponse({ ok: true });
    }

    if (action === "markSynced") {
      const ids = new Set(data.submissionIds || []);
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = ss.getSheetByName(SHEET_NAME);
      if (sheet && sheet.getLastRow() > 1) {
        const range = sheet.getDataRange();
        const values = range.getValues();
        for (let i = 1; i < values.length; i++) {
          if (ids.has(String(values[i][0]))) {
            sheet.getRange(i + 1, 10).setValue("TRUE");
          }
        }
      }
      return jsonResponse({ ok: true });
    }

    return jsonResponse({ ok: false, error: "Unknown action" });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.toString() });
  }
}

function doGet(e) {
  try {
    const action = e.parameter.action;
    if (action === "getFallbackSubmissions") {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      const sheet = ss.getSheetByName(SHEET_NAME);
      if (!sheet || sheet.getLastRow() <= 1) return jsonResponse({ ok: true, items: [] });

      const rows = sheet.getDataRange().getValues();
      const items = rows.slice(1)
        .map((r, idx) => ({
          rowIndex: idx + 2,
          submissionId: String(r[0] || ""),
          submittedAt: Number(r[1] || 0),
          examId: String(r[2] || ""),
          examName: String(r[3] || ""),
          className: String(r[4] || ""),
          studentName: String(r[5] || ""),
          imageUrls: JSON.parse(r[6] || "[]"),
          textAnswers: JSON.parse(r[7] || "{}"),
          driveFolderUrl: String(r[8] || ""),
          synced: String(r[9]).toUpperCase() === "TRUE"
        }))
        .filter(item => !item.synced);

      return jsonResponse({ ok: true, items });
    }
    return jsonResponse({ ok: true, status: "Apps Script Ready" });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.toString() });
  }
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
```

---

## 6. TIÊU CHÍ KIỂM THỬ (ACCEPTANCE CRITERIA)

Sau khi hoàn thiện mã nguồn, cần kiểm tra vượt qua đủ 5 kịch bản sau:

1. **Kiểm tra Firestore sạch & Cache:** Mở trang học sinh, chọn đề, bấm F5 tải lại trang 3 lần -> không phát sinh thêm lượt đọc Firestore cho danh sách đề; document bài nộp mới tạo < 10KB, chỉ chứa `imageUrls` (link Drive), không có chuỗi `data:image`.
2. **Nộp bài chuẩn:** Chụp/chọn 4 ảnh nặng (> 3MB/ảnh) -> trình duyệt nén xuống < 300KB/ảnh, tải tuần tự lên đúng thư mục `[MaDe]/[Ten_Lop]` trên Google Drive.
3. **Giả lập lỗi Firestore Quota:** Giả lập lỗi `resource-exhausted` khi nộp bài -> học sinh vẫn thấy báo nộp thành công, dữ liệu có mặt trong Google Sheets; giáo viên bấm nút **"Đồng bộ bài từ Google Sheets dự phòng"** kéo được bài về Firestore và đánh dấu `TRUE` trên Sheet.
4. **Giả lập mất mạng hoàn toàn:** Bật chế độ Offline lúc bấm nộp -> xuất hiện hộp thoại cứu hộ, bấm tải file `.ZIP` về máy chứa đủ ảnh + file thông tin học sinh.
5. **Chấm bài bằng Chrome Extension:** Mở bài nộp -> tạo PDF lưu lên Drive -> gửi sang Extension chấm -> file PDF đính kèm thành công, chờ chấm xong hoàn toàn, JSON điểm tự động kiểm định và đổ ngược về `TeacherSubmissionReviewModal.tsx` + bảng điểm Firestore chính xác.