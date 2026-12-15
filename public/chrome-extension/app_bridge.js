const EXT_VERSION = '1.0.0';

function postToPage(type, extra = {}) {
  window.postMessage(
    {
      source: 'NGU_VAN_EXT',
      type,
      version: EXT_VERSION,
      ...extra,
    },
    '*'
  );
}

// Announce presence proactively and respond to page pings
postToPage('EXTENSION_READY');

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || typeof data !== 'object' || data.source !== 'NGU_VAN_APP') return;

  if (data.type === 'PING_EXTENSION') {
    postToPage('EXTENSION_READY');
    return;
  }

  if (data.type === 'START_GEMINI_SKILL_GRADE') {
    chrome.runtime.sendMessage(
      {
        type: 'START_GEMINI_JOB',
        payload: {
          jobId: data.jobId,
          submissionId: data.submissionId,
          studentName: data.studentName,
          geminiUrl: data.geminiUrl,
          skillCommand: data.skillCommand,
          promptText: data.promptText,
          imageDataUrl: data.imageDataUrl,
          imageFileName: data.imageFileName,
        },
      },
      (response) => {
        if (chrome.runtime.lastError || !response?.ok) {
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
  }
});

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
    postToPage('GEMINI_SKILL_ERROR', {
      jobId: message.jobId,
      submissionId: message.submissionId,
      error: message.error,
    });
    sendResponse({ ok: true });
  }
});
