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
  let uploadInFlight = null;

  // autoHideMs: 0 keeps the toast until it is closed or replaced.
  function showTopToast(text, kind = 'info', autoHideMs) {
    if (typeof msg === 'function') {
      msg(String(text || ''), kind || 'info', autoHideMs);
    } else if (topMsgEl) {
      const span = topMsgEl.querySelector('.msg-txt') || topMsgEl;
      span.textContent = String(text || '');
      topMsgEl.title = String(text || '');
      topMsgEl.classList.remove('hide');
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
    if (res && res.ok) showTopToast('✓ 已插入路径：' + relPath.split('/').pop(), 'ok', 1800);
    else msg('插入失败：' + (res?.error || '未连接 Gemini 页面'));
  }

  // 3. 预览栏按文件类型分流发送到对话
  let currentPreviewItem = null;
  const viewSendBtn = document.getElementById('viewsend');
  const viewSendBtn2 = document.getElementById('viewsend2');

  // 按钮里是“图标 + 文字”，只改里面那个 span，图标不受影响
  function setBtnLabel(btn, text) {
    const span = btn?.querySelector('span');
    if (span) span.textContent = text;
  }
  function paintAction(btn, act) {
    if (!btn) return;
    btn.style.display = act ? '' : 'none';
    if (!act) return;
    btn.querySelector('.ico')?.remove();
    btn.insertAdjacentHTML('afterbegin', GscUI.icon(act.icon));
    setBtnLabel(btn, act.label);
    btn.title = act.title;
    btn.onclick = act.busy ? () => withBtnBusy(btn, act.busy, act.run) : act.run;
  }
  async function withBtnBusy(btn, busyText, fn) {
    if (!btn) return fn();
    const oldText = btn.querySelector('span')?.textContent || '';
    btn.disabled = true;
    setBtnLabel(btn, busyText);
    try { return await fn(); }
    finally { btn.disabled = false; setBtnLabel(btn, oldText); }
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
    const cat = detectCategory(item);
    const uploading = L('上传中…', 'Uploading…');
    const insertPath = () => currentFile && insertPathToChat(currentFile);
    const pathOnly = { icon: 'quote', label: L('仅插路径', 'Path only'), title: L('只插入相对路径（适合大文件，让本地脚本去读）', 'Insert the relative path only (best for large files read by local scripts)'), run: insertPath };
    const [first, second] = {
      image: [{ icon: 'send', label: L('发原图', 'Send image'), title: L('把原图直接作为附件发到 Gemini 输入框', 'Upload the original image directly to Gemini chat'), busy: L('发送中…', 'Sending…'), run: () => sendRawFileToChat(L('原图', 'image')) }, pathOnly],
      video: [{ icon: 'image', label: L('发当前帧', 'Send frame'), title: L('截取当前视频画面 + 时间戳发到 Gemini 输入框', 'Capture current video frame + timestamp and send to Gemini chat'), busy: L('截帧中…', 'Capturing…'), run: sendVideoFrameToChat },
        { icon: 'send', label: L('发整段视频', 'Send video'), title: L('把完整视频文件作为附件上传到 Gemini 输入框（≤100MB）', 'Upload the full video file to Gemini chat (≤100MB)'), busy: uploading, run: () => sendRawFileToChat(L('视频', 'video')) }],
      pdf: [{ icon: 'send', label: L('发 PDF', 'Send PDF'), title: L('把完整 PDF 文件作为附件上传到 Gemini 输入框', 'Upload the full PDF file to Gemini chat'), busy: uploading, run: () => sendRawFileToChat('PDF') }, pathOnly],
      audio: [{ icon: 'send', label: L('发音频', 'Send audio'), title: L('把完整音频文件作为附件上传到 Gemini 输入框', 'Upload the full audio file to Gemini chat'), busy: uploading, run: () => sendRawFileToChat(L('音频', 'audio')) }, pathOnly],
    }[cat] || [{ icon: 'quote', label: L('插入路径', 'Insert path'), title: L('插入相对路径到 Gemini 输入框（本地直读直改最快）', 'Insert relative path into Gemini chat (fastest for local edits)'), run: insertPath }];
    paintAction(viewSendBtn, first);
    paintAction(viewSendBtn2, second);
  }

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
      previewSeq++;
      currentFile = cp.path;
      hideWebBar();
      const base = String(cp.path || '').split('/').pop();
      window.__gscSetViewHead?.({ name: base, kind: cp.isDir ? 'dir' : 'text', meta: d.isText ? L(`和改前相比，+${d.add} −${d.del}`, `Compared with before: +${d.add} −${d.del}`) : d.isDir ? L('目录快照', 'Directory snapshot') : L('和改前相比', 'Compared with before') });
      viewTitle.title = cp.path;
      updatePreviewActions({ path: cp.path, kind: cp.isDir ? 'dir' : 'text' });
      viewBody.textContent = '';
      viewBody.className = '';
      viewEl.classList.add('on');

      const box = document.createElement('div');
      box.className = 'diff-box';
      if (!d.isText) {
        const p = document.createElement('div');
        p.className = 'diff-note';
        p.textContent = d.isDir
          ? L('目录快照暂不展示行级 Diff，可直接点击「撤回」恢复目录改前内容。', 'Directory snapshots do not show a line diff; click Undo to restore the directory.')
          : L('二进制或超大文件，暂不展示行级 Diff，可直接点击「撤回」恢复改前版本。', 'Binary or oversized files do not show a line diff; click Undo to restore the previous version.');
        box.appendChild(p);
      } else if (!d.lines || !d.lines.length) {
        const p = document.createElement('div');
        p.className = 'diff-note';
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
            sign.textContent = l.type === 'add' ? '+' : l.type === 'del' ? '−' : ' ';
            const txt = document.createElement('span');
            txt.textContent = l.text;
            row.append(ln, sign, txt);
          }
          box.appendChild(row);
        }
      }
      viewBody.appendChild(box);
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

  // 6. 最近结束的后台任务
  let recentBgCache = [];

  // 7. 审批：从底部升起的确认单，可以先收成一条
  const aprBanner = document.getElementById('approvalBanner');
  let approvalsCache = [];
  let aprMin = false;
  let aprHtml = '';
  let aprEndWatcher = null;
  let aprTimer = null;
  const aprState = new Map(); // id -> { read: 看到过命令结尾, ok: 勾选了, full: 展开了 }，重画时保留

  const approvalBusyIds = new Set();
  function approvalReasonLabel(reason) {
    const raw = String(reason || '');
    if (/^命令策略：逐条确认/.test(raw)) return L('你设置了每条命令都要先确认', 'You chose to confirm every command');
    if (window.__gscLang !== 'en') return '命中高危规则：' + raw;
    const translated = typeof translateMsgToEn === 'function' ? translateMsgToEn(raw) : raw;
    return 'High-risk block: ' + (/[\u4e00-\u9fa5]/.test(translated) ? 'high-risk operation' : translated);
  }
  const APR_ART = '<svg viewBox="0 0 74 66" aria-hidden="true"><g fill="none" stroke="var(--askink)" stroke-width="3" stroke-linecap="round"><path d="M4 40h20"/><path d="M52 40h18" stroke-dasharray="1 7"/></g>' +
    '<rect x="26" y="14" width="25" height="44" rx="6" fill="var(--askmid)"/><rect x="23" y="11" width="25" height="44" rx="6" fill="var(--askink)"/><rect x="28" y="18" width="15" height="3" rx="1.5" fill="var(--ask)" opacity=".6"/>' +
    '<circle cx="35.5" cy="38" r="6" fill="var(--ask)"/><path d="M35.5 35.5v3.5" stroke="var(--askink)" stroke-width="2.4" stroke-linecap="round"/></svg>';

  function approvalCard(item, many) {
    const st = aprState.get(item.id) || {};
    const full = String(item.summary || '');
    const busy = approvalBusyIds.has(item.id);
    const id = esc(item.id);
    const until = item.expiresAt ? new Date(item.expiresAt).toLocaleTimeString(window.__gscLang === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    const count = L(`共 ${full.length.toLocaleString()} 个字符`, `${full.length.toLocaleString()} characters`);
    const row = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    return `<div class="apr-card" data-id="${id}"><dl class="facts">` +
      (many ? row(L('原因', 'Reason'), esc(approvalReasonLabel(item.reason))) : '') +
      row(L('工具', 'Tool'), `<span class="mono">${esc(item.tool)}</span>`) +
      (workspaceRoot ? row(L('工作区', 'Folder'), `<span class="mono">${esc(workspaceRoot)}</span>`) : '') +
      (until ? row(L('有效期', 'Valid'), L(until + ' 前', 'until ' + until)) : '') + '</dl>' +
      // 完整命令，不截断；标出来的只是提示
      `<div class="term apr-sum${st.full ? ' full' : ''}" tabindex="0" role="group" aria-label="${L('完整命令', 'Full command')}">${GscUI.markCommand(full)}<i class="apr-end"></i></div>` +
      (full.length > 600 ? `<button class="tb quiet apr-expand" type="button">${st.full ? L('收起', 'Collapse') : L('展开完整命令', 'Show full command')}</button>` : '') +
      (item.requireConfirm ? `<label class="apr-confirm"><input type="checkbox" class="apr-ok"${st.ok ? ' checked' : ''}${st.read && !busy ? '' : ' disabled'}><span>${L('我已看完整条命令', 'I have read the whole command')}<small>${count}${st.read ? '' : L('，滚动到结尾才能勾选', '; scroll to the end to tick this')}</small></span></label>` : '') +
      `<div class="apr-btns"><button class="sec apr-allow" type="button"${busy || (item.requireConfirm && !st.ok) ? ' disabled' : ''}>${busy ? L('处理中…', 'Working…') : L('允许执行', 'Allow')}</button><button class="pri apr-deny" type="button"${busy ? ' disabled' : ''}>${L('拒绝', 'Deny')}</button></div></div>`;
  }

  // 确认单打开时，后面的界面不能点也不能用 Tab 进入
  function setBehindInert(on) {
    for (const el of document.body.children) if (el !== aprBanner && el !== topMsgEl && el.tagName !== 'SCRIPT') el.inert = on;
  }

  function renderApprovals() {
    if (!aprBanner) return;
    const n = approvalsCache.length;
    aprBanner.classList.toggle('on', n > 0);
    aprBanner.classList.toggle('min', n > 0 && aprMin);
    setBehindInert(n > 0 && !aprMin);
    if (!n) { aprBanner.textContent = ''; aprHtml = ''; return; }
    const allCmd = approvalsCache.every((x) => x.tool === 'run_cmd');
    const title = n > 1 ? L(`${n} 个操作需要你确认`, `${n} actions need your approval`)
      : allCmd ? L('这条命令需要你确认', 'This command needs your approval') : L('这个操作需要你确认', 'This action needs your approval');
    const html = aprMin
      ? `<button class="apr-bar" type="button">${GscUI.icon('shield')}<span class="cut">${title}</span><b>${L('查看', 'Review')}</b></button>`
      : `<div class="sheet" role="dialog" aria-modal="true" aria-label="${title}" tabindex="-1"><div class="sheet-h"><div><h3>${title}</h3><p>${n > 1 ? L('逐个看过再决定', 'Review each one before deciding') : esc(approvalReasonLabel(approvalsCache[0].reason))}</p></div>${APR_ART}</div>` +
        `<div class="sheet-b">${approvalsCache.map((x) => approvalCard(x, n > 1)).join('')}<button class="apr-later" type="button">${L('先收起，稍后再决定', 'Hide for now')}</button></div></div>`;
    if (html === aprHtml) return;
    // 重画时保住滚动位置和焦点
    const pos = [...aprBanner.querySelectorAll('.sheet-b, .apr-sum')].map((el) => [el.closest('.apr-card')?.dataset.id || '', el.scrollTop]);
    const held = aprBanner.contains(document.activeElement) ? [document.activeElement.closest('.apr-card')?.dataset.id || '', document.activeElement.classList[document.activeElement.classList.length - 1]] : null;
    aprHtml = html;
    aprBanner.innerHTML = html;
    for (const el of aprBanner.querySelectorAll('.sheet-b, .apr-sum')) {
      const p = pos.find(([id]) => id === (el.closest('.apr-card')?.dataset.id || ''));
      if (p) el.scrollTop = p[1];
    }
    if (held?.[1]) (held[0] ? aprBanner.querySelector(`[data-id="${CSS.escape(held[0])}"] .${CSS.escape(held[1])}`) : aprBanner.querySelector('.' + CSS.escape(held[1])))?.focus({ preventScroll: true });
    // 命令结尾真正出现在屏幕上，才算看完
    aprEndWatcher?.disconnect();
    aprEndWatcher = new IntersectionObserver((entries) => {
      let changed = false;
      for (const en of entries) {
        const id = en.isIntersecting && en.target.closest('.apr-card')?.dataset.id;
        if (!id || aprState.get(id)?.read) continue;
        aprState.set(id, { ...aprState.get(id), read: true });
        changed = true;
      }
      if (changed) renderApprovals();
    });
    for (const el of aprBanner.querySelectorAll('.apr-end')) aprEndWatcher.observe(el);
  }

  aprBanner?.addEventListener('click', (e) => {
    if (e.target.closest('.apr-bar')) { aprMin = false; renderApprovals(); aprBanner.querySelector('.sheet')?.focus(); return; }
    if (e.target.closest('.apr-later')) { aprMin = true; renderApprovals(); return; }
    const id = e.target.closest('.apr-card')?.dataset.id;
    if (!id) return;
    if (e.target.closest('.apr-expand')) { aprState.set(id, { ...aprState.get(id), full: !aprState.get(id)?.full }); renderApprovals(); }
    if (e.target.closest('.apr-allow')) decideApproval(id, 'allow', !!aprState.get(id)?.ok);
    if (e.target.closest('.apr-deny')) decideApproval(id, 'deny');
  });
  aprBanner?.addEventListener('change', (e) => {
    const id = e.target.classList.contains('apr-ok') && e.target.closest('.apr-card')?.dataset.id;
    if (id) { aprState.set(id, { ...aprState.get(id), ok: e.target.checked }); renderApprovals(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || aprMin || !approvalsCache.length) return;
    e.preventDefault();
    e.stopPropagation();
    aprMin = true;
    renderApprovals();
  }, true);

  async function decideApproval(id, decision, confirmReviewed = false) {
    if (approvalBusyIds.has(id)) return;
    approvalBusyIds.add(id);
    renderApprovals();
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
      const known = new Set(approvalsCache.map((x) => x.id));
      approvalsCache = d.items || [];
      const fresh = approvalsCache.some((x) => !known.has(x.id));
      if (fresh) aprMin = false;
      for (const id of aprState.keys()) if (!approvalsCache.some((x) => x.id === id)) aprState.delete(id);
      aprBanner?.classList.toggle('fresh', fresh && !known.size);
      renderApprovals();
      if (fresh) aprBanner?.querySelector('.sheet')?.focus({ preventScroll: true });
      // 过期的单子到点自动撤下
      clearTimeout(aprTimer);
      const next = Math.min(...approvalsCache.map((x) => new Date(x.expiresAt).getTime()).filter(Number.isFinite));
      if (Number.isFinite(next)) aprTimer = setTimeout(loadApprovals, Math.max(1000, next - Date.now() + 1000));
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
            else out.push({ src: item.src, width: item.w, height: item.h });
          }
          return out.length ? { ok: true, images: out } : { ok: false, error: '无法读取图片像素（可能跨域受限）' };
        },
      });
      const pageRes = res?.[0]?.result || { ok: false, error: '抓取脚本无返回' };
      if (!pageRes.ok) return pageRes;
      if (!Array.isArray(pageRes.images)) return pageRes;
      const images = [];
      for (const item of pageRes.images) {
        if (item.base64) {
          images.push(item);
          continue;
        }
        if (!item.src) continue;
        try {
          // Cross-origin Gemini images (lh3.google.com / lh3.googleusercontent.com)
          // block MAIN-world fetch and taint a page canvas. Extension pages can
          // fetch them with the manifest host permissions, so do that fallback
          // outside the page's CORS context.
          const r = await fetch(item.src, { credentials: 'include' });
          if (!r.ok) continue;
          const blob = await r.blob();
          const dataUrl = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result || ''));
            fr.onerror = reject;
            fr.readAsDataURL(blob);
          });
          const base64 = dataUrl.split(',')[1] || '';
          if (base64) images.push({ base64, mime: blob.type || 'image/png', width: item.width, height: item.height });
        } catch {}
      }
      return images.length ? { ok: true, images } : { ok: false, error: '无法读取图片像素（可能跨域受限）' };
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

  const urlAction = () => ({ icon: 'quote', label: L('插入网址', 'Insert URL'), title: L('把当前网址插入输入框', 'Insert the current URL into the composer'), run: () => insertPathToChat(activeWebUrl) });
  function setWebHead() {
    window.__gscSetViewHead?.({ name: '', kind: 'web', title: L('本地网站预览', 'Local website preview'), meta: activeWebUrl, web: true });
  }
  function refreshWebPreviewLabels() {
    if (typeof viewEl === 'undefined' || !viewEl || !viewEl.classList.contains('on')) return;
    if (viewEl.classList.contains('web')) {
      setWebHead();
      paintAction(viewSendBtn, urlAction());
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
    viewBody.className = '';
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
    previewSeq++;
    currentFile = null;
    currentPreviewItem = null;
    activeWebUrl = u;
    setWebHead();
    viewEl.classList.add('on');
    if (webBar) webBar.style.display = 'flex';
    if (webModeBtn) webModeBtn.style.display = 'none';
    paintAction(viewSendBtn, urlAction());
    paintAction(viewSendBtn2, null);
    renderWebIframe(u);
  }

  async function openHtmlPreview(it) {
    activeHtmlItem = it;
    if (!String(it.path || '').includes('/') && !window.__gscRootPreviewWarned) {
      window.__gscRootPreviewWarned = true;
      msg(L('提示：根目录 HTML 预览可读取整个工作区文件（已限制外发）；仅预览可信页面。', 'Note: a root-level HTML preview can read files across the workspace (external sending is blocked); even so, only preview trusted pages.'));
    }
    htmlShowingSource = false;
    const seq = previewSeq;
    const encPath = it.path.split('/').map(encodeURIComponent).join('/');
    let prevUrl;
    try {
      const ticket = await fetchSidecarTicket(it.path);
      if (seq !== previewSeq) return; // 等票据时已经切到别的文件了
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

  
  // 10. 最近工作区、列表一键直传、Esc 快捷返回
  let wsHistory = [];
  function renderWsHistory(list) {
    wsHistory = list || wsHistory;
    const box = document.getElementById('wsRecent');
    if (!box) return;
    const cap = document.querySelector('#wsbar .cap');
    if (cap) cap.hidden = !wsHistory.length;
    box.innerHTML = wsHistory.map((p) => {
      const on = p === workspaceRoot;
      return `<button type="button" data-ws="${esc(p)}" title="${esc(p)}"${on ? ' class="on" aria-current="true"' : ''}><span class="ic">${GscUI.icon(on ? 'ok' : 'folder')}</span><span class="cut"><b class="cut">${esc(p.split(/[\\/]/).filter(Boolean).pop() || p)}</b><small class="mono cut">${esc(p)}</small></span></button>`;
    }).join('');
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
    if (e.key === 'Escape' && !e.defaultPrevented) {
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
    onSseEvent: (type, data) => {
      if (type === 'ext-rpc') {
        handleExtRpc(data);
      } else if (type === 'checkpoint') {
        loadCheckpoints();
      } else if (type === 'approval') {
        loadApprovals();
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
      }
    },
  };

  // 平时由 setBridge('up') 统一读取；如果在这个脚本载入之前就已经连上，这里补读
  if (bridge === 'up') { loadCheckpoints(); loadApprovals(); }
})();
