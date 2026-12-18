(function () {
  if (window.__NGUVAN_GEMINI_AUTOMATOR_BOOTED__) return;
  window.__NGUVAN_GEMINI_AUTOMATOR_BOOTED__ = true;

  const OVERLAY_ID = 'nguvan-gemini-skill-overlay';
  const SESSION_PREFIX = 'nguvan_submitted_job_v2_';
  let isRunning = false;

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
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
      const all = node.querySelectorAll('*');
      for (const el of all) {
        if (el.shadowRoot) visit(el.shadowRoot);
      }
    };
    visit(root);
    return out;
  }

  function dataUrlToFile(dataUrl, fileName, fallbackMime) {
    const parts = String(dataUrl).split(',');
    const mimeMatch = (parts[0] || '').match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : fallbackMime || 'application/pdf';
    const bstr = atob(parts[1] || '');
    const u8 = new Uint8Array(bstr.length);
    for (let i = 0; i < bstr.length; i++) {
      u8[i] = bstr.charCodeAt(i);
    }
    return new File([u8], fileName || 'bai_lam_tron_bo.pdf', { type: mime });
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
        'max-width:400px',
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
      const nodes = queryAllDeep(sel);
      for (const el of nodes) {
        const rect = el.getBoundingClientRect();
        if (rect.width > 40 && rect.height > 15) {
          return el;
        }
      }
    }
    return null;
  }

  function getComposerText(composer) {
    if (!composer) return '';
    if (composer.tagName === 'TEXTAREA') return (composer.value || '').trim();
    return (composer.innerText || composer.textContent || '').trim();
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

  function hasPendingUploadSpinner() {
    const spinners = queryAllDeep(
      'uploader-file-preview mat-spinner, uploader-file-preview [role="progressbar"], [data-test-id*="file-preview"] [role="progressbar"]'
    );
    return spinners.some((el) => isElementVisible(el));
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
    const nodes = queryAllDeep(
      'uploader-file-preview, uploader-file-preview-container, file-preview, [data-test-id*="file-preview"], [data-test-id*="attachment-preview"], .file-preview, .attachment-preview, .new-file-preview, img[src^="blob:"]',
      scope
    );
    if (nodes.length > 0) return true;
    const docNodes = queryAllDeep(
      'uploader-file-preview, uploader-file-preview-container, [data-test-id*="file-preview"]',
      document
    );
    if (docNodes.length > 0) return true;
    if (fileName && fileName.length > 8) {
      const prefix = fileName.slice(0, 16);
      const textEls = queryAllDeep('span, div, p', scope);
      for (const el of textEls) {
        const t = (el.textContent || '').trim();
        if (t === fileName || (t.includes(prefix) && t.length < 140)) {
          return true;
        }
      }
    }
    return false;
  }

  function findSendButton() {
    const candidates = queryAllDeep('button');
    for (const btn of candidates) {
      if (!isElementVisible(btn)) continue;
      const aria = (btn.getAttribute('aria-label') || '').toLowerCase();
      const matTooltip = (btn.getAttribute('mattooltip') || '').toLowerCase();
      const testId = (btn.getAttribute('data-test-id') || '').toLowerCase();
      const cls = (btn.className || '').toLowerCase();
      if (
        aria.includes('send') ||
        aria.includes('gửi') ||
        matTooltip.includes('send') ||
        matTooltip.includes('gửi') ||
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
    const candidates = queryAllDeep('button');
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
    const spinners = queryAllDeep(
      '[aria-busy="true"][role="progressbar"], .loading-spinner, mat-spinner'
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
      const found = queryAllDeep(sel);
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
          continue;
        }
        if (ch === '\\') {
          out += ch;
          escaped = true;
          continue;
        }
        if (ch === '"') {
          out += ch;
          inString = false;
          continue;
        }
        if (ch === '\n') {
          out += '\\n';
          continue;
        }
        if (ch === '\r') {
          out += '\\r';
          continue;
        }
        if (ch === '\t') {
          out += '\\t';
          continue;
        }
        out += ch;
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
      newlineSafe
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

  function gatherCandidateTextsFromRoot(root) {
    const texts = [];
    if (!root) return texts;

    const codeNodes = queryAllDeep(
      'code-block, pre, code, .code-container, .cm-content, [data-test-id*="code"]',
      root
    );
    for (let i = codeNodes.length - 1; i >= 0; i--) {
      const node = codeNodes[i];
      const deep = collectTextDeep(node).trim();
      if (deep) texts.push(deep);
      const tc = (node.textContent || '').trim();
      if (tc && tc !== deep) texts.push(tc);
    }

    const bodyNodes = queryAllDeep('message-content, .model-response-text, .markdown', root);
    for (let i = bodyNodes.length - 1; i >= 0; i--) {
      const node = bodyNodes[i];
      const deep = collectTextDeep(node).trim();
      if (deep) texts.push(deep);
      const it = (node.innerText || '').trim();
      if (it && it !== deep) texts.push(it);
    }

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

    const pageCodeNodes = queryAllDeep(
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

  async function insertTextIntoComposerSafe(composer, text) {
    if (!text) return;
    const before = getComposerText(composer);
    const needle = text.trim().slice(0, 28);
    if (needle && before.includes(needle)) {
      return;
    }

    composer.focus();
    if (composer.tagName === 'TEXTAREA') {
      const nativeSetter = Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        'value'
      )?.set;
      if (nativeSetter) {
        nativeSetter.call(composer, (composer.value || '') + text);
      } else {
        composer.value = (composer.value || '') + text;
      }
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

    const afterExec = getComposerText(composer);
    if (afterExec.length > before.length) {
      return;
    }

    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', text);
      const pasteEvt = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      composer.dispatchEvent(pasteEvt);
      await sleep(80);
      if (getComposerText(composer).length > before.length) {
        return;
      }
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
    await insertTextIntoComposerSafe(composer, text);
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

  async function tryAttachFile(composer, jobId, fileName, fileMimeType) {
    // Strategy 0: MAIN-world injection reads file bytes directly from background memory (zero double IPC transfer)
    try {
      const mainRes = await chrome.runtime.sendMessage({
        type: 'ATTACH_FILE_MAIN_WORLD',
        jobId,
        fileName,
        fileMimeType,
      });
      if (mainRes?.ok && mainRes?.attached) {
        return true;
      }
    } catch {
      // Fall back to isolated-world strategies below
    }

    if (hasAnyAttachmentPreview(composer, fileName)) {
      return true;
    }

    // Fetch file bytes on demand only if MAIN-world attachment needed fallback
    let fileDataUrl = '';
    try {
      const fileRes = await chrome.runtime.sendMessage({
        type: 'GET_JOB_FILE_DATA',
        jobId,
      });
      if (fileRes?.ok && fileRes.fileDataUrl) {
        fileDataUrl = fileRes.fileDataUrl;
      }
    } catch {
      return false;
    }
    if (!fileDataUrl) return false;

    const file = dataUrlToFile(fileDataUrl, fileName, fileMimeType);
    const dt = new DataTransfer();
    dt.items.add(file);

    const dropTargets = [
      getInputContainer(composer),
      composer.closest('rich-textarea'),
      composer,
    ].filter(Boolean);

    for (const target of dropTargets) {
      for (const evtName of ['dragenter', 'dragover', 'drop']) {
        target.dispatchEvent(
          new DragEvent(evtName, {
            bubbles: true,
            cancelable: true,
            composed: true,
            dataTransfer: dt,
          })
        );
        await sleep(90);
      }
      for (let i = 0; i < 8; i++) {
        await sleep(250);
        if (hasAnyAttachmentPreview(composer, fileName)) return true;
      }
    }

    composer.focus();
    composer.dispatchEvent(
      new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      })
    );

    for (let i = 0; i < 8; i++) {
      await sleep(250);
      if (hasAnyAttachmentPreview(composer, fileName)) return true;
    }

    const fileInput = document.querySelector('input[type="file"]');
    if (fileInput) {
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      for (let i = 0; i < 8; i++) {
        await sleep(250);
        if (hasAnyAttachmentPreview(composer, fileName)) return true;
      }
    }

    return hasAnyAttachmentPreview(composer, fileName);
  }

  async function selectMatchingSkillSuggestionIfOpen(skillCmd) {
    const cleanNeedle = String(skillCmd || '')
      .replace(/^[@/]+/, '')
      .toLowerCase();
    if (!cleanNeedle) return false;

    for (let attempt = 0; attempt < 5; attempt++) {
      const options = queryAllDeep(
        '[role="option"], mat-option, .mention-menu-item, [role="menuitem"]'
      ).filter(isElementVisible);

      const match = options.find((opt) =>
        (opt.textContent || '').toLowerCase().includes(cleanNeedle)
      );
      if (match) {
        match.click();
        await sleep(350);
        return true;
      }
      await sleep(180);
    }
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
        if (isElementVisible(btn)) {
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
  }

  async function runAutomation(job) {
    if (isRunning) return;
    const sessionKey = SESSION_PREFIX + String(job.jobId || '');
    try {
      if (sessionStorage.getItem(sessionKey) === '1') {
        return;
      }
    } catch {
      // Ignore sessionStorage restrictions
    }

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

    const validateGradeJsonObject = (parsedObj, expectedMaxScore) => {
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
    };

    const deliverParsedResult = async (parsedObj) => {
      const sanitizedObj = validateGradeJsonObject(parsedObj, job.expectedMaxScore);
      const normalizedFencedPayload = `\`\`\`json\n${JSON.stringify(sanitizedObj, null, 2)}\n\`\`\``;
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
        await chrome.runtime.sendMessage({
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

      // Only lock this tab's session once the live composer is ready (survives /app -> /u/0/app redirects!)
      try {
        sessionStorage.setItem(sessionKey, '1');
      } catch {
        // Ignore sessionStorage restrictions
      }

      const initialResponseCount = getModelResponseElements().length;
      const fileName = job.fileName || job.imageFileName || 'bai_lam_tron_bo.pdf';
      const fileMimeType = job.fileMimeType || 'application/pdf';

      showOverlay(`Đang đính kèm tệp trọn bộ (${fileName}) vào Gemini...`, { onCancel });
      const attached = await tryAttachFile(composer, job.jobId, fileName, fileMimeType);
      if (cancelled) return;

      // Spec 3.5: Wait until attachment preview chip is visible and upload progress spinner is completely gone for >= 1s
      let uploadSettled = false;
      let cleanStreak = 0;
      for (let w = 0; w < 40 && !cancelled; w++) {
        const previewOk = hasAnyAttachmentPreview(composer, fileName);
        const uploading = hasPendingUploadSpinner();
        if (previewOk && !uploading) {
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

      const rawSkillCmd = (job.skillCommand || '@cham-ngu-van-thcs').trim();
      const skillCmd = rawSkillCmd === '@@cham-ngu-van-thcs' ? '@cham-ngu-van-thcs' : rawSkillCmd;
      showOverlay(`Đang nhập lệnh chấm (${skillCmd}) đúng 1 lần...`, { onCancel });

      await insertTextIntoComposerSafe(composer, `${skillCmd} `);
      await sleep(550);
      await selectMatchingSkillSuggestionIfOpen(skillCmd);
      await sleep(250);

      const shortGuidance =
        'Hãy chấm bài làm trong tệp PDF đính kèm theo đúng Đề bài, Biểu điểm và các trang bài làm bên trong PDF; trả về DUY NHẤT 1 khối ```json ... ``` hoàn chỉnh (gồm ocr, scores, questions, summary).';
      await insertTextIntoComposerSafe(composer, shortGuidance);
      await sleep(300);

      await chrome.runtime.sendMessage({
        type: 'UPDATE_JOB_STAGE',
        jobId: job.jobId,
        stage: 'prompt_submitted',
      });

      const previewExists = uploadSettled || attached || hasAnyAttachmentPreview(composer, fileName);
      if (!previewExists) {
        showOverlay(
          `Đã điền lệnh chấm. Nếu chưa thấy tệp PDF đính kèm, cô/thầy kéo thả tệp PDF vào khung chat rồi bấm Gửi — hệ thống vẫn tự động đợi lấy điểm về!`,
          { onCancel }
        );
      } else {
        showOverlay('Tệp PDF đã tải lên hoàn tất. Đang bấm Gửi lệnh chấm...', {
          onCancel,
        });

        let sendBtn = null;
        for (let i = 0; i < 30 && !cancelled; i++) {
          const uploading = hasPendingUploadSpinner();
          sendBtn = findSendButton();
          if (!uploading && sendBtn && isButtonEnabled(sendBtn)) {
            break;
          }
          await sleep(400);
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
        'Gemini đang đọc PDF và chấm bài... Hệ thống sẽ tự động lấy điểm JSON về lại ứng dụng ngay khi xong.',
        { onCancel }
      );

      let lastSnapshot = '';
      let stableTextTicks = 0;
      let autoFollowUpSent = false;
      let noJsonWarningShown = false;
      const waitReplyStartMs = Date.now();
      const MAX_GEMINI_REPLY_WAIT_MS = 90000;

      while (!cancelled) {
        if (Date.now() - waitReplyStartMs >= MAX_GEMINI_REPLY_WAIT_MS) {
          await chrome.runtime.sendMessage({
            type: 'GEMINI_JOB_ERROR',
            jobId: job.jobId,
            error:
              'Quá 90 giây nhưng chưa nhận được JSON điểm từ Google Gemini. Cô/thầy bấm "Thử chấm lại" bên trang web nhé!',
          });
          showOverlay(
            'Quá 90 giây chờ phản hồi từ Gemini. Đã báo lỗi về trang chấm bài để cô/thầy thử lại.',
            { title: 'Hết thời gian chờ', cancelLabel: 'Đóng', onCancel: () => removeOverlay() }
          );
          return;
        }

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

        // Require >= 2.5s continuous DOM text stability (3 * 900ms = 2700ms) after streaming completes
        if (latestText.length > 30 && !streaming && stableTextTicks >= 3) {
          const found = findValidGradeFromResponseOrPage(latestEl);
          if (found) {
            await deliverParsedResult(found.parsed);
            return;
          }

          if (!autoFollowUpSent && stableTextTicks >= 5) {
            autoFollowUpSent = true;
            stableTextTicks = 0;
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
                      const latest = res[res.length - 1];
                      const retryFound = findValidGradeFromResponseOrPage(latest);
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
      } else if (res?.alreadyClaimed || attempts >= 60) {
        clearInterval(probeTimer);
      }
    });
  }, 450);
})();
