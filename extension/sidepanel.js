// 侧栏：连接状态、额度、文件浏览与预览、工具记录、设置。图标和示意图在 panel_ui.js。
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

const filesEl = document.getElementById('files');
const msgEl = document.getElementById('msg');

let cwd = '.';
let lastQuota = null;

const { esc } = GscUI;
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
  const mark = msgEl.querySelector('.msg-ico');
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
  if (mark) mark.innerHTML = GscUI.icon({ busy: 'sync', ok: 'ok', warn: 'warn', err: 'x', info: 'chat' }[k]);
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

// ---------- 连接线：对话 → 隧道 → MCP → 本机 ----------
// bridge: wait 还没探测 | up 本地桥有响应 | down 没有响应（原因在 bridgeWhy：net / auth / token）
let bridge = 'wait';
let bridgeWhy = '';
let chatState = 'wait'; // wait | ok | lost（Gemini 说看不到 MCP）| none（没有打开对话）
let chatNote = '';
let tunnelTone = 'pending'; // on | off | idle | pending
let workspaceRoot = '';
let liveUntil = 0;
let artKey = '';

function setHop(id, tone, text, title) {
  const el = document.getElementById(id);
  if (!el) return;
  for (const c of ['on', 'off', 'idle', 'pending']) el.classList.toggle(c, c === tone);
  const label = el.querySelector('.hop-t');
  if (label && label.textContent !== text) label.textContent = text;
  if (title) el.title = title;
}

function renderLink() {
  const up = bridge === 'up';
  const live = up && (runningCache.length > 0 || Date.now() < liveUntil);
  setHop('mcpStatus', up ? 'on' : bridge === 'down' ? 'off' : 'pending', bridge === 'down' ? (bridgeWhy === 'net' ? L('MCP 离线', 'MCP offline') : L('MCP 没连上', 'MCP not linked')) : 'MCP',
    (up ? L('本地桥已连接：', 'Local bridge connected: ') + API
      : bridge === 'down' ? L('本地桥没有响应，请确认它已经启动', 'The local bridge is not responding; make sure it is running')
        : L('正在检测本地桥…', 'Checking the local bridge…')) + L('（点击打开连接设置）', ' (click for connection settings)'));
  setHop('chatStatus', chatState === 'ok' ? 'on' : chatState === 'lost' ? 'off' : chatState === 'none' ? 'idle' : 'pending',
    chatState === 'lost' ? L('对话没接上', 'Chat cut off') : chatState === 'none' ? L('没有对话', 'No chat') : L('对话', 'Chat'),
    chatState === 'lost' ? L('这个对话可能丢了 MCP', 'This chat may have lost MCP')
      : chatState === 'none' ? (chatNote || L('没有打开的 Gemini 对话', 'No Gemini chat is open'))
        : L('Gemini 网页对话', 'Gemini web chat'));
  setHop('pcStatus', up ? 'on' : 'idle', '', workspaceRoot ? L('本机工作区：', 'Workspace on this computer: ') + workspaceRoot : L('本机', 'This computer'));

  const wire = (id, ok) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle('cut-off', !ok);
    el.classList.toggle('live', ok && live);
  };
  wire('wireChat', chatState === 'ok' && tunnelTone === 'on');
  wire('wireTunnel', up && (tunnelTone === 'on' || tunnelTone === 'off'));
  wire('wireMcp', up);

  const broken = bridge === 'down' ? 'mcp' : tunnelTone === 'off' ? 'tunnel' : chatState === 'lost' ? 'chat' : '';
  const key = broken + (live ? '+' : '');
  const art = document.getElementById('heroArt');
  if (art && (key !== artKey || !art.firstChild)) {
    artKey = key;
    art.innerHTML = GscUI.picture(broken, live);
  }
}

// 收到工具调用时让线亮几秒
function pulseLink() {
  liveUntil = Date.now() + 4000;
  renderLink();
  setTimeout(renderLink, 4100);
}

function setBridge(state, why) {
  const was = bridge;
  bridge = state;
  bridgeWhy = state === 'down' ? (why || 'net') : '';
  document.body.dataset.bridge = state;
  renderLink();
  renderOffline();
  renderTunnel();
  if (state === 'down' && was !== 'down') {
    if (lowerTab !== 'tools') setLowerTab('tools');
    else drawTools();
  }
  if (state === 'up' && was !== 'up') refreshAll();
}

async function probeBridge() {
  if (!TOKEN) { setBridge('down', 'token'); return false; }
  try {
    const r = await fetch(`${API}/permission`, { headers: authHeaders() });
    setBridge(r.ok ? 'up' : 'down', r.status === 401 ? 'auth' : 'net');
    return r.ok;
  } catch (e) {
    setBridge('down', 'net');
    return false;
  }
}

function refreshAll() {
  loadPermission();
  loadAutoWake();
  loadTunnelState();
  loadWorkspace();
  renderFiles();
  loadTools();
  loadRunning();
  loadArtifacts();
  loadChanges();
  loadGoals();
  window.__gscReloadCommandPolicy?.();
  window.__gscEnh?.loadCheckpoints?.();
  window.__gscEnh?.loadApprovals?.();
}

const offlineEl = document.getElementById('offline');
let offlineShown = '';
function renderOffline(force) {
  if (!offlineEl || bridge !== 'down') { offlineShown = ''; return; }
  if (!force && offlineShown === bridgeWhy) return; // 每次重连失败都会走到这里，没变化就不重画
  offlineShown = bridgeWhy;
  const again = `<button class="${bridgeWhy === 'net' ? 'pri' : 'sec'}" type="button" data-fix="probe">${L('重新检测', 'Check again')}</button>`;
  const setup = `<button class="${bridgeWhy === 'net' ? 'sec' : 'pri'}" type="button" data-fix="settings">${L('连接设置', 'Connection settings')}</button>`;
  const [title, text] = {
    net: [L('本地桥没有响应', 'The local bridge is not responding'), L('线断在 MCP 这一段：Gemini 暂时碰不到你的文件。多半是本地桥没启动，在 GemSideMCP 文件夹里运行下面这条命令，再点重新检测。', 'The line is cut at MCP, so Gemini cannot reach your files right now. The bridge is probably not running: run this command in the GemSideMCP folder, then check again.')],
    auth: [L('访问令牌不对', 'The access token is wrong'), L('本地桥在运行，但不认这个令牌。打开连接设置，重新填一次。', 'The bridge is running but does not accept this token. Open connection settings and enter it again.')],
    token: [L('还没连上本地桥', 'Not connected to the local bridge yet'), L('先启动本地桥，再把运行 setup.mjs 时生成的访问令牌填进连接设置。', 'Start the local bridge, then enter the access token that setup.mjs generated in connection settings.')],
  }[bridgeWhy] || ['', ''];
  offlineEl.classList.toggle('calm', bridgeWhy === 'token');
  offlineEl.innerHTML = `<h3>${title}</h3><p>${text}</p>` +
    (bridgeWhy === 'auth' ? '' : `<div class="cmd"><pre class="term"><span class="p">$</span> npm start</pre><button class="bi" type="button" data-fix="copy" title="${L('复制命令', 'Copy command')}" aria-label="${L('复制命令', 'Copy command')}">${GscUI.icon('copy')}</button></div>`) +
    `<div class="fix-a">${bridgeWhy === 'net' ? again + setup : setup + again}</div>`;
}
offlineEl?.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-fix]');
  if (!btn) return;
  if (btn.dataset.fix === 'settings') { window.__gscOpenSettings?.('bridge'); return; }
  if (btn.dataset.fix === 'copy') {
    try { await navigator.clipboard.writeText('npm start'); msg(L('已复制命令', 'Command copied'), 'ok'); } catch (err) { msg(L('复制失败：', 'Copy failed: ') + err.message, 'err'); }
    return;
  }
  btn.disabled = true;
  btn.textContent = L('检测中…', 'Checking…');
  const ok = await probeBridge();
  if (ok) { connectPanelEvents(); return; }
  renderOffline(true);
  offlineEl.querySelector('[data-fix="probe"]')?.focus();
  msg(bridgeWhy === 'auth' ? L('访问令牌还是不对', 'The access token is still not accepted') : L('还是没有响应', 'Still no response'), 'warn', 3500);
});

// ---------- 额度 ----------
const QUOTA_SPAN = { five: 5 * 3600000, weekly: 7 * 86400000 };
let quotaAt = 0;
let quotaLimited = false;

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

// 一条里同时画两件事：浅色是这个周期已经过去多少，深色是已经用掉多少
function quotaCard(title, pool, span) {
  if (!pool) return `<div><div class="q-t"><span>${title}</span><span>${L('未读取到', 'N/A')}</span></div><div class="q-b"></div></div>`;
  const pct = Math.round(pool.pct * 1000) / 10;
  const cls = pct >= 80 ? ' crit' : pct >= 50 ? ' warn' : '';
  const at = pool.at ? new Date(pool.at).getTime() : NaN;
  const known = Number.isFinite(at);
  const left = at - Date.now();
  const past = known ? Math.max(0, Math.min(100, Math.round((1 - left / span) * 100))) : 0;
  const remain = known ? formatRemain(left) : L('未知', 'Unknown');
  const reset = known ? new Date(at).toLocaleString(window.__gscLang === 'en' ? 'en-US' : 'zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : L('未知', 'Unknown');
  const tip = L(`已用 ${pct}%，这个周期已过去 ${past}%。重置时间：${reset}`, `${pct}% used, ${past}% of this window has passed. Resets ${reset}`);
  const leftText = known && left > 0 ? L('剩 ' + remain, remain + ' left').replace('小时', '<s>小</s>时') : remain;
  return `<div title="${esc(tip)}"><div class="q-t num"><span>${title}</span><b>${pct}%</b><span>${leftText}</span></div>` +
    `<div class="q-b${cls}"><i style="width:${past}%"></i><u style="width:${Math.min(100, pct)}%"></u></div></div>`;
}

const qrefreshEl = document.getElementById('qrefresh');
function renderQuotaTime() {
  if (!qrefreshEl) return;
  const t = quotaAt ? new Date(quotaAt).toLocaleTimeString(window.__gscLang === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  qrefreshEl.classList.toggle('warn', quotaLimited);
  qrefreshEl.title = quotaLimited
    ? L(`额度暂时读不到，显示的是 ${t} 的数据，点击重试`, `Quota is unavailable right now; showing data from ${t}. Click to retry`)
    : t ? L(`更新于 ${t}，点击刷新`, `Updated ${t}; click to refresh`) : L('刷新额度', 'Refresh quota');
}

async function renderQuota() {
  qrefreshEl?.classList.add('busy');
  try {
    lastQuota = await fetchQuota();
    quotaAt = Date.now();
    quotaLimited = false;
    drawQuota();
  } catch (e) {
    if (lastQuota) quotaLimited = true;
    else if (quotaLeft) {
      const quotaErr = window.__gscLang === 'en' && typeof translateMsgToEn === 'function' ? translateMsgToEn(e.message) : e.message;
      quotaLeft.innerHTML = '<span class="q-note err">' + L('额度读取失败：', 'Quota read failed: ') + esc(quotaErr) + '</span>';
    }
  }
  qrefreshEl?.classList.remove('busy');
  renderQuotaTime();
}

// 照现在的用法多久会用完；会先等到重置就不提醒。pct 是 0–1 的比例。
function quotaEta() {
  const five = lastQuota && lastQuota.five;
  const rate = quotaRate();
  if (!five || !rate || rate <= 0.005) return null;
  const ms = ((1 - five.pct) / rate) * 3600000;
  const reset = five.at ? new Date(five.at).getTime() - Date.now() : Infinity;
  if (ms <= 0 || ms >= reset || ms > 86400000) return null;
  return formatRemain(ms);
}

function drawQuota() {
  if (!lastQuota || !quotaLeft) return;
  trackQuota(lastQuota.five ? lastQuota.five.pct : null);
  const eta = quotaEta();
  quotaLeft.innerHTML = quotaCard(L('5 小时', '5-hour'), lastQuota.five, QUOTA_SPAN.five) + quotaCard(L('每周', 'Weekly'), lastQuota.weekly, QUOTA_SPAN.weekly) +
    (eta ? `<span class="q-note warn">${L(`照现在的速度，约 ${eta}后用完这 5 小时的额度`, `At this pace the 5-hour quota runs out in about ${eta}`)}</span>` : '');
}

// ---------- 文件 ----------
let renderFilesSeq = 0;
let fileItems = [];
let fileQuery = '';
let fileQueryDir = '.';

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1048576) return Math.max(n ? 1 : 0, Math.round(n / 1024)) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(n < 104857600 ? 1 : 0) + ' MB';
  return (n / 1073741824).toFixed(1) + ' GB';
}
function fmtWhen(at) {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return '';
  const en = window.__gscLang === 'en';
  const hm = d.toLocaleTimeString(en ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (d.toDateString() === new Date().toDateString()) return L('今天 ', 'today ') + hm;
  return d.toLocaleDateString(en ? 'en-US' : 'zh-CN', { month: en ? 'short' : 'long', day: 'numeric' }) + ' ' + hm;
}

function crumbHtml(count) {
  const parts = cwd === '.' ? [] : cwd.split('/');
  const link = (p, t, title) => `<button class="crumb" type="button" data-p="${esc(p)}" title="${esc(title || t)}">${esc(t)}</button>` + GscUI.icon('right');
  let html = parts.length ? link('.', L('文件', 'Files')) : '';
  if (parts.length === 2) html += link(parts[0], parts[0]);
  if (parts.length > 2) html += link(parts.slice(0, -1).join('/'), '…', parts.slice(0, -1).join(' / '));
  return `<div class="crumbs">${html}<span class="crumb-now cut">${parts.length ? esc(parts[parts.length - 1]) : L('文件', 'Files')}</span>${count == null ? '' : `<em class="num">${count}</em>`}</div>`;
}

function fileRow(it, i) {
  const dir = it.kind === 'dir';
  const canDirectSend = ['image', 'pdf', 'video', 'audio'].includes(it.kind);
  return `<div class="row" data-i="${i}" tabindex="0" title="${esc(it.path)}">${GscUI.fileMark(it.name, it.kind)}<span class="nm cut">${dir ? esc(it.name) : GscUI.fileName(it.name)}</span>` +
    (dir ? '' : `<span class="sz num">${fmtSize(it.size)}</span>`) +
    `<span class="act"><button class="row-cite" type="button" title="${L('插入相对路径到输入框', 'Insert relative path into the composer')}">${GscUI.icon('quote')}${L('引用', 'Cite')}</button>` +
    (canDirectSend ? `<button class="row-send" type="button" title="${L('一键发送到对话', 'Send to chat')}">${GscUI.icon('send')}${L('发送', 'Send')}</button>` : '') + '</span></div>';
}

function drawFileList() {
  const list = filesEl.querySelector('.list');
  if (!list) return;
  const q = fileQuery.trim().toLowerCase();
  const rows = fileItems.map((it, i) => (!q || String(it.name || '').toLowerCase().includes(q) ? fileRow(it, i) : '')).join('');
  list.innerHTML = rows || `<p class="list-note">${q ? L(`没有名字里带“${esc(fileQuery.trim())}”的文件`, `No file name contains “${esc(fileQuery.trim())}”`) : L('这个文件夹是空的', 'This folder is empty')}</p>`;
}

async function renderFiles() {
  const seq = ++renderFilesSeq;
  let data = null;
  let failed = '';
  try { data = await apiGet('/files', { path: cwd }); }
  catch (e) { failed = window.__gscLang === 'en' && typeof translateMsgToEn === 'function' ? translateMsgToEn(e.message) : e.message; }
  if (seq !== renderFilesSeq) return;
  fileItems = (data && data.items) || [];
  if (fileQueryDir !== cwd) { fileQuery = ''; fileQueryDir = cwd; }
  const sameDir = filesEl.dataset.dir === cwd;
  const top = sameDir ? filesEl.querySelector('.list')?.scrollTop || 0 : 0;
  filesEl.dataset.dir = cwd;
  filesEl.innerHTML = '<div class="bar">' + crumbHtml(data ? fileItems.length : null) +
    (fileItems.length >= 6 ? `<label class="find">${GscUI.icon('find')}<input class="file-filter" spellcheck="false" placeholder="${L('筛选', 'Filter')}" aria-label="${L('筛选当前文件夹', 'Filter this folder')}" value="${esc(fileQuery)}"></label>` : '') +
    `<button id="btnOpenDir" class="open-dir" type="button" title="${L('在资源管理器中打开当前目录', 'Open this folder in the file manager')}" aria-label="${L('打开目录', 'Open folder')}">${GscUI.icon('open')}</button></div><div class="list"></div>`;
  if (failed) filesEl.querySelector('.list').innerHTML = `<p class="list-note bad-t">${L('读取目录失败：', 'Failed to load folder: ')}${esc(failed)}</p>`;
  else drawFileList();
  if (top) filesEl.querySelector('.list').scrollTop = top;
  window.__gscEnh?.reportFocus(cwd, currentFile, null);
}

function openFileItem(it) {
  if (it.kind === 'dir') { cwd = it.path; renderFiles(); }
  else preview(it);
}
filesEl.addEventListener('click', (e) => {
  if (e.target.closest('.open-dir')) { openLocal(cwd || '.'); return; }
  const crumb = e.target.closest('.crumb');
  if (crumb) { cwd = crumb.dataset.p; renderFiles(); return; }
  const it = fileItems[Number(e.target.closest('.row')?.dataset.i ?? -1)];
  if (!it) return;
  if (e.target.closest('.row-send')) window.__gscEnh?.quickSendFile?.(it);
  else if (e.target.closest('.row-cite')) window.__gscEnh?.insertPathToChat(it.path);
  else openFileItem(it);
});
filesEl.addEventListener('keydown', (e) => {
  if (!e.target.classList.contains('row')) return;
  if (e.key === 'Enter') { const it = fileItems[Number(e.target.dataset.i)]; if (it) openFileItem(it); }
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = e.key === 'ArrowDown' ? e.target.nextElementSibling : e.target.previousElementSibling;
    if (next?.classList.contains('row')) { e.preventDefault(); next.focus(); }
  }
});
filesEl.addEventListener('input', (e) => {
  if (!e.target.classList.contains('file-filter')) return;
  fileQuery = e.target.value;
  drawFileList();
});

// ---------- 文件页 ----------
const viewEl = document.getElementById('view');
const viewBody = document.getElementById('viewbody');
const viewTitle = document.getElementById('viewtitle');
const viewMark = document.getElementById('viewmark');
const viewMeta = document.getElementById('viewmeta');
let currentFile = null;
let previewSeq = 0;
let viewBlobUrl = '';

function viewUrl(blob) {
  if (viewBlobUrl) URL.revokeObjectURL(viewBlobUrl);
  viewBlobUrl = URL.createObjectURL(blob);
  return viewBlobUrl;
}
// 文件页的标题栏；web 表示本地网页，没有“打开 / 定位”
function setViewHead({ name, kind, title, meta, web }) {
  if (viewMark) viewMark.innerHTML = GscUI.fileMark(name, kind);
  viewTitle.textContent = title || name || '';
  viewTitle.title = viewTitle.textContent;
  if (viewMeta) viewMeta.textContent = meta || '';
  viewEl.classList.toggle('web', !!web);
}
window.__gscSetViewHead = setViewHead;

function closeView() {
  previewSeq++;
  viewEl.classList.remove('on');
  window.__gscEnh?.hideWebBar?.();
  viewBody.textContent = '';
  viewBody.className = '';
  currentFile = null;
  window.__gscEnh?.reportFocus(cwd, null, null);
}

document.getElementById('viewback').onclick = closeView;
document.getElementById('viewreveal').onclick = () => { if (currentFile) reveal(currentFile); };
document.getElementById('viewopen').onclick = () => { if (currentFile) openLocal(currentFile); };

const TEXT_SHOWN = 20000;
function showTable(text, sep, cut) {
  // 只取了开头一段时，最后一行多半是断的，去掉
  const rows = GscUI.parseTable(cut ? text.slice(0, text.lastIndexOf('\n') + 1) : text, sep, 201);
  const cols = Math.min(40, Math.max(...rows.map((r) => r.length), 1));
  const line = (r, tag) => '<tr>' + Array.from({ length: cols }, (_, i) => `<${tag} title="${esc(r[i] || '')}">${esc(r[i] || '')}</${tag}>`).join('') + '</tr>';
  const box = document.createElement('div');
  box.className = 'table-box';
  box.innerHTML = `<table><thead>${line(rows[0] || [], 'th')}</thead><tbody>${rows.slice(1).map((r) => line(r, 'td')).join('')}</tbody></table>` +
    (cut || rows.length > 200 ? `<p>${L(`先显示前 ${rows.length - 1} 行，看完整内容请点右上角“打开”`, `Showing the first ${rows.length - 1} rows; use Open in the top right for the whole file`)}</p>` : '');
  viewBody.appendChild(box);
}

async function preview(it) {
  const seq = ++previewSeq;
  const stale = () => seq !== previewSeq;
  currentFile = it.path;
  window.__gscEnh?.reportFocus(cwd, it.path, it.kind || null);
  window.__gscEnh?.updatePreviewActions?.(it);
  window.__gscEnh?.hideWebBar?.();
  const meta = [it.size ? fmtSize(it.size) : '', fmtWhen(it.mtime)].filter(Boolean).join(L('，', ', '));
  setViewHead({ name: it.name || it.path, kind: it.kind, meta });
  viewTitle.title = it.path;
  viewBody.textContent = '';
  viewBody.className = it.kind === 'image' || it.kind === 'video' ? 'pic' : '';
  viewEl.classList.add('on');
  const fail = (e) => { if (!stale()) showFallback(e.message); };

  if (it.kind === 'image') {
    try {
      const { blob } = await apiBinary(it.path);
      if (stale()) return;
      const img = document.createElement('img');
      img.alt = it.name || it.path;
      img.onload = () => { if (!stale() && viewMeta && img.naturalWidth) viewMeta.textContent = [meta, `${img.naturalWidth} × ${img.naturalHeight}`].filter(Boolean).join(L('，', ', ')); };
      img.src = viewUrl(blob);
      viewBody.appendChild(img);
    } catch (e) { fail(e); }
  } else if (it.kind === 'text' && /\.html?$/i.test(it.path) && window.__gscEnh?.openHtmlPreview) {
    await window.__gscEnh.openHtmlPreview(it);
  } else if (it.kind === 'text') {
    if (it.size > 5 * 1024 * 1024 && !/\.[ct]sv$/i.test(it.path)) {
      showFallback(L(`文本 ${(it.size / 1048576).toFixed(1)}MB 过大，请用「打开」`, `Text file (${(it.size / 1048576).toFixed(1)}MB) is too large; use Open`));
    } else {
      try {
        const { blob } = await apiBinary(it.path);
        // 按字节多取一些再截字，避免把整个大文件都解码
        const text = await blob.slice(0, TEXT_SHOWN * 4).text();
        if (stale()) return;
        const shown = text.slice(0, TEXT_SHOWN);
        const cut = shown.length < text.length || blob.size > TEXT_SHOWN * 4;
        if (/\.[ct]sv$/i.test(it.path) && shown.includes('\n')) return showTable(shown, /\.tsv$/i.test(it.path) ? '\t' : ',', cut);
        const pre = document.createElement('pre');
        pre.textContent = shown + (cut ? '\n\n' + L('……后面还有内容，看完整文件请点右上角“打开”', '… more below; use Open in the top right for the whole file') : '');
        viewBody.appendChild(pre);
      } catch (e) { fail(e); }
    }
  } else if (it.kind === 'pdf') {
    try {
      const { blob } = await apiBinary(it.path);
      if (stale()) return;
      const frame = document.createElement('iframe');
      frame.src = viewUrl(new Blob([blob], { type: 'application/pdf' }));
      viewBody.appendChild(frame);
    } catch (e) { fail(e); }
  } else if (it.kind === 'video') {
    if (it.size > 200 * 1024 * 1024) {
      showFallback(L(`视频 ${(it.size / 1048576).toFixed(0)}MB 超过内嵌上限，请用「打开」`, `Video (${(it.size / 1048576).toFixed(0)}MB) exceeds the inline preview limit; use Open`));
    } else {
      try {
        const { blob, type } = await apiBinary(it.path);
        if (stale()) return;
        const v = document.createElement('video');
        v.controls = true;
        v.autoplay = false;
        v.src = viewUrl(new Blob([blob], { type }));
        viewBody.appendChild(v);
      } catch (e) { fail(e); }
    }
  } else {
    showFallback(L('该类型不支持内嵌预览，请用「定位」或「打开」', 'This file type has no inline preview; use Reveal or Open'));
  }
}

function showFallback(text) {
  const d = document.createElement('div');
  d.className = 'fallback';
  d.textContent = window.__gscLang === 'en' && typeof translateMsgToEn === 'function' ? translateMsgToEn(text) : text;
  viewBody.className = '';
  viewBody.appendChild(d);
}

async function showPath(pathStr) {
  try {
    const info = await apiGet('/stat', { path: pathStr, cwd });
    if (info.kind === 'dir') {
      cwd = info.rel;
      viewEl.classList.remove('on');
      renderFiles();
      return;
    }
    const idx = info.rel.lastIndexOf('/');
    cwd = idx > 0 ? info.rel.slice(0, idx) : '.';
    await renderFiles();
    const listed = fileItems.find((x) => x.path === info.rel);
    preview({ path: info.rel, name: info.name, kind: info.kind, size: info.size, ext: info.ext, mtime: listed?.mtime });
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
  permButtons.forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  });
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

// 第 4 批 auto-wake 总开关
const autoWakeBtn = document.getElementById('autoWakeBtn');
let autoWakeOn = true;
function renderAutoWake() {
  if (!autoWakeBtn) return;
  autoWakeBtn.classList.toggle('on', autoWakeOn);
  autoWakeBtn.setAttribute('aria-pressed', String(autoWakeOn));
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
      if (lowerTab === 'goals') drawGoals();
      msg(autoWakeOn ? L('已开启自动唤醒', 'Auto-wake enabled') : L('已暂停自动唤醒（目标提醒/后台完成不再自动发消息）', 'Auto-wake paused'));
    } catch (e) { msg(L('切换自动唤醒失败：', 'Auto-wake toggle failed: ') + (e.message || e)); }
  };
}

// MCP 隧道控制（三态）：关闭 / 保持开启 / 随浏览器自动
const tunnelModeBtns = [...document.querySelectorAll('#tunnelMode [data-tunnel-mode]')];
const tunnelRestartBtn = document.getElementById('tunnelRestart');
const tunnelAlertEl = document.getElementById('tunnelAlert');
let tunnelState = { enabled: false, mode: 'off', active: false, running: false, managed: '', error: '', publicHealth: { state: 'disabled', error: '' } };
let tunnelKnown = false;
let tunnelBusy = false;
let tunnelDownSince = 0;
const TUNNEL_ALERT_AFTER = 6000; // 启动和重启时会短暂离线，持续几秒才弹横条
function tunnelModeOf() {
  if (tunnelState && ['off', 'keep', 'auto'].includes(tunnelState.mode)) return tunnelState.mode;
  return tunnelState && tunnelState.enabled ? 'auto' : 'off';
}
function tunnelModeLabel(mode) {
  if (mode === 'keep') return L('保持开启', 'Keep on');
  if (mode === 'auto') return L('随浏览器自动', 'Auto (browser session)');
  return L('关闭', 'Off');
}
// 桥依次检查公网的 /health、/mcp 和 OAuth 元数据，在第一处失败时停下，所以从报错能看出卡在哪一步。
// /mcp 的报错里也有 OAuth 字样，要先认 /mcp。
function tunnelFailedStep() {
  const err = String(tunnelState.publicHealth?.error || '');
  return err.includes('/mcp') ? 1 : /OAuth metadata/i.test(err) ? 2 : 0;
}
// 桥给的是英文技术原文，这里换成一句能看懂的话，原文放在提示里
function tunnelReason() {
  const raw = !tunnelState.running
    ? (tunnelState.error || L('隧道进程未运行', 'tunnel process is not running'))
    : (tunnelState.publicHealth?.error || L('公网不可达', 'public endpoint is unreachable'));
  if (/[\u4e00-\u9fa5]/.test(raw)) return { raw, text: window.__gscLang === 'en' && typeof translateMsgToEn === 'function' ? translateMsgToEn(raw) : raw };
  const text = /timed out|ETIMEDOUT/i.test(raw) ? L('访问公网地址超时', 'The public address timed out')
    : /DNS/.test(raw) ? L('公网地址解析不到', 'The public address does not resolve')
      : raw.includes('/mcp') ? L('公网地址能打开，但 /mcp 没有要求授权', 'The public address opens, but /mcp does not ask for authorization')
        : /OAuth metadata/i.test(raw) ? L('公网地址能打开，但授权信息读不到', 'The public address opens, but its authorization info cannot be read')
          : raw.includes('/health') ? L('公网地址打开后不是这个本地桥', 'The public address does not lead to this bridge') : raw;
  return { raw, text };
}
// 把几种状态归成一个结论：tone 决定颜色，text 是一句话，label 是连接线上的短词
function tunnelView() {
  const mode = tunnelModeOf();
  const pub = tunnelState.publicHealth || {};
  if (bridge === 'down') return { tone: 'pending', label: L('隧道', 'Tunnel'), text: L('连上本地桥后才能知道隧道状态', 'Tunnel status is known once the bridge is connected') };
  if (!tunnelKnown) return { tone: 'pending', label: L('隧道', 'Tunnel'), text: L('正在检测隧道…', 'Checking the tunnel…') };
  if (mode === 'off') return { tone: 'idle', label: L('隧道关闭', 'Tunnel off'), text: L('隧道已关闭', 'The tunnel is off') };
  if (!tunnelState.running || pub.state === 'unreachable') {
    const { raw, text } = tunnelReason();
    return { tone: 'off', label: L('隧道断开', 'Tunnel down'), text: L('隧道断开：', 'Tunnel down: ') + text, reason: text, raw };
  }
  if (pub.state === 'ok') return { tone: 'on', label: L('隧道', 'Tunnel'), text: L('隧道在线，公网可以访问', 'The tunnel is online and publicly reachable') + L('（', ' (') + tunnelModeLabel(mode) + L('）', ')') };
  return { tone: 'pending', label: L('隧道', 'Tunnel'), text: pub.state === 'pending' ? L('隧道已启动，正在检查公网能不能访问', 'The tunnel is running; checking public access') : L('隧道已启动，还没有检查公网能不能访问', 'The tunnel is running; public access has not been checked') };
}
function renderTunnel() {
  const mode = tunnelModeOf();
  for (const b of tunnelModeBtns) {
    const on = tunnelKnown && b.dataset.tunnelMode === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
    b.disabled = tunnelBusy || !tunnelKnown || bridge === 'down';
  }
  if (tunnelRestartBtn) {
    tunnelRestartBtn.disabled = tunnelBusy || !tunnelKnown || mode === 'off' || bridge === 'down';
    tunnelRestartBtn.title = mode === 'off'
      ? L('先切换到“保持开启”或“随浏览器自动”再重启', 'Select Keep on or Auto before restarting')
      : L('重启由桥托管的 MCP 隧道', 'Restart the MCP tunnel managed by the bridge');
  }
  renderTunnelStatus();
}
function tunnelChecksHtml(view) {
  if (!tunnelKnown || bridge === 'down' || tunnelModeOf() === 'off') return '';
  const failed = view.tone !== 'off' ? -1 : tunnelState.running ? tunnelFailedStep() : 0;
  return [[L('服务可以访问', 'Service is reachable'), '/health'], [L('会要求授权', 'Asks for authorization'), '/mcp'], [L('授权信息完整', 'Authorization info is complete'), 'OAuth']].map(([text, path], i) => {
    const st = view.tone === 'on' || (failed > i) ? '' : failed === i ? ' bad' : ' idle';
    const said = st === ' bad' ? L('（没通过）', ' (failed)') : st === ' idle' ? L('（还没检查）', ' (not checked)') : '';
    return `<div class="chk${st}"><span class="st">${st === ' idle' ? '' : GscUI.icon(st ? 'x' : 'ok')}</span><span>${text}${said}</span><span class="mono">${path}</span></div>`;
  }).join('');
}
function renderTunnelStatus() {
  const view = tunnelView();
  tunnelTone = view.tone;
  setHop('tunnelStatus', view.tone, view.label, view.text + L('（点击打开隧道设置）', ' (click for tunnel settings)'));
  const cfgEl = document.getElementById('tunnelCfgStatus');
  if (cfgEl) {
    cfgEl.className = 'cfg-state ' + view.tone;
    cfgEl.textContent = view.text;
    cfgEl.title = view.raw || '';
  }
  const checks = document.getElementById('tunnelChecks');
  if (checks) checks.innerHTML = tunnelChecksHtml(view);
  renderTunnelAlert(view);
  renderLink();
}
function renderTunnelAlert(view) {
  if (!tunnelAlertEl) return;
  if (view.tone !== 'off') {
    tunnelDownSince = 0;
    tunnelAlertEl.style.display = 'none';
    return;
  }
  if (!tunnelDownSince) {
    tunnelDownSince = Date.now();
    setTimeout(() => renderTunnel(), TUNNEL_ALERT_AFTER + 100);
  }
  if (Date.now() - tunnelDownSince < TUNNEL_ALERT_AFTER) return;
  tunnelAlertEl.innerHTML = `<span class="strip-ico">${GscUI.icon('tunnel')}</span><div class="strip-t"><b>${L('隧道断开了', 'The tunnel is down')}</b>${L('网页里的 Gemini 暂时连不到这台电脑，本地文件不受影响。', 'Gemini on the web cannot reach this computer right now. Your local files are not affected.')}<small title="${esc(view.raw || '')}">${esc(view.reason || '')}</small></div>` +
    `<div class="strip-a"><button class="pri" type="button" data-tun="restart"${tunnelBusy ? ' disabled' : ''}>${tunnelBusy ? L('正在重启…', 'Restarting…') : L('重启隧道', 'Restart tunnel')}</button><button class="sec" type="button" data-tun="settings">${L('隧道设置', 'Tunnel settings')}</button></div>`;
  tunnelAlertEl.style.display = 'grid';
}
tunnelAlertEl?.addEventListener('click', (e) => {
  const act = e.target.closest('[data-tun]')?.dataset.tun;
  if (act === 'restart') restartTunnel();
  if (act === 'settings') window.__gscOpenSettings?.('tunnel');
});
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
for (const b of tunnelModeBtns) b.addEventListener('click', () => setTunnelMode(b.dataset.tunnelMode));
document.getElementById('tunnelMode')?.addEventListener('keydown', (e) => {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (!step) return;
  e.preventDefault(); // 方向键只移动焦点，按回车或空格才切换
  tunnelModeBtns[(tunnelModeBtns.indexOf(document.activeElement) + step + tunnelModeBtns.length) % tunnelModeBtns.length]?.focus();
});
if (tunnelRestartBtn) tunnelRestartBtn.addEventListener('click', restartTunnel);

// ---------- 工作区：名字、路径和切换菜单 ----------
const wsInput = document.getElementById('wsinput');
const wsBtn = document.getElementById('wsset');
const wsBar = document.getElementById('wsbar');
const wsNameBtn = document.getElementById('wsName');
const wsRecentEl = document.getElementById('wsRecent');

function showWorkspace(root) {
  workspaceRoot = String(root || '');
  const nameEl = document.getElementById('wsNameText');
  const pathEl = document.getElementById('wsPath');
  if (nameEl && workspaceRoot) {
    nameEl.removeAttribute('data-i18n'); // 之后显示真实的文件夹名，切换语言时不要被默认文字覆盖
    nameEl.textContent = workspaceRoot.split(/[\\/]/).filter(Boolean).pop() || workspaceRoot;
  }
  if (pathEl) { pathEl.textContent = workspaceRoot; pathEl.title = workspaceRoot; }
  renderLink();
  if (workspaceRoot) window.__gscEnh?.rememberWorkspace?.(workspaceRoot);
}

function toggleWsMenu(open) {
  if (!wsBar || wsBar.hidden === !open) return;
  wsBar.hidden = !open;
  wsNameBtn?.setAttribute('aria-expanded', String(open));
  if (open) (wsRecentEl?.querySelector('button') || wsInput)?.focus();
}
wsNameBtn?.addEventListener('click', (e) => { e.stopPropagation(); toggleWsMenu(wsBar.hidden); });
document.addEventListener('click', (e) => { if (wsBar && !wsBar.hidden && !wsBar.contains(e.target)) toggleWsMenu(false); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && wsBar && !wsBar.hidden) { e.preventDefault(); toggleWsMenu(false); wsNameBtn?.focus(); }
});
wsBar?.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const list = [...wsBar.querySelectorAll('button, input')];
  const i = list.indexOf(document.activeElement);
  e.preventDefault();
  list[(i + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length]?.focus();
});

async function loadWorkspace() {
  try {
    const j = await apiGet('/workspace');
    showWorkspace(j.root);
  } catch (e) { msg('工作区读取失败：' + e.message); }
}

async function switchWorkspace(target) {
  const root = String(target || wsInput?.value || '').trim();
  if (!root) { wsInput?.focus(); return; }
  if (root === workspaceRoot) { toggleWsMenu(false); return; }
  msg('切换中…', 'busy');
  try {
    const r = await fetch(`${API}/workspace`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ root }),
    });
    const j = await r.json();
    if (!r.ok || !j.ok) throw new Error(j.error || 'HTTP ' + r.status);
    if (wsInput) wsInput.value = '';
    toggleWsMenu(false);
    showWorkspace(j.root);
    cwd = '.';
    renderFiles();
    msg('工作区已切换到 ' + j.root);
  } catch (e) { msg('切换失败：' + e.message); }
}

if (wsBtn) wsBtn.onclick = () => switchWorkspace();
wsInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') switchWorkspace(); });
wsRecentEl?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-ws]');
  if (b) switchWorkspace(b.dataset.ws);
});

// ---------- 侧栏推送（SSE）：Gemini 调 show_in_panel 时直接显示 ----------
let evtSource = null;
let connectSeq = 0;
let reconnectTimer = null;
let eventsSeen = false;

function reconnectLater(ms) {
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectPanelEvents, ms);
}

async function connectPanelEvents() {
  const seq = ++connectSeq;
  clearTimeout(reconnectTimer);
  try { if (evtSource) evtSource.close(); } catch (e) {}
  evtSource = null;
  if (!TOKEN) { setBridge('down', 'token'); return; }
  try {
    const ticket = await fetchSidecarTicket();
    if (seq !== connectSeq) return;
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
        // 工具能调用成功，说明这个对话没有丢 MCP
        lastMcpCallAt = Date.now();
        if (convCache) dismissedMcpDropKey = mcpDropKey();
        checkMcpDrop();
        pulseLink();
      } catch (err) {}
    });
    evtSource.addEventListener('goal', (e) => {
      try {
        goalsCache = (JSON.parse(e.data).items) || [];
        if (lowerTab === 'goals') drawGoals(); else updateLowerBadges();
      } catch (err) {}
    });
    evtSource.addEventListener('run', () => { loadRunning(); pulseLink(); });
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
    evtSource.addEventListener('goal-remind', (e) => {
      try {
        const g = JSON.parse(e.data);
        msg('⏰ 目标提醒：' + g.title);
        loadGoals();
        window.__gscEnh?.onSseEvent('goal-remind', g);
      } catch (err) {}
    });
    evtSource.onopen = () => {
      // 断线期间的事件不会补发，重新连上后整页重读一次
      if (bridge !== 'up') setBridge('up');
      else if (eventsSeen) refreshAll();
      eventsSeen = true;
    };
    evtSource.onerror = () => {
      if (seq !== connectSeq) return;
      try { evtSource.close(); } catch (e) {}
      probeBridge(); // 事件流断开不等于桥停了，先问一声再下结论
      reconnectLater(3000);
    };
  } catch (e) {
    if (seq !== connectSeq) return;
    probeBridge();
    reconnectLater(5000);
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

    const label = document.createElement('button');
    label.type = 'button';
    label.className = 'chip-label';
    label.textContent = (it.name || it.path).split('/').pop();
    label.onclick = () => activate(i);

    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'chip-x';
    x.innerHTML = GscUI.icon('x');
    x.title = x.ariaLabel = L('关闭', 'Close');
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

const mcpDropKey = () => (convCache.path || '') + ':' + String(convCache.lastModelText || '').trim().slice(0, 80);
let mcpAlertShown = '';
function hideMcpAlert() {
  mcpAlertShown = '';
  if (mcpAlertEl) mcpAlertEl.style.display = 'none';
}
function checkMcpDrop() {
  if (!mcpAlertEl) return;
  if (!convCache) return hideMcpAlert();
  const txt = String(convCache.lastModelText || '').trim();
  const dropRe = /本地\s*MCP.*?(?:没连上|未连上|未挂载|断开|不可用|没挂上)|看不到本机.*?(?:文件|工具)|无法访问本地|调不到.*?(?:本地|MCP)|没有.*?本地.*?(?:工具|权限)|重新\s*@|需要.*?@\s*Gemini/i;
  const key = mcpDropKey();
  const recentlyCalled = (Date.now() - lastMcpCallAt) < 12000;
  const dropped = !!txt && dropRe.test(txt) && !recentlyCalled && dismissedMcpDropKey !== key;
  chatState = dropped ? 'lost' : 'ok';
  renderLink();
  if (!dropped) return hideMcpAlert();
  const hasPrevUser = !!String(convCache.lastUserText || '').trim();
  const shown = [key, hasPrevUser, window.__gscLang].join('|');
  if (shown === mcpAlertShown) return;
  mcpAlertShown = shown;
  mcpAlertEl.innerHTML = `<span class="strip-ico">${GscUI.icon('warn')}</span><div class="strip-t"><b>${L('这个对话可能丢了 MCP', 'This chat may have lost MCP')}</b>${L('Gemini 说看不到本机文件，可能是上下文被压缩了。', 'Gemini says it cannot see local files; its context may have been compressed.')}</div><div class="strip-a">` +
    (hasPrevUser ? `<button class="pri" type="button" data-drop="retry" title="${L('在上一句前补上 @GemSideMCP 并直接重发', 'Prepend @GemSideMCP to the previous prompt and resend')}">${L('补 @ 重发上一句', 'Resend with @')}</button>` : '') +
    `<button class="${hasPrevUser ? 'sec' : 'pri'}" type="button" data-drop="insert" title="${L('在输入框插入 @GemSideMCP 以调用/重连本地 MCP', 'Insert @GemSideMCP into the composer to call or reconnect MCP')}">${L('调用 MCP', 'Call MCP')}</button>` +
    `<button class="sec" type="button" data-drop="close" title="${L('忽略本次提示', 'Ignore this notice')}">${L('忽略', 'Ignore')}</button></div>`;
  mcpAlertEl.style.display = 'grid';
}
mcpAlertEl?.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-drop]')?.dataset.drop;
  if (!act || !convCache) return;
  const key = mcpDropKey();
  if (act === 'insert') {
    const r = await sendToGeminiTabSimple({ type: 'gsc-insert-text', text: MCP_MENTION + ' ' });
    msg(r && r.ok ? '已插入 ' + MCP_MENTION : '插入失败，请先切到 Gemini 页面');
    return;
  }
  if (act === 'retry') {
    const prev = String(convCache.lastUserText || '').trim();
    const r = await sendToGeminiTabSimple({ type: 'gsc-send-text', text: /^@/.test(prev) ? prev : (MCP_MENTION + ' ' + prev) });
    if (!r || !r.ok) { msg('重发失败：' + (r?.error || '请刷新 Gemini 页面')); return; }
    msg('已补 @GemSideMCP 并重发上一句');
  }
  dismissedMcpDropKey = key;
  checkMcpDrop();
});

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
  let error = '';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'gsc-conv-relay' });
    if (res && res.ok) { convCache = res; trackDomHealth(res); checkMcpDrop(); return; }
    error = (res && res.error) || '';
  } catch (e) {}
  if (!retry) { setTimeout(() => loadConvStats(true), 2000); return; }
  convCache = null;
  chatState = 'none';
  chatNote = error;
  hideMcpAlert();
  renderLink();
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
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openGroup) { e.preventDefault(); closeMenu(true); } });
})();

loadConvStats();
setInterval(() => loadConvStats(), 8000);

// ---------- 下半区：工具 / 运行 / 交付 / 变更 / 目标 ----------
const lowerBody = document.getElementById('lowerBody');
const lowerEl = document.getElementById('lower');
let lowerTab = 'tools';
let toolCache = [];
let artifactCache = [];
let goalsCache = [];
let runningCache = [];
let changeCache = [];
let lowerHtml = '';
let lowerShown = '';
const openRows = new Set(); // 展开着的记录，重画后保持展开

const timeOf = (at, sec) => (at ? new Date(at).toLocaleTimeString(window.__gscLang === 'en' ? 'en-US' : 'zh-CN', { hour: '2-digit', minute: '2-digit', second: sec ? '2-digit' : undefined, hour12: false }) : '');

function fmtDur(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return L(d + ' 天 ' + h + ' 小时', d + 'd ' + h + 'h');
  if (h) return L(h + ' 小时 ' + m + ' 分', h + 'h ' + m + 'm');
  if (m) return L(m + ' 分', m + 'm');
  return L(s + ' 秒', s + 's');
}
// 整天、整小时只说一个单位：“每 1 天”，不说“每 1 天 0 小时”
function fmtEvery(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m % 1440 === 0) return L(m / 1440 + ' 天', m / 1440 + 'd');
  if (m % 60 === 0) return L(m / 60 + ' 小时', m / 60 + 'h');
  return fmtDur(m * 60000);
}
function fmtTook(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return L(n + ' 毫秒', n + ' ms');
  if (n < 60000) return L((n / 1000).toFixed(n < 10000 ? 1 : 0) + ' 秒', (n / 1000).toFixed(n < 10000 ? 1 : 0) + ' s');
  if (n < 3600000) return L(Math.floor(n / 60000) + ' 分 ' + Math.floor((n % 60000) / 1000) + ' 秒', Math.floor(n / 60000) + 'm ' + Math.floor((n % 60000) / 1000) + 's');
  return fmtDur(n);
}
function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  return (h ? h + ':' : '') + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

// 内容没变就不动 DOM，滚动位置、选中的文字和焦点都不受定时刷新影响
function paintLower(html) {
  const same = lowerShown === lowerTab;
  if (same && html === lowerHtml) return;
  const top = same ? lowerBody.scrollTop : 0;
  const focusKey = same && lowerBody.contains(document.activeElement) ? document.activeElement.dataset.key : '';
  lowerHtml = html;
  lowerShown = lowerTab;
  lowerBody.innerHTML = html;
  lowerBody.scrollTop = top;
  if (focusKey) [...lowerBody.querySelectorAll('[data-key]')].find((el) => el.dataset.key === focusKey)?.focus({ preventScroll: true });
  tickClocks();
  fillTails();
  if (lowerTab === 'artifacts') watchThumbs();
}

function setLowerTab(t) {
  lowerTab = t;
  lowerEl?.classList.remove('collapsed');
  document.querySelectorAll('#lowerTabs .lt').forEach((b) => {
    b.classList.toggle('on', b.dataset.tab === t);
    b.setAttribute('aria-pressed', String(b.dataset.tab === t));
  });
  drawLower();
  if (bridge !== 'up') return;
  if (t === 'tools') loadTools();
  else if (t === 'running') loadRunning();
  else if (t === 'artifacts') loadArtifacts();
  else if (t === 'changes') loadChanges();
  else if (t === 'goals') loadGoals();
}

function drawLower() {
  updateLowerBadges();
  if (lowerTab === 'tools') drawTools();
  else if (lowerTab === 'running') drawRunning();
  else if (lowerTab === 'artifacts') drawArtifacts();
  else if (lowerTab === 'changes') drawChanges();
  else drawGoals();
}

function emptyHint(icon, title, text) {
  // 还没连上时不要说“还没有”，那只是还没读到
  if (bridge !== 'up') return paintLower('');
  const art = icon
    ? `<span class="big">${GscUI.icon(icon)}</span>`
    : `<div class="ghost" aria-hidden="true">${[['book', 96, 150], ['pen', 130, 108], ['term', 74, 128]].map(([n, a, b]) => `<div><span>${GscUI.icon(n)}</span><i style="width:${a}px"></i><i style="width:${b}px"></i></div>`).join('')}</div>`;
  paintLower(`<div class="none">${art}<b>${title}</b><p>${text}</p></div>`);
}

function updateLowerBadges() {
  const setB = (id, count, isLive = false) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = count > 0 ? (count > 99 ? '99+' : String(count)) : '';
    el.classList.toggle('on', count > 0);
    el.classList.toggle('live', count > 0 && !!isLive);
  };
  setB('badge-tools', toolCache.length);
  setB('badge-running', runningCache.length, true);
  setB('badge-artifacts', artifactCache.length);
  setB('badge-changes', (window.__gscEnh?.getCheckpoints?.() || []).filter((c) => !c.reverted).length);
  setB('badge-goals', goalsCache.filter((g) => g.status === 'open').length);
}

// ----- 正在运行的命令：时钟和输出单独刷新，不重画整个列表 -----
const tails = new Map();
function tickClocks() {
  for (const el of lowerBody.querySelectorAll('[data-clock]')) {
    const t = fmtClock(Date.now() - Number(el.dataset.clock));
    if (el.textContent !== t) el.textContent = t;
  }
}
function fillTails() {
  for (const el of lowerBody.querySelectorAll('[data-tail]')) {
    const full = tails.get(el.dataset.tail);
    if (full == null) continue;
    const lines = Number(el.dataset.lines) || 0;
    const text = (lines ? full.split('\n').slice(-lines).join('\n') : full) || L('还没有输出', 'No output yet');
    if (el.dataset.text === text) continue;
    el.dataset.text = text;
    const box = el.closest('.term');
    const stick = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    el.textContent = text;
    if (box && stick) box.scrollTop = box.scrollHeight;
  }
}
async function pollTails() {
  if (bridge !== 'up' || document.hidden || (lowerTab !== 'running' && lowerTab !== 'tools')) return;
  await Promise.all(runningCache.slice(0, 4).map(async (j) => {
    try {
      const d = await apiGet('/running/tail', { id: j.id });
      tails.set(j.id, [d.out || '', d.err ? '[stderr]\n' + d.err : ''].filter(Boolean).join('\n').trim());
    } catch (e) {}
  }));
  for (const id of tails.keys()) if (!runningCache.some((j) => j.id === id)) tails.delete(id);
  fillTails();
}

// ----- 工具 -----
const toolKey = (it) => (it.at || '') + '|' + it.tool + '|' + (it.ms ?? '');
function toolRow(it) {
  const local = (v) => (window.__gscLang === 'en' && typeof translateToolLogTextToEn === 'function' ? translateToolLogTextToEn(v) : v);
  const d = GscUI.describeTool(it, L);
  const key = toolKey(it);
  const open = openRows.has(key);
  const note = { bad: L('失败', 'failed'), wait: L('等你确认', 'waiting for you'), deny: L('你拒绝了', 'denied by you') }[d.state];
  const took = it.ms >= 1000 || (it.ms > 0 && it.tool === 'run_cmd') ? L('，用时 ', ', ') + fmtTook(it.ms) : '';
  const raw = open
    ? `<div class="term"><s>${L('工具', 'Tool')}</s>${esc(it.tool)}${it.ms != null ? L('，', ', ') + fmtTook(it.ms) : ''}` +
      (it.args ? `<s>${L('参数', 'Arguments')}</s>${esc(it.args)}` : '') +
      `<s>${it.ok ? L('返回', 'Result') : L('错误', 'Error')}</s>${esc(local((it.ok ? it.result : it.error) || L('（无）', '(none)')))}</div>`
    : '';
  return `<div class="ev ${d.state === 'ok' ? '' : d.state}${open ? ' open' : ''}" data-key="${esc(key)}" data-ev="1" tabindex="0" role="button" aria-expanded="${open}" title="${esc(it.tool)}">` +
    `<span class="nd">${GscUI.icon(d.icon)}</span><div class="cut"><div class="kd num cut">${esc(d.title)}${note ? L('，', ', ') + `<b>${note}</b>` : ''}${took}</div><div class="wh cut">${esc(d.detail)}</div></div>` +
    `<div class="tm" title="${esc(it.at ? new Date(it.at).toLocaleString() : '')}">${timeOf(it.at)}</div>` +
    (d.error ? `<div class="er">${esc(local(d.error))}</div>` : '') + raw + '</div>';
}
function drawTools() {
  updateLowerBadges();
  const jobs = bridge === 'up' ? runningCache : [];
  if (!toolCache.length && !jobs.length) {
    return emptyHint('', L('还没有动静', 'Nothing yet'), L('Gemini 每调用一次工具，这条线上就多一个点：做了什么、花了多久、有没有出错。', 'Every tool call from Gemini adds a dot to this line: what it did, how long it took and whether it failed.'));
  }
  const running = jobs.map((j) => `<div class="ev run" data-key="job|${esc(j.id)}" data-goto="running" tabindex="0" role="button" title="${esc((j.cwd || '') + '\n' + (j.cmd || ''))}"><span class="nd">${GscUI.icon('term')}</span>` +
    `<div class="cut"><div class="kd">${L('正在运行', 'Running')}</div><div class="wh cut">${esc(j.cmd || L('(命令)', '(command)'))}</div></div><div class="tm" data-clock="${new Date(j.startedAt).getTime()}"></div>` +
    `<pre class="term" data-tail="${esc(j.id)}" data-lines="2">${L('正在读取输出…', 'Reading output…')}</pre></div>`).join('');
  paintLower((bridge === 'down' ? `<div class="sechd"><b>${L('断开前的记录', 'Before the connection was lost')}</b></div>` : '') + `<div class="rail">${running}${toolCache.map(toolRow).join('')}</div>`);
}

// ----- 运行 -----
function drawRunning() {
  const recent = window.__gscEnh?.getRecentBg() || [];
  if (!runningCache.length && !recent.length) {
    return emptyHint('run', L('没有正在运行的任务', 'Nothing is running'), L('命令运行时会显示在这里：已经跑了多久、最新的输出，也可以随时终止。', 'Running commands show up here with their elapsed time and latest output, and you can stop them.'));
  }
  const jobs = runningCache.map((j) => `<div class="job"><div class="job-h"><div><p>${L('已运行', 'Running for')}</p><span class="clock" data-clock="${new Date(j.startedAt).getTime()}"></span></div>` +
    `<button class="stop" type="button" data-kill="${esc(j.id)}" data-key="kill|${esc(j.id)}"><i></i>${L('终止', 'Stop')}</button></div>` +
    `<div class="term" title="${esc(j.cwd || '')}" tabindex="0" data-key="term|${esc(j.id)}"><span class="p">$</span> ${esc(j.cmd || L('(命令)', '(command)'))}\n<span data-tail="${esc(j.id)}">${L('正在读取输出…', 'Reading output…')}</span></div></div>`).join('');
  const done = recent.map((r) => {
    const key = 'bg|' + r.id;
    const open = openRows.has(key);
    const ok = r.status === 'done';
    const out = [r.outTail, r.errTail].filter(Boolean).join('\n').trim();
    const why = r.timedOut ? L('超时', 'Timed out') : L('退出码 ', 'Exit code ') + r.exitCode;
    return `<button class="ln" type="button" data-ev="1" data-key="${esc(key)}" aria-expanded="${open}" title="${esc(r.cmd || '')}"><span class="st${ok ? '' : ' bad'}">${GscUI.icon(ok ? 'ok' : 'x')}</span><span class="cut mono">${esc(r.cmd || '')}</span><span class="r">${ok ? '' : `<span class="bad-t">${L('失败', 'Failed')}</span>${L('，', ', ')}`}${fmtTook(r.ms)}</span></button>` +
      (open ? `<pre class="term ln-out">${ok ? '' : esc(why) + '\n'}${esc(out || L('没有输出', 'No output'))}</pre>` : '');
  }).join('');
  paintLower(jobs + (done ? `<div class="sechd"><b>${L('最近结束', 'Recently finished')}</b></div>${done}` : ''));
}
async function killJob(id) {
  const j = runningCache.find((x) => x.id === id);
  try {
    const r = await fetch(API + '/running/kill', { method: 'POST', headers: authHeaders({ 'content-type': 'application/json' }), body: JSON.stringify({ id }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    msg('已终止：' + String(j?.cmd || '').slice(0, 40));
    loadRunning();
  } catch (err) { msg('终止失败：' + err.message); }
}

// ----- 交付：图片显示缩略图，滚动到了才读取，缩小后留在内存里 -----
const thumbs = new Map(); // key -> blob url；'' 表示读不出来，用文件标记代替
const thumbQueue = [];
let thumbBusy = 0;
let thumbWatcher = null;
const thumbKey = (it) => it.path + '|' + (it.at || '');
function drawArtifacts() {
  if (!artifactCache.length) {
    return emptyHint('box', L('还没有成品', 'No outputs yet'), L('Gemini 推到侧栏的图片、表格和文档会收在这里，点一下就能打开。', 'Images, tables and documents that Gemini sends to the panel are kept here; click one to open it.'));
  }
  const cells = artifactCache.map((it, i) => {
    const key = thumbKey(it);
    const url = thumbs.get(key);
    const pic = url ? `<img src="${url}" alt="">` : GscUI.fileMark(it.name || it.path, it.kind);
    const fresh = Date.now() - new Date(it.at || 0).getTime() < 600000;
    return `<button class="shot" type="button" data-art="${i}" data-key="${esc(key)}" title="${esc(it.path + (it.note ? '\n' + it.note : '') + (it.at ? '\n' + new Date(it.at).toLocaleString() : ''))}">` +
      `<span class="pic"${it.kind === 'image' && url === undefined ? ` data-thumb="${i}"` : ''}>${pic}${fresh ? `<span class="new">${L('新', 'New')}</span>` : ''}</span><p class="cut">${esc(it.name || it.path)}</p></button>`;
  }).join('');
  paintLower(`<div class="sechd"><b>${L(artifactCache.length + ' 个成品', artifactCache.length + (artifactCache.length === 1 ? ' output' : ' outputs'))}</b><span class="num">${L('最新 ', 'Latest ')}${esc(fmtWhen(artifactCache[0].at))}</span></div><div class="shots">${cells}</div>`);
}
function watchThumbs() {
  thumbWatcher?.disconnect();
  thumbQueue.length = 0;
  thumbWatcher = new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (!en.isIntersecting) continue;
      thumbWatcher.unobserve(en.target);
      thumbQueue.push(en.target);
    }
    pumpThumbs();
  }, { root: lowerBody, rootMargin: '120px' });
  for (const el of lowerBody.querySelectorAll('[data-thumb]')) thumbWatcher.observe(el);
}
async function pumpThumbs() {
  if (thumbBusy >= 3) return;
  const el = thumbQueue.shift();
  if (!el) return;
  const it = artifactCache[Number(el.dataset.thumb)];
  if (!it || !el.isConnected) return pumpThumbs();
  thumbBusy++;
  const key = thumbKey(it);
  let url = '';
  try {
    const { blob } = await apiBinary(it.path);
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 320 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const small = await new Promise((r) => canvas.toBlob(r, 'image/webp', 0.82));
    if (small) url = URL.createObjectURL(small);
  } catch (e) {}
  if (thumbs.size >= 240) {
    const [old, oldUrl] = thumbs.entries().next().value;
    thumbs.delete(old);
    if (oldUrl) URL.revokeObjectURL(oldUrl);
  }
  thumbs.set(key, url);
  if (url && el.isConnected) {
    el.querySelector('.g')?.remove();
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    el.prepend(img);
    el.removeAttribute('data-thumb');
  }
  thumbBusy--;
  pumpThumbs();
}

// ----- 变更 -----
function changeBlocks(add, del) {
  const total = add + del;
  let a = total ? Math.round((5 * add) / total) : 0;
  if (add && !a) a = 1;
  if (del && a === 5) a = 4;
  return `<span class="blk" aria-hidden="true">${[0, 1, 2, 3, 4].map((i) => `<i class="${!total ? '' : i < a ? 'a' : 'd'}"></i>`).join('')}</span>`;
}
function checkpointRow(cp) {
  const base = String(cp.path || '').split('/').pop();
  let stat;
  if (cp.reverted) stat = L('已撤回', 'Undone');
  else if (cp.isDir) stat = cp.snapshotSkipped ? L('文件夹，没有存快照', 'Folder, no snapshot') : L(`文件夹，${cp.beforeFiles || 0} → ${cp.afterFiles || 0} 个文件`, `Folder, ${cp.beforeFiles || 0} → ${cp.afterFiles || 0} files`);
  else if (cp.isText) stat = `${cp.add > 0 ? `<b class="pl">+${Number(cp.add)}</b>` : ''}${cp.del > 0 ? `<b class="mi">−${Number(cp.del)}</b>` : ''}${changeBlocks(Number(cp.add) || 0, Number(cp.del) || 0)}${cp.existed ? '' : L('新建', 'New')}`;
  else stat = cp.existed ? L('已修改', 'Modified') : L('新建', 'Created');
  return `<div class="chg${cp.reverted ? ' gone' : ''}" title="${esc(cp.path + ' (' + cp.tool + ')')}">${GscUI.fileMark(base, cp.isDir ? 'dir' : 'text')}<div class="cut"><p class="cut">${cp.isDir ? esc(base) : GscUI.fileName(base)}</p><div class="st num">${stat}</div></div>` +
    `<button class="tb" type="button" data-cp="diff" data-id="${esc(cp.id)}" data-key="diff|${esc(cp.id)}">${L('看改动', 'View')}</button>` +
    (cp.reverted ? '' : cp.snapshotSkipped ? `<span class="r">${L('不能撤回', 'No undo')}</span>` : `<button class="tb quiet" type="button" data-cp="undo" data-id="${esc(cp.id)}" data-key="undo|${esc(cp.id)}">${L('撤回', 'Undo')}</button>`) + '</div>';
}
function drawChanges() {
  updateLowerBadges();
  const cps = window.__gscEnh?.getCheckpoints() || [];
  const seen = new Set();
  const moved = changeCache.filter((c) => c.path && !seen.has(c.path) && seen.add(c.path));
  if (!moved.length && !cps.length) {
    return emptyHint('diff', L('还没有文件变动', 'No file changes yet'), L('Gemini 改过的文件会列在这里，可以逐行看改动，也可以一键撤回。', 'Files changed by Gemini are listed here; view the changes line by line or undo them.'));
  }
  paintLower((cps.length ? `<div class="sechd"><b>${L('可以撤回的改动', 'Changes you can undo')}</b></div>${cps.map(checkpointRow).join('')}` : '') +
    (moved.length ? `<div class="sechd"><b>${L('刚刚变动的文件', 'Recently changed files')}</b></div>` + moved.map((c) => `<button class="ln" type="button" data-path="${esc(c.path)}" data-key="fs|${esc(c.path)}" title="${esc(c.path + '\n' + (c.ev === 'rename' ? L('新建、删除或改名', 'Created, deleted or renamed') : L('内容有变化', 'Content changed')))}">${GscUI.fileMark(c.path, 'text')}<span class="cut">${GscUI.fileName(c.path)}</span><span class="r">${timeOf(c.at)}</span></button>`).join('') : ''));
}

// ----- 目标 -----
function goalCard(g) {
  const now = Date.now();
  const done = g.status === 'done';
  const created = new Date(g.createdAt).getTime();
  const when = (t) => esc(fmtWhen(t));
  if (done) {
    const end = new Date(g.doneAt).getTime();
    return `<div class="goal done"><div class="ring">${GscUI.ring(1, 'var(--good)')}<span style="color:var(--good)">${GscUI.icon('ok')}</span></div><div><h4>${esc(g.title)}</h4><p>${L(`${when(end)} 完成，用时 ${fmtDur(end - created)}`, `Done ${when(end)}, took ${fmtDur(end - created)}`)}</p>${g.note ? `<p class="note" title="${esc(g.note)}">${esc(g.note)}</p>` : ''}</div></div>`;
  }
  const every = g.everyMs || 0;
  const next = every && g.nextAt ? new Date(g.nextAt).getTime() : 0;
  const left = next - now;
  let mid = `<span>${GscUI.icon('goal')}</span>`;
  if (next) {
    const min = Math.ceil(left / 60000);
    const [n, unit] = min >= 2880 ? [Math.round(min / 1440), L('天后', 'days')] : min >= 100 ? [Math.round(min / 60), L('小时后', 'hours')] : [min, L('分后', 'min')];
    mid = left <= 0 ? `<span><small>${L('马上', 'Now')}</small></span>` : `<span>${n}<small>${unit}</small></span>`;
  }
  const cycle = every ? L(`每 ${fmtEvery(every)}提醒一次`, `Every ${fmtEvery(every)}`) : L('没有定时提醒', 'No reminders');
  const wake = !every ? '' : !g.wakeText
    ? `<p class="warn">${L('到点只提醒你，不会叫醒对话', 'Reminds you only; the chat is not woken')}</p>`
    : autoWakeOn ? `<p>${L('到点会自动叫醒对话继续', 'Wakes the chat to continue when due')}</p>`
      : `<p class="warn">${L('唤醒已暂停，到点不会叫醒对话', 'Wake is paused, so the chat will not be woken')}</p>`;
  return `<div class="goal"><div class="ring">${GscUI.ring(next ? 1 - Math.max(0, left) / every : 0, 'var(--pri)')}${mid}</div><div><h4>${esc(g.title)}</h4>` +
    `<p>${cycle}${L('，已进行 ', ', running for ')}${fmtDur(now - created)}</p>${wake}` +
    `<p class="note">${next ? L('下次 ', 'Next: ') + when(next) + L('，', ', ') : ''}${L(when(created) + ' 开始', 'started ' + when(created))}</p>` +
    (g.note ? `<p class="note" title="${esc(g.note)}">${esc(g.note)}</p>` : '') +
    `<button class="tb" type="button" data-goal="${esc(g.id)}" data-key="goal|${esc(g.id)}">${L('标记完成', 'Mark done')}</button></div></div>`;
}
function drawGoals() {
  if (!goalsCache.length) {
    return emptyHint('goal', L('还没有目标', 'No goals yet'), L('让 Gemini 建立一个目标，它会按时间提醒，也可以到点自动回来继续做。', 'Ask Gemini to set a goal: it can remind you on a schedule and come back to continue on its own.'));
  }
  paintLower(goalsCache.map(goalCard).join(''));
}
async function completeGoal(id) {
  try {
    const r = await fetch(API + '/goals', {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ complete: id }),
    });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
    msg('目标已标记完成');
    await loadGoals();
  } catch (e) { msg('标记失败：' + e.message); }
}

// ----- 点击 -----
function openLowerItem(el) {
  const d = el.dataset;
  if (d.goto) return setLowerTab(d.goto);
  if (d.ev) {
    if (openRows.has(d.key)) openRows.delete(d.key); else openRows.add(d.key);
    return drawLower();
  }
  if (d.kill) return killJob(d.kill);
  if (d.art) { const it = artifactCache[Number(d.art)]; return it && showPath(it.path); }
  if (d.path) return showPath(d.path);
  if (d.goal) return completeGoal(d.goal);
  if (d.cp) {
    const cp = (window.__gscEnh?.getCheckpoints() || []).find((x) => x.id === d.id);
    if (cp) (d.cp === 'diff' ? window.__gscEnh.openCheckpointDiff : window.__gscEnh.revertCheckpoint)(cp);
  }
}
const LOWER_HIT = '[data-goto], [data-ev], [data-kill], [data-art], [data-path], [data-goal], [data-cp]';
lowerBody.addEventListener('click', (e) => {
  const el = e.target.closest(LOWER_HIT);
  // 在展开的输出里点选、复制文字时不要收起
  if (el && !e.target.closest('.ev:not(.run) .term')) openLowerItem(el);
});
lowerBody.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.ev')) { e.preventDefault(); openLowerItem(e.target); }
});

// ----- 读取 -----
async function loadRunning() {
  try {
    const before = runningCache.map((j) => j.id).join();
    const j = await apiGet('/running');
    runningCache = j.items || [];
    window.__gscEnh?.setRecentBg(j.recent || []);
    if (runningCache.map((x) => x.id).join() !== before) { renderLink(); pollTails(); }
    if (lowerTab === 'running') drawRunning();
    else if (lowerTab === 'tools') drawTools();
    updateLowerBadges();
  } catch (e) {}
}
async function loadList(path, params, set) {
  try {
    set((await apiGet(path, params)).items || []);
    updateLowerBadges();
    return true;
  } catch (e) { return false; }
}
async function loadChanges() { if (await loadList('/changes', { limit: 80 }, (v) => { changeCache = v; }) && lowerTab === 'changes') drawChanges(); }
async function loadTools() { if (await loadList('/tools', { limit: 120 }, (v) => { toolCache = v; }) && lowerTab === 'tools') drawTools(); }
async function loadArtifacts() { if (await loadList('/artifacts', { limit: 120 }, (v) => { artifactCache = v; }) && lowerTab === 'artifacts') drawArtifacts(); }
async function loadGoals() { if (await loadList('/goals', {}, (v) => { goalsCache = v; }) && lowerTab === 'goals') drawGoals(); }

document.querySelectorAll('#lowerTabs .lt').forEach((b) => { b.onclick = () => setLowerTab(b.dataset.tab); });

// 底部面板折叠与拖拽调高（宽面板下两栏并排，这两项不显示）
(() => {
  const collapseBtn = document.getElementById('lowerCollapse');
  const splitter = document.getElementById('lowerSplitter');
  const browseEl = document.getElementById('browse');
  const setHeight = (h) => {
    lowerEl.style.flex = `0 1 ${Math.round(h)}px`;
    filesEl.style.flexBasis = '0';
  };
  try {
    const saved = Number(localStorage.getItem('gsc_lower_h'));
    if (saved > 0) setHeight(saved);
  } catch {}
  if (collapseBtn) {
    collapseBtn.onclick = () => {
      const off = lowerEl.classList.toggle('collapsed');
      collapseBtn.setAttribute('aria-expanded', String(!off));
    };
  }
  splitter?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = lowerEl.getBoundingClientRect().height;
    const maxH = Math.max(180, browseEl.getBoundingClientRect().height * 0.72);
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add('drag');
    const onMove = (ev) => setHeight(Math.max(120, Math.min(maxH, startH + (startY - ev.clientY))));
    const onUp = () => {
      splitter.classList.remove('drag');
      splitter.removeEventListener('pointermove', onMove);
      try { localStorage.setItem('gsc_lower_h', String(Math.round(lowerEl.getBoundingClientRect().height))); } catch {}
    };
    splitter.addEventListener('pointermove', onMove);
    splitter.addEventListener('lostpointercapture', onUp, { once: true });
  });
})();

const whileUp = (fn, ms) => setInterval(() => { if (bridge === 'up') fn(); }, ms);
whileUp(loadTools, 20000);
whileUp(loadGoals, 20000);
whileUp(loadRunning, 2000);
whileUp(loadChanges, 15000);
whileUp(loadTunnelState, 15000);
whileUp(pollTails, 1500);
setInterval(tickClocks, 1000);
setInterval(() => { if (lowerTab === 'goals' && goalsCache.length) drawGoals(); }, 5000);

document.getElementById('qrefresh')?.addEventListener('click', renderQuota);
setInterval(renderQuota, 900000);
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
    for (const b of themeBtns) {
      b.classList.toggle('on', b.dataset.setTheme === theme);
      b.setAttribute('aria-pressed', String(b.dataset.setTheme === theme));
    }
  }
  let initTheme = 'light';
  try {
    initTheme = localStorage.getItem('gsc_theme') || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  } catch {}
  applyTheme(initTheme);
  for (const b of themeBtns) {
    b.querySelector('.thumb').innerHTML = GscUI.themeThumb(b.dataset.setTheme === 'dark');
    b.onclick = () => applyTheme(b.dataset.setTheme);
  }

  const I18N = {
    zh: {
      ws_switch: '切换', ws_none: '工作区', ws_recent: '最近用过', ws_input: '工作区路径', ws_ph: '粘贴其他文件夹路径',
      link_label: '连接状态', quota_loading: '读取额度…', quota_refresh: '刷新额度',
      pm_prefix: '权限', pm_read: '只读', pm_write: '工作区', pm_full: '完全',
      cmd_mode_prefix: '命令', cmd_quick_auto: '自动', cmd_quick_every: '逐条', cmd_quick_full: '不审批',
      auto_wake: '唤醒', local_web: '网站',
      quick_label: '快捷命令', more_cmds: '更多', cat_chat: '对话', cat_content: '内容', cat_tools: 'MCP',
      btn_pack_new: '交接新开', btn_handoff: '生成交接', hint_handoff: '打包项目上下文，先预览再用', btn_new_chat: '新建对话', hint_new_chat: '不带上下文，从空白开始',
      btn_copy_reply: '复制回复', btn_copy_code: '复制代码', hint_copy_code: '只要回复里最新一段代码', btn_save_img: '保存新图', hint_save_img: '保存最新生成的图，不耗额度',
      btn_call_mcp: '调用 MCP', btn_retry_at: '补 @ 重发', hint_retry_at: '给上一条提问补上 @ 再发一次',
      tab_tools: '工具', tab_running: '运行', tab_artifacts: '交付', tab_changes: '变更', tab_goals: '目标', lower_toggle: '折叠或展开',
      view_back: '返回', view_send: '发给对话', view_reveal: '在文件夹中定位', view_open: '打开',
      web_url: '网址', web_go: '访问', web_source: '看源码', web_refresh: '刷新网页', web_tab: '在新标签页打开', toast_close: '关闭提示',
      cfg_title: '设置', cfg_close: '返回', cfg_tab_bridge: '连接', cfg_tab_tunnel: '隧道', cfg_tab_access: '授权', cfg_tab_display: '界面',
      cfg_note_save: '改完要点“测试并保存”才生效。', cfg_note_live: '点按后立即生效。', cfg_note_tunnel: '让网页里的 Gemini 找到这台电脑。点选后立即生效。',
      cfg_url: '本地桥地址', cfg_token: '访问令牌（运行 setup.mjs 时生成）', cfg_mention: '唤醒前缀', cfg_save: '测试并保存',
      tunnel_mode_off: '关闭', tunnel_hint_off: '停止由本地桥管理的隧道', tunnel_mode_keep: '保持开启', tunnel_hint_keep: '关掉浏览器也继续运行', tunnel_mode_auto: '随浏览器自动', tunnel_hint_auto: '打开侧栏时启动，Chrome 全部关闭后停止', tunnel_restart: '重启隧道',
      cfg_shot_perm: '允许截取标签页', cfg_shot_help: 'Gemini 需要看网页时才会用到', cfg_oauth_section: '撤销全部授权', cfg_oauth_help: '之后 Gemini 要重新授权才能用工具', cfg_revoke: '撤销',
      cfg_theme_label: '主题', theme_light: '浅色', theme_dark: '深色', cfg_lang_label: '界面语言',
    },
    en: {
      ws_switch: 'Switch', ws_none: 'Workspace', ws_recent: 'Recent', ws_input: 'Workspace path', ws_ph: 'Paste another folder path',
      link_label: 'Connection status', quota_loading: 'Reading quota…', quota_refresh: 'Refresh quota',
      pm_prefix: 'Access', pm_read: 'Read', pm_write: 'Write', pm_full: 'Full',
      cmd_mode_prefix: 'Ask first', cmd_quick_auto: 'Auto', cmd_quick_every: 'Every', cmd_quick_full: 'Never',
      auto_wake: 'Wake', local_web: 'Web',
      quick_label: 'Quick', more_cmds: 'More', cat_chat: 'Chat', cat_content: 'Reply', cat_tools: 'MCP',
      btn_pack_new: 'Pack & New', btn_handoff: 'Build handoff', hint_handoff: 'Pack the project context and preview it', btn_new_chat: 'New chat', hint_new_chat: 'Start blank, without context',
      btn_copy_reply: 'Copy Reply', btn_copy_code: 'Copy code', hint_copy_code: 'Only the latest code block in the reply', btn_save_img: 'Save new image', hint_save_img: 'Save the latest generated image, no quota used',
      btn_call_mcp: 'Call MCP', btn_retry_at: 'Resend with @', hint_retry_at: 'Add @ to your last prompt and send it again',
      tab_tools: 'Tools', tab_running: 'Active', tab_artifacts: 'Outputs', tab_changes: 'Diffs', tab_goals: 'Goals', lower_toggle: 'Collapse or expand',
      view_back: 'Back', view_send: 'Send to chat', view_reveal: 'Show in folder', view_open: 'Open',
      web_url: 'Web address', web_go: 'Go', web_source: 'Source', web_refresh: 'Refresh page', web_tab: 'Open in a new tab', toast_close: 'Dismiss',
      cfg_title: 'Settings', cfg_close: 'Back', cfg_tab_bridge: 'Connection', cfg_tab_tunnel: 'Tunnel', cfg_tab_access: 'Permissions', cfg_tab_display: 'Display',
      cfg_note_save: 'Changes take effect after Test & Save.', cfg_note_live: 'Applies as soon as you click.', cfg_note_tunnel: 'Lets Gemini on the web find this computer. Applies as soon as you choose.',
      cfg_url: 'Local bridge address', cfg_token: 'Access token (created by setup.mjs)', cfg_mention: 'Mention prefix', cfg_save: 'Test & Save',
      tunnel_mode_off: 'Off', tunnel_hint_off: 'Stops the tunnel managed by the bridge', tunnel_mode_keep: 'Keep on', tunnel_hint_keep: 'Keeps running after the browser closes', tunnel_mode_auto: 'Auto (browser session)', tunnel_hint_auto: 'Starts with the side panel, stops after Chrome fully closes', tunnel_restart: 'Restart tunnel',
      cfg_shot_perm: 'Allow tab screenshots', cfg_shot_help: 'Used only when Gemini needs to see a page', cfg_oauth_section: 'Revoke all authorizations', cfg_oauth_help: 'Gemini must authorize again before using tools', cfg_revoke: 'Revoke',
      cfg_theme_label: 'Theme', theme_light: 'Light', theme_dark: 'Dark', cfg_lang_label: 'Language',
    },
  };

  const TITLES = {
    zh: {
      wsName: '切换工作区',
      cfgToggle: '设置',
      autoWakeBtn: '自动唤醒总开关（目标提醒 / 后台任务完成）',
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
      viewback: '返回文件列表',
      viewopen: '用默认程序打开',
      viewreveal: '在资源管理器中定位',
      cfgClose: '返回',
      lowerSplitter: '上下拖动调整高度',
      lowerCollapse: '折叠 / 展开底部面板',
      viewsend: '把当前文件或路径发到对话框',
      webrefresh: '刷新网页',
      webtab: '在浏览器新标签页打开',
    },
    en: {
      wsName: 'Switch workspace',
      cfgToggle: 'Settings',
      autoWakeBtn: 'Auto-wake master switch (goal reminders / background job completion)',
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
      viewback: 'Back to files',
      viewopen: 'Open with the default app',
      viewreveal: 'Show in the file manager',
      cfgClose: 'Back',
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
      full: 'Never: no approval prompts (key isolation and permission tiers still apply)',
    },
  };
  const CMD_POLICY_TITLE = {
    zh: '命令确认策略：逐条确认 / 自动（仅高危）/ 不审批',
    en: 'When to ask before a command: Every command / Auto (high-risk only) / Never',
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
    for (const b of langBtns) {
      b.classList.toggle('on', b.dataset.setLang === l);
      b.setAttribute('aria-pressed', String(b.dataset.setLang === l));
    }
    window.__gscEnh?.refreshPreviewActionsLang?.();
    window.__gscEnh?.refreshApprovalsLang?.();
    window.__gscEnh?.refreshPreviewPageLang?.();
    if (typeof renderAutoWake === 'function') renderAutoWake();
    if (typeof renderTunnel === 'function') renderTunnel();
    if (typeof renderChips === 'function') renderChips();
    if (typeof checkMcpDrop === 'function' && convCache) checkMcpDrop();
    renderOffline(true);
    renderQuotaTime();
    if (typeof drawQuota === 'function') drawQuota();
    if (typeof drawLower === 'function') drawLower();
    if (!isInit && bridge === 'up') renderFiles();
    window.__gscFitQuick?.();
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
    for (const btn of cmdPolicyBtns) {
      btn.classList.toggle('on', btn.dataset.cmdMode === m);
      btn.setAttribute('aria-pressed', String(btn.dataset.cmdMode === m));
    }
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
      cfgShotPerm.setAttribute('aria-checked', String(granted));
      cfgShotState.textContent = '';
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

  // 四段都在同一页里，按名字滚到对应的一段
  const cfgPanes = Array.from(document.querySelectorAll('[data-cfg-pane]'));
  function showCfgTab(name) {
    const pane = cfgPanes.find((p) => p.dataset.cfgPane === name) || cfgPanes[0];
    const box = pane?.parentElement;
    if (box) box.scrollTop = pane === cfgPanes[0] ? 0 : pane.offsetTop - box.offsetTop;
  }

  let cfgReturnTo = null;
  function openCfg(section) {
    if (!cfgCard) return;
    if (!cfgCard.classList.contains('on')) {
      cfgReturnTo = document.activeElement;
      if (cfgUrl) cfgUrl.value = API.replace(/\/api$/, '');
      if (cfgToken) cfgToken.value = TOKEN;
      if (cfgMention) cfgMention.value = MCP_MENTION;
      cfgCard.classList.add('on');
    }
    showCfgTab(section || 'bridge');
    cfgClose?.focus({ preventScroll: true });
    if (bridge === 'up') loadTunnelState();
    refreshShotPermission();
  }
  function closeCfg() {
    cfgCard?.classList.remove('on');
    if (cfgReturnTo?.isConnected) cfgReturnTo.focus({ preventScroll: true });
    cfgReturnTo = null;
  }
  window.__gscOpenSettings = openCfg;

  if (cfgToggle) cfgToggle.onclick = () => openCfg('bridge');
  if (cfgClose) cfgClose.onclick = closeCfg;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !cfgCard?.classList.contains('on')) return;
    e.preventDefault();
    closeCfg();
  });

  // 状态灯同时是快捷入口：MCP → 连接设置，隧道 → 隧道设置
  function bindStatusShortcut(id, tab) {
    const el = document.getElementById(id);
    if (!el) return;
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    const go = () => openCfg(tab);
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
      if (!tok) { msg(L('请先填写访问令牌', 'Enter the access token first')); return; }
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

  // 令牌读出来之后才发第一个请求；连上后由 setBridge('up') 统一读取各个列表
  async function start() {
    if (TOKEN) {
      chrome.runtime.sendMessage({ type: 'gsc-tunnel-activate' }).catch(() => {});
      try {
        chrome.runtime.sendMessage({ type: 'gsc-reinject' }, (res) => {
          if (chrome.runtime.lastError) return;
          if (res && res.ok === false && Array.isArray(res.errors) && res.errors.length) {
            msg(L('页面脚本注入失败：', 'Page script injection failed: ') + res.errors[0]);
          }
        });
      } catch (e) {}
      await probeBridge();
    }
    connectPanelEvents();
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
    start();
  }).catch(() => {});
})();

renderQuota();
