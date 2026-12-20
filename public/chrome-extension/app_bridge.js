(function () {
  if (window.__NGUVAN_APP_BRIDGE_INSTALLED__) return;
  window.__NGUVAN_APP_BRIDGE_INSTALLED__ = true;

  const EXT_VERSION = '2.3.0';
  const OWNER_EXT_ATTR = 'data-nguvan-owner-ext-id';
  const JOB_CLAIM_ATTR = 'data-nguvan-job-claim';
  const DEFAULT_SKILL = '@cham-ngu-van-thcs';
  const dispatchedJobIds = new Set();

  function getExtId() {
    try {
      return (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';
    } catch {
      return '';
    }
  }

  function isRuntimeAvailable() {
    return Boolean(getExtId());
  }

  function normalizeSingleSkill(raw) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^@+/, '@');
    const match = cleaned.match(/^@([a-zA-Z0-9][a-zA-Z0-9._-]{1,63})\b/);
    return match ? `@${match[1]}` : DEFAULT_SKILL;
  }

  function claimSingleOwner() {
    const root = document.documentElement;
    const myExtId = getExtId();
    if (!root || !myExtId) return true;
    const existing = root.getAttribute(OWNER_EXT_ATTR);
    if (existing && existing !== myExtId) return false;
    if (!existing) root.setAttribute(OWNER_EXT_ATTR, myExtId);
    return true;
  }

  function postToPage(type, extra = {}) {
    window.postMessage(
      {
        source: 'NGU_VAN_EXT',
        type,
        version: EXT_VERSION,
        protocol: 'v2',
        extId: getExtId(),
        ...extra,
      },
      '*'
    );
  }

  function announceReady() {
    if (!isRuntimeAvailable()) {
      postToPage('EXTENSION_STALE');
      return;
    }
    if (claimSingleOwner()) {
      postToPage('EXTENSION_READY');
    }
  }

  announceReady();
  window.addEventListener('DOMContentLoaded', announceReady);
  window.addEventListener('load', announceReady);

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || typeof data !== 'object' || data.source !== 'NGU_VAN_APP') return;

    if (data.type === 'PING_EXTENSION') {
      announceReady();
      return;
    }

    if (
      data.type !== 'START_GEMINI_SKILL_GRADE' &&
      data.type !== 'START_GEMINI_SKILL_GRADE_V2'
    ) {
      return;
    }

    const myExtId = getExtId();
    if (data.targetExtId && myExtId && data.targetExtId !== myExtId) return;
    if (!isRuntimeAvailable()) {
      postToPage('JOB_START_FAILED', {
        jobId: data.jobId,
        error:
          'Tiện ích vừa được cập nhật/tải lại. Cô/thầy bấm F5 tải lại trang web này rồi bấm lại "AI chấm" nhé!',
      });
      return;
    }

    // Strict single-extension lock: never run alongside another copy
    if (!claimSingleOwner()) return;
    if (data.jobId && dispatchedJobIds.has(data.jobId)) return;

    const root = document.documentElement;
    if (data.jobId && root) {
      const existingClaim = root.getAttribute(JOB_CLAIM_ATTR);
      if (existingClaim && existingClaim.startsWith(`${data.jobId}:`)) return;
      root.setAttribute(JOB_CLAIM_ATTR, `${data.jobId}:${myExtId || EXT_VERSION}`);
    }

    if (data.jobId) dispatchedJobIds.add(data.jobId);

    try {
      const fileDataUrl = data.fileDataUrl || data.pdfBase64 || data.imageDataUrl || '';
      chrome.runtime.sendMessage(
        {
          type: 'START_GEMINI_JOB',
          payload: {
            jobId: data.jobId,
            submissionId: data.submissionId,
            studentName: data.studentName,
            className: data.className,
            examTitle: data.examTitle,
            expectedMaxScore: data.expectedMaxScore,
            pdfUrl: data.pdfUrl,
            geminiUrl: data.geminiUrl,
            skillCommand: normalizeSingleSkill(data.skillCommand),
            fileDataUrl,
            fileName: data.fileName || data.imageFileName || 'bai_lam_tron_bo.pdf',
            fileMimeType: data.fileMimeType || 'application/pdf',
          },
        },
        (response) => {
          if (chrome.runtime.lastError || !response?.ok) {
            if (data.jobId) dispatchedJobIds.delete(data.jobId);
            postToPage('JOB_START_FAILED', {
              jobId: data.jobId,
              error:
                chrome.runtime.lastError?.message ||
                response?.error ||
                'Không thể khởi động tiện ích Chrome.',
            });
          } else {
            postToPage('JOB_STARTED', { jobId: data.jobId });
          }
        }
      );
    } catch (err) {
      if (data.jobId) dispatchedJobIds.delete(data.jobId);
      postToPage('JOB_START_FAILED', {
        jobId: data.jobId,
        error:
          err instanceof Error && err.message.includes('context invalidated')
            ? 'Tiện ích vừa được tải lại. Cô/thầy bấm F5 tải lại trang web này rồi bấm lại nhé!'
            : err?.message || 'Không gửi được lệnh tới tiện ích Chrome.',
      });
    }
  });

  if (isRuntimeAvailable()) {
    try {
      chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
        // Reject messages originating from any other extension
        if (sender && sender.id && sender.id !== getExtId()) return;
        if (!message || typeof message !== 'object') return;

        if (message.type === 'DELIVER_GEMINI_RESULT') {
          postToPage('GEMINI_SKILL_RESULT', {
            jobId: message.jobId,
            submissionId: message.submissionId,
            rawText: message.rawText,
          });
          sendResponse({ ok: true });
          return;
        }

        if (message.type === 'DELIVER_GEMINI_ERROR') {
          postToPage('GEMINI_JOB_ERROR', {
            jobId: message.jobId,
            submissionId: message.submissionId,
            error: message.error,
          });
          sendResponse({ ok: true });
        }
      });
    } catch {
      // Ignore stale runtime
    }
  }
})();
