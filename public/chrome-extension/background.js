const JOB_STORAGE_KEY = 'nguvan_active_gemini_job_v2';
const JOB_TTL_MS = 15 * 60 * 1000;
let inMemoryJob = null;
const claimedJobIds = new Set();

async function saveActiveJob(job) {
  inMemoryJob = job;
  try {
    await chrome.storage.local.set({ [JOB_STORAGE_KEY]: job });
  } catch (err) {
    console.warn('Could not persist job to chrome.storage.local, keeping inMemoryJob:', err);
  }
}

async function clearActiveJob() {
  inMemoryJob = null;
  try {
    await chrome.storage.local.remove(JOB_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

async function getActiveJob() {
  if (inMemoryJob && Date.now() - (inMemoryJob.createdAt || 0) <= JOB_TTL_MS) {
    return inMemoryJob;
  }
  try {
    const data = await chrome.storage.local.get(JOB_STORAGE_KEY);
    const job = data[JOB_STORAGE_KEY];
    if (!job) return null;
    if (Date.now() - (job.createdAt || 0) > JOB_TTL_MS) {
      await clearActiveJob();
      return null;
    }
    inMemoryJob = job;
    return job;
  } catch {
    return inMemoryJob;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return;

  if (message.type === 'START_GEMINI_JOB') {
    (async () => {
      const payload = message.payload || {};
      if (inMemoryJob && inMemoryJob.jobId === payload.jobId && inMemoryJob.geminiTabId) {
        sendResponse({ ok: true, geminiTabId: inMemoryJob.geminiTabId, deduplicated: true });
        return;
      }

      const sourceTabId = sender.tab?.id ?? null;
      const sourceFrameId = sender.frameId ?? 0;
      const targetUrl =
        typeof payload.geminiUrl === 'string' && payload.geminiUrl.startsWith('https://gemini.google.com/')
          ? payload.geminiUrl
          : 'https://gemini.google.com/app';

      const fileDataUrl = payload.fileDataUrl || payload.imageDataUrl || '';
      const fileName = payload.fileName || payload.imageFileName || 'bai_lam_tron_bo.pdf';
      const fileMimeType = payload.fileMimeType || 'application/pdf';

      const job = {
        jobId: payload.jobId,
        submissionId: payload.submissionId,
        studentName: payload.studentName || '',
        skillCommand:
          payload.skillCommand && payload.skillCommand !== '@@cham-ngu-van-thcs'
            ? payload.skillCommand
            : '@cham-ngu-van-thcs',
        promptText: payload.promptText || '',
        fileDataUrl,
        fileName,
        fileMimeType,
        sourceTabId,
        sourceFrameId,
        geminiTabId: null,
        stage: 'opening_tab',
        createdAt: Date.now(),
      };

      claimedJobIds.delete(job.jobId);
      inMemoryJob = job;

      const createdTab = await chrome.tabs.create({
        url: targetUrl,
        active: true,
      });

      job.geminiTabId = createdTab.id;
      job.stage = 'awaiting_automation';
      await saveActiveJob(job);

      sendResponse({ ok: true, geminiTabId: createdTab.id });
    })().catch((err) => {
      sendResponse({ ok: false, error: err?.message || 'Không thể mở tab Gemini.' });
    });
    return true;
  }

  if (message.type === 'CLAIM_ACTIVE_JOB_FOR_TAB' || message.type === 'GET_ACTIVE_JOB_FOR_TAB') {
    (async () => {
      const job = await getActiveJob();
      const tabId = sender.tab?.id;
      if (!job || !tabId || (job.geminiTabId !== null && job.geminiTabId !== tabId)) {
        sendResponse({ ok: false, job: null });
        return;
      }

      // Atomic one-time claim so Gemini redirects or duplicate probes NEVER run the same job twice!
      if (claimedJobIds.has(job.jobId) || job.stage !== 'awaiting_automation') {
        sendResponse({ ok: false, job: null, alreadyClaimed: true });
        return;
      }

      claimedJobIds.add(job.jobId);
      job.stage = 'automation_claimed';
      inMemoryJob = job;
      // Persist asynchronously without blocking response
      void saveActiveJob(job);

      sendResponse({ ok: true, job });
    })();
    return true;
  }

  if (message.type === 'UPDATE_JOB_STAGE') {
    (async () => {
      const job = await getActiveJob();
      if (job && job.jobId === message.jobId) {
        await saveActiveJob({ ...job, stage: message.stage });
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
        const resultMsg = {
          type: 'DELIVER_GEMINI_RESULT',
          jobId: job.jobId,
          submissionId: job.submissionId,
          rawText: message.rawText,
        };
        let delivered = false;
        try {
          await chrome.tabs.sendMessage(
            job.sourceTabId,
            resultMsg,
            typeof job.sourceFrameId === 'number' ? { frameId: job.sourceFrameId } : undefined
          );
          delivered = true;
        } catch (err) {
          console.warn('Primary frame delivery failed, retrying all frames:', err);
        }

        if (!delivered) {
          try {
            await chrome.tabs.sendMessage(job.sourceTabId, resultMsg);
            delivered = true;
          } catch (fallbackErr) {
            console.warn('Could not deliver result to source tab:', fallbackErr);
          }
        }

        if (delivered) {
          try {
            await chrome.tabs.update(job.sourceTabId, { active: true });
          } catch {
            // Ignore tab focus error
          }
        }
      }

      await clearActiveJob();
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
        await clearActiveJob();
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === 'ATTACH_FILE_MAIN_WORLD' || message.type === 'ATTACH_IMAGE_MAIN_WORLD') {
    (async () => {
      const tabId = sender.tab?.id;
      const fileDataUrl = message.fileDataUrl || message.imageDataUrl;
      const fileName = message.fileName || 'bai_lam_tron_bo.pdf';
      const fallbackMime = message.fileMimeType || 'application/pdf';

      if (!tabId || !fileDataUrl) {
        sendResponse({ ok: false, attached: false });
        return;
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [fileDataUrl, fileName, fallbackMime],
        func: async (dataUrl, fName, fMime) => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const queryAllDeep = (selector, root = document) => {
            const out = [];
            const visit = (node) => {
              if (!node || !node.querySelectorAll) return;
              try {
                out.push(...node.querySelectorAll(selector));
              } catch {
                // ignore invalid selector in shadow root
              }
              const all = node.querySelectorAll('*');
              for (const el of all) {
                if (el.shadowRoot) visit(el.shadowRoot);
              }
            };
            visit(root);
            return out;
          };

          const countAttachments = () => {
            const previewNodes = queryAllDeep(
              [
                'uploader-file-preview',
                '[data-test-id*="file-preview"]',
                '[data-test-id*="attachment"]',
                '.file-preview',
                '.attachment-preview',
                '.new-file-preview',
                'img[src^="blob:"]',
                'button[aria-label*="Remove attachment"]',
                'button[aria-label*="Remove file"]',
                'button[aria-label*="Xóa tệp"]',
                'button[aria-label*="Xóa"]',
              ].join(', ')
            );
            const filenameHits = queryAllDeep('span, div, p').filter((el) => {
              const t = (el.textContent || '').trim();
              return t === fName || (t.includes('.pdf') && t.length < 120);
            });
            return previewNodes.length + filenameHits.length;
          };

          const findComposer = () => {
            const sels = [
              'rich-textarea div[contenteditable="true"]',
              'div.ql-editor[contenteditable="true"]',
              'div[role="textbox"][contenteditable="true"]',
              'textarea[aria-label]',
            ];
            for (const sel of sels) {
              for (const el of queryAllDeep(sel)) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 40 && rect.height > 15) return el;
              }
            }
            return null;
          };

          const composer = findComposer();
          if (!composer) return { attached: false, reason: 'no_composer' };

          const parts = String(dataUrl).split(',');
          const mimeMatch = (parts[0] || '').match(/:(.*?);/);
          const mime = mimeMatch ? mimeMatch[1] : fMime;
          const bstr = atob(parts[1] || '');
          const u8 = new Uint8Array(bstr.length);
          for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
          const file = new File([u8], fName, { type: mime });
          const dt = new DataTransfer();
          dt.items.add(file);

          const before = countAttachments();
          if (before > 0) {
            return { attached: true, via: 'already_present' };
          }

          const waitForAttachment = async (maxWaitMs) => {
            const steps = Math.ceil(maxWaitMs / 250);
            for (let i = 0; i < steps; i++) {
              await sleep(250);
              if (countAttachments() > before) return true;
            }
            return false;
          };

          // 1. MAIN-world Paste event on composer (wait patiently up to 3.75s before trying fallbacks!)
          composer.focus();
          const pasteEvt = new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: dt,
          });
          composer.dispatchEvent(pasteEvt);
          if (await waitForAttachment(3750)) {
            return { attached: true, via: 'main_paste' };
          }

          // 2. MAIN-world Drop event on composer wrapper
          const dropTarget = composer.closest('rich-textarea') || composer.parentElement || composer;
          const dropEvt = new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
          });
          dropTarget.dispatchEvent(dropEvt);
          if (await waitForAttachment(3000)) {
            return { attached: true, via: 'main_drop' };
          }

          // 3. Deep file input search (existing or revealed via upload button)
          let inputs = queryAllDeep('input[type="file"]');
          if (inputs.length === 0) {
            const uploadBtns = queryAllDeep(
              'button[aria-label*="Upload"], button[aria-label*="Tải"], button[aria-label*="Add file"], button[aria-label*="Thêm"], [data-test-id*="upload"], [data-test-id*="add-file"]'
            );
            for (const btn of uploadBtns) {
              const rect = btn.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                btn.click();
                await sleep(450);
                inputs = queryAllDeep('input[type="file"]');
                if (inputs.length > 0) break;
              }
            }
          }
          if (inputs.length > 0) {
            const input = inputs[inputs.length - 1];
            input.files = dt.files;
            input.dispatchEvent(new Event('change', { bubbles: true }));
            if (await waitForAttachment(3000)) {
              return { attached: true, via: 'main_input' };
            }
            return { attached: true, via: 'main_input_assumed' };
          }

          return { attached: false, reason: 'no_preview' };
        },
      });

      const outcome = results?.[0]?.result || { attached: false };
      sendResponse({ ok: true, ...outcome });
    })().catch((err) => {
      sendResponse({ ok: false, attached: false, error: err?.message || 'exec_failed' });
    });
    return true;
  }
});
