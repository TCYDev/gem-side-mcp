// 侧栏：文件浏览 + 预览 + 资源管理器定位 + 额度（每分钟拉数据、每 10 秒更新倒计时）
let API = 'http://127.0.0.1:8769/api';
let PREVIEW_PORT = 0;
let TOKEN = '';

const authHeaders = (extra) => Object.assign({ 'x-gsc-token': TOKEN, 'x-gsc-lang': window.__gscLang === 'en' ? 'en' : 'zh' }, extra || {});
function previewBaseUrl() {
  const base = API.replace(/\/api\/?$/, '');
  try {
    const u = new URL(base);
    const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    return u.protocol + '//' + u.hostname + ':' + (PREVIEW_PORT || (port + 1));
  } catch (e) { return base; }
}
async function fetchSidecarTicket(previewPath) {
  const q = previewPath ? ('?preview=' + encodeURIComponent(previewPath)) : '';
  const r = await fetch(`${API}/ticket${q}`, { headers: { 'x-gsc-token': TOKEN } });
  if (!r.ok) throw new Error('ticket HTTP ' + r.status);
  return (await r.json()).ticket;
}

const quotaEl = document.getElementById('quota');
const filesEl = document.getElementById('files');
const qtimeEl = document.getElementById('qtime');
const msgEl = document.getElementById('msg');

let cwd = '.';
let lastQuota = null;

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const L = (zh, en) => (window.__gscLang === 'en' ? en : zh);
let lastRawMsg = '';
let msgKind = 'info';
let msgTimer = null;

// 状态提示浮在底部：普通/成功几秒后淡出，处理中最多停 15 秒，警告和错误留到手动关闭或被下一条替换。
const MSG_LIFETIME = { info: 3500, ok: 3500, busy: 15000, warn: 0, err: 0 };
function hideMsg() {
  clearTimeout(msgTimer);
  if (msgEl) msgEl.classList.add('hide');
}
function armMsgTimer(ms) {
  clearTimeout(msgTimer);
  if (ms > 0) msgTimer = setTimeout(hideMsg, ms);
}
const msg = (t, kind, lifetimeMs) => {
  if (!msgEl) return;
  lastRawMsg = String(t ?? '');
  const text = window.__gscLang === 'en' ? translateMsgToEn(lastRawMsg) : lastRawMsg;
  let span = msgEl.querySelector('.msg-txt');
  if (!span) { span = document.createElement('span'); span.className = 'msg-txt'; msgEl.prepend(span); }
  span.textContent = text;
  msgEl.title = text;
  let k = ['busy', 'ok', 'warn', 'err', 'info'].includes(kind) ? kind : '';
  if (!k) {
    if (/正在|上传|处理中|加载中|扫描|提取|%|loading|uploading|packing|extracting|switching|scanning/i.test(text)) k = 'busy';
    else if (/失败|错误|出错|拒绝|不可用|未找到|fail|error|denied|not found/i.test(text)) k = 'err';
    else if (/⚠|等待|注意|请先|已有|approval|warn/i.test(text)) k = 'warn';
    else if (/已|完成|成功|就绪|ready|copied|saved|done|opened|items|inserted|revealed|switched|approved|sent|back/i.test(text)) k = 'ok';
    else k = 'info';
  }
  msgKind = k;
  msgEl.classList.remove('is-busy', 'is-ok', 'is-warn', 'is-err', 'is-info', 'hide');
  msgEl.classList.add('is-' + k);
  if (!text.trim() || /^(就绪|Ready)$/.test(text.trim())) { hideMsg(); return; }
  armMsgTimer(typeof lifetimeMs === 'number' ? lifetimeMs : MSG_LIFETIME[k]);
};
if (msgEl) {
  msgEl.querySelector('.toast-x')?.addEventListener('click', hideMsg);
  msgEl.addEventListener('mouseenter', () => clearTimeout(msgTimer));
  msgEl.addEventListener('mouseleave', () => {
    if (!msgEl.classList.contains('hide') && MSG_LIFETIME[msgKind]) armMsgTimer(1800);
  });
}

async function apiGet(path, params = {}) {
  const qs = new URLSearchParams({ ...params });
  const q = qs.toString();
  const r = await fetch(`${API}${path}${q ? '?' + q : ''}`, { headers: authHeaders() });
  if (!r.ok) {
    let detail = '';
    try {
      const j = await r.json();
      detail = (j && (j.error || j.message)) || '';
    } catch {}
    const err = new Error(detail || ('HTTP ' + r.status));
    err.status = r.status;
    throw err;
  }
  return r.json();
}

async function apiBinary(path) {
  const r = await fetch(`${API}/raw?path=${encodeURIComponent(path)}`, { headers: authHeaders() });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return { blob: await r.blob(), type: r.headers.get('content-type') || 'application/octet-stream' };
}

async function reveal(p) {
  try { await apiGet('/reveal', { path: p }); msg('已在资源管理器定位：' + p); }
  catch (e) { msg('定位失败：' + e.message); }
}
async function openLocal(p) {
  try { await apiGet('/open', { path: p }); msg('已用默认程序打开：' + p); }
  catch (e) { msg('打开失败：' + e.message); }
}

// ---------- 额度 ----------
async function fetchQuota() {
  const res = await chrome.runtime.sendMessage({ type: 'gsc-quota-relay' });
  if (!res || !res.ok) throw new Error((res && res.error) || L('额度读取失败', 'Quota read failed'));
  return res.pools || { five: null, weekly: null };
}

function formatRemain(ms) {
  if (ms <= 0) return L('已重置', 'Reset');
  const totalMin = Math.floor(ms / 60000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return L(`${d} 天 ${h} 小时`, `${d}d ${h}h`);
  if (h > 0) return L(`${h} 小时 ${m} 分`, `${h}h ${m}m`);
  return L(`${m} 分`, `${m}m`);
}

function quotaCard(title, pool) {
  if (!pool) return '<span class="qitem"><b>' + title + '</b><span class="muted">' + L('未读取到', 'N/A') + '</span></span>';
  const pct = Math.round(pool.pct * 1000) / 10;
  const cls = pct >= 80 ? 'crit' : pct >= 50 ? 'warn' : '';
  const at = pool.at ? new Date(pool.at) : null;
  const remain = at ? formatRemain(at.getTime() - Date.now()) : L('未知', 'Unknown');
  const reset = at ? at.toLocaleString(window.__gscLang === 'en' ? 'en-US' : 'zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : L('未知', 'Unknown');
  const tip = L('剩 ', 'Left ') + remain + ' · ' + L('重置 ', 'Resets ') + reset;
  return '<span class="qitem" title="' + esc(tip) + '">' +
    '<b>' + title + '</b>' +
    '<span class="bar ' + cls + '"><i style="width:' + Math.min(100, pct) + '%"></i></span>' +
    '<span class="q-pct">' + pct + '%</span>' +
    '<span class="q-left">' + esc(L('剩 ' + remain, remain + ' left')) + '</span>' +
    '</span>';
}

async function renderQuota() {
  try {
    lastQuota = await fetchQuota();
    drawQuota();
    qtimeEl.textContent = L('更新 ', 'Upd ') + new Date().toLocaleTimeString(window.__gscLang === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  } catch (e) {
    if (lastQuota) {
      if (qtimeEl) qtimeEl.textContent = L('额度读取受限，稍后重试', 'Quota read is limited; retry later');
    } else if (quotaLeft) {
      const quotaErr = window.__gscLang === 'en' && typeof translateMsgToEn === 'function' ? translateMsgToEn(e.message) : e.message;
      quotaLeft.innerHTML = '<div class="err">' + L('额度读取失败：', 'Quota read failed: ') + esc(quotaErr) + '</div>';
      if (qtimeEl) qtimeEl.textContent = '';
    }
  }
}

function quotaEta() {
  if (!lastQuota || !lastQuota.five) return null;
  const rate = quotaRate();
  if (!rate || rate <= 0.005) return null;
  const remain = 100 - lastQuota.five.pct;
  if (remain <= 0) return null;
  const hours = (remain / 100) / rate;
  if (hours > 24) return null;
  return formatRemain(hours * 3600 * 1000);
}

function drawQuota() {
  if (!lastQuota) return;
  const isEnQ = window.__gscLang === 'en'; if (quotaLeft) quotaLeft.innerHTML = quotaCard(isEnQ ? '5-Hour' : '5 小时', lastQuota.five) + quotaCard(isEnQ ? 'Weekly' : '每周', lastQuota.weekly);
  trackQuota(lastQuota.five ? lastQuota.five.pct : null);
  const eta = quotaEta();
  if (eta && quotaLeft) {
    const d = document.createElement('div');
    d.className = 'qeta';
    d.textContent = isEnQ ? ('~' + eta.trim() + ' left on 5h quota at current pace') : ('按当前速度约 ' + eta + '后用尽 5h 额度');
    quotaLeft.appendChild(d);
  }
}

// ---------- 文件 ----------
let renderFilesSeq = 0;
async function renderFiles() {
  const seq = ++renderFilesSeq;
  let data;
  try { data = await apiGet('/files', { path: cwd }); }
  catch (e) {
    if (seq !== renderFilesSeq) return;
    filesEl.textContent = '';
    const d = document.createElement('div');
    d.className = 'err';
    d.textContent = L('读取目录失败：', 'Failed to load folder: ') + e.message;
    filesEl.appendChild(d);
    return;
  }
  if (seq !== renderFilesSeq) return;
  filesEl.textContent = '';
  const crumb = document.createElement('div');
  crumb.className = 'crumb-row';
  const parts = cwd === '.' ? [] : cwd.split('/');
  crumb.innerHTML = `<span class="crumb-path"><span class="crumb" data-p=".">${L('工作区', 'Workspace')}</span>` +
    parts.map((p, i) => ` / <span class="crumb" data-p="${esc(parts.slice(0, i + 1).join('/'))}">${esc(p)}</span>`).join('') +
    `</span><button id="btnOpenDir" class="open-dir" type="button" title="${L('在资源管理器中打开当前目录', 'Open this folder in the file manager')}">` +
    '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>' +
    `<span>${L('打开目录', 'Open folder')}</span></button>`;
  crumb.addEventListener('click', (e) => {
    if (e.target.closest('.open-dir')) { openLocal(cwd || '.'); return; }
    const t = e.target.closest('.crumb');
    if (t) { cwd = t.dataset.p; renderFiles(); }
  });
  filesEl.appendChild(crumb);

  let filterInput = null;
  if (data.items.length >= 6) {
    filterInput = document.createElement('input');
    filterInput.className = 'file-filter';
    filterInput.placeholder = L(`筛选当前目录（共 ${data.items.length} 项）…`, `Filter folder (${data.items.length} items)…`);
    filesEl.appendChild(filterInput);
  }
  const rowsList = [];
  for (const it of data.items) {
    const row = document.createElement('div');
    row.className = 'row';
    const svgIcon = (k) => {
      if (k === 'dir') return '<svg class="ico" viewBox="0 0 24 24"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
      if (k === 'image') return '<svg class="ico" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';
      if (k === 'video') return '<svg class="ico" viewBox="0 0 24 24"><rect x="2" y="4" width="20" height="16" rx="2"/><polygon points="10 9 15 12 10 15 10 9"/></svg>';
      if (k === 'pdf' || k === 'office' || k === 'text') return '<svg class="ico" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
      return '<svg class="ico" viewBox="0 0 24 24"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg>';
    };
    const sendSvg = '<svg class="ico" viewBox="0 0 24 24"><line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/></svg>';
    const citeSvg = '<svg class="ico" viewBox="0 0 24 24"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>';
    const canDirectSend = ['image', 'pdf', 'video', 'audio'].includes(it.kind);
    const sendHtml = canDirectSend ? `<button class="row-send" title="${L('一键发送到对话', 'Send to chat')}">${sendSvg}</button>` : '';
    const citeHtml = `<button class="row-cite" title="${L('插入相对路径到输入框', 'Insert relative path into the composer')}">${citeSvg}</button>`;
    row.innerHTML = `<span class="row-ico ${it.kind === 'dir' ? 'dir' : ''}">${svgIcon(it.kind)}</span><span class="name">${esc(it.name)}</span>${sendHtml}${citeHtml}<span class="kind">${it.kind === 'dir' ? '' : Math.round(it.size / 1024) + ' KB'}</span>`;
    row.title = it.path;
    const sendBtn = row.querySelector('.row-send');
    if (sendBtn) {
      sendBtn.onclick = (e) => {
        e.stopPropagation();
        window.__gscEnh?.quickSendFile?.(it);
      };
    }
    rowsList.push({ el: row, name: (it.name || '').toLowerCase() });
    const citeBtn = row.querySelector('.row-cite');
    if (citeBtn) citeBtn.addEventListener('click', (e) => { e.stopPropagation(); window.__gscEnh?.insertPathToChat(it.path); });
    row.addEventListener('click', () => {
      if (it.kind === 'dir') { cwd = it.path; renderFiles(); }
      else preview(it);
    });
    filesEl.appendChild(row);
  }
  if (filterInput) {
    filterInput.oninput = () => {
      const q = filterInput.value.trim().toLowerCase();
      for (const r of rowsList) r.el.style.display = (!q || r.name.includes(q)) ? '' : 'none';
    };
  }
  window.__gscEnh?.reportFocus(cwd, currentFile, null);
}

// ---------- 整栏预览 ----------
const viewEl = document.getElementById('view');
const viewBody = document.getElementById('viewbody');
const viewTitle = document.getElementById('viewtitle');
let currentFile = null;

function closeView() {
  viewEl.classList.remove('on');
  window.__gscEnh?.hideWebBar?.();
  viewBody.textContent = '';
  currentFile = null;
  window.__gscEnh?.reportFocus(cwd, null, null);
  if (msgEl) msg('已返回文件列表');
}

document.getElementById('viewback').onclick = closeView;
document.getElementById('viewreveal').onclick = () => { if (currentFile) reveal(currentFile); };
document.getElementById('viewopen').onclick = () => { if (currentFile) openLocal(currentFile); };

async function preview(it) {
  currentFile = it.path;
  window.__gscEnh?.reportFocus(cwd, it.path, it.kind || null);
  window.__gscEnh?.updatePreviewActions?.(it);
  viewTitle.textContent = it.name || it.path;
  viewBody.textContent = '';
  viewEl.classList.add('on');
  msg(it.path);

  if (it.kind === 'image') {
    try {
      const { blob } = await apiBinary(it.path);
      const img = document.createElement('img');
      img.src = URL.createObjectURL(blob);
      viewBody.appendChild(img);
    } catch (e) { showFallback(e.message); }
  } else if (it.kind === 'text' && /\.html?$/i.test(it.path) && window.__gscEnh?.openHtmlPreview) {
    await window.__gscEnh.openHtmlPreview(it);
  } else if (it.kind === 'text') {
    if (it.size > 5 * 1024 * 1024) {
      showFallback(L(`文本 ${(it.size / 1048576).toFixed(1)}MB 过大，请用「打开」`, `Text file (${(it.size / 1048576).toFixed(1)}MB) is too large; use Open`));
    } else {
      try {
        const { blob } = await apiBinary(it.path);
        const pre = document.createElement('pre');
        pre.textContent = (await blob.text()).slice(0, 20000);
        viewBody.appendChild(pre);
      } catch (e) { showFallback(e.message); }
    }
  } else if (it.kind === 'pdf') {
    try {
      const { blob } = await apiBinary(it.path);
      const frame = document.createElement('iframe');
      frame.src = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
      viewBody.appendChild(frame);
    } catch (e) { showFallback(e.message); }
  } else if (it.kind === 'video') {
    if (it.size > 200 * 1024 * 1024) {
      showFallback(L(`视频 ${(it.size / 1048576).toFixed(0)}MB 超过内嵌上限，请用「打开」`, `Video (${(it.size / 1048576).toFixed(0)}MB) exceeds the inline preview limit; use Open`));
    } else {
      try {
        const { blob, type } = await apiBinary(it.path);
        const v = document.createElement('video');
        v.controls = true;
        v.autoplay = false;
        v.src = URL.createObjectURL(new Blob([blob], { type }));
        viewBody.appendChild(v);
      } catch (e) { showFallback(e.message); }
    }
  } else {
    showFallback(L('该类型不支持内嵌预览，请用「定位」或「打开」', 'This file type has no inline preview; use Reveal or Open'));
  }
}

function showFallback(text) {
  const d = document.createElement('div');
  d.className = 'fallback';
  d.textContent = window.__gscLang === 'en' && typeof translateMsgToEn === 'function' ? translateMsgToEn(text) : text;
  viewBody.appendChild(d);
}

async function showPath(pathStr) {
  try {
    const info = await apiGet('/stat', { path: pathStr, cwd });
    if (info.kind === 'dir') {
      cwd = info.rel;
      renderFiles();
      msg('目录：' + info.rel);
      return;
    }
    const idx = info.rel.lastIndexOf('/');
    cwd = idx > 0 ? info.rel.slice(0, idx) : '.';
    await renderFiles();
    preview({ path: info.rel, name: info.name, kind: info.kind, size: info.size, ext: info.ext });
    msg('预览：' + info.rel);
  } catch (e) {
    const detail = e && e.message && !/^HTTP \d+$/.test(e.message) ? ('（' + e.message + '）') : '';
    msg('未找到：' + pathStr + detail);
  }
}

chrome.runtime.onMessage.addListener((m) => {
  if (m && m.type === 'gsc-show-path') showPath(m.path);
});

const permButtons = [...document.querySelectorAll('#permbar .pm')];

function markPermission(mode) {
  permButtons.forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
}

async function loadPermission() {
  try {
    const j = await apiGet('/permission');
    if (Number(j.preview_port)) PREVIEW_PORT = Number(j.preview_port);
    markPermission(j.mode);
  } catch (e) {}
}

// ---------- 设置变更确认 ----------
// The bridge does not apply a looser permission / command policy / approval
// gate directly: it answers 202 with a pending request. Requests this panel
// started (identified by a random nonce) are confirmed right after the user's
// own dialog; any other request is shown to the user separately.
const ownSettingNonces = new Set();
function newSettingNonce() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  const n = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
  ownSettingNonces.add(n);
  setTimeout(() => ownSettingNonces.delete(n), 180000);
  return n;
}
async function postSetting(endpoint, body) {
  const nonce = newSettingNonce();
  const r = await fetch(API + endpoint, {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify(Object.assign({}, body, { nonce })),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || 'HTTP ' + r.status);
  if (r.status !== 202 || !j.pending || !j.id) return j;
  const c = await fetch(API + '/settings/confirm', {
    method: 'POST',
    headers: authHeaders({ 'content-type': 'application/json' }),
    body: JSON.stringify({ id: j.id, decision: 'approve' }),
  });
  const cj = await c.json().catch(() => ({}));
  if (!c.ok || !cj.ok || !cj.applied) throw new Error(cj.error || ('confirm HTTP ' + c.status));
  return cj;
}
window.__gscPostSetting = postSetting;

const SETTING_KIND_LABEL = { permission: ['权限', 'permission'], 'command-policy': ['命令策略', 'command policy'], 'approval-gate': ['高危审批门', 'high-risk approval gate'] };
function settingValueLabel(kind, v) {
  if (kind === 'permission') return ({ read: L('只读', 'Read-only'), write: L('工作区可写', 'Workspace write'), full: L('完全', 'Full') })[v] || String(v);
  if (kind === 'command-policy') return ({ auto: L('自动（仅高危）', 'Auto (high-risk only)'), every: L('逐条确认', 'Confirm every command'), full: L('完全（不审批）', 'Full (no approval)') })[v] || String(v);
  if (kind === 'approval-gate') return v ? L('开启', 'on') : L('关闭', 'off');
  return String(v);
}
const seenForeignSettings = new Set();
async function onForeignSettingRequest(rec) {
  if (!rec || !rec.id || ownSettingNonces.has(rec.nonce) || seenForeignSettings.has(rec.id)) return;
  seenForeignSettings.add(rec.id);
  // Give the panel that started it a moment to confirm its own request.
  await new Promise((r) => setTimeout(r, 1500));
  try {
    const pj = await apiGet('/settings/pending');
    if (!(pj.items || []).some((x) => x.id === rec.id)) return;
  } catch (e) { return; }
  const kl = SETTING_KIND_LABEL[rec.kind] || [rec.kind, rec.kind];
  const ok = confirm(L(
    '有一个不是在这个侧栏里发起的请求，要把' + kl[0] + '从「' + settingValueLabel(rec.kind, rec.from) + '」改为「' + settingValueLabel(rec.kind, rec.to) + '」。\n\n只有持有侧栏 token 的程序才能发出这个请求。如果不是你本人在另一个侧栏窗口里操作，请点「取消」拒绝，并检查本机是否有程序读取了 token。\n\n批准这个改动？',
    'A request that did not come from this side panel wants to change the ' + kl[1] + ' from "' + settingValueLabel(rec.kind, rec.from) + '" to "' + settingValueLabel(rec.kind, rec.to) + '".\n\nOnly a program holding the side panel token can send it. If you did not make this change in another side panel window, click Cancel and check whether something on this machine read the token.\n\nApprove this change?'));
  try {
    const r = await fetch(API + '/settings/confirm', {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ id: rec.id, decision: ok ? 'approve' : 'deny' }),
    });
    const j = await r.json().catch(() => ({}));
    msg(j.ok ? (ok ? L('已批准外部设置请求', 'External settings request approved') : L('已拒绝外部设置请求', 'External settings request denied')) : L('设置请求已失效', 'Settings request expired'));
  } catch (e) {}
  loadPermission();
  window.__gscReloadCommandPolicy?.();
}

async function setPermission(mode) {
  if (mode !== 'read') {
    const ok = confirm(mode === 'full'
      ? L('注意：「完全」下，文件工具和 run_cmd 还能访问工作区外的路径。run_cmd 以你的系统用户身份运行，等于把你的账户交给模型。桥会阻止命令读取密钥目录、改写桥和扩展的代码，但这不是沙箱：命令仍可能接管你的账户，进而接管桥本身。确定继续？', 'Warning: in Full mode file tools and run_cmd can also reach paths outside the workspace. run_cmd runs as your OS user, which hands your account to the model. The bridge stops commands from reading its key directory and from modifying the bridge and extension code, but this is not a sandbox: a command can still take over your account and through it the bridge. Continue?')
      : L('注意：「工作区可写」下，文件工具仍限于工作区；但 run_cmd 以你的系统用户身份运行，可以执行任意命令、联网、改写你账户能写的任何文件，包括开机启动项、计划任务和其他程序。桥会阻止命令读取密钥目录、改写桥和扩展的代码，但这不是沙箱：写权限下的命令仍可能接管你的账户，进而接管桥本身。建议同时把命令策略设为「逐条确认」。确定继续？', 'Warning: in Workspace Write mode file tools stay inside the workspace, but run_cmd runs as your OS user: it can run any command, use the network and change any file your account can write, including startup items, scheduled tasks and other programs. The bridge stops commands from reading its key directory and from modifying the bridge and extension code, but this is not a sandbox: a command with write permission can still take over your account and through it the bridge. Consider setting the command policy to "Confirm every command". Continue?'));
    if (!ok) return;
  }
  try {
    const j = await postSetting('/permission', { mode });
    markPermission(j.mode);
    msg('权限已切换为「' + j.label + '」');
  } catch (e) {
    msg('切换失败：' + e.message);
  }
}

permButtons.forEach((b) => { b.onclick = () => setPermission(b.dataset.mode); });
loadPermission();

// 第 4 批 auto-wake 总开关
const autoWakeBtn = document.getElementById('autoWakeBtn');
let autoWakeOn = true;
function renderAutoWake() {
  if (!autoWakeBtn) return;
  autoWakeBtn.classList.toggle('on', autoWakeOn);
  autoWakeBtn.classList.toggle('off', !autoWakeOn);
  autoWakeBtn.title = autoWakeOn
    ? L('自动唤醒已开启（点击暂停目标提醒与后台任务完成唤醒）', 'Auto-wake enabled (click to pause goal/background-job wakes)')
    : L('自动唤醒已暂停（点击恢复）', 'Auto-wake paused (click to resume)');
}
async function loadAutoWake() {
  try { const jj = await apiGet('/auto-wake'); autoWakeOn = jj.enabled !== false; renderAutoWake(); } catch (e) {}
}
window.__gscSyncAutoWake = (enabled) => { autoWakeOn = !!enabled; renderAutoWake(); };
if (autoWakeBtn) {
  autoWakeBtn.onclick = async () => {
    try {
      const r = await fetch(API + '/auto-wake', { method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ enabled: !autoWakeOn }) });
      const jj = await r.json();
      if (!r.ok || !jj.ok) throw new Error(jj.error || 'HTTP ' + r.status);
      autoWakeOn = !!jj.enabled;
      renderAutoWake();
      msg(autoWakeOn ? L('已开启自动唤醒', 'Auto-wake enabled') : L('已暂停自动唤醒（目标提醒/后台完成不再自动发消息）', 'Auto-wake paused'));
    } catch (e) { msg(L('切换自动唤醒失败：', 'Auto-wake toggle failed: ') + (e.message || e)); }
  };
}
loadAutoWake();

// MCP 隧道控制（三态）：关闭 / 保持开启 / 随浏览器自动
const tunnelModeSel = document.getElementById('tunnelMode');
const tunnelRestartBtn = document.getElementById('tunnelRestart');
let tunnelState = { enabled: false, mode: 'off', active: false, running: false, managed: '', error: '', publicHealth: { state: 'disabled', error: '' } };
let tunnelKnown = false;
let tunnelBusy = false;
function tunnelModeOf() {
  if (tunnelState && ['off', 'keep', 'auto'].includes(tunnelState.mode)) return tunnelState.mode;
  return tunnelState && tunnelState.enabled ? 'auto' : 'off';
}
function tunnelModeLabel(mode) {
  if (mode === 'keep') return L('保持开启', 'Keep on');
  if (mode === 'auto') return L('随浏览器自动', 'Auto (browser session)');
  return L('关闭', 'Off');
}
function renderTunnel() {
  const mode = tunnelModeOf();
  if (tunnelModeSel) {
    if (tunnelModeSel.value !== mode) tunnelModeSel.value = mode;
    tunnelModeSel.disabled = tunnelBusy || !tunnelKnown;
    tunnelModeSel.title = L('MCP 隧道模式：关闭 / 保持开启 / 随浏览器自动', 'MCP tunnel mode: Off / Keep on / Auto (browser session)');
  }
  if (tunnelRestartBtn) {
    tunnelRestartBtn.disabled = tunnelBusy || !tunnelKnown || mode === 'off';
    tunnelRestartBtn.title = mode === 'off'
      ? L('先切换到“保持开启”或“随浏览器自动”再重启', 'Select Keep on or Auto before restarting')
      : L('重启由桥托管的 MCP 隧道', 'Restart the MCP tunnel managed by the bridge');
  }
  renderTunnelStatus();
}
function renderTunnelStatus() {
  const el = document.getElementById('tunnelStatus');
  if (!el) return;
  const mode = tunnelModeOf();
  const en = mode !== 'off';
  const run = !!tunnelState.running;
  const pub = tunnelState.publicHealth || {};
  const online = tunnelKnown && en && run && pub.state === 'ok';
  const offline = tunnelKnown && en && (!run || pub.state === 'unreachable');
  const pending = !tunnelKnown || (en && run && pub.state === 'pending');
  el.classList.toggle('on', online);
  el.classList.toggle('off', offline);
  el.classList.toggle('pending', pending);
  let text;
  let title;
  if (!tunnelKnown) {
    text = L('● 隧道 检测中', '● Tunnel Checking');
    title = L('正在检测 MCP 隧道状态…', 'Checking the MCP tunnel status…');
  } else if (!en) {
    text = L('● 隧道 关闭', '● Tunnel Off');
    title = L('MCP 隧道已关闭；状态灯不跟踪额外的隧道配置', 'MCP tunnel is off; this indicator does not track separate tunnel configuration');
  } else if (online) {
    text = L('● 隧道 在线', '● Tunnel Online');
    title = L('MCP 隧道公网可达', 'MCP tunnel is publicly reachable') + '（' + tunnelModeLabel(mode) + '）';
  } else if (offline) {
    text = L('● 隧道 离线', '● Tunnel Offline');
    const reason = !run
      ? (tunnelState.error || L('隧道进程未运行', 'tunnel process is not running'))
      : (pub.error || L('公网不可达', 'public endpoint is unreachable'));
    title = L('MCP 隧道不可用', 'MCP tunnel is unavailable') + '：' + reason;
  } else if (run && pub.state !== 'pending') {
    text = L('● 隧道 运行中', '● Tunnel Running');
    title = L('MCP 隧道进程运行中（尚未验证公网可达性）', 'MCP tunnel process is running (public reachability is not verified)');
  } else {
    text = L('● 隧道 检测中', '● Tunnel Checking');
    title = L('正在检测 MCP 隧道的公网可达性', 'Checking public reachability of the MCP tunnel');
  }
  el.textContent = text;
  el.title = title + L('（点击打开隧道设置）', ' (click for tunnel settings)');
  const cfgEl = document.getElementById('tunnelCfgStatus');
  if (cfgEl) {
    cfgEl.className = 'mcp-dot' + (online ? ' on' : offline ? ' off' : pending ? ' pending' : '');
    cfgEl.textContent = text;
    cfgEl.title = title;
  }
}
async function loadTunnelState() {
  if (!TOKEN) return;
  try {
    const r = await fetch(API + '/tunnel/state', { headers: authHeaders() });
    if (!r.ok) return;
    const jj = await r.json();
    tunnelState = { ...tunnelState, ...(jj || {}) };
    tunnelKnown = true;
    renderTunnel();
  } catch {}
}
async function activateTunnelSession() {
  try { await chrome.runtime.sendMessage({ type: 'gsc-tunnel-activate' }); } catch {}
}
async function setTunnelMode(next) {
  if (!['off', 'keep', 'auto'].includes(next) || tunnelBusy) return;
  const prev = tunnelModeOf();
  if (next === prev) return;
  tunnelBusy = true;
  renderTunnel();
  try {
    const r = await fetch(API + '/tunnel/config', {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ mode: next, enabled: next !== 'off' }),
    });
    const jj = await r.json().catch(() => ({}));
    if (!r.ok || !jj.ok) throw new Error(jj.error || ('HTTP ' + r.status));
    tunnelState = { ...tunnelState, ...jj };
    if (typeof tunnelState.mode !== 'string') tunnelState.mode = next;
    tunnelKnown = true;
    if (next !== 'off') await activateTunnelSession();
    setTimeout(loadTunnelState, 600);
    setTimeout(loadTunnelState, 1600);
    if (next === 'off') msg(L('MCP 隧道已关闭：桥已停止并移除它托管的 Tailscale Funnel', 'MCP tunnel off: the bridge stopped and removed its managed Tailscale Funnel'));
    else if (next === 'keep') msg(L('MCP 隧道已切换为保持开启：不随浏览器关闭而停止，直到切回关闭或桥退出', 'MCP tunnel set to Keep on: stays up after the browser closes until switched off or the bridge exits'));
    else msg(L('MCP 隧道已切换为随浏览器自动：侧栏打开后启动，Chrome 完全关闭后停止', 'MCP tunnel set to Auto: starts after the side panel opens and stops after Chrome fully closes'));
  } catch (e) {
    if (tunnelModeSel) tunnelModeSel.value = prev;
    msg(L('切换 MCP 隧道模式失败：', 'Failed to change the MCP tunnel mode: ') + (e.message || e));
  } finally {
    tunnelBusy = false;
    renderTunnel();
  }
}
async function restartTunnel() {
  const mode = tunnelModeOf();
  if (mode === 'off' || tunnelBusy) return;
  tunnelBusy = true;
  renderTunnel();
  try {
    if (mode === 'auto') await activateTunnelSession();
    const r = await fetch(API + '/tunnel/restart', {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: '{}',
    });
    const jj = await r.json().catch(() => ({}));
    if (!r.ok || !jj.ok) throw new Error(jj.error || ('HTTP ' + r.status));
    tunnelState = { ...tunnelState, ...jj };
    tunnelKnown = true;
    msg(L('已请求重启 MCP 隧道，正在重新发布公网入口…', 'Requested an MCP tunnel restart; republishing the public endpoint…'));
    setTimeout(loadTunnelState, 800);
  } catch (e) {
    msg(L('重启 MCP 隧道失败：', 'Failed to restart the MCP tunnel: ') + (e.message || e));
  } finally {
    tunnelBusy = false;
    renderTunnel();
  }
}
if (tunnelModeSel) tunnelModeSel.addEventListener('change', () => setTunnelMode(tunnelModeSel.value));
if (tunnelRestartBtn) tunnelRestartBtn.addEventListener('click', restartTunnel);
loadTunnelState();
setInterval(loadTunnelState, 15000);

const wsInput = document.getElementById('wsinput');
const wsBtn = document.getElementById('wsset');

async function loadWorkspace() {
  try {
    const r = await fetch(`${API}/workspace`, { headers: authHeaders() });
    const j = await r.json();
    wsInput.value = j.root || '';
    if (j.root) {
      const remember = () => window.__gscEnh?.rememberWorkspace?.(j.root);
      remember();
      setTimeout(remember, 800);
    }
  } catch (e) { msg('工作区读取失败：' + e.message); }
}

async function switchWorkspace() {
  const root = wsInput.value.trim();
  if (!root) return;
  msg('切换中…');
  try {
    const r = await fetch(`${API}/workspace`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ root }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || 'HTTP ' + r.status);
    wsInput.value = j.root;
    window.__gscEnh?.rememberWorkspace?.(j.root);
    cwd = '.';
    renderFiles();
    msg('工作区已切换到 ' + j.root);
  } catch (e) { msg('切换失败：' + e.message); }
}

wsBtn.onclick = switchWorkspace;
wsInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') switchWorkspace(); });

// ---------- 侧栏推送（SSE）：Gemini 调 show_in_panel 时直接显示 ----------
let evtSource = null;

async function connectPanelEvents() {
  try { if (evtSource) evtSource.close(); } catch (e) {}
  try {
    const ticket = await fetchSidecarTicket();
    evtSource = new EventSource(`${API}/events?ticket=${encodeURIComponent(ticket)}`);
    evtSource.addEventListener('panel', (e) => {
      try { handlePanelEvent(JSON.parse(e.data)); } catch (err) {}
      loadArtifacts();
    });
    evtSource.addEventListener('tool', (e) => {
      try {
        const it = JSON.parse(e.data);
        toolCache.unshift(it);
        if (toolCache.length > 120) toolCache.pop();
        if (lowerTab === 'tools') drawTools(); else updateLowerBadges();
        lastMcpCallAt = Date.now(); if (mcpAlertEl) mcpAlertEl.style.display = 'none';
      } catch (err) {}
    });
    evtSource.addEventListener('goal', (e) => {
      try {
        goalsCache = (JSON.parse(e.data).items) || [];
        if (lowerTab === 'goals') drawGoals(); else updateLowerBadges();
      } catch (err) {}
    });
    evtSource.addEventListener('run', () => loadRunning());
    evtSource.addEventListener('fs', (e) => {
      try {
        const it = JSON.parse(e.data);
        changeCache.unshift(it);
        if (changeCache.length > 120) changeCache.pop();
        if (lowerTab === 'changes') drawChanges();
      } catch (err) {}
    });
    evtSource.addEventListener('permission', (e) => {
      try { markPermission(JSON.parse(e.data).mode); } catch (err) {}
    });
    evtSource.addEventListener('auto-wake', (e) => {
      try { window.__gscSyncAutoWake?.(!!JSON.parse(e.data).enabled); } catch (err) {}
    });
    evtSource.addEventListener('tunnel', (e) => {
      try {
        tunnelState = { ...tunnelState, ...(JSON.parse(e.data) || {}) };
        tunnelKnown = true;
        renderTunnel();
      } catch (err) {}
    });
    evtSource.addEventListener('command-policy', () => {
      try { window.__gscReloadCommandPolicy?.(); } catch (err) {}
    });
    evtSource.addEventListener('settings-request', (e) => {
      try { onForeignSettingRequest(JSON.parse(e.data)); } catch (err) {}
    });
    evtSource.addEventListener('checkpoint', (e) => {
      try { window.__gscEnh?.onSseEvent('checkpoint', JSON.parse(e.data)); } catch (err) {}
    });
    evtSource.addEventListener('approval', (e) => {
      try { window.__gscEnh?.onSseEvent('approval', JSON.parse(e.data)); } catch (err) {}
    });
    evtSource.addEventListener('ext-rpc', (e) => {
      try { window.__gscEnh?.onSseEvent('ext-rpc', JSON.parse(e.data)); } catch (err) {}
    });
    evtSource.addEventListener('approval-config', (e) => {
      try { window.__gscEnh?.onSseEvent('approval-config', JSON.parse(e.data)); } catch (err) {}
    });
    evtSource.addEventListener('goal-remind', (e) => {
      try {
        const g = JSON.parse(e.data);
        msg('⏰ 目标提醒：' + g.title);
        loadGoals();
        window.__gscEnh?.onSseEvent('goal-remind', g);
      } catch (err) {}
    });
    evtSource.onopen = () => { window.__gscEnh?.setMcpStatus?.(true); };
    evtSource.onerror = () => {
      window.__gscEnh?.setMcpStatus?.(false);
      try { evtSource.close(); } catch (e) {}
      setTimeout(connectPanelEvents, 3000);
    };
  } catch (e) {
    setTimeout(connectPanelEvents, 5000);
  }
}

const pushbar = document.getElementById('pushbar');
let batchBuf = [];
let batchTimer = null;
let batchItems = [];
let activeIdx = 0;

function renderChips() {
  pushbar.textContent = '';
  if (!batchItems.length) { pushbar.style.display = 'none'; return; }
  pushbar.style.display = 'flex';
  batchItems.forEach((it, i) => {
    const chip = document.createElement('div');
    chip.className = 'chip' + (i === activeIdx ? ' active' : '');
    chip.title = it.path;

    const label = document.createElement('span');
    label.className = 'chip-label';
    label.textContent = (i + 1) + '. ' + (it.name || it.path).split('/').pop();
    label.onclick = () => activate(i);

    const x = document.createElement('span');
    x.className = 'chip-x';
    x.textContent = '\u00d7';
    x.title = L('关闭', 'Close');
    x.onclick = (e) => { e.stopPropagation(); closeChip(i); };

    chip.append(label, x);
    pushbar.appendChild(chip);
  });
}

function activate(i) {
  if (i < 0 || i >= batchItems.length) return;
  activeIdx = i;
  renderChips();
  showPath(batchItems[i].path);
}

function closeChip(i) {
  if (i < 0 || i >= batchItems.length) return;
  batchItems.splice(i, 1);
  if (!batchItems.length) {
    activeIdx = 0;
    renderChips();
    closeView();
    msg('已关闭全部标签');
    return;
  }
  if (i < activeIdx) activeIdx--;
  else if (i === activeIdx) activeIdx = Math.min(i, batchItems.length - 1);
  renderChips();
  showPath(batchItems[activeIdx].path);
}

function flushBatch() {
  batchTimer = null;
  if (!batchBuf.length) return;
  batchItems = batchBuf.slice();
  batchBuf = [];
  activeIdx = 0;
  renderChips();
  showPath(batchItems[0].path);
}

const REPLAY_MAX_AGE = 3 * 60 * 1000;

function handlePanelEvent(ev) {
  if (!ev) return;
  // 打开面板时桥会复播最后一次推送；超过 3 分钟只刷新「最近交付」，不抢视图
  if (ev.at && Date.now() - new Date(ev.at).getTime() > REPLAY_MAX_AGE) {
    loadArtifacts();
    return;
  }
  if (!ev) return;
  if (ev.action === 'dir') {
    cwd = ev.path;
    viewEl.classList.remove('on');
    batchItems = [];
    activeIdx = 0;
    renderChips();
    renderFiles();
    msg('侧栏已切到：' + ev.path + (ev.note ? ' · ' + ev.note : ''));
    return;
  }
  if (ev.note) msg(ev.note);
  batchBuf.push(ev);
  if (batchTimer) clearTimeout(batchTimer);
  batchTimer = setTimeout(flushBatch, 800);
}

// ---------- 对话健康度（轮数/字数 + 额度消耗速率） ----------
let MCP_MENTION = '@GemSideMCP';
const quotaLeft = document.getElementById('quota-left');
const mcpAlertEl = document.getElementById('mcpAlert');
let convCache = null;
let lastMcpCallAt = 0;
let dismissedMcpDropKey = '';

// 额度历史（仅用于 5h 预计用尽倒计时）
const quotaHist = [];
function trackQuota(pct) {
  if (typeof pct !== 'number') return;
  const now = Date.now();
  const prev = quotaHist[quotaHist.length - 1];
  if (prev && pct < prev.pct - 0.1) quotaHist.length = 0;
  if (!prev || now - prev.t > 30000 || Math.abs(pct - prev.pct) > 0.0005) {
    quotaHist.push({ t: now, pct });
    if (quotaHist.length > 30) quotaHist.shift();
  }
}
function quotaRate() {
  if (quotaHist.length < 2) return null;
  const a = quotaHist[0], b = quotaHist[quotaHist.length - 1];
  const dh = (b.t - a.t) / 3600000;
  if (dh < 0.05 || b.pct <= a.pct) return null;
  return (b.pct - a.pct) / dh;
}

async function sendToGeminiTabSimple(payload) {
  const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
  const tab = tabs.find((t) => t.active) || tabs[0];
  if (!tab) return { ok: false, error: '未找到 Gemini 标签页' };
  return chrome.tabs.sendMessage(tab.id, payload).catch((e) => ({ ok: false, error: String(e.message || e) }));
}

function checkMcpDrop() {
  if (!mcpAlertEl || !convCache) return;
  const txt = String(convCache.lastModelText || '').trim();
  const dropRe = /本地\s*MCP.*?(?:没连上|未连上|未挂载|断开|不可用|没挂上)|看不到本机.*?(?:文件|工具)|无法访问本地|调不到.*?(?:本地|MCP)|没有.*?本地.*?(?:工具|权限)|重新\s*@|需要.*?@\s*Gemini/i;
  const key = (convCache.path || '') + ':' + txt.slice(0, 80);
  const recentlyCalled = (Date.now() - lastMcpCallAt) < 12000;
  if (!txt || !dropRe.test(txt) || recentlyCalled || dismissedMcpDropKey === key) {
    mcpAlertEl.style.display = 'none';
    return;
  }
  mcpAlertEl.style.display = 'flex';
  const hasPrevUser = !!String(convCache.lastUserText || '').trim();
  const isEn = window.__gscLang === 'en';
  mcpAlertEl.innerHTML =
    '<span class="ma-text">' + (isEn ? '⚠ MCP connection may have been dropped' : '⚠ 疑似压缩掉了 MCP 连接') + '</span>' +
    '<span class="ma-acts">' +
      (hasPrevUser ? '<button class="btn" id="ma-retry" title="' + (isEn ? 'Prepend @GemSideMCP to the previous prompt and resend' : '在上一句前补上 @GemSideMCP 并直接重发') + '">' + (isEn ? 'Retry @' : '一键 @ 重发上一句') + '</button>' : '') +
      '<button class="btn" id="ma-insert" title="' + (isEn ? 'Insert @GemSideMCP into the composer to call or reconnect MCP' : '在输入框插入 @GemSideMCP 以调用/重连本地 MCP') + '">' + (isEn ? 'Call MCP' : '调用MCP') + '</button>' +
      '<button class="ma-x" id="ma-close" title="' + (isEn ? 'Ignore this notice' : '忽略本次提示') + '">✕</button>' +
    '</span>';
  const retryBtn = mcpAlertEl.querySelector('#ma-retry');
  if (retryBtn) {
    retryBtn.onclick = async () => {
      const prev = String(convCache.lastUserText || '').trim();
      const text = /^@/.test(prev) ? prev : (MCP_MENTION + ' ' + prev);
      const r = await sendToGeminiTabSimple({ type: 'gsc-send-text', text });
      if (r && r.ok) {
        dismissedMcpDropKey = key;
        mcpAlertEl.style.display = 'none';
        msg('已补 @GemSideMCP 并重发上一句');
      } else {
        msg('重发失败：' + (r?.error || '请刷新 Gemini 页面'));
      }
    };
  }
  mcpAlertEl.querySelector('#ma-insert').onclick = async () => {
    const r = await sendToGeminiTabSimple({ type: 'gsc-insert-text', text: MCP_MENTION + ' ' });
    msg(r && r.ok ? '已插入 ' + MCP_MENTION : '插入失败，请先切到 Gemini 页面');
  };
  mcpAlertEl.querySelector('#ma-close').onclick = () => {
    dismissedMcpDropKey = key;
    mcpAlertEl.style.display = 'none';
  };
}

let domMissCount = 0;
let domWarnedKind = '';
function trackDomHealth(res) {
  if (!res) return;
  if (!res.domMissing && !res.editorMissing) {
    domMissCount = 0;
    if (domWarnedKind) {
      domWarnedKind = '';
      msg(L('Gemini 页面结构已恢复。', 'Gemini page structure recovered.'));
    }
    return;
  }
  domMissCount += 1;
  if (domMissCount < 3) return;
  const kind = res.editorMissing ? 'editor' : 'conv';
  if (domWarnedKind === kind) return;
  domWarnedKind = kind;
  if (kind === 'editor') {
    msg(L('警告：未检测到 Gemini 输入框（页面可能已改版），发送/上传/唤醒可能失效。', 'Warning: Gemini editor not detected (the page may have changed). Sending/upload/wake may not work.'));
  } else {
    msg(L('提示：未检测到 Gemini 对话消息（可能仍在加载或页面已改版）；侧栏发送仍可用，复制回复/收图可能失效。', 'Notice: Gemini conversation messages not detected (still loading or page changed?). Sending still works; copy-reply/image-harvest may not.'));
  }
}
async function loadConvStats(retry) {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'gsc-conv-relay' });
    if (res && res.ok) { convCache = res; trackDomHealth(res); checkMcpDrop(); return; }
    if (!retry) { setTimeout(() => loadConvStats(true), 2000); }
  } catch (e) {
    if (!retry) { setTimeout(() => loadConvStats(true), 2000); }
  }
}

// 绑定右上角对话控制台按钮
document.getElementById('btnPackNew')?.addEventListener('click', () => window.__gscEnh?.handoffAndOpenNew?.());
document.getElementById('btnNewBlank')?.addEventListener('click', () => {
  window.open('https://gemini.google.com/app', '_blank');
  msg('已打开空白新对话');
});
document.getElementById('btnInsertAt')?.addEventListener('click', async () => {
  const r = await sendToGeminiTabSimple({ type: 'gsc-insert-text', text: MCP_MENTION + ' ' });
  msg(r && r.ok ? '已插入 ' + MCP_MENTION : '插入失败，请先切到 Gemini 页面');
});
document.getElementById('btnCopyReply')?.addEventListener('click', () => window.__gscEnh?.copyLatestReply?.());
document.getElementById('btnSaveImg')?.addEventListener('click', () => window.__gscEnh?.saveLatestImage?.());
document.getElementById('btnCopyCode')?.addEventListener('click', () => window.__gscEnh?.copyLatestCode?.());
document.getElementById('btnRetryAt')?.addEventListener('click', () => window.__gscEnh?.retryLastWithAt?.());

// ---------- 快捷命令下拉 ----------
(() => {
  let openGroup = null;
  const closeMenu = (focusBack) => {
    const g = openGroup;
    if (!g) return;
    openGroup = null;
    g.classList.remove('open');
    g.querySelector('.qa-menu').hidden = true;
    const more = g.querySelector('.qa-more');
    more.setAttribute('aria-expanded', 'false');
    if (focusBack) more.focus();
  };
  document.querySelectorAll('#ctrl .qa').forEach((g) => {
    const more = g.querySelector('.qa-more');
    const menu = g.querySelector('.qa-menu');
    const items = () => [...menu.querySelectorAll('.qa-item')];
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      if (openGroup === g) { closeMenu(false); return; }
      closeMenu(false);
      openGroup = g;
      g.classList.add('open');
      menu.hidden = false;
      more.setAttribute('aria-expanded', 'true');
      items()[0]?.focus();
    });
    // 菜单项自己的点击处理先执行（按 id 绑定），冒泡到这里再收起菜单
    menu.addEventListener('click', (e) => { if (e.target.closest('.qa-item')) closeMenu(false); });
    menu.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const list = items();
      const i = list.indexOf(document.activeElement);
      list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
    });
  });
  // 按实际字体测量：文字放不下时先去图标，再去前缀
  const ctrl = document.getElementById('ctrl');
  const fitQuick = () => {
    if (!ctrl || !ctrl.offsetWidth) return;
    const clipped = () => [...ctrl.querySelectorAll('.qa-main > span')].some((s) => s.scrollWidth > s.clientWidth + 0.5);
    ctrl.classList.remove('compact', 'tight');
    if (clipped()) ctrl.classList.add('compact');
    if (clipped()) ctrl.classList.add('tight');
  };
  window.__gscFitQuick = fitQuick;
  if (ctrl && window.ResizeObserver) new ResizeObserver(fitQuick).observe(ctrl);
  document.fonts?.ready?.then(fitQuick);
  document.addEventListener('click', (e) => { if (openGroup && !openGroup.contains(e.target)) closeMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openGroup) closeMenu(true); });
})();

loadConvStats();
setInterval(() => loadConvStats(), 8000);

// ---------- 下半区：工具调用 / 最近交付 / 目标 ----------
const lowerBody = document.getElementById('lowerBody');
let lowerTab = 'tools';
let toolCache = [];
let artifactCache = [];
let goalsCache = [];

const KIND_ICON = { image: '🖼', video: '🎬', pdf: '📕', text: '📝', office: '📄', other: '📦', dir: '📁' };

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return L(d + ' 天 ' + h + ' 小时', d + 'd ' + h + 'h');
  if (h) return L(h + ' 小时 ' + m + ' 分', h + 'h ' + m + 'm');
  if (m) return L(m + ' 分', m + 'm');
  return L(s + ' 秒', s + 's');
}

function setLowerTab(t) {
  lowerTab = t;
  document.getElementById('lower')?.classList.remove('collapsed');
  document.querySelectorAll('#lowerTabs .lt').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  drawLower();
  if (t === 'tools') loadTools();
  else if (t === 'running') loadRunning();
  else if (t === 'artifacts') loadArtifacts();
  else if (t === 'changes') loadChanges();
  else if (t === 'goals') loadGoals();
}

function drawLower() {
  if (lowerTab === 'tools') drawTools();
  else if (lowerTab === 'running') drawRunning();
  else if (lowerTab === 'artifacts') drawArtifacts();
  else if (lowerTab === 'changes') drawChanges();
  else drawGoals();
}

function clearLower() {
  lowerBody.textContent = '';
  document.getElementById('lower')?.classList.remove('is-empty');
}

function emptyHint(text) {
  const d = document.createElement('div');
  d.className = 'empty-hint';
  d.textContent = text;
  lowerBody.appendChild(d);
  document.getElementById('lower')?.classList.add('is-empty');
}

function updateLowerBadges() {
  const setB = (id, count, isLive = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (count > 0) {
      el.textContent = count > 99 ? '99+' : String(count);
      el.classList.add('on');
      el.classList.toggle('live', !!isLive);
    } else {
      el.textContent = '';
      el.classList.remove('on', 'live');
    }
  };
  setB('badge-tools', toolCache.length);
  setB('badge-running', (typeof runningCache !== 'undefined' ? runningCache.length : 0), true);
  setB('badge-artifacts', artifactCache.length);
  const cps = (window.__gscEnh?.getCheckpoints?.() || []).filter((c) => !c.reverted);
  setB('badge-changes', cps.length);
  const openGoals = goalsCache.filter((g) => g.status === 'open');
  setB('badge-goals', openGoals.length);
}

function drawTools() {
  updateLowerBadges();
  clearLower();
  if (!toolCache.length) return emptyHint(L('还没有工具调用；Gemini 调用工具后会显示在这里', 'No tool calls yet; they show up here when Gemini uses a tool'));
  const isEnLog = window.__gscLang === 'en';
  const localizeLog = (value) => (isEnLog && typeof translateToolLogTextToEn === 'function' ? translateToolLogTextToEn(value) : value);
  for (const it of toolCache) {
    const wrap = document.createElement('div');
    wrap.className = 'tl-wrap';
    const row = document.createElement('div');
    row.className = 'tl' + (it.ok ? '' : ' is-err');
    const time = it.at ? new Date(it.at).toLocaleTimeString(isEnLog ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    const rawDetail = it.ok ? it.result : it.error;
    const detail = rawDetail ? localizeLog(rawDetail) : (it.args || '');
    row.innerHTML =
      '<span class="tl-time">' + time + '</span>' +
      '<span class="tl-name">' + esc(it.tool) + '</span>' +
      '<span class="tl-state tl-' + (it.ok ? 'ok' : 'err') + '">' + (it.ok ? 'OK' : 'ERR') + '</span>' +
      '<span class="tl-detail">' + esc(detail) + '</span>' +
      (it.ms != null ? '<span class="tl-ms">' + it.ms + 'ms</span>' : '');
    const exp = document.createElement('div');
    exp.className = 'tl-exp';
    exp.textContent =
      (it.args ? L('参数：', 'Args: ') + it.args + '\n' : '') +
      (it.ok ? (L('返回：', 'Result: ') + (it.result ? localizeLog(it.result) : L('(无)', '(none)'))) : (L('错误：', 'Error: ') + (it.error ? localizeLog(it.error) : L('(未知错误)', '(unknown)'))));
    row.onclick = () => wrap.classList.toggle('open');
    wrap.appendChild(row);
    wrap.appendChild(exp);
    lowerBody.appendChild(wrap);
  }
}

function fmtClock(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function drawRunning() {
  clearLower();
  const recent = window.__gscEnh?.getRecentBg() || [];
  if (!runningCache.length && !recent.length) return emptyHint(L('当前没有运行中的任务', 'No active background jobs'));
  for (const j of runningCache) {
    const row = document.createElement('div');
    row.className = 'run';
    const elapsed = Date.now() - new Date(j.startedAt).getTime();
    row.innerHTML =
      '<span class="run-cmd"></span>' +
      '<span class="run-time">' + fmtClock(elapsed) + '</span>' +
      '<button class="btn run-kill">' + L('终止', 'Kill') + '</button>';
    row.querySelector('.run-cmd').textContent = j.cmd || L('(命令)', '(command)');
    row.title = (j.cwd || '') + '\n' + (j.cmd || '');
    row.querySelector('.run-kill').onclick = async (e) => {
      e.stopPropagation();
      try {
        await fetch(API + '/running/kill', { method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ id: j.id }) });
        msg('已终止：' + (j.cmd || '').slice(0, 40));
        loadRunning();
      } catch (err) { msg('终止失败：' + err.message); }
    };
    row.style.cursor = 'pointer';
    const wrap = document.createElement('div');
    wrap.appendChild(row);
    row.onclick = () => {
      const oldTail = wrap.querySelector('.run-tail');
      if (oldTail) oldTail.remove();
      window.__gscEnh?.toggleJobTail(j.id, wrap);
    };
    if (window.__gscEnh?.getExpandedJobId() === j.id) window.__gscEnh.toggleJobTail(j.id, wrap);
    lowerBody.appendChild(wrap);
  }
  if (recent.length) {
    const hd = document.createElement('div'); hd.className = 'cp-head'; hd.textContent = L('最近后台任务', 'Recent Background Jobs'); lowerBody.appendChild(hd);
    for (const rj of recent) {
      const rrow = document.createElement('div'); rrow.className = 'cp-row';
      rrow.innerHTML = `<span class="run-badge ${rj.status === 'done' ? 'done' : 'failed'}">${rj.status === 'done' ? L('完成', 'Done') : L('失败', 'Failed')}</span><span class="cp-path"></span><span class="cp-stat">${Math.round((rj.ms||0)/1000)}s</span>`;
      rrow.querySelector('.cp-path').textContent = rj.cmd || '';
      rrow.title = (rj.outTail || '') + (rj.errTail ? '\n' + rj.errTail : '');
      lowerBody.appendChild(rrow);
    }
  }
}

function drawChanges() {
  clearLower();
  const cps = window.__gscEnh?.getCheckpoints() || [];
  if (cps.length) {
    const hd = document.createElement('div'); hd.className = 'cp-head'; hd.textContent = L('文件快照（可看 Diff / 一键撤回）', 'Checkpoints (Diff / Undo)'); lowerBody.appendChild(hd);
    for (const cp of cps) {
      const r = document.createElement('div'); r.className = 'cp-row' + (cp.reverted ? ' cp-rev' : '');
      const stat = cp.isDir
        ? (cp.snapshotSkipped ? L('目录·快照未完成', 'Dir·not snapshotted') : L('目录', 'Dir') + ' ' + (cp.beforeFiles || 0) + '→' + (cp.afterFiles || 0))
        : (cp.isText ? `<span class="cp-add">+${cp.add}</span> <span class="cp-del">-${cp.del}</span>` : (cp.existed ? L('已修改', 'Modified') : L('新建', 'Created')));
      const undoHtml = cp.reverted
        ? `<span class="cp-stat">${L('已撤回', 'Undone')}</span>`
        : (cp.snapshotSkipped ? `<span class="cp-stat">${L('无法撤回', 'No undo')}</span>` : `<button class="cp-btn cp-undo">${L('撤回', 'Undo')}</button>`);
      r.innerHTML = `<span class="cp-path"></span><span class="cp-stat">${stat}</span><button class="cp-btn cp-diff">Diff</button>${undoHtml}`;
      r.querySelector('.cp-path').textContent = cp.path;
      r.title = cp.path + ' (' + cp.tool + ')' + (cp.isDir ? ' · ' + L('目录快照', 'directory snapshot') : '');
      r.querySelector('.cp-diff').onclick = () => window.__gscEnh?.openCheckpointDiff(cp);
      const ubtn = r.querySelector('.cp-undo');
      if (ubtn) ubtn.onclick = () => window.__gscEnh?.revertCheckpoint(cp);
      lowerBody.appendChild(r);
    }
    if (changeCache.length) { const hd2 = document.createElement('div'); hd2.className = 'cp-head'; hd2.textContent = L('实时文件监听', 'Live File Watcher'); lowerBody.appendChild(hd2); }
  }
  if (!changeCache.length && !cps.length) return emptyHint(L('还没有文件变更', 'No file changes yet'));
  for (const c of changeCache) {
    const row = document.createElement('div');
    row.className = 'chg';
    const time = c.at ? new Date(c.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
    row.innerHTML =
      '<span class="chg-time">' + time + '</span>' +
      '<span class="chg-new">' + (c.ev === 'rename' ? '+' : '·') + '</span>' +
      '<span class="chg-path"></span>';
    row.querySelector('.chg-path').textContent = c.path;
    row.title = c.path;
    row.onclick = () => { if (c.path) showPath(c.path); };
    lowerBody.appendChild(row);
  }
}

function drawArtifacts() {
  clearLower();
  if (!artifactCache.length) return emptyHint(L('还没有推送过成品', 'No outputs yet'));
  for (const it of artifactCache) {
    const row = document.createElement('div');
    row.className = 'ar';
    const time = it.at ? new Date(it.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';
    row.innerHTML =
      '<span>' + (KIND_ICON[it.kind] || '📦') + '</span>' +
      '<span class="ar-name"></span>' +
      '<span class="ar-time">' + time + '</span>';
    row.querySelector('.ar-name').textContent = it.name || it.path;
    row.title = it.path + (it.note ? '\n' + it.note : '');
    row.onclick = () => showPath(it.path);
    lowerBody.appendChild(row);
  }
}

function drawGoals() {
  clearLower();
  if (!goalsCache.length) return emptyHint(L('尚未建立目标', 'No goals yet'));
  const isEn = window.__gscLang === 'en';
  const now = Date.now();
  for (const g of goalsCache) {
    const done = g.status === 'done';
    const created = new Date(g.createdAt).getTime();
    const endAt = done ? new Date(g.doneAt).getTime() : now;
    const elapsed = fmtDur(endAt - created);
    const every = g.everyMs ? Math.round(g.everyMs / 60000) : 0;
    const nextAt = g.nextAt ? new Date(g.nextAt).getTime() : null;
    const fmtTime = (t) => new Date(t).toLocaleString(isEn ? 'en-US' : 'zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

    const card = document.createElement('div');
    card.className = 'gl' + (done ? ' done' : '');

    const head = document.createElement('div');
    head.className = 'gl-head';
    head.innerHTML = '<span class="gl-mark">' + (done ? '✅' : '🔵') + '</span>' +
      '<span class="gl-title"></span>';
    head.querySelector('.gl-title').textContent = g.title;
    if (!done) {
      const btn = document.createElement('button');
      btn.className = 'btn gl-done';
      btn.textContent = L('完成', 'Done');
      btn.onclick = (e) => { e.stopPropagation(); completeGoal(g.id); };
      head.appendChild(btn);
    }
    card.appendChild(head);

    const fields = document.createElement('div');
    fields.className = 'gl-fields';
    const add = (label, value, cls) => {
      const l = document.createElement('span');
      l.className = 'gl-label';
      l.textContent = label;
      const v = document.createElement('span');
      v.className = 'gl-value' + (cls ? ' ' + cls : '');
      v.textContent = value;
      fields.append(l, v);
    };
    add(L('已进行', 'Elapsed'), elapsed);
    add(L('周期', 'Interval'), every ? (isEn ? ('Every ' + every + 'm') : ('每 ' + every + ' 分钟提醒')) : L('无周期提醒', 'No schedule'));
    if (!done) {
      const nextVal = nextAt
        ? (nextAt > now
            ? (isEn ? ('in ' + fmtDur(nextAt - now) + ' · ' + fmtTime(nextAt)) : (fmtDur(nextAt - now) + '后 · ' + fmtTime(nextAt)))
            : L('即将触发', 'Due now'))
        : '—';
      add(L('下次提醒', 'Next'), nextVal);
    }
    add(L('唤醒', 'Wake'), g.wakeText ? L('已配置（扩展发送）', 'Configured (Extension)') : L('未配置', 'Not set'), g.wakeText ? '' : 'gl-warn');
    add(L('开始', 'Started'), fmtTime(created));
    if (done) add(L('完成于', 'Done at'), fmtTime(endAt));
    card.appendChild(fields);

    if (g.note) {
      const note = document.createElement('div');
      note.className = 'gl-note';
      note.textContent = g.note;
      note.title = g.note;
      card.appendChild(note);
    }

    lowerBody.appendChild(card);
  }
}

async function completeGoal(id) {
  try {
    await fetch(API + '/goals', {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ complete: id }),
    });
    msg('目标已标记完成');
    await loadGoals();
  } catch (e) { msg('标记失败：' + e.message); }
}

let runningCache = [];
let changeCache = [];

async function loadRunning() {
  try {
    const j = await apiGet('/running');
    runningCache = j.items || [];
    window.__gscEnh?.setRecentBg(j.recent || []);
    if (lowerTab === 'running') drawRunning();
  } catch (e) {}
}

async function loadChanges() {
  try {
    const j = await apiGet('/changes', { limit: 80 });
    changeCache = j.items || [];
    if (lowerTab === 'changes') drawChanges();
  } catch (e) {}
}

async function loadTools() {
  try {
    const j = await apiGet('/tools', { limit: 120 });
    toolCache = j.items || [];
    if (lowerTab === 'tools') drawTools();
  } catch (e) {}
}

async function loadArtifacts() {
  try {
    const j = await apiGet('/artifacts', { limit: 120 });
    artifactCache = j.items || [];
    if (lowerTab === 'artifacts') drawArtifacts();
  } catch (e) {}
}

async function loadGoals() {
  try {
    const j = await apiGet('/goals');
    goalsCache = j.items || [];
    if (lowerTab === 'goals') drawGoals();
  } catch (e) {}
}

document.querySelectorAll('#lowerTabs .lt').forEach((b) => { b.onclick = () => setLowerTab(b.dataset.tab); });

// 底部面板折叠与拖拽调高
(() => {
  const lowerEl = document.getElementById('lower');
  const collapseBtn = document.getElementById('lowerCollapse');
  const splitter = document.getElementById('lowerSplitter');
  const browseEl = document.getElementById('browse');
  try {
    const savedH = localStorage.getItem('gsc_lower_h');
    if (savedH && lowerEl) lowerEl.style.flexBasis = savedH + 'px';
  } catch {}
  if (collapseBtn && lowerEl) {
    collapseBtn.onclick = () => lowerEl.classList.toggle('collapsed');
  }
  if (splitter && lowerEl && browseEl) {
    splitter.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const startY = e.clientY;
      const startH = lowerEl.getBoundingClientRect().height;
      const maxH = Math.max(180, browseEl.getBoundingClientRect().height * 0.72);
      const onMove = (ev) => {
        const nextH = Math.max(110, Math.min(maxH, startH + (startY - ev.clientY)));
        lowerEl.style.flexBasis = Math.round(nextH) + 'px';
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        try { localStorage.setItem('gsc_lower_h', String(Math.round(lowerEl.getBoundingClientRect().height))); } catch {}
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }
  setInterval(updateLowerBadges, 5000);
})();
setLowerTab('tools');
loadTools();
loadArtifacts();
loadGoals();
loadRunning();
loadChanges();
setInterval(loadTools, 20000);
setInterval(loadGoals, 20000);
setInterval(loadRunning, 2000);
setInterval(loadChanges, 15000);
setInterval(() => {
  if (lowerTab === 'goals') drawGoals();
  if (lowerTab === 'running' && runningCache.length) drawRunning();
}, 1000);

connectPanelEvents();
loadWorkspace();
renderQuota();
renderFiles();
setInterval(renderQuota, 900000);
{
  const qrefresh = document.getElementById('qrefresh');
  if (qrefresh) qrefresh.onclick = () => { msg('正在刷新额度…'); renderQuota(); };
}
setInterval(drawQuota, 10000);

// 调试钩子（仅供本地测试）
window.__gscShowPath = showPath;

// ---------- 主题切换（浅色 / 深色） & 语言切换（中 / EN） ----------
(() => {
  const themeBtns = Array.from(document.querySelectorAll('[data-set-theme]'));
  function applyTheme(t) {
    const theme = t === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('gsc_theme', theme); } catch {}
    for (const b of themeBtns) b.classList.toggle('on', b.dataset.setTheme === theme);
  }
  let initTheme = 'light';
  try {
    initTheme = localStorage.getItem('gsc_theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  } catch {}
  applyTheme(initTheme);
  for (const b of themeBtns) b.onclick = () => applyTheme(b.dataset.setTheme);

  const I18N = {
    zh: {
      ws_switch: '切换', ws_ph: '工作区路径，例如 D:\\Projects\\my-app', quota_loading: '读取额度…',
      cfg_tab_display: '界面', cfg_lang_label: '界面语言', cfg_theme_label: '主题', theme_light: '浅色', theme_dark: '深色',
      pm_prefix: '权限', pm_read: '只读', pm_write: '工作区', pm_full: '完全',
      local_web: '本地网站',
      cat_chat: '对话', btn_pack_new: '交接新开', btn_handoff: '生成交接', btn_new_chat: '新建对话',
      cat_content: '内容', btn_copy_reply: '复制回复', btn_save_img: '保存新图', btn_copy_code: '复制代码',
      quick_label: '快捷命令', more_cmds: '更多', cat_tools: 'MCP', btn_call_mcp: '调用 MCP', btn_retry_at: '补 @ 重发', btn_open_dir: '打开目录',
      tab_tools: '工具', tab_running: '运行中', tab_artifacts: '交付', tab_changes: '变更', tab_goals: '目标',
      auto_wake: '自动唤醒', ready: '就绪', view_back: '← 返回', view_send: '发给对话', view_reveal: '定位', view_open: '打开', web_go: '访问', web_source: '看源码', cfg_title: '侧栏设置', cfg_tab_bridge: '连接', cfg_tab_tunnel: 'MCP 隧道', cfg_tab_access: '权限', cfg_badge_save: '保存生效', cfg_badge_live: '点击生效', cfg_note_save: '修改后点击「测试并保存」才生效；关闭设置不会保存未提交的修改。', cfg_note_live: '本页操作点击即生效，不需要保存。', cfg_tunnel_mode_label: '隧道模式', cfg_tunnel_status_label: '当前状态', cfg_tunnel_help: '关闭：停止托管隧道；保持开启：不依赖浏览器持续运行；随浏览器自动：侧栏打开后启动，Chrome 完全关闭后停止。', cfg_tunnel_health_help: '状态灯会检查公网 /health、/mcp 的 OAuth 挑战和 OAuth 元数据。', cfg_oauth_section: 'OAuth 授权', cfg_oauth_help: '撤销后 Gemini 需要重新授权才能继续调用工具。', tunnel_mode_off: '关闭', tunnel_mode_keep: '保持开启', tunnel_mode_auto: '随浏览器自动', tunnel_restart: '重启隧道', cmd_mode_prefix: '命令', cmd_quick_auto: '自动', cmd_quick_every: '逐条', cmd_quick_full: '不审批', cfg_shot_perm: '标签页截图权限', cfg_shot_grant: '允许截取标签页', cfg_shot_revoke: '撤销标签页截图权限', cfg_shot_granted: '已授权', cfg_shot_not_granted: '未授权', cfg_url: '侧栏接口地址', cfg_token: 'Sidecar Token（运行 setup.mjs 生成）', cfg_mention: 'MCP 唤醒前缀', cfg_save: '测试并保存', cfg_revoke: '撤销全部授权', cfg_close: '关闭',
    },
    en: {
      ws_switch: 'Switch', ws_ph: 'Workspace path, e.g. D:\\Projects\\my-app', quota_loading: 'Reading quota…',
      cfg_tab_display: 'Display', cfg_lang_label: 'Language', cfg_theme_label: 'Theme', theme_light: 'Light', theme_dark: 'Dark',
      pm_prefix: 'Access', pm_read: 'Read', pm_write: 'Write', pm_full: 'Full',
      local_web: 'Web',
      cat_chat: 'Chat', btn_pack_new: 'Pack & New', btn_handoff: 'Handoff', btn_new_chat: 'New Chat',
      cat_content: 'Reply', btn_copy_reply: 'Copy Reply', btn_save_img: 'Save Img', btn_copy_code: 'Copy Code',
      quick_label: 'Quick', more_cmds: 'More', cat_tools: 'MCP', btn_call_mcp: 'Call MCP', btn_retry_at: 'Retry @', btn_open_dir: 'Open Dir',
      tab_tools: 'Tools', tab_running: 'Active', tab_artifacts: 'Outputs', tab_changes: 'Diffs', tab_goals: 'Goals',
      auto_wake: 'Auto-Wake', ready: 'Ready', view_back: '← Back', view_send: 'Send', view_reveal: 'Reveal', view_open: 'Open', web_go: 'Go', web_source: 'Source', cfg_title: 'Sidepanel settings', cfg_tab_bridge: 'Connection', cfg_tab_tunnel: 'MCP tunnel', cfg_tab_access: 'Permissions', cfg_badge_save: 'Save to apply', cfg_badge_live: 'Applies on click', cfg_note_save: 'Changes take effect only after Test & Save. Closing settings discards unsaved changes.', cfg_note_live: 'Changes on this tab apply immediately; no save needed.', cfg_tunnel_mode_label: 'Tunnel mode', cfg_tunnel_status_label: 'Current status', cfg_tunnel_help: 'Off stops the managed tunnel; Keep on runs without the browser session; Auto starts after the side panel opens and stops after Chrome fully closes.', cfg_tunnel_health_help: 'The status pill checks public /health, the /mcp OAuth challenge, and OAuth metadata.', cfg_oauth_section: 'OAuth access', cfg_oauth_help: 'Revoking requires Gemini to authorize again before using tools.', tunnel_mode_off: 'Off', tunnel_mode_keep: 'Keep on', tunnel_mode_auto: 'Auto (browser session)', tunnel_restart: 'Restart tunnel', cmd_mode_prefix: 'Cmd', cmd_quick_auto: 'Auto', cmd_quick_every: 'Every', cmd_quick_full: 'Full', cfg_shot_perm: 'Tab screenshot permission', cfg_shot_grant: 'Allow tab screenshots', cfg_shot_revoke: 'Revoke tab screenshot permission', cfg_shot_granted: 'Granted', cfg_shot_not_granted: 'Not granted', cfg_url: 'Sidecar API URL', cfg_token: 'Sidecar Token (from setup.mjs)', cfg_mention: 'MCP Mention Prefix', cfg_save: 'Test & Save', cfg_revoke: 'Revoke All Grants', cfg_close: 'Close',
    },
  };

  const TITLES = {
    zh: {
      mcpStatus: '正在检测 MCP 本地桥状态…',
      cfgToggle: '侧栏设置',
      qrefresh: '刷新额度',
      autoWakeBtn: '自动唤醒总开关（目标提醒 / 后台任务完成）',
      tunnelMode: 'MCP 隧道模式（关闭 / 保持开启 / 随浏览器自动）',
      tunnelRestart: '重启由桥托管的 MCP 隧道',
      webBtn: '预览本地 HTML 或 localhost 开发网站',
      btnPackNew: '打包项目上下文、新开任务模式对话并自动发送',
      handoffBtn: '生成项目交接包并复制到剪贴板/预览',
      btnNewBlank: '不带上下文，直接开启一个空白对话',
      btnCopyReply: '一键复制当前对话最新一条回复',
      btnSaveImg: '零额度直接保存当前对话最新一张生成图',
      btnCopyCode: '一键复制当前回复里最新一段代码块',
      btnInsertAt: '往输入框插入 @GemSideMCP 以调用或重连 MCP',
      btnRetryAt: '抓取你上一条提问，自动补上 @GemSideMCP 直接重发',
      btnOpenDir: '在 Windows 资源管理器中打开当前浏览的工作区目录',
      msg: '就绪',
      lowerSplitter: '上下拖动调整高度',
      lowerCollapse: '折叠 / 展开底部面板',
      viewsend: '把当前文件或路径发到对话框',
      webrefresh: '刷新网页',
      webtab: '在浏览器新标签页打开',
    },
    en: {
      mcpStatus: 'Checking the local MCP bridge…',
      cfgToggle: 'Sidepanel settings',
      qrefresh: 'Refresh quota',
      autoWakeBtn: 'Auto-wake master switch (goal reminders / background job completion)',
      tunnelMode: 'MCP tunnel mode (Off / Keep on / Auto (browser session))',
      tunnelRestart: 'Restart the MCP tunnel managed by the bridge',
      webBtn: 'Preview local HTML or a localhost dev site',
      btnPackNew: 'Pack project context, open a new Task-mode chat and send',
      handoffBtn: 'Build a project handoff and copy/preview it',
      btnNewBlank: 'Open a blank chat without context',
      btnCopyReply: 'Copy the latest reply from the current chat',
      btnSaveImg: 'Save the latest generated image without spending tokens',
      btnCopyCode: 'Copy the latest code block from the current reply',
      btnInsertAt: 'Insert @GemSideMCP into the composer to call or reconnect MCP',
      btnRetryAt: 'Grab your previous prompt, add @GemSideMCP and resend it',
      btnOpenDir: 'Open the current workspace folder in the file manager',
      msg: 'Ready',
      lowerSplitter: 'Drag vertically to resize',
      lowerCollapse: 'Collapse / expand the bottom dock',
      viewsend: 'Send the current file or path to chat',
      webrefresh: 'Refresh page',
      webtab: 'Open in a new browser tab',
    },
  };
  const CMD_TITLES = {
    zh: {
      auto: '自动：仅高危操作需要审批',
      every: '逐条：每条 run_cmd 都需要审批',
      full: '不审批：不弹审批（密钥隔离和权限档位仍然生效）',
    },
    en: {
      auto: 'Auto: only high-risk operations require approval',
      every: 'Every: every run_cmd requires approval',
      full: 'Full: no approval prompts (key isolation and permission tiers still apply)',
    },
  };
  const CMD_POLICY_TITLE = {
    zh: '命令确认策略：逐条确认 / 自动（仅高危）/ 不审批',
    en: 'Command policy: Confirm every command / Auto (high-risk only) / Full (no approval)',
  };
  const PM_TITLES = {
    zh: {
      read: '只读：只能读取文件，不能改文件或运行命令',
      write: '工作区：可以在工作区内改文件、运行命令',
      full: '完全：工作区以外的路径也可以读写',
    },
    en: {
      read: 'Read-only: read files; no edits or commands',
      write: 'Workspace: edit files and run commands inside the workspace',
      full: 'Full: paths outside the workspace are allowed too',
    },
  };
  const PM_POLICY_TITLE = {
    zh: '权限档位：只读 / 工作区 / 完全',
    en: 'Access level: Read-only / Workspace / Full',
  };
  function applyTitles(lang) {
    const l = lang === 'en' ? 'en' : 'zh';
    for (const [id, title] of Object.entries(TITLES[l])) {
      const el = document.getElementById(id);
      if (el) el.title = title;
    }
    document.querySelectorAll('[data-cmd-mode]').forEach((el) => {
      const title = CMD_TITLES[l][el.dataset.cmdMode];
      if (title) el.title = title;
    });
    const cp = document.querySelector('.cmd-policy');
    if (cp) cp.title = CMD_POLICY_TITLE[l];
    document.querySelectorAll('#permbar .pm[data-mode]').forEach((el) => {
      const title = PM_TITLES[l][el.dataset.mode];
      if (title) el.title = title;
    });
    const pp = document.querySelector('.pm-policy');
    if (pp) pp.title = PM_POLICY_TITLE[l];
  }

  const langBtns = Array.from(document.querySelectorAll('[data-set-lang]'));
  function applyLang(lang, isInit = false) {
    const l = lang === 'en' ? 'en' : 'zh';
    window.__gscLang = l;
    document.documentElement.lang = l === 'en' ? 'en' : 'zh-CN';
    document.title = l === 'en' ? 'GemSideMCP · Local workspace' : 'GemSideMCP · 本地工作区';
    try { localStorage.setItem('gsc_lang', l); } catch {}
    try { chrome.storage.local.set({ gscLang: l }); } catch {}
    try { if (TOKEN) fetch(`${API}/permission`, { headers: authHeaders() }).catch(() => {}); } catch {}
    applyTitles(l);
    const dict = I18N[l];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const k = el.getAttribute('data-i18n');
      if (dict[k]) el.textContent = dict[k];
    });
    document.querySelectorAll('.qa-more').forEach((el) => {
      const k = el.closest('.qa')?.getAttribute('data-i18n-label');
      if (dict[k]) el.title = el.ariaLabel = dict.more_cmds + (dict === I18N.en ? ': ' : '：') + dict[k];
    });
    document.querySelectorAll('[data-i18n-label]').forEach((el) => {
      const k = el.getAttribute('data-i18n-label');
      if (dict[k]) el.setAttribute('aria-label', dict[k]);
    });
    const wsIn = document.getElementById('wsinput');
    if (wsIn) wsIn.placeholder = dict.ws_ph;
    for (const b of langBtns) b.classList.toggle('on', b.dataset.setLang === l);
    window.__gscEnh?.renderGateToggle?.();
    window.__gscEnh?.refreshMcpStatusLang?.();
    window.__gscEnh?.refreshPreviewActionsLang?.();
    window.__gscEnh?.refreshApprovalsLang?.();
    window.__gscEnh?.refreshPreviewPageLang?.();
    if (typeof renderAutoWake === 'function') renderAutoWake();
    if (typeof renderTunnel === 'function') renderTunnel();
    if (typeof renderChips === 'function') renderChips();
    if (typeof checkMcpDrop === 'function') checkMcpDrop();
    if (typeof drawQuota === 'function') drawQuota();
    if (typeof drawLower === 'function') drawLower();
    if (!isInit && typeof renderFiles === 'function') renderFiles();
    window.__gscFitQuick?.();
    if (qtimeEl && qtimeEl.textContent) qtimeEl.textContent = qtimeEl.textContent.replace(/^(?:更新 |Upd )/, l === 'en' ? 'Upd ' : '更新 ');
    if (msgEl && !msgEl.classList.contains('hide') && lastRawMsg) msg(lastRawMsg, msgKind);
  }
  let initLang = 'zh';
  try { initLang = localStorage.getItem('gsc_lang') || 'zh'; } catch {}
  applyLang(initLang, true);
  for (const b of langBtns) b.onclick = () => applyLang(b.dataset.setLang);
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.gscLang && changes.gscLang.newValue !== window.__gscLang) {
        applyLang(changes.gscLang.newValue === 'en' ? 'en' : 'zh');
      }
    });
  } catch (e) {}
})();

// ---------- 动态连接配置（零硬编码 Token） ----------
(() => {
  const cfgCard = document.getElementById('cfgCard');
  const cfgToggle = document.getElementById('cfgToggle');
  const cfgUrl = document.getElementById('cfgUrl');
  const cfgToken = document.getElementById('cfgToken');
  const cfgMention = document.getElementById('cfgMention');
  const cfgSave = document.getElementById('cfgSave');
  const cfgClose = document.getElementById('cfgClose');
  const cfgRevoke = document.getElementById('cfgRevoke');
  const cfgShotPerm = document.getElementById('cfgShotPerm');
  const cfgShotState = document.getElementById('cfgShotState');
  const cmdPolicyBtns = Array.from(document.querySelectorAll('[data-cmd-mode]'));
  let currentCmdMode = 'auto';
  function renderCommandPolicy(mode) {
    const m = ['auto', 'every', 'full'].includes(mode) ? mode : 'auto';
    currentCmdMode = m;
    for (const btn of cmdPolicyBtns) btn.classList.toggle('on', btn.dataset.cmdMode === m);
  }
  async function loadCommandPolicy() {
    try {
      const r = await fetch(API + '/command-policy', { headers: authHeaders() });
      if (!r.ok) return;
      const jj = await r.json();
      renderCommandPolicy(jj.mode || 'auto');
    } catch (e) {
      renderCommandPolicy(currentCmdMode || 'auto');
    }
  }
  window.__gscReloadCommandPolicy = loadCommandPolicy;
  const CMD_LOOSENESS = { every: 0, auto: 1, full: 2 };
  async function applyCommandPolicy(mode) {
    if ((CMD_LOOSENESS[mode] ?? 1) > (CMD_LOOSENESS[currentCmdMode] ?? 1)) {
      const ok = confirm(mode === 'full'
        ? L('注意：「完全（不审批）」下，run_cmd 的每条命令都不再需要你确认。在写权限下，这等于让模型不经你同意、以你的身份做任何事，包括接管桥本身。密钥目录和代码目录的保护不改变这一点。确定继续？', 'Warning: with "Full (no approval)" no run_cmd command asks you first. With write permission this lets the model act as you without your consent, including taking over the bridge. Protecting the key and code directories does not change that. Continue?')
        : L('切换到「自动（仅高危）」后，只有命中高危规则的命令才会要你确认；这些规则只是模式匹配，可以被绕过。确定继续？', 'With "Auto (high-risk only)" only commands that match the high-risk rules ask you first; the rules are pattern matches and can be bypassed. Continue?'));
      if (!ok) { renderCommandPolicy(currentCmdMode); return; }
    }
    try {
      const jj = await postSetting('/command-policy', { mode });
      renderCommandPolicy(jj.mode || mode);
      msg(mode === 'auto' ? L('命令策略：自动（仅高危）', 'Command policy: auto (high-risk only)') : mode === 'every' ? L('命令策略：逐条确认', 'Command policy: confirm every command') : L('命令策略：完全（不审批）', 'Command policy: full (no approval)'));
    } catch (e) {
      msg(L('命令策略保存失败：', 'Command policy save failed: ') + (e.message || e));
      loadCommandPolicy();
    }
  }
  for (const btn of cmdPolicyBtns) btn.onclick = () => applyCommandPolicy(btn.dataset.cmdMode || 'auto');

  async function refreshShotPermission() {
    if (!cfgShotPerm || !cfgShotState) return;
    try {
      const granted = !!(await chrome.permissions.contains({ origins: ['<all_urls>'] }));
      cfgShotPerm.disabled = false;
      cfgShotPerm.setAttribute('data-i18n', granted ? 'cfg_shot_revoke' : 'cfg_shot_grant');
      cfgShotPerm.textContent = granted ? L('撤销标签页截图权限', 'Revoke tab screenshot permission') : L('允许截取标签页', 'Allow tab screenshots');
      cfgShotState.textContent = granted ? L('已授权', 'Granted') : L('未授权', 'Not granted');
    } catch (e) {
      cfgShotState.textContent = L('权限检查失败', 'Permission check failed');
    }
  }
  if (cfgShotPerm) {
    cfgShotPerm.onclick = async () => {
      try {
        const currentlyGranted = await chrome.permissions.contains({ origins: ['<all_urls>'] });
        if (currentlyGranted) {
          const removed = await chrome.permissions.remove({ origins: ['<all_urls>'] });
          msg(removed ? L('已撤销标签页截图权限。', 'Tab screenshot permission revoked.') : L('撤销截图权限失败。', 'Failed to revoke tab screenshot permission.'));
        } else {
          const granted = await chrome.permissions.request({ origins: ['<all_urls>'] });
          if (granted) msg(L('已允许标签页截图；现在可以重试截图。', 'Tab screenshot permission granted; retry the capture.'));
          else msg(L('未授予标签页截图权限。', 'Tab screenshot permission was not granted.'));
        }
        await refreshShotPermission();
      } catch (e) {
        msg(L('权限操作失败：', 'Permission operation failed: ') + (e.message || e));
      }
    };
  }

  const cfgTabs = Array.from(document.querySelectorAll('[data-cfg-tab]'));
  const cfgPanes = Array.from(document.querySelectorAll('[data-cfg-pane]'));
  let activeCfgTab = 'bridge';
  function showCfgTab(name) {
    const tab = ['bridge', 'tunnel', 'access', 'display'].includes(name) ? name : 'bridge';
    activeCfgTab = tab;
    for (const b of cfgTabs) {
      const on = b.dataset.cfgTab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    for (const p of cfgPanes) p.classList.toggle('on', p.dataset.cfgPane === tab);
    if (tab === 'tunnel') loadTunnelState();
    if (tab === 'access') refreshShotPermission();
  }
  for (const b of cfgTabs) b.onclick = () => showCfgTab(b.dataset.cfgTab || 'bridge');

  function openCfg() {
    if (!cfgCard) return;
    if (cfgUrl) cfgUrl.value = API.replace(/\/api$/, '');
    if (cfgToken) cfgToken.value = TOKEN;
    if (cfgMention) cfgMention.value = MCP_MENTION;
    cfgCard.classList.add('on');
    showCfgTab(activeCfgTab);
    loadTunnelState();
    refreshShotPermission();
  }

  if (cfgToggle) cfgToggle.onclick = () => cfgCard?.classList.toggle('on') ? openCfg() : null;
  if (cfgClose) cfgClose.onclick = () => cfgCard?.classList.remove('on');

  // 状态灯同时是快捷入口：MCP → 连接设置，隧道 → 隧道设置
  function bindStatusShortcut(id, tab) {
    const el = document.getElementById(id);
    if (!el) return;
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    const go = () => { activeCfgTab = tab; openCfg(); };
    el.addEventListener('click', go);
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  }
  bindStatusShortcut('mcpStatus', 'bridge');
  bindStatusShortcut('tunnelStatus', 'tunnel');

  if (cfgRevoke) {
    cfgRevoke.onclick = async () => {
      if (!confirm(L('撤销后 Gemini 需要重新授权才能继续调用工具。确定撤销全部 OAuth access/refresh token？', 'This revokes all OAuth access and refresh tokens; Gemini must re-authorize to use tools. Continue?'))) return;
      try {
        const r = await fetch(API + '/tokens/revoke', { method: 'POST', headers: authHeaders() });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const jj = await r.json().catch(() => ({}));
        msg(L('已撤销全部 OAuth 授权（' + (jj.revoked || 0) + ' 条令牌）；请在 Gemini 里重新连接', 'Revoked all OAuth tokens (' + (jj.revoked || 0) + '); reconnect in Gemini'));
      } catch (e) {
        msg(L('撤销失败：', 'Revoke failed: ') + (e.message || e));
      }
    };
  }

  if (cfgSave) {
    cfgSave.onclick = async () => {
      const base = (cfgUrl?.value || 'http://127.0.0.1:8769').trim().replace(/\/$/, '');
      const tok = (cfgToken?.value || '').trim();
      const men = (cfgMention?.value || '@GemSideMCP').trim() || '@GemSideMCP';
      if (!tok) { msg(L('请先填写 Sidecar Token', 'Please enter Sidecar Token')); return; }
      try {
        const r = await fetch(base + '/api/permission', { headers: { 'x-gsc-token': tok } });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        await chrome.storage.local.set({ gscApiBase: base, gscToken: tok, gscMention: men });
        API = base + '/api';
        TOKEN = tok;
        MCP_MENTION = men;
        cfgCard?.classList.remove('on');
        msg(L('连接成功，正在刷新工作区…', 'Connected! Reloading workspace…'));
        setTimeout(() => location.reload(), 300);
      } catch (e) {
        msg(L('连接测试失败：', 'Connection failed: ') + (e.message || e));
      }
    };
  }

  chrome.storage.local.get(['gscApiBase', 'gscToken', 'gscMention']).then((s) => {
    let base = String(s.gscApiBase || 'http://127.0.0.1:8769').replace(/\/$/, '');
    if (base === 'http://127.0.0.1:8768') {
      base = 'http://127.0.0.1:8769';
      try { chrome.storage.local.set({ gscApiBase: base }, () => {}); } catch (e) {}
    }
    API = base + '/api';
    TOKEN = String(s.gscToken || '').trim();
    MCP_MENTION = String(s.gscMention || '@GemSideMCP').trim() || '@GemSideMCP';
    if (!TOKEN) {
      openCfg();
      msg(L('首次使用请在上方填入本地桥 Token', 'First run: enter your local bridge token above'));
    } else {
      if (typeof renderFiles === 'function') renderFiles();
      if (typeof loadTools === 'function') loadTools();
      if (typeof loadRunning === 'function') loadRunning();
      if (typeof loadGoals === 'function') loadGoals();
      if (typeof loadArtifacts === 'function') loadArtifacts();
      if (typeof loadPermission === 'function') loadPermission();
      if (typeof loadAutoWake === 'function') loadAutoWake();
      if (typeof loadCommandPolicy === 'function') loadCommandPolicy();
      if (typeof loadTunnelState === 'function') loadTunnelState();
      chrome.runtime.sendMessage({ type: 'gsc-tunnel-activate' }).catch(() => {});
      try {
        chrome.runtime.sendMessage({ type: 'gsc-reinject' }, (res) => {
          if (chrome.runtime.lastError) return;
          if (res && res.ok === false && Array.isArray(res.errors) && res.errors.length) {
            msg(L('页面脚本注入失败：', 'Page script injection failed: ') + res.errors[0]);
          }
        });
      } catch (e) {}
      if (typeof loadWorkspace === 'function') loadWorkspace();
      if (typeof connectEvents === 'function') connectEvents();
      window.__gscEnh?.loadCheckpoints?.();
      window.__gscEnh?.loadApprovals?.();
    }
  }).catch(() => {});
})();
