// 内容脚本：识别对话里的本地路径，点击时在资源管理器定位（Ctrl+点击=默认程序打开）
(() => {
  'use strict';
  if (window.__gscContentLoaded) return;
  window.__gscContentLoaded = true;

  // 光标下的路径片段：含 / 或 \\，不含空白与常见标点
  function tokenAtPoint(x, y) {
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
    else if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p && p.offsetNode) {
        range = document.createRange();
        range.setStart(p.offsetNode, p.offset);
        range.collapse(true);
      }
    }
    if (!range || !range.startContainer || range.startContainer.nodeType !== 3) return null;
    const node = range.startContainer;
    if (node.parentElement && node.parentElement.closest('.ql-editor, input, textarea')) return null;
    const text = node.nodeValue || '';
    const pos = range.startOffset;
    const isPathChar = (ch) => !/[\s"'<>|，。；：、（）【】《》,;]/.test(ch);
    let a = pos, b = pos;
    while (a > 0 && isPathChar(text[a - 1])) a--;
    while (b < text.length && isPathChar(text[b])) b++;
    let tok = text.slice(a, b).replace(/[.。)\]】]+$/, '');
    if (!tok || tok.length > 300) return null;
    const isSingleFile = /^[A-Za-z0-9_\-\u4e00-\u9fa5][A-Za-z0-9._\-\u4e00-\u9fa5]*\.(md|txt|json|jsonl|csv|tsv|js|mjs|cjs|ts|tsx|jsx|css|scss|html|htm|py|sh|bat|ps1|yaml|yml|toml|ini|sql|pdf|png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav|docx|xlsx|pptx|zip)$/i.test(tok);
    if (!tok.includes('/') && !tok.includes('\\') && !isSingleFile) return null;
    if (/^https?:\/\//i.test(tok)) return null;
    return { path: tok };
  }

  let hint = null;
  function showHint(text, x, y) {
    if (!hint) {
      hint = document.createElement('div');
      Object.assign(hint.style, {
        position: 'fixed', zIndex: 2147483001, background: '#000', color: '#fff',
        padding: '4px 8px', borderRadius: '5px', font: '11px system-ui,sans-serif',
        pointerEvents: 'none', opacity: '0', transition: 'opacity .12s',
      });
      document.documentElement.appendChild(hint);
    }
    hint.textContent = text;
    hint.style.left = Math.min(window.innerWidth - 240, x + 12) + 'px';
    hint.style.top = y + 14 + 'px';
    hint.style.opacity = '1';
  }
  function hideHint() { if (hint) hint.style.opacity = '0'; }

  document.addEventListener('mousemove', (e) => {
    const hit = tokenAtPoint(e.clientX, e.clientY);
    if (hit) showHint('点击跳转侧栏 · Ctrl 定位 · Alt 打开：' + hit.path, e.clientX, e.clientY);
    else hideHint();
  }, { passive: true });

  document.addEventListener('click', (e) => {
    const hit = tokenAtPoint(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      chrome.runtime.sendMessage({ type: 'gsc-click', action: e.ctrlKey ? 'reveal' : e.altKey ? 'open' : 'preview', path: hit.path });
    } catch {}
    hideHint();
  }, true);

  // —— 对话规模统计（轮数/字数），供侧栏判断上下文是否过大 ——

  // —— 对话统计台账：按对话路径持久记录历史最大值，新消息累加 ——
  function ledgerGet(path) {
    try { return JSON.parse(localStorage.getItem('gsc_ledger:' + path) || 'null'); } catch (e) { return null; }
  }
  function ledgerSet(path, data) {
    try { localStorage.setItem('gsc_ledger:' + path, JSON.stringify(data)); } catch (e) {}
  }

  function chatScrollEl() {
    return [...document.querySelectorAll('*')].find(
      (x) => (x.className || '').toString().includes('chat-history') && x.scrollHeight > x.clientHeight
    );
  }

  function domStats() {
    const userEls = document.querySelectorAll('user-query');
    const modelEls = document.querySelectorAll('model-response');
    let chars = 0;
    userEls.forEach((el) => { chars += (el.innerText || '').length; });
    modelEls.forEach((el) => { chars += (el.innerText || '').length; });
    let images = 0;
    document.querySelectorAll('user-query img, model-response img').forEach((img) => {
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (w >= 48 || h >= 48) images++;
    });
    const videos = document.querySelectorAll('user-query video, model-response video').length;
    const files = document.querySelectorAll('user-query [data-test-id*="file"], user-query .file-preview, user-query .attachment-chip, user-query file-chip, user-query uploader-file-preview').length;
    const lastUserEl = userEls.length ? userEls[userEls.length - 1] : null;
    const lastModelEl = modelEls.length ? modelEls[modelEls.length - 1] : null;
    const lastUserInner = lastUserEl ? (lastUserEl.querySelector('.query-text') || lastUserEl) : null;
    const lastUserText = lastUserInner ? (lastUserInner.innerText || '').replace(/^(?:你说|You said)[\s\u00a0:：]*/i, '').trim().slice(0, 600) : '';
    const lastModelInner = lastModelEl ? (lastModelEl.querySelector('.model-response-text') || lastModelEl) : null;
    const lastModelText = lastModelInner ? (lastModelInner.innerText || '').trim().slice(0, 600) : '';
    return { turns: Math.max(userEls.length, modelEls.length), chars, images, videos, files, lastUserText, lastModelText };
  }

  // 可选：一次性把分页加载完（只有用户手动点「校准」时才跑）
  async function deepScan() {
    let el = chatScrollEl();
    for (let i = 0; i < 20 && !el; i++) {
      await new Promise((r) => setTimeout(r, 300));
      el = chatScrollEl();
    }
    if (!el) return { ...domStats(), scannedOk: false };
    const orig = el.scrollTop;
    let lastTurns = -1;
    let lastSh = -1;
    let stable = 0;
    let steps = 0;
    try {
      while (steps < 15 && stable < 3) {
        el.scrollTop = 0;
        await new Promise((r) => setTimeout(r, 700));
        steps++;
        const { turns } = domStats();
        const sh = el.scrollHeight;
        if (turns === lastTurns && sh === lastSh) stable++; else { stable = 0; lastTurns = turns; lastSh = sh; }
      }
    } finally {
      try { el.scrollTop = orig; } catch (e) {}
    }
    return { ...domStats(), scannedOk: true };
  }

  async function convStats(scan) {
    const path = location.pathname || '';
    const led = ledgerGet(path) || { turns: 0, chars: 0 };
    let cur = domStats();
    let scannedOk = null;
    if (scan) {
      const r = await deepScan();
      cur = r;
      scannedOk = r.scannedOk !== false;
    }
    led.turns = Math.max(led.turns || 0, cur.turns);
    led.chars = Math.max(led.chars || 0, cur.chars);
    led.images = Math.max(led.images || 0, cur.images || 0);
    led.videos = Math.max(led.videos || 0, cur.videos || 0);
    led.files = Math.max(led.files || 0, cur.files || 0);
    led.updatedAt = Date.now();
    ledgerSet(path, led);

    let title = '';
    const curEl = document.querySelector('[aria-current="page"]');
    if (curEl && curEl.innerText) title = curEl.innerText.trim();
    if (!title) title = (document.title || '').replace(/\s*-\s*Google Gemini\s*$/i, '').trim();
    if (title === '与 Gemini 对话' || title === 'Google Gemini') title = '';

    return {
      turns: led.turns,
      chars: led.chars,
      images: led.images || 0,
      videos: led.videos || 0,
      files: led.files || 0,
      lastUserText: cur.lastUserText || '',
      lastModelText: cur.lastModelText || '',
      title: title.slice(0, 120),
      path,
      scanned: !!scan,
      scannedOk,
    };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'gsc-conv-stats') {
      convStats(msg.scan === true).then((s) => sendResponse({ ok: true, ...s })).catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    if (msg && msg.type === 'gsc-quota-fetch') {
      fetch('/usage', { credentials: 'include' })
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
        .then((html) => {
          const flat = html.replace(/\\/g, '');
          const pick = (type) => {
            const re = new RegExp('"poolType":"' + type + '".{0,400}?"percentageUsed":([0-9.]+(?:[eE][+-]?[0-9]+)?).{0,400}?"windowRefreshesAt":"([^"]+)"');
            const m = re.exec(flat);
            if (m) return { pct: parseFloat(m[1]), at: m[2] };
            const re0 = new RegExp('"poolType":"' + type + '".{0,400}?"windowRefreshesAt":"([^"]+)"');
            const m0 = re0.exec(flat);
            return m0 ? { pct: 0, at: m0[1] } : null;
          };
          sendResponse({ ok: true, pools: { five: pick('GXU_FIVE_HOURLY'), weekly: pick('GXU_WEEKLY') } });
        })
        .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
      return true;
    }
    return false;
  });

  // —— 侧栏/后台要求发送一条消息（定时唤醒用）——
  async function sendTextToPage(text) {
    const editor = document.querySelector('div.ql-editor[role="textbox"]') ||
      document.querySelector('[contenteditable="true"][role="textbox"]') ||
      document.querySelector('.ql-editor');
    if (!editor) return { ok: false, error: '未找到输入框' };
    editor.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(editor);
    sel.removeAllRanges();
    sel.addRange(r);
    document.execCommand('delete');
    document.execCommand('insertText', false, text);
    await new Promise((res) => setTimeout(res, 500));

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const hasText = (editor.innerText || '').trim().length > 0;
      const busy = [...document.querySelectorAll('button')].some((b) => /停止|stop/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')));
      const btn = [...document.querySelectorAll('button')].find((b) => {
        const a = ((b.getAttribute('aria-label') || '') + ' ' + (b.title || '')).toLowerCase();
        return a.includes('发送') || a.includes('send') || b.classList.contains('send-button');
      });
      const enabled = !!(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
      if (hasText && !busy && enabled) {
        btn.focus();
        btn.click();
        return { ok: true, sent: true };
      }
      await new Promise((res) => setTimeout(res, 600));
    }
    return { ok: false, error: '发送按钮一直不可用', sent: false };
  }

  function findEditor() {
    return document.querySelector('div.ql-editor[role="textbox"]') ||
      document.querySelector('rich-textarea [contenteditable="true"]') ||
      document.querySelector('[contenteditable="true"][role="textbox"]');
  }

  function insertTextToPage(text) {
    const editor = findEditor();
    if (!editor) return { ok: false, error: '未找到 Gemini 输入框' };
    editor.focus();
    const cur = (editor.innerText || '').trim();
    const prefix = cur ? '\n' : '';
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.removeAllRanges();
      sel.addRange(range);
      document.execCommand('insertText', false, prefix + text);
    } catch (e) {
      editor.textContent = (cur ? cur + '\n' : '') + text;
    }
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    return { ok: true };
  }

  async function pasteImageToPage({ dataUrl, filename = 'frame.jpg', caption = '' }) {
    const editor = findEditor();
    if (!editor) return { ok: false, error: '未找到 Gemini 输入框' };
    editor.focus();
    const resp = await fetch(dataUrl);
    const blob = await resp.blob();
    const file = new File([blob], filename, { type: blob.type || 'image/jpeg' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
    editor.dispatchEvent(ev);
    if (caption) {
      await new Promise((r) => setTimeout(r, 150));
      insertTextToPage(caption);
    }
    return { ok: true };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'gsc-send-text') {
      sendTextToPage(String(msg.text || '')).then((r) => sendResponse(r)).catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    if (msg && msg.type === 'gsc-insert-text') {
      try { sendResponse(insertTextToPage(String(msg.text || ''))); } catch (e) { sendResponse({ ok: false, error: String(e) }); }
      return true;
    }
    if (msg && msg.type === 'gsc-paste-image') {
      pasteImageToPage(msg).then((r) => sendResponse(r)).catch((e) => sendResponse({ ok: false, error: String(e) }));
      return true;
    }
    return false;
  });
})();
