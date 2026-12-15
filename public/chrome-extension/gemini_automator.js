(function () {
  const OVERLAY_ID = 'nguvan-gemini-skill-overlay';
  let isRunning = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function dataUrlToFile(dataUrl, fileName) {
    const parts = String(dataUrl).split(',');
    const mimeMatch = (parts[0] || '').match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const bstr = atob(parts[1] || '');
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) {
      u8[i] = bstr.charCodeAt(i);
    }
    return new File([u8], fileName || 'tron_bo_bai_lam.png', { type: mime });
  }

  function showOverlay(text, opts = {}) {
    let box = document.getElementById(OVERLAY_ID);
    if (!box) {
      box = document.createElement('div');
      box.id = OVERLAY_ID;
      box.style.cssText = [
        'position:fixed',
        'right:20px',
        'bottom:20px',
        'z-index:2147483647',
        'max-width:360px',
        'background:#0f172a',
        'color:#f8fafc',
        'border:1px solid #334155',
        'border-radius:14px',
        'padding:14px 16px',
        'box-shadow:0 12px 32px rgba(15,23,42,0.35)',
        'font-family:system-ui,-apple-system,sans-serif',
        'font-size:13px',
        'line-height:1.45',
      ].join(';');
      document.body.appendChild(box);
    }

    box.innerHTML = '';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;margin-bottom:4px;color:#93c5fd;';
    title.textContent = opts.title || 'Ngữ văn THCS · Tự động chấm Skill';
    box.appendChild(title);

    const body = document.createElement('div');
    body.textContent = text;
    box.appendChild(body);

    if (opts.onCancel) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = opts.cancelLabel || 'Hủy tự động';
      btn.style.cssText = [
        'margin-top:10px',
        'padding:5px 10px',
        'border-radius:8px',
        'border:1px solid #475569',
        'background:#1e293b',
        'color:#f8fafc',
        'font-size:12px',
        'font-weight:600',
        'cursor:pointer',
      ].join(';');
      btn.onclick = opts.onCancel;
      box.appendChild(btn);
    }
  }

  function removeOverlay(delayMs = 0) {
    setTimeout(() => {
      const box = document.getElementById(OVERLAY_ID);
      if (box) box.remove();
    }, delayMs);
  }

  function findComposer() {
    const selectors = [
      'rich-textarea div[contenteditable="true"]',
      'div.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea[aria-label]',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 15) {
          return el;
        }
      }
    }
    return null;
  }

  function isElementVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility !== 'hidden'
    );
  }

  function findSendButton() {
    const candidates = Array.from(document.querySelectorAll('button'));
    for (const btn of candidates) {
      if (!isElementVisible(btn)) continue;
      const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
      const testId = (btn.getAttribute('data-test-id') || '').toLowerCase();
      const cls = (btn.className || '').toLowerCase();
      if (
        aria.includes('send') ||
        aria.includes('gửi') ||
        testId.includes('send') ||
        cls.includes('send-button')
      ) {
        return btn;
      }
    }
    return null;
  }

  function isButtonEnabled(btn) {
    if (!btn) return false;
    if (btn.disabled) return false;
    if (btn.getAttribute('aria-disabled') === 'true') return false;
    return true;
  }

  function isGeminiStreaming() {
    const candidates = Array.from(document.querySelectorAll('button'));
    for (const btn of candidates) {
      if (!isElementVisible(btn)) continue;
      const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
      const matTooltip = (btn.getAttribute('mattooltip') || '').toLowerCase();
      if (
        aria.includes('stop') ||
        aria.includes('dừng') ||
        matTooltip.includes('stop') ||
        matTooltip.includes('dừng')
      ) {
        return true;
      }
    }
    return false;
  }

  function getModelResponseElements() {
    const selectors = [
      'model-response',
      'message-content',
      '[data-message-author-role="model"]',
      '.model-response-text',
    ];
    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) return found;
    }
    return [];
  }

  function hasValidResultJson(text) {
    if (!text || text.length < 40) return false;
    const hasQuestionsKey = text.includes('"questions"') || text.includes('"scores"');
    if (!hasQuestionsKey) return false;

    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    let m;
    while ((m = fenceRegex.exec(text)) !== null) {
      try {
        const parsed = JSON.parse((m[1] || '').trim());
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.questions)) {
          return true;
        }
      } catch {
        // Still streaming or malformed block
      }
    }

    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        const parsed = JSON.parse(text.slice(first, last + 1));
        if (parsed && typeof parsed === 'object' && Array.isArray(parsed.questions)) {
          return true;
        }
      } catch {
        // Still streaming
      }
    }
    return false;
  }

  function insertTextIntoComposer(composer, text) {
    composer.focus();
    if (composer.tagName === 'TEXTAREA') {
      composer.value = (composer.value || '') + text;
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }

    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(composer);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
    }

    const inserted = document.execCommand('insertText', false, text);
    if (!inserted) {
      composer.textContent = (composer.textContent || '') + text;
      composer.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          data: text,
          inputType: 'insertText',
        })
      );
    }
  }

  async function tryAttachImage(composer, file) {
    const dt = new DataTransfer();
    dt.items.add(file);

    const beforePreviews = document.querySelectorAll(
      'uploader-file-preview, [data-test-id*="file-preview"], .file-preview, img[src^="blob:"]'
    ).length;

    // Strategy 1: Synthetic Paste event
    composer.focus();
    const pasteEvt = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    composer.dispatchEvent(pasteEvt);

    await sleep(1100);
    const afterPastePreviews = document.querySelectorAll(
      'uploader-file-preview, [data-test-id*="file-preview"], .file-preview, img[src^="blob:"]'
    ).length;
    if (afterPastePreviews > beforePreviews) return true;

    // Strategy 2: Synthetic Drop event on composer wrapper
    const dropTarget = composer.closest('rich-textarea') || composer.parentElement || composer;
    const dropEvt = new DragEvent('drop', {
      bubbles: true,
      cancelable: true,
      dataTransfer: dt,
    });
    dropTarget.dispatchEvent(dropEvt);

    await sleep(1000);
    const afterDropPreviews = document.querySelectorAll(
      'uploader-file-preview, [data-test-id*="file-preview"], .file-preview, img[src^="blob:"]'
    ).length;
    if (afterDropPreviews > beforePreviews) return true;

    // Strategy 3: Hidden file input if rendered in DOM
    const fileInput = document.querySelector('input[type="file"]');
    if (fileInput) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(900);
      return true;
    }

    return false;
  }

  async function selectMatchingSkillSuggestionIfOpen(skillCmd) {
    const cleanNeedle = String(skillCmd || '')
      .replace(/^[@/]+/, '')
      .toLowerCase();
    if (!cleanNeedle) return;

    const options = Array.from(
      document.querySelectorAll('[role="option"], mat-option, .mention-menu-item, [role="menuitem"]')
    ).filter(isElementVisible);

    const match = options.find((opt) =>
      (opt.textContent || '').toLowerCase().includes(cleanNeedle)
    );
    if (match) {
      match.click();
      await sleep(350);
    }
  }

  async function runAutomation(job) {
    if (isRunning) return;
    isRunning = true;

    let cancelled = false;
    const onCancel = () => {
      cancelled = true;
      chrome.runtime.sendMessage({
        type: 'CANCEL_GEMINI_JOB',
        jobId: job.jobId,
        error: 'Giáo viên đã hủy thao tác tự động trên Gemini.',
      });
      removeOverlay();
    };

    try {
      showOverlay(
        `Đang chờ khung chat Gemini sẵn sàng cho bài của ${job.studentName || 'học sinh'}...`,
        { onCancel }
      );

      let composer = null;
      for (let i = 0; i < 60 && !cancelled; i++) {
        composer = findComposer();
        if (composer) break;
        await sleep(400);
      }

      if (cancelled) return;
      if (!composer) {
        showOverlay(
          'Không tìm thấy ô nhập chat trên Gemini (có thể chưa đăng nhập Google). Cô/thầy đăng nhập xong rồi bấm dán Ctrl+V ảnh đang nằm sẵn trong clipboard.',
          { title: 'Cần đăng nhập Google Gemini', onCancel, cancelLabel: 'Đóng' }
        );
        return;
      }

      const initialResponseCount = getModelResponseElements().length;

      showOverlay('Đang tự động dán ảnh trọn bộ bài làm vào Gemini...', { onCancel });
      const imageFile = dataUrlToFile(job.imageDataUrl, job.imageFileName);
      const attached = await tryAttachImage(composer, imageFile);

      if (cancelled) return;

      const rawSkillCmd = (job.skillCommand || '@cham-ngu-van-thcs').trim();
      const skillCmd = rawSkillCmd === '@@cham-ngu-van-thcs' ? '@cham-ngu-van-thcs' : rawSkillCmd;
      showOverlay(`Đang gọi skill ${skillCmd} kèm ảnh trọn bộ...`, { onCancel });

      // Type ONLY the skill command (e.g. @cham-ngu-van-thcs) and select suggestion if open
      insertTextIntoComposer(composer, `${skillCmd} `);
      await sleep(550);
      await selectMatchingSkillSuggestionIfOpen(skillCmd);

      if (!attached) {
        showOverlay(
          `Đã điền ${skillCmd}. Nếu chưa thấy ảnh đính kèm, cô/thầy bấm Ctrl+V để dán ảnh rồi bấm Gửi — hệ thống vẫn tự động đợi lấy điểm về!`,
          { onCancel }
        );
      } else {
        showOverlay(`Đã đính kèm ảnh & gọi ${skillCmd}. Đang bấm Gửi...`, {
          onCancel,
        });
      }

      // Wait briefly for image upload / send button readiness, then click Send
      if (attached) {
        let sendBtn = null;
        for (let i = 0; i < 20 && !cancelled; i++) {
          sendBtn = findSendButton();
          if (sendBtn && isButtonEnabled(sendBtn)) break;
          await sleep(450);
        }
        if (cancelled) return;
        if (sendBtn && isButtonEnabled(sendBtn)) {
          sendBtn.click();
        } else {
          composer.focus();
          composer.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
            })
          );
        }
      }

      await chrome.runtime.sendMessage({
        type: 'UPDATE_JOB_STAGE',
        jobId: job.jobId,
        stage: 'waiting_for_reply',
      });

      showOverlay(
        `Gemini đang chấm bài bằng ${skillCmd}... Hệ thống sẽ tự động lấy điểm JSON về lại ứng dụng ngay khi xong.`,
        { onCancel }
      );

      // Watch for Gemini's response to complete and contain valid JSON
      let settledTicks = 0;
      let noJsonWarningShown = false;

      for (let tick = 0; tick < 200 && !cancelled; tick++) {
        await sleep(900);

        const responses = getModelResponseElements();
        if (responses.length <= initialResponseCount && responses.length === 0) {
          continue;
        }

        const latestEl = responses[responses.length - 1];
        const latestText = (latestEl?.innerText || latestEl?.textContent || '').trim();
        const streaming = isGeminiStreaming();

        if (!streaming && latestText.length > 30) {
          if (hasValidResultJson(latestText)) {
            settledTicks += 1;
            if (settledTicks >= 2) {
              showOverlay('Đã nhận đủ điểm JSON! Đang tự động đổ về sổ điểm...', {
                title: 'Hoàn tất chấm bài',
              });
              await chrome.runtime.sendMessage({
                type: 'GEMINI_RESULT_READY',
                jobId: job.jobId,
                rawText: latestText,
              });
              removeOverlay(2500);
              return;
            }
          } else {
            settledTicks = 0;
            if (!noJsonWarningShown && tick > 5) {
              noJsonWarningShown = true;
              showOverlay(
                'Gemini đã trả lời nhưng chưa thấy khối ```json ... ```. Cô/thầy có thể nhắn thêm "Xuất khối json theo skill" — tiện ích vẫn đang chờ để tự kéo điểm về.',
                { onCancel }
              );
            }
          }
        } else {
          settledTicks = 0;
        }
      }
    } finally {
      isRunning = false;
    }
  }

  // Ask background worker if THIS tab was opened for an active grading job
  let attempts = 0;
  const probeTimer = setInterval(() => {
    attempts += 1;
    chrome.runtime.sendMessage({ type: 'GET_ACTIVE_JOB_FOR_TAB' }, (res) => {
      if (chrome.runtime.lastError) return;
      if (res?.ok && res.job) {
        clearInterval(probeTimer);
        void runAutomation(res.job);
      } else if (attempts >= 10) {
        clearInterval(probeTimer);
      }
    });
  }, 500);
})();
