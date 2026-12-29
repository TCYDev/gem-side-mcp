#!/usr/bin/env node
/**
 * GemSideMCP — Local Workspace MCP Server & Side Panel Sidecar (Zero npm deps, Node >= 20)
 * - Remote MCP: Streamable HTTP (POST /mcp) with OAuth 2.1 + PKCE
 * - Zero CDP / debugging port: 100% Chrome Side Panel Extension RPC
 */
import http from 'node:http';
import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCheckpointManager, createPanelFocus, buildHandoff, createApprovalGate } from './enhancements.mjs';
import { createTunnelManager } from './tunnel_manager.mjs';
import { systemBin, trustedEnv, findTailscale } from './trusted_bin.mjs';
import { createKeySandbox } from './key_sandbox.mjs';
import { createInterface } from 'node:readline';

// Glama (and other stdio-only MCP clients) run the server through a stdio proxy.
// Keep stdout reserved for JSON-RPC and send diagnostics to stderr in that mode.
const STDIO_MODE = process.argv.includes('--stdio') || process.env.MCP_TRANSPORT === 'stdio';
if (STDIO_MODE) {
  console.log = (...args) => console.error(...args);
  console.info = (...args) => console.error(...args);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DATA_DIR = path.resolve(process.env.MCP_DATA_DIR || path.join(ROOT, 'data'));
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
const UI_LANG_FILE = path.join(DATA_DIR, 'ui_lang.txt');
let UI_LANG = 'zh';
try { if (fs.readFileSync(UI_LANG_FILE, 'utf8').trim() === 'en') UI_LANG = 'en'; } catch {}
function uiT(zh, en) { return UI_LANG === 'en' ? en : zh; }
function setUiLang(lang) {
  const l = lang === 'en' ? 'en' : (lang === 'zh' ? 'zh' : '');
  if (!l || l === UI_LANG) return;
  UI_LANG = l;
  try { fs.writeFileSync(UI_LANG_FILE, l + '\n', 'utf8'); } catch {}
}

try {
  const envFile = path.join(ROOT, '.env');
  if (fs.existsSync(envFile)) {
    for (const rawLine of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!(k in process.env)) process.env[k] = v;
    }
  }
} catch {}

const HOST = process.env.MCP_HOST || '127.0.0.1';
const PORT = Number(process.env.MCP_PORT || 8768);
const SIDECAR_PORT = Number(process.env.MCP_SIDECAR_PORT || PORT + 1);
const PREVIEW_PORT = Number(process.env.MCP_PREVIEW_PORT || SIDECAR_PORT + 1);
const PYTHON = process.env.MCP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

const expandHome = (p) => String(p || '').replace(/^~(?=$|[\\/])/, os.homedir());
let WORKSPACE = (() => {
  try {
    const t = fs.readFileSync(path.join(DATA_DIR, 'workspace.txt'), 'utf8').trim();
    if (t) return path.resolve(expandHome(t));
  } catch {}
  const fallback = path.join(os.homedir(), 'GemSideMCP-workspace');
  const dir = path.resolve(expandHome(process.env.MCP_WORKSPACE || fallback));
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  return dir;
})();
const PUBLIC_URL = (process.env.MCP_PUBLIC_URL || `http://${HOST}:${PORT}`).replace(/\/$/, '');
const MAX_LOG = 2000;
const CREATE_NO_WINDOW = 0x08000000;

/** 让命令里的 powershell/pwsh 以隐藏、非交互模式运行，结束即退出 */
function hidePowerShell(cmd) {
  return String(cmd)
    .replace(/\b(powershell(?:\.exe)?|pwsh(?:\.exe)?)\b/gi, (m) => m + ' -NoProfile -NonInteractive -WindowStyle Hidden')
    .replace(/\s-NoExit\b/gi, '');
}

/** 结束整棵进程树（超时或残留子进程） */
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      const k = spawn(systemBin('taskkill'), ['/T', '/F', '/PID', String(pid)], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => {});
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch {} }
    }
  } catch {}
}

const RUN_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'gsc-run-'));
const SERVER_NAME = 'gem-side-mcp';
const PREVIEW_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; form-action 'self'; frame-src 'self' data: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; sandbox allow-scripts allow-same-origin allow-forms allow-modals";
const PREVIEW_SAVE_HELPER = `(function () {
  var current = document.currentScript;
  if (current) {
    var encodedPage = current.getAttribute('data-gsc-page');
    if (encodedPage) {
      try { window.__GSC_PAGE_PATH__ = decodeURIComponent(encodedPage); } catch (e) { window.__GSC_PAGE_PATH__ = encodedPage; }
    }
  }
  if (window.GSC && typeof window.GSC.saveCurrentPage === 'function') return;
  var gscLang = 'zh';
  try {
    var gscLangParam = new URLSearchParams(location.search || '').get('lang');
    if (gscLangParam === 'en') gscLang = 'en';
  } catch (e) {}
  function gscT(zh, en) { return gscLang === 'en' ? en : zh; }
  try {
    window.addEventListener('message', function (ev) {
      var d = ev && ev.data;
      if (!d || d.type !== 'gsc-lang') return;
      gscLang = d.lang === 'en' ? 'en' : 'zh';
    });
  } catch (e) {}
  function trimText(v) { return String(v == null ? '' : v).trim(); }
  function associatedLabelText(el) {
    var direct = trimText(el.getAttribute('data-label') || el.getAttribute('aria-label'));
    if (direct) return direct.slice(0, 300);
    var labelledby = trimText(el.getAttribute('aria-labelledby'));
    if (labelledby) {
      var parts = labelledby.split(' ');
      var texts = [];
      for (var i = 0; i < parts.length; i++) {
        if (!parts[i]) continue;
        var node = document.getElementById(parts[i]);
        if (node) { var t = trimText(node.innerText || node.textContent); if (t) texts.push(t); }
      }
      if (texts.length) return texts.join(' ').slice(0, 300);
    }
    if (el.labels && el.labels.length) {
      for (var j = 0; j < el.labels.length; j++) {
        var lt = trimText(el.labels[j].innerText || el.labels[j].textContent);
        if (lt) return lt.slice(0, 300);
      }
    }
    if (el.closest) {
      var wrap = el.closest('label');
      if (wrap && wrap !== el) {
        var wt = trimText(wrap.innerText || wrap.textContent);
        if (wt) return wt.slice(0, 300);
      }
    }
    var own = trimText(el.innerText || el.textContent);
    if (own) return own.slice(0, 300);
    var v = el.getAttribute('value');
    if (v !== null && trimText(v) !== '' && trimText(v) !== 'on') return trimText(v).slice(0, 300);
    return '';
  }
  function dataValueOf(el) {
    var known = ['data-gsc-id', 'data-id', 'data-item-id', 'data-key', 'data-value', 'data-slug', 'data-name', 'data-path', 'data-index', 'data-row', 'data-ref'];
    for (var i = 0; i < known.length; i++) {
      var v = el.getAttribute(known[i]);
      if (v !== null && trimText(v) !== '') return trimText(v);
    }
    var ds = el.dataset || {};
    for (var k in ds) {
      if (!Object.prototype.hasOwnProperty.call(ds, k)) continue;
      var dv = trimText(ds[k]);
      if (dv) return dv;
    }
    return '';
  }
  function identifierOf(el) {
    var id = trimText(el.id);
    if (id) return id.slice(0, 300);
    var name = trimText(el.getAttribute('name'));
    if (name) return name.slice(0, 300);
    var val = el.getAttribute('value');
    if (val !== null && trimText(val) !== '' && trimText(val) !== 'on') return trimText(val).slice(0, 300);
    var data = dataValueOf(el);
    if (data) return data.slice(0, 300);
    var label = associatedLabelText(el);
    if (label) return label.slice(0, 300);
    return '';
  }
  function collectDefaultState() {
    var seen = new Set();
    var selected = [];
    var nodes = document.querySelectorAll('[data-selected="true"], [aria-selected="true"], [aria-checked="true"], .selected, input:checked, option:checked');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (seen.has(el)) continue;
      seen.add(el);
      selected.push({ id: identifierOf(el), label: associatedLabelText(el) });
    }
    var controls = [];
    var fields = document.querySelectorAll('input, textarea, select');
    for (var j = 0; j < fields.length; j++) {
      var f = fields[j];
      if (!f.name && !f.id) continue;
      if (f.type === 'file' || f.type === 'password') continue;
      var val = (f.type === 'checkbox' || f.type === 'radio') ? (f.checked ? (f.value || true) : false) : String(f.value || '').slice(0, 2000);
      controls.push({ name: f.name || f.id, type: f.type || String(f.tagName || '').toLowerCase(), value: val });
    }
    return { selected: selected, controls: controls };
  }
  function showToast(message, ok) {
    try {
      var el = document.getElementById('__gsc_save_toast');
      if (!el) {
        el = document.createElement('div');
        el.id = '__gsc_save_toast';
        el.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;max-width:80vw;padding:8px 12px;border-radius:8px;font:12px/1.5 system-ui,sans-serif;color:#fff;box-shadow:0 2px 12px rgba(0,0,0,.3)';
        (document.body || document.documentElement).appendChild(el);
      }
      el.style.background = ok ? '#1f7a3f' : '#a33';
      el.textContent = message;
      clearTimeout(el.__gscTimer);
      el.__gscTimer = setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 4000);
    } catch (e) {}
  }
  async function saveCurrentPage(input, extraOpts) {
    var opts = {};
    var directPayloadSet = false;
    var directPayload;
    if (extraOpts && typeof extraOpts === 'object') {
      opts = extraOpts;
      if (input !== undefined && input !== null) { directPayload = input; directPayloadSet = true; }
    } else if (input && typeof input === 'object' && !Array.isArray(input)) {
      var keys = Object.keys(input);
      var reserved = ['state', 'payload', 'includeHtml', 'includeText', 'onSaved', 'notify'];
      var looksLikeOptions = false;
      for (var i = 0; i < keys.length; i++) {
        if (reserved.indexOf(keys[i]) !== -1) { looksLikeOptions = true; break; }
      }
      if (looksLikeOptions) opts = input; else { directPayload = input; directPayloadSet = true; }
    } else if (input !== undefined && input !== null) {
      directPayload = input;
      directPayloadSet = true;
    }
    var payloadSet = directPayloadSet || (Object.prototype.hasOwnProperty.call(opts, 'payload') && opts.payload !== undefined);
    var payload = directPayloadSet ? directPayload : opts.payload;
    var state = opts.state;
    if (state === undefined && typeof window.gscGetPageState === 'function') {
      try { state = await window.gscGetPageState(); } catch (e) { state = { error: String(e) }; }
    }
    if (!payloadSet && state === undefined) state = collectDefaultState();
    var page = window.__GSC_PAGE_PATH__ || (location.pathname.indexOf('/preview/') === 0 ? location.pathname.slice(9) : location.pathname);
    try { page = decodeURIComponent(page); } catch (e) {}
    var html = '';
    try {
      var clone = document.documentElement ? document.documentElement.cloneNode(true) : null;
      if (clone) {
        var injected = clone.querySelectorAll('[data-gsc-preview-helper]');
        for (var h = 0; h < injected.length; h++) { if (injected[h].parentNode) injected[h].parentNode.removeChild(injected[h]); }
        var toastEl = clone.querySelector('#__gsc_save_toast');
        if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
        html = clone.outerHTML;
      }
    } catch (e2) {
      html = document.documentElement ? document.documentElement.outerHTML : '';
    }
    var body = {
      page: page,
      title: (document.title || '').slice(0, 500),
      html: opts.includeHtml === false ? undefined : html,
      htmlOmitted: opts.includeHtml !== false && html.length > 2000000 ? true : undefined,
      notify: opts.notify !== false,
      lang: gscLang,
    };
    if (payloadSet) body.payload = payload;
    if (state !== undefined) body.state = state;
    if (body.htmlOmitted) delete body.html;
    var result;
    try {
      var res = await fetch('/preview/__gsc_save', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      try { result = await res.json(); } catch (e3) { result = { ok: false, error: 'HTTP ' + res.status }; }
    } catch (e4) {
      result = { ok: false, error: String(e4) };
    }
    if (result && result.ok) {
      if (gscLang === 'en') {
        var extraEn = '';
        if (result.notified) extraEn = ', Gemini notified';
        else if (result.notify_skipped === 'auto_wake_off') extraEn = ' (auto-wake off; Gemini not notified)';
        else if (result.notify_skipped === 'no_panel') extraEn = ' (Side Panel not connected; Gemini not notified)';
        else if (result.notify_error) extraEn = ' (could not notify Gemini)';
        showToast('Saved current page content → ' + (result.path || '') + extraEn + (result.htmlPath ? ' (also ' + result.htmlPath + ')' : ''), true);
      } else {
        var extra = '';
        if (result.notified) extra = '，已通知 Gemini';
        else if (result.notify_skipped === 'auto_wake_off') extra = '（自动唤醒已关闭，未通知 Gemini）';
        else if (result.notify_skipped === 'no_panel') extra = '（侧栏未连接，未通知 Gemini）';
        else if (result.notify_error) extra = '（未能通知 Gemini）';
        showToast('已保存当前页面内容 → ' + (result.path || '') + extra + (result.htmlPath ? '（另有 ' + result.htmlPath + '）' : ''), true);
      }
    } else {
      showToast(gscT('保存失败：', 'Save failed: ') + ((result && result.error) || gscT('未知错误', 'unknown error')), false);
    }
    if (typeof opts.onSaved === 'function') { try { opts.onSaved(result); } catch (e5) {} }
    return result;
  }
  window.GSC = Object.assign({}, window.GSC || {}, { saveCurrentPage: saveCurrentPage });
})();`;
const SERVER_VERSION = '1.0.37';
const log = (...a) => console.log(new Date().toISOString(), ...a);
// Paths run_cmd children may read but never modify: the bridge code, the repo
// it was started from, the Node runtime running it, plus MCP_PROTECT_PATHS
// (e.g. a launcher script directory). The browser extension's own source and
// storage directories are discovered from its Origin once the side panel
// connects. Set MCP_SANDBOX_DEFAULT_PROTECT=0 to skip the built-in defaults.
const SANDBOX_WRITE_PROTECT = (() => {
  const out = [];
  if (process.env.MCP_SANDBOX_DEFAULT_PROTECT !== '0') {
    out.push(HERE);
    try {
      const pj = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
      if (pj && pj.name === 'gem-side-mcp' && path.resolve(ROOT, 'server') === HERE) out.push(ROOT);
    } catch {}
    out.push(path.dirname(process.execPath));
    // macOS: a Homebrew-installed tailscale lives in a user-writable prefix.
    if (process.platform === 'darwin') {
      const ts = findTailscale();
      if (ts) { out.push(ts); try { out.push(path.dirname(fs.realpathSync(ts))); } catch {} }
    }
  }
  for (const p of String(process.env.MCP_PROTECT_PATHS || '').split(path.delimiter)) {
    const t = p.trim();
    if (t) out.push(path.resolve(expandHome(t)));
  }
  return out;
})();
const keySandbox = createKeySandbox({
  dataDir: DATA_DIR,
  writeProtect: SANDBOX_WRITE_PROTECT,
  log: (...a) => log('[key-sandbox]', ...a),
  onChange: (st) => { try { pushEvent('sandbox', { ready: st.ready, error: st.error, warnings: st.warnings.length }); } catch {} },
});
function cleanChildEnv() {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^MCP_(CLIENT_SECRET|AUTH_PIN|SIDECAR_TOKEN|TOKEN|SECRET)$/i.test(k)) continue;
    out[k] = v;
  }
  return out;
}
process.on('uncaughtException', (e) => log('uncaughtException:', e?.stack || e));
process.on('unhandledRejection', (e) => log('unhandledRejection:', e?.stack || e));

// ---------- 凭据 ----------
function loadOrCreate(file, prefix) {
  try {
    const t = fs.readFileSync(path.join(DATA_DIR, file), 'utf8').trim();
    if (t) return t;
  } catch {}
  const t = prefix + randomBytes(24).toString('hex');
  fs.writeFileSync(path.join(DATA_DIR, file), t + '\n', { encoding: 'utf8', mode: 0o600 });
  return t;
}
const CLIENT_ID = process.env.MCP_CLIENT_ID || loadOrCreate('client_id.txt', 'gemini-local-');
const CLIENT_SECRET = process.env.MCP_CLIENT_SECRET || loadOrCreate('client_secret.txt', 'secret_');

// 本机授权码：OAuth 同意页必须输入，避免任何公网访问者自助授权
function loadOrCreatePin() {
  try {
    const t = fs.readFileSync(path.join(DATA_DIR, 'auth_pin.txt'), 'utf8').trim();
    if (t) return t;
  } catch {}
  const t = 'p_' + randomBytes(6).toString('hex');
  fs.writeFileSync(path.join(DATA_DIR, 'auth_pin.txt'), t + '\n', { encoding: 'utf8', mode: 0o600 });
  return t;
}
const AUTH_PIN = process.env.MCP_AUTH_PIN || loadOrCreatePin();

// DCR 动态注册客户端：一客户端一密钥 + 回调白名单
const CLIENTS_FILE = path.join(DATA_DIR, 'clients.json');
const clients = new Map();
try {
  for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(CLIENTS_FILE, 'utf8')))) clients.set(k, v);
} catch {}
function saveClients() {
  try { fs.writeFileSync(CLIENTS_FILE, JSON.stringify(Object.fromEntries(clients)), { encoding: 'utf8', mode: 0o600 }); } catch {}
}
function clientSecretOf(cid) {
  if (!cid) return null;
  if (cid === CLIENT_ID) return CLIENT_SECRET;
  const c = clients.get(cid);
  return c ? c.secret : null;
}
function clientRedirectsOf(cid) {
  if (cid === CLIENT_ID) return null;
  const c = clients.get(cid);
  return c ? (c.redirectUris || []) : null;
}
function isAllowedRedirectUri(uri) {
  let u;
  try { u = new URL(String(uri || '')); } catch { return false; }
  if (u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (u.protocol === 'https:' && (host === 'gemini.google.com' || host === 'oauth-redirect.googleusercontent.com')) return true;
  if ((u.protocol === 'http:' || u.protocol === 'https:') && (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1')) return true;
  return false;
}
function clientRedirectAllowed(cid, uri) {
  if (!uri) return false;
  const allowed = clientRedirectsOf(cid);
  if (allowed === null) return isAllowedRedirectUri(uri);
  if (!Array.isArray(allowed) || !allowed.length) return false;
  return allowed.includes(uri);
}
const registerTimes = [];
function secretEquals(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  try { return timingSafeEqual(ba, bb); } catch { return false; }
}
const pinFailures = new Map();
function pinFailuresFor(cid) {
  const key = String(cid || 'unknown').slice(0, 160);
  const now = Date.now();
  const arr = (pinFailures.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
  if (arr.length) pinFailures.set(key, arr); else pinFailures.delete(key);
  return { key, arr };
}
function pinRateLimited(cid) { return pinFailuresFor(cid).arr.length >= 10; }
function recordPinFailure(cid) {
  const { key, arr } = pinFailuresFor(cid);
  arr.push(Date.now());
  pinFailures.set(key, arr);
  if (pinFailures.size > 500) {
    const now = Date.now();
    for (const [k, v] of pinFailures) if (!v.some((t) => now - t < 10 * 60 * 1000)) pinFailures.delete(k);
  }
}

// ---------- 令牌持久化（重启不掉线） ----------
const TOKEN_FILE = path.join(DATA_DIR, 'tokens.json');
const codes = new Map();
const tokens = (() => {
  try {
    const j = JSON.parse(fs.readFileSync(TOKEN_FILE, 'utf8'));
    return new Map(Object.entries(j).filter(([, e]) => e.expires > Date.now()));
  } catch {
    return new Map();
  }
})();
// 兼容旧版 refresh token（无 clientId）：归到预注册客户端，避免升级后掉线
for (const [, rec] of tokens) {
  if (rec.kind === 'refresh' && !rec.clientId) { rec.clientId = CLIENT_ID; rec.legacy = true; }
}

function pruneTokens() {
  const now = Date.now();
  for (const [k, rec] of tokens) if (!rec || (rec.expires || 0) < now) tokens.delete(k);
}
function saveTokens() {
  try {
    pruneTokens();
    fs.writeFileSync(TOKEN_FILE, JSON.stringify(Object.fromEntries(tokens)), { encoding: 'utf8', mode: 0o600 });
  } catch {}
}
function issueToken(clientId) {
  const t = 'at_' + randomBytes(28).toString('hex');
  const r = 'rt_' + randomBytes(28).toString('hex');
  tokens.set(t, { expires: Date.now() + 24 * 3600 * 1000, refresh: r, kind: 'access', clientId: clientId || null });
  tokens.set(r, { expires: Date.now() + 90 * 24 * 3600 * 1000, kind: 'refresh', clientId: clientId || null });
  saveTokens();
  return { access: t, refresh: r };
}
function validToken(t) {
  const rec = tokens.get(t);
  if (!rec || rec.kind !== 'access') return false;
  if (rec.expires < Date.now()) return false;
  return true;
}

// ---------- 通用 ----------
function realpathOrResolve(absPath) {
  try { return fs.realpathSync.native(absPath); } catch {}
  let cur = absPath;
  const parts = [];
  while (true) {
    const parent = path.dirname(cur);
    if (parent === cur) return absPath;
    parts.unshift(path.basename(cur));
    cur = parent;
    try { return path.join(fs.realpathSync.native(cur), ...parts); } catch {}
  }
}
function workspaceRealRoot() {
  try { return fs.realpathSync.native(WORKSPACE); } catch { return path.resolve(WORKSPACE); }
}
function isProtectedDataPath(abs) {
  try {
    const real = realpathOrResolve(abs);
    const rel = path.relative(keySandbox.dataReal, real);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch { return false; }
}
function insideWorkspace(p) {
  const abs = path.resolve(WORKSPACE, p || '.');
  if (isProtectedDataPath(abs)) throw new Error('路径受保护：桥的密钥/数据目录不可通过模型工具访问');
  if (PERMISSION === 'full') return abs;
  const rel = path.relative(workspaceRealRoot(), realpathOrResolve(abs));
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) return abs;
  throw new Error(`路径越界：${p}（当前权限「${PERM_LABEL[PERMISSION]}」，只允许 ${WORKSPACE} 内）`);
}
/** insideWorkspace + refuse the bridge's own code, helper and extension directories. */
function insideWorkspaceWrite(p) {
  const abs = insideWorkspace(p);
  if (keySandbox.isWriteProtected(abs)) throw new Error('路径受保护：桥、扩展或沙箱助手的代码目录不可通过模型工具写入');
  return abs;
}
function truncate(s, max = MAX_LOG) {
  s = String(s ?? '');
  if (s.length <= max) return s;
  const half = Math.floor((max - 40) / 2);
  return `${s.slice(0, half)}\n…[已截断 ${s.length - half * 2} 字符]…\n${s.slice(-half)}`;
}
const ok = (data) => ({ content: [{ type: 'text', text: JSON.stringify(data) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: String(msg).slice(0, 400) }], isError: true });

function runPythonFile(script, args) {
  return new Promise((resolve) => {
    // Bundled helper scripts run in the same key sandbox as run_cmd: their job
    // files live in the user-writable temp directory.
    const w = keySandbox.wrap(PYTHON, [path.join(HERE, script), ...args], RUN_TMP);
    if (!w.ok) { log('python helper refused:', w.error); resolve(-1); return; }
    const child = spawn(w.bin, w.args, { cwd: RUN_TMP, stdio: 'ignore', windowsHide: true, env: { ...cleanChildEnv(), ...keySandbox.childEnvExtras(process.env) } });
    child.on('error', () => resolve(-1));
    child.on('exit', (code) => resolve(code ?? -1));
  });
}

async function pythonJob(script, job, suffix = '.json') {
  const tmpDir = RUN_TMP;
  const id = randomUUID();
  const jobPath = path.join(tmpDir, `${id}${suffix}`);
  const resPath = path.join(tmpDir, `${id}.out.json`);
  await fsp.writeFile(jobPath, JSON.stringify(job), 'utf8');
  const code = await runPythonFile(script, [jobPath, resPath]);
  let res = null;
  try { res = JSON.parse(await fsp.readFile(resPath, 'utf8')); } catch {}
  await fsp.rm(jobPath, { force: true }).catch(() => {});
  await fsp.rm(resPath, { force: true }).catch(() => {});
  return { code, res };
}

function imageSize(buf) {
  try {
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
      return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i < buf.length - 9) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
          return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
    }
  } catch {}
  return null;
}

function extFromMime(m) {
  if (m.includes('png')) return '.png';
  if (m.includes('webp')) return '.webp';
  if (m.includes('gif')) return '.gif';
  return '.jpg';
}
function parseRatio(s) {
  if (!s) return [16, 9];
  const m = String(s).match(/^\s*(\d+(?:\.\d+)?)\s*[:：/xX]\s*(\d+(?:\.\d+)?)\s*$/);
  if (m) return [parseFloat(m[1]), parseFloat(m[2])];
  const n = parseFloat(s);
  if (Number.isFinite(n) && n > 0) return [n, 1];
  return [16, 9];
}
function slugify(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'images';
}

// ---------- 工具实现 ----------


async function buildGrid(inputsRel, opts = {}) {
  const inputs = inputsRel.map((p) => insideWorkspace(p));
  const jobId = randomUUID().slice(0, 8);
  const outRel = path.join('previews', `grid-${Date.now()}-${jobId}.jpg`);
  const out = insideWorkspaceWrite(outRel);
  const tmpdir = path.join(RUN_TMP, 'pdf', jobId);
  try {
    const { code, res } = await pythonJob('preview_grid.py', {
      inputs,
      pdf_pages: opts.pdf_pages || '1-9',
      cols: opts.cols || 3,
      max_width: opts.max_width || 1280,
      out,
      tmpdir,
    });
    if (!res) throw new Error(`预览图构建失败（exit ${code}）`);
    const buf = await fsp.readFile(res.output);
    return { base64: buf.toString('base64'), meta: { ...res, output: outRel } };
  } finally {
    await fsp.rm(tmpdir, { recursive: true, force: true }).catch(() => {});
  }
}

async function toolPreviewGrid({
  inputs,
  pdf_pages = '1-9',
  cols = 3,
  max_width = 2400,
  open_local = false,
  return_mcp_image = false,
  push_to_gemini = false,
  prompt = '',
  auto_send = true,
}) {
  const list = Array.isArray(inputs) ? inputs : [inputs];
  if (!list.length) throw new Error('inputs 不能为空');
  if (list.length > 24) throw new Error('一次最多 24 个输入');
  const g = await buildGrid(list, { pdf_pages, cols, max_width });
  if (open_local) {
    try { await desktopRequest({ action: 'open', path: insideWorkspace(g.meta.output) }); } catch {}
  }
  const payload = { ok: true, ...g.meta };
  if (push_to_gemini) {
    const defaultPrompt = `请审阅刚生成的预览拼图（${list.map((p) => path.basename(p)).join('、')}，共 ${g.meta.count || 1} 项），核验版面留白、图表对齐与清晰度并指出异常。`;
    const pushRes = await pushViaExtension([g.meta.output], prompt || defaultPrompt, auto_send !== false);
    payload.pushed = { ok: pushRes.ok, via: pushRes.via || 'none', error: pushRes.error };
  }
  const content = [{ type: 'text', text: JSON.stringify(payload) }];
  if (return_mcp_image) {
    content.push({ type: 'image', data: g.base64, mimeType: 'image/jpeg' });
  }
  return { content };
}

const IGNORE_DIRS = new Set(['.git', '__pycache__', 'node_modules', '.venv', 'venv', '.tmp', 'pylibs', '.chrome-debug-profile']);

async function treeOf(dir, depth = 2) {
  const out = [];
  async function walk(d, level) {
    if (level > depth || out.length > 300) return;
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      if (out.length > 300) return;
      if (e.isDirectory()) {
        if (IGNORE_DIRS.has(e.name)) continue;
        out.push({ type: 'dir', path: path.relative(WORKSPACE, path.join(d, e.name)) });
        await walk(path.join(d, e.name), level + 1);
      } else {
        const s = await fsp.stat(path.join(d, e.name));
        out.push({ type: 'file', path: path.relative(WORKSPACE, path.join(d, e.name)), bytes: s.size });
      }
    }
  }
  await walk(dir, 0);
  return out;
}

// Loose lookup used by the side panel's path clicks. A chat message often
// mentions only a file's basename ("photo.jpg") while the file lives under a
// subdirectory of the workspace. Try the exact path first, then the current
// file-browser folder, then an unambiguous recursive basename/suffix match.
const LOOSE_FIND = { maxDepth: 12, maxEntries: 30000, maxMatches: 20, budgetMs: 3500 };

function looseRelativeInput(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw || raw.includes('\0') || path.isAbsolute(raw)) return '';
  let rel = path.normalize(raw).replace(/\\/g, '/');
  while (rel.startsWith('./')) rel = rel.slice(2);
  rel = rel.replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../')) return '';
  return rel;
}

function looseRelativeCwd(rawCwd) {
  const raw = String(rawCwd || '').trim();
  if (!raw || raw.includes('\0') || path.isAbsolute(raw)) return '';
  let rel = path.normalize(raw).replace(/\\/g, '/');
  while (rel.startsWith('./')) rel = rel.slice(2);
  rel = rel.replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../')) return '';
  return rel;
}

function isRealPathInsideWorkspace(abs) {
  try {
    if (isProtectedDataPath(abs)) return false;
    const real = fs.realpathSync.native(abs);
    const rel = path.relative(workspaceRealRoot(), real);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

async function findLooseWorkspaceMatches(input) {
  const want = String(input || '').toLowerCase();
  const baseOnly = !want.includes('/');
  const results = [];
  let scanned = 0;
  let truncated = false;
  const started = Date.now();
  const budgetDone = () => scanned > LOOSE_FIND.maxEntries || Date.now() - started > LOOSE_FIND.budgetMs || results.length >= LOOSE_FIND.maxMatches;
  async function visit(dirAbs, relDir, depth) {
    if (truncated || budgetDone()) { truncated = true; return; }
    if (depth > LOOSE_FIND.maxDepth) { truncated = true; return; }
    let entries = [];
    try { entries = await fsp.readdir(dirAbs, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      scanned += 1;
      if (budgetDone()) { truncated = true; return; }
      if (e.isSymbolicLink()) continue;
      const rel = relDir ? relDir + '/' + e.name : e.name;
      const lowerRel = rel.toLowerCase();
      const matched = baseOnly ? e.name.toLowerCase() === want : (lowerRel === want || lowerRel.endsWith('/' + want));
      if (matched) {
        const abs = path.join(dirAbs, e.name);
        if (isRealPathInsideWorkspace(abs)) {
          results.push(rel);
          if (results.length >= LOOSE_FIND.maxMatches) { truncated = true; return; }
        }
      }
      if (e.isDirectory() && !IGNORE_DIRS.has(e.name)) await visit(path.join(dirAbs, e.name), rel, depth + 1);
    }
  }
  await visit(WORKSPACE, '', 0);
  return { matches: Array.from(new Set(results)).sort(), truncated };
}

async function resolveLooseWorkspaceEntry(rawPath, rawCwd) {
  const abs = insideWorkspace(rawPath);
  const st = await fsp.stat(abs).catch(() => null);
  if (st) return { abs, st, resolved_by: 'exact' };
  const input = looseRelativeInput(rawPath);
  if (!input) return { abs, st: null, resolved_by: null };
  const cwdRel = looseRelativeCwd(rawCwd);
  if (cwdRel) {
    try {
      const cwdAbs = insideWorkspace(path.join(cwdRel, rawPath));
      const cwdSt = await fsp.stat(cwdAbs).catch(() => null);
      if (cwdSt) return { abs: cwdAbs, st: cwdSt, resolved_by: 'cwd' };
    } catch {}
  }
  const found = await findLooseWorkspaceMatches(input);
  if (found.matches.length === 1 && !found.truncated) {
    const matchAbs = insideWorkspace(found.matches[0]);
    const matchSt = await fsp.stat(matchAbs).catch(() => null);
    if (matchSt) return { abs: matchAbs, st: matchSt, resolved_by: 'search' };
  }
  if (found.matches.length > 1 || (found.matches.length === 1 && found.truncated)) {
    const err = new Error('找到多个匹配文件：' + found.matches.slice(0, 6).join('、') + (found.truncated ? '（搜索结果可能未完整）' : ''));
    err.statusCode = 409;
    err.candidates = found.matches.slice(0, 20);
    throw err;
  }
  return { abs, st: null, resolved_by: null };
}

async function toolFsReadBatch({ paths, max_lines = 300, start_line = 0 }) {
  const list = Array.isArray(paths) ? paths : [paths];
  if (!list.length) throw new Error('paths 不能为空');
  const results = [];
  let budget = 24000; // 总字符预算，防止撑爆上下文
  for (const p of list.slice(0, 20)) {
    try {
      const abs = insideWorkspace(p);
      const st = await fsp.stat(abs);
      if (st.isDirectory()) {
        results.push({ path: p, kind: 'dir', entries: await treeOf(abs) });
        continue;
      }
      const buf = await fsp.readFile(abs);
      if (buf.includes(0)) {
        results.push({ path: p, kind: 'binary', bytes: buf.length });
        continue;
      }
      const all = buf.toString('utf8').split(/\r?\n/);
      const from = Math.max(0, Number(start_line) || 0);
      const slice = all.slice(from, from + Math.max(1, Number(max_lines) || 300));
      let text = slice.join('\n');
      if (text.length > budget) text = text.slice(0, budget) + '\n…[预算截断]…';
      budget -= text.length;
      results.push({ path: p, kind: 'file', bytes: buf.length, total_lines: all.length, start_line: from, content: text });
    } catch (e) {
      results.push({ path: p, error: String(e.message || e).slice(0, 200) });
    }
  }
  return ok({ count: results.length, items: results });
}

async function toolFsWriteBatch({ files }) {
  if (!Array.isArray(files) || !files.length) throw new Error('files 不能为空');
  if (files.length > 50) throw new Error('一次最多 50 个文件');
  const written = [];
  for (const f of files) {
    const abs = insideWorkspaceWrite(f.path);
    const cpTok = await checkpoints.snapshotBefore(abs, path.relative(WORKSPACE, abs) || f.path, 'fs_write_batch').catch(() => null);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    const data = String(f.content ?? '');
    if (f.mode === 'append') await fsp.appendFile(abs, data, 'utf8');
    else await fsp.writeFile(abs, data, 'utf8');
    await checkpoints.commitAfter(cpTok).catch(() => null);
    written.push({ path: f.path, bytes: Buffer.byteLength(data), mode: f.mode === 'append' ? 'append' : 'overwrite' });
  }
  return ok({ ok: true, count: written.length, files: written });
}

async function toolFsEditFile({ path: relPath, edits, dry_run = false }) {
  if (!relPath) throw new Error('path 不能为空');
  if (!Array.isArray(edits) || !edits.length) throw new Error('edits 不能为空');
  const abs = insideWorkspaceWrite(relPath);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isFile()) throw new Error('文件不存在：' + relPath);
  const raw = await fsp.readFile(abs, 'utf8');
  const hasCRLF = raw.includes('\r\n');
  let cur = hasCRLF ? raw.replace(/\r\n/g, '\n') : raw;

  let totalReplaced = 0;
  for (let idx = 0; idx < edits.length; idx++) {
    const e = edits[idx] || {};
    const oldNorm = String(e.old_text ?? '').replace(/\r\n/g, '\n');
    const newNorm = String(e.new_text ?? '').replace(/\r\n/g, '\n');
    if (!oldNorm) throw new Error(`第 ${idx + 1} 条 edit 的 old_text 不能为空`);
    const parts = cur.split(oldNorm);
    const hits = parts.length - 1;
    if (hits === 0) {
      throw new Error(`第 ${idx + 1} 条 edit 未找到匹配片段：${oldNorm.slice(0, 80)}`);
    }
    if (hits > 1 && !e.replace_all) {
      throw new Error(`第 ${idx + 1} 条 edit 命中了 ${hits} 处（有歧义），请增加上下文或设 replace_all=true`);
    }
    cur = parts.join(newNorm);
    totalReplaced += hits;
  }

  const finalOut = hasCRLF ? cur.replace(/\n/g, '\r\n') : cur;
  if (dry_run) {
    return ok({ ok: true, dry_run: true, path: relPath, edits: edits.length, replaced: totalReplaced, bytes: Buffer.byteLength(finalOut, 'utf8') });
  }

  const cpTok = await checkpoints.snapshotBefore(abs, path.relative(WORKSPACE, abs) || relPath, 'fs_edit_file').catch(() => null);
  await fsp.writeFile(abs, finalOut, 'utf8');
  await checkpoints.commitAfter(cpTok).catch(() => null);
  return ok({ ok: true, path: relPath, edits: edits.length, replaced: totalReplaced, bytes: Buffer.byteLength(finalOut, 'utf8') });
}

async function toolFsManage({ action, path: relPath, dest = '', recursive = false }) {
  if (!['mkdir', 'move', 'copy', 'delete'].includes(action)) {
    throw new Error('action 必须是 mkdir / move / copy / delete');
  }
  if (!relPath) throw new Error('path 不能为空');
  const abs = action === 'copy' ? insideWorkspace(relPath) : insideWorkspaceWrite(relPath);

  if (action === 'mkdir') {
    await fsp.mkdir(abs, { recursive: true });
    return ok({ ok: true, action, path: relPath });
  }

  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw new Error('源路径不存在：' + relPath);

  if (action === 'move' || action === 'copy') {
    if (!dest) throw new Error(action + ' 必须提供 dest 目标路径');
    const dstAbs = insideWorkspaceWrite(dest);
    await fsp.mkdir(path.dirname(dstAbs), { recursive: true });
    const dstSt = await fsp.stat(dstAbs).catch(() => null);
    const srcIsDir = st.isDirectory();
    const srcCp = (action === 'move' && (st.isFile() || srcIsDir))
      ? await checkpoints.snapshotBefore(abs, path.relative(WORKSPACE, abs) || relPath, 'fs_manage:move').catch(() => null)
      : null;
    const dstCp = (dstSt || (srcIsDir && action === 'copy') || (srcIsDir && action === 'move'))
      ? await checkpoints.snapshotBefore(dstAbs, path.relative(WORKSPACE, dstAbs) || dest, 'fs_manage:' + action, { expectDir: srcIsDir }).catch(() => null)
      : null;
    if (action === 'move') await fsp.rename(abs, dstAbs);
    else await fsp.cp(abs, dstAbs, { recursive: true });
    const srcRec = srcCp ? await checkpoints.commitAfter(srcCp).catch(() => null) : null;
    const dstRec = dstCp ? await checkpoints.commitAfter(dstCp).catch(() => null) : null;
    const out = { ok: true, action, from: relPath, to: dest };
    const dirToks = [srcCp, dstCp].filter((t) => t && t.isDir);
    if (dirToks.length) {
      out.recoverable_in_checkpoints = dirToks.some((t) => !t.snapshotSkipped && (t.existed ? !!t.beforeDir : true));
      const skipped = dirToks.filter((t) => t.snapshotSkipped).map((t) => t.relPath + '：' + t.snapshotSkipped);
      if (skipped.length) out.warning = '目录快照未完成，无法通过检查点完整撤回：' + skipped.join('；');
    }
    if (srcRec || dstRec) out.checkpoints = [srcRec, dstRec].filter(Boolean).map((r) => r.id);
    return ok(out);
  }

  // delete
  if (st.isDirectory()) {
    if (!recursive) {
      throw new Error('删除目录需显式传入 recursive=true（会触发高危审批保护）');
    }
    const dirCp = await checkpoints.snapshotBefore(abs, path.relative(WORKSPACE, abs) || relPath, 'fs_manage:delete').catch(() => null);
    await fsp.rm(abs, { recursive: true, force: true });
    const rec = dirCp ? await checkpoints.commitAfter(dirCp).catch(() => null) : null;
    const out = { ok: true, action, path: relPath, kind: 'dir', recursive: true, recoverable_in_checkpoints: !!(dirCp && !dirCp.snapshotSkipped) };
    if (rec) out.checkpoints = [rec.id];
    if (dirCp?.snapshotSkipped) out.warning = '目录快照未完成（' + dirCp.snapshotSkipped + '），本次递归删除无法通过检查点撤回';
    return ok(out);
  }
  // 单文件安全删除：先存一份 Checkpoint 快照，支持在侧栏「变更」一键撤回恢复
  const cpTok = await checkpoints.snapshotBefore(abs, path.relative(WORKSPACE, abs) || relPath, 'fs_manage:delete').catch(() => null);
  await fsp.unlink(abs);
  await checkpoints.commitAfter(cpTok).catch(() => null);
  return ok({ ok: true, action, path: relPath, kind: 'file', recoverable_in_checkpoints: !!cpTok });
}

async function toolRunCmd({ cmd = '', python_code = '', node_code = '', cwd = '.', timeout = 180, background = false, wake_on_done = false, wake_text = '', wake_via = 'extension', wake_target = '@latest' }) {
  if (!cmd && !python_code && !node_code) throw new Error('cmd / python_code / node_code 至少提供一个');
  const dir = insideWorkspace(cwd);
  const st = await fsp.stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new Error(`cwd 不存在：${cwd}`);
  // A 120 s floor keeps short, model-chosen timeouts from aborting legitimate
  // large JSON/image batches; callers can still demand 120-600 s explicitly.
  const timeoutMs = Math.max(120, Math.min(600, Number(timeout) || 180)) * 1000;
  const tmpDir = RUN_TMP;
  const id = randomUUID();
  const outF = path.join(tmpDir, `${id}.out`);
  const errF = path.join(tmpDir, `${id}.err`);
  let inlineScript = null;
  let bin = '';
  let args = [];
  if (python_code) {
    inlineScript = path.join(tmpDir, `${id}.py`);
    await fsp.writeFile(inlineScript, String(python_code), { encoding: 'utf8', mode: 0o600 });
    bin = PYTHON;
    args = [inlineScript];
  } else if (node_code) {
    const src = String(node_code);
    const isEsm = /^\s*(?:import\s|export\s)/m.test(src);
    inlineScript = path.join(tmpDir, `${id}.${isEsm ? 'mjs' : 'cjs'}`);
    await fsp.writeFile(inlineScript, src, { encoding: 'utf8', mode: 0o600 });
    bin = process.execPath;
    args = [inlineScript];
  } else if (process.platform === 'win32') {
    // 写进临时 .cmd 再执行：避免 cmd /c 的引号转义被破坏
    inlineScript = path.join(tmpDir, `${id}.cmd`);
    const body = '@echo off\r\nchcp 65001 >nul\r\n' + hidePowerShell(cmd) + '\r\n';
    await fsp.writeFile(inlineScript, body, 'utf8');
    bin = process.env.COMSPEC || 'cmd.exe';
    args = ['/d', '/s', '/c', inlineScript];
  } else {
    inlineScript = path.join(tmpDir, `${id}.sh`);
    await fsp.writeFile(inlineScript, '#!/bin/sh\n' + String(cmd) + '\n', { encoding: 'utf8', mode: 0o700 });
    bin = '/bin/sh';
    args = [inlineScript];
  }
  const outFd = fs.openSync(outF, 'w');
  const errFd = fs.openSync(errF, 'w');
  const started = Date.now();
  const wrappedCmd = keySandbox.wrap(bin, args, dir);
  if (!wrappedCmd.ok) throw new Error('密钥沙箱不可用，已拒绝执行命令：' + wrappedCmd.error);
  const child = spawn(wrappedCmd.bin, wrappedCmd.args, {
    cwd: dir,
    stdio: ['ignore', outFd, errFd],
    windowsHide: true,
    creationflags: CREATE_NO_WINDOW,
    detached: process.platform !== 'win32',
    env: {
      ...cleanChildEnv(),
      ...keySandbox.childEnvExtras(process.env),
      PATH:((path.isAbsolute(PYTHON) || PYTHON.includes(path.sep)) && path.dirname(PYTHON) !== '.' ? path.dirname(PYTHON) + path.delimiter : '') + (process.env.PATH || ''),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
  });
  const jobId = id;
  registerJob({
    id: jobId,
    cmd: python_code ? 'python: ' + String(python_code).slice(0, 120) : node_code ? 'node: ' + String(node_code).slice(0, 120) : String(cmd).slice(0, 200),
    cwd: dir,
    startedAt: Date.now(),
    outF,
    errF,
    pid: child.pid,
    kill: () => { killTree(child.pid); try { child.kill(); } catch {} },
  });
  if (background) {
    const bgTimeoutMs = Math.max(timeoutMs, 1800 * 1000);
    let bgTimedOut = false;
    const bgTimer = setTimeout(() => { bgTimedOut = true; killTree(child.pid); try { child.kill(); } catch {} }, bgTimeoutMs);
    const cmdLabel = python_code ? 'python: ' + String(python_code).slice(0, 100) : node_code ? 'node: ' + String(node_code).slice(0, 100) : String(cmd).slice(0, 160);
    let bgFinalized = false;
    child.on('exit', async (code) => {
      if (bgFinalized) return;
      bgFinalized = true;
      clearTimeout(bgTimer);
      finishJob(jobId);
      try { fs.closeSync(outFd); } catch {}
      try { fs.closeSync(errFd); } catch {}
      const stdout = truncate(await fsp.readFile(outF, 'utf8').catch(() => ''), 2000);
      const stderr = truncate(await fsp.readFile(errF, 'utf8').catch(() => ''), 1200);
      const rec = { id: jobId, cmd: cmdLabel, cwd: dir, exitCode: code ?? -1, timedOut: bgTimedOut, status: (code === 0 && !bgTimedOut) ? 'done' : 'failed', ms: Date.now() - started, finishedAt: new Date().toISOString(), outTail: stdout.slice(-600), errTail: stderr.slice(-400) };
      recentBgJobs.unshift(rec); if (recentBgJobs.length > 15) recentBgJobs.pop();
      pushEvent('run', { action: 'bg-done', ...rec });
      if (wake_on_done && PERMISSION !== 'read' && AUTO_WAKE) {
        const wakeHeader = uiT(
          `【后台任务完成】${cmdLabel}\n状态：${rec.status}（exit=${rec.exitCode}，耗时 ${Math.round(rec.ms/1000)}s）`,
          `[Background job finished] ${cmdLabel}\nStatus: ${rec.status} (exit=${rec.exitCode}, ${Math.round(rec.ms/1000)}s)`
        );
        const outLabel = rec.outTail ? uiT(`\n输出摘要：\n${rec.outTail}`, `\nOutput tail:\n${rec.outTail}`) : '';
        const errLabel = rec.errTail ? uiT(`\n错误摘要：\n${rec.errTail}`, `\nError tail:\n${rec.errTail}`) : '';
        const msgText = ensureMcpPrefix((wake_text ? String(wake_text) + '\n' : '') + wakeHeader + outLabel + errLabel);
        const wakeId = 'bg_' + jobId.slice(0, 8);
        const wakeTitle = uiT('后台任务完成：', 'Background job finished: ') + cmdLabel.slice(0, 40);
        if (panelSubs.size > 0) {
          pushEvent('goal-remind', { id: wakeId, title: wakeTitle, wakeText: msgText });
        } else {
          reminderQueue.push({ id: wakeId, title: wakeTitle, at: rec.finishedAt, wakeText: msgText });
          if (reminderQueue.length > 50) reminderQueue.splice(0, reminderQueue.length - 50);
        }
      }
      setTimeout(() => { fsp.rm(outF, { force: true }).catch(() => {}); fsp.rm(errF, { force: true }).catch(() => {}); if (inlineScript) fsp.rm(inlineScript, { force: true }).catch(() => {}); }, 120000);
    });
    child.on('error', async (err) => {
      if (bgFinalized) return;
      bgFinalized = true;
      clearTimeout(bgTimer);
      finishJob(jobId);
      try { fs.closeSync(outFd); } catch {}
      try { fs.closeSync(errFd); } catch {}
      const stdout = truncate(await fsp.readFile(outF, 'utf8').catch(() => ''), 2000);
      const stderr = truncate(String(err?.message || err), 1200);
      const rec = { id: jobId, cmd: cmdLabel, cwd: dir, exitCode: -1, timedOut: bgTimedOut, status: 'failed', ms: Date.now() - started, finishedAt: new Date().toISOString(), outTail: stdout.slice(-600), errTail: stderr.slice(-400) };
      recentBgJobs.unshift(rec); if (recentBgJobs.length > 15) recentBgJobs.pop();
      pushEvent('run', { action: 'bg-done', ...rec });
      setTimeout(() => { fsp.rm(outF, { force: true }).catch(() => {}); fsp.rm(errF, { force: true }).catch(() => {}); if (inlineScript) fsp.rm(inlineScript, { force: true }).catch(() => {}); }, 120000);
    });
    return ok({ ok: true, background: true, job_id: jobId, pid: child.pid, wake_on_done: !!wake_on_done, note: '已转入后台托管，可在侧栏「运行中」查看实时日志或中止' });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; killTree(child.pid); try { child.kill(); } catch {} }, timeoutMs);
  const exitCode = await new Promise((resolve) => {
    child.on('error', () => resolve(-1));
    child.on('exit', (c) => resolve(c ?? -1));
  });
  clearTimeout(timer);
  if (timedOut) killTree(child.pid);
  finishJob(jobId);
  try { fs.closeSync(outFd); } catch {}
  try { fs.closeSync(errFd); } catch {}
  const stdout = truncate(await fsp.readFile(outF, 'utf8').catch(() => ''));
  const stderr = truncate(await fsp.readFile(errF, 'utf8').catch(() => ''));
  await fsp.rm(outF, { force: true }).catch(() => {});
  await fsp.rm(errF, { force: true }).catch(() => {});
  if (inlineScript) await fsp.rm(inlineScript, { force: true }).catch(() => {});
  return ok({ exit_code: timedOut ? 124 : exitCode, timed_out: timedOut, ms: Date.now() - started, stdout, stderr });
}

async function toolCaptureScreenshot({ mode = 'desktop', out_path = '', push_to_gemini = false, prompt = '', auto_send = false }) {
  const m = mode === 'tab' ? 'tab' : 'desktop';
  const rel = out_path ? String(out_path) : `previews/screenshot-${m}-${Date.now()}.png`;
  const abs = insideWorkspaceWrite(rel);
  await fsp.mkdir(path.dirname(abs), { recursive: true });

  if (m === 'tab') {
    if (panelSubs.size <= 0) {
      throw new Error('截取当前标签页需要右侧 Gemini 侧栏处于打开状态；若要截整个桌面请传 mode="desktop"');
    }
    const extRes = await callSidepanelRpc('capture-tab', {}, 15000);
    if (!extRes || !extRes.ok || !extRes.base64) {
      throw new Error(extRes?.error || '标签页截图失败');
    }
    const buf = Buffer.from(String(extRes.base64), 'base64');
    await fsp.writeFile(abs, buf);
  } else {
    // Windows 内置 PowerShell 零依赖 DPI 感知全屏截图
    const psCode = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @"
using System.Runtime.InteropServices;
public class DpiAware {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
"@
[DpiAware]::SetProcessDPIAware() | Out-Null
$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save('${abs.replace(/'/g, "''")}', [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
`;
    await new Promise((resolve, reject) => {
      const child = spawn(systemBin('powershell'), ['-WindowStyle', 'Hidden', '-NoProfile', '-NonInteractive', '-Command', psCode], { windowsHide: true, env: trustedEnv() });
      let err = '';
      child.stderr.on('data', (d) => { err += d.toString(); });
      child.on('error', reject);
      child.on('close', (code) => code === 0 ? resolve() : reject(new Error('桌面截图失败: ' + err.trim())));
    });
  }

  const st = await fsp.stat(abs);
  const relOut = path.relative(WORKSPACE, abs).replace(/\\/g, '/');
  let pushed = false;
  if (push_to_gemini && panelSubs.size > 0) {
    try {
      const pr = await callSidepanelRpc('push-images', { paths: [relOut], prompt: String(prompt || ''), auto_send: !!auto_send }, 25000);
      pushed = !!(pr && pr.ok);
    } catch {}
  }
  return ok({ ok: true, mode: m, path: relOut, bytes: st.size, pushed_to_gemini: pushed });
}

async function toolHarvestGeminiImages({ count = 1, out_dir = 'images/gemini', prefix = 'gemini' }) {
  const n = Math.max(1, Math.min(10, Number(count) || 1));
  if (panelSubs.size <= 0) throw new Error(PANEL_REQUIRED);
  let extRes;
  try {
    extRes = await callSidepanelRpc('harvest-images', { count: n }, 30000);
  } catch (e) {
    throw new Error('侧栏扩展响应超时：' + (e.message || e));
  }
  if (!extRes || !extRes.ok) throw new Error((extRes && extRes.error) || '扩展收图失败');
  const images = Array.isArray(extRes.images) ? extRes.images : [];
  if (!images.length) throw new Error('当前对话没有可回收的大图（先让 Gemini 生成图并停在对话里）');
  const outAbsDir = insideWorkspaceWrite(out_dir || 'images/gemini');
  await fsp.mkdir(outAbsDir, { recursive: true });
  const stamp = Date.now();
  const saved = [];
  for (let i = 0; i < images.length; i++) {
    const item = images[i];
    const buf = Buffer.from(String(item.base64 || ''), 'base64');
    if (!buf.length) continue;
    const ext = /png/i.test(item.mime || '') ? 'png' : (/webp/i.test(item.mime || '') ? 'webp' : 'jpg');
    const fname = `${prefix || 'gemini'}-${stamp}-${i + 1}.${ext}`;
    const abs = path.join(outAbsDir, fname);
    await fsp.writeFile(abs, buf);
    saved.push({ path: path.relative(WORKSPACE, abs).replace(/\\/g, '/'), width: item.width || 0, height: item.height || 0, bytes: buf.length });
  }
  if (!saved.length) throw new Error('收图成功但保存失败');
  return ok({ ok: true, via: 'extension', count: saved.length, saved, note: '已通过侧栏扩展从当前 Chrome 收图存盘' });
}

// ---------- 扩展直连 RPC（推图 / 收图 / 唤醒统一走侧栏扩展，无调试端口） ----------
const extRpcPending = new Map();

function callSidepanelRpc(action, payload, timeoutMs = 25000) {
  if (panelSubs.size <= 0) return Promise.resolve(null);
  const id = 'rpc_' + randomUUID().slice(0, 8);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      extRpcPending.delete(id);
      reject(new Error('侧栏扩展响应超时（' + action + '）'));
    }, timeoutMs);
    extRpcPending.set(id, { resolve, reject, timer });
    pushEvent('ext-rpc', { id, action, payload });
  });
}

function resolveSidepanelRpc(id, result) {
  const rec = extRpcPending.get(id);
  if (!rec) return false;
  clearTimeout(rec.timer);
  extRpcPending.delete(id);
  rec.resolve(result);
  return true;
}

const PANEL_REQUIRED = '侧栏未连接：请先点开右侧 GemSideMCP 侧栏，并保持 Gemini 标签页开启（本工具通过扩展直连当前浏览器，无需调试端口）';

/** 通过侧栏扩展把图片注入当前 Gemini 页面 */
async function pushViaExtension(paths, prompt = '', autoSend = true) {
  if (panelSubs.size <= 0) return { ok: false, error: PANEL_REQUIRED };
  const relPaths = [];
  for (const p of paths) {
    const abs = insideWorkspace(p);
    const st = await fsp.stat(abs).catch(() => null);
    if (!st || !st.isFile()) throw new Error('图片不存在：' + p);
    relPaths.push(path.relative(WORKSPACE, abs).replace(/\\/g, '/'));
  }
  try {
    const extRes = await callSidepanelRpc('push-images', { paths: relPaths, prompt: String(prompt || ''), auto_send: !!autoSend }, 30000);
    if (extRes && extRes.ok) return { ok: true, via: 'extension', paths: relPaths, auto_sent: !!extRes.auto_sent, auto_send_queued: !!extRes.auto_send_queued };
    return { ok: false, error: (extRes && extRes.error) || '扩展推送失败' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function toolPushImageToGemini(args) {
  const a = args || {};
  const list = Array.isArray(a.paths) ? a.paths : [];
  if (!list.length) throw new Error('paths 不能为空');
  if (list.length > 6) throw new Error('一次最多推送 6 张图片');
  if (panelSubs.size <= 0) throw new Error(PANEL_REQUIRED);
  const r = await pushViaExtension(list, a.prompt, a.auto_send !== false);
  if (!r.ok) throw new Error(r.error || '推送失败');
  return ok({ ok: true, via: 'extension', pushed: r.paths, auto_sent: r.auto_sent, auto_send_queued: !!r.auto_send_queued, note: r.auto_send_queued ? '已注入当前 Gemini 页面，并会在本轮回复结束后自动发送' : '已通过扩展注入当前 Gemini 页面' });
}

// ---------- 桌面执行器（直接调用系统命令） ----------
const OPEN_ALLOWED_EXT = new Set([
  '.pdf',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tif', '.tiff', '.svg', '.ico',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp', '.rtf',
  '.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.jsonl', '.log', '.yaml', '.yml', '.xml',
  '.mp3', '.wav', '.m4a', '.ogg', '.flac', '.mp4', '.webm', '.mov', '.mkv',
]);
/** 只允许用默认程序打开文档/媒体，拒绝可执行文件与脚本（避免只读模式下被诱导执行） */
function openTargetAllowed(target) {
  let st;
  try { st = fs.statSync(target); } catch { return { ok: false, error: '目标不存在' }; }
  if (st.isDirectory()) {
    if (process.platform === 'darwin' && /\.app$/i.test(String(target).replace(/[\\/]+$/, ''))) {
      return { ok: false, error: '出于安全限制，不允许通过打开功能启动 macOS .app 应用包；请使用「定位」或 run_cmd。' };
    }
    return { ok: true };
  }
  const ext = path.extname(target).toLowerCase();
  if (!OPEN_ALLOWED_EXT.has(ext)) {
    return { ok: false, error: '出于安全限制，打开功能仅支持 PDF、图片、Office、纯文本与常见音视频文件；可执行脚本/程序请改用 run_cmd，或使用「定位」在文件管理器中查看。' };
  }
  return { ok: true };
}
function launchDetached(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, env: trustedEnv(), ...opts });
    child.once('error', (e) => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: String(e?.message || e) });
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      try { child.unref(); } catch {}
      resolve({ ok: true });
    });
  });
}
async function desktopRequest(payload) {
  const target = String(payload?.path || '');
  const action = payload?.action || 'open';
  if (!target) return { ok: false, error: 'missing path' };
  if (action === 'open') {
    const chk = openTargetAllowed(target);
    if (!chk.ok) return chk;
  }
  try {
    if (process.platform === 'win32') {
      if (action === 'reveal') return await launchDetached(systemBin('explorer'), ['/select,' + target], { windowsHide: false });
      return await launchDetached(systemBin('cmd'), ['/d', '/c', 'start', '', target]);
    } else if (process.platform === 'darwin') {
      return await launchDetached(systemBin('open'), action === 'reveal' ? ['-R', target] : [target]);
    } else {
      const dir = action === 'reveal' ? path.dirname(target) : target;
      return await launchDetached(fs.existsSync(systemBin('xdg-open')) ? systemBin('xdg-open') : 'xdg-open', [dir]);
    }
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}

async function toolOpenFile({ path: relPath }) {
  if (!relPath) throw new Error('path 不能为空');
  const abs = insideWorkspace(relPath);
  await fsp.access(abs).catch(() => { throw new Error(`文件不存在：${relPath}`); });
  const res = await desktopRequest({ action: 'open', path: abs, root: WORKSPACE });
  if (!res.ok) throw new Error(String(res.error || '打开失败'));
  return ok({ ok: true, opened: true, path: path.relative(WORKSPACE, abs) });
}







// ---------- 运行中任务 / 文件变更 ----------
const runningJobs = new Map();
const fsEvents = [];
let fsWatcher = null;

function startFsWatch() {
  try { if (fsWatcher) fsWatcher.close(); } catch {}
  try {
    fsWatcher = fs.watch(WORKSPACE, { recursive: true }, (ev, filename) => {
      if (!filename) return;
      const rel = String(filename).split(path.sep).join('/');
      if (rel.startsWith('.git/') || rel.includes('/node_modules/') || rel.startsWith('node_modules/')) return;
      if (rel.startsWith('.open-queue')) return;
      const item = { ev, path: rel, at: new Date().toISOString() };
      fsEvents.unshift(item);
      if (fsEvents.length > 300) fsEvents.length = 300;
      pushEvent('fs', item);
    });
  } catch (e) {
    log('fs watch failed:', e.message);
  }
}

function jobSummary(j) {
  return { id: j.id, cmd: j.cmd, cwd: j.cwd, startedAt: j.startedAt, elapsedMs: Date.now() - j.startedAt };
}

function registerJob(j) {
  runningJobs.set(j.id, j);
  pushEvent('run', { action: 'start', ...jobSummary(j) });
}

function finishJob(id) {
  runningJobs.delete(id);
  pushEvent('run', { action: 'end', id, at: new Date().toISOString() });
}

// ---------- 权限模式（由侧栏设置，Gemini 自己不能改） ----------
const PERM_FILE = path.join(DATA_DIR, 'permission.json');
let PERMISSION = 'read';
try {
  const j = JSON.parse(fs.readFileSync(PERM_FILE, 'utf8'));
  if (['read', 'write', 'full'].includes(j.mode)) PERMISSION = j.mode;
} catch {}

const PERM_RANK = { read: 0, write: 1, full: 2 };
const PERM_LABEL = { read: '只读', write: '工作区可写', full: '完全权限' };
const CMD_POLICY_FILE = path.join(DATA_DIR, 'command_policy.json');
const CMD_POLICY_MODES = ['auto', 'every', 'full'];
const CMD_POLICY_ALIASES = { high: 'auto', all: 'every', whitelist: 'auto' };
function commandCodeOf(args) {
  return [args?.cmd, args?.python_code, args?.node_code].filter(Boolean).join('\n').trim();
}
let CMD_POLICY = { mode: 'auto' };
let cmdPolicyDirty = false;
try {
  const j = JSON.parse(fs.readFileSync(CMD_POLICY_FILE, 'utf8'));
  const raw = String(j.mode || '');
  const mapped = CMD_POLICY_ALIASES[raw] || raw;
  if (CMD_POLICY_MODES.includes(mapped)) CMD_POLICY.mode = mapped;
  cmdPolicyDirty = mapped !== raw || 'allow' in j || Object.keys(j).some((k) => k !== 'mode');
} catch {}
if (cmdPolicyDirty) saveCommandPolicy();
function saveCommandPolicy() {
  try { fs.writeFileSync(CMD_POLICY_FILE, JSON.stringify({ mode: CMD_POLICY.mode }), { encoding: 'utf8', mode: 0o600 }); } catch {}
}
function setCommandPolicy(next = {}) {
  const mode = next.mode !== undefined ? String(next.mode) : CMD_POLICY.mode;
  if (!CMD_POLICY_MODES.includes(mode)) throw new Error('未知命令策略：' + mode);
  CMD_POLICY.mode = mode;
  saveCommandPolicy();
  pushEvent('command-policy', { mode: CMD_POLICY.mode });
  return { mode: CMD_POLICY.mode };
}
// 工具所需最低权限（未列出的按 read 处理）
const TOOL_PERM = {
  fs_write_batch: 'write',
  fs_edit_file: 'write',
  fs_manage: 'write',
  run_cmd: 'write',
  harvest_gemini_images: 'write',
  push_image_to_gemini: 'write',
  capture_screenshot: 'write',
  preview_grid: 'write',
  open_file: 'write',
  wake_gemini: 'write',
  add_goal: 'write',
  update_goal: 'write',
};

function setPermission(mode) {
  if (!['read', 'write', 'full'].includes(mode)) throw new Error('未知权限模式：' + mode);
  PERMISSION = mode;
  try { fs.writeFileSync(PERM_FILE, JSON.stringify({ mode }), 'utf8'); } catch {}
  pushEvent('permission', { mode, at: new Date().toISOString() });
  log('permission ->', mode);
  return mode;
}

// ---------- 设置变更确认 ----------
// Loosening the permission level, the command policy or the approval gate is
// not applied by the API call itself: it becomes a pending request that the
// side panel shows and that must be confirmed via /api/settings/confirm (the
// panel confirms its own requests right after the user's dialog and asks
// about any request it did not start). Tightening applies immediately.
// This makes a change by any other holder of the sidecar token visible; it is
// not a boundary against such a holder, which can call the confirm API too.
const SETTINGS_TTL_MS = 120000;
const pendingSettings = new Map();
const CMD_LOOSENESS = { every: 0, auto: 1, full: 2 };
function validateSetting(kind, value) {
  if (kind === 'permission' && !['read', 'write', 'full'].includes(value)) throw new Error('未知权限模式：' + value);
  if (kind === 'command-policy' && !CMD_POLICY_MODES.includes(value)) throw new Error('未知命令策略：' + value);
  if (kind === 'approval-gate' && typeof value !== 'boolean') throw new Error('enabled 必须是布尔值');
}
function currentSetting(kind) {
  if (kind === 'permission') return PERMISSION;
  if (kind === 'command-policy') return CMD_POLICY.mode;
  if (kind === 'approval-gate') return approvalGate.enabled;
  return null;
}
function settingIsLoosening(kind, value) {
  if (kind === 'permission') return PERM_RANK[value] > PERM_RANK[PERMISSION];
  if (kind === 'command-policy') return CMD_LOOSENESS[value] > CMD_LOOSENESS[CMD_POLICY.mode];
  if (kind === 'approval-gate') return value === false && approvalGate.enabled === true;
  return false;
}
function applySetting(kind, value) {
  if (kind === 'permission') { const mode = setPermission(value); return { mode, label: PERM_LABEL[mode] }; }
  if (kind === 'command-policy') return setCommandPolicy({ mode: value });
  if (kind === 'approval-gate') return { enabled: approvalGate.setEnabled(value) };
  throw new Error('unknown setting ' + kind);
}
function prunePendingSettings() {
  const now = Date.now();
  for (const [id, rec] of pendingSettings) {
    if (rec.expiresAt >= now) continue;
    pendingSettings.delete(id);
    pushEvent('settings-resolved', { id, kind: rec.kind, decision: 'expired' });
  }
}
function publicSettingRequest(rec) {
  return { id: rec.id, kind: rec.kind, from: rec.from, to: rec.to, nonce: rec.nonce, createdAt: rec.createdAt, expiresAt: rec.expiresAt };
}
function requestSetting(kind, value, nonce = '') {
  validateSetting(kind, value);
  prunePendingSettings();
  if (!settingIsLoosening(kind, value)) return { applied: true, ...applySetting(kind, value) };
  for (const [id, rec] of pendingSettings) {
    if (rec.kind !== kind) continue;
    pendingSettings.delete(id);
    pushEvent('settings-resolved', { id, kind, decision: 'superseded' });
  }
  const now = Date.now();
  const rec = {
    id: 'sr_' + randomBytes(8).toString('hex'),
    kind,
    from: currentSetting(kind),
    to: value,
    nonce: String(nonce || '').slice(0, 64),
    createdAt: now,
    expiresAt: now + SETTINGS_TTL_MS,
  };
  pendingSettings.set(rec.id, rec);
  pushEvent('settings-request', publicSettingRequest(rec));
  log('settings change pending confirmation:', kind, String(rec.from), '->', String(value));
  return { applied: false, pending: true, ...publicSettingRequest(rec) };
}
function decideSetting(id, decision) {
  prunePendingSettings();
  const rec = pendingSettings.get(String(id || ''));
  if (!rec) return { ok: false, code: 'not_found', error: '请求不存在或已过期' };
  pendingSettings.delete(rec.id);
  if (decision !== 'approve') {
    pushEvent('settings-resolved', { id: rec.id, kind: rec.kind, decision: 'deny' });
    log('settings change denied:', rec.kind, '->', String(rec.to));
    return { ok: true, applied: false, decision: 'deny', kind: rec.kind };
  }
  const out = applySetting(rec.kind, rec.to);
  pushEvent('settings-resolved', { id: rec.id, kind: rec.kind, decision: 'approve' });
  log('settings change confirmed:', rec.kind, '->', String(rec.to));
  return { ok: true, applied: true, decision: 'approve', kind: rec.kind, ...out };
}

function assertToolAllowed(name) {
  const need = TOOL_PERM[name] || 'read';
  if (PERM_RANK[need] > PERM_RANK[PERMISSION]) {
    throw new Error('权限不足：' + name + ' 需要「' + PERM_LABEL[need] + '」，当前是「' + PERM_LABEL[PERMISSION] + '」。请让用户在侧栏把权限调高。');
  }
}

// ---------- 目标（周期提醒，直到被标记完成） ----------
const GOALS_FILE = path.join(DATA_DIR, 'goals.json');
const AUTO_WAKE_FILE = path.join(DATA_DIR, 'auto_wake.json');
let AUTO_WAKE = true;
try {
  const j = JSON.parse(fs.readFileSync(AUTO_WAKE_FILE, 'utf8'));
  if (typeof j.enabled === 'boolean') AUTO_WAKE = j.enabled;
} catch {}
function setAutoWake(v) {
  AUTO_WAKE = !!v;
  try { fs.writeFileSync(AUTO_WAKE_FILE, JSON.stringify({ enabled: AUTO_WAKE }), { encoding: 'utf8', mode: 0o600 }); } catch {}
  pushEvent('auto-wake', { enabled: AUTO_WAKE });
  return AUTO_WAKE;
}
let goals = [];
try {
  goals = (JSON.parse(fs.readFileSync(GOALS_FILE, 'utf8')).items) || [];
} catch {}

// 待弹系统提醒的队列（扩展后台每分钟取一次）
const reminderQueue = [];

function saveGoals() {
  try { fs.writeFileSync(GOALS_FILE, JSON.stringify({ items: goals }), 'utf8'); } catch {}
}

function pushGoals() {
  pushEvent('goal', { items: goals, at: new Date().toISOString() });
}

function parseEvery(v) {
  if (!v) return null;
  const t = String(v).trim();
  const m = /^(\d+)\s*(m|min|分钟|h|hour|小时)?$/i.exec(t);
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] || 'm').toLowerCase();
  if (!n) return null;
  const ms = u.startsWith('h') ? n * 3600000 : n * 60000;
  return Math.max(600000, ms);
}

function addGoal({ title, note = '', every = '', wake_text = '', wake_target = '', wake_via = '' }) {
  const name = String(title || '').trim().slice(0, 200);
  if (!name) throw new Error('title 不能为空');
  if (goals.length >= 50) throw new Error('目标数量已达上限（50 个），请先完成旧目标');
  const everyMs = parseEvery(every);
  const now = Date.now();
  const g = {
    id: 'g' + now.toString(36),
    title: name,
    note: String(note || '').slice(0, 500),
    createdAt: new Date(now).toISOString(),
    everyMs,
    wakeText: String(wake_text || '').slice(0, 1000),
    wakeTarget: String(wake_target || '').slice(0, 120) || '@latest',
    wakeVia: 'extension',
    nextAt: everyMs ? new Date(now + everyMs).toISOString() : null,
    lastRemindAt: null,
    status: 'open',
    doneAt: null,
  };
  goals.unshift(g);
  saveGoals();
  pushGoals();
  return g;
}

function completeGoal({ id = '', title = '' }) {
  const key = String(id || '').trim();
  const name = String(title || '').trim();
  const g = goals.find((x) => x.id === key) || (name ? goals.find((x) => x.status === 'open' && x.title.includes(name)) : null);
  if (!g) throw new Error('找不到该目标：' + (key || name));
  if (g.status !== 'done') {
    g.status = 'done';
    g.doneAt = new Date().toISOString();
    g.nextAt = null;
    saveGoals();
    pushGoals();
  }
  return g;
}

function updateGoal({ id = '', title = '', every, wake_text, wake_target, wake_via }) {
  const key = String(id || '').trim();
  const name = String(title || '').trim();
  const g = goals.find((x) => x.id === key) || (name ? goals.find((x) => x.status === 'open' && x.title.includes(name)) : null);
  if (!g) throw new Error('找不到该目标：' + (key || name));
  if (every !== undefined) {
    const ms = parseEvery(every);
    g.everyMs = ms;
    g.nextAt = ms ? new Date(Date.now() + ms).toISOString() : null;
  }
  if (wake_text !== undefined) g.wakeText = String(wake_text || '').slice(0, 1000);
  if (wake_target !== undefined) g.wakeTarget = String(wake_target || '').slice(0, 120) || '@latest';
  if (wake_via !== undefined) g.wakeVia = 'extension';
  saveGoals();
  pushGoals();
  return g;
}

async function toolUpdateGoal(args) {
  const g = updateGoal(args);
  return ok({ goal: g, hint: '目标已更新' });
}

async function toolAddGoal({ title, note, every, wake_text, wake_target, wake_via }) {
  const g = addGoal({ title, note, every, wake_text, wake_target, wake_via });
  const base = g.everyMs ? '目标已建立，每 ' + Math.round(g.everyMs / 60000) + ' 分钟提醒一次' : '目标已建立（无周期提醒）';
  const wakeHint = g.everyMs && !g.wakeText ? '；若需要它自己醒来继续，请再调用 update_goal 补 wake_text' : '';
  return ok({ goal: g, hint: base + wakeHint });
}

async function toolCompleteGoal({ id, title }) {
  const g = completeGoal({ id, title });
  return ok({ goal: g, hint: '目标已标记完成，提醒停止' });
}

async function toolListGoals() {
  return ok({ items: goals });
}

// 每 10 秒检查：到点的目标推提醒并排下一次
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const g of goals) {
    if (g.status !== 'open' || !g.everyMs || !g.nextAt) continue;
    if (new Date(g.nextAt).getTime() <= now) {
      g.lastRemindAt = new Date(now).toISOString();
      g.nextAt = new Date(now + g.everyMs).toISOString();
      const canWake = PERMISSION !== 'read' && AUTO_WAKE;
      const panelOpen = panelSubs.size > 0;
      reminderQueue.push({
        id: g.id,
        title: g.title,
        at: g.lastRemindAt,
        wakeText: canWake && !panelOpen && g.wakeText ? ensureMcpPrefix(g.wakeText) : '',
        wakeTarget: g.wakeTarget || '@latest',
      });
      if (reminderQueue.length > 50) reminderQueue.splice(0, reminderQueue.length - 50);
      changed = true;
      pushEvent('goal-remind', canWake ? g : { ...g, wakeText: '' });
      if (g.wakeText && !canWake) {
        pushEvent('wake', { goal: g.id, ok: false, skipped: PERMISSION === 'read' ? '权限为只读，未自动发送' : '已暂停自动唤醒', at: new Date().toISOString() });
      }
    }
  }
  if (changed) { saveGoals(); pushGoals(); }
}, 10000);

let currentPlan = { items: [], at: null };
try {
  currentPlan = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8'));
} catch {}

async function toolUpdatePlan({ items = [] }) {
  const clean = items.slice(0, 30).map((it) => ({
    step: String(it.step || it.text || '').slice(0, 200),
    status: ['todo', 'doing', 'done'].includes(it.status) ? it.status : 'todo',
  })).filter((x) => x.step);
  currentPlan = { items: clean, at: new Date().toISOString() };
  try { await fsp.writeFile(PLAN_FILE, JSON.stringify(currentPlan), 'utf8'); } catch {}
  pushEvent('plan', currentPlan);
  return ok({ items: clean, hint: '侧栏计划已更新' });
}

async function toolSidecarGuide() {
  const txt = await fsp.readFile(path.join(HERE, 'panel_guide.md'), 'utf8');
  return ok({ guide: txt });
}

async function toolWakeGemini({ text = '' }) {
  const body = String(text || '').trim();
  if (!body) throw new Error('text 不能为空');
  if (panelSubs.size <= 0) throw new Error(PANEL_REQUIRED);
  const r = await callSidepanelRpc('send-text', { text: body, defer: true }, 20000);
  if (!r || !r.ok) throw new Error((r && r.error) || '扩展发送失败');
  return ok({ sent: !!r.sent, queued: !!r.queued, via: 'extension', hint: r.queued ? '已排队，等本轮 Gemini 回复结束后自动发送' : r.sent ? '已发送' : '未发送（输入框或发送按钮状态异常）' });
}

async function toolShowInPanel({ path: relPath = '', url: webUrl = '', mode = 'auto', note = '' }) {
  if (webUrl) {
    const u = String(webUrl).trim();
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(u)) {
      throw new Error('仅支持在侧栏内嵌预览 localhost 或 127.0.0.1 本地网页');
    }
    pushPanelEvent({ action: 'show-web', url: u, note: String(note || ''), at: new Date().toISOString() });
    return ok({ ok: true, shown_web: u, panel_clients: panelSubs.size });
  }
  const abs = insideWorkspace(relPath);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st) throw new Error('路径不存在：' + relPath);
  const rel = path.relative(WORKSPACE, abs).split(path.sep).join('/') || '.';
  const isDir = st.isDirectory();
  const ext = isDir ? '' : extOf(path.basename(abs));
  const kind = isDir ? 'dir' : sidecarKind(ext);
  const action = mode === 'dir' || isDir ? 'dir' : 'preview';
  const ev = { action, path: rel, name: path.basename(abs), kind, note, at: new Date().toISOString() };
  pushPanelEvent(ev);
  await recordArtifact(ev);
  return ok({
    shown: action,
    path: rel,
    kind,
    panel_clients: panelSubs.size,
    hint: panelSubs.size ? '已推送到侧栏' : '侧栏当前未打开，打开时会显示该文件',
  });
}

async function toolSearchFiles({
  query,
  search_root = '.',
  extensions = [],
  regex = false,
  case_sensitive = false,
  max_results = 50,
  max_per_file = 8,
}) {
  if (!query || !String(query).trim()) throw new Error('query 不能为空');
  const rootAbs = insideWorkspace(search_root || '.');
  const res = await proposalJob('search_files', {
    query: String(query).trim(),
    search_root: rootAbs,
    extensions,
    regex,
    case_sensitive,
    max_results,
    max_per_file,
  });
  return ok(res);
}





// ---------- 工具清单 ----------
const TOOLS = [
  {
    name: 'preview_grid',
    description: '把多张图片（或 PDF 指定页）拼成 2400px 高清编号网格；设 push_to_gemini=true 一步推到当前对话审图。',
    inputSchema: {
      type: 'object',
      properties: {
        inputs: { type: 'array', items: { type: 'string' }, description: '图片路径列表，或单个 PDF 路径' },
        pdf_pages: { type: 'string', description: '仅 PDF 生效，如 "1-9"、"2,5,7"' },
        cols: { type: 'number', description: '列数，默认 3（1-6）。按清晰度选档：3=粗筛版面留白/页码(1图9页，单页784px)；2=精看表格数据/小标注(1图4页，单页1182px)；1=逐字校对关键页(单页2376px原生高清)' },
        max_width: { type: 'number', description: '总宽上限，默认 2400' },
        open_local: { type: 'boolean', description: '是否在本机看图器打开' },
        push_to_gemini: { type: 'boolean', description: 'true 时直接推到当前对话审图' },
        prompt: { type: 'string' },
        auto_send: { type: 'boolean' },
        return_mcp_image: { type: 'boolean', description: '默认 false（省流量）' },
      },
      required: ['inputs'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'capture_screenshot',
    description: '截取 Windows 桌面全屏（mode="desktop"，PowerShell DPI 感知）或当前 Gemini 浏览器标签页（mode="tab"，需右侧侧栏处于打开状态，并先在侧栏连接设置中点击「允许截取标签页」授权；走扩展直连），存盘到工作区（默认 previews/screenshot-<mode>-<时间戳>.png）；设 push_to_gemini=true 时一步推入对话框审图。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['desktop', 'tab'], description: 'desktop=截整个主屏幕（默认），tab=截当前 Gemini 标签页' },
        out_path: { type: 'string', description: '可选：保存相对路径，默认 previews/screenshot-<mode>-<ts>.png' },
        push_to_gemini: { type: 'boolean', description: 'true=截完直接推到 Gemini 输入框，默认 false' },
        prompt: { type: 'string', description: '配合 push_to_gemini=true 时附带的文字说明' },
        auto_send: { type: 'boolean', description: '配合 push_to_gemini=true 时是否自动发送，默认 false' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'push_image_to_gemini',
    description: '通过浏览器扩展把本地图片、短视频（MP4/WebM）、PDF 或音频直接注入当前 Gemini 页面输入框（支持防打断自动发送）。需保持右侧侧栏与 Gemini 标签页开启，无需调试端口。',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' }, description: '工作区内的图片路径列表（最多 6 张）' },
        prompt: { type: 'string', description: '可选：同时填入输入框的审图提示词' },
        auto_send: { type: 'boolean', description: '默认 true；等待本轮回复结束且上传完成后自动发送，传 false 则仅注入不发送' },
      },
      required: ['paths'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'fs_read_batch',
    description: '批量读取多个文件或列出目录树（自动忽略 .git/__pycache__/node_modules），单文件可限行数与起始行。',
    inputSchema: {
      type: 'object',
      properties: {
        paths: { type: 'array', items: { type: 'string' } },
        max_lines: { type: 'number', description: '单文件最多读取行数，默认 300' },
        start_line: { type: 'number', description: '起始行（0 基），默认 0' },
      },
      required: ['paths'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'fs_write_batch',
    description: '批量写入/追加文件，自动创建父目录，返回路径与字节数。',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
              mode: { type: 'string', enum: ['overwrite', 'append'] },
            },
            required: ['path', 'content'],
          },
        },
      },
      required: ['files'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'fs_edit_file',
    description: '对工作区内文件做局部精准替换（Edit/Patch），自动保留原有换行符并在修改前自动记录 Checkpoint 快照（可在侧栏「变更」看 Diff 或一键撤回）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对工作区的文件路径' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              old_text: { type: 'string', description: '要查找并替换的原文本片段（默认要求唯一匹配）' },
              new_text: { type: 'string', description: '替换后的新文本片段' },
              replace_all: { type: 'boolean', description: 'true=替换所有命中处，默认 false（要求唯一匹配防误改）' },
            },
            required: ['old_text', 'new_text'],
          },
        },
        dry_run: { type: 'boolean', description: 'true=仅校验匹配不写入，默认 false' },
      },
      required: ['path', 'edits'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'fs_manage',
    description: '工作区内目录与文件管理（新建目录 mkdir、移动/重命名 move、复制 copy、删除 delete）。单文件删除与目录 move/copy/delete 会生成 Checkpoint 快照支持侧栏撤回；目录快照上限 2000 文件 / 50MB，超限会在结果中明确提示且无法完整撤回；递归删目录需 recursive=true 并受高危审批保护。',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['mkdir', 'move', 'copy', 'delete'], description: '操作类型' },
        path: { type: 'string', description: '目标路径（或源路径）' },
        dest: { type: 'string', description: 'move 或 copy 时的目标相对路径' },
        recursive: { type: 'boolean', description: '删除目录时需显式设为 true（默认 false）' },
      },
      required: ['action', 'path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'run_cmd',
    description: '在工作区内执行命令（后台隐藏运行，不弹窗，结束后自动退出；命令里的 powershell/pwsh 会自动加 -WindowStyle Hidden -NoProfile）。也支持内联 python_code / node_code（免去先写临时文件，1步完成）。内置 Python 已在 PATH 中。命令策略（自动仅高危 / 逐条确认 / 完全）由侧栏「连接设置」控制。Windows/macOS 上命令无法读写桥的 data 密钥目录（所有权限档均生效；Linux 无此兜底）。',
    inputSchema: {
      type: 'object',
      properties: {
        cmd: { type: 'string', description: 'Shell 命令（与 python_code/node_code 三选一）' },
        python_code: { type: 'string', description: '直接执行的 Python 脚本内容（自动落盘运行后清理）' },
        node_code: { type: 'string', description: '直接执行的 Node 脚本内容（自动落盘运行后清理）；默认 CommonJS（可用 require），含顶层 import/export 时自动按 ESM 运行' },
        cwd: { type: 'string', description: '相对工作区的目录，默认 "."' },
        timeout: { type: 'number', description: '秒，默认 180，最低 120，最大 600；长任务优先 background=true' },
        background: { type: 'boolean', description: 'true=后台托管运行并立即返回 job_id，可在侧栏「运行中」看实时日志或中止' },
        wake_on_done: { type: 'boolean', description: '配合 background=true 使用：进程结束或报错时一次性自动唤醒对话（省轮询额度）' },
        wake_text: { type: 'string', description: '可选：后台完成唤醒时附带的提示词' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
  },
  {
    name: 'harvest_gemini_images',
    description: '通过浏览器扩展从当前 Gemini 页面取最后 N 张生成图并传回本地存盘。需保持右侧 GemSideMCP 侧栏与 Gemini 标签页开启，无需调试端口。',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'number', description: '1-10，默认 1' },
        out_dir: { type: 'string', description: '默认 images/gemini' },
        prefix: { type: 'string', description: '文件名前缀，默认 gemini' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'open_file',
    description: '在用户桌面上用默认程序打开工作区内的文件（PDF、图片、Office、纯文本、常见音视频）。出于安全限制，不允许打开脚本、可执行文件或未知类型；脚本/命令请用 run_cmd。Windows 用 cmd start，macOS 用 open，Linux 用 xdg-open。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '工作区内的文件路径' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'add_goal',
    description: '在用户侧栏建立一条目标。every 指定周期提醒（如 30m / 1h），到点后每隔这么久提醒一次，直到用 complete_goal 标记完成。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '目标标题' },
        note: { type: 'string', description: '可选说明' },
        every: { type: 'string', description: '可选：周期提醒间隔，如 30m / 1h / 90（默认分钟）' },
        wake_text: { type: 'string', description: '可选：到点时自动发给 Gemini 自己的唤醒词（会真的发消息并触发一轮回复）' },
        wake_target: { type: 'string', description: '可选：唤醒目标。默认 @latest = 最近活跃的 Gemini 标签页；也可填对话标题或 URL 关键词，只唤醒匹配的单个标签页。' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'complete_goal',
    description: '把侧栏里的目标标记为完成。传 id 或标题关键词。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '目标 id' },
        title: { type: 'string', description: '目标标题关键词（找不到 id 时用）' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'list_goals',
    description: '列出当前所有目标及其状态、截止时间，用于开工前确认进度。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'wake_gemini',
    description: '向当前 Gemini 对话发送一条消息（模拟用户发送），用于定时唤醒自己继续干活；若模型在本轮回复执行期间调用，会排队到本轮结束后自动发送，不会打断当前输出。需保持右侧 GemSideMCP 侧栏开启，无需调试端口。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要发送的消息内容' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'update_goal',
    description: '修改已有目标：可改周期 every、唤醒词 wake_text。传 id 或标题关键词。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        title: { type: 'string' },
        every: { type: 'string' },
        wake_text: { type: 'string' },
        wake_target: { type: 'string', description: '@latest（默认）或对话标题/URL 关键词' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'show_in_panel',
    description: '把工作区里的文件或目录直接显示在用户浏览器的「本地工作区」侧栏：图片/PDF/视频/文本立即预览，Office 显示定位/打开按钮。每个最终成品生成后立即调用一次（主成果优先，一批最多 3 个）；回复正文里同时附上相对工作区根的完整路径。细节见 sidecar_guide。要展示大量图片/复杂内容时，优先生成带分类、筛选和「保存当前页面内容」按钮的本地交互 HTML；必须在 <head> 加 <meta name="gsc-preview-save" content="1">，预览才会注入 GSC.saveCurrentPage(payload)。按钮保存最新 <name>.saved.json/.saved.html，并把每轮归档到 <name>.saved-history/；保存需要写权限，保存后若自动唤醒开启且侧栏已连接会自动通知 Gemini；用户保存后用 fs_read_batch 读取 payload（没有则读 state）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '工作区内的文件或目录路径' },
        mode: { type: 'string', enum: ['auto', 'preview', 'dir'], description: 'auto=按类型自动（默认）；preview=强制预览；dir=只切换到目录' },
        note: { type: 'string', description: '可选：给用户看的一句话说明' },
      },
      required: [],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'sidecar_guide',
    description: '读取「侧栏工作区使用规范」：成品如何推到用户浏览器侧栏、回复里如何附路径、哪些不要推。开工前或不确定时先调用一次。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'search_files',
    description: '全工作区全文检索（支持文本、.docx、.xlsx），仅返回命中路径、位置与前后文摘录，不浪费上下文额度。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词或正则表达式' },
        search_root: { type: 'string', description: '限定检索子目录，默认 "."' },
        extensions: { type: 'array', items: { type: 'string' }, description: '限定扩展名，如 [".docx", ".xlsx", ".md"]' },
        regex: { type: 'boolean', description: '是否启用正则，默认 false' },
        case_sensitive: { type: 'boolean', description: '是否区分大小写，默认 false' },
        max_results: { type: 'number', description: '最大返回条数，默认 50' },
        max_per_file: { type: 'number', description: '单文件最大命中数，默认 8' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'get_panel_state',
    description: '读取用户侧栏当前视角（正在浏览的目录和正在预览的文件）、权限模式、后台运行任务和待审批状态。',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const HANDLERS = {
  fs_read_batch: toolFsReadBatch,
  fs_write_batch: toolFsWriteBatch,
  fs_edit_file: toolFsEditFile,
  fs_manage: toolFsManage,
  run_cmd: toolRunCmd,
  preview_grid: toolPreviewGrid,
  harvest_gemini_images: toolHarvestGeminiImages,
  push_image_to_gemini: toolPushImageToGemini,
  capture_screenshot: toolCaptureScreenshot,
  open_file: toolOpenFile,
  wake_gemini: toolWakeGemini,
  update_goal: toolUpdateGoal,
  show_in_panel: toolShowInPanel,
  add_goal: toolAddGoal,
  complete_goal: toolCompleteGoal,
  list_goals: toolListGoals,
  sidecar_guide: toolSidecarGuide,
  search_files: toolSearchFiles,
  get_panel_state: async () => ok({ ok: true, workspace: WORKSPACE, permission: PERMISSION, focus: panelFocus.get(), panel_clients: panelSubs.size, running_jobs: [...runningJobs.values()].map(jobSummary), recent_bg_jobs: recentBgJobs.slice(0, 5), pending_approvals: approvalGate.list(), approval_gate_enabled: approvalGate.enabled }),
};

// ---------- MCP ----------
async function handleRpc(msg) {
  const { id, method, params } = msg;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0', id,
      result: {
        protocolVersion: ['2024-11-05', '2025-03-26', '2025-06-18'].includes(params?.protocolVersion) ? params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions: 'GemSideMCP 本地工作区桥（Chrome 侧栏扩展直连）。优先使用原生原子工具：fs_read_batch / fs_write_batch / fs_edit_file（局部精准替换并自动记录 Checkpoint）/ fs_manage / search_files / run_cmd（支持后台托管与完成自动唤醒）/ capture_screenshot / preview_grid / push_image_to_gemini（支持图片、短视频、PDF、音频直传）/ show_in_panel（支持工作区文件与本地网站预览；多图/复杂内容优先生成带分类、筛选和「保存当前页面内容」按钮的本地交互 HTML，并在 <head> 声明 <meta name="gsc-preview-save" content="1"> 以注入 GSC.saveCurrentPage(payload)；保存为同目录 <name>.saved.json/.saved.html 并归档 <name>.saved-history/，保存需写权限，保存后若开启了自动唤醒且侧栏已连接会自动通知 Gemini；用户保存后用 fs_read_batch 读取 payload（没有则读 state））。',
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
  if (method === 'tools/call') {
    const name = params?.name;
    const fn = HANDLERS[name];
    if (!fn) return { jsonrpc: '2.0', id, error: { code: -32601, message: '未知工具：' + name } };
    const args = params?.arguments || {};
    try {
      assertToolAllowed(name);
      let risk = null;
      if (CMD_POLICY.mode === 'full') {
        // 完全：不弹任何审批；权限档位、工作区边界和密钥隔离开关仍由服务端强制执行。
      } else if (name === 'run_cmd') {
        const commandCode = commandCodeOf(args);
        if (CMD_POLICY.mode === 'every' && commandCode) {
          if (commandCode.length > 20000) throw new Error('命令过长（' + commandCode.length + ' 字符，审批上限 20000），无法安全展示完整内容，已拒绝执行。请拆分命令或把脚本写入工作区文件后执行。');
          risk = { reason: '命令策略：逐条确认', summary: commandCode, summaryLen: commandCode.length, requireConfirm: commandCode.length > 2000 };
        } else if (CMD_POLICY.mode === 'auto') {
          risk = approvalGate.detectHighRisk(name, args, WORKSPACE);
        }
      } else {
        risk = approvalGate.detectHighRisk(name, args, WORKSPACE);
      }
      if (risk) {
        if (risk.reject) throw new Error(risk.reject);
        const apr = await approvalGate.requestApproval({
          tool: name,
          reason: risk.reason,
          summary: risk.summary,
          fpSource: JSON.stringify(args || {}),
          requireConfirm: risk.requireConfirm === true,
        });
        if (apr.status === 'pending') {
          const pendingRes = ok({
            pending_approval: true,
            approval_id: apr.id,
            reason: apr.reason,
            summary: apr.summary,
            note: uiT(
              '高危操作已暂停并推送到右侧栏顶部横幅等待用户审批（有效期 10 分钟）。请简短提示用户去侧栏点击「允许执行」或「拒绝」；用户点击「允许执行」后会自动颁发一次性放行凭证并唤醒你继续执行，不会超时。',
              'The high-risk operation is paused and pushed to the Side Panel banner for approval (valid for 10 minutes). Briefly ask the user to click "Allow" or "Deny" in the Side Panel. If they click "Allow", a one-time grant is issued automatically and you will be woken to continue.'
            ),
          });
          recordToolCall({ tool: name, args: briefArgs(args), ok: true, ms: 0, result: '等待侧栏审批', at: new Date().toISOString() });
          return { jsonrpc: '2.0', id, result: pendingRes };
        }
        if (apr.status === 'denied') throw new Error(uiT(`用户拒绝了高危操作（${risk.reason}）`, 'The user denied the high-risk action.'));
        if (apr.status === 'no_panel') throw new Error(apr.message);
      }
    } catch (e) {
      recordToolCall({ tool: name, args: briefArgs(args), ok: false, ms: 0, error: String(e.message || e), at: new Date().toISOString() });
      return { jsonrpc: '2.0', id, result: fail(e.message || String(e)) };
    }
    const t0 = Date.now();
    try {
      const result = await fn(args);
      recordToolCall({ tool: name, args: briefArgs(args), ok: true, ms: Date.now() - t0, result: briefResult(result), inChars: argsCharLen(args), outChars: resultCharLen(result), at: new Date().toISOString() });
      return { jsonrpc: '2.0', id, result };
    } catch (e) {
      recordToolCall({ tool: name, args: briefArgs(args), ok: false, ms: Date.now() - t0, error: String(e.message || e), at: new Date().toISOString() });
      return { jsonrpc: '2.0', id, result: fail(e.message || String(e)) };
    }
  }
  if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
  if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `未实现：${method}` } };
}

// ---------- OAuth ----------
const metadata = () => ({
  issuer: PUBLIC_URL,
  authorization_endpoint: `${PUBLIC_URL}/authorize`,
  token_endpoint: `${PUBLIC_URL}/token`,
  registration_endpoint: `${PUBLIC_URL}/register`,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
  scopes_supported: ['mcp', 'offline_access'],
});

function consentPage(params, rawState) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let rHost = '';
  try { rHost = new URL(String(params.redirect_uri || '')).hostname.toLowerCase(); } catch {}
  const redirectWarn = rHost && rHost !== 'gemini.google.com' && rHost !== 'oauth-redirect.googleusercontent.com'
    ? `<div class="warn">注意：回调地址 <code>${esc(params.redirect_uri)}</code> 不是 Gemini / Google OAuth 官方域名。仅在你信任该客户端时授权。</div>`
    : '';
  return `<!doctype html><html lang="zh"><meta charset="utf-8"><title>授权 Gemini 访问本地桥</title>
<style>body{font:15px/1.7 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:640px;margin:8vh auto;padding:0 20px;color:#222}
h1{font-size:20px}code{background:#f4f4f5;padding:2px 6px;border-radius:4px;font-size:13px}
.card{border:1px solid #e5e5e5;border-radius:10px;padding:16px 20px;background:#fafafa;margin:16px 0}
button{background:#1a73e8;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer}
li{margin:4px 0}.warn{border:1px solid #d93025;background:#fce8e6;color:#a50e0e;border-radius:8px;padding:10px 14px;margin:12px 0;font-weight:600}</style>
<h1>Authorize Gemini to access GemSideMCP</h1>
${redirectWarn}
<p>授权后，Gemini 可在 <code>${esc(WORKSPACE)}</code> 内：</p>
<ul>
  <li>读取、创建、修改工作区内的文件（批量读写、搜索、Checkpoint 快照）</li>
  <li>以当前系统用户身份执行任意命令与 Python/Node 脚本（run_cmd；<b>没有 OS 沙箱</b>，写权限下可读取本机密钥并改权限）</li>
  <li>在右侧栏预览交付物、生成预览拼图/截图、从对话回传图片</li>
  <li>按侧栏权限档位操作；匹配到规则的高危操作会请求侧栏确认（兜底，不是完整策略）</li>
</ul>
<div class="card"><b>客户端</b>：<code>${esc(params.client_id)}</code><br><b>回调</b>：<code>${esc(params.redirect_uri)}</code></div>
<form method="POST" action="/approve">
  ${Object.entries(params).filter(([k]) => k !== 'state')
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(Array.isArray(v) ? v.join(' ') : v)}">`).join('\n  ')}
  <input type="hidden" name="state_raw" value="${esc(rawState ?? '')}">
  <p style="color:#555;font-size:13px">本机授权码（防止他人远程授权）：见 <code>data/auth_pin.txt</code> 或 <code>node setup.mjs</code> 输出的 <code>oauth_approval_pin</code></p>
  <p><input type="password" name="auth_pin" autocomplete="off" required placeholder="p_xxxxxxxxxxxx" style="padding:8px 10px;border:1px solid #ccc;border-radius:8px;width:60%"></p>
  <button type="submit">允许</button>
</form></html>`;
}

function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function rawQuery(rawUrl) {
  const i = rawUrl.indexOf('?');
  const out = {};
  if (i < 0) return out;
  for (const part of rawUrl.slice(i + 1).split('&')) {
    if (!part) continue;
    const j = part.indexOf('=');
    let k = j < 0 ? part : part.slice(0, j);
    try { k = decodeURIComponent(k); } catch {}
    out[k] = j < 0 ? '' : part.slice(j + 1);
  }
  return out;
}

// ---------- 侧栏事件总线（SSE，供 show_in_panel 推送） ----------
const panelSubs = new Set();
let lastPanelEvent = null;

function pushEvent(name, data) {
  const payload = 'event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n';
  for (const res of panelSubs) {
    try { res.write(payload); } catch {}
  }
}

function pushPanelEvent(ev) {
  lastPanelEvent = ev;
  pushEvent('panel', ev);
}

const checkpoints = createCheckpointManager({ baseDir: DATA_DIR, pushEvent: (...a) => pushEvent(...a) });
const tunnelManager = createTunnelManager({ dataDir: DATA_DIR, port: PORT, publicUrl: PUBLIC_URL, pushEvent: (...a) => pushEvent(...a) });
const panelFocus = createPanelFocus();
const approvalGate = createApprovalGate({
  baseDir: DATA_DIR,
  pushEvent: (...a) => pushEvent(...a),
  getPanelClients: () => panelSubs.size,
  onDelayedAllow: (item) => {
    const wakeMsg = ensureMcpPrefix(uiT(
      `【已批准高危操作】用户已在侧栏点击「允许执行」（${item.reason}），一次性放行凭证已生效，请立即重新执行刚才被拦截的操作：${item.summary.slice(0, 120)}`,
      `[High-risk action approved] You clicked "Allow" in the Side Panel; the one-time grant is active. Re-run the blocked operation now: ${item.summary.slice(0, 120)}`
    ));
    item.wakeText = wakeMsg;
    const wakeTitle = uiT('已批准高危操作', 'High-risk action approved');
    if (panelSubs.size > 0) {
      pushEvent('goal-remind', { id: 'ap_' + Date.now(), title: wakeTitle, wakeText: wakeMsg });
    } else {
      reminderQueue.push({ id: 'ap_' + Date.now(), title: wakeTitle, at: new Date().toISOString(), wakeText: wakeMsg });
      if (reminderQueue.length > 50) reminderQueue.splice(0, reminderQueue.length - 50);
    }
  },
});
// The old toolbar approval-gate switch is gone. auto/every keep the high-risk
// gate on; full skips approval prompts entirely. Migrate a stale gate-off state.
if (CMD_POLICY.mode !== 'full') approvalGate.setEnabled(true);
const recentBgJobs = [];

const toolLog = [];
const ARTIFACTS_FILE = path.join(DATA_DIR, 'artifacts.jsonl');
const PLAN_FILE = path.join(DATA_DIR, 'plan.json');

const MCP_MENTION = process.env.MCP_MENTION || '@GemSideMCP';
function ensureMcpPrefix(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  return /^@/.test(t) ? t : MCP_MENTION + ' ' + t;
}

function resultCharLen(res) {
  try {
    return (res && res.content ? res.content : []).reduce(
      (acc, c) => acc + (c.type === 'text' ? String(c.text || '').length : 2000),
      0
    );
  } catch { return 0; }
}

function argsCharLen(args) {
  try { return JSON.stringify(args || {}).length; } catch { return 0; }
}

function briefArgs(args) {
  try {
    const t = JSON.stringify(args || {});
    return t.length > 200 ? t.slice(0, 197) + '...' : t;
  } catch { return ''; }
}

function briefResult(res) {
  try {
    const t = (res && res.content ? res.content : []).map((c) => (c.type === 'text' ? c.text : '[' + c.type + ']')).join(' ');
    return t.length > 180 ? t.slice(0, 177) + '...' : t;
  } catch { return ''; }
}

function recordToolCall(entry) {
  toolLog.unshift(entry);
  if (toolLog.length > 200) toolLog.length = 200;
  pushEvent('tool', entry);
}

async function recordArtifact(art) {
  try { await fsp.appendFile(ARTIFACTS_FILE, JSON.stringify(art) + '\n', 'utf8'); } catch {}
}

// ---------- Sidecar 文件 API（给 Gemini 侧边栏脚本用） ----------
const SIDECAR_TOKEN = (() => {
  const f = path.join(DATA_DIR, 'sidecar_token.txt');
  try {
    const t = fs.readFileSync(f, 'utf8').trim();
    if (t) return t;
  } catch {}
  const t = 'sc_' + randomBytes(16).toString('hex');
  try { fs.writeFileSync(f, t + '\n', { encoding: 'utf8', mode: 0o600 }); } catch {}
  return t;
})();

const SIDECAR_SKIP = new Set(['.git', 'node_modules', '__pycache__', '.tmp', 'pylibs', '.open-queue', '.chrome-debug-profile', 'dist', 'bin']);
const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);
const VID_EXT = new Set(['.mp4', '.webm', '.mov', '.m4v', '.mkv']);
const OFFICE_EXT = new Set(['.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx']);

function extOf(name) {
  const e = path.extname(name).toLowerCase();
  return e || (name.startsWith('.') ? name.toLowerCase() : '');
}

const TEXT_EXT = new Set([
  '.md', '.txt', '.json', '.csv', '.ps1', '.log', '.py', '.js', '.mjs', '.ts', '.html', '.htm',
  '.css', '.xml', '.yml', '.yaml', '.ini', '.bat', '.cmd', '.vbs', '.sh', '.srt', '.vtt', '.gitignore', '.env',
]);

function sidecarKind(ext) {
  if (IMG_EXT.has(ext)) return 'image';
  if (VID_EXT.has(ext)) return 'video';
  if (ext === '.pdf') return 'pdf';
  if (OFFICE_EXT.has(ext)) return 'office';
  if (TEXT_EXT.has(ext)) return 'text';
  return 'other';
}

const MIME = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.bmp': 'image/bmp', '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
};

const sidecarTickets = new Map();
function issueTicket(binding = null) {
  const tk = 'tk_' + randomBytes(16).toString('hex');
  sidecarTickets.set(tk, { exp: Date.now() + 10 * 60 * 1000, binding: binding || null });
  if (sidecarTickets.size > 200) {
    const now = Date.now();
    for (const [k, rec] of sidecarTickets) if (!rec || rec.exp < now) sidecarTickets.delete(k);
  }
  return tk;
}
function ticketRecord(tk) {
  const rec = sidecarTickets.get(tk);
  if (!rec) return null;
  if (rec.exp < Date.now()) { sidecarTickets.delete(tk); return null; }
  return rec;
}
function validTicket(tk) {
  return !!ticketRecord(tk);
}
function sidecarAuth(req, url, pathname = '') {
  const h = String(req.headers['x-gsc-token'] || '');
  const a = String(req.headers['authorization'] || '');
  const bearer = a.startsWith('Bearer ') ? a.slice(7).trim() : '';
  if (h && secretEquals(h, SIDECAR_TOKEN)) return true;
  if (bearer && secretEquals(bearer, SIDECAR_TOKEN)) return true;
  // 短时 ticket 只用于 SSE 事件流（EventSource 不能带请求头）；其它 /api/* 一律要求长期 token 请求头。
  if (pathname !== '/api/events') return false;
  const tk = url.searchParams.get('ticket') || '';
  const rec = ticketRecord(tk);
  return !!rec && !rec.binding;
}

function sidecarCors(res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://gemini.google.com');
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, range, x-gsc-token, authorization, x-gsc-lang');
  res.setHeader('Access-Control-Expose-Headers', 'content-length, content-range, accept-ranges');
}

async function sidecarList(dirRel) {
  const base = insideWorkspace(dirRel || '.');
  const st = await fsp.stat(base).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error('目录不存在：' + dirRel);
  const items = [];
  for (const e of await fsp.readdir(base, { withFileTypes: true })) {
    if (e.name.startsWith('.') && e.name !== '.open-queue') continue;
    if (SIDECAR_SKIP.has(e.name)) continue;
    const abs = path.join(base, e.name);
    const rel = path.relative(WORKSPACE, abs).split(path.sep).join('/');
    try {
      if (e.isDirectory()) {
        items.push({ name: e.name, path: rel, kind: 'dir', size: 0, mtime: (await fsp.stat(abs)).mtime.toISOString() });
      } else {
        const s = await fsp.stat(abs);
        const ext = extOf(e.name);
        items.push({ name: e.name, path: rel, kind: sidecarKind(ext), ext, size: s.size, mtime: s.mtime.toISOString() });
      }
    } catch {}
    if (items.length >= 400) break;
  }
  items.sort((a, b) => (a.kind === 'dir' ? -1 : b.kind === 'dir' ? 1 : a.name.localeCompare(b.name, 'zh')));
  return items;
}

async function sidecarServeRaw(req, res, relPath) {
  const abs = insideWorkspace(relPath);
  const st = await fsp.stat(abs).catch(() => null);
  if (!st || !st.isFile()) { sidecarCors(res); res.writeHead(404); return res.end('not found'); }
  const ext = extOf(path.basename(abs));
  const mime = MIME[ext] || (TEXT_EXT.has(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
  sidecarCors(res);
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(String(range));
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : st.size - 1;
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end >= st.size) end = st.size - 1;
    if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
    res.writeHead(206, {
      'Content-Type': mime,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${st.size}`,
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(abs, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': mime, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
  fs.createReadStream(abs).pipe(res);
}

// ---------- HTTP ----------
const baseHandler = async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const p = url.pathname;
  const role = req.__gscRole || 'mcp';
  const sidecarOnly = p === '/api' || p.startsWith('/api/') || p === '/preview' || p === '/preview-auth' || p.startsWith('/preview/');
  const previewOnly = p === '/preview' || p === '/preview-auth' || p.startsWith('/preview/');
  if (role === 'sidecar' && (!sidecarOnly || previewOnly)) return send(res, 404, { error: 'not found' });
  if (role === 'mcp' && sidecarOnly) return send(res, 404, { error: 'not found' });
  if (role === 'preview' && !previewOnly) return send(res, 404, { error: 'not found' });
  if (p !== '/health') {
    log('REQ', req.method, p, 'ua=' + String(req.headers['user-agent'] || '').slice(0, 40), 'ip=' + String(req.socket.remoteAddress || ''));
  }
  const readBody = async (limit = 32 * 1024 * 1024) => {
    const chunks = [];
    let total = 0;
    for await (const c of req) {
      total += c.length;
      if (total > limit) {
        const err = new Error('request body too large');
        err.code = 'BODY_TOO_LARGE';
        err.statusCode = 413;
        throw err;
      }
      chunks.push(c);
    }
    return Buffer.concat(chunks).toString('utf8');
  };
  const readBodySafe = async (limit) => {
    try {
      return { ok: true, text: await readBody(limit) };
    } catch (e) {
      if (e && (e.code === 'BODY_TOO_LARGE' || e.statusCode === 413)) {
        send(res, 413, { error: 'payload_too_large' });
        return { ok: false };
      }
      throw e;
    }
  };

  if (req.method === 'GET' && p === '/health') return send(res, 200, { ok: true, server: SERVER_NAME, version: SERVER_VERSION });
  if (req.method === 'GET' && (p === '/.well-known/oauth-authorization-server' || p === '/.well-known/openid-configuration')) return send(res, 200, metadata());
  if (req.method === 'GET' && p === '/.well-known/oauth-protected-resource')
    return send(res, 200, { resource: `${PUBLIC_URL}/mcp`, authorization_servers: [PUBLIC_URL] });

  if (req.method === 'POST' && p === '/register') {
    const rb = await readBodySafe(64 * 1024);
    if (!rb.ok) return;
    let meta = {};
    try { meta = JSON.parse(rb.text || '{}'); } catch {}
    const ruris = Array.isArray(meta.redirect_uris)
      ? meta.redirect_uris.filter((x) => typeof x === 'string')
      : (typeof meta.redirect_uris === 'string' ? [meta.redirect_uris] : []);
    if (!ruris.length) {
      return send(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris is required' });
    }
    if (ruris.some((u) => !isAllowedRedirectUri(u))) {
      return send(res, 400, { error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https://gemini.google.com/..., https://oauth-redirect.googleusercontent.com/..., or loopback http://127.0.0.1 / http://localhost (other *.google.com hosts are not allowed)' });
    }
    const nowReg = Date.now();
    while (registerTimes.length && nowReg - registerTimes[0] > 10 * 60 * 1000) registerTimes.shift();
    if (registerTimes.length >= 20) return send(res, 429, { error: 'too_many_requests' });
    registerTimes.push(nowReg);
    if (clients.size >= 200) {
      const cutoff = nowReg - 5 * 60 * 1000;
      const disposable = [...clients.entries()]
        .filter(([, c]) => !c.authorizedAt && (!c.createdAt || c.createdAt < cutoff))
        .sort((a, b) => (a[1].createdAt || 0) - (b[1].createdAt || 0));
      for (const [id] of disposable) {
        if (clients.size < 200) break;
        clients.delete(id);
      }
      if (disposable.length) { saveClients(); log('DCR cleanup', 'removed=' + disposable.length); }
    }
    if (clients.size >= 200) {
      return send(res, 429, { error: 'client_limit_reached', error_description: 'too many registered clients; remove old entries from data/clients.json or reuse an existing client' });
    }
    const cid = 'gemini-local-' + randomBytes(8).toString('hex');
    const secret = 'sec_' + randomBytes(20).toString('hex');
    clients.set(cid, { secret, redirectUris: ruris, createdAt: nowReg });
    saveClients();
    log('DCR', cid, 'redirects=' + ruris.length);
    return send(res, 201, {
      client_id: cid, client_secret: secret,
      client_id_issued_at: Math.floor(Date.now() / 1000), client_secret_expires_at: 0,
      redirect_uris: ruris, grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: 'client_secret_post',
    });
  }

  if (req.method === 'GET' && p === '/authorize') {
    const q = Object.fromEntries(url.searchParams.entries());
    const qRaw = rawQuery(req.url);
    if (!q.client_id || !q.redirect_uri) return send(res, 400, { error: 'invalid_request' });
    if (!clientSecretOf(q.client_id)) return send(res, 400, { error: 'invalid_client', error_description: 'unknown client_id' });
    if (!clientRedirectAllowed(q.client_id, q.redirect_uri)) {
      return send(res, 400, { error: 'invalid_request', error_description: 'redirect_uri not allowed' });
    }
    if (!q.code_challenge || q.code_challenge_method !== 'S256') {
      return send(res, 400, { error: 'invalid_request', error_description: 'PKCE S256 required' });
    }
    const st = q.state || '';
    const stRaw = qRaw.state || '';
    log('authorize', { client: String(q.client_id).slice(0, 24), redirectHost: (() => { try { return new URL(q.redirect_uri).host; } catch { return 'bad'; } })(), stateLen: st.length });
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(consentPage(q, stRaw));
  }

  if (req.method === 'POST' && p === '/approve') {
    const rb = await readBodySafe(64 * 1024);
    if (!rb.ok) return;
    const form = Object.fromEntries(new URLSearchParams(rb.text));
    const stateRaw = form.state_raw ?? '';
    if (!form.redirect_uri || !form.code_challenge || !form.client_id) return send(res, 400, { error: 'invalid_request' });
    if (!clientSecretOf(form.client_id)) return send(res, 400, { error: 'invalid_client', error_description: 'unknown client_id' });
    if (!clientRedirectAllowed(form.client_id, form.redirect_uri)) {
      return send(res, 400, { error: 'invalid_request', error_description: 'redirect_uri not allowed' });
    }
    if (form.code_challenge_method !== 'S256') return send(res, 400, { error: 'invalid_request' });
    if (pinRateLimited(form.client_id)) {
      res.writeHead(429, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<h3>尝试过多</h3><p>请 10 分钟后再试。</p>');
    }
    if (!secretEquals(form.auth_pin, AUTH_PIN)) {
      recordPinFailure(form.client_id);
      log('approve reject: bad auth_pin');
      res.writeHead(403, { 'content-type': 'text/html; charset=utf-8' });
      return res.end('<h3>授权码错误</h3><p>请输入本机 <code>data/auth_pin.txt</code> 中的授权码（或 <code>setup.mjs</code> 输出的 <code>oauth_approval_pin</code>）。</p>');
    }
    const code = 'code_' + randomBytes(20).toString('hex');
    codes.set(code, { challenge: form.code_challenge, redirectUri: form.redirect_uri, clientId: form.client_id, scope: form.scope || 'mcp', expires: Date.now() + 10 * 60 * 1000 });
    const dcrApproved = clients.get(form.client_id);
    if (dcrApproved) { dcrApproved.authorizedAt = Date.now(); saveClients(); }
    const sep = form.redirect_uri.includes('?') ? '&' : '?';
    let loc = `${form.redirect_uri}${sep}code=${encodeURIComponent(code)}`;
    if (stateRaw) loc += `&state=${stateRaw}`;
    let host = 'bad';
    try { host = new URL(form.redirect_uri).host; } catch {}
    log('approve ->', host, 'client=' + String(form.client_id).slice(0, 20));
    res.writeHead(303, { location: loc });
    return res.end();
  }

  if (req.method === 'POST' && (p === '/token' || p === '/oauth/token')) {
    const rb = await readBodySafe(64 * 1024);
    if (!rb.ok) return;
    const form = Object.fromEntries(new URLSearchParams(rb.text));
    let clientId = form.client_id;
    let clientSecret = form.client_secret;
    const auth = req.headers['authorization'] || '';
    if (auth.startsWith('Basic ')) {
      const [i, s] = Buffer.from(auth.slice(6), 'base64').toString('utf8').split(':');
      clientId = clientId || i;
      clientSecret = clientSecret || s;
    }
    const verifyClient = (cid, secret) => {
      const expected = clientSecretOf(cid);
      return !!expected && secretEquals(secret, expected);
    };
    if (form.grant_type === 'refresh_token') {
      const rec = tokens.get(form.refresh_token);
      if (!rec || rec.kind !== 'refresh') { log('refresh reject'); return send(res, 400, { error: 'invalid_grant' }); }
      if ((rec.expires || 0) < Date.now()) { tokens.delete(form.refresh_token); log('refresh reject: expired'); return send(res, 400, { error: 'invalid_grant' }); }
      if (!rec.clientId) { log('refresh reject: legacy token'); return send(res, 400, { error: 'invalid_grant' }); }
      if (rec.legacy) {
        if (!secretEquals(clientSecret, CLIENT_SECRET)) { log('refresh reject: bad secret (legacy)'); return send(res, 401, { error: 'invalid_client' }); }
        tokens.delete(form.refresh_token);
        const t = issueToken(rec.clientId);
        log('refresh issued (legacy, rotated)');
        return send(res, 200, { access_token: t.access, token_type: 'Bearer', expires_in: 86400, refresh_token: t.refresh, scope: 'mcp' });
      }
      if (!verifyClient(rec.clientId, clientSecret) || (clientId && clientId !== rec.clientId)) {
        log('refresh reject: bad client');
        return send(res, 401, { error: 'invalid_client' });
      }
      tokens.delete(form.refresh_token);
      const t = issueToken(rec.clientId);
      log('refresh issued (rotated)');
      return send(res, 200, { access_token: t.access, token_type: 'Bearer', expires_in: 86400, refresh_token: t.refresh, scope: 'mcp' });
    }
    log('token request', { client: String(clientId || '(none)').slice(0, 26), hasSecret: !!clientSecret, hasVerifier: !!form.code_verifier, hasCode: !!form.code });
    const rec = codes.get(form.code);
    if (!rec) { log('token reject: unknown code'); return send(res, 400, { error: 'invalid_grant' }); }
    codes.delete(form.code);
    if (rec.expires < Date.now()) { log('token reject: expired'); return send(res, 400, { error: 'invalid_grant', error_description: 'expired' }); }
    if (rec.redirectUri !== form.redirect_uri) { log('token reject: redirect mismatch'); return send(res, 400, { error: 'invalid_grant', error_description: 'redirect_uri mismatch' }); }
    if (!clientId || clientId !== rec.clientId) { log('token reject: client mismatch'); return send(res, 400, { error: 'invalid_grant' }); }
    if (!verifyClient(rec.clientId, clientSecret)) { log('token reject: bad secret'); return send(res, 401, { error: 'invalid_client' }); }
    if (!form.code_verifier) { log('token reject: no verifier'); return send(res, 400, { error: 'invalid_request', error_description: 'code_verifier required' }); }
    const calc = createHash('sha256').update(form.code_verifier).digest('base64url');
    if (calc !== rec.challenge) { log('token reject: PKCE'); return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE failed' }); }
    const t = issueToken(rec.clientId);
    log('token issued');
    return send(res, 200, { access_token: t.access, token_type: 'Bearer', expires_in: 86400, refresh_token: t.refresh, scope: rec.scope || 'mcp' });
  }

  if (p === '/mcp' || p === '/mcp/') {
    const mcpStartedAt = Date.now();
    let mcpMethod = '';
    let mcpTool = '';
    let mcpClientClosed = false;
    let mcpResponseFinished = false;
    let mcpSlowTimer = null;
    const mcpLabel = () => `method=${mcpMethod || req.method}${mcpTool ? ` tool=${mcpTool}` : ''}`;
    const auth = req.headers['authorization'] || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!bearer || !validToken(bearer)) {
      return send(res, 401, { error: 'unauthorized' }, {
        'www-authenticate': `Bearer resource_metadata="${PUBLIC_URL}/.well-known/oauth-protected-resource"`,
      });
    }
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); return res.end('use POST'); }
    res.on('finish', () => {
      mcpResponseFinished = true;
      if (mcpSlowTimer) clearTimeout(mcpSlowTimer);
      log('mcp_http', mcpLabel(), `status=${res.statusCode}`, `ms=${Date.now() - mcpStartedAt}`);
    });
    res.on('close', () => {
      if (mcpSlowTimer) clearTimeout(mcpSlowTimer);
      if (!mcpResponseFinished) {
        mcpClientClosed = true;
        log('mcp_client_closed', mcpLabel(), 'status=none', `ms=${Date.now() - mcpStartedAt}`);
      }
    });
    mcpSlowTimer = setTimeout(() => {
      if (!mcpResponseFinished) log('mcp_slow', mcpLabel(), 'still_running=true', `client=${mcpClientClosed ? 'closed_early' : 'open'}`);
    }, 45000);
    mcpSlowTimer.unref?.();
    const rb = await readBodySafe(32 * 1024 * 1024);
    if (!rb.ok) return;
    let body;
    try { body = JSON.parse(rb.text); } catch {
      return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
    }
    if (Array.isArray(body)) {
      if (!body.length) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
      mcpMethod = 'batch(' + body.length + ')';
      const batchTools = [...new Set(body
        .filter((item) => item && item.method === 'tools/call' && item.params && item.params.name)
        .map((item) => String(item.params.name)))];
      if (batchTools.length) mcpTool = batchTools.slice(0, 4).join(',') + (batchTools.length > 4 ? ',…' : '');
      const outs = [];
      for (const item of body) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          outs.push({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
          continue;
        }
        if (item.id === undefined) { try { await handleRpc(item); } catch {} continue; }
        outs.push(await handleRpc(item));
      }
      log('mcp', mcpMethod, outs.some((o) => o && o.error) ? 'ERR' : 'ok', `ms=${Date.now() - mcpStartedAt}`, mcpTool ? `tool=${mcpTool}` : '', `client=${(mcpClientClosed || res.destroyed) ? 'closed_early' : 'open'}`);
      if (!outs.length) { res.writeHead(202); return res.end(); }
      return send(res, 200, outs);
    }
    if (!body || typeof body !== 'object') return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
    mcpMethod = body.method || '?';
    mcpTool = body.method === 'tools/call' && body.params && body.params.name ? String(body.params.name) : '';
    if (body.id === undefined) {
      try { await handleRpc(body); } catch {}
      log('mcp', mcpMethod, 'notify', `ms=${Date.now() - mcpStartedAt}`, mcpTool ? `tool=${mcpTool}` : '', `client=${(mcpClientClosed || res.destroyed) ? 'closed_early' : 'open'}`);
      res.writeHead(202);
      return res.end();
    }
    const out = await handleRpc(body);
    log('mcp', mcpMethod, out?.error ? 'ERR' : 'ok', `ms=${Date.now() - mcpStartedAt}`, mcpTool ? `tool=${mcpTool}` : '', `client=${(mcpClientClosed || res.destroyed) ? 'closed_early' : 'open'}`);
    return send(res, 200, out, { 'content-type': 'application/json' });
  }

  // ---------- Sidecar 路由（给浏览器侧边栏用，仅本机 + 指定来源） ----------
  if (p === '/preview/__gsc_save.js' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/javascript; charset=utf-8',
      'Content-Length': Buffer.byteLength(PREVIEW_SAVE_HELPER),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(PREVIEW_SAVE_HELPER);
  }

  if (p === '/preview-auth') {
    const qTicket = url.searchParams.get('ticket') || '';
    const rec = qTicket ? ticketRecord(qTicket) : null;
    const file = url.searchParams.get('file') || '';
    const qLangRaw = url.searchParams.get('lang');
    const qLang = (qLangRaw === 'en' || qLangRaw === 'zh') ? qLangRaw : '';
    if (!rec || !rec.binding) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('forbidden');
    }
    try {
      const abs = insideWorkspace(file);
      const st = await fsp.stat(abs).catch(() => null);
      if (!st || !st.isFile()) throw new Error('not found');
      const rel = path.relative(WORKSPACE, abs).split(path.sep).join('/');
      const root = rec.binding.root;
      if (root !== '' && rel !== root && !rel.startsWith(root + '/')) throw new Error('forbidden');
      const enc = rel.split('/').map(encodeURIComponent).join('/');
      res.writeHead(302, {
        'Set-Cookie': `gsc_t=${encodeURIComponent(qTicket)}; Path=/preview; HttpOnly; SameSite=Lax; Max-Age=600`,
        'Location': `/preview/${enc}${qLang ? '?lang=' + qLang : ''}`,
        'Cache-Control': 'no-store',
      });
      return res.end();
    } catch (e) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('forbidden');
    }
  }
  if (p === '/preview' || p.startsWith('/preview/')) {
    const qTicket = url.searchParams.get('ticket') || '';
    const cMatch = String(req.headers.cookie || '').match(/(?:^|;\s*)gsc_t=([^;]+)/);
    const cTok = cMatch ? decodeURIComponent(cMatch[1]) : '';
    const qRec = qTicket ? ticketRecord(qTicket) : null;
    const cRec = (!qRec && cTok) ? ticketRecord(cTok) : null;
    const tRec = qRec || cRec;
    if (!tRec) {
      res.writeHead(401, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('unauthorized');
    }
    const authedByTicket = !!qRec;
    const previewRoot = tRec.binding && typeof tRec.binding.root === 'string' ? tRec.binding.root : null;
    if (previewRoot === null) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end('preview ticket required');
    }
    try {
      if (p === '/preview/__gsc_save') {
        if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' }); return res.end('use POST'); }
        const sendJson = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
        if (PERMISSION === 'read') return sendJson(403, { ok: false, error: '保存当前页面内容需要写权限；当前为只读，请先在侧栏提高权限档位。' });
        const rb = await readBodySafe(8 * 1024 * 1024);
        if (!rb.ok) return;
        let body;
        try { body = JSON.parse(rb.text || '{}'); } catch { return sendJson(400, { ok: false, error: 'invalid JSON' }); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return sendJson(400, { ok: false, error: 'invalid payload' });
        if (body.lang === 'en' || body.lang === 'zh') setUiLang(String(body.lang));
        let rawPage = String(body.page || '').trim();
        try { rawPage = decodeURIComponent(rawPage); } catch {}
        rawPage = rawPage.replace(/^\/+/, '').replace(/\\/g, '/');
        if (!/\.html?$/i.test(rawPage)) return sendJson(400, { ok: false, error: 'page must be an .html/.htm preview' });
        const pageAbs = insideWorkspace(rawPage);
        const pst = await fsp.stat(pageAbs).catch(() => null);
        if (!pst || !pst.isFile()) return sendJson(404, { ok: false, error: 'preview page not found' });
        const pageRel = path.relative(WORKSPACE, pageAbs).split(path.sep).join('/');
        if (!pageRel || pageRel === '..' || pageRel.startsWith('../') || path.isAbsolute(pageRel)) return sendJson(403, { ok: false, error: 'page outside workspace' });
        if (previewRoot !== '' && pageRel !== previewRoot && !pageRel.startsWith(previewRoot + '/')) return sendJson(403, { ok: false, error: 'page outside preview scope' });
        const baseRel = pageRel.replace(/\.html?$/i, '');
        const stateRel = baseRel + '.saved.json';
        const htmlRel = baseRel + '.saved.html';
        const historyDirRel = baseRel + '.saved-history';
        const title = typeof body.title === 'string' ? body.title.slice(0, 500) : '';
        const htmlText = typeof body.html === 'string' ? body.html : '';
        const keepHtml = htmlText.length > 0 && htmlText.length <= 4000000;
        const notifyRequested = body.notify !== false;
        let stateAbs, htmlAbs, historyDirAbs, historyStateAbs, historyHtmlAbs;
        try {
          stateAbs = insideWorkspaceWrite(stateRel);
          htmlAbs = insideWorkspaceWrite(htmlRel);
          historyDirAbs = insideWorkspaceWrite(historyDirRel);
        } catch (e) {
          return sendJson(403, { ok: false, error: String(e.message || e) });
        }
        async function assertNoSymlinkComponents(rel) {
          const parts = String(rel).split('/').filter(Boolean);
          let cur = WORKSPACE;
          for (const part of parts) {
            if (part === '..') throw new Error('路径越界');
            cur = path.join(cur, part);
            const st = await fsp.lstat(cur).catch((err) => { if (err && err.code === 'ENOENT') return null; throw err; });
            if (!st) break;
            if (st.isSymbolicLink()) throw new Error('保存目标路径包含符号链接，已拒绝写入');
          }
        }
        async function assertFileTarget(abs, rel) {
          await assertNoSymlinkComponents(rel);
          const lst = await fsp.lstat(abs).catch((err) => { if (err && err.code === 'ENOENT') return null; throw err; });
          if (lst && lst.isSymbolicLink()) throw new Error('保存目标是符号链接，已拒绝写入');
          if (lst && !lst.isFile()) throw new Error('保存目标不是普通文件');
        }
        async function assertDirTarget(abs, rel) {
          await assertNoSymlinkComponents(rel);
          const lst = await fsp.lstat(abs).catch((err) => { if (err && err.code === 'ENOENT') return null; throw err; });
          if (lst && lst.isSymbolicLink()) throw new Error('保存历史目录是符号链接，已拒绝写入');
          if (lst && !lst.isDirectory()) throw new Error('保存历史路径不是目录');
        }
        const historyStamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomBytes(3).toString('hex');
        const historyStateRel = historyDirRel + '/' + historyStamp + '.json';
        const historyHtmlRel = historyDirRel + '/' + historyStamp + '.html';
        try {
          await assertFileTarget(stateAbs, stateRel);
          if (keepHtml) await assertFileTarget(htmlAbs, htmlRel);
          await assertDirTarget(historyDirAbs, historyDirRel);
          historyStateAbs = insideWorkspaceWrite(historyStateRel);
          await assertFileTarget(historyStateAbs, historyStateRel);
          if (keepHtml) {
            historyHtmlAbs = insideWorkspaceWrite(historyHtmlRel);
            await assertFileTarget(historyHtmlAbs, historyHtmlRel);
          }
        } catch (e) {
          return sendJson(403, { ok: false, error: String(e.message || e) });
        }
        const doc = {
          schema: 'gsc-page-content/1',
          page: pageRel,
          savedAt: new Date().toISOString(),
          title,
          state: body.state === undefined ? null : body.state,
          payload: body.payload === undefined ? null : body.payload,
          htmlFile: keepHtml ? htmlRel : null,
        };
        if (body.htmlOmitted === true || htmlText.length > 4000000) doc.htmlOmitted = true;
        const historyDoc = Object.assign({}, doc, { htmlFile: keepHtml ? historyHtmlRel : null });
        try {
          await fsp.mkdir(historyDirAbs, { recursive: true });
          await fsp.writeFile(historyStateAbs, JSON.stringify(historyDoc, null, 2) + '\n', 'utf8');
          if (keepHtml) await fsp.writeFile(historyHtmlAbs, htmlText, 'utf8');
        } catch (e) {
          return sendJson(500, { ok: false, error: '保存历史失败：' + String(e.message || e) });
        }
        const cps = [];
        try {
          const stateCp = await checkpoints.snapshotBefore(stateAbs, stateRel, 'preview:save-page').catch(() => null);
          cps.push(stateCp);
          await fsp.writeFile(stateAbs, JSON.stringify(doc, null, 2) + '\n', 'utf8');
          await checkpoints.commitAfter(stateCp).catch(() => null);
          if (keepHtml) {
            const htmlCp = await checkpoints.snapshotBefore(htmlAbs, htmlRel, 'preview:save-page').catch(() => null);
            cps.push(htmlCp);
            await fsp.writeFile(htmlAbs, htmlText, 'utf8');
            await checkpoints.commitAfter(htmlCp).catch(() => null);
          }
        } catch (e) {
          return sendJson(500, { ok: false, error: '保存失败：' + String(e.message || e) });
        }
        let notified = false;
        let notifyQueued = false;
        let notifySkipped = '';
        let notifyError = '';
        if (!notifyRequested) {
          notifySkipped = 'disabled';
        } else if (!AUTO_WAKE) {
          notifySkipped = 'auto_wake_off';
        } else if (panelSubs.size <= 0) {
          notifySkipped = 'no_panel';
        } else {
          const wakeText = uiT(
            '【预览页已保存】用户点击了「保存当前页面内容」：' + pageRel + '。最新状态：' + stateRel + (keepHtml ? '，页面快照：' + htmlRel : '') + '。该页的历史归档目录：' + historyDirRel + '/。请读取最新保存结果并继续。',
            '[Preview page saved] The user clicked "Save current page content": ' + pageRel + '. Latest state: ' + stateRel + (keepHtml ? ', page snapshot: ' + htmlRel : '') + '. History archive directory: ' + historyDirRel + '/. Read the latest saved result and continue.'
          );
          try {
            const wr = await callSidepanelRpc('send-text', { text: wakeText, defer: true }, 3000);
            if (wr && wr.ok) {
              notified = true;
              notifyQueued = !!wr.queued;
            } else {
              notifyError = (wr && wr.error) || '侧栏未响应';
            }
          } catch (e) {
            notifyError = String(e.message || e);
          }
        }
        return sendJson(200, {
          ok: true,
          path: stateRel,
          htmlPath: keepHtml ? htmlRel : null,
          historyDir: historyDirRel,
          historyPath: historyStateRel,
          historyHtmlPath: keepHtml ? historyHtmlRel : null,
          htmlOmitted: doc.htmlOmitted === true,
          checkpoints: cps.filter(Boolean).map((t) => t.id),
          notified,
          notify_queued: notifyQueued,
          notify_skipped: notifySkipped || undefined,
          notify_error: notifyError || undefined,
        });
      }
      let rel = decodeURIComponent(p.slice('/preview/'.length));
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      let abs = insideWorkspace(rel);
      let st = await fsp.stat(abs).catch(() => null);
      if (st && st.isDirectory()) {
        abs = insideWorkspace(path.posix.join(rel, 'index.html'));
        st = await fsp.stat(abs).catch(() => null);
      }
      if (!st || !st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('not found');
      }
      const servedRel = path.relative(WORKSPACE, abs).split(path.sep).join('/');
      if (previewRoot !== '' && servedRel !== previewRoot && !servedRel.startsWith(previewRoot + '/')) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('forbidden');
      }
      const ext = extOf(path.basename(abs));
      const cleanExt = String(ext || '').replace(/^\./, '').toLowerCase();
      const WEB_MIME = { html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'application/javascript; charset=utf-8', mjs: 'application/javascript; charset=utf-8', svg: 'image/svg+xml', json: 'application/json; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', woff2: 'font/woff2' };
      const mime = WEB_MIME[cleanExt] || MIME[ext] || MIME[cleanExt] || (TEXT_EXT.has(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
      const headers = { 'Content-Type': mime, 'Content-Length': st.size, 'Cache-Control': 'no-store' };
      if (cleanExt === 'html' || cleanExt === 'htm' || cleanExt === 'svg') {
        headers['Content-Security-Policy'] = PREVIEW_CSP;
        headers['X-Content-Type-Options'] = 'nosniff';
        headers['Referrer-Policy'] = 'no-referrer';
      }
      if (authedByTicket) {
        headers['Set-Cookie'] = `gsc_t=${encodeURIComponent(qTicket)}; Path=/preview; HttpOnly; SameSite=Lax; Max-Age=600`;
      }
      if (cleanExt === 'html' || cleanExt === 'htm') {
        let htmlText = await fsp.readFile(abs, 'utf8');
        const helperWanted = /<meta\b[^>]*\bname\s*=\s*["']gsc-preview-save["'][^>]*>/i.test(htmlText);
        if (helperWanted && !htmlText.includes('data-gsc-preview-helper')) {
          const helperTag = `<script src="/preview/__gsc_save.js" data-gsc-preview-helper="1" data-gsc-page="${encodeURIComponent(servedRel)}"></script>`;
          const lower = htmlText.toLowerCase();
          const at = lower.lastIndexOf('</body>');
          htmlText = at >= 0 ? htmlText.slice(0, at) + helperTag + htmlText.slice(at) : htmlText + helperTag;
        }
        headers['Content-Length'] = Buffer.byteLength(htmlText, 'utf8');
        res.writeHead(200, headers);
        return res.end(htmlText);
      }
      res.writeHead(200, headers);
      return fs.createReadStream(abs).pipe(res);
    } catch (e) {
      res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
      return res.end(String(e.message || e));
    }
  }

  if (p === '/api/health') {
    sidecarCors(res);
    return send(res, 200, { ok: true, name: 'GemSideMCP', version: SERVER_VERSION, port: SIDECAR_PORT });
  }
  if (p.startsWith('/api/')) {
    if (req.method === 'OPTIONS') { sidecarCors(res); res.writeHead(204); return res.end(); }
    if (!sidecarAuth(req, url, p)) { sidecarCors(res); return send(res, 401, { error: 'unauthorized' }); }
    try {
      const hl = String(req.headers['x-gsc-lang'] || '').toLowerCase();
      if (hl === 'en' || hl === 'zh') setUiLang(hl);
    } catch {}
    // The panel's Origin names the extension whose browser storage holds the token.
    if (req.headers.origin) keySandbox.noteExtensionOrigin(String(req.headers.origin));
    try {
      if (p === '/api/ticket') {
        let binding = null;
        const pv = url.searchParams.get('preview') || '';
        if (pv) {
          const abs = insideWorkspace(pv);
          const st = await fsp.stat(abs).catch(() => null);
          if (!st || !st.isFile()) throw new Error('预览文件不存在：' + pv);
          const relDir = path.relative(WORKSPACE, path.dirname(abs)).split(path.sep).join('/');
          binding = { root: relDir || '' };
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, ticket: issueTicket(binding), expires_in: 600 });
      }
      if (p === '/api/tokens/revoke' && req.method === 'POST') {
        const revoked = tokens.size;
        tokens.clear();
        codes.clear();
        saveTokens();
        sidecarCors(res);
        return send(res, 200, { ok: true, revoked });
      }
      if (p === '/api/workspace') {
        if (req.method === 'POST') {
          let obj = {};
          try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          const target = String(obj.root || '').trim();
          if (!target) throw new Error('root 不能为空');
          const abs = path.resolve(target);
          const st = await fsp.stat(abs).catch(() => null);
          if (!st || !st.isDirectory()) throw new Error('不是有效目录：' + abs);
          WORKSPACE = abs;
          await fsp.writeFile(path.join(DATA_DIR, 'workspace.txt'), abs + '\n', 'utf8');
          startFsWatch();
          log('workspace switched ->', abs);
          sidecarCors(res);
          return send(res, 200, { ok: true, root: WORKSPACE });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, root: WORKSPACE });
      }
      if (p === '/api/running') {
        const items = [...runningJobs.values()].map(jobSummary);
        sidecarCors(res);
        return send(res, 200, { ok: true, items, recent: recentBgJobs.slice(0, 10) });
      }
      if (p === '/api/checkpoints') {
        sidecarCors(res);
        return send(res, 200, { ok: true, items: checkpoints.list(40) });
      }
      if (p === '/api/checkpoints/diff') {
        const data = await checkpoints.diff(url.searchParams.get('id') || '');
        sidecarCors(res);
        return send(res, 200, { ok: true, ...data });
      }
      if (p === '/api/checkpoints/revert' && req.method === 'POST') {
        let obj = {}; try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const item = await checkpoints.revert(String(obj.id || ''));
        sidecarCors(res);
        return send(res, 200, { ok: true, item });
      }
      if (p === '/api/panel/focus') {
        if (req.method === 'POST') {
          let obj = {}; try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          const state = panelFocus.set(obj);
          sidecarCors(res);
          return send(res, 200, { ok: true, ...state });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, ...panelFocus.get() });
      }
      if (p === '/api/handoff') {
        let bodyObj = {};
        if (req.method === 'POST') {
          try { bodyObj = JSON.parse((await readBody()) || '{}'); } catch {}
        }
        let arts = [];
        try {
          const txt = await fsp.readFile(ARTIFACTS_FILE, 'utf8');
          arts = txt.trim().split('\n').filter(Boolean).slice(-10).reverse().map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        } catch {}
        const jobsSummary = [
          ...[...runningJobs.values()].map((j) => ({ cmd: j.cmd, running: true, exit_code: null, tail: '' })),
          ...(typeof recentBgJobs !== 'undefined' ? recentBgJobs.slice(0, 5) : []),
        ];
        const data = buildHandoff({
          workspace: WORKSPACE,
          permission: PERM_LABEL[PERMISSION] || PERMISSION,
          focus: panelFocus.get(),
          goals,
          artifacts: arts,
          checkpoints: checkpoints.list(10),
          recentJobs: jobsSummary,
          conv: {
            title: bodyObj.title || url.searchParams.get('title') || '',
            turns: Number(bodyObj.turns ?? url.searchParams.get('turns') ?? 0),
            chars: Number(bodyObj.chars ?? url.searchParams.get('chars') ?? 0),
          },
          chatHistory: Array.isArray(bodyObj.chatHistory) ? bodyObj.chatHistory : [],
        });
        sidecarCors(res);
        return send(res, 200, { ok: true, ...data });
      }
      if (p === '/api/tunnel/state') {
        sidecarCors(res);
        return send(res, 200, { ok: true, ...tunnelManager.state() });
      }
      if (p === '/api/tunnel/config' && req.method === 'POST') {
        let obj = {};
        try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        let st;
        try {
          const patch = {};
          if (typeof obj.mode === 'string') patch.mode = obj.mode;
          else if (typeof obj.enabled === 'boolean') patch.enabled = obj.enabled;
          st = tunnelManager.config(patch);
        } catch (e) {
          sidecarCors(res);
          return send(res, 400, { ok: false, error: String(e.message || e) });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, ...st });
      }
      if (p === '/api/tunnel/restart' && req.method === 'POST') {
        sidecarCors(res);
        return send(res, 200, { ok: true, ...tunnelManager.restart() });
      }
      if (p === '/api/tunnel/heartbeat' && req.method === 'POST') {
        let obj = {};
        try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const st = tunnelManager.heartbeat({ sessionId: obj.sessionId || '', active: obj.active === true });
        sidecarCors(res);
        return send(res, 200, { ok: true, ...st });
      }
      if (p === '/api/command-policy') {
        if (req.method === 'POST') {
          let obj = {};
          try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          try {
            const out = requestSetting('command-policy', String(obj.mode ?? CMD_POLICY.mode), obj.nonce);
            sidecarCors(res);
            return send(res, out.applied ? 200 : 202, { ok: true, ...out });
          } catch (e) {
            sidecarCors(res);
            return send(res, 400, { ok: false, error: String(e.message || e) });
          }
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, mode: CMD_POLICY.mode });
      }
      if (p === '/api/approvals') {
        sidecarCors(res);
        return send(res, 200, { ok: true, enabled: approvalGate.enabled, items: approvalGate.list() });
      }
      if (p === '/api/ext-rpc/reply' && req.method === 'POST') {
        let obj = {}; try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const matched = resolveSidepanelRpc(String(obj.id || ''), obj.result || { ok: false, error: 'empty result' });
        sidecarCors(res);
        return send(res, matched ? 200 : 404, { ok: matched });
      }
      if (p === '/api/approvals/decide' && req.method === 'POST') {
        let obj = {}; try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const r = approvalGate.decide(String(obj.id || ''), String(obj.decision || 'deny'), obj.confirmReviewed === true);
        sidecarCors(res);
        return send(res, r.ok ? 200 : (r.code === 'confirm_required' ? 428 : 404), r);
      }
      if (p === '/api/approvals/config' && req.method === 'POST') {
        let obj = {}; try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const out = requestSetting('approval-gate', !!obj.enabled, obj.nonce);
        sidecarCors(res);
        return send(res, out.applied ? 200 : 202, { ok: true, ...out });
      }
      if (p === '/api/settings/pending') {
        prunePendingSettings();
        sidecarCors(res);
        return send(res, 200, { ok: true, items: [...pendingSettings.values()].map(publicSettingRequest) });
      }
      if (p === '/api/settings/confirm' && req.method === 'POST') {
        let obj = {}; try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const r = decideSetting(String(obj.id || ''), String(obj.decision || 'deny'));
        sidecarCors(res);
        return send(res, r.ok ? 200 : 404, r);
      }
      if (p === '/api/sandbox') {
        sidecarCors(res);
        return send(res, 200, { ok: true, ...keySandbox.state() });
      }
      if (p === '/api/running/tail') {
        const id = url.searchParams.get('id') || '';
        const j = runningJobs.get(id);
        if (!j) { sidecarCors(res); return send(res, 404, { ok: false, error: '任务不存在' }); }
        let out = '';
        try { out = await fsp.readFile(j.outF, 'utf8'); } catch {}
        let err = '';
        try { err = await fsp.readFile(j.errF, 'utf8'); } catch {}
        sidecarCors(res);
        return send(res, 200, { ok: true, id, out: out.slice(-4000), err: err.slice(-2000), elapsedMs: Date.now() - j.startedAt });
      }
      if (p === '/api/running/kill') {
        let obj = {};
        try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
        const j = runningJobs.get(String(obj.id || ''));
        if (!j) { sidecarCors(res); return send(res, 404, { ok: false, error: '任务不存在' }); }
        try { j.kill(); } catch {}
        sidecarCors(res);
        return send(res, 200, { ok: true, killed: j.id });
      }
      if (p === '/api/changes') {
        const limit = Math.min(300, Math.max(1, Number(url.searchParams.get('limit') || 60)));
        sidecarCors(res);
        return send(res, 200, { ok: true, items: fsEvents.slice(0, limit) });
      }
      if (p === '/api/tools') {
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
        sidecarCors(res);
        return send(res, 200, { ok: true, items: toolLog.slice(0, limit) });
      }
      if (p === '/api/artifacts') {
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
        let items = [];
        try {
          const txt = await fsp.readFile(ARTIFACTS_FILE, 'utf8');
          items = txt.trim().split('\n').filter(Boolean).slice(-limit).reverse()
            .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
        } catch {}
        sidecarCors(res);
        return send(res, 200, { ok: true, items });
      }
      if (p === '/api/plan') {
        sidecarCors(res);
        return send(res, 200, { ok: true, ...currentPlan });
      }
      if (p === '/api/goals') {
        if (req.method === 'POST') {
          let obj = {};
          try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          if (obj.complete) {
            const g = completeGoal({ id: obj.complete });
            sidecarCors(res);
            return send(res, 200, { ok: true, goal: g });
          }
          const g = addGoal({ title: obj.title, note: obj.note, every: obj.every });
          sidecarCors(res);
          return send(res, 200, { ok: true, goal: g });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, items: goals });
      }
      if (p === '/api/reminders') {
        if (req.method === 'POST') {
          let obj = {};
          try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          const ids = Array.isArray(obj.ids) ? obj.ids : [];
          for (let k = reminderQueue.length - 1; k >= 0; k--) {
            if (ids.includes(reminderQueue[k].id)) reminderQueue.splice(k, 1);
          }
          sidecarCors(res);
          return send(res, 200, { ok: true, left: reminderQueue.length });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, items: AUTO_WAKE ? reminderQueue : reminderQueue.map((x) => ({ ...x, wakeText: '' })) });
      }
      if (p === '/api/auto-wake') {
        if (req.method === 'POST') {
          let obj = {};
          try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          const en = setAutoWake(!!obj.enabled);
          sidecarCors(res);
          return send(res, 200, { ok: true, enabled: en });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, enabled: AUTO_WAKE });
      }
      if (p === '/api/permission') {
        if (req.method === 'POST') {
          let obj = {};
          try { obj = JSON.parse((await readBody()) || '{}'); } catch {}
          const out = requestSetting('permission', String(obj.mode || ''), obj.nonce);
          sidecarCors(res);
          return send(res, out.applied ? 200 : 202, { ok: true, ...out });
        }
        sidecarCors(res);
        return send(res, 200, { ok: true, mode: PERMISSION, label: PERM_LABEL[PERMISSION], preview_port: PREVIEW_PORT });
      }
      if (p === '/api/events') {
        sidecarCors(res);
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write(': connected\n\n');
        if (lastPanelEvent) res.write('event: panel\ndata: ' + JSON.stringify(lastPanelEvent) + '\n\n');
        panelSubs.add(res);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 20000);
        req.on('close', () => { clearInterval(ping); panelSubs.delete(res); });
        return;
      }
      if (p === '/api/root') {
        sidecarCors(res);
        return send(res, 200, { root: WORKSPACE, sep: path.sep });
      }
      if (p === '/api/files') {
        const items = await sidecarList(url.searchParams.get('path') || '.');
        sidecarCors(res);
        return send(res, 200, { ok: true, path: url.searchParams.get('path') || '.', items });
      }
      if (p === '/api/stat') {
        const rawPath = url.searchParams.get('path') || '';
        const entry = await resolveLooseWorkspaceEntry(rawPath, url.searchParams.get('cwd') || '');
        if (!entry.st) throw new Error('路径不存在：' + rawPath);
        const abs = entry.abs, st = entry.st;
        const ext = extOf(path.basename(abs));
        const rel = path.relative(WORKSPACE, abs).split(path.sep).join('/') || '.';
        sidecarCors(res);
        return send(res, 200, {
          ok: true,
          rel,
          name: path.basename(abs),
          kind: st.isDirectory() ? 'dir' : sidecarKind(ext),
          size: st.size,
          ext,
          resolved_by: entry.resolved_by,
        });
      }
      if (p === '/api/raw') {
        return await sidecarServeRaw(req, res, url.searchParams.get('path') || '');
      }
      if (p === '/api/open' || p === '/api/reveal') {
        const entry = await resolveLooseWorkspaceEntry(url.searchParams.get('path') || '', url.searchParams.get('cwd') || '');
        if (!entry.st) throw new Error('路径不存在：' + (url.searchParams.get('path') || ''));
        const target = entry.abs;
        const action = p === '/api/reveal' ? 'reveal' : 'open';
        const r = await desktopRequest({ action, path: target, root: WORKSPACE }, 8000);
        sidecarCors(res);
        if (!r.ok) return send(res, 500, { ok: false, error: r.error || 'failed' });
        return send(res, 200, { ok: true, action, path: path.relative(WORKSPACE, target) });
      }
    } catch (e) {
      sidecarCors(res);
      if (e && (e.code === 'BODY_TOO_LARGE' || e.statusCode === 413)) {
        return send(res, 413, { ok: false, error: '请求体过大' });
      }
      if (e && e.statusCode === 409) {
        return send(res, 409, { ok: false, error: String(e.message || e), candidates: Array.isArray(e.candidates) ? e.candidates : [] });
      }
      return send(res, 400, { ok: false, error: String(e.message || e) });
    }
    sidecarCors(res);
    res.writeHead(404, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ error: 'unknown api' }));
  }

  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('not found');
};

function startStdioServer() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const writeMessage = (message) => {
    if (process.stdout.writable) process.stdout.write(JSON.stringify(message) + '\n');
  };
  rl.on('line', (line) => {
    const raw = String(line || '').trim();
    if (!raw) return;
    let payload;
    try {
      payload = JSON.parse(raw);
    } catch {
      writeMessage({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } });
      return;
    }
    const batch = Array.isArray(payload);
    const items = batch ? payload : [payload];
    void (async () => {
      const responses = [];
      for (const item of items) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          responses.push({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } });
          continue;
        }
        const hasId = Object.prototype.hasOwnProperty.call(item, 'id');
        try {
          const response = await handleRpc(item);
          if (hasId && response) responses.push(response);
        } catch (e) {
          if (hasId) {
            responses.push({ jsonrpc: '2.0', id: item.id ?? null, error: { code: -32603, message: String(e?.message || e) } });
          }
        }
      }
      if (!responses.length) return;
      if (batch) writeMessage(responses);
      else writeMessage(responses[0]);
    })();
  });
  rl.on('close', () => { setTimeout(() => process.exit(0), 50); });
}

if (!STDIO_MODE) startFsWatch();

function makeServer(role) {
  return http.createServer((req, res) => {
    req.__gscRole = role;
    baseHandler(req, res).catch((e) => {
      try {
        if (!res.headersSent) send(res, 500, { error: String(e?.message || e) });
        else res.end();
      } catch {}
    });
  });
}
if (STDIO_MODE) {
  startStdioServer();
} else {
const server = makeServer('mcp');
// Tailscale Serve/Funnel keeps idle upstream connections for about 90 seconds,
// while Node closes idle keep-alive sockets after 5 seconds by default. That
// race makes Tailscale reuse a closed socket and return intermittent 502s.
// Keep the public listener's idle timeout beyond the proxy's connection pool;
// headersTimeout must stay above keepAliveTimeout (Node's documented rule).
server.keepAliveTimeout = 120000;
server.headersTimeout = 125000;
const sidecarServer = makeServer('sidecar');
  const previewServer = makeServer('preview');

  server.listen(PORT, HOST, () => {
    console.log('');
    console.log('  MCP 端点   ' + PUBLIC_URL + '/mcp');
    console.log('  侧栏接口   http://127.0.0.1:' + SIDECAR_PORT + '/api');
    console.log('  预览接口   http://127.0.0.1:' + PREVIEW_PORT + '/preview');
    console.log('  客户端 ID  ' + CLIENT_ID);
    console.log('  工作区     ' + WORKSPACE);
    console.log('  工具       ' + TOOLS.map((t) => t.name).join(', '));
    console.log('');
  });
  sidecarServer.on('error', (e) => console.error('Sidecar listener error:', e.message));
  sidecarServer.listen(SIDECAR_PORT, '127.0.0.1', () => {
    console.log('  Sidecar (local only) http://127.0.0.1:' + SIDECAR_PORT + '/api');
  });
  previewServer.on('error', (e) => console.error('Preview listener error:', e.message));
  previewServer.listen(PREVIEW_PORT, '127.0.0.1', () => {
    console.log('  Preview (local only) http://127.0.0.1:' + PREVIEW_PORT + '/preview');
  });
}
