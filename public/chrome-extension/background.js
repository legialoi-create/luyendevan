const JOB_STORAGE_KEY = 'nguvan_active_gemini_job';
const JOB_TTL_MS = 10 * 60 * 1000;

async function getActiveJob() {
  const data = await chrome.storage.local.get(JOB_STORAGE_KEY);
  const job = data[JOB_STORAGE_KEY];
  if (!job) return null;
  if (Date.now() - (job.createdAt || 0) > JOB_TTL_MS) {
    await chrome.storage.local.remove(JOB_STORAGE_KEY);
    return null;
  }
  return job;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'START_GEMINI_JOB') {
    (async () => {
      const payload = message.payload || {};
      const sourceTabId = sender.tab?.id ?? null;
      const sourceFrameId = sender.frameId ?? 0;
      const targetUrl =
        typeof payload.geminiUrl === 'string' && payload.geminiUrl.startsWith('https://gemini.google.com/')
          ? payload.geminiUrl
          : 'https://gemini.google.com/app';

      const createdTab = await chrome.tabs.create({
        url: targetUrl,
        active: true,
      });

      const job = {
        jobId: payload.jobId,
        submissionId: payload.submissionId,
        studentName: payload.studentName || '',
        skillCommand:
          payload.skillCommand && payload.skillCommand !== '@@cham-ngu-van-thcs'
            ? payload.skillCommand
            : '@cham-ngu-van-thcs',
        promptText: payload.promptText || '',
        imageDataUrl: payload.imageDataUrl || '',
        imageFileName: payload.imageFileName || 'bai_lam_tron_bo.png',
        sourceTabId,
        sourceFrameId,
        geminiTabId: createdTab.id,
        stage: 'awaiting_automation',
        createdAt: Date.now(),
      };

      await chrome.storage.local.set({ [JOB_STORAGE_KEY]: job });
      sendResponse({ ok: true, geminiTabId: createdTab.id });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || 'Không thể mở tab Gemini.' });
    });
    return true;
  }

  if (message.type === 'GET_ACTIVE_JOB_FOR_TAB') {
    (async () => {
      const job = await getActiveJob();
      const tabId = sender.tab?.id;
      if (!job || !tabId || job.geminiTabId !== tabId) {
        sendResponse({ ok: false, job: null });
        return;
      }
      sendResponse({ ok: true, job });
    })();
    return true;
  }

  if (message.type === 'UPDATE_JOB_STAGE') {
    (async () => {
      const job = await getActiveJob();
      if (job && job.jobId === message.jobId) {
        await chrome.storage.local.set({
          [JOB_STORAGE_KEY]: { ...job, stage: message.stage },
        });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'GEMINI_RESULT_READY') {
    (async () => {
      const job = await getActiveJob();
      if (!job || job.jobId !== message.jobId) {
        sendResponse({ ok: false });
        return;
      }

      if (job.sourceTabId) {
        try {
          await chrome.tabs.sendMessage(
            job.sourceTabId,
            {
              type: 'DELIVER_GEMINI_RESULT',
              jobId: job.jobId,
              submissionId: job.submissionId,
              rawText: message.rawText,
            },
            typeof job.sourceFrameId === 'number' ? { frameId: job.sourceFrameId } : undefined
          );
          await chrome.tabs.update(job.sourceTabId, { active: true });
        } catch (err) {
          console.warn('Could not deliver result to source tab:', err);
        }
      }

      await chrome.storage.local.remove(JOB_STORAGE_KEY);
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'CANCEL_GEMINI_JOB') {
    (async () => {
      const job = await getActiveJob();
      if (job && (!message.jobId || job.jobId === message.jobId)) {
        if (job.sourceTabId) {
          try {
            await chrome.tabs.sendMessage(
              job.sourceTabId,
              {
                type: 'DELIVER_GEMINI_ERROR',
                jobId: job.jobId,
                submissionId: job.submissionId,
                error: message.error || 'Đã hủy tác vụ chấm trên Gemini.',
              },
              typeof job.sourceFrameId === 'number' ? { frameId: job.sourceFrameId } : undefined
            );
          } catch {
            // Ignore closed source tab
          }
        }
        await chrome.storage.local.remove(JOB_STORAGE_KEY);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }
});
