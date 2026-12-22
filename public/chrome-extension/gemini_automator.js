(function () {
  if (window.__NGUVAN_GEMINI_AUTOMATOR_BOOTED__) return;
  window.__NGUVAN_GEMINI_AUTOMATOR_BOOTED__ = true;

  const OVERLAY_ID = 'nguvan-gemini-skill-overlay';
  const SESSION_PREFIX = 'nguvan_submitted_job_v2_';
  const DEFAULT_SKILL_COMMAND = '@cham-ngu-van-thcs';
  let isRunning = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function normalizeRequiredSkillCommand(raw) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^@+/, '@');
    const match = cleaned.match(/^@([a-zA-Z0-9][a-zA-Z0-9._-]{1,63})\b/);
    return match ? `@${match[1]}` : DEFAULT_SKILL_COMMAND;
  }

  // Removes any @mention or leading /command triggers so no foreign skill or Gemini extension can be invoked
  function stripForeignSkillTriggers(text) {
    return String(text || '')
      .replace(/(^|[\s(])@[a-zA-Z0-9][a-zA-Z0-9._-]*/g, '$1')
      .replace(/(^|[\s(])\/[a-zA-Z][a-zA-Z0-9._-]*/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  function safeSendMessage(msg) {
    try {
      return chrome.runtime.sendMessage(msg);
    } catch {
      return Promise.resolve(null);
    }
  }

  function queryAllDeep(selector, root = document) {
    const out = [];
    const visit = (node) => {
      if (!node || !node.querySelectorAll) return;
      try {
        out.push(...node.querySelectorAll(selector));
      } catch {
        // Ignore invalid selector
      }
      for (const el of node.querySelectorAll('*')) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(root);
    return out;
  }

  async function waitForCondition(checkFn, maxSteps, delayMs) {
    for (let i = 0; i < maxSteps; i++) {
      await sleep(delayMs);
      if (checkFn()) return true;
    }
    return false;
  }

  function dataUrlToFile(dataUrl, fileName, fallbackMime) {
    const parts = String(dataUrl).split(',');
    const mimeMatch = (parts[0] || '').match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : fallbackMime || 'application/pdf';
    const bstr = atob(parts[1] || '');
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) u8[i] = bstr.charCodeAt(i);
    return new File([u8], fileName || 'bai_lam_tron_bo.pdf', { type: mime });
  }

  function showOverlay(text, opts = {}) {
    let box = document.getElementById(OVERLAY_ID);
    if (!box) {
      box = document.createElement('div');
      box.id = OVERLAY_ID;
      box.style.cssText =
        'position:fixed;right:20px;bottom:20px;z-index:2147483647;max-width:400px;background:#0f172a;color:#f8fafc;border:1px solid #334155;border-radius:14px;padding:14px 16px;box-shadow:0 12px 32px rgba(15,23,42,0.38);font-family:system-ui,-apple-system,sans-serif;font-size:13px;line-height:1.45;';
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
      document.getElementById(OVERLAY_ID)?.remove();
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
      for (const el of queryAllDeep(sel)) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 15) return el;
      }
    }
    return null;
  }

  function getComposerText(composer) {
    if (!composer) return '';
    return (composer.tagName === 'TEXTAREA' ? composer.value || '' : composer.innerText || composer.textContent || '').trim();
  }

  function isElementVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const style = window.getComputedStyle(el);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
  }

  function getButtonMeta(btn) {
    return {
      aria: (btn.getAttribute('aria-label') || '').toLowerCase(),
      tooltip: (btn.getAttribute('mattooltip') || '').toLowerCase(),
      testId: (btn.getAttribute('data-test-id') || '').toLowerCase(),
      cls: (typeof btn.className === 'string' ? btn.className : '').toLowerCase(),
      text: (btn.textContent || '').trim().toLowerCase(),
    };
  }

  function hasPendingUploadSpinner() {
    return queryAllDeep(
      'uploader-file-preview mat-spinner, uploader-file-preview [role="progressbar"], [data-test-id*="file-preview"] [role="progressbar"]'
    ).some(isElementVisible);
  }

  function getInputContainer(composer) {
    if (!composer) return document.body;
    return (
      composer.closest(
        'input-area-v2, input-container, chat-input, .input-area, .input-area-container, [data-test-id*="input-area"], .text-input-field, form'
      ) ||
      composer.parentElement?.parentElement?.parentElement?.parentElement ||
      document.body
    );
  }

  function hasAnyAttachmentPreview(composer, fileName) {
    const scope = getInputContainer(composer);
    if (
      queryAllDeep(
        'uploader-file-preview, uploader-file-preview-container, file-preview, [data-test-id*="file-preview"], [data-test-id*="attachment-preview"], .file-preview, .attachment-preview, .new-file-preview, img[src^="blob:"]',
        scope
      ).length > 0 ||
      queryAllDeep('uploader-file-preview, uploader-file-preview-container, [data-test-id*="file-preview"]', document).length > 0
    ) {
      return true;
    }
    if (fileName && fileName.length > 8) {
      const prefix = fileName.slice(0, 16);
      return queryAllDeep('span, div, p', scope).some((el) => {
        const t = (el.textContent || '').trim();
        return t === fileName || (t.includes(prefix) && t.length < 140);
      });
    }
    return false;
  }

  function findSendButton() {
    for (const btn of queryAllDeep('button')) {
      if (!isElementVisible(btn)) continue;
      const m = getButtonMeta(btn);
      if (
        m.aria.includes('send') ||
        m.aria.includes('gửi') ||
        m.tooltip.includes('send') ||
        m.tooltip.includes('gửi') ||
        m.testId.includes('send') ||
        m.cls.includes('send-button')
      ) {
        return btn;
      }
    }
    return null;
  }

  function isButtonEnabled(btn) {
    return Boolean(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
  }

  function isGeminiStreaming() {
    for (const btn of queryAllDeep('button')) {
      if (!isElementVisible(btn)) continue;
      const m = getButtonMeta(btn);
      if (
        m.aria.includes('stop') ||
        m.aria.includes('dừng') ||
        m.tooltip.includes('stop') ||
        m.tooltip.includes('dừng') ||
        m.testId.includes('stop') ||
        m.cls.includes('stop-button') ||
        m.text === 'stop' ||
        m.text === 'stop_circle'
      ) {
        return true;
      }
    }
    return queryAllDeep('[aria-busy="true"][role="progressbar"], .loading-spinner, mat-spinner').some(
      isElementVisible
    );
  }

  function clickSendOrPressEnter(composer) {
    const sendBtn = findSendButton();
    if (sendBtn && isButtonEnabled(sendBtn)) {
      sendBtn.click();
      return;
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
  }

  function getModelResponseElements() {
    for (const sel of [
      'model-response',
      'message-content',
      '[data-message-author-role="model"]',
      '.model-response-text',
    ]) {
      const found = queryAllDeep(sel);
      if (found.length > 0) return found;
    }
    return [];
  }

  function collectTextDeep(root) {
    if (!root) return '';
    const chunks = [];
    const skipTags = new Set(['script', 'style', 'svg', 'mat-icon', 'button', 'model-thoughts']);
    const blockTags = new Set(['p', 'div', 'li', 'br', 'pre', 'tr']);

    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.nodeValue) chunks.push(node.nodeValue);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;

      let tag = '';
      if (node.nodeType === Node.ELEMENT_NODE) {
        tag = (node.tagName || '').toLowerCase();
        const cls = typeof node.className === 'string' ? node.className.toLowerCase() : '';
        if (skipTags.has(tag) || cls.includes('thoughts-container') || cls.includes('thought-process')) {
          return;
        }
      }

      if (node.shadowRoot) walk(node.shadowRoot);
      for (const child of node.childNodes) walk(child);
      if (tag && blockTags.has(tag)) chunks.push('\n');
    };

    walk(root);
    return chunks.join('');
  }

  function repairRawJsonStringControlChars(snippet) {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < snippet.length; i++) {
      const ch = snippet[i];
      if (inString) {
        if (escaped) {
          out += ch;
          escaped = false;
        } else if (ch === '\\') {
          out += ch;
          escaped = true;
        } else if (ch === '"') {
          out += ch;
          inString = false;
        } else if (ch === '\n') {
          out += '\\n';
        } else if (ch === '\r') {
          out += '\\r';
        } else if (ch === '\t') {
          out += '\\t';
        } else {
          out += ch;
        }
      } else {
        if (ch === '"') inString = true;
        out += ch;
      }
    }
    return out;
  }

  function tryParseGradeJsonSnippet(snippet) {
    if (!snippet || snippet.length < 20) return null;
    const cleaned = snippet
      .replace(/[\u201C\u201D]/g, '"')
      .replace(/[\u00A0\u200B\uFEFF]/g, ' ')
      .replace(/^\s*\/\/.*$/gm, '')
      .trim();
    const newlineSafe = repairRawJsonStringControlChars(cleaned);
    const attempts = [
      cleaned,
      cleaned.replace(/,\s*([}\]])/g, '$1'),
      newlineSafe,
      newlineSafe.replace(/,\s*([}\]])/g, '$1'),
      newlineSafe.replace(/:\s*(\d+),(\d+)(\s*[,}\]])/g, ': $1.$2$3').replace(/,\s*([}\]])/g, '$1'),
    ];
    for (const attempt of attempts) {
      try {
        const parsed = JSON.parse(attempt);
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          (Array.isArray(parsed.questions) || (parsed.scores && typeof parsed.scores === 'object'))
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
    const stack = [];
    let inString = false;
    let escaped = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') stack.push(i);
      else if (ch === '}' && stack.length > 0) {
        const start = stack.pop();
        if (i - start >= 30) spans.push(text.slice(start, i + 1));
      }
    }
    return spans;
  }

  function extractValidResultJsonObject(text) {
    if (!text || text.length < 30) return null;
    if (!text.includes('"questions"') && !text.includes('"scores"')) return null;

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

    const spans = extractBalancedBraceSpans(text);
    for (let i = spans.length - 1; i >= 0; i--) {
      if (!spans[i].includes('"questions"') && !spans[i].includes('"scores"')) continue;
      const parsed = tryParseGradeJsonSnippet(spans[i]);
      if (parsed) return parsed;
    }
    return null;
  }

  function findValidGradeFromResponseOrPage(latestEl) {
    const pushUnique = (arr, val) => {
      const trimmed = (val || '').trim();
      if (trimmed && !arr.includes(trimmed)) arr.push(trimmed);
    };

    if (latestEl) {
      const texts = [];
      const codeNodes = queryAllDeep(
        'code-block, pre, code, .code-container, .cm-content, [data-test-id*="code"]',
        latestEl
      );
      for (let i = codeNodes.length - 1; i >= 0; i--) {
        pushUnique(texts, collectTextDeep(codeNodes[i]));
        pushUnique(texts, codeNodes[i].textContent);
      }
      const bodyNodes = queryAllDeep('message-content, .model-response-text, .markdown', latestEl);
      for (let i = bodyNodes.length - 1; i >= 0; i--) {
        pushUnique(texts, collectTextDeep(bodyNodes[i]));
        pushUnique(texts, bodyNodes[i].innerText);
      }
      pushUnique(texts, collectTextDeep(latestEl));
      pushUnique(texts, latestEl.innerText);
      pushUnique(texts, latestEl.textContent);

      for (const txt of texts) {
        const parsed = extractValidResultJsonObject(txt);
        if (parsed) return { parsed, rawSourceText: txt };
      }
    }

    const pageCodeNodes = queryAllDeep('immersive-editor, [class*="canvas"], code-block, pre, .cm-content');
    for (let i = pageCodeNodes.length - 1; i >= 0; i--) {
      const node = pageCodeNodes[i];
      for (const txt of [collectTextDeep(node).trim(), (node.textContent || '').trim()]) {
        const parsed = extractValidResultJsonObject(txt);
        if (parsed) return { parsed, rawSourceText: txt };
      }
    }
    return null;
  }

  async function insertTextIntoComposerSafe(composer, text) {
    if (!text) return;
    const before = getComposerText(composer);
    const needle = text.trim().slice(0, 28);
    if (needle && before.includes(needle)) return;

    composer.focus();
    if (composer.tagName === 'TEXTAREA') {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )?.set;
      if (nativeSetter) nativeSetter.call(composer, (composer.value || '') + text);
      else composer.value = (composer.value || '') + text;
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

    document.execCommand('insertText', false, text);
    await sleep(80);
    if (getComposerText(composer).length > before.length) return;

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      composer.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
      );
      await sleep(80);
      if (getComposerText(composer).length > before.length) return;
    } catch {
      // Proceed to paragraph node fallback
    }

    const p = document.createElement('p');
    p.textContent = text;
    composer.appendChild(p);
    composer.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function submitFollowUpMessage(text) {
    const composer = findComposer();
    if (!composer) return false;
    // Never invoke any @skill or /command in follow-up messages
    const safeText = stripForeignSkillTriggers(text);
    await insertTextIntoComposerSafe(composer, safeText);
    await sleep(300);
    clickSendOrPressEnter(composer);
    return true;
  }

  async function tryAttachFile(composer, jobId, fileName, fileMimeType) {
    try {
      const mainRes = await safeSendMessage({
        type: 'ATTACH_FILE_MAIN_WORLD',
        jobId,
        fileName,
        fileMimeType,
      });
      if (mainRes?.ok && mainRes?.attached) return true;
    } catch {
      // Fall back to isolated-world strategies below
    }

    if (hasAnyAttachmentPreview(composer, fileName)) return true;

    const fileRes = await safeSendMessage({ type: 'GET_JOB_FILE_DATA', jobId });
    if (!fileRes?.ok || !fileRes.fileDataUrl) return false;

    const file = dataUrlToFile(fileRes.fileDataUrl, fileName, fileMimeType);
    const dt = new DataTransfer();
    dt.items.add(file);
    const previewReady = () => hasAnyAttachmentPreview(composer, fileName);

    for (const target of [getInputContainer(composer), composer.closest('rich-textarea'), composer].filter(Boolean)) {
      for (const evtName of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(
          new DragEvent(evtName, { bubbles: true, cancelable: true, composed: true, dataTransfer: dt })
        );
        await sleep(90);
      }
      if (await waitForCondition(previewReady, 8, 250)) return true;
    }

    composer.focus();
    composer.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt })
    );
    if (await waitForCondition(previewReady, 8, 250)) return true;

    const fileInput = document.querySelector('input[type="file"]');
    if (fileInput) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      if (await waitForCondition(previewReady, 8, 250)) return true;
    }

    return previewReady();
  }

  // Strictly match ONLY the exact required skill token — never pick any other skill/extension from the mention menu
  async function selectExactSkillSuggestionIfOpen(composer, allowedSkillCmd) {
    const cleanNeedle = allowedSkillCmd.replace(/^@+/, '').toLowerCase();
    const withAt = `@${cleanNeedle}`;
    if (!cleanNeedle) return false;

    for (let attempt = 0; attempt < 5; attempt++) {
      const options = queryAllDeep(
        '[role="option"], mat-option, .mention-menu-item, [role="menuitem"]'
      ).filter(isElementVisible);

      if (options.length > 0) {
        const exactMatch = options.find((opt) => {
          const tokens = (opt.textContent || '')
            .trim()
            .toLowerCase()
            .split(/[\s,;:()]+/)
            .filter(Boolean);
          return tokens.includes(withAt) || tokens[0] === cleanNeedle;
        });

        if (exactMatch) {
          exactMatch.click();
          await sleep(350);
          return true;
        }
      }
      await sleep(180);
    }

    // Dismiss any open mention menu so a wrong skill is never accidentally triggered on Enter
    composer.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true })
    );
    return false;
  }

  function dismissGeminiPopups() {
    const dismissSels = [
      'button[aria-label*="Got it"]',
      'button[aria-label*="Đã hiểu"]',
      'button[aria-label*="Close"]',
      'button[aria-label*="Đóng"]',
      'button[aria-label*="Dismiss"]',
      'button[aria-label*="Next"]',
      'button[aria-label*="Tiếp tục"]',
      '.mat-mdc-button-touch-target',
    ];
    for (const sel of dismissSels) {
      for (const btn of queryAllDeep(sel)) {
        if (!isElementVisible(btn)) continue;
        const txt = (btn.textContent || btn.getAttribute('aria-label') || '').toLowerCase();
        if (
          txt.includes('got it') ||
          txt.includes('hiểu') ||
          txt.includes('dismiss') ||
          txt.includes('đóng') ||
          txt.includes('next') ||
          txt.includes('tiếp') ||
          txt.includes('agree') ||
          txt.includes('đồng ý')
        ) {
          try {
            btn.click();
          } catch {
            // Ignore click error
          }
        }
      }
    }
  }

  function validateGradeJsonObject(parsedObj, expectedMaxScore) {
    if (!parsedObj || typeof parsedObj !== 'object') return parsedObj;
    const maxCap = Number(expectedMaxScore) > 0 ? Number(expectedMaxScore) : 10;
    const clone = JSON.parse(JSON.stringify(parsedObj));

    const toNum = (v) => {
      if (typeof v === 'number' && Number.isFinite(v)) return v;
      if (typeof v === 'string') {
        const n = Number(v.trim().replace(',', '.').replace(/[^0-9.\-]/g, ''));
        if (Number.isFinite(n)) return n;
      }
      return null;
    };

    let componentSum = 0;
    if (Array.isArray(clone.questions)) {
      for (const q of clone.questions) {
        if (!q || typeof q !== 'object') continue;
        const qMax = toNum(q.maxScore);
        const qScore = toNum(q.score);
        const cap = qMax !== null && qMax >= 0 ? qMax : maxCap;
        if (qScore !== null) {
          const clamped = Math.max(0, Math.min(cap, Math.round(qScore * 100) / 100));
          q.score = clamped;
          componentSum += clamped;
        }
      }
    }

    if (clone.scores && typeof clone.scores === 'object') {
      for (const k of ['reading', 'paragraph', 'essay', 'rawTotal', 'total']) {
        const val = toNum(clone.scores[k]);
        if (val !== null) {
          clone.scores[k] = Math.max(0, Math.min(maxCap, Math.round(val * 100) / 100));
        }
      }
      if (Array.isArray(clone.questions) && clone.questions.length > 0 && componentSum > maxCap + 0.01) {
        const safeSum = Math.min(maxCap, Math.round(componentSum * 100) / 100);
        clone.scores.rawTotal = safeSum;
        clone.scores.total = Math.min(maxCap, Math.round(safeSum * 4) / 4);
      }
    }
    return clone;
  }

  async function runAutomation(job) {
    if (isRunning) return;
    const sessionKey = SESSION_PREFIX + String(job.jobId || '');
    try {
      if (sessionStorage.getItem(sessionKey) === '1') return;
    } catch {
      // Ignore sessionStorage restrictions
    }

    isRunning = true;
    let cancelled = false;
    const onCancel = () => {
      cancelled = true;
      void safeSendMessage({
        type: 'CANCEL_GEMINI_JOB',
        jobId: job.jobId,
        error: 'Giáo viên đã hủy thao tác tự động trên Gemini.',
      });
      removeOverlay();
    };

    const deliverParsedResult = async (parsedObj) => {
      const sanitizedObj = validateGradeJsonObject(parsedObj, job.expectedMaxScore);
      const normalizedFencedPayload = `\`\`\`json\n${JSON.stringify(sanitizedObj, null, 2)}\n\`\`\``;
      showOverlay('Đã nhận đủ điểm JSON! Đang tự động đổ về sổ điểm...', {
        title: 'Hoàn tất chấm bài',
      });
      await safeSendMessage({
        type: 'GEMINI_RESULT_READY',
        jobId: job.jobId,
        rawText: normalizedFencedPayload,
      });
      removeOverlay(2500);
    };

    try {
      showOverlay(
        `Đang chuẩn bị khung chat Gemini cho bài của ${job.studentName || 'học sinh'}...`,
        { onCancel }
      );

      dismissGeminiPopups();
      await sleep(450);

      let composer = null;
      for (let i = 0; i < 60 && !cancelled; i++) {
        dismissGeminiPopups();
        composer = findComposer();
        if (composer) break;
        await sleep(400);
      }
      if (cancelled) return;

      if (!composer) {
        await safeSendMessage({
          type: 'GEMINI_JOB_ERROR',
          jobId: job.jobId,
          error: 'Không tìm thấy ô nhập chat trên Google Gemini (có thể chưa đăng nhập).',
        });
        showOverlay(
          'Không tìm thấy ô nhập chat trên Gemini (có thể chưa đăng nhập Google). Cô/thầy đăng nhập xong rồi bấm "Thử chấm lại" bên web nhé.',
          { title: 'Cần đăng nhập Google Gemini', onCancel, cancelLabel: 'Đóng' }
        );
        return;
      }

      try {
        sessionStorage.setItem(sessionKey, '1');
      } catch {
        // Ignore sessionStorage restrictions
      }

      const initialResponseCount = getModelResponseElements().length;
      const fileName = job.fileName || 'bai_lam_tron_bo.pdf';
      const fileMimeType = job.fileMimeType || 'application/pdf';

      showOverlay(`Đang đính kèm tệp trọn bộ (${fileName}) vào Gemini...`, { onCancel });
      const attached = await tryAttachFile(composer, job.jobId, fileName, fileMimeType);
      if (cancelled) return;

      let uploadSettled = false;
      let cleanStreak = 0;
      for (let w = 0; w < 40 && !cancelled; w++) {
        if (hasAnyAttachmentPreview(composer, fileName) && !hasPendingUploadSpinner()) {
          cleanStreak += 1;
          if (cleanStreak >= 2) {
            uploadSettled = true;
            break;
          }
        } else {
          cleanStreak = 0;
        }
        await sleep(550);
      }
      if (cancelled) return;

      // Strict single-skill invocation: ONLY the single required skill command, stripped of all other triggers
      const skillCmd = normalizeRequiredSkillCommand(job.skillCommand);
      showOverlay(`Đang gọi duy nhất skill (${skillCmd}) đúng 1 lần...`, { onCancel });

      await insertTextIntoComposerSafe(composer, `${skillCmd} `);
      await sleep(550);
      await selectExactSkillSuggestionIfOpen(composer, skillCmd);
      await sleep(250);

      const safeGuidance = stripForeignSkillTriggers(
        `Hãy chỉ sử dụng duy nhất skill chấm bài đã gọi (không gọi thêm skill hay tiện ích mở rộng nào khác) để chấm bài làm trong tệp PDF đính kèm theo đúng Đề bài, Biểu điểm và các trang bài làm bên trong PDF; trả về DUY NHẤT 1 khối \`\`\`json ... \`\`\` hoàn chỉnh (gồm ocr, scores, questions, summary).`
      );
      await insertTextIntoComposerSafe(composer, safeGuidance);
      await sleep(300);

      await safeSendMessage({ type: 'UPDATE_JOB_STAGE', jobId: job.jobId, stage: 'prompt_submitted' });

      const previewExists = uploadSettled || attached || hasAnyAttachmentPreview(composer, fileName);
      if (!previewExists) {
        showOverlay(
          'Đã điền lệnh chấm. Nếu chưa thấy tệp PDF đính kèm, cô/thầy kéo thả tệp PDF vào khung chat rồi bấm Gửi — hệ thống vẫn tự động đợi lấy điểm về!',
          { onCancel }
        );
      } else {
        showOverlay('Tệp PDF đã tải lên hoàn tất. Đang bấm Gửi lệnh chấm...', { onCancel });
        for (let i = 0; i < 30 && !cancelled; i++) {
          const sendBtn = findSendButton();
          if (!hasPendingUploadSpinner() && sendBtn && isButtonEnabled(sendBtn)) break;
          await sleep(400);
        }
        if (cancelled) return;
        clickSendOrPressEnter(composer);
      }

      await safeSendMessage({ type: 'UPDATE_JOB_STAGE', jobId: job.jobId, stage: 'waiting_for_reply' });
      showOverlay(
        'Gemini đang đọc PDF và chấm bài... Hệ thống sẽ tự động lấy điểm JSON về lại ứng dụng ngay khi xong.',
        { onCancel }
      );

      let lastSnapshot = '';
      let stableTextTicks = 0;
      let autoFollowUpSent = false;
      let noJsonWarningShown = false;
      const waitReplyStartMs = Date.now();
      const BASE_GEMINI_REPLY_WAIT_MS = 240000; // 4 phút chờ cơ bản cho bài viết tay nhiều trang
      const HARD_MAX_GEMINI_WAIT_MS = 330000; // Tối đa 5,5 phút nếu Gemini vẫn đang trả lời / xuất JSON
      const FOLLOW_UP_GRACE_MS = 90000; // Gia hạn thêm 90 giây sau khi nhắc xuất JSON
      let activeDeadlineMs = waitReplyStartMs + BASE_GEMINI_REPLY_WAIT_MS;
      let lastGrowthExtendMs = 0;

      while (!cancelled) {
        const nowMs = Date.now();
        if (nowMs >= activeDeadlineMs) {
          await safeSendMessage({
            type: 'GEMINI_JOB_ERROR',
            jobId: job.jobId,
            error:
              'Quá thời gian chờ (tối đa ~5 phút) nhưng chưa nhận được JSON điểm từ Google Gemini. Cô/thầy bấm "Thử chấm lại" bên trang web nhé!',
          });
          showOverlay(
            'Quá thời gian chờ phản hồi từ Gemini. Đã báo lỗi về trang chấm bài để cô/thầy thử lại.',
            { title: 'Hết thời gian chờ', cancelLabel: 'Đóng', onCancel: () => removeOverlay() }
          );
          return;
        }

        await sleep(900);
        const responses = getModelResponseElements();
        if (responses.length === 0 || responses.length <= initialResponseCount) continue;

        const latestEl = responses[responses.length - 1];
        const latestText = (collectTextDeep(latestEl) || latestEl?.innerText || '').trim();
        const streaming = isGeminiStreaming();

        if (latestText && latestText === lastSnapshot) {
          stableTextTicks += 1;
        } else {
          lastSnapshot = latestText;
          stableTextTicks = 0;
          // Gemini is still actively producing output: extend deadline slightly while below hard cap
          const tickNow = Date.now();
          if (
            latestText.length > 0 &&
            activeDeadlineMs - tickNow < 45000 &&
            tickNow - lastGrowthExtendMs > 10000
          ) {
            activeDeadlineMs = Math.min(
              waitReplyStartMs + HARD_MAX_GEMINI_WAIT_MS,
              activeDeadlineMs + 30000
            );
            lastGrowthExtendMs = tickNow;
          }
        }

        if (streaming && activeDeadlineMs - Date.now() < 30000) {
          activeDeadlineMs = Math.min(
            waitReplyStartMs + HARD_MAX_GEMINI_WAIT_MS,
            Date.now() + 30000
          );
        }

        if (latestText.length > 30 && !streaming && stableTextTicks >= 3) {
          const found = findValidGradeFromResponseOrPage(latestEl);
          if (found) {
            await deliverParsedResult(found.parsed);
            return;
          }

          if (!autoFollowUpSent && stableTextTicks >= 5) {
            autoFollowUpSent = true;
            stableTextTicks = 0;
            activeDeadlineMs = Math.min(
              waitReplyStartMs + HARD_MAX_GEMINI_WAIT_MS,
              Math.max(activeDeadlineMs, Date.now() + FOLLOW_UP_GRACE_MS)
            );
            showOverlay('Gemini đã chấm xong, đang tự động yêu cầu xuất khối JSON về sổ điểm...', {
              onCancel,
            });
            await submitFollowUpMessage(
              'Hãy xuất kết quả chấm trên thành DUY NHẤT 1 khối ```json ... ``` chuẩn cú pháp (gồm ocr, scores, questions có đúng maxScore & score từng câu, summary) để hệ thống tự động lưu điểm.'
            );
            continue;
          }

          if (autoFollowUpSent && !noJsonWarningShown && stableTextTicks >= 7) {
            noJsonWarningShown = true;
            showOverlay(
              'Gemini vẫn chưa xuất khối ```json ... ```. Cô/thầy bấm nút dưới để thử nhắc lại hoặc quét lại trang:',
              {
                onCancel,
                actions: [
                  {
                    label: 'Nhắc Gemini xuất JSON',
                    primary: true,
                    onClick: async () => {
                      noJsonWarningShown = false;
                      stableTextTicks = 0;
                      await submitFollowUpMessage(
                        'Hãy xuất DUY NHẤT 1 khối ```json ... ``` đầy đủ trường ocr, scores, questions, summary ngay bây giờ.'
                      );
                    },
                  },
                  {
                    label: 'Quét lại JSON ngay',
                    primary: false,
                    onClick: async () => {
                      const res = getModelResponseElements();
                      const retryFound = findValidGradeFromResponseOrPage(res[res.length - 1]);
                      if (retryFound) {
                        cancelled = true;
                        await deliverParsedResult(retryFound.parsed);
                      } else {
                        showOverlay(
                          'Vẫn chưa thấy khối JSON hợp lệ. Cô/thầy copy JSON từ Gemini dán vào khung nhập điểm trên web.',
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
      }
    } finally {
      isRunning = false;
    }
  }

  let attempts = 0;
  let claiming = false;
  const probeTimer = setInterval(() => {
    if (claiming || isRunning) return;
    attempts += 1;
    claiming = true;
    chrome.runtime.sendMessage({ type: 'CLAIM_ACTIVE_JOB_FOR_TAB' }, (res) => {
      claiming = false;
      if (chrome.runtime.lastError) return;
      if (res?.ok && res.job) {
        clearInterval(probeTimer);
        void runAutomation(res.job);
      } else if (res?.alreadyClaimed || attempts >= 80) {
        clearInterval(probeTimer);
      }
    });
  }, 450);
})();
