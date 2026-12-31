import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createTunnelManager } from '../server/tunnel_manager.mjs';
import { createApprovalGate } from '../server/enhancements.mjs';
import { ancestorsToGuard, removeSandboxAcl } from '../server/key_sandbox.mjs';
import { systemBin, trustedEnv, findTailscale } from '../server/trusted_bin.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, '..', 'server', 'server.mjs');
const MCP_PORT = 19080, SIDE_PORT = 19081, PREVIEW_PORT = 19082;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label, extra = '') => { if (!ok) failures++; console.log((ok ? 'PASS ' : 'FAIL ') + label + (extra ? ' | ' + String(extra).slice(0, 200) : '')); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gsc-test-'));
const data = path.join(tmp, 'data'), ws = path.join(tmp, 'ws'), outside = path.join(tmp, 'outside');
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(path.join(ws, 'docs'), { recursive: true });
fs.mkdirSync(path.join(ws, 'other'), { recursive: true });
fs.mkdirSync(path.join(ws, 'sdir', 'sub'), { recursive: true });
fs.mkdirSync(path.join(ws, 'ddir'), { recursive: true });
fs.mkdirSync(path.join(ws, 'deldir'), { recursive: true });
fs.writeFileSync(path.join(ws, 'sdir', 'a.txt'), 'A');
fs.writeFileSync(path.join(ws, 'sdir', 'sub', 'b.txt'), 'B');
fs.writeFileSync(path.join(ws, 'docs', 'dupe.txt'), 'DUPE-DOCS');
fs.writeFileSync(path.join(ws, 'other', 'dupe.txt'), 'DUPE-OTHER');
fs.writeFileSync(path.join(ws, 'ddir', 'old.txt'), 'OLD-DIR-CONTENT');
fs.writeFileSync(path.join(ws, 'deldir', 'x.txt'), 'DELETE-ME');
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(ws, 'docs', 'a.html'), '<!doctype html><h1>hello</h1>');
fs.writeFileSync(path.join(ws, 'docs', 'board.html'), '<!doctype html><html><head><meta name="gsc-preview-save" content="1"></head><body><h1>board</h1></body></html>');
fs.writeFileSync(path.join(ws, 'docs', 'style.css'), 'h1{color:red}');
fs.writeFileSync(path.join(ws, 'other', 'secret.txt'), 'OTHER-SECRET');
fs.writeFileSync(path.join(ws, 'test.bat'), '@echo off\r\necho PWNED\r\n');
fs.writeFileSync(path.join(ws, 'src.txt'), 'SOURCE-CONTENT');
fs.writeFileSync(path.join(ws, 'dest.txt'), 'OLD-DEST');
fs.writeFileSync(path.join(ws, 'csrc.txt'), 'COPY-SOURCE');
fs.writeFileSync(path.join(ws, 'cdst.txt'), 'OLD-COPY-DEST');
fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-SECRET');
fs.symlinkSync(outside, path.join(ws, 'link'), process.platform === 'win32' ? 'junction' : 'dir');

// Sandbox fixtures: everything the sandbox protects lives inside tmp, so the
// test never adds ACL entries to the real profile, repo or browser folders.
const sbxHome = path.join(tmp, 'sbxhome');
const codeDir = path.join(ws, 'bridgecode');
fs.mkdirSync(codeDir, { recursive: true });
fs.writeFileSync(path.join(codeDir, 'code.js'), 'ORIGINAL-CODE');
const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const browserRoot = path.join(tmp, 'browser');
const extStore = path.join(browserRoot, 'Default', 'Local Extension Settings', EXT_ID);
const extSrc = path.join(tmp, 'extsrc');
fs.mkdirSync(extStore, { recursive: true });
fs.writeFileSync(path.join(extStore, '000003.log'), 'gscToken FAKE-EXT-TOKEN');
fs.mkdirSync(extSrc, { recursive: true });
fs.writeFileSync(path.join(extSrc, 'manifest.json'), '{"name":"fake"}');
fs.writeFileSync(path.join(browserRoot, 'Default', 'Secure Preferences'), JSON.stringify({ extensions: { settings: { [EXT_ID]: { path: extSrc, location: 4 } } } }));

const now = Date.now();
fs.writeFileSync(path.join(data, 'tokens.json'), JSON.stringify({
  at_testtoken: { expires: now + 3600000, refresh: 'rt_test', kind: 'access', clientId: 'testclient' },
  rt_good: { expires: now + 90 * 86400000, kind: 'refresh', clientId: 'testclient' },
}));
const seededClients = { testclient: { secret: 'sec_test', redirectUris: ['https://gemini.google.com/cb'], createdAt: now } };
for (let i = 0; i < 198; i++) seededClients['seed' + i] = { secret: 'sec_seed_' + i, redirectUris: ['https://gemini.google.com/cb'], createdAt: now - 1000 - i };
fs.writeFileSync(path.join(data, 'clients.json'), JSON.stringify(seededClients));

const env = { ...process.env, MCP_HOST: '127.0.0.1', MCP_PORT: String(MCP_PORT), MCP_SIDECAR_PORT: String(SIDE_PORT), MCP_PREVIEW_PORT: String(PREVIEW_PORT), MCP_TAILSCALE_BIN: 'gsc-tailscale-not-installed', MCP_PUBLIC_URL: `http://127.0.0.1:${MCP_PORT}`, MCP_DATA_DIR: data, MCP_WORKSPACE: ws,
  MCP_SANDBOX_HOME: sbxHome, MCP_SANDBOX_GUARD_ROOT: tmp, MCP_SANDBOX_DEFAULT_PROTECT: '0', MCP_PROTECT_PATHS: codeDir, MCP_BROWSER_DATA_DIRS: browserRoot };
const child = spawn(process.execPath, [SERVER], { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let serverOut = '';
child.stdout.on('data', (d) => { serverOut += d; });
child.stderr.on('data', (d) => { serverOut += d; });

const MCP = `http://127.0.0.1:${MCP_PORT}`;
const SIDE = `http://127.0.0.1:${SIDE_PORT}`;
const PREVIEW = `http://127.0.0.1:${PREVIEW_PORT}`;
let sideToken = '';
const H = () => ({ 'x-gsc-token': sideToken });
const mcp = async (method, params) => {
  const r = await fetch(MCP + '/mcp', { method: 'POST', headers: { authorization: 'Bearer at_testtoken', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return r.json();
};
const tool = async (name, args) => { const j = await mcp('tools/call', { name, arguments: args }); return { text: j?.result?.content?.[0]?.text || '', isError: !!j?.result?.isError, raw: j }; };
const post = (p, body) => fetch(SIDE + p, { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify(body) });
// Settings that loosen security come back 202 + pending and need a confirm call.
const setting = async (p, body) => {
  const r = await post(p, body);
  const j = await r.json().catch(() => ({}));
  if (r.status === 202 && j.pending && j.id) {
    const c = await post('/api/settings/confirm', { id: j.id, decision: 'approve' });
    return { status: c.status, json: await c.json().catch(() => ({})), pending: true };
  }
  return { status: r.status, json: j, pending: false };
};
const getWithOrigin = (p, origin) => new Promise((resolve) => {
  const req = http.request(SIDE + p, { headers: { ...H(), origin } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
  req.on('error', () => resolve(0));
  req.end();
});
const nodeOut = (t) => { try { return String(JSON.parse(t).stdout || ''); } catch { return t; } };

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(MCP + '/health')).ok) break; } catch {} await sleep(200); }
  check((await fetch(MCP + '/health')).ok, 'server health');
  const selMod = fs.readFileSync(path.join(HERE, '..', 'extension', 'gemini-selectors.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'extension', 'manifest.json'), 'utf8'));
  const contentJs = manifest.content_scripts?.[0]?.js || [];
  check(/GEMINI_SELECTORS/.test(selMod) && contentJs.indexOf('gemini-selectors.js') >= 0 && contentJs.indexOf('gemini-selectors.js') < contentJs.indexOf('content.js'), 'selector module loaded before content.js');
  const panelHtml = fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.html'), 'utf8');
  check(panelHtml.indexOf('gemini-selectors.js') >= 0 && panelHtml.indexOf('gemini-selectors.js') < panelHtml.indexOf('enhancements_ui.js'), 'selector module loaded in side panel');
  const iconSizes = ['16', '32', '48', '128'];
  check(
    iconSizes.every((n) => manifest.icons?.[n] && manifest.action?.default_icon?.[n]
      && fs.existsSync(path.join(HERE, '..', 'extension', manifest.icons[n])))
      && !/class="brand(-mark)?"/.test(panelHtml),
    'extension uses the multi-size icon; the panel does not repeat the brand under Chrome\'s side panel title'
  );
  check(
    fs.readFileSync(path.join(HERE, '..', 'docs', 'icon.png')).equals(fs.readFileSync(path.join(HERE, '..', 'extension', 'icon128.png'))),
    'docs favicon matches the sidebar icon'
  );
  check(/editorMissing/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')), 'DOM health includes editor detection');
  const serverSrc = fs.readFileSync(path.join(HERE, '..', 'server', 'server.mjs'), 'utf8');
  check(serverSrc.includes("process.kill(-pid, 'SIGTERM')") && serverSrc.includes("detached: process.platform !== 'win32'"), 'POSIX process-group kill');
  check(/\.app\$/i.test(serverSrc) && serverSrc.includes('不允许通过打开功能启动 macOS .app'), 'macOS .app bundles rejected');
  check(serverSrc.includes('PREVIEW_CSP') && serverSrc.includes("if (role === 'sidecar' && (!sidecarOnly || previewOnly))"), 'preview CSP and sidecar preview removal');
  check(serverSrc.includes('mcp_client_closed') && serverSrc.includes('mcp_slow') && serverSrc.includes('mcp_http') && serverSrc.includes('closed_early'), 'MCP calls log duration, HTTP status and early client disconnects');
  check(serverSrc.includes('server.keepAliveTimeout = 120000') && serverSrc.includes('server.headersTimeout = 125000'), 'public MCP listener keep-alive outlives Tailscale proxy idle pool');
  check(serverSrc.includes('timeout = 180') && serverSrc.includes('Math.max(120, Math.min(600, Number(timeout) || 180))'), 'run_cmd default timeout 180s, minimum 120s, maximum 600s');
  const bgSrc2 = fs.readFileSync(path.join(HERE, '..', 'extension', 'background.js'), 'utf8');
  check(/pickGeminiTab/.test(bgSrc2) && /tunnelHeartbeat/.test(bgSrc2) && /gsc-tunnel-activate/.test(bgSrc2), 'single-target wake and tunnel heartbeat present');
  const panelJs2 = fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.js'), 'utf8');
  check(/id="tunnelMode"/.test(panelHtml) && /id="tunnelRestart"/.test(panelHtml) && panelJs2.includes('setTunnelMode') && panelJs2.includes('restartTunnel'), 'MCP tunnel mode selector and restart button in settings');
  check(panelJs2.includes("tunnel_mode_off: '关闭'") && panelJs2.includes("tunnel_mode_keep: '保持开启'") && panelJs2.includes("tunnel_mode_auto: '随浏览器自动'"), 'MCP tunnel modes are labelled');
  check(['bridge', 'tunnel', 'access', 'display'].every((p) => panelHtml.includes(`data-cfg-pane="${p}"`)) && panelJs2.includes('showCfgTab'), 'settings is one page with four named sections');
  check(/class="cfg-note save"/.test(panelHtml) && /class="cfg-note live"/.test(panelHtml) && /id="cfgCmdMode"/.test(panelHtml) === false && /data-cmd-mode="auto"/.test(panelHtml), 'settings marks immediate vs saved settings and does not duplicate command policy');
  check(panelJs2.includes('function openCfg') && panelJs2.includes('cfgToggle.onclick'), 'settings gear handler present');
  check(panelJs2.includes('publicHealth') && panelJs2.includes('public endpoint is unreachable'), 'Side Panel warns when the tunnel process is up but public access is unavailable');
  check(/id="chatStatus"[\s\S]*id="tunnelStatus"[\s\S]*id="mcpStatus"[\s\S]*id="pcStatus"/.test(panelHtml) && panelJs2.includes('function renderTunnelStatus') && panelJs2.includes("setHop('tunnelStatus'"), 'the connection line runs chat, tunnel, MCP, this computer');
  check(panelHtml.indexOf('panel_ui.js') > 0 && panelHtml.indexOf('panel_ui.js') < panelHtml.indexOf('"sidepanel.js"') && !panelHtml.includes('{{') && !/<script(?![^>]*\bsrc=)/.test(panelHtml), 'panel_ui.js loads before sidepanel.js; no inline scripts');
  {
    // The step that failed is read from the error text; /mcp errors also mention OAuth.
    const step = new Function('tunnelState', panelJs2.match(/function tunnelFailedStep\(\) \{([\s\S]*?)\n\}/)[1]);
    const at = (error) => step({ publicHealth: { error } });
    check(at('public /health returned HTTP 502') === 0 && at('public /mcp did not return an OAuth protected-resource challenge') === 1 && at('public OAuth metadata returned HTTP 404') === 2, 'tunnel checks point at the step that failed');
  }
  await import(new URL('../extension/panel_ui.js', import.meta.url).href);
  {
    const ui = globalThis.GscUI;
    const zh = (a) => a;
    const failed = ui.describeTool({ tool: 'run_cmd', ok: true, args: '{"cmd":"python a.py"}', result: '{"exit_code":1,"stderr":"Traceback\\nValueError: bad"}' }, zh);
    check(failed.state === 'bad' && failed.detail === 'python a.py' && failed.error === 'ValueError: bad', 'a command with a non-zero exit code is shown as failed', JSON.stringify(failed));
    check(ui.describeTool({ tool: 'x', ok: true, args: '{"cut off', result: '' }, zh).state === 'ok', 'truncated tool arguments do not break the record list');
    check(ui.markCommand('rm -rf <a> & "b"') === '<mark>rm -rf</mark> &lt;a&gt; &amp; &quot;b&quot;' && !/<img/.test(ui.fileName('<img src=x>.png') + ui.fileMark('<img>.png', 'image')), 'commands and file names are escaped before they reach the page');
    check(ui.parseTable('a,b\n"1, ""x""",2\n', ',', 5).length === 2 && ui.parseTable('a,b\n"1, ""x""",2\n', ',', 5)[1][0] === '1, "x"', 'CSV preview handles quoted cells');
  }
  check(/data-cmd-mode="auto"/.test(panelHtml) && !/id="gateToggle"/.test(panelHtml), 'command policy replaces high-risk toggle');
  {
    const i18nKeys = [...new Set([...panelHtml.matchAll(/data-i18n(?:-label)?="([a-z_]+)"/g)].map((m) => m[1]))];
    const missing = i18nKeys.filter((k) => (panelJs2.match(new RegExp('\\b' + k + ": '", 'g')) || []).length < 2);
    check(i18nKeys.length > 40 && missing.length === 0, 'every translated Side Panel label has zh and en text', missing.join(','));
  }
  check(/id="msg" class="hide" role="status"/.test(panelHtml) && panelJs2.includes('MSG_LIFETIME') && /warn: 0, err: 0/.test(panelJs2), 'status messages are a toast; warnings and errors stay until closed');
  check(panelJs2.includes("bindStatusShortcut('tunnelStatus', 'tunnel')") && panelJs2.includes("bindStatusShortcut('mcpStatus', 'bridge')"), 'status lights open their settings tab');
  check(/data-cfg-pane="display"/.test(panelHtml) && /data-set-lang="en"/.test(panelHtml) && /data-set-theme="dark"/.test(panelHtml) && !/id="langToggle"|id="themeToggle"/.test(panelHtml), 'language and theme live in Settings > Display');
  check(!panelJs2.includes('${data.items.length} 项`)') && (panelJs2.match(/return emptyHint\(/g) || []).length === 5, 'no item-count toast; each of the five bottom tabs explains itself when empty');
  check(/class="pol pm-policy"[\s\S]{0,200}data-i18n="pm_prefix"/.test(panelHtml) && /class="pol cmd-policy"[\s\S]{0,200}data-i18n="cmd_mode_prefix"/.test(panelHtml), 'access and command switches both carry a prefix label');
  {
    const opts = [...panelHtml.matchAll(/<button class="(?:pm|cmd-pm) [^"]*"[^>]*>([\s\S]*?)<\/button>/g)];
    check(opts.length === 6 && opts.every((m) => /<svg class="ico"/.test(m[1]) && /<span data-i18n=/.test(m[1])), 'every access/command option has an icon and keeps its translated label in an inner span');
  }
  check(/data-cmd-mode="every"[\s\S]*data-cmd-mode="auto"[\s\S]*data-cmd-mode="full"/.test(panelHtml)
    && /class="pm lv-safe" data-mode="read"/.test(panelHtml) && /class="pm lv-risk" data-mode="full"/.test(panelHtml)
    && /class="cmd-pm lv-safe" data-cmd-mode="every"/.test(panelHtml) && /class="cmd-pm lv-risk" data-cmd-mode="full"/.test(panelHtml)
    && panelHtml.includes('.lv-risk { --lv: var(--warn); }'), 'switches run from safest to most permissive and color the selected level');
  {
    const ctrlHtml = (panelHtml.match(/<div id="ctrl"[\s\S]*?<div id="mcpAlert">/) || [''])[0];
    const groups = ctrlHtml.split('<div class="qa"').slice(1);
    check(/data-i18n="quick_label"/.test(ctrlHtml) && groups.length === 3
      && groups.every((g) => /class="qa-main"/.test(g) && /class="qa-more"[^>]*aria-haspopup="menu"/.test(g) && /class="qa-menu" role="menu" hidden/.test(g)),
      'quick commands: a prefix label and three split buttons, each with a dropdown menu');
    const ids = ['btnPackNew', 'handoffBtn', 'btnNewBlank', 'btnCopyReply', 'btnCopyCode', 'btnSaveImg', 'btnInsertAt', 'btnRetryAt'];
    check(ids.every((id) => ctrlHtml.includes(`id="${id}"`)) && !/class="ctrl-btn|class="ctrl-grp/.test(panelHtml),
      'every quick command keeps its id (handlers bind by id); the old 3×3 button grid is gone');
    check(panelJs2.includes('id="btnOpenDir" class="open-dir"') && panelJs2.includes("closest('.open-dir')) { openLocal(cwd || '.')"),
      'open-folder sits in the file list header');
    check(panelJs2.includes("e.key === 'Escape' && openGroup") && panelJs2.includes('new ResizeObserver(fitQuick)'),
      'quick menus close on Escape/outside click; labels are fitted by measuring, not truncated');
  }
  const tunSrc = fs.readFileSync(path.join(HERE, '..', 'server', 'tunnel_manager.mjs'), 'utf8');
  check(tunSrc.includes('adopted'), 'tunnel manager can adopt same-port Funnel');
  check(tunSrc.includes("'/mcp'") && tunSrc.includes('oauth-protected-resource') && tunSrc.includes('www-authenticate'), 'public health check verifies the MCP OAuth challenge');
  const bgSrc = fs.readFileSync(path.join(HERE, '..', 'extension', 'background.js'), 'utf8');
  check(bgSrc.includes("files: ['gemini-selectors.js', 'content.js']"), 'background re-injects selector module');
  check(/gsc-reinject/.test(bgSrc) && /gscContentCleanup/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')) && /gsc-ping/.test(bgSrc) && /gsc-ping/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')) && /gsc-reinject/.test(panelJs2), 'content script re-injection is verifiable');
  check(/__gscForceReload/.test(bgSrc) && /__gscForceReload/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')) && /content script version mismatch/.test(bgSrc), 'background force-reloads stale content script and checks its version');
  check(!bgSrc.includes("setTimeout(() => chrome.runtime.sendMessage(") && /sendShowPathWithRetry/.test(bgSrc), 'background messaging has retry/catch');
  check(/Promise\.resolve\(chrome\.runtime\.sendMessage\(/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')), 'content path-click message rejection handled');
  const enhSrc = fs.readFileSync(path.join(HERE, '..', 'extension', 'enhancements_ui.js'), 'utf8');
  const selSrc2 = fs.readFileSync(path.join(HERE, '..', 'extension', 'gemini-selectors.js'), 'utf8');
  check(selSrc2.includes('gscRoots') && /shadowRoot/.test(selSrc2) && /function gscClosest/.test(selSrc2) && /getRootNode/.test(selSrc2), 'selectors pierce Shadow DOM and closest follows hosts');
  const selSrc3 = fs.readFileSync(path.join(HERE, '..', 'extension', 'gemini-selectors.js'), 'utf8');
  const contentSrc3 = fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8');
  check(/main\.chat-app article/.test(selSrc3) && /\barticle\b/.test(selSrc3), 'new chat DOM fallback');
  check(selSrc3.includes('section[data-test-id="user-query"]') && selSrc3.includes('section[data-test-id="model-response"]'), 'Gemini React rewrite user/model turns supported');
  check(/function isPathContext/.test(contentSrc3) && /main\.chat-app/.test(contentSrc3), 'path clicks no longer require old message tags');
  const panelSrc4 = fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.js'), 'utf8');
  const contentSrc4 = fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8');
  check(/function pathHintLabel/.test(contentSrc4) && /Click to open in panel/.test(contentSrc4) && /chrome\.storage\.local\.get\(\['gscLang'\]/.test(contentSrc4), 'path hover hint follows the language setting');
  check(/function applyTitles/.test(panelSrc4) && /chrome\.storage\.local\.set\(\{ gscLang: l \}\)/.test(panelSrc4) && /Open the current workspace folder in the file manager/.test(panelSrc4), 'Side Panel tooltips localize and sync language');
  check(/resolveLooseWorkspaceEntry/.test(serverSrc) && /resolved_by/.test(serverSrc) && /function looseRelativeInput/.test(serverSrc), 'nested chat-path resolution uses safe loose lookup');
  check(/apiGet\('\/stat', \{ path: pathStr, cwd \}\)/.test(panelJs2), 'side panel passes current folder when resolving clicked chat paths');
  check(panelHtml.includes('messages_i18n.js') && panelHtml.indexOf('messages_i18n.js') < panelHtml.indexOf('sidepanel.js') && !/function translateMsgToEn\(/.test(panelSrc4), 'message i18n module loaded before Side Panel script');
  await import(new URL('../extension/messages_i18n.js', import.meta.url).href);
  const tr = globalThis.translateMsgToEn;
  check(
    typeof tr === 'function'
      && tr('正在发送唤醒消息…') === 'Sending wake message…'
      && tr('正在推送 3 张图片到对话…') === 'Pushing 3 image(s) to chat…'
      && tr('审批未生效：审批单不存在或已过期') === 'Approval failed: the approval request does not exist or has expired'
      && tr('⚠ 等待审批：递归删除目录 (rmdir /s)') === 'Approval required: recursive directory deletion (rmdir /s)',
    'message bar, wake and approval texts translate to English'
  );
  check(/approvalBusyIds/.test(enhSrc) && /High-risk block:/.test(enhSrc) && /'Allow'/.test(enhSrc) && /'Deny'/.test(enhSrc) && /refreshApprovalsLang/.test(enhSrc), 'approval UI localizes labels and prevents duplicate decisions');
  check(/apr-end/.test(enhSrc) && /IntersectionObserver/.test(enhSrc) && /item\.requireConfirm && !st\.ok/.test(enhSrc) && /confirmReviewed: !!confirmReviewed/.test(enhSrc), 'a long command can be allowed only after its end was on screen and the box is ticked');
  check(panelSrc4.includes('refreshApprovalsLang') && panelSrc4.includes('refreshPreviewPageLang') && panelSrc4.includes('x-gsc-lang') && serverSrc.includes('setUiLang') && serverSrc.includes('uiT('), 'language selection syncs to approval UI and server wake text');
  check(serverSrc.includes('Saved current page content') && serverSrc.includes('lang: gscLang') && serverSrc.includes("x-gsc-lang"), 'preview save helper localizes page-save feedback and wake text');
  check(
    enhSrc.includes('Project handoff copied to clipboard!') && enhSrc.includes('Undo this change to') && enhSrc.includes('Directory snapshots do not show a line diff')
      && !/confirm\(\s*(?:`|'|")[^`'"]*[\u4e00-\u9fa5]/.test(enhSrc + panelSrc4),
    'checkpoint undo and handoff confirmations follow the UI language'
  );
  check(/syncActionTitle/.test(bgSrc) && /chrome\.action\.setTitle/.test(bgSrc) && /storage\.onChanged/.test(bgSrc), 'extension action tooltip follows the UI language');
  check(
    globalThis.translateToolLogTextToEn('等待侧栏审批') === 'Awaiting Side Panel approval'
      && JSON.parse(globalThis.translateToolLogTextToEn('{"ok":true,"note":"已注入当前 Gemini 页面，并会在本轮回复结束后自动发送","pushed":["assets/a.jpg"]}')).note === 'Injected into the current Gemini page; will send automatically after this reply ends'
      && tr('工作区读取失败：不是有效目录：C:\\bad') === 'Workspace load failed: Not a valid directory: C:\\bad',
    'bridge tool logs and nested API errors translate, while result data is preserved'
  );
  const contentSrcLocalized = fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8');
  check(
    panelHtml.includes('data-i18n="quota_loading"') && /Quota read failed/.test(panelSrc4) && /document\.title = l === 'en'/.test(panelSrc4)
      && enhSrc.includes('Local website preview') && enhSrc.includes('Insert URL') && /refreshWebPreviewLabels/.test(enhSrc)
      && panelSrc4.includes('translateToolLogTextToEn') && /const ct =/.test(contentSrcLocalized)
      && contentSrcLocalized.includes('Gemini editor not found') && /function bgT/.test(bgSrc),
    'quota, local-web preview, content-script and tool-log UI strings follow the language'
  );
  check(/function tokenFromPointElement/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')) && /function deepElementAtPoint/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')), 'shadow DOM selectors and path fallback');
  check((manifest.optional_host_permissions || []).includes('<all_urls>'), 'optional tab screenshot host permission declared');
  check((manifest.host_permissions || []).includes('https://lh3.google.com/*') && (manifest.host_permissions || []).includes('https://lh3.googleusercontent.com/*'), 'Gemini image CDN hosts in host_permissions');
  check(enhSrc.includes("Extension pages can") && enhSrc.includes("item.src") && enhSrc.includes('pageRes.images'), 'cross-origin image harvest falls back to extension-context fetch');
  check(panelHtml.includes('id="cfgShotPerm"') && panelJs2.includes('chrome.permissions.request'), 'side panel offers opt-in screenshot permission');
  check(panelJs2.includes('chrome.permissions.remove') && enhSrc.includes('截图前请先切到当前窗口里正在显示的 Gemini 标签页'), 'N6: tab capture requires the active Gemini tab and permission can be revoked');
  check(enhSrc.includes('auto_send_queued') && enhSrc.includes('scheduleAutoSend') && /if \(attached && captionArg\)/.test(enhSrc), 'image push waits for attachments and defers auto-send');
  check(serverSrc.includes('.chrome-debug-profile'), 'directory listings ignore stale chrome debug profile');
  const contentSrc2 = fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8');
  check(contentSrc2.includes('queueDeferredSend') && serverSrc.includes("defer: true"), 'wake_gemini defers during active replies');
  sideToken = fs.readFileSync(path.join(data, 'sidecar_token.txt'), 'utf8').trim();
  check(/^sc_/.test(sideToken), 'sidecar token generated');
  await fetch(SIDE + '/api/permission', { headers: { ...H(), 'x-gsc-lang': 'en' } });
  check(fs.readFileSync(path.join(data, 'ui_lang.txt'), 'utf8').trim() === 'en', 'sidecar persists UI language from request header');
  await fetch(SIDE + '/api/permission', { headers: { ...H(), 'x-gsc-lang': 'zh' } });
  check(fs.readFileSync(path.join(data, 'ui_lang.txt'), 'utf8').trim() === 'zh', 'sidecar updates UI language back');

  // M2 split ports
  let r = await fetch(SIDE + '/api/health');
  const hj = await r.json();
  check(r.ok && hj.ok === true && !('workspace' in hj), 'sidecar /api/health minimal');
  check((await fetch(MCP + '/api/health')).status === 404, 'MCP port blocks /api/*');
  check((await fetch(MCP + '/preview/docs/a.html')).status === 404, 'MCP port blocks /preview');
  check((await fetch(PREVIEW + '/api/permission', { headers: H() })).status === 404, 'preview port blocks /api');
  check((await fetch(PREVIEW + '/mcp', { method: 'POST' })).status === 404, 'preview port blocks /mcp');
  check((await fetch(SIDE + '/preview/docs/a.html')).status === 404, 'sidecar port blocks /preview');
  check((await fetch(MCP + '/sidecar.user.js')).status === 404, 'legacy /sidecar.user.js removed');
  check((await fetch(SIDE + '/sidecar.user.js')).status === 404, 'legacy /sidecar.user.js removed on sidecar');
  check((await fetch(SIDE + '/mcp', { method: 'POST' })).status === 404, 'sidecar port blocks /mcp');
  check((await fetch(SIDE + '/api/permission', { headers: H() })).status === 200, 'sidecar /api works with header');

  // M3 limits
  const big = JSON.stringify({ redirect_uris: ['https://gemini.google.com/cb'], pad: 'x'.repeat(70000) });
  check((await fetch(MCP + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big })).status === 413, '/register 64KB limit');
  check((await fetch(MCP + '/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'pad=' + 'x'.repeat(70000) })).status === 413, '/token 64KB limit');
  check((await fetch(MCP + '/approve', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'pad=' + 'x'.repeat(70000) })).status === 413, '/approve 64KB limit');

  // M5 allowlist + M4 DCR cap + per-client PIN limits
  check((await fetch(MCP + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://script.google.com/x'] }) })).status === 400, 'script.google.com rejected');
  const regA = await fetch(MCP + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://gemini.google.com/cb'] }) });
  const clientA = (await regA.json()).client_id;
  check(regA.status === 201 && !!clientA, 'gemini.google.com registration allowed');
  check((await fetch(MCP + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://gemini.google.com/cb'] }) })).status === 429, 'DCR cap returns 429 (no eviction)');
  const staticId = fs.readFileSync(path.join(data, 'client_id.txt'), 'utf8').trim();
  const auth = (redir, cid = staticId) => fetch(MCP + '/authorize?' + new URLSearchParams({ response_type: 'code', client_id: cid, redirect_uri: redir, state: 's', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', scope: 'mcp' }));
  check((await auth('https://script.google.com/cb')).status === 400, 'authorize rejects other *.google.com');
  check((await auth('https://oauth-redirect.googleusercontent.com/r/x')).status === 200, 'authorize allows oauth-redirect');
  const loopHtml = await (await auth('http://127.0.0.1:9999/cb')).text();
  check(loopHtml.includes('class="warn"'), 'consent warns for non-official redirect');
  const approveForm = (cid, pin) => new URLSearchParams({ client_id: cid, redirect_uri: 'https://gemini.google.com/cb', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', scope: 'mcp', state: 's', state_raw: 's', auth_pin: pin });
  for (let i = 0; i < 10; i++) await fetch(MCP + '/approve', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: approveForm('testclient', 'p_wrong000000') });
  check((await fetch(MCP + '/approve', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: approveForm('testclient', 'p_wrong000000') })).status === 429, 'PIN failures locked for one client');
  const pin = fs.readFileSync(path.join(data, 'auth_pin.txt'), 'utf8').trim();
  check((await fetch(MCP + '/approve', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: approveForm(clientA, pin), redirect: 'manual' })).status === 303, 'PIN lockout per client (other client still allowed)');

  // Q2/Q4/Q5 MCP protocol & hidden tools
  const initU = await mcp('initialize', { protocolVersion: '1999-01-01' });
  check(initU?.result?.protocolVersion === '2025-06-18', 'initialize negotiates supported protocol version');
  const initR = await fetch(MCP + '/mcp', { method: 'POST', headers: { authorization: 'Bearer at_testtoken', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }) });
  check(initR.headers.get('mcp-session-id') === null, 'no unvalidated mcp-session-id emitted');
  check((await initR.json())?.result?.protocolVersion === '2025-03-26', 'supported requested protocolVersion honored');
  const list = await mcp('tools/list', {});
  const toolMap = Object.fromEntries((list?.result?.tools || []).map((t) => [t.name, t]));
  check(!('get_status' in toolMap) && !('update_plan' in toolMap), 'hidden tools removed from handlers');
  check((await tool('get_status', {})).raw?.error?.code === -32601, 'hidden tool not callable');
  check(toolMap.run_cmd?.annotations?.readOnlyHint === false && toolMap.run_cmd?.annotations?.destructiveHint === true && toolMap.run_cmd?.annotations?.openWorldHint === true, 'run_cmd annotations');
  check(toolMap.fs_write_batch?.annotations?.readOnlyHint === false && toolMap.fs_write_batch?.annotations?.destructiveHint === true, 'fs_write_batch annotations');
  check(toolMap.preview_grid?.annotations?.readOnlyHint === false && toolMap.preview_grid?.annotations?.destructiveHint === false, 'preview_grid annotations');
  check(toolMap.open_file?.annotations?.readOnlyHint === false, 'open_file annotation');
  check(!toolMap.open_file?.inputSchema?.properties?.wait_ms, 'open_file wait_ms removed');
  const batchR = await fetch(MCP + '/mcp', { method: 'POST', headers: { authorization: 'Bearer at_testtoken', 'content-type': 'application/json' }, body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }]) });
  const batchJ = await batchR.json();
  check(batchR.status === 200 && Array.isArray(batchJ) && batchJ.length === 1 && batchJ[0].id === 1, 'JSON-RPC batch supported');
  check((await fetch(MCP + '/mcp', { method: 'POST', headers: { authorization: 'Bearer at_testtoken', 'content-type': 'application/json' }, body: 'null' })).status === 400, 'JSON null body rejected safely');

  // H1/H2/M10 permission gates
  check(/权限不足/.test((await tool('add_goal', { title: 't' })).text), 'read: add_goal blocked');
  check(/权限不足/.test((await tool('open_file', { path: 'test.bat' })).text), 'read: open_file blocked');
  check(/权限不足/.test((await tool('preview_grid', { inputs: ['src.txt'] })).text), 'read: preview_grid blocked');
  const ob = await fetch(SIDE + '/api/open?path=test.bat', { headers: H() });
  check(!ob.ok && /仅支持/.test((await ob.json()).error || ''), '/api/open rejects .bat');
  // N5: loosening settings needs a confirmation; tightening applies at once
  const pReq = await post('/api/permission', { mode: 'write', nonce: 'n-test' });
  const pReqJ = await pReq.json();
  check(pReq.status === 202 && pReqJ.pending === true && pReqJ.from === 'read' && pReqJ.to === 'write' && pReqJ.nonce === 'n-test', 'permission upgrade returns pending request');
  check((await (await fetch(SIDE + '/api/permission', { headers: H() })).json()).mode === 'read', 'pending permission not applied yet');
  const pend = await (await fetch(SIDE + '/api/settings/pending', { headers: H() })).json();
  check((pend.items || []).some((x) => x.id === pReqJ.id), 'pending settings listed');
  const pDeny = await post('/api/settings/confirm', { id: pReqJ.id, decision: 'deny' });
  check(pDeny.status === 200 && (await pDeny.json()).applied === false && (await (await fetch(SIDE + '/api/permission', { headers: H() })).json()).mode === 'read', 'denied permission request not applied');
  check((await post('/api/settings/confirm', { id: pReqJ.id, decision: 'approve' })).status === 404, 'resolved request cannot be confirmed again');
  const pOk = await setting('/api/permission', { mode: 'write' });
  check(pOk.pending && pOk.status === 200 && pOk.json.mode === 'write', 'confirmed permission upgrade applied');
  const pDown = await post('/api/permission', { mode: 'read' });
  check(pDown.status === 200 && (await pDown.json()).mode === 'read', 'permission downgrade applies immediately');
  await setting('/api/permission', { mode: 'write' });
  check(/仅支持/.test((await tool('open_file', { path: 'test.bat' })).text), 'write: open_file .bat still rejected');
  const ag = await tool('add_goal', { title: 'goal test', every: '1m' });
  check(/目标已建立/.test(ag.text), 'write: add_goal works');
  check(JSON.parse(ag.text).goal.everyMs === 600000, 'goal minimum interval clamped to 10 minutes');
  const agTarget = await tool('add_goal', { title: 'goal target test', wake_target: 'test chat title' });
  check(JSON.parse(agTarget.text).goal?.wakeTarget === 'test chat title', 'goal wake_target accepted and stored');
  check((await (await fetch(SIDE + '/api/auto-wake', { headers: H() })).json()).enabled === true, 'auto-wake defaults on');
  await fetch(SIDE + '/api/auto-wake', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
  check((await (await fetch(SIDE + '/api/auto-wake', { headers: H() })).json()).enabled === false, 'auto-wake can be paused');
  await fetch(SIDE + '/api/auto-wake', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  const tun0 = await (await fetch(SIDE + '/api/tunnel/state', { headers: H() })).json();
  check(tun0.enabled === false && tun0.running === false, 'auto tunnel defaults off');
  check((await fetch(SIDE + '/api/tunnel/state')).status === 401, 'tunnel state requires sidecar auth');
  const tunOn = await fetch(SIDE + '/api/tunnel/config', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  check(tunOn.status === 200 && (await tunOn.json()).enabled === true, 'auto tunnel can be enabled');
  const tunHb = await fetch(SIDE + '/api/tunnel/heartbeat', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'test-session', active: true }) });
  check(tunHb.status === 200, 'tunnel heartbeat accepted');
  await sleep(180);
  check((await fetch(MCP + '/health')).ok, 'bridge survives unavailable tailscale binary');
  await fetch(SIDE + '/api/tunnel/config', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
  const tun1 = await (await fetch(SIDE + '/api/tunnel/state', { headers: H() })).json();
  check(tun1.enabled === false && tun1.running === false, 'auto tunnel disable stops manager');
  const tunKeep = await fetch(SIDE + '/api/tunnel/config', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'keep' }) });
  check(tunKeep.status === 200 && (await tunKeep.json()).mode === 'keep', 'tunnel keep mode accepted');
  const tunRestart = await fetch(SIDE + '/api/tunnel/restart', { method: 'POST', headers: H() });
  check(tunRestart.status === 200 && (await tunRestart.json()).mode === 'keep', 'tunnel restart endpoint accepted');
  await fetch(SIDE + '/api/tunnel/config', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'off' }) });
  check((await (await fetch(SIDE + '/api/tunnel/state', { headers: H() })).json()).mode === 'off', 'tunnel off mode accepted');

  // S1/S3 run_cmd cross-platform + PATH
  const echo = await tool('run_cmd', { cmd: 'echo GSC_OK' });
  check(/"exit_code":0/.test(echo.text) && /GSC_OK/.test(echo.text), 'run_cmd shell works (cmd/sh)', echo.text.slice(0, 120));
  const py = await tool('run_cmd', { node_code: 'console.log(process.env.PATH)' });
  const pathLine = (JSON.parse(py.text).stdout || '').trim().split(/\r?\n/).pop() || '';
  const firstPath = pathLine.split(path.delimiter)[0];
  check(py.text.includes('"exit_code":0') && firstPath && firstPath !== '.', 'PATH has no leading dot', firstPath);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const secretFile = path.join(data, 'sidecar_token.txt');
    const leakCode = "try { const fs = require('fs'); const x = fs.readFileSync(" + JSON.stringify(secretFile) + ", 'utf8').trim(); console.log('LEAK:' + x); } catch (e) { console.log('DENIED:' + (e.code || e.message)); }";
    const sbx = await tool('run_cmd', { node_code: leakCode });
    check(/DENIED:/.test(sbx.text) && !/LEAK:|sc_[0-9a-f]{20,}/.test(sbx.text), 'run_cmd sandbox cannot read data directory');

    // N5: protected code/helper directories, ancestor guards, extension storage
    const sbState = await (await fetch(SIDE + '/api/sandbox', { headers: H() })).json();
    check(sbState.ready === true, 'sandbox ready', sbState.error);
    const same = (a, b) => { const n = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } }; return n(a).toLowerCase() === n(b).toLowerCase(); };
    const prot = (st, mode, p) => (st.protections || []).some((x) => x.mode === mode && same(x.path, p) && x.status !== 'FAIL');
    check(prot(sbState, 'all', data), 'data dir protected (all)');
    check(prot(sbState, 'write', codeDir), 'MCP_PROTECT_PATHS dir protected (write)');
    if (process.platform === 'win32') check(prot(sbState, 'write', sbxHome), 'helper dir protected (write)');
    check(prot(sbState, 'guard', ws) && prot(sbState, 'guard', tmp) && !(sbState.protections || []).some((x) => x.mode === 'guard' && !same(x.path, tmp) && same(path.dirname(tmp), x.path)), 'ancestors guarded up to MCP_SANDBOX_GUARD_ROOT only');
    const codeFile = path.join(codeDir, 'code.js');
    const wcode = await tool('run_cmd', { node_code: `const fs=require('fs');try{fs.writeFileSync(${JSON.stringify(codeFile)},'PWNED');console.log('WROTE')}catch(e){console.log('DENIED:'+e.code)}try{fs.writeFileSync(${JSON.stringify(path.join(codeDir, 'new.js'))},'x');console.log('CREATED')}catch(e){console.log('DENIED2:'+e.code)}console.log('READ:'+fs.readFileSync(${JSON.stringify(codeFile)},'utf8'))` });
    const wout = nodeOut(wcode.text);
    check(/DENIED:/.test(wout) && /DENIED2:/.test(wout) && /READ:ORIGINAL-CODE/.test(wout) && fs.readFileSync(codeFile, 'utf8') === 'ORIGINAL-CODE' && !fs.existsSync(path.join(codeDir, 'new.js')), 'run_cmd can read but not modify protected code', wout);
    const renames = [[codeDir, codeDir + '_moved'], [data, data + '_moved'], [ws, ws + '_moved']];
    const ren = await tool('run_cmd', { node_code: `const fs=require('fs');for(const [a,b] of ${JSON.stringify(renames)}){try{fs.renameSync(a,b);console.log('RENAMED '+a);fs.renameSync(b,a)}catch(e){console.log('DENIED '+e.code)}}` });
    const rout = nodeOut(ren.text);
    check(!/RENAMED/.test(rout) && (rout.match(/DENIED/g) || []).length === 3, 'protected dirs and their parents cannot be renamed away', rout);
    if (process.platform === 'win32') {
      const priv = nodeOut((await tool('run_cmd', { cmd: 'whoami /priv /fo csv /nh' })).text).trim().split(/\r?\n/).filter((l) => /^"Se/.test(l));
      check(priv.length === 1 && /SeChangeNotifyPrivilege/.test(priv[0]), 'sandboxed child keeps only SeChangeNotifyPrivilege', priv.join(' / '));
      const groups = nodeOut((await tool('run_cmd', { cmd: 'whoami /groups /fo csv /nh' })).text);
      check(!/S-1-16-12288|S-1-16-16384/.test(groups) && /S-1-16-(8192|4096)/.test(groups), 'sandboxed child integrity is at most Medium');
      const rbOut = path.join(ws, 'rbout');
      await tool('run_cmd', { cmd: `robocopy "${data}" "${rbOut}" sidecar_token.txt /B /R:0 /W:0 /NJH /NJS /NP` });
      check(!fs.existsSync(path.join(rbOut, 'sidecar_token.txt')), 'backup-semantics copy of data dir is blocked');
    }
    check((await getWithOrigin('/api/permission', 'chrome-extension://' + EXT_ID)) === 200, 'panel request with extension origin');
    let sb2 = {};
    for (let i = 0; i < 60; i++) {
      sb2 = await (await fetch(SIDE + '/api/sandbox', { headers: H() })).json();
      if (prot(sb2, 'all', extStore) && prot(sb2, 'write', extSrc)) break;
      await sleep(150);
    }
    check((sb2.extensionIds || []).includes(EXT_ID) && prot(sb2, 'all', extStore) && prot(sb2, 'write', extSrc), 'extension storage and source discovered from Origin');
    const extProbe = await tool('run_cmd', { node_code: `const fs=require('fs');try{console.log('LEAK:'+fs.readFileSync(${JSON.stringify(path.join(extStore, '000003.log'))},'utf8'))}catch(e){console.log('DENIED:'+e.code)}try{fs.writeFileSync(${JSON.stringify(path.join(extSrc, 'evil.js'))},'x');console.log('WROTE')}catch(e){console.log('DENIED2:'+e.code)}` });
    const eout = nodeOut(extProbe.text);
    check(/DENIED:/.test(eout) && /DENIED2:/.test(eout) && !/FAKE-EXT-TOKEN/.test(eout) && !fs.existsSync(path.join(extSrc, 'evil.js')), 'run_cmd cannot read extension storage or modify extension source', eout);
    await getWithOrigin('/api/permission', 'chrome-extension://not-an-extension-id');
    check(((await (await fetch(SIDE + '/api/sandbox', { headers: H() })).json()).extensionIds || []).length === 1, 'invalid extension origins ignored');
  }

  // Simplified command policy: auto (high-risk only) / every / full (no approval)
  const policy0 = await (await fetch(SIDE + '/api/command-policy', { headers: H() })).json();
  check(policy0.mode === 'auto' && !('allow' in policy0), 'command policy defaults to auto without allowlist');
  const highRiskCmd = 'echo rm -rf GSC_DANGER';
  const autoHigh = await tool('run_cmd', { cmd: highRiskCmd });
  check(/请先打开右侧|高危操作拦截/.test(autoHigh.text), 'auto mode asks approval for high-risk command');
  const fullPending = await post('/api/command-policy', { mode: 'full' });
  check(fullPending.status === 202 && (await (await fetch(SIDE + '/api/command-policy', { headers: H() })).json()).mode === 'auto', 'command policy loosening is pending');
  const fullMode = await setting('/api/command-policy', { mode: 'full' });
  check(fullMode.status === 200 && fullMode.json.mode === 'full', 'command policy can switch to full after confirmation');
  const fullHigh = await tool('run_cmd', { cmd: highRiskCmd });
  check(/"exit_code":0/.test(fullHigh.text), 'full mode skips command approval');
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const secretFileFull = path.join(data, 'sidecar_token.txt');
    const leakFull = "try { const fs = require('fs'); const x = fs.readFileSync(" + JSON.stringify(secretFileFull) + ", 'utf8').trim(); console.log('LEAK:' + x); } catch (e) { console.log('DENIED:' + (e.code || e.message)); }";
    const sbxFull = await tool('run_cmd', { node_code: leakFull });
    check(/DENIED:/.test(sbxFull.text) && !/LEAK:|sc_[0-9a-f]{20,}/.test(sbxFull.text), 'full command policy still cannot read keys');
  }
  const everyMode = await post('/api/command-policy', { mode: 'every' });
  check(everyMode.status === 200 && (await everyMode.json()).mode === 'every', 'command policy tightening applies immediately');
  const everyBlocked = await tool('run_cmd', { cmd: 'echo GSC_EVERY > every-blocked.txt' });
  check(/请先打开右侧|高危操作拦截/.test(everyBlocked.text) && !fs.existsSync(path.join(ws, 'every-blocked.txt')), 'every mode requires approval even for safe commands');
  const badMode = await post('/api/command-policy', { mode: 'whitelist' });
  check(badMode.status === 400, 'removed whitelist mode is rejected');
  check((await setting('/api/command-policy', { mode: 'auto' })).json.mode === 'auto', 'every -> auto needs confirmation and applies');

  // key data directory is protected even in full permission
  await setting('/api/permission', { mode: 'full' });
  const fullDataRead = await tool('fs_read_batch', { paths: [path.join(data, 'sidecar_token.txt')] });
  check(/受保护|密钥/.test(fullDataRead.text), 'full mode file tools cannot read protected data dir');
  const codeWrite = await tool('fs_write_batch', { files: [{ path: path.join(codeDir, 'evil.js'), content: 'x' }] });
  check(/受保护/.test(codeWrite.text) && !fs.existsSync(path.join(codeDir, 'evil.js')), 'model file tools cannot write protected code dir');
  const codeMove = await tool('fs_manage', { action: 'move', path: 'src.txt', dest: 'bridgecode/code.js' });
  check(/受保护/.test(codeMove.text) && fs.readFileSync(path.join(codeDir, 'code.js'), 'utf8') === 'ORIGINAL-CODE', 'fs_manage cannot overwrite protected code');
  check((await post('/api/permission', { mode: 'write' })).status === 200, 'full -> write applies immediately');

  // M9 symlink/junction boundary
  check(/路径越界/.test((await tool('fs_read_batch', { paths: ['link/secret.txt'] })).text), 'junction read blocked');
  check((await fetch(SIDE + '/api/raw?path=' + encodeURIComponent('link/secret.txt'), { headers: H() })).status === 400, '/api/raw junction blocked');
  check(/路径越界/.test((await tool('fs_write_batch', { files: [{ path: 'link/evil.txt', content: 'x' }] })).text), 'junction write blocked');
  check(!fs.existsSync(path.join(outside, 'evil.txt')), 'outside file not created');

  // Chat paths may be basenames while files live in workspace subdirectories.
  const looseA = await (await fetch(SIDE + '/api/stat?path=' + encodeURIComponent('a.txt'), { headers: H() })).json();
  check(looseA.rel === 'sdir/a.txt' && looseA.resolved_by === 'search', 'loose basename lookup finds nested file', JSON.stringify(looseA));
  const looseB = await (await fetch(SIDE + '/api/stat?path=' + encodeURIComponent('b.txt'), { headers: H() })).json();
  check(looseB.rel === 'sdir/sub/b.txt' && looseB.resolved_by === 'search', 'loose basename lookup finds deep nested file', JSON.stringify(looseB));
  const looseCwd = await (await fetch(SIDE + '/api/stat?path=' + encodeURIComponent('b.txt') + '&cwd=' + encodeURIComponent('sdir/sub'), { headers: H() })).json();
  check(looseCwd.rel === 'sdir/sub/b.txt' && looseCwd.resolved_by === 'cwd', 'loose lookup prefers the current subdirectory', JSON.stringify(looseCwd));
  const dupeRes = await fetch(SIDE + '/api/stat?path=' + encodeURIComponent('dupe.txt'), { headers: H() });
  check(dupeRes.status === 409, 'ambiguous loose basename lookup is rejected', String(dupeRes.status));
  const dupeCwd = await (await fetch(SIDE + '/api/stat?path=' + encodeURIComponent('dupe.txt') + '&cwd=' + encodeURIComponent('docs'), { headers: H() })).json();
  check(dupeCwd.rel === 'docs/dupe.txt' && dupeCwd.resolved_by === 'cwd', 'current subdirectory disambiguates duplicate basenames', JSON.stringify(dupeCwd));
  check((await fetch(SIDE + '/api/stat?path=' + encodeURIComponent('../outside/secret.txt'), { headers: H() })).status === 400, 'loose lookup does not escape workspace');

  // M8 move/copy snapshots
  await tool('fs_manage', { action: 'move', path: 'src.txt', dest: 'dest.txt' });
  const cpList = await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json();
  const moveCps = (cpList.items || []).filter((x) => x.tool === 'fs_manage:move');
  check(moveCps.length === 2 && fs.readFileSync(path.join(ws, 'dest.txt'), 'utf8') === 'SOURCE-CONTENT', 'move checkpointed');
  const dstCp = moveCps.find((x) => x.path === 'dest.txt'), srcCp = moveCps.find((x) => x.path === 'src.txt');
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: dstCp.id }) });
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: srcCp.id }) });
  check(fs.readFileSync(path.join(ws, 'dest.txt'), 'utf8') === 'OLD-DEST' && fs.existsSync(path.join(ws, 'src.txt')), 'move checkpoints revert');
  await tool('fs_manage', { action: 'copy', path: 'csrc.txt', dest: 'cdst.txt' });
  const cpList2 = await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json();
  const copyCp = (cpList2.items || []).find((x) => x.tool === 'fs_manage:copy' && x.path === 'cdst.txt');
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: copyCp.id }) });
  // directory snapshots: copy -> revert, overwrite existing dir -> revert, recursive delete -> revert
  await tool('fs_manage', { action: 'copy', path: 'sdir', dest: 'dircopy' });
  let cpListD = await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json();
  const dirNewCp = (cpListD.items || []).find((x) => x.tool === 'fs_manage:copy' && x.path === 'dircopy');
  check(dirNewCp?.isDir === true && dirNewCp?.existed === false, 'directory copy creates snapshot entry');
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: dirNewCp.id }) });
  check(!fs.existsSync(path.join(ws, 'dircopy')), 'directory copy revert removes created dir');
  await tool('fs_manage', { action: 'copy', path: 'sdir', dest: 'ddir' });
  cpListD = await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json();
  const dirOldCp = (cpListD.items || []).find((x) => x.tool === 'fs_manage:copy' && x.path === 'ddir');
  check(dirOldCp?.isDir === true && dirOldCp?.existed === true && dirOldCp?.beforeFiles === 1, 'overwrite directory snapshot metadata');
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: dirOldCp.id }) });
  check(fs.readFileSync(path.join(ws, 'ddir', 'old.txt'), 'utf8') === 'OLD-DIR-CONTENT' && !fs.existsSync(path.join(ws, 'ddir', 'a.txt')), 'directory overwrite revert restores old dir');
  const gateOff = await post('/api/approvals/config', { enabled: false });
  check(gateOff.status === 202, 'disabling approval gate is pending');
  const gateOffJ = await gateOff.json();
  await post('/api/settings/confirm', { id: gateOffJ.id, decision: 'approve' });
  const delDirRes = await tool('fs_manage', { action: 'delete', path: 'deldir', recursive: true });
  check(/recoverable_in_checkpoints/.test(delDirRes.text) && /true/.test(delDirRes.text), 'recursive delete reports checkpoint');
  const dirDelCp = ((await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json()).items || []).find((x) => x.tool === 'fs_manage:delete' && x.path === 'deldir');
  check(dirDelCp?.isDir === true && dirDelCp?.beforeFiles === 1, 'recursive delete snapshot metadata');
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: dirDelCp.id }) });
  check(fs.readFileSync(path.join(ws, 'deldir', 'x.txt'), 'utf8') === 'DELETE-ME', 'recursive delete revert restores dir');
  check((await post('/api/approvals/config', { enabled: true })).status === 200, 'enabling approval gate applies immediately');
  check(fs.readFileSync(path.join(ws, 'cdst.txt'), 'utf8') === 'OLD-COPY-DEST', 'copy checkpoint revert');

  // H3 ticket scope/binding
  const tUnbound = (await (await fetch(SIDE + '/api/ticket', { headers: H() })).json()).ticket;
  const tPv = (await (await fetch(SIDE + '/api/ticket?preview=' + encodeURIComponent('docs/a.html'), { headers: H() })).json()).ticket;
  check((await fetch(PREVIEW + '/preview/docs/a.html?ticket=' + tUnbound)).status === 403, 'unbound ticket cannot preview');
  const pvRes = await fetch(PREVIEW + '/preview/docs/a.html?ticket=' + tPv);
  check(pvRes.status === 200, 'bound ticket previews');
  const pvText = await pvRes.text();
  check(!pvText.includes('data-gsc-preview-helper'), 'plain preview HTML is not injected with the save helper');
  const pvBoard = await fetch(PREVIEW + '/preview/docs/board.html?ticket=' + tPv);
  const pvBoardText = await pvBoard.text();
  check(pvBoard.status === 200 && pvBoardText.includes('data-gsc-preview-helper') && pvBoardText.includes('data-gsc-page='), 'a preview declaring gsc-preview-save meta gets the save helper');
  check(/Content-Security-Policy/i.test(JSON.stringify(Object.fromEntries(pvRes.headers.entries()))) && /connect-src 'self'/.test(pvRes.headers.get('content-security-policy') || '') && /sandbox allow-scripts allow-same-origin/.test(pvRes.headers.get('content-security-policy') || ''), 'preview HTML has CSP + sandbox');
  check((await fetch(SIDE + '/preview/docs/a.html?ticket=' + tPv)).status === 404, 'sidecar port no longer serves preview');
  const helperRes = await fetch(PREVIEW + '/preview/__gsc_save.js');
  const helperText = await helperRes.text();
  check(helperRes.status === 200 && /saveCurrentPage/.test(helperText), 'preview save helper is served');
  check(helperText.includes('directPayloadSet') && helperText.includes('body.payload = payload'), 'save helper accepts a custom payload');
  check(helperText.includes("getAttribute('name')") && helperText.includes('dataValueOf(el)') && helperText.includes('associatedLabelText(el)'), 'checkbox fallback extracts name/value/data/label identifiers');
  check(helperText.includes('[aria-checked="true"]') && !helperText.includes("[data-gsc-id], [data-id]"), 'DOM fallback only treats explicit selection markers as selected');
  const saveRes = await fetch(PREVIEW + '/preview/__gsc_save?ticket=' + tPv, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ page: 'docs/a.html', title: 'hello', state: { selected: ['x'] }, payload: { selected: ['off1', 'off2'], category: 'night' }, html: '<!doctype html><h1>hello</h1>' }),
  });
  const saveJson = await saveRes.json().catch(() => ({}));
  check(saveRes.status === 200 && saveJson.ok && saveJson.path === 'docs/a.saved.json', 'preview page content saves sibling json', saveRes.status + ':' + JSON.stringify(saveJson));
  const savedJson = JSON.parse(fs.readFileSync(path.join(ws, 'docs', 'a.saved.json'), 'utf8'));
  check(savedJson.page === 'docs/a.html' && savedJson.state && savedJson.state.selected?.[0] === 'x' && savedJson.htmlFile === 'docs/a.saved.html', 'saved page state records selection and html file');
  check(savedJson.payload && savedJson.payload.selected?.length === 2 && savedJson.payload.category === 'night', 'saved page payload preserves custom JSON');
  check(saveJson.notified === false && saveJson.notify_skipped === 'no_panel', 'save response reports auto-notify skipped without a panel');
  check(saveJson.historyDir === 'docs/a.saved-history' && saveJson.historyPath && fs.existsSync(path.join(ws, saveJson.historyPath)) && saveJson.historyHtmlPath && fs.existsSync(path.join(ws, saveJson.historyHtmlPath)), 'preview save archives a history copy');
  const firstHistoryPath = saveJson.historyPath;
  check(/<h1>hello<\/h1>/.test(fs.readFileSync(path.join(ws, 'docs', 'a.saved.html'), 'utf8')), 'saved page content writes a DOM snapshot');
  const saveOutside = await fetch(PREVIEW + '/preview/__gsc_save?ticket=' + tPv, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ page: 'other/secret.html', state: { x: 1 } }),
  });
  check(saveOutside.status === 404 || saveOutside.status === 403, 'preview page content save stays inside the ticket directory', saveOutside.status);
  const saveUnbound = await fetch(PREVIEW + '/preview/__gsc_save?ticket=' + tUnbound, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ page: 'docs/a.html', state: { x: 1 } }),
  });
  check(saveUnbound.status === 403, 'preview page content save requires a bound ticket', saveUnbound.status);
  // N7: save endpoint respects permission tier, symlink guards and checkpoints
  const saveRes2 = await fetch(PREVIEW + '/preview/__gsc_save?ticket=' + tPv, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ page: 'docs/a.html', state: { selected: ['second'] } }),
  });
  check(saveRes2.status === 200, 'preview overwrite succeeds with write permission', saveRes2.status);
  const previewCpList = await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json();
  check((previewCpList.items || []).some((x) => x.tool === 'preview:save-page' && /^docs\/a\.saved\.(json|html)$/.test(x.path || '')), 'preview page overwrite records a checkpoint');
  const saveRes2Json = await saveRes2.json().catch(() => ({}));
  check(firstHistoryPath && saveRes2Json.historyPath && saveRes2Json.historyPath !== firstHistoryPath && fs.existsSync(path.join(ws, firstHistoryPath)), 'a later save keeps the previous history record');
  const readPerm = await post('/api/permission', { mode: 'read' });
  check(readPerm.status === 200, 'permission tightens to read for preview save test', readPerm.status);
  const savedBeforeRead = fs.readFileSync(path.join(ws, 'docs', 'a.saved.json'), 'utf8');
  const saveRead = await fetch(PREVIEW + '/preview/__gsc_save?ticket=' + tPv, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ page: 'docs/a.html', payload: { selected: ['read-denied'] } }),
  });
  check(saveRead.status === 403, 'preview save is refused in read-only mode', saveRead.status);
  check(fs.readFileSync(path.join(ws, 'docs', 'a.saved.json'), 'utf8') === savedBeforeRead, 'read-only preview save leaves saved content untouched');
  await setting('/api/permission', { mode: 'write' });
  const linkTarget = path.join(ws, 'docs', 'a.saved.html');
  const victim = path.join(ws, 'docs', 'victim.txt');
  fs.writeFileSync(victim, 'VICTIM-UNCHANGED');
  fs.rmSync(linkTarget, { force: true });
  let linkMade = false;
  try { fs.symlinkSync(victim, linkTarget, 'file'); linkMade = true; } catch {}
  if (!linkMade) {
    const victimDir = path.join(outside, 'gsc-victim-dir');
    fs.mkdirSync(victimDir, { recursive: true });
    try { fs.symlinkSync(victimDir, linkTarget, process.platform === 'win32' ? 'junction' : 'dir'); linkMade = true; } catch {}
  }
  if (linkMade) {
    const saveLink = await fetch(PREVIEW + '/preview/__gsc_save?ticket=' + tPv, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ page: 'docs/a.html', state: { selected: ['symlink'] }, html: '<b>evil</b>' }),
    });
    check(saveLink.status === 403, 'preview save refuses a symlink target', saveLink.status);
    check(fs.readFileSync(victim, 'utf8') === 'VICTIM-UNCHANGED', 'symlink target is not overwritten');
    fs.rmSync(linkTarget, { force: true });
  }
  fs.rmSync(victim, { force: true });
  for (const f of ['a.saved.json', 'a.saved.html']) fs.rmSync(path.join(ws, 'docs', f), { force: true });
  fs.rmSync(path.join(ws, 'docs', 'a.saved-history'), { recursive: true, force: true });
  for (const f of ['secret.saved.json', 'secret.saved.html']) fs.rmSync(path.join(ws, 'other', f), { force: true });

  check((await fetch(PREVIEW + '/preview/docs/style.css?ticket=' + tPv)).status === 200, 'bound ticket subresource');
  check((await fetch(PREVIEW + '/preview/other/secret.txt?ticket=' + tPv)).status === 403, 'bound ticket confined to directory');
  const onceR = await fetch(PREVIEW + '/preview-auth?ticket=' + tPv + '&file=' + encodeURIComponent('docs/a.html'), { redirect: 'manual' });
  check(onceR.status === 302 && onceR.headers.get('location') === '/preview/docs/a.html' && /gsc_t=/.test(onceR.headers.get('set-cookie') || ''), 'preview-auth exchanges ticket for cookie and clean redirect');
  check((await fetch(PREVIEW + '/preview/docs/a.html', { headers: { cookie: 'gsc_t=' + tPv } })).status === 200, 'cookie-auth preview works after exchange');
  check((await fetch(PREVIEW + '/preview-auth?ticket=' + tPv + '&file=' + encodeURIComponent('other/secret.txt'), { redirect: 'manual' })).status === 403, 'preview-auth confined to ticket directory');
  check((await fetch(PREVIEW + '/preview-auth?ticket=' + tUnbound + '&file=' + encodeURIComponent('docs/a.html'), { redirect: 'manual' })).status === 403, 'preview-auth rejects unbound ticket');
  check((await fetch(SIDE + '/api/permission?ticket=' + tPv)).status === 401, 'ticket rejected on control API');
  const ac = new AbortController();
  const ev = await fetch(SIDE + '/api/events?ticket=' + tUnbound, { signal: ac.signal });
  check(ev.status === 200, 'SSE accepts unbound ticket');
  ac.abort();
  const ac2 = new AbortController();
  check((await fetch(SIDE + '/api/events?ticket=' + tPv, { signal: ac2.signal })).status === 401, 'SSE rejects preview ticket');
  ac2.abort();

  // Q6 file modes (POSIX)
  if (process.platform !== 'win32') {
    const modeOf = (p) => fs.statSync(p).mode & 0o777;
    check(modeOf(path.join(data, 'sidecar_token.txt')) === 0o600, 'secret file mode 0600', modeOf(path.join(data, 'sidecar_token.txt')).toString(8));
  }

  // N5: a replaced sandbox helper is refused (last run_cmd test: it disables the sandbox)
  if (process.platform === 'win32') {
    const helperPath = (await (await fetch(SIDE + '/api/sandbox', { headers: H() })).json()).helper;
    const orig = fs.readFileSync(helperPath);
    fs.appendFileSync(helperPath, Buffer.from([0]));
    const tam = await tool('run_cmd', { cmd: 'echo SHOULD-NOT-RUN' });
    check(/hash mismatch/.test(tam.text) && !/SHOULD-NOT-RUN/.test(nodeOut(tam.text)), 'tampered sandbox helper is refused', tam.text.slice(0, 160));
    fs.writeFileSync(helperPath, orig);
  }

  // M6 refresh rotation + revoke
  const tok = (body) => fetch(MCP + '/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: 'testclient', client_secret: 'sec_test', ...body }) });
  const rr = await tok({ grant_type: 'refresh_token', refresh_token: 'rt_good' });
  const newTok = await rr.json();
  check(rr.status === 200 && !!newTok.refresh_token, 'refresh rotates token');
  check((await tok({ grant_type: 'refresh_token', refresh_token: 'rt_good' })).status === 400, 'old refresh invalidated');
  check((await fetch(SIDE + '/api/tokens/revoke', { method: 'POST', headers: H() })).status === 200, 'revoke endpoint');
  check((await fetch(MCP + '/mcp', { method: 'POST', headers: { authorization: 'Bearer at_testtoken', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })).status === 401, 'revoke invalidates access token');
  check((await tok({ grant_type: 'refresh_token', refresh_token: newTok.refresh_token })).status === 400, 'revoke invalidates refresh token');

  // N4: auto tunnel only removes its own Funnel entry, never `funnel reset`
  check(!/\['funnel', 'reset'\]/.test(fs.readFileSync(path.join(HERE, '..', 'server', 'tunnel_manager.mjs'), 'utf8')), 'tunnel manager never runs funnel reset');
  const tdir = path.join(tmp, 'tunnel');
  fs.mkdirSync(tdir, { recursive: true });
  const HP = 'host.example.ts.net:443';
  const mkTunnel = (statusJson) => {
    const calls = [];
    const spawned = [];
    const execFn = (bin, args) => {
      calls.push(args.join(' '));
      if (args[0] === 'funnel' && args[1] === 'status') return { status: 0, stdout: JSON.stringify(statusJson) };
      return { status: 0, stdout: '' };
    };
    const spawnFn = (bin, args) => {
      spawned.push(args.join(' '));
      const c = new EventEmitter();
      c.stdout = new EventEmitter();
      c.stderr = new EventEmitter();
      return c;
    };
    const m = createTunnelManager({ dataDir: tdir, port: 8768, bin: 'tailscale', execFn, spawnFn, tickMs: 3600000 });
    m.config({ enabled: true });
    m.heartbeat({ sessionId: 'sess', active: true });
    return { m, calls, spawned };
  };
  {
    const t = mkTunnel({ Web: { [HP]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8768' } } } }, TCP: { 443: { HTTPS: true } }, AllowFunnel: { [HP]: true } });
    check(t.m.state().managed === 'adopted' && t.spawned.length === 0, 'tunnel adopts existing same-port background Funnel');
    t.m.stop();
    check(t.calls.includes('funnel --https=443 off') && !t.calls.some((c) => /reset/.test(c)), 'tunnel stop removes only its own entry', t.calls.join(' | '));
    t.m.config({ enabled: false }); t.m.dispose();
  }
  for (const [label, conf] of [
    ['file server', { Web: { [HP]: { Handlers: { '/files': { Path: 'C:\\share' } } } }, TCP: { 443: { HTTPS: true } } }],
    ['TCP forward', { TCP: { 443: { TCPForward: '127.0.0.1:22' } } }],
    ['text handler next to ours', { Web: { [HP]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8768' }, '/hello': { Text: 'hi' } } } }, AllowFunnel: { [HP]: true } }],
    ['other foreground session', { Foreground: { abc: { Web: { [HP]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } } } } }],
  ]) {
    const t = mkTunnel(conf);
    const st = t.m.state();
    check(t.spawned.length === 0 && st.managed === '' && /443/.test(st.error), 'tunnel refuses to start next to ' + label, st.error);
    t.m.stop();
    check(!t.calls.some((c) => /reset|\boff\b/.test(c)), 'tunnel leaves ' + label + ' untouched', t.calls.join(' | '));
    t.m.config({ enabled: false }); t.m.dispose();
  }
  {
    const t = mkTunnel({ Web: { 'host.example.ts.net:8443': { Handlers: { '/': { Path: '/srv' } } } }, AllowFunnel: { 'host.example.ts.net:8443': true } });
    check(t.spawned.length === 1 && t.spawned[0] === 'funnel 8768', 'tunnel starts when other entries use another port');
    t.m.stop();
    check(!t.calls.some((c) => /reset|\boff\b/.test(c)), 'stopping foreground tunnel leaves other ports untouched', t.calls.join(' | '));
    t.m.config({ enabled: false }); t.m.dispose();
  }

  {
    let healthOk = false;
    const healthUrls = [];
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    const m = createTunnelManager({
      dataDir: tdir,
      port: 8768,
      bin: 'tailscale',
      publicUrl: 'https://public.example.ts.net',
      publicGraceMs: 0,
      publicCheckMs: 0,
      tickMs: 3600000,
      execFn: () => ({ status: 0, stdout: '{}' }),
      spawnFn: () => child,
      publicHealthFn: async (url) => {
        healthUrls.push(url);
        return healthOk ? { ok: true } : { ok: false, error: 'public DNS missing' };
      },
    });
    m.config({ enabled: true });
    m.heartbeat({ sessionId: 'health', active: true });
    m.tick();
    await sleep(30);
    const bad = m.state().publicHealth;
    check(bad.state === 'unreachable' && healthUrls.length === 1, 'tunnel manager reports an unreachable public endpoint', JSON.stringify(bad));
    healthOk = true;
    m.tick();
    await sleep(30);
    const good = m.state().publicHealth;
    check(good.state === 'ok', 'tunnel manager public health recovers after a failed check', JSON.stringify(good));
    m.stop(); m.config({ enabled: false }); m.dispose();
  }

  {
    const dir = path.join(tdir, 'mode-auto');
    const spawned = [];
    const spawnFn = () => {
      const c = new EventEmitter();
      c.stdout = new EventEmitter();
      c.stderr = new EventEmitter();
      spawned.push(c);
      return c;
    };
    const m = createTunnelManager({ dataDir: dir, port: 8768, bin: 'tailscale', execFn: () => ({ status: 0, stdout: '{}' }), spawnFn, tickMs: 3600000 });
    m.config({ mode: 'auto' });
    m.tick();
    check(m.state().running === false && spawned.length === 0, 'auto mode waits for a browser heartbeat');
    m.heartbeat({ sessionId: 'auto', active: true });
    check(m.state().running === true && spawned.length === 1, 'auto mode starts after explicit activation');
    m.config({ mode: 'off' }); m.dispose();
  }

  {
    const dir = path.join(tdir, 'mode-keep');
    const spawned = [];
    const spawnFn = () => {
      const c = new EventEmitter();
      c.stdout = new EventEmitter();
      c.stderr = new EventEmitter();
      spawned.push(c);
      return c;
    };
    const m = createTunnelManager({ dataDir: dir, port: 8768, bin: 'tailscale', execFn: () => ({ status: 0, stdout: '{}' }), spawnFn, tickMs: 3600000 });
    m.config({ mode: 'keep' });
    check(m.state().running === true && spawned.length === 1, 'keep mode starts without a browser heartbeat');
    m.heartbeat({ sessionId: 'keep', active: false });
    check(m.state().running === true, 'keep mode ignores heartbeat loss');
    const restarted = m.restart();
    check(restarted.running === true && spawned.length === 2, 'tunnel restart relaunches the managed bridge tunnel');
    m.config({ mode: 'off' });
    check(m.state().running === false && /"mode":"off"/.test(fs.readFileSync(path.join(dir, 'tunnel_auto.json'), 'utf8')), 'off mode stops and persists the tunnel mode');
    m.dispose();
  }

  {
    const dir = path.join(tdir, 'mode-migrate');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'tunnel_auto.json'), JSON.stringify({ enabled: true }), 'utf8');
    const m = createTunnelManager({ dataDir: dir, port: 8768, bin: '', execFn: () => ({ status: 0, stdout: '{}' }), tickMs: 3600000 });
    check(m.state().mode === 'auto' && m.state().enabled === true, 'legacy enabled config migrates to auto mode');
    m.config({ mode: 'off' }); m.dispose();
  }

  {
    const children = [];
    const spawnFn = (bin, args) => {
      const c = new EventEmitter();
      c.pid = 999999;
      c.stdout = new EventEmitter();
      c.stderr = new EventEmitter();
      children.push(c);
      return c;
    };
    const m = createTunnelManager({ dataDir: tdir, port: 8768, bin: 'tailscale', execFn: () => ({ status: 0, stdout: '{}' }), spawnFn, tickMs: 3600000 });
    m.config({ enabled: true }); m.heartbeat({ sessionId: 'graceful', active: true });
    m.stop();
    if (children[0]) children[0].emit('exit', 1, null);
    check(m.state().running === false && m.state().error === '', 'graceful tunnel stop leaves no exit error', m.state().error);
    m.config({ enabled: false }); m.dispose();
  }

  // Programs the bridge runs outside the sandbox: absolute paths, no PATH lookup, no per-user hooks
  {
    const srv = fs.readFileSync(path.join(HERE, '..', 'server', 'server.mjs'), 'utf8');
    const tun = fs.readFileSync(path.join(HERE, '..', 'server', 'tunnel_manager.mjs'), 'utf8');
    const bare = /\b(spawn|spawnSync|launchDetached)\(\s*'(taskkill|powershell(\.exe)?|cmd(\.exe)?|explorer(\.exe)?|open|tailscale)'/;
    check(!bare.test(srv) && !bare.test(tun), 'no bare program names for unsandboxed launches');
    check(!/MCP_TAILSCALE_BIN \|\| 'tailscale'/.test(tun), 'tunnel manager does not fall back to PATH for tailscale');
    const wenv = { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' };
    check(systemBin('taskkill', { env: wenv, platform: 'win32' }) === 'C:\\Windows\\System32\\taskkill.exe'
      && systemBin('powershell', { env: wenv, platform: 'win32' }) === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
      && systemBin('open', { platform: 'darwin' }) === '/usr/bin/open', 'system programs resolve to absolute paths');
    const te = trustedEnv({ Path: 'x', NODE_OPTIONS: '--require evil', PYTHONPATH: 'p', COR_ENABLE_PROFILING: '1', COR_PROFILER_PATH: 'd', PSMODULEPATH: 'C:\\Users\\u\\Documents\\WindowsPowerShell\\Modules', SystemRoot: 'C:\\Windows' }, { platform: 'win32' });
    check(te.Path === 'x' && !('NODE_OPTIONS' in te) && !('PYTHONPATH' in te) && !('COR_ENABLE_PROFILING' in te) && !('COR_PROFILER_PATH' in te) && !('PSMODULEPATH' in te)
      && te.PSModulePath === 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules', 'unsandboxed programs get no per-user code-loading hooks');
    check(findTailscale({ env: wenv, platform: 'win32', exists: (p) => p === 'C:\\Program Files\\Tailscale\\tailscale.exe' }) === 'C:\\Program Files\\Tailscale\\tailscale.exe'
      && findTailscale({ env: {}, platform: 'win32', exists: () => false }) === ''
      && findTailscale({ env: { MCP_TAILSCALE_BIN: 'D:\\ts\\tailscale.exe' }, platform: 'win32', exists: () => false }) === 'D:\\ts\\tailscale.exe', 'tailscale only from its install location or MCP_TAILSCALE_BIN');
    const spawned = [];
    const mt = createTunnelManager({ dataDir: tdir, port: 8768, bin: '', execFn: () => ({ status: 0, stdout: '{}' }), spawnFn: (...a) => { spawned.push(a); return new EventEmitter(); }, tickMs: 3600000 });
    mt.config({ enabled: true }); mt.heartbeat({ sessionId: 's', active: true });
    check(spawned.length === 0 && /MCP_TAILSCALE_BIN/.test(mt.state().error), 'tunnel refuses to start without a trusted tailscale path', mt.state().error);
    mt.config({ enabled: false }); mt.dispose();
  }

  // Approval decisions must be safe against a double click / retried request.
  {
    const apDir = fs.mkdtempSync(path.join(tmp, 'apr-'));
    const events = [];
    const gate = createApprovalGate({
      baseDir: apDir,
      pushEvent: (...args) => events.push(args),
      getPanelClients: () => 1,
      onDelayedAllow: () => {},
    });
    const pending = await gate.requestApproval({ tool: 'run_cmd', reason: 'test', summary: 'echo x', fastWaitMs: 15 });
    check(pending.status === 'pending' && !!pending.id, 'approval request fast-path returns pending', JSON.stringify(pending));
    const first = gate.decide(pending.id, 'deny');
    const second = gate.decide(pending.id, 'deny');
    check(first.ok && second.ok && second.mode === 'idempotent', 'duplicate approval decision is idempotent', JSON.stringify(second));
    const conflict = gate.decide(pending.id, 'allow');
    check(!conflict.ok && conflict.code === 'already_resolved', 'conflicting approval decision is rejected');
  }

  // N5 guard boundary helper
  const R = path.parse(tmp).root;
  const g1 = ancestorsToGuard(path.join(R, 'hh', 'uu', 'a', 'b'), { home: path.join(R, 'hh', 'uu') });
  check(JSON.stringify(g1) === JSON.stringify([path.join(R, 'hh', 'uu', 'a'), path.join(R, 'hh', 'uu')]), 'guard chain stops at the home directory');
  const g2 = ancestorsToGuard(path.join(R, 'xx', 'yy', 'zz'), { home: path.join(R, 'hh', 'uu') });
  check(JSON.stringify(g2) === JSON.stringify([path.join(R, 'xx', 'yy'), path.join(R, 'xx')]), 'guard chain never includes the volume root');

  // Glama and other stdio-only MCP clients can run the server with --stdio.
  const stdioData = path.join(tmp, 'stdio-data'), stdioWs = path.join(tmp, 'stdio-ws');
  fs.mkdirSync(stdioData, { recursive: true });
  fs.mkdirSync(stdioWs, { recursive: true });
  const stdio = spawn(process.execPath, [SERVER, '--stdio'], {
    cwd: tmp,
    env: { ...env, MCP_DATA_DIR: stdioData, MCP_WORKSPACE: stdioWs },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdioOut = '';
  stdio.stdout.on('data', (d) => { stdioOut += d; });
  stdio.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1.0.0' } } }) + '\n');
  stdio.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }) + '\n');
  let stdioMsgs = [];
  for (let i = 0; i < 100; i++) {
    stdioMsgs = stdioOut.split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } });
    if (stdioMsgs.filter(Boolean).length >= 2) break;
    await sleep(100);
  }
  const stdioInit = stdioMsgs.find((m) => m && m.id === 1);
  const stdioList = stdioMsgs.find((m) => m && m.id === 2);
  check(stdioMsgs.length >= 2 && stdioMsgs.every(Boolean), 'stdio mode keeps stdout JSON-RPC only');
  check(!!stdioInit?.result?.serverInfo && (stdioList?.result?.tools || []).length === Object.keys(toolMap).length, 'stdio mode exposes all tools for Glama');
  stdio.kill();
  await Promise.race([new Promise((r) => stdio.once('exit', r)), sleep(1500)]);
} finally {
  child.kill();
  await Promise.race([new Promise((r) => child.once('exit', r)), sleep(1500)]);
  if (process.platform === 'win32') {
    try {
      const rm = removeSandboxAcl({ dataDir: data, env: { ...process.env, MCP_SANDBOX_HOME: sbxHome } });
      check(rm.failed.length === 0 && rm.removed.length > 0, 'sandbox ACL entries can be removed', JSON.stringify(rm.failed).slice(0, 160));
    } catch (e) {
      check(false, 'sandbox ACL entries can be removed', e.message);
    }
  }
  for (let i = 0; i < 12; i++) {
    try { fs.rmSync(tmp, { recursive: true, force: true }); break; } catch { await sleep(200); }
  }
}
if (failures) {
  console.error('\n' + failures + ' check(s) failed');
  console.error(serverOut.slice(-1200));
  process.exit(1);
}
console.log('\nALL PASS');
