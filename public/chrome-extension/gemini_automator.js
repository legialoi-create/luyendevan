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
        'max-width:390px',
        'background:#0f172a',
        'color:#f8fafc',
        'border:1px solid #334155',
        'border-radius:14px',
        'padding:14px 16px',
        'box-shadow:0 12px 32px rgba(15,23,42,0.38)',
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

    const actions = Array.isArray(opts.actions) ? opts.actions : [];
    if (actions.length > 0 || opts.onCancel) {
      const btnRow = document.createElement('div');
      btnRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:10px;';

      for (const act of actions) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = act.label;
        b.style.cssText = act.primary
          ? 'padding:6px 11px;border-radius:8px;border:1px solid #2563eb;background:#2563eb;color:#ffffff;font-size:12px;font-weight:700;cursor:pointer;'
          : 'padding:6px 11px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:600;cursor:pointer;';
        b.onclick = act.onClick;
        btnRow.appendChild(b);
      }

      if (opts.onCancel) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = opts.cancelLabel || 'Hủy tự động';
        btn.style.cssText =
          'padding:6px 11px;border-radius:8px;border:1px solid #475569;background:#1e293b;color:#cbd5e1;font-size:12px;font-weight:600;cursor:pointer;';
        btn.onclick = opts.onCancel;
        btnRow.appendChild(btn);
      }

      box.appendChild(btnRow);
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
      const testId = (btn.getAttribute('data-test-id') || '').toLowerCase();
      const cls = (btn.className || '').toLowerCase();
      const iconText = (btn.textContent || '').trim().toLowerCase();
      if (
        aria.includes('stop') ||
        aria.includes('dừng') ||
        matTooltip.includes('stop') ||
        matTooltip.includes('dừng') ||
        testId.includes('stop') ||
        cls.includes('stop-button') ||
        iconText === 'stop' ||
        iconText === 'stop_circle'
      ) {
        return true;
      }
    }
    const spinners = Array.from(
      document.querySelectorAll('[aria-busy="true"][role="progressbar"], .loading-spinner, mat-spinner')
    );
    if (spinners.some((el) => isElementVisible(el))) {
      return true;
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

  function collectTextDeep(root) {
    if (!root) return '';
    const chunks = [];

    function walk(node) {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        const val = node.nodeValue || '';
        if (val) chunks.push(val);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
        return;
      }

      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node.tagName || '').toLowerCase();
        const cls = typeof node.className === 'string' ? node.className.toLowerCase() : '';
        if (
          tag === 'script' ||
          tag === 'style' ||
          tag === 'svg' ||
          tag === 'mat-icon' ||
          tag === 'button' ||
          tag === 'model-thoughts' ||
          cls.includes('thoughts-container') ||
          cls.includes('thought-process')
        ) {
          return;
        }
      }

      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }

      const children = node.childNodes;
      for (let i = 0; i < children.length; i++) {
        walk(children[i]);
      }

      if (node.nodeType === Node.ELEMENT_NODE) {
        const tag = (node.tagName || '').toLowerCase();
        if (tag === 'p' || tag === 'div' || tag === 'li' || tag === 'br' || tag === 'pre' || tag === 'tr') {
          chunks.push('\n');
        }
      }
    }

    walk(root);
    return chunks.join('');
  }

  function tryParseGradeJsonSnippet(snippet) {
    if (!snippet || snippet.length < 20) return null;
    const cleaned = snippet
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u00A0\u200B\uFEFF]/g, ' ')
      .replace(/^\s*\/\/.*$/gm, '')
      .trim();

    const attempts = [
      cleaned,
      cleaned.replace(/,\s*([}\]])/g, '$1'),
      cleaned
        .replace(/:\s*(\d+),(\d+)(\s*[,}\]])/g, ': $1.$2$3')
        .replace(/,\s*([}\]])/g, '$1'),
    ];

    for (const attempt of attempts) {
      try {
        const parsed = JSON.parse(attempt);
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          (Array.isArray(parsed.questions) ||
            (parsed.scores && typeof parsed.scores === 'object'))
        ) {
          return parsed;
        }
      } catch {
        // Try next normalization
      }
    }
    return null;
  }

  function extractBalancedBraceSpans(text) {
    const spans = [];
    const len = text.length;
    const stack = [];
    let inString = false;
    let escaped = false;

    for (let i = 0; i < len; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        stack.push(i);
      } else if (ch === '}' && stack.length > 0) {
        const start = stack.pop();
        if (i - start >= 30) {
          spans.push(text.slice(start, i + 1));
        }
      }
    }
    return spans;
  }

  function extractValidResultJsonObject(text) {
    if (!text || text.length < 30) return null;
    if (!text.includes('"questions"') && !text.includes('"scores"')) return null;

    // 1. Check fenced markdown code blocks (from last to first)
    const fenceMatches = [];
    const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
    let m;
    while ((m = fenceRegex.exec(text)) !== null) {
      if (m[1]) fenceMatches.push(m[1].trim());
    }
    for (let i = fenceMatches.length - 1; i >= 0; i--) {
      const parsed = tryParseGradeJsonSnippet(fenceMatches[i]);
      if (parsed) return parsed;
    }

    // 2. Check all balanced { ... } JSON spans (from last/innermost or outer end backwards)
    const spans = extractBalancedBraceSpans(text);
    for (let i = spans.length - 1; i >= 0; i--) {
      if (!spans[i].includes('"questions"') && !spans[i].includes('"scores"')) continue;
      const parsed = tryParseGradeJsonSnippet(spans[i]);
      if (parsed) return parsed;
    }

    return null;
  }

  function gatherCandidateTextsFromRoot(root) {
    const texts = [];
    if (!root) return texts;

    // First priority: explicit code blocks inside response (skip Copy/language UI noise)
    const codeNodes = root.querySelectorAll(
      'code-block, pre, code, .code-container, .cm-content, [data-test-id*="code"]'
    );
    for (let i = codeNodes.length - 1; i >= 0; i--) {
      const node = codeNodes[i];
      const deep = collectTextDeep(node).trim();
      if (deep) texts.push(deep);
      const tc = (node.textContent || '').trim();
      if (tc && tc !== deep) texts.push(tc);
    }

    // Second priority: message body containers (excluding thoughts)
    const bodyNodes = root.querySelectorAll('message-content, .model-response-text, .markdown');
    for (let i = bodyNodes.length - 1; i >= 0; i--) {
      const node = bodyNodes[i];
      const deep = collectTextDeep(node).trim();
      if (deep) texts.push(deep);
      const it = (node.innerText || '').trim();
      if (it && it !== deep) texts.push(it);
    }

    // Third priority: root itself
    const rootDeep = collectTextDeep(root).trim();
    if (rootDeep) texts.push(rootDeep);
    const rootInner = (root.innerText || '').trim();
    if (rootInner && rootInner !== rootDeep) texts.push(rootInner);
    const rootTc = (root.textContent || '').trim();
    if (rootTc && rootTc !== rootDeep && rootTc !== rootInner) texts.push(rootTc);

    return texts;
  }

  function findValidGradeFromResponseOrPage(latestEl) {
    if (latestEl) {
      const localTexts = gatherCandidateTextsFromRoot(latestEl);
      for (const txt of localTexts) {
        const parsed = extractValidResultJsonObject(txt);
        if (parsed) return { parsed, rawSourceText: txt };
      }
    }

    // Fallback: check Canvas / side editor / any code-block across the page
    const pageCodeNodes = document.querySelectorAll(
      'immersive-editor, [class*="canvas"], code-block, pre, .cm-content'
    );
    for (let i = pageCodeNodes.length - 1; i >= 0; i--) {
      const node = pageCodeNodes[i];
      const deep = collectTextDeep(node).trim();
      const parsedDeep = extractValidResultJsonObject(deep);
      if (parsedDeep) return { parsed: parsedDeep, rawSourceText: deep };

      const tc = (node.textContent || '').trim();
      const parsedTc = extractValidResultJsonObject(tc);
      if (parsedTc) return { parsed: parsedTc, rawSourceText: tc };
    }

    return null;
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

  async function submitFollowUpMessage(text) {
    const composer = findComposer();
    if (!composer) return false;
    insertTextIntoComposer(composer, text);
    await sleep(300);
    const sendBtn = findSendButton();
    if (sendBtn && isButtonEnabled(sendBtn)) {
      sendBtn.click();
      return true;
    }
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
    return true;
  }

  async function tryAttachImage(composer, file, rawDataUrl, fileName) {
    // Prefer MAIN-world injection via background scripting (bypasses Chrome isolated-world DataTransfer stripping)
    try {
      const mainRes = await chrome.runtime.sendMessage({
        type: 'ATTACH_IMAGE_MAIN_WORLD',
        imageDataUrl: rawDataUrl,
        fileName: fileName || file.name,
      });
      if (mainRes?.ok && mainRes?.attached) {
        return true;
      }
    } catch {
      // Fall back to isolated-world strategies below
    }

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

    for (let attempt = 0; attempt < 6; attempt++) {
      const options = Array.from(
        document.querySelectorAll('[role="option"], mat-option, .mention-menu-item, [role="menuitem"]')
      ).filter(isElementVisible);

      const match = options.find((opt) =>
        (opt.textContent || '').toLowerCase().includes(cleanNeedle)
      );
      if (match) {
        match.click();
        await sleep(350);
        return;
      }
      await sleep(200);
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

    const deliverParsedResult = async (parsedObj) => {
      const normalizedFencedPayload = `\`\`\`json\n${JSON.stringify(parsedObj, null, 2)}\n\`\`\``;
      showOverlay('Đã nhận đủ điểm JSON! Đang tự động đổ về sổ điểm...', {
        title: 'Hoàn tất chấm bài',
      });
      await chrome.runtime.sendMessage({
        type: 'GEMINI_RESULT_READY',
        jobId: job.jobId,
        rawText: normalizedFencedPayload,
      });
      removeOverlay(2500);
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
      const attached = await tryAttachImage(composer, imageFile, job.imageDataUrl, job.imageFileName);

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

      let settledTicks = 0;
      let lastSnapshot = '';
      let stableTextTicks = 0;
      let noJsonWarningShown = false;

      for (let tick = 0; tick < 360 && !cancelled; tick++) {
        await sleep(900);

        const responses = getModelResponseElements();
        if (responses.length === 0 || responses.length <= initialResponseCount) {
          continue;
        }

        const latestEl = responses[responses.length - 1];
        const latestText = (collectTextDeep(latestEl) || latestEl?.innerText || '').trim();
        const streaming = isGeminiStreaming();

        if (latestText && latestText === lastSnapshot) {
          stableTextTicks += 1;
        } else {
          lastSnapshot = latestText;
          stableTextTicks = 0;
        }

        if (latestText.length > 30 && ((!streaming && stableTextTicks >= 1) || stableTextTicks >= 5)) {
          const found = findValidGradeFromResponseOrPage(latestEl);
          if (found) {
            settledTicks += 1;
            if (settledTicks >= 2) {
              await deliverParsedResult(found.parsed);
              return;
            }
          } else {
            settledTicks = 0;
            // Wait until Gemini has stopped generating & text has been stable for ~7 seconds
            if (!noJsonWarningShown && stableTextTicks >= 7) {
              noJsonWarningShown = true;
              showOverlay(
                'Gemini đã trả lời xong nhưng chưa thấy khối ```json ... ```. Cô/thầy có thể bấm nút dưới để tự nhắc Gemini xuất khối JSON theo đúng skill:',
                {
                  onCancel,
                  actions: [
                    {
                      label: 'Tự nhắc Gemini xuất JSON',
                      primary: true,
                      onClick: async () => {
                        noJsonWarningShown = false;
                        stableTextTicks = 0;
                        settledTicks = 0;
                        showOverlay(
                          'Đang gửi yêu cầu xuất khối JSON theo đúng biểu điểm bài này...',
                          { onCancel }
                        );
                        await submitFollowUpMessage(
                          'Hãy xuất kết quả chấm trên thành DUY NHẤT 1 khối ```json ... ``` đúng mẫu của skill (gồm ocr, scores, questions có đúng maxScore thực tế & score từng câu, summary) để hệ thống lấy điểm về.'
                        );
                      },
                    },
                    {
                      label: 'Quét lại JSON ngay',
                      primary: false,
                      onClick: async () => {
                        const res = getModelResponseElements();
                        const latest = res[res.length - 1];
                        const retryFound = findValidGradeFromResponseOrPage(latest);
                        if (retryFound) {
                          cancelled = true;
                          await deliverParsedResult(retryFound.parsed);
                        } else {
                          showOverlay(
                            'Vẫn chưa tìm thấy khối JSON hợp lệ trên trang. Hãy bấm "Tự nhắc Gemini xuất JSON" hoặc copy khối JSON dán tay vào ô nhận điểm trên web.',
                            { onCancel }
                          );
                        }
                      },
                    },
                  ],
                }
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
      } else if (attempts >= 24) {
        clearInterval(probeTimer);
      }
    });
  }, 500);
})();
