(function () {
  if (window.__NGUVAN_APP_BRIDGE_INSTALLED__) return;
  window.__NGUVAN_APP_BRIDGE_INSTALLED__ = true;

  const EXT_VERSION = '2.2.1';
  const dispatchedJobIds = new Set();

  function getExtId() {
    try {
      return (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';
    } catch {
      return '';
    }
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

  function isRuntimeAvailable() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function announceReady() {
    if (isRuntimeAvailable()) {
      postToPage('EXTENSION_READY');
    } else {
      postToPage('EXTENSION_STALE');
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
      data.type === 'START_GEMINI_SKILL_GRADE' ||
      data.type === 'START_GEMINI_SKILL_GRADE_V2'
    ) {
      const myExtId = getExtId();
      if (data.targetExtId && myExtId && data.targetExtId !== myExtId) {
        return;
      }

      if (!isRuntimeAvailable()) {
        postToPage('JOB_START_FAILED', {
          jobId: data.jobId,
          error:
            'Tiện ích vừa được cập nhật/tải lại. Cô/thầy bấm F5 tải lại trang web này rồi bấm lại "AI chấm" nhé!',
        });
        return;
      }

      if (data.jobId && dispatchedJobIds.has(data.jobId)) {
        return;
      }

      // Shared DOM lock across all isolated worlds so two copies of the extension never both fire
      if (data.jobId && document.documentElement) {
        const existingClaim = document.documentElement.dataset.nguvanJobClaim;
        if (existingClaim && existingClaim.startsWith(`${data.jobId}:`)) {
          return;
        }
        document.documentElement.dataset.nguvanJobClaim = `${data.jobId}:${myExtId || EXT_VERSION}`;
      }

      if (data.jobId) {
        dispatchedJobIds.add(data.jobId);
      }

      try {
        const fileDataUrl = data.fileDataUrl || data.pdfBase64 || data.imageDataUrl || '';
        const fileName = data.fileName || data.imageFileName || 'bai_lam_tron_bo.pdf';
        const fileMimeType = data.fileMimeType || 'application/pdf';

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
              skillCommand: data.skillCommand,
              promptText: data.promptText,
              fileDataUrl,
              fileName,
              fileMimeType,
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
    }
  });

  if (isRuntimeAvailable()) {
    try {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
