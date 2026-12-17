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

      if (claimedJobIds.has(job.jobId) || job.stage !== 'awaiting_automation') {
        sendResponse({ ok: false, job: null, alreadyClaimed: true });
        return;
      }

      claimedJobIds.add(job.jobId);
      job.stage = 'automation_claimed';
      inMemoryJob = job;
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

          // Scope attachment detection STRICTLY to the composer/input container (never chat sidebar!)
          const inputContainer =
            composer.closest(
              'input-container, .input-area, .input-area-container, [data-test-id*="input-area"], .text-input-field, form'
            ) ||
            composer.parentElement?.parentElement?.parentElement?.parentElement ||
            document.body;

          const countAttachments = () => {
            const previewNodes = queryAllDeep(
              [
                'uploader-file-preview',
                'uploader-file-preview-container',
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
              inputContainer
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

          // Helper: Intercept HTMLInputElement.prototype.click so clicking Gemini's "+ -> Upload files"
          // captures the EXACT Angular-bound <input type="file"> without opening an OS file dialog!
          const tryUploadViaInterceptedButton = async () => {
            // First check if a compatible <input type="file"> already exists inside inputContainer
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

              // Also search for "+" icon button inside inputContainer if aria-labels differ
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

                // Gemini "+" opens a CDK overlay popover menu: look for "Upload files" / "Tải tệp lên"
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

                  const isUploadMenuItem =
                    label.includes('upload file') ||
                    label.includes('upload image') ||
                    label.includes('tải tệp') ||
                    label.includes('tải lên') ||
                    label.includes('từ máy tính') ||
                    label.includes('from computer') ||
                    label.includes('local-images-files') ||
                    label.includes('hidden-local-file-upload');

                  if (!isUploadMenuItem) continue;

                  capturedInput = null;
                  item.click();
                  await sleep(380);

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
                  break;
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
            // For PDFs: Intercepted Angular file upload & full dragenter->dragover->drop are the native Gemini upload paths
            const resHook = await tryUploadViaInterceptedButton();
            if (resHook) return resHook;

            const resDrop = await tryDragAndDropSequence();
            if (resDrop) return resDrop;

            const resPaste = await tryPasteSequence();
            if (resPaste) return resPaste;
          } else {
            // For images: paste -> drop -> intercepted upload button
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
