// 内容脚本：识别对话里的本地路径（点击=侧栏预览，Ctrl=定位，Alt=打开）
(() => {
  'use strict';
  let currentVersion = '';
  try { currentVersion = chrome.runtime.getManifest().version || ''; } catch (e) {}
  const forceReload = window.__gscForceReload === true;
  try { if (forceReload) window.__gscForceReload = false; } catch (e) {}
  if (!forceReload && window.__gscContentLoaded && typeof window.__gscContentCleanup === 'function' && window.__gscContentVersion === currentVersion) return;
  if (typeof window.__gscContentCleanup === 'function') {
    try { window.__gscContentCleanup(); } catch (e) {}
  }
  window.__gscContentLoaded = true;
  window.__gscContentVersion = currentVersion;
  const S = globalThis.GEMINI_SELECTORS;
  let contentLang = 'zh';
  const ct = (zh, en) => (contentLang === 'en' ? en : zh);

  // 光标下的路径片段：含 / 或 \\，不含空白与常见标点
  const PATH_TOKEN_RE = /[^\s"'<>|，。；：、（）【】《》,;]+/g;
  const SINGLE_FILE_RE = /^[A-Za-z0-9_\-\u4e00-\u9fa5][A-Za-z0-9._\-\u4e00-\u9fa5]*\.(md|txt|json|jsonl|csv|tsv|js|mjs|cjs|ts|tsx|jsx|css|scss|html|htm|py|sh|bat|ps1|yaml|yml|toml|ini|sql|pdf|png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav|docx|xlsx|pptx|zip)$/i;

  const PATH_BLOCKED = ['a', 'nav', 'aside', 'header', 'footer', 'button', '[role="navigation"]', '[role="button"]', '[role="menu"]', '[role="menuitem"]', '[role="search"]', '[role="dialog"]', '[role="tab"]'];

  function validPathToken(tok) {
    if (!tok || tok.length > 300) return false;
    if (!tok.includes('/') && !tok.includes('\\') && !SINGLE_FILE_RE.test(tok)) return false;
    if (/^https?:\/\//i.test(tok)) return false;
    return true;
  }

  // Gemini 2026 新 UI no longer uses <model-response>/<user-query>; the chat
  // is rendered inside main.chat-app with plain article/section elements.
  // Allow local path tokens anywhere in the chat region except navigation,
  // buttons, links and the composer. This keeps path clicks working when only
  // the old semantic containers are replaced.
  function isPathContext(el) {
    if (!el) return false;
    if (gscClosest(el, [...S.editor, 'input', 'textarea'])) return false;
    if (gscClosest(el, PATH_BLOCKED)) return false;
    return !!(gscClosest(el, S.model) || gscClosest(el, ['main.chat-app', '[role="main"]', 'main']));
  }

  function tokenFromCaretAtPoint(x, y) {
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
    const parent = node.parentElement;
    if (!isPathContext(parent)) return null;
    const text = node.nodeValue || '';
    const pos = range.startOffset;
    const isPathChar = (ch) => !/[\s"'<>|，。；：、（）【】《》,;]/.test(ch);
    let a = pos, b = pos;
    while (a > 0 && isPathChar(text[a - 1])) a--;
    while (b < text.length && isPathChar(text[b])) b++;
    const tok = text.slice(a, b).replace(/[.。)\]】]+$/, '');
    return validPathToken(tok) ? tok : null;
  }

  function deepElementAtPoint(x, y) {
    let el = null;
    try { el = document.elementFromPoint(x, y); } catch {}
    let guard = 0;
    while (el && el.shadowRoot && guard++ < 20) {
      let inner = null;
      try { inner = el.shadowRoot.elementFromPoint(x, y); } catch {}
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  function tokenFromTextNodesAtPoint(nodes, x, y) {
    let checked = 0;
    for (const node of nodes) {
      if (!node || node.nodeType !== 3) continue;
      const text = node.nodeValue || '';
      if (!text) continue;
      PATH_TOKEN_RE.lastIndex = 0;
      let m;
      while ((m = PATH_TOKEN_RE.exec(text))) {
        const tok = m[0].replace(/[.。)\]】]+$/, '');
        if (!validPathToken(tok)) continue;
        const range = document.createRange();
        try { range.setStart(node, m.index); range.setEnd(node, m.index + tok.length); } catch { continue; }
        let rects = [];
        try { rects = Array.from(range.getClientRects()); } catch {}
        for (const r of rects) {
          if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) return tok;
        }
        if (++checked > 80) return null;
      }
    }
    return null;
  }

  function tokenFromPointElement(x, y) {
    let el = deepElementAtPoint(x, y);
    if (!el) return null;
    if (!isPathContext(el)) return null;
    for (let depth = 0; el && depth < 6; depth++, el = el.parentElement) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes = [];
      let tn;
      while ((tn = walker.nextNode()) && nodes.length < 120) nodes.push(tn);
      if (!nodes.length) continue;
      return tokenFromTextNodesAtPoint(nodes, x, y);
    }
    return null;
  }

  function tokenAtPoint(x, y) {
    const direct = tokenFromCaretAtPoint(x, y);
    if (direct) return { path: direct };
    const viaPoint = tokenFromPointElement(x, y);
    return viaPoint ? { path: viaPoint } : null;
  }

  let hint = null;
  let hintPath = '';
  let hintPoint = null;
  function pathHintLabel() {
    return contentLang === 'en'
      ? 'Click to open in panel · Ctrl reveal · Alt open: '
      : '点击跳转侧栏 · Ctrl 定位 · Alt 打开：';
  }
  function positionHint() {
    if (!hint || !hintPoint) return;
    hint.style.left = Math.max(8, Math.min(window.innerWidth - hint.offsetWidth - 8, hintPoint.x + 12)) + 'px';
    hint.style.top = Math.max(8, Math.min(window.innerHeight - hint.offsetHeight - 8, hintPoint.y + 14)) + 'px';
  }
  function showHint(path, x, y) {
    if (!hint) {
      hint = document.createElement('div');
      Object.assign(hint.style, {
        position: 'fixed', zIndex: 2147483001, background: '#000', color: '#fff',
        padding: '4px 8px', borderRadius: '5px', font: '11px system-ui,sans-serif',
        pointerEvents: 'none', opacity: '0', transition: 'opacity .12s',
      });
      document.documentElement.appendChild(hint);
    }
    hintPath = path;
    hintPoint = { x, y };
    hint.textContent = pathHintLabel() + path;
    positionHint();
    hint.style.opacity = '1';
  }
  function refreshHintLanguage() {
    if (!hint || hint.style.opacity !== '1' || !hintPath) return;
    hint.textContent = pathHintLabel() + hintPath;
    positionHint();
  }
  function hideHint() { if (hint) hint.style.opacity = '0'; }

  const onGscStorageChanged = (changes, areaName) => {
    if (areaName !== 'local' || !changes || !changes.gscLang) return;
    contentLang = changes.gscLang.newValue === 'en' ? 'en' : 'zh';
    refreshHintLanguage();
  };
  try {
    chrome.storage.local.get(['gscLang'], (res) => {
      contentLang = res && res.gscLang === 'en' ? 'en' : 'zh';
      refreshHintLanguage();
    });
  } catch (e) {}
  try { chrome.storage.onChanged.addListener(onGscStorageChanged); } catch (e) {}

  let lastHitAt = 0;
  const onPathMouseMove = (e) => {
    const now = Date.now();
    if (now - lastHitAt < 80) return;
    lastHitAt = now;
    const hit = tokenAtPoint(e.clientX, e.clientY);
    if (hit) showHint(hit.path, e.clientX, e.clientY);
    else hideHint();
  };
  const onPathClick = (e) => {
    const hit = tokenAtPoint(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      Promise.resolve(chrome.runtime.sendMessage({ type: 'gsc-click', action: e.ctrlKey ? 'reveal' : e.altKey ? 'open' : 'preview', path: hit.path })).catch(() => {});
    } catch {}
    hideHint();
  };
  document.addEventListener('mousemove', onPathMouseMove, { passive: true });
  document.addEventListener('click', onPathClick, true);

  // —— 对话文本与规模统计（供侧栏掉 MCP 检测 / 重试提示）——

  // —— 对话统计台账：按对话路径持久记录历史最大值，新消息累加 ——
  function ledgerGet(path) {
    try { return JSON.parse(localStorage.getItem('gsc_ledger:' + path) || 'null'); } catch (e) { return null; }
  }
  function ledgerSet(path, data) {
    try { localStorage.setItem('gsc_ledger:' + path, JSON.stringify(data)); } catch (e) {}
  }

  function chatScrollEl() {
    return gscAll(['*']).find(
      (x) => (x.className || '').toString().includes('chat-history') && x.scrollHeight > x.clientHeight
    );
  }

  function domStats() {
    const userEls = gscAll(S.user);
    const modelEls = gscAll(S.model);
    let chars = 0;
    userEls.forEach((el) => { chars += (el.innerText || '').length; });
    modelEls.forEach((el) => { chars += (el.innerText || '').length; });
    let images = 0;
    let videos = 0;
    let files = 0;
    for (const wrapEl of userEls.concat(modelEls)) {
      for (const img of gscAll(['img'], wrapEl)) {
        const w = img.naturalWidth || img.width || 0;
        const h = img.naturalHeight || img.height || 0;
        if (w >= 48 || h >= 48) images++;
      }
      videos += gscAll(['video'], wrapEl).length;
    }
    for (const userEl of userEls) files += gscAll(S.attachments, userEl).length;
    const lastUserEl = userEls.length ? userEls[userEls.length - 1] : null;
    const lastModelEl = modelEls.length ? modelEls[modelEls.length - 1] : null;
    const lastUserInner = lastUserEl ? (gscFirst(S.queryText, lastUserEl) || lastUserEl) : null;
    const lastUserText = lastUserInner ? (lastUserInner.innerText || '').replace(/^(?:你说|You said)[\s\u00a0:：]*/i, '').trim().slice(0, 600) : '';
    const lastModelInner = lastModelEl ? (gscFirst(S.modelText, lastModelEl) || lastModelEl) : null;
    const lastModelText = lastModelInner ? (lastModelInner.innerText || '').trim().slice(0, 600) : '';
    return { turns: Math.max(userEls.length, modelEls.length), chars, images, videos, files, lastUserText, lastModelText };
  }

  async function convStats() {
    const path = location.pathname || '';
    const led = ledgerGet(path) || { turns: 0, chars: 0 };
    const cur = domStats();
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
      domMissing: /^\/app\/[^/]+/.test(location.pathname) && !gscAll(S.user).length && !gscAll(S.model).length,
      editorMissing: !gscFirst(S.editor),
      title: title.slice(0, 120),
      path,
    };
  }

  const onGscStatsMessage = (msg, sender, sendResponse) => {
    if (msg && msg.type === 'gsc-conv-stats') {
      convStats().then((s) => sendResponse({ ok: true, ...s })).catch((e) => sendResponse({ ok: false, error: String(e) }));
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
  };
  chrome.runtime.onMessage.addListener(onGscStatsMessage);

  // —— 侧栏/后台要求发送一条消息（定时唤醒用）——
  let deferredTextSendActive = false;
  function pageBusyForSend() {
    return gscAll(['button']).some((b) => /停止|stop/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')));
  }
  function findSendButton() {
    return gscAll(['button']).find((b) => {
      const a = ((b.getAttribute('aria-label') || '') + ' ' + (b.title || '')).toLowerCase();
      return a.includes('发送') || a.includes('send') || b.classList.contains('send-button');
    });
  }
  function queueDeferredSend(timeoutMs = 120000) {
    if (deferredTextSendActive) return;
    deferredTextSendActive = true;
    const deadline = Date.now() + timeoutMs;
    const tick = () => {
      if (!deferredTextSendActive) return;
      const editor = gscFirst(S.editor);
      const hasText = !!(editor && (editor.innerText || '').trim().length > 0);
      if (!hasText) { deferredTextSendActive = false; return; }
      if (Date.now() > deadline) { deferredTextSendActive = false; return; }
      const busy = pageBusyForSend();
      const btn = findSendButton();
      const enabled = !!(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
      if (!busy && enabled) {
        deferredTextSendActive = false;
        try { btn.focus(); btn.click(); } catch {}
        return;
      }
      setTimeout(tick, 700);
    };
    setTimeout(tick, 500);
  }
  async function sendTextToPage(text, opts = {}) {
    const defer = !!(opts && opts.defer);
    const editor = gscFirst(S.editor);
    if (!editor) return { ok: false, error: ct('未找到输入框', 'Gemini editor not found') };
    editor.focus();
    const sel = window.getSelection();
    const r = document.createRange();
    r.selectNodeContents(editor);
    sel.removeAllRanges();
    sel.addRange(r);
    document.execCommand('delete');
    document.execCommand('insertText', false, text);
    await new Promise((res) => setTimeout(res, defer ? 150 : 500));
    if (defer) {
      queueDeferredSend();
      return { ok: true, queued: true, sent: false };
    }

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const hasText = (editor.innerText || '').trim().length > 0;
      const busy = pageBusyForSend();
      const btn = findSendButton();
      const enabled = !!(btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
      if (hasText && !busy && enabled) {
        btn.focus();
        btn.click();
        return { ok: true, sent: true };
      }
      await new Promise((res) => setTimeout(res, 600));
    }
    return { ok: false, error: ct('发送按钮一直不可用', 'The send button stayed inactive'), sent: false };
  }

  function findEditor() {
    return gscFirst(S.editor);
  }

  function insertTextToPage(text) {
    const editor = findEditor();
    if (!editor) return { ok: false, error: ct('未找到 Gemini 输入框', 'Gemini editor not found') };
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
    if (!editor) return { ok: false, error: ct('未找到 Gemini 输入框', 'Gemini editor not found') };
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

  const onGscCommandMessage = (msg, sender, sendResponse) => {
    if (msg && msg.type === 'gsc-ping') {
      sendResponse({ ok: true, version: currentVersion });
      return false;
    }
    if (msg && msg.type === 'gsc-send-text') {
      sendTextToPage(String(msg.text || ''), { defer: !!msg.defer }).then((r) => sendResponse(r)).catch((e) => sendResponse({ ok: false, error: String(e) }));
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
  };
  chrome.runtime.onMessage.addListener(onGscCommandMessage);

  const gscCleanup = () => {
    try { document.removeEventListener('mousemove', onPathMouseMove); } catch (e) {}
    try { document.removeEventListener('click', onPathClick, true); } catch (e) {}
    try { chrome.runtime.onMessage.removeListener(onGscStatsMessage); } catch (e) {}
    try { chrome.runtime.onMessage.removeListener(onGscCommandMessage); } catch (e) {}
    try { chrome.storage.onChanged.removeListener(onGscStorageChanged); } catch (e) {}
    if (hint && hint.parentNode) hint.parentNode.removeChild(hint);
    deferredTextSendActive = false;
    window.__gscContentLoaded = false;
    if (window.__gscContentCleanup === gscCleanup) window.__gscContentCleanup = null;
  };
  window.__gscContentCleanup = gscCleanup;
})();
