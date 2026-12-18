const JOB_STORAGE_KEY = 'nguvan_active_gemini_job_v2';
const MANAGED_GEMINI_TAB_KEY = 'nguvan_managed_gemini_tab_id_v1';
const JOB_TTL_MS = 15 * 60 * 1000;
let inMemoryJob = null;
let managedGeminiTabId = null;
let startJobMutex = Promise.resolve();
let lastStartedSignature = { key: '', at: 0, tabId: null };

async function getManagedGeminiTabId() {
  if (typeof managedGeminiTabId === 'number') return managedGeminiTabId;
  try {
    const data = await chrome.storage.local.get(MANAGED_GEMINI_TAB_KEY);
    if (typeof data[MANAGED_GEMINI_TAB_KEY] === 'number') {
      managedGeminiTabId = data[MANAGED_GEMINI_TAB_KEY];
      return managedGeminiTabId;
    }
  } catch {
    // Ignore storage read error
  }
  return null;
}

async function setManagedGeminiTabId(tabId) {
  managedGeminiTabId = typeof tabId === 'number' ? tabId : null;
  try {
    if (typeof tabId === 'number') {
      await chrome.storage.local.set({ [MANAGED_GEMINI_TAB_KEY]: tabId });
    } else {
      await chrome.storage.local.remove(MANAGED_GEMINI_TAB_KEY);
    }
  } catch {
    // Ignore storage write error
  }
}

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
    const payload = message.payload || {};
    const dedupKey = `${payload.submissionId || ''}:${payload.jobId || ''}`;
    const subOnlyKey = String(payload.submissionId || '');

    // Synchronous guard before entering async mutex
    if (
      inMemoryJob &&
      inMemoryJob.jobId === payload.jobId &&
      inMemoryJob.geminiTabId
    ) {
      sendResponse({ ok: true, geminiTabId: inMemoryJob.geminiTabId, deduplicated: true });
      return;
    }
    if (
      Date.now() - lastStartedSignature.at < 3000 &&
      (lastStartedSignature.key === dedupKey ||
        (subOnlyKey && lastStartedSignature.key.startsWith(`${subOnlyKey}:`))) &&
      lastStartedSignature.tabId
    ) {
      sendResponse({ ok: true, geminiTabId: lastStartedSignature.tabId, deduplicated: true });
      return;
    }

    startJobMutex = startJobMutex
      .catch(() => {})
      .then(async () => {
        const current = await getActiveJob();
        if (current && current.jobId === payload.jobId && current.geminiTabId) {
          sendResponse({ ok: true, geminiTabId: current.geminiTabId, deduplicated: true });
          return;
        }
        if (
          Date.now() - lastStartedSignature.at < 3000 &&
          (lastStartedSignature.key === dedupKey ||
            (subOnlyKey && lastStartedSignature.key.startsWith(`${subOnlyKey}:`))) &&
          lastStartedSignature.tabId
        ) {
          sendResponse({ ok: true, geminiTabId: lastStartedSignature.tabId, deduplicated: true });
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
          className: payload.className || '',
          examTitle: payload.examTitle || '',
          expectedMaxScore: Number(payload.expectedMaxScore) > 0 ? Number(payload.expectedMaxScore) : 10,
          pdfUrl: payload.pdfUrl || '',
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

        inMemoryJob = job;

        // Reuse the extension's single managed Gemini tab if still open so Chrome never accumulates multiple Gemini tabs
        let targetTab = null;
        const prevManagedTabId = await getManagedGeminiTabId();
        if (typeof prevManagedTabId === 'number') {
          try {
            const existing = await chrome.tabs.get(prevManagedTabId);
            if (existing && existing.id) {
              targetTab = await chrome.tabs.update(existing.id, {
                url: targetUrl,
                active: true,
              });
            }
          } catch {
            await setManagedGeminiTabId(null);
          }
        }

        if (!targetTab) {
          targetTab = await chrome.tabs.create({
            url: targetUrl,
            active: true,
          });
        }

        job.geminiTabId = targetTab.id;
        job.stage = 'awaiting_automation';
        inMemoryJob = job;
        lastStartedSignature = { key: dedupKey, at: Date.now(), tabId: targetTab.id };
        await setManagedGeminiTabId(targetTab.id);

        // Respond immediately so the web app never hits a timeout while multi-MB PDF persists in background
        sendResponse({ ok: true, geminiTabId: targetTab.id });
        void saveActiveJob(job);
      })
      .catch((err) => {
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

      // Allow the SAME Gemini tab to re-claim across /app -> /u/0/app account redirects
      // until the prompt has actually been submitted.
      if (job.stage === 'prompt_submitted' || job.stage === 'waiting_for_reply') {
        sendResponse({ ok: false, job: null, alreadyClaimed: true });
        return;
      }

      job.stage = 'automation_claimed';
      inMemoryJob = job;
      void saveActiveJob(job);

      // Omit bulky multi-MB fileDataUrl over IPC here; ATTACH_FILE_MAIN_WORLD reads it directly from memory.
      sendResponse({
        ok: true,
        job: {
          jobId: job.jobId,
          submissionId: job.submissionId,
          studentName: job.studentName,
          className: job.className,
          examTitle: job.examTitle,
          expectedMaxScore: job.expectedMaxScore || 10,
          pdfUrl: job.pdfUrl || '',
          skillCommand: job.skillCommand,
          promptText: job.promptText,
          fileName: job.fileName,
          fileMimeType: job.fileMimeType,
          hasFile: Boolean(job.fileDataUrl),
          stage: job.stage,
        },
      });
    })();
    return true;
  }

  if (message.type === 'GET_JOB_FILE_DATA') {
    (async () => {
      const job = await getActiveJob();
      if (!job || (message.jobId && job.jobId !== message.jobId)) {
        sendResponse({ ok: false, fileDataUrl: '' });
        return;
      }
      sendResponse({
        ok: true,
        fileDataUrl: job.fileDataUrl || '',
        fileName: job.fileName || 'bai_lam_tron_bo.pdf',
        fileMimeType: job.fileMimeType || 'application/pdf',
      });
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

  if (message.type === 'CANCEL_GEMINI_JOB' || message.type === 'GEMINI_JOB_ERROR') {
    (async () => {
      const job = await getActiveJob();
      if (job && (!message.jobId || job.jobId === message.jobId)) {
        if (job.sourceTabId) {
          const errMsg = {
            type: 'DELIVER_GEMINI_ERROR',
            jobId: job.jobId,
            submissionId: job.submissionId,
            error: message.error || 'Đã hủy tác vụ chấm trên Gemini.',
          };
          let deliveredErr = false;
          try {
            await chrome.tabs.sendMessage(
              job.sourceTabId,
              errMsg,
              typeof job.sourceFrameId === 'number' ? { frameId: job.sourceFrameId } : undefined
            );
            deliveredErr = true;
          } catch {
            // Try broadcasting to all frames on source tab
          }
          if (!deliveredErr) {
            try {
              await chrome.tabs.sendMessage(job.sourceTabId, errMsg);
              deliveredErr = true;
            } catch {
              // Ignore closed source tab
            }
          }
          if (deliveredErr && message.type === 'GEMINI_JOB_ERROR') {
            try {
              await chrome.tabs.update(job.sourceTabId, { active: true });
            } catch {
              // Ignore focus error
            }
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
      const activeJob =
        inMemoryJob && (!message.jobId || inMemoryJob.jobId === message.jobId)
          ? inMemoryJob
          : await getActiveJob();
      const fileDataUrl =
        message.fileDataUrl || message.imageDataUrl || activeJob?.fileDataUrl || '';
      const fileName = message.fileName || activeJob?.fileName || 'bai_lam_tron_bo.pdf';
      const fallbackMime = message.fileMimeType || activeJob?.fileMimeType || 'application/pdf';

      if (!tabId || !fileDataUrl) {
        sendResponse({ ok: false, attached: false, reason: 'missing_payload' });
        return;
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [fileDataUrl, fileName, fallbackMime],
        func: async (dataUrl, fName, fMime) => {
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const isVisible = (el) => {
            if (!el || !el.getBoundingClientRect) return false;
            const r = el.getBoundingClientRect();
            const st = window.getComputedStyle(el);
            return r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
          };

          const queryAllDeep = (selector, root = document) => {
            const out = [];
            const visit = (node) => {
              if (!node || !node.querySelectorAll) return;
              try {
                out.push(...node.querySelectorAll(selector));
              } catch {
                // ignore invalid selector
              }
              const all = node.querySelectorAll('*');
              for (const el of all) {
                if (el.shadowRoot) visit(el.shadowRoot);
              }
            };
            visit(root);
            return out;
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

          const inputContainer =
            composer.closest(
              'input-area-v2, input-container, chat-input, .input-area, .input-area-container, [data-test-id*="input-area"], .text-input-field, form'
            ) ||
            composer.parentElement?.parentElement?.parentElement?.parentElement ||
            document.body;

          const countAttachments = () => {
            const previewNodes = queryAllDeep(
              [
                'uploader-file-preview',
                'uploader-file-preview-container',
                'file-preview',
                '[data-test-id*="file-preview"]',
                '[data-test-id*="attachment-preview"]',
                '.file-preview',
                '.attachment-preview',
                '.new-file-preview',
                'img[src^="blob:"]',
                'button[aria-label*="Remove attachment"]',
                'button[aria-label*="Remove file"]',
                'button[aria-label*="Xóa tệp"]',
                'button[aria-label*="Gỡ tệp"]',
              ].join(', '),
              document
            );
            const filenameHits = queryAllDeep('span, div, p', inputContainer).filter((el) => {
              const t = (el.textContent || '').trim();
              return t === fName || (fName.length > 8 && t.includes(fName.slice(0, 16)) && t.length < 140);
            });
            return previewNodes.length + filenameHits.length;
          };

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

          const waitForAttachment = async (maxWaitMs) => {
            const steps = Math.ceil(maxWaitMs / 250);
            for (let i = 0; i < steps; i++) {
              await sleep(250);
              if (countAttachments() > before) return true;
            }
            return false;
          };

          const assignFilesToInput = (inputEl) => {
            const nativeSetter = Object.getOwnPropertyDescriptor(
              window.HTMLInputElement.prototype,
              'files'
            )?.set;
            if (nativeSetter) {
              nativeSetter.call(inputEl, dt.files);
            } else {
              inputEl.files = dt.files;
            }
            inputEl.dispatchEvent(new Event('input', { bubbles: true }));
            inputEl.dispatchEvent(new Event('change', { bubbles: true }));
          };

          const tryUploadViaInterceptedButton = async () => {
            const existingInputs = queryAllDeep('input[type="file"]', document).filter((inp) => {
              const acc = (inp.getAttribute('accept') || '').toLowerCase();
              if (mime === 'application/pdf' && acc && acc.startsWith('image/') && !acc.includes('pdf') && !acc.includes('*')) {
                return false;
              }
              return true;
            });

            if (existingInputs.length > 0) {
              const targetInp = existingInputs[existingInputs.length - 1];
              assignFilesToInput(targetInp);
              if (await waitForAttachment(2200)) {
                return { attached: true, via: 'existing_input' };
              }
            }

            const origClick = window.HTMLInputElement.prototype.click;
            let capturedInput = null;
            window.HTMLInputElement.prototype.click = function () {
              if (this && String(this.type).toLowerCase() === 'file') {
                capturedInput = this;
                return;
              }
              return origClick.apply(this, arguments);
            };

            try {
              const triggerBtns = queryAllDeep(
                [
                  'button[aria-label*="Open upload"]',
                  'button[aria-label*="Mở trình đơn"]',
                  'button[aria-label*="Upload"]',
                  'button[aria-label*="Tải"]',
                  'button[aria-label*="Add file"]',
                  'button[aria-label*="Thêm"]',
                  '[data-test-id*="upload-file"]',
                  '[data-test-id*="add-file"]',
                  'uploader button',
                ].join(', '),
                inputContainer
              ).filter(isVisible);

              if (triggerBtns.length === 0) {
                for (const btn of queryAllDeep('button', inputContainer)) {
                  if (!isVisible(btn)) continue;
                  const iconTxt = (btn.textContent || '').trim().toLowerCase();
                  const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
                  if (
                    iconTxt === 'add' ||
                    iconTxt === 'add_2' ||
                    iconTxt === 'add_circle' ||
                    iconTxt === 'attach_file' ||
                    aria.includes('plus') ||
                    aria.includes('thêm') ||
                    aria.includes('upload') ||
                    aria.includes('tải')
                  ) {
                    triggerBtns.push(btn);
                  }
                }
              }

              for (const trigger of triggerBtns) {
                capturedInput = null;
                trigger.click();
                await sleep(380);

                if (capturedInput) {
                  assignFilesToInput(capturedInput);
                  if (await waitForAttachment(2800)) {
                    return { attached: true, via: 'intercepted_direct' };
                  }
                }

                const menuCandidates = queryAllDeep(
                  '[role="menuitem"], [role="option"], [data-test-id*="upload"], [data-test-id*="local"], .mat-mdc-menu-item, button',
                  document.body
                ).filter(isVisible);

                for (const item of menuCandidates) {
                  if (item === trigger) continue;
                  const label = (
                    (item.textContent || '') +
                    ' ' +
                    (item.getAttribute('aria-label') || '') +
                    ' ' +
                    (item.getAttribute('data-test-id') || '')
                  ).toLowerCase();

                  if (
                    label.includes('google drive') ||
                    label.includes('github') ||
                    label.includes('import code') ||
                    label.includes('canvas')
                  ) {
                    continue;
                  }

                  const isUploadMenuItem =
                    label.includes('upload file') ||
                    label.includes('upload image') ||
                    label.includes('upload from') ||
                    label.includes('add file') ||
                    label.includes('tải tệp') ||
                    label.includes('tải ảnh') ||
                    label.includes('tải lên') ||
                    label.includes('thêm tệp') ||
                    label.includes('chọn tệp') ||
                    label.includes('từ máy tính') ||
                    label.includes('from computer') ||
                    label.includes('local-images-files') ||
                    label.includes('hidden-local-file-upload');

                  if (!isUploadMenuItem) continue;

                  capturedInput = null;
                  item.click();
                  await sleep(420);

                  if (capturedInput) {
                    assignFilesToInput(capturedInput);
                    if (await waitForAttachment(3000)) {
                      return { attached: true, via: 'intercepted_menu_item' };
                    }
                  } else {
                    const lateInputs = queryAllDeep('input[type="file"]', document);
                    if (lateInputs.length > 0) {
                      assignFilesToInput(lateInputs[lateInputs.length - 1]);
                      if (await waitForAttachment(2500)) {
                        return { attached: true, via: 'late_input_after_menu' };
                      }
                    }
                  }
                }
              }
            } finally {
              window.HTMLInputElement.prototype.click = origClick;
            }
            return null;
          };

          const tryDragAndDropSequence = async () => {
            const targets = [
              inputContainer,
              composer.closest('rich-textarea'),
              composer,
              document.querySelector('chat-window, main'),
            ].filter(Boolean);

            for (const target of targets) {
              for (const evtName of ['dragenter', 'dragover', 'drop']) {
                const dragEvt = new DragEvent(evtName, {
                  bubbles: true,
                  cancelable: true,
                  composed: true,
                  dataTransfer: dt,
                });
                target.dispatchEvent(dragEvt);
                await sleep(90);
              }
              if (await waitForAttachment(2200)) {
                return { attached: true, via: 'main_drop_sequence' };
              }
            }
            return null;
          };

          const tryPasteSequence = async () => {
            composer.focus();
            const pasteEvt = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt,
            });
            composer.dispatchEvent(pasteEvt);
            if (await waitForAttachment(2500)) {
              return { attached: true, via: 'main_paste' };
            }
            return null;
          };

          const isPdf = mime === 'application/pdf' || String(fName).toLowerCase().endsWith('.pdf');

          if (isPdf) {
            const resHook = await tryUploadViaInterceptedButton();
            if (resHook) return resHook;

            const resDrop = await tryDragAndDropSequence();
            if (resDrop) return resDrop;

            const resPaste = await tryPasteSequence();
            if (resPaste) return resPaste;
          } else {
            const resPaste = await tryPasteSequence();
            if (resPaste) return resPaste;

            const resDrop = await tryDragAndDropSequence();
            if (resDrop) return resDrop;

            const resHook = await tryUploadViaInterceptedButton();
            if (resHook) return resHook;
          }

          return { attached: false, reason: 'all_strategies_exhausted' };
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
