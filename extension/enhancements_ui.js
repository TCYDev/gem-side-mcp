// enhancements_ui.js — 侧栏五大增强前端模块：Diff/撤回、一键交接、反向喂图/路径与焦点上报、后台日志尾、高危审批
(function () {
  const findGeminiTab = () => new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const target = (tabs || []).find((t) => (t.url || '').includes('gemini.google.com'));
      if (target) return resolve(target);
      chrome.tabs.query({}, (all) => {
        resolve((all || []).find((t) => (t.url || '').includes('gemini.google.com')) || null);
      });
    });
  });


  // 顶部醒目进度条 + 上传互斥锁（防重复点击打架）
  const topMsgEl = document.getElementById('msg');
  let toastHideTimer = null;
  let uploadInFlight = null;

  function showTopToast(text, kind = 'info', autoHideMs = 2600) {
    clearTimeout(toastHideTimer);
    if (typeof msg === 'function') {
      msg(String(text || ''));
    } else if (topMsgEl) {
      topMsgEl.textContent = String(text || '');
      topMsgEl.title = String(text || '');
    }
    if (topMsgEl && kind) {
      topMsgEl.classList.remove('is-busy', 'is-ok', 'is-warn', 'is-err');
      if (kind === 'busy') topMsgEl.classList.add('is-busy');
      else if (kind === 'ok') topMsgEl.classList.add('is-ok');
      else if (kind === 'warn') topMsgEl.classList.add('is-warn');
      else if (kind === 'err') topMsgEl.classList.add('is-err');
    }
  }

  const MAX_ATTACH_BYTES = 100 * 1024 * 1024; // 100MB 上限保护
  const CHUNK_BYTES = 3 * 1024 * 1024; // 每片 3MB 避免 chrome.scripting IPC 超限

  function extOf(p) {
    const m = String(p || '').toLowerCase().match(/\.([a-z0-9]+)$/);
    return m ? m[1] : '';
  }

  function detectCategory(item) {
    const ext = extOf(item?.path || item?.name || currentFile);
    const kind = item?.kind || '';
    if (kind === 'image' || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext)) return 'image';
    if (kind === 'video' || ['mp4', 'mov', 'webm', 'mkv', 'm4v'].includes(ext)) return 'video';
    if (kind === 'pdf' || ext === 'pdf') return 'pdf';
    if (kind === 'audio' || ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'].includes(ext)) return 'audio';
    return 'path';
  }

  function inferMime(filename, fallbackType) {
    if (fallbackType && fallbackType !== 'application/octet-stream') return fallbackType;
    const ext = extOf(filename);
    const map = {
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
      mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', m4v: 'video/mp4',
      pdf: 'application/pdf',
      mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', aac: 'audio/aac',
    };
    return map[ext] || fallbackType || 'application/octet-stream';
  }

  function bytesToBase64(u8) {
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < u8.length; i += step) {
      bin += String.fromCharCode.apply(null, u8.subarray(i, i + step));
    }
    return btoa(bin);
  }

  async function attachBlobInMainWorld({ blob, filename, mime, caption = '', preferPaste = false }) {
    if (uploadInFlight) {
      showTopToast(`正在上传「${uploadInFlight}」，请等当前传输完成后再操作`, 'busy', 0);
      return { ok: false, error: `正在上传「${uploadInFlight}」，请稍候` };
    }
    const tab = await findGeminiTab();
    if (!tab) return { ok: false, error: '未找到打开的 Gemini 标签页' };
    if (blob.size > MAX_ATTACH_BYTES) {
      const err = `文件 ${(blob.size / 1048576).toFixed(1)}MB 超过 100MB 直传上限，请改用「仅插路径」`;
      showTopToast(err, 'err', 4000);
      return { ok: false, error: err };
    }
    const finalMime = inferMime(filename, mime || blob.type);
    const uploadId = 'gsc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const mbStr = (blob.size / 1048576).toFixed(2) + 'MB';
    uploadInFlight = filename;
    showTopToast(`正在传输 ${filename}（${mbStr}）…`, 'busy', 0);
    try {
      const ab = await blob.arrayBuffer();
      const u8 = new Uint8Array(ab);
      const totalChunks = Math.max(1, Math.ceil(u8.length / CHUNK_BYTES));
      for (let i = 0; i < totalChunks; i++) {
        if (totalChunks > 1) {
          const pct = Math.round(((i + 1) / totalChunks) * 100);
          showTopToast(`正在上传 ${filename}（${i + 1}/${totalChunks} 片 · ${pct}%）…`, 'busy', 0);
        }
        const slice = u8.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
        const b64 = bytesToBase64(slice);
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          args: [uploadId, b64, i === 0],
          func: (id, chunkB64, isFirst) => {
            window.__gscUploadBuf = window.__gscUploadBuf || {};
            if (isFirst) window.__gscUploadBuf[id] = [];
            window.__gscUploadBuf[id].push(chunkB64);
          },
        });
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        args: [uploadId, filename, finalMime, caption, preferPaste, GEMINI_SELECTORS],
        func: async (id, fileNameArg, mimeArg, captionArg, preferPasteArg, gscSel) => {
          const chunks = (window.__gscUploadBuf && window.__gscUploadBuf[id]) || [];
          if (window.__gscUploadBuf) delete window.__gscUploadBuf[id];
          if (!chunks.length) return { ok: false, error: '文件分片丢失' };
          const firstSel = (list, root = document) => {
            for (const s of list || []) { try { const e = root.querySelector(s); if (e) return e; } catch {} }
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) for (const r of roots) { try { const e = r.querySelector(s); if (e) return e; } catch {} }
            return null;
          };
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const closestSel = (el, list) => {
            let cur = el;
            while (cur) {
              for (const s of list || []) { try { const h = cur.closest(s); if (h) return h; } catch {} }
              let root = null;
              try { root = cur.getRootNode ? cur.getRootNode() : null; } catch {}
              if (root && root.host) cur = root.host; else break;
            }
            return null;
          };
          const editor = firstSel(gscSel.editor);
          if (!editor) return { ok: false, error: '未找到 Gemini 输入框' };

          const byteArrays = chunks.map((b64) => {
            const bin = atob(b64);
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            return arr;
          });
          const fileObj = new File(byteArrays, fileNameArg, { type: mimeArg, lastModified: Date.now() });

          function buildDT() {
            const dt = new DataTransfer();
            dt.items.add(fileObj);
            return dt;
          }
          function composerRoot() {
            return editor.closest('input-area-v2, input-area, .input-area-container, rich-textarea, form') || document;
          }
          function countPreviews() {
            const seen = new Set();
            for (const img of allSel(['img'])) {
              try {
                const r = img.getBoundingClientRect();
                if (r.width >= 32 && r.height >= 32) seen.add(img);
              } catch {}
            }
            for (const s of gscSel.attachments || []) {
              try { for (const el of allSel([s])) seen.add(el); } catch {}
            }
            const root = composerRoot();
            for (const el of allSel(['canvas'], root)) {
              try { const r = el.getBoundingClientRect(); if (r.width >= 32 && r.height >= 32) seen.add(el); } catch {}
            }
            for (const el of allSel(['*'], root)) {
              try {
                const cs = getComputedStyle(el);
                if (cs.backgroundImage && cs.backgroundImage !== 'none' && /url\(/.test(cs.backgroundImage)) {
                  const r = el.getBoundingClientRect();
                  if (r.width >= 32 && r.height >= 32) seen.add(el);
                }
              } catch {}
            }
            return seen.size;
          }
          async function waitPreview(base, maxMs = 2200) {
            const t0 = Date.now();
            while (Date.now() - t0 < maxMs) {
              if (countPreviews() > base) return true;
              await new Promise((r) => setTimeout(r, 120));
            }
            return false;
          }

          editor.focus();
          const before = countPreviews();
          let attached = false;

          // 策略 1：图片优先走 ClipboardEvent paste
          if (preferPasteArg || mimeArg.startsWith('image/')) {
            editor.dispatchEvent(new ClipboardEvent('paste', {
              bubbles: true, cancelable: true, composed: true, clipboardData: buildDT(),
            }));
            attached = await waitPreview(before, 3000);
          }

          // 策略 2：Drag & Drop 到 Gemini 的文件拖拽区（支持 PDF / MP4 / 音频 / 图片）
          if (!attached) {
            const dropTargets = [
              firstSel(['[xapfileselectordropzone]']),
              closestSel(editor, ['input-area-v2']),
              closestSel(editor, ['.input-area-container']),
              closestSel(editor, ['rich-textarea, form']),
              editor,
            ].filter(Boolean);
            const seen = new Set();
            for (const target of dropTargets) {
              if (seen.has(target)) continue;
              seen.add(target);
              const dtDrop = buildDT();
              for (const evType of ['dragenter', 'dragover', 'drop']) {
                target.dispatchEvent(new DragEvent(evType, {
                  bubbles: true, cancelable: true, composed: true, dataTransfer: dtDrop,
                }));
              }
              attached = await waitPreview(before, 3000);
              if (attached) break;
            }
          }

          // 策略 3：兜底查找页面内的 <input type="file">
          if (!attached) {
            const fileInputs = allSel(['input[type="file"]']);
            for (const inp of fileInputs) {
              try {
                inp.files = buildDT().files;
                inp.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
                inp.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
                attached = await waitPreview(before, 3000);
                if (attached) break;
              } catch {}
            }
          }

          if (attached && window.__gscPendingBaseline === undefined) window.__gscPendingBaseline = before;
          if (attached && captionArg) {
            await new Promise((r) => setTimeout(r, 150));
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
              document.execCommand('insertText', false, prefix + captionArg);
            } catch {
              editor.textContent = (cur ? cur + '\n' : '') + captionArg;
            }
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: captionArg }));
          }
          return { ok: attached, previewBefore: before, previewAfter: countPreviews(), error: attached ? '' : '文件未被页面接收，可尝试手动拖入' };
        },
      });
      const out = results?.[0]?.result || { ok: false, error: '脚本无返回' };
      uploadInFlight = null;
      if (out.ok) showTopToast(`✓ 已传进对话框：${filename}（${mbStr}）`, 'ok', 2800);
      else showTopToast('传输失败：' + (out.error || ''), 'err', 4000);
      return out;
    } catch (e) {
      uploadInFlight = null;
      const err = String(e.message || e);
      showTopToast('传输异常：' + err, 'err', 4000);
      return { ok: false, error: err };
    }
  }

  async function pasteImageInMainWorld({ dataUrl, filename = 'frame.jpg', caption = '' }) {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return attachBlobInMainWorld({ blob, filename, mime: blob.type || 'image/jpeg', caption, preferPaste: true });
  }

  async function clickComposerSend({ timeoutMs = 30000, requireAttachment = true } = {}) {
    const tab = await findGeminiTab();
    if (!tab) return { ok: false, sent: false, error: '未找到打开的 Gemini 标签页' };
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [GEMINI_SELECTORS, timeoutMs, requireAttachment],
        func: async (gscSel, waitMs, requireAtt) => {
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const firstSel = (list, root = document) => {
            for (const s of list || []) { try { const e = root.querySelector(s); if (e) return e; } catch {} }
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) for (const r of roots) { try { const e = r.querySelector(s); if (e) return e; } catch {} }
            return null;
          };
          const editor = firstSel(gscSel.editor);
          if (!editor) return { ok: false, sent: false, error: '未找到 Gemini 输入框' };
          function countAttachments() {
            const seen = new Set();
            for (const img of allSel(['img'])) {
              try { const r = img.getBoundingClientRect(); if (r.width >= 32 && r.height >= 32) seen.add(img); } catch {}
            }
            for (const s of gscSel.attachments || []) {
              try { for (const el of allSel([s])) seen.add(el); } catch {}
            }
            const root = editor.closest('input-area-v2, input-area, .input-area-container, rich-textarea, form') || document;
            for (const el of allSel(['canvas'], root)) {
              try { const r = el.getBoundingClientRect(); if (r.width >= 32 && r.height >= 32) seen.add(el); } catch {}
            }
            for (const el of allSel(['*'], root)) {
              try {
                const cs = getComputedStyle(el);
                if (cs.backgroundImage && cs.backgroundImage !== 'none' && /url\(/.test(cs.backgroundImage)) {
                  const r = el.getBoundingClientRect();
                  if (r.width >= 32 && r.height >= 32) seen.add(el);
                }
              } catch {}
            }
            return seen.size;
          }
          const baseline = (typeof window.__gscPendingBaseline === 'number') ? window.__gscPendingBaseline : null;
          const t0 = Date.now();
          let missingSince = 0;
          while (Date.now() - t0 < waitMs) {
            const stopBtn = allSel(gscSel.stopButton)[0] || null;
            const sendBtn = allSel(gscSel.sendButton).find((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true') || null;
            const hasAttachments = baseline !== null ? countAttachments() > baseline : countAttachments() > 0;
            if (requireAtt && !hasAttachments) {
              if (!missingSince) missingSince = Date.now();
              if (Date.now() - missingSince > 1500) {
                delete window.__gscPendingBaseline;
                return { ok: false, sent: false, reason: 'no_attachment' };
              }
            } else {
              missingSince = 0;
            }
            if (!stopBtn && sendBtn && (!requireAtt || hasAttachments)) {
              sendBtn.click();
              delete window.__gscPendingBaseline;
              return { ok: true, sent: true };
            }
            await new Promise((r) => setTimeout(r, 300));
          }
          return { ok: false, sent: false, reason: 'timeout', error: '等待发送超时' };
        },
      });
      return results?.[0]?.result || { ok: false, sent: false, error: '脚本无返回' };
    } catch (e) {
      return { ok: false, sent: false, error: String(e.message || e) };
    }
  }

  let autoSendActive = false;
  let autoSendTimer = null;
  function scheduleAutoSend(delayMs = 800) {
    if (autoSendActive) return true;
    autoSendActive = true;
    autoSendTimer = setTimeout(async () => {
      autoSendTimer = null;
      const r = await clickComposerSend({ timeoutMs: 120000, requireAttachment: true });
      autoSendActive = false;
      if (r?.sent) msg('已自动发送上传内容');
      else if (r?.reason !== 'no_attachment') msg('已注入输入框，但未能自动发送：' + (r?.error || '等待发送超时') + '；请手动点击发送');
    }, delayMs);
    return true;
  }

  const sendToGeminiTab = (payload) => new Promise((resolve) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const target = (tabs || []).find((t) => (t.url || '').includes('gemini.google.com'));
      if (target) {
        chrome.tabs.sendMessage(target.id, payload, (res) => {
          void chrome.runtime.lastError;
          resolve(res || { ok: false, error: '页面未响应，请刷新 Gemini 标签页' });
        });
        return;
      }
      chrome.tabs.query({}, (all) => {
        const any = (all || []).find((t) => (t.url || '').includes('gemini.google.com'));
        if (!any) return resolve({ ok: false, error: '未找到打开的 Gemini 标签页' });
        chrome.tabs.sendMessage(any.id, payload, (res) => {
          void chrome.runtime.lastError;
          resolve(res || { ok: false, error: '页面未响应，请刷新 Gemini 标签页' });
        });
      });
    });
  });

  // 1. 视角焦点上报
  let focusTimer = null;
  function reportFocus(cwdPath, filePath, kind) {
    clearTimeout(focusTimer);
    focusTimer = setTimeout(() => {
      fetch(`${API}/panel/focus`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ cwd: cwdPath || '.', file: filePath || null, kind: kind || null }),
      }).catch(() => {});
    }, 150);
  }

  // 2. 插入相对路径到 Gemini 输入框
  async function insertPathToChat(relPath) {
    const res = await sendToGeminiTab({ type: 'gsc-insert-text', text: relPath });
    if (res && res.ok) { msg('已插入路径到对话：' + relPath); showTopToast('✓ 已插入路径：' + relPath.split('/').pop(), 'ok', 1800); }
    else msg('插入失败：' + (res?.error || '未连接 Gemini 页面'));
  }

  // 3. 预览栏按文件类型分流发送到对话
  let currentPreviewItem = null;
  const viewSendBtn = document.getElementById('viewsend');
  const viewSendBtn2 = document.getElementById('viewsend2');

  async function withBtnBusy(btn, busyText, fn) {
    if (!btn) return fn();
    const oldText = btn.textContent;
    btn.disabled = true;
    btn.textContent = busyText;
    try { return await fn(); }
    finally { btn.disabled = false; btn.textContent = oldText; }
  }

  async function sendVideoFrameToChat() {
    if (!currentFile) return msg('当前未打开文件');
    const video = viewBody.querySelector('video');
    if (!video || video.videoWidth <= 0) return msg('视频尚未加载完成，请稍候再试');
    try {
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1280 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      const t = video.currentTime || 0;
      const mm = String(Math.floor(t / 60)).padStart(2, '0');
      const ss = (t % 60).toFixed(1).padStart(4, '0');
      const stamp = `${mm}:${ss}`;
      const res = await pasteImageInMainWorld({
        dataUrl,
        filename: `frame_${stamp.replace(':', '-')}.jpg`,
        caption: stamp,
      });
      if (res && res.ok) { scheduleAutoSend(); msg('视频帧 ' + stamp + ' 已上传，稍后自动发送'); }
      else msg('发送失败：' + (res?.error || ''));
    } catch (e) {
      msg('截帧失败：' + e.message);
    }
  }

  async function sendRawFileToChat(label) {
    if (!currentFile) return msg('当前未打开文件');
    try {
      msg('正在读取并上传' + label + '…');
      const { blob, type } = await apiBinary(currentFile);
      const name = currentFile.split('/').pop() || 'file';
      const res = await attachBlobInMainWorld({
        blob,
        filename: name,
        mime: type,
        caption: '',
        preferPaste: detectCategory(currentPreviewItem) === 'image',
      });
      if (res && res.ok) { scheduleAutoSend(); msg(`${label} 已上传（${(blob.size / 1048576).toFixed(2)}MB），稍后自动发送`); }
      else msg('发送失败：' + (res?.error || ''));
    } catch (e) {
      msg('发送' + label + '失败：' + e.message);
    }
  }

  function updatePreviewActions(item) {
    currentPreviewItem = item || null;
    if (!viewSendBtn) return;
    const isEn = window.__gscLang === 'en';
    const cat = detectCategory(item);
    if (cat === 'image') {
      viewSendBtn.textContent = isEn ? 'Send Image' : '发原图';
      viewSendBtn.title = isEn ? 'Upload the original image directly to Gemini chat' : '把原图直接作为附件发到 Gemini 输入框';
      viewSendBtn.onclick = () => withBtnBusy(viewSendBtn, isEn ? 'Sending…' : '发送中…', () => sendRawFileToChat(isEn ? 'image' : '原图'));
      if (viewSendBtn2) viewSendBtn2.style.display = 'none';
    } else if (cat === 'video') {
      viewSendBtn.textContent = isEn ? 'Send Frame' : '发当前帧';
      viewSendBtn.title = isEn ? 'Capture current video frame + timestamp and send to Gemini chat' : '截取当前视频画面 + 时间戳发到 Gemini 输入框';
      viewSendBtn.onclick = () => withBtnBusy(viewSendBtn, isEn ? 'Capturing…' : '截帧中…', sendVideoFrameToChat);
      if (viewSendBtn2) {
        viewSendBtn2.style.display = '';
        viewSendBtn2.textContent = isEn ? 'Send Video' : '发整段视频';
        viewSendBtn2.title = isEn ? 'Upload the full video file to Gemini chat (≤100MB)' : '把完整视频文件作为附件上传到 Gemini 输入框（≤100MB）';
        viewSendBtn2.onclick = () => withBtnBusy(viewSendBtn2, isEn ? 'Uploading…' : '上传中…', () => sendRawFileToChat(isEn ? 'video' : '视频'));
      }
    } else if (cat === 'pdf') {
      viewSendBtn.textContent = isEn ? 'Send PDF' : '发 PDF';
      viewSendBtn.title = isEn ? 'Upload the full PDF file to Gemini chat' : '把完整 PDF 文件作为附件上传到 Gemini 输入框';
      viewSendBtn.onclick = () => withBtnBusy(viewSendBtn, isEn ? 'Uploading…' : '上传中…', () => sendRawFileToChat('PDF'));
      if (viewSendBtn2) {
        viewSendBtn2.style.display = '';
        viewSendBtn2.textContent = isEn ? 'Path Only' : '仅插路径';
        viewSendBtn2.title = isEn ? 'Insert relative path only (best for large documents)' : '只插入相对路径（适合大文档让本地脚本解析）';
        viewSendBtn2.onclick = () => currentFile && insertPathToChat(currentFile);
      }
    } else if (cat === 'audio') {
      viewSendBtn.textContent = isEn ? 'Send Audio' : '发音频';
      viewSendBtn.title = isEn ? 'Upload the full audio file to Gemini chat' : '把完整音频文件作为附件上传到 Gemini 输入框';
      viewSendBtn.onclick = () => withBtnBusy(viewSendBtn, isEn ? 'Uploading…' : '上传中…', () => sendRawFileToChat(isEn ? 'audio' : '音频'));
      if (viewSendBtn2) {
        viewSendBtn2.style.display = '';
        viewSendBtn2.textContent = isEn ? 'Path Only' : '仅插路径';
        viewSendBtn2.title = isEn ? 'Insert relative path only' : '只插入相对路径';
        viewSendBtn2.onclick = () => currentFile && insertPathToChat(currentFile);
      }
    } else {
      viewSendBtn.textContent = isEn ? 'Insert Path' : '插路径';
      viewSendBtn.title = isEn ? 'Insert relative path into Gemini chat (fastest for local edits)' : '插入相对路径到 Gemini 输入框（本地直读直改最快）';
      viewSendBtn.onclick = () => currentFile && insertPathToChat(currentFile);
      if (viewSendBtn2) viewSendBtn2.style.display = 'none';
    }
  }

  // 默认绑定（兜底）
  if (viewSendBtn) viewSendBtn.onclick = () => currentFile && insertPathToChat(currentFile);

  // 4. 项目级一键交接（Smart Handoff v2：含项目全景 + 状态文档 + 近期对话脉络）
  async function extractRecentGeminiTurns() {
    const tab = await findGeminiTab();
    if (!tab) return [];
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        args: [GEMINI_SELECTORS],
        func: (gscSel) => {
          const firstSel = (list, root = document) => {
            for (const s of list || []) { try { const e = root.querySelector(s); if (e) return e; } catch {} }
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) for (const r of roots) { try { const e = r.querySelector(s); if (e) return e; } catch {} }
            return null;
          };
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const closestSel = (el, list) => {
            let cur = el;
            while (cur) {
              for (const s of list || []) { try { const h = cur.closest(s); if (h) return h; } catch {} }
              let root = null;
              try { root = cur.getRootNode ? cur.getRootNode() : null; } catch {}
              if (root && root.host) cur = root.host; else break;
            }
            return null;
          };
          const turns = [];
          const users = allSel(gscSel.user);
          const models = allSel(gscSel.modelText).length ? allSel(gscSel.modelText) : allSel(gscSel.model);
          const nodes = [...new Set([...users, ...models])].sort((a, b) => (a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)));
          let lastKey = '';
          for (const el of nodes) {
            const isUser = users.includes(el);
            const src = isUser ? (firstSel(gscSel.queryText, el) || el) : el;
            let txt = (src.innerText || '').replace(/\s+/g, ' ').trim();
            if (isUser) txt = txt.replace(/^你说\s*/, '');
            if (!txt) continue;
            const key = (isUser ? 'u:' : 'a:') + txt.slice(0, 60);
            if (key === lastKey) continue;
            lastKey = key;
            turns.push({ role: isUser ? 'user' : 'assistant', text: txt.slice(0, 260) });
          }
          return turns.slice(-6);
        },
      });
      return Array.isArray(res?.[0]?.result) ? res[0].result : [];
    } catch {
      return [];
    }
  }

  async function buildHandoffPackage() {
    const chatHistory = await extractRecentGeminiTurns();
    const body = {
      title: (typeof convCache !== 'undefined' && convCache?.title) || '',
      chatHistory,
    };
    const r = await fetch(`${API}/handoff`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok || !data.ok) throw new Error(data.error || ('HTTP ' + r.status));
    return data;
  }

  function waitTabComplete(tabId, timeoutMs = 15000) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        chrome.tabs.onUpdated.removeListener(onUpd);
        clearTimeout(timer);
        resolve();
      };
      const onUpd = (id, info) => { if (id === tabId && info.status === 'complete') finish(); };
      chrome.tabs.onUpdated.addListener(onUpd);
      const timer = setTimeout(finish, timeoutMs);
      chrome.tabs.get(tabId, (t) => { if (t && t.status === 'complete') finish(); });
    });
  }

  async function handoffAndOpenNew() {
    showTopToast('正在打包项目交接包…', 'busy', 0);
    try {
      const data = await buildHandoffPackage();
      const text = data.text || '';
      try { await navigator.clipboard.writeText(text); } catch {}
      showTopToast('正在打开新对话并切换到任务模式…', 'busy', 0);
      const newTab = await chrome.tabs.create({ url: 'https://gemini.google.com/app', active: true });
      await waitTabComplete(newTab.id, 15000);
      const execRes = await chrome.scripting.executeScript({
        target: { tabId: newTab.id },
        args: [text, GEMINI_SELECTORS],
        func: async (handoffText, gscSel) => {
          const firstSel = (list, root = document) => {
            for (const s of list || []) { try { const e = root.querySelector(s); if (e) return e; } catch {} }
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) for (const r of roots) { try { const e = r.querySelector(s); if (e) return e; } catch {} }
            return null;
          };
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const closestSel = (el, list) => {
            let cur = el;
            while (cur) {
              for (const s of list || []) { try { const h = cur.closest(s); if (h) return h; } catch {} }
              let root = null;
              try { root = cur.getRootNode ? cur.getRootNode() : null; } catch {}
              if (root && root.host) cur = root.host; else break;
            }
            return null;
          };
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const isVisible = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          // 1. Wait for composer
          let editor = null;
          for (let i = 0; i < 40; i++) {
            editor = firstSel(gscSel.editor);
            if (editor && isVisible(editor)) break;
            await sleep(250);
          }
          if (!editor) return { ok: false, stage: 'no-editor' };

          // 2. Try switching to 任务模式 / Task / Agent mode
          let taskModeSwitched = false;
          try {
            const directBtns = allSel(['button, [role="button"], [role="tab"], [role="menuitem"]']).filter(isVisible);
            const direct = directBtns.find((b) => {
              const t = (b.innerText || b.getAttribute('aria-label') || '').trim();
              return /^(任务模式|任务|代理模式|Agent)$/i.test(t);
            });
            if (direct) {
              if (direct.getAttribute('aria-pressed') !== 'true' && direct.getAttribute('aria-checked') !== 'true') {
                direct.click();
                await sleep(450);
              }
              taskModeSwitched = true;
            } else {
              const toolsBtn = directBtns.find((b) => {
                const t = (b.innerText || b.getAttribute('aria-label') || '').trim();
                return /^(工具|Tools)$/i.test(t) || /工具|Tools/i.test(t) && t.length <= 8;
              });
              if (toolsBtn) {
                toolsBtn.click();
                await sleep(400);
                const items = allSel(['[role="menuitem"], [role="option"], button, .mat-mdc-menu-item']).filter(isVisible);
                const taskItem = items.find((el) => /任务模式|任务|代理|Agent/i.test((el.innerText || el.getAttribute('aria-label') || '').trim()));
                if (taskItem) {
                  taskItem.click();
                  await sleep(450);
                  taskModeSwitched = true;
                } else {
                  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
                  await sleep(150);
                }
              }
            }
          } catch {}

          // 3. Re-query editor, insert handoff text
          editor = firstSel(gscSel.editor) || editor;
          editor.focus();
          await sleep(120);
          try {
            document.execCommand('selectAll', false, null);
            document.execCommand('insertText', false, handoffText);
          } catch {
            editor.textContent = handoffText;
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: handoffText }));
          }
          await sleep(400);

          // 4. Click Send button
          let sent = false;
          for (let i = 0; i < 12; i++) {
            const sendBtn = allSel(['button']).find((b) => {
              if (!isVisible(b) || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
              const lbl = (b.getAttribute('aria-label') || b.title || b.innerText || '').trim();
              return /发送|Send|提交/i.test(lbl) || b.classList.contains('send-button');
            });
            if (sendBtn) {
              sendBtn.click();
              sent = true;
              break;
            }
            await sleep(250);
          }
          return { ok: sent, taskModeSwitched };
        },
      });
      const r = execRes?.[0]?.result;
      if (r?.ok) {
        showTopToast(
          r.taskModeSwitched
            ? '✓ 已新开对话、切到任务模式并发送交接包'
            : '✓ 已新开对话并发送交接包（未检测到任务模式入口）',
          'ok',
          0
        );
      } else {
        showTopToast('已新开对话并复制交接包到剪贴板，按 Ctrl+V 粘贴发送', 'warn', 0);
      }
    } catch (e) {
      showTopToast('打包交接失败：' + e.message, 'err', 0);
    }
  }

  const handoffBtn = document.getElementById('handoffBtn');
  if (handoffBtn) {
    handoffBtn.onclick = async () => {
      msg('正在扫描项目全貌与对话脉络，打包交接包…');
      try {
        const chatHistory = await extractRecentGeminiTurns();
        const body = {
          title: (typeof convCache !== 'undefined' && convCache?.title) || '',
          chatHistory,
        };
        const r = await fetch(`${API}/handoff`, {
          method: 'POST',
          headers: authHeaders({ 'content-type': 'application/json' }),
          body: JSON.stringify(body),
        });
        const data = await r.json();
        if (!r.ok || !data.ok) throw new Error(data.error || ('HTTP ' + r.status));
        const text = data.text || '';
        try { await navigator.clipboard.writeText(text); } catch {}
        const s = data.summary || {};
        const openNew = confirm(L(
          '项目级交接包已复制到剪贴板！\n\n' +
          `包含：${s.statusDocs || 0} 份项目状态文档摘录、${s.recentFiles || 0} 个近期活跃文件、${s.openGoals || 0} 个目标、${s.recentChanges || 0} 处工具改动、${s.chatTurns || 0} 条近期对话脉络。\n\n` +
          '点击「确定」直接新开一个 Gemini 对话标签页（Ctrl+V 粘贴即可）；点击「取消」则插入到当前对话框预览。',
          'Project handoff copied to clipboard!\n\n' +
          `Includes: ${s.statusDocs || 0} project status doc excerpt(s), ${s.recentFiles || 0} recently active file(s), ${s.openGoals || 0} goal(s), ${s.recentChanges || 0} tool change(s), ${s.chatTurns || 0} recent chat turn(s).\n\n` +
          'Click OK to open a new Gemini chat tab (paste with Ctrl+V); click Cancel to insert it into the current chat preview.'
        ));
        if (openNew) {
          chrome.tabs.create({ url: 'https://gemini.google.com/app' });
          msg('已复制项目级交接包并打开新对话，按 Ctrl+V 粘贴');
        } else {
          const ins = await sendToGeminiTab({ type: 'gsc-insert-text', text });
          msg(ins?.ok ? '交接包已填入当前输入框（也已复制到剪贴板）' : '交接包已复制到剪贴板');
        }
      } catch (e) {
        msg('打包交接失败：' + e.message);
      }
    };
  }

  // 5. 文件快照 Diff 预览 + 一键撤回
  let cpCache = [];
  async function loadCheckpoints() {
    try {
      const d = await apiGet('/checkpoints');
      cpCache = d.items || [];
      if (typeof lowerTab !== 'undefined' && lowerTab === 'changes') drawChanges();
    } catch {}
  }

  async function openCheckpointDiff(cp) {
    try {
      const d = await apiGet('/checkpoints/diff', { id: cp.id });
      currentFile = cp.path;
      viewTitle.textContent = (d.isDir ? L('目录快照', 'Directory snapshot') : 'Diff') + ' · ' + cp.path + (d.isText ? ` (+${d.add}/-${d.del})` : '');
      viewBody.textContent = '';
      viewEl.classList.add('on');

      const box = document.createElement('div');
      box.className = 'diff-box';
      if (!d.isText) {
        const p = document.createElement('div');
        p.style.padding = '16px';
        p.textContent = d.isDir
          ? L('目录快照暂不展示行级 Diff，可直接点击「撤回」恢复目录改前内容。', 'Directory snapshots do not show a line diff; click Undo to restore the directory.')
          : L('二进制或超大文件，暂不展示行级 Diff，可直接点击「撤回」恢复改前版本。', 'Binary or oversized files do not show a line diff; click Undo to restore the previous version.');
        box.appendChild(p);
      } else if (!d.lines || !d.lines.length) {
        const p = document.createElement('div');
        p.style.padding = '16px';
        p.textContent = L('文件内容无行级差异。', 'No line-level changes.');
        box.appendChild(p);
      } else {
        for (const l of d.lines) {
          const row = document.createElement('div');
          row.className = 'diff-line ' + l.type;
          if (l.type === 'sep') {
            row.textContent = l.text;
          } else {
            const ln = document.createElement('span');
            ln.className = 'diff-ln';
            ln.textContent = l.type === 'del' ? (l.oldLine ?? '') : (l.newLine ?? '');
            const sign = document.createElement('span');
            sign.className = 'diff-sign';
            sign.textContent = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
            const txt = document.createElement('span');
            txt.textContent = l.text;
            row.append(ln, sign, txt);
          }
          box.appendChild(row);
        }
      }
      viewBody.appendChild(box);
      msg(`查看快照 Diff：${cp.path}`);
    } catch (e) {
      msg('读取 Diff 失败：' + e.message);
    }
  }

  async function revertCheckpoint(cp) {
    if (!confirm(L(
      `确定撤回对「${cp.path}」的此次修改吗？\n${cp.existed ? '将恢复为改前版本。' : '该文件是新建的，撤回将删除它。'}`,
      `Undo this change to "${cp.path}"?\n${cp.existed ? 'The file will be restored to its pre-change version.' : 'The file is newly created; undoing will delete it.'}`
    ))) return;
    try {
      const r = await fetch(`${API}/checkpoints/revert`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ id: cp.id }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || 'HTTP ' + r.status);
      msg('已撤回修改：' + cp.path);
      await loadCheckpoints();
      if (typeof renderFiles === 'function') renderFiles();
    } catch (e) {
      msg('撤回失败：' + e.message);
    }
  }

  // 6. 后台任务实时日志尾
  let expandedJobId = null;
  let tailTimer = null;
  let recentBgCache = [];

  async function refreshRunningTail(jobId, preEl) {
    try {
      const d = await apiGet('/running/tail', { id: jobId });
      const text = [d.out || '', d.err ? '\n[stderr]\n' + d.err : ''].join('').trim() || L('(暂无输出…)', '(no output yet…)');
      if (preEl) {
        preEl.textContent = text;
        preEl.scrollTop = preEl.scrollHeight;
      }
    } catch {
      clearInterval(tailTimer);
    }
  }

  // 7. 高危审批闸门 Banner + 开关
  const aprBanner = document.getElementById('approvalBanner');
  const gateToggle = document.getElementById('gateToggle');
  let approvalsCache = [];
  let gateEnabled = true;

  function renderGateToggle() {
    if (!gateToggle) return;
    gateToggle.classList.toggle('on', gateEnabled);
    const isEn = window.__gscLang === 'en';
    const icoOn = '<svg class="ico" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/></svg>';
    const icoOff = '<svg class="ico" viewBox="0 0 24 24"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="9" y1="9" x2="15" y2="15"/><line x1="15" y1="9" x2="9" y2="15"/></svg>';
    gateToggle.innerHTML = (gateEnabled ? (icoOn + (isEn ? 'Guard' : '高危审批')) : (icoOff + (isEn ? 'Guard Off' : '审批已关'))) + '<span class="gt-pill"></span>';
  }

  const approvalBusyIds = new Set();
  function approvalReasonLabel(reason) {
    const raw = String(reason || '');
    if (window.__gscLang !== 'en') return raw;
    const translated = typeof translateMsgToEn === 'function' ? translateMsgToEn(raw) : raw;
    return /[\u4e00-\u9fa5]/.test(translated) ? 'high-risk operation' : translated;
  }

  function renderApprovals() {
    if (!aprBanner) return;
    aprBanner.textContent = '';
    if (!approvalsCache.length) {
      aprBanner.classList.remove('on');
      return;
    }
    const isEn = window.__gscLang === 'en';
    aprBanner.classList.add('on');
    for (const item of approvalsCache) {
      const card = document.createElement('div');
      card.className = 'apr-card';
      const full = String(item.summary || '');
      const longText = full.length > 800 || item.requireConfirm;
      const busy = approvalBusyIds.has(item.id);
      const titlePrefix = isEn ? '⚠ High-risk block: ' : '⚠ 高危拦截：';
      const reason = esc(approvalReasonLabel(item.reason));
      const meta = isEn
        ? `${full.length} characters${item.requireConfirm ? ' · over 2000 characters — expand and review before confirming' : ''}`
        : `共 ${full.length} 字符${item.requireConfirm ? ' · 超过 2000 字符，需展开核对后确认' : ''}`;
      const expandLabel = isEn ? 'Show full command' : '展开完整命令';
      const collapseLabel = isEn ? 'Collapse' : '收起';
      const confirmLabel = isEn ? 'I have reviewed the full command and confirm execution' : '我已查看完整命令并确认执行';
      card.innerHTML =
        `<div class="apr-title"><span>${titlePrefix}${reason}</span><span>${esc(item.tool)}</span></div>` +
        `<div class="apr-meta">${meta}</div>` +
        `<pre class="apr-sum${longText ? ' collapsed' : ''}"></pre>` +
        (longText ? `<button class="btn apr-expand">${expandLabel}</button>` : '') +
        (item.requireConfirm ? `<label class="apr-confirm"><input type="checkbox" class="apr-ok" disabled> ${confirmLabel}</label>` : '') +
        `<div class="apr-btns">` +
          `<button class="btn apr-allow">${isEn ? 'Allow' : '允许执行'}</button>` +
          `<button class="btn apr-deny">${isEn ? 'Deny' : '拒绝'}</button>` +
        `</div>`;
      const sumEl = card.querySelector('.apr-sum');
      sumEl.textContent = full; // 完整命令，不截断
      const allowBtn = card.querySelector('.apr-allow');
      const denyBtn = card.querySelector('.apr-deny');
      const chk = card.querySelector('.apr-ok');
      const expandBtn = card.querySelector('.apr-expand');
      let expanded = !longText;
      if (chk) {
        allowBtn.disabled = true;
        chk.onchange = () => { allowBtn.disabled = busy || !chk.checked; };
      }
      if (expandBtn) {
        expandBtn.onclick = () => {
          expanded = !expanded;
          sumEl.classList.toggle('collapsed', !expanded);
          expandBtn.textContent = expanded ? collapseLabel : expandLabel;
          if (chk && expanded) chk.disabled = false;
        };
      }
      if (busy) {
        allowBtn.disabled = true;
        denyBtn.disabled = true;
      }
      allowBtn.onclick = () => decideApproval(item.id, 'allow', chk ? chk.checked : false);
      denyBtn.onclick = () => decideApproval(item.id, 'deny');
      aprBanner.appendChild(card);
    }
  }

  async function decideApproval(id, decision, confirmReviewed = false) {
    if (approvalBusyIds.has(id)) return;
    approvalBusyIds.add(id);
    renderApprovals();
    msg('正在处理审批…');
    try {
      const r = await fetch(`${API}/approvals/decide`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ id, decision, confirmReviewed: !!confirmReviewed }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) {
        msg('审批未生效：' + (d.error || ('HTTP ' + r.status)));
        return;
      }
      if (decision === 'allow' && d?.mode === 'delayed' && d?.wakeText) {
        const wr = await sendToGeminiTab({ type: 'gsc-send-text', text: d.wakeText });
        msg(wr?.ok ? '已允许执行，并已自动唤醒对话继续' : ('已允许执行（自动唤醒失败：' + (wr?.error || '') + '）'));
      } else {
        msg(decision === 'allow' ? '已允许执行' : '已拒绝该高危操作');
      }
    } catch (e) {
      msg('审批操作失败：' + e.message);
    } finally {
      approvalBusyIds.delete(id);
      loadApprovals();
    }
  }

  async function loadApprovals() {
    try {
      const d = await apiGet('/approvals');
      gateEnabled = d.enabled !== false;
      approvalsCache = d.items || [];
      renderGateToggle();
      renderApprovals();
    } catch {}
  }

  // 暴露给 sidepanel.js 的钩子
  
  // 8. 扩展直连 RPC（响应后端推图 / 收图 / 发送指令）
  async function replyExtRpc(id, result) {
    try {
      await fetch(`${API}/ext-rpc/reply`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify({ id, result }),
      });
    } catch {}
  }

  async function harvestImagesFromGemini(count = 1) {
    const tab = await findGeminiTab();
    if (!tab) return { ok: false, error: '未找到打开的 Gemini 标签页' };
    try {
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        args: [count, GEMINI_SELECTORS],
        func: async (nArg, gscSel) => {
          const firstSel = (list, root = document) => {
            for (const s of list || []) { try { const e = root.querySelector(s); if (e) return e; } catch {} }
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) for (const r of roots) { try { const e = r.querySelector(s); if (e) return e; } catch {} }
            return null;
          };
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const closestSel = (el, list) => {
            let cur = el;
            while (cur) {
              for (const s of list || []) { try { const h = cur.closest(s); if (h) return h; } catch {} }
              let root = null;
              try { root = cur.getRootNode ? cur.getRootNode() : null; } catch {}
              if (root && root.host) cur = root.host; else break;
            }
            return null;
          };
          const n = Math.max(1, Math.min(10, Number(nArg) || 1));
          const imgs = [];
          const seen = new Set();
          for (const img of allSel(['img'])) {
            const w = img.naturalWidth || 0;
            const h = img.naturalHeight || 0;
            if (w < 400 || h < 400) continue;
            if (closestSel(img, [...(gscSel.user || []), ...(gscSel.attachments || [])])) continue;
            const src = img.currentSrc || img.src || '';
            if (!src || seen.has(src)) continue;
            seen.add(src);
            imgs.push({ img, src, w, h });
          }
          const picked = imgs.slice(-n);
          if (!picked.length) return { ok: false, error: '当前对话未找到尺寸 >=400px 的生成图' };

          const out = [];
          for (const item of picked) {
            let base64 = '';
            let mime = 'image/png';
            // 优先直接 fetch 原图字节（保真无损），跨域受限时回退 canvas
            try {
              const r = await fetch(item.src, { credentials: 'include' });
              if (r.ok) {
                const blob = await r.blob();
                mime = blob.type || 'image/png';
                const dataUrl = await new Promise((resolve, reject) => {
                  const fr = new FileReader();
                  fr.onload = () => resolve(String(fr.result || ''));
                  fr.onerror = reject;
                  fr.readAsDataURL(blob);
                });
                base64 = dataUrl.split(',')[1] || '';
              }
            } catch {}
            if (!base64) {
              try {
                const c = document.createElement('canvas');
                c.width = item.w;
                c.height = item.h;
                c.getContext('2d').drawImage(item.img, 0, 0, item.w, item.h);
                const dataUrl = c.toDataURL('image/png');
                mime = 'image/png';
                base64 = dataUrl.split(',')[1] || '';
              } catch {}
            }
            if (base64) out.push({ base64, mime, width: item.w, height: item.h });
          }
          return out.length ? { ok: true, images: out } : { ok: false, error: '无法读取图片像素（可能跨域受限）' };
        },
      });
      return res?.[0]?.result || { ok: false, error: '抓取脚本无返回' };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  }

  async function handleExtRpc(req) {
    if (!req || !req.id) return;
    const { id, action, payload = {} } = req;
    try {
      if (action === 'push-images') {
        const paths = Array.isArray(payload.paths) ? payload.paths : [];
        if (!paths.length) return replyExtRpc(id, { ok: false, error: 'paths 为空' });
        msg(`正在推送 ${paths.length} 张图片到对话…`);
        for (let i = 0; i < paths.length; i++) {
          const p = paths[i];
          const { blob, type } = await apiBinary(p);
          const name = p.split('/').pop() || `image_${i + 1}.jpg`;
          const caption = (i === paths.length - 1 && payload.prompt) ? String(payload.prompt) : '';
          const isImg = /^image\//i.test(type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name);
          const r = await attachBlobInMainWorld({ blob, filename: name, mime: type, caption, preferPaste: isImg });
          if (!r?.ok) return replyExtRpc(id, { ok: false, error: r?.error || ('推送失败：' + p) });
        }
        const queued = !!payload.auto_send;
        if (queued) scheduleAutoSend();
        msg(queued ? `已推送 ${paths.length} 张图片到输入框，稍后自动发送` : `已推送 ${paths.length} 张图片到输入框`);
        return replyExtRpc(id, { ok: true, auto_sent: false, auto_send_queued: queued });
      }

      if (action === 'send-text') {
        const text = String(payload.text || '').trim();
        if (!text) return replyExtRpc(id, { ok: false, error: 'text 为空' });
        msg(payload.defer ? '正在排队唤醒消息…' : '正在发送唤醒消息…');
        const r = await sendToGeminiTab({ type: 'gsc-send-text', text, defer: !!payload.defer });
        return replyExtRpc(id, { ok: !!(r && r.ok), sent: !!(r && r.sent), queued: !!(r && r.queued), error: r && r.error });
      }

      if (action === 'harvest-images') {
        msg('正在从当前对话收图存盘…');
        const res = await harvestImagesFromGemini(payload.count || 1);
        if (res?.ok) msg(`已从对话收取 ${res.images?.length || 0} 张大图`);
        return replyExtRpc(id, res);
      }

      if (action === 'capture-tab') {
        msg('正在截取当前 Gemini 标签页…');
        const tab = await new Promise((resolve) => {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const target = (tabs || []).find((t) => (t.url || '').includes('gemini.google.com'));
            resolve(target || null);
          });
        });
        if (!tab) {
          return replyExtRpc(id, { ok: false, error: '截图前请先切到当前窗口里正在显示的 Gemini 标签页；为避免截到其他网站，本次截图已拒绝。', needs_permission: false });
        }
        const activeTab = await new Promise((resolve) => chrome.tabs.query({ active: true, windowId: tab.windowId }, (tabs) => resolve((tabs || [])[0] || null)));
        if (!tab.active || !activeTab || activeTab.id !== tab.id) {
          return replyExtRpc(id, { ok: false, error: '目标 Gemini 标签页当前没有显示；为避免截到其他网站，本次截图已拒绝。请切换回 Gemini 标签页后重试。' });
        }
        try {
          const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
          const base64 = String(dataUrl || '').split(',')[1] || '';
          if (!base64) return replyExtRpc(id, { ok: false, error: '截图结果为空' });
          msg('标签页截图完成');
          return replyExtRpc(id, { ok: true, base64, mime: 'image/png' });
        } catch (e) {
          const em = String(e.message || e);
          if (/<all_urls>|activeTab/i.test(em)) {
            return replyExtRpc(id, { ok: false, error: '标签页截图未授权：请在 GemSideMCP 侧栏「连接设置」中点击「允许截取标签页」，授权后再试。', needs_permission: true });
          }
          return replyExtRpc(id, { ok: false, error: '标签页截图失败：' + em });
        }
      }

      return replyExtRpc(id, { ok: false, error: '未知 RPC action: ' + action });
    } catch (e) {
      return replyExtRpc(id, { ok: false, error: String(e.message || e) });
    }
  }

  
  // 9. 侧栏本地网页预览（localhost / 工作区 HTML 前端开发实时预览）
  const webBtn = document.getElementById('webBtn');
  const webBar = document.getElementById('webbar');
  const webUrlInput = document.getElementById('weburl');
  const webGoBtn = document.getElementById('webgo');
  const webRefreshBtn = document.getElementById('webrefresh');
  const webModeBtn = document.getElementById('webmode');
  const webTabBtn = document.getElementById('webtab');
  let activeWebUrl = '';
  let activeHtmlItem = null;
  let activePreviewTicket = '';
  let htmlShowingSource = false;

  function hideWebBar() {
    if (webBar) webBar.style.display = 'none';
    if (webModeBtn) webModeBtn.style.display = 'none';
  }

  function refreshWebPreviewLabels() {
    if (typeof viewEl === 'undefined' || !viewEl || !viewEl.classList.contains('on')) return;
    const title = viewTitle ? String(viewTitle.textContent || '') : '';
    if (activeWebUrl && (title === '本地网站预览' || title === 'Local website preview')) {
      if (viewTitle) viewTitle.textContent = L('本地网站预览', 'Local website preview');
      if (viewSendBtn) {
        viewSendBtn.textContent = L('插网址', 'Insert URL');
        viewSendBtn.title = L('把当前网址插入输入框', 'Insert the current URL into the composer');
      }
      return;
    }
    if (activeHtmlItem && webModeBtn) {
      webModeBtn.textContent = htmlShowingSource ? L('看网页', 'Page') : L('看源码', 'Source');
    }
  }

  function postLangToPreview() {
    if (!activeHtmlItem) return;
    const frame = typeof viewBody !== 'undefined' ? viewBody.querySelector('iframe') : null;
    if (!frame || !frame.contentWindow) return;
    try {
      const base = new URL(typeof previewBaseUrl === 'function' ? previewBaseUrl() : API.replace(/\/api\/?$/, '/'));
      frame.contentWindow.postMessage({ type: 'gsc-lang', lang: window.__gscLang === 'en' ? 'en' : 'zh' }, base.origin);
    } catch (e) {}
  }

  function renderWebIframe(targetUrl) {
    if (!targetUrl) return;
    activeWebUrl = targetUrl;
    if (webUrlInput) webUrlInput.value = targetUrl;
    viewBody.textContent = '';
    const frame = document.createElement('iframe');
    try {
      const u = new URL(targetUrl, location.href);
      const bridge = new URL(typeof previewBaseUrl === 'function' ? previewBaseUrl() : API.replace(/\/api\/?$/, '/'));
      if (u.origin === bridge.origin && u.pathname.startsWith('/preview/')) {
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
      }
    } catch (e) {}
    frame.addEventListener('load', () => { if (activeHtmlItem) postLangToPreview(); });
    frame.src = targetUrl;
    frame.style.width = '100%';
    frame.style.height = '100%';
    frame.style.border = '0';
    frame.style.background = '#fff';
    viewBody.appendChild(frame);
  }

  function openLocalWeb(urlStr) {
    let u = String(urlStr || '').trim() || 'http://localhost:3000';
    if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(u)) {
      return msg('仅支持预览 localhost 或 127.0.0.1 本地网页');
    }
    activeHtmlItem = null;
    activePreviewTicket = '';
    htmlShowingSource = false;
    currentFile = null;
    if (typeof viewTitle !== 'undefined' && viewTitle) viewTitle.textContent = L('本地网站预览', 'Local website preview');
    if (typeof viewEl !== 'undefined' && viewEl) viewEl.classList.add('on');
    if (webBar) webBar.style.display = 'flex';
    if (webModeBtn) webModeBtn.style.display = 'none';
    if (viewSendBtn) {
      viewSendBtn.textContent = L('插网址', 'Insert URL');
      viewSendBtn.title = L('把当前网址插入输入框', 'Insert the current URL into the composer');
      viewSendBtn.onclick = () => insertPathToChat(activeWebUrl);
    }
    if (viewSendBtn2) viewSendBtn2.style.display = 'none';
    renderWebIframe(u);
    msg('正在预览：' + u);
  }

  async function openHtmlPreview(it) {
    activeHtmlItem = it;
    if (!String(it.path || '').includes('/') && !window.__gscRootPreviewWarned) {
      window.__gscRootPreviewWarned = true;
      msg(L('提示：根目录 HTML 预览可读取整个工作区文件（已限制外发）；仅预览可信页面。', 'Note: a root-level HTML preview can read files across the workspace (external sending is blocked); even so, only preview trusted pages.'));
    }
    htmlShowingSource = false;
    const encPath = it.path.split('/').map(encodeURIComponent).join('/');
    let prevUrl;
    try {
      const ticket = await fetchSidecarTicket(it.path);
      activePreviewTicket = ticket;
      prevUrl = `${typeof previewBaseUrl === 'function' ? previewBaseUrl() : API.replace(/\/api\/?$/, '')}/preview/${encPath}?ticket=${encodeURIComponent(ticket)}&lang=${window.__gscLang === 'en' ? 'en' : 'zh'}`;
    } catch (err) {
      return msg('预览失败：' + err.message);
    }
    if (webBar) webBar.style.display = 'flex';
    if (webModeBtn) {
      webModeBtn.style.display = '';
      webModeBtn.textContent = L('看源码', 'Source');
    }
    renderWebIframe(prevUrl);
  }

  if (webBtn) webBtn.onclick = () => openLocalWeb(webUrlInput?.value || 'http://localhost:3000');
  if (webGoBtn) webGoBtn.onclick = () => openLocalWeb(webUrlInput?.value || '');
  if (webUrlInput) webUrlInput.onkeydown = (e) => { if (e.key === 'Enter') openLocalWeb(webUrlInput.value); };
  if (webRefreshBtn) {
    webRefreshBtn.onclick = () => {
      const f = viewBody.querySelector('iframe');
      if (f) {
        const sep = activeWebUrl.includes('?') ? '&' : '?';
        f.src = activeWebUrl.replace(/([?&])_r=\d+/, '') + sep + '_r=' + Date.now();
        msg('已刷新网页预览');
      }
    };
  }
  if (webTabBtn) {
    webTabBtn.onclick = () => {
      if (activeHtmlItem && activePreviewTicket) {
        const base = typeof previewBaseUrl === 'function' ? previewBaseUrl() : API.replace(/\/api\/?$/, '');
        chrome.tabs.create({ url: `${base}/preview-auth?ticket=${encodeURIComponent(activePreviewTicket)}&file=${encodeURIComponent(activeHtmlItem.path)}&lang=${window.__gscLang === 'en' ? 'en' : 'zh'}` });
        return;
      }
      if (activeWebUrl) chrome.tabs.create({ url: activeWebUrl });
    };
  }
  if (webModeBtn) {
    webModeBtn.onclick = async () => {
      if (!activeHtmlItem) return;
      htmlShowingSource = !htmlShowingSource;
      if (htmlShowingSource) {
        webModeBtn.textContent = L('看网页', 'Page');
        viewBody.textContent = '';
        try {
          const { blob } = await apiBinary(activeHtmlItem.path);
          const pre = document.createElement('pre');
          pre.textContent = (await blob.text()).slice(0, 30000);
          viewBody.appendChild(pre);
        } catch (e) { msg('读取源码失败：' + e.message); }
      } else {
        webModeBtn.textContent = L('看源码', 'Source');
        renderWebIframe(activeWebUrl);
      }
    };
  }

  
  // 10. MCP 状态呼吸灯、最近工作区记忆、列表一键直传、Esc 快捷返回
  const mcpStatusEl = document.getElementById('mcpStatus');
  let lastMcpOnline = null;
  function setMcpStatus(online) {
    lastMcpOnline = !!online;
    if (!mcpStatusEl) return;
    const isEn = window.__gscLang === 'en';
    mcpStatusEl.classList.toggle('on', !!online);
    mcpStatusEl.classList.toggle('off', !online);
    mcpStatusEl.textContent = online ? (isEn ? '● MCP Online' : '● MCP 在线') : (isEn ? '● MCP Offline' : '● MCP 离线');
    mcpStatusEl.title = online
      ? ((isEn ? 'Local MCP bridge connected: ' : 'MCP 本地桥已连接：') + API)
      : (isEn ? 'Local MCP bridge offline — make sure the local bridge is running' : 'MCP 本地桥离线，请确认本地桥已启动');
  }
  function refreshMcpStatusLang() {
    if (lastMcpOnline !== null) setMcpStatus(lastMcpOnline);
  }
  // 启动时主动探测一次连接状态
  fetch(`${API}/permission`, { headers: authHeaders() }).then((r) => setMcpStatus(r.ok)).catch(() => setMcpStatus(false));

  function renderWsHistory(list) {
    const dl = document.getElementById('wsHistory');
    if (!dl) return;
    dl.innerHTML = '';
    for (const p of (list || [])) {
      const opt = document.createElement('option');
      opt.value = p;
      dl.appendChild(opt);
    }
  }
  function rememberWorkspace(wsPath) {
    const p = String(wsPath || '').trim();
    if (!p || !chrome.storage?.local) return;
    chrome.storage.local.get(['gsc_ws_history'], (res) => {
      const prev = Array.isArray(res?.gsc_ws_history) ? res.gsc_ws_history : [];
      const next = [p, ...prev.filter((x) => x !== p)].slice(0, 6);
      chrome.storage.local.set({ gsc_ws_history: next });
      renderWsHistory(next);
    });
  }
  if (chrome.storage?.local) {
    chrome.storage.local.get(['gsc_ws_history'], (res) => renderWsHistory(res?.gsc_ws_history || []));
  }

  async function quickSendFile(it) {
    if (!it || !it.path) return;
    try {
      msg('正在直传 ' + (it.name || it.path) + ' 到对话…');
      const { blob, type } = await apiBinary(it.path);
      const name = it.name || it.path.split('/').pop() || 'file';
      const isImg = it.kind === 'image' || /^image\//i.test(type);
      const res = await attachBlobInMainWorld({ blob, filename: name, mime: type, caption: '', preferPaste: isImg });
      if (res && res.ok) { scheduleAutoSend(); msg(`${name} 已上传（${(blob.size / 1048576).toFixed(2)}MB），稍后自动发送`); }
      else msg('直传失败：' + (res?.error || ''));
    } catch (e) {
      msg('直传失败：' + e.message);
    }
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.activeElement === webUrlInput) {
        webUrlInput.blur();
        return;
      }
      if (typeof viewEl !== 'undefined' && viewEl && viewEl.classList.contains('on')) {
        document.getElementById('viewback')?.click();
      }
    }
  });

  async function copyLatestReply() {
    try {
      const tab = await findGeminiTab();
      if (!tab) { msg('未找到 Gemini 标签页'); return; }
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [GEMINI_SELECTORS],
        func: (gscSel) => {
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const one = (list, root = document) => {
            for (const s of list || []) { try { const e = root.querySelector(s); if (e) return e; } catch {} }
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) for (const r of roots) { try { const e = r.querySelector(s); if (e) return e; } catch {} }
            return null;
          };
          const models = allSel(gscSel.model);
          const last = models.length ? models[models.length - 1] : null;
          if (!last) return '';
          const inner = one(gscSel.modelText, last) || last;
          return (inner.innerText || '').trim();
        },
      });
      const text = res?.[0]?.result || '';
      if (!text) { msg('当前页面未找到可复制的回复'); return; }
      await navigator.clipboard.writeText(text);
      msg('已复制最新回复（' + text.length + ' 字）');
    } catch (e) {
      msg('复制失败：' + (e.message || e));
    }
  }

  async function saveLatestImage() {
    try {
      msg('正在提取当前对话最新生成图…');
      const res = await harvestImagesFromGemini(1);
      if (!res?.ok || !res.images?.length) {
        msg('未找到可保存的生成图：' + (res?.error || '请确认对话里有图片'));
        return;
      }
      const img = res.images[0];
      const mime = img.mime || 'image/png';
      const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
      const bin = atob(img.base64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const blob = new Blob([arr], { type: mime });
      const url = URL.createObjectURL(blob);
      const d = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      const fname = 'gemini_' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '.' + ext;
      const a = document.createElement('a');
      a.href = url;
      a.download = fname;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      msg('已保存最新生成图：' + fname);
    } catch (e) {
      msg('存图失败：' + (e.message || e));
    }
  }

  async function copyLatestCode() {
    try {
      const tab = await findGeminiTab();
      if (!tab) { msg('未找到 Gemini 标签页'); return; }
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [GEMINI_SELECTORS],
        func: (gscSel) => {
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const responses = allSel(gscSel.model);
          const lastResp = responses.length ? responses[responses.length - 1] : null;
          const pickFrom = (root) => {
            if (!root) return '';
            const blocks = allSel(['pre code, code-block code, pre'], root);
            for (let i = blocks.length - 1; i >= 0; i--) {
              const t = (blocks[i].innerText || '').trim();
              if (t) return t;
            }
            return '';
          };
          return pickFrom(lastResp) || pickFrom(document);
        },
      });
      const code = (res?.[0]?.result || '').trim();
      if (!code) { msg('当前对话未找到可复制的代码块'); return; }
      await navigator.clipboard.writeText(code);
      const lines = code.split(/\r?\n/).length;
      msg('已复制最新代码块（' + lines + ' 行 · ' + code.length + ' 字）');
    } catch (e) {
      msg('复制代码失败：' + (e.message || e));
    }
  }

  async function retryLastWithAt() {
    try {
      const tab = await findGeminiTab();
      if (!tab) { msg('未找到 Gemini 标签页'); return; }
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        args: [GEMINI_SELECTORS],
        func: (gscSel) => {
          const allSel = (list, root = document) => {
            const roots = [root];
            const visit = (r) => { try { for (const el of r.querySelectorAll('*')) if (el.shadowRoot) { roots.push(el.shadowRoot); visit(el.shadowRoot); } } catch (e) {} };
            visit(root);
            for (const s of list || []) {
              const out = [];
              const seen = new Set();
              for (const r of roots) { try { for (const el of r.querySelectorAll(s)) if (!seen.has(el)) { seen.add(el); out.push(el); } } catch (e) {} }
              if (out.length) return out;
            }
            return [];
          };
          const els = allSel(gscSel.user);
          const last = els.length ? els[els.length - 1] : null;
          if (!last) return '';
          const lines = allSel(gscSel.queryText, last);
          let txt = lines.length
            ? ((lines[0] && lines[0].innerText) || lines.map((n) => n.innerText || '').join('\n'))
            : (last.innerText || '');
          txt = txt.replace(/^(?:你说|You said)[\s\u00a0:：]*/i, '').trim();
          return txt;
        },
      });
      const prev = (res?.[0]?.result || '').trim();
      if (!prev) { msg('未找到上一条提问，请直接点「调用 MCP」'); return; }
      const text = /^@/.test(prev) ? prev : ((typeof MCP_MENTION !== 'undefined' ? MCP_MENTION : '@GemSideMCP') + ' ' + prev);
      const r = await sendToGeminiTab({ type: 'gsc-send-text', text });
      msg(r && r.ok ? '已补 @GemSideMCP 并重发上一句' : ('重发失败：' + (r?.error || '请刷新 Gemini 页面')));
    } catch (e) {
      msg('补 @ 重发失败：' + (e.message || e));
    }
  }

  window.__gscEnh = {
    reportFocus,
    openLocalWeb,
    openHtmlPreview,
    hideWebBar,
    setMcpStatus,
    refreshMcpStatusLang,
    refreshPreviewActionsLang: () => {
      if (currentPreviewItem) updatePreviewActions(currentPreviewItem);
      refreshWebPreviewLabels();
    },
    refreshPreviewPageLang: postLangToPreview,
    rememberWorkspace,
    quickSendFile,
    handoffAndOpenNew,
    copyLatestReply,
    saveLatestImage,
    copyLatestCode,
    retryLastWithAt,
    renderGateToggle,
    refreshApprovalsLang: renderApprovals,
    updatePreviewActions,
    insertPathToChat,
    loadCheckpoints,
    loadApprovals,
    openCheckpointDiff,
    revertCheckpoint,
    getCheckpoints: () => cpCache,
    setRecentBg: (arr) => { recentBgCache = arr || []; },
    getRecentBg: () => recentBgCache,
    toggleJobTail: (jobId, container) => {
      clearInterval(tailTimer);
      if (expandedJobId === jobId) {
        expandedJobId = null;
        return false;
      }
      expandedJobId = jobId;
      const pre = document.createElement('div');
      pre.className = 'run-tail';
      pre.textContent = L('加载日志中…', 'Loading log…');
      container.appendChild(pre);
      refreshRunningTail(jobId, pre);
      tailTimer = setInterval(() => refreshRunningTail(jobId, pre), 1500);
      return true;
    },
    getExpandedJobId: () => expandedJobId,
    onSseEvent: (type, data) => {
      if (type === 'ext-rpc') {
        handleExtRpc(data);
      } else if (type === 'checkpoint') {
        loadCheckpoints();
      } else if (type === 'approval') {
        loadApprovals();
        if (data?.action === 'request') msg('⚠ 等待审批：' + (data.item?.reason || '高危操作'));
      } else if (type === 'goal-remind' && data?.wakeText) {
        // 侧栏开着时由这里直接唤醒（后台任务/目标/审批放行共用）；只读权限下不自动发送
        (async () => {
          try {
            const pr = await fetch(`${API}/permission`, { headers: authHeaders() });
            const pj = pr.ok ? await pr.json() : null;
            if (!pj || pj.mode === 'read') { msg('当前为只读权限，已跳过自动唤醒'); return; }
          } catch (e) { return; }
          const wakePayload = /^@/.test(String(data.wakeText || '').trim()) ? data.wakeText : ((typeof MCP_MENTION !== 'undefined' ? MCP_MENTION : '@GemSideMCP') + ' ' + String(data.wakeText || '').trim());
          const wr = await sendToGeminiTab({ type: 'gsc-send-text', text: wakePayload });
          if (wr?.ok) {
            fetch(`${API}/reminders`, {
              method: 'POST',
              headers: authHeaders({ 'content-type': 'application/json' }),
              body: JSON.stringify({ ids: [data.id] }),
            }).catch(() => {});
            msg((data.id || '').startsWith('bg_') ? '后台任务完成，已自动唤醒对话' : '目标提醒，已自动唤醒对话');
          }
        })();
      } else if (type === 'approval-config') {
        gateEnabled = !!data?.enabled;
        renderGateToggle();
      }
    },
  };

  loadCheckpoints();
  loadApprovals();
})();
