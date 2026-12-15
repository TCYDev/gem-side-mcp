import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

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
fs.writeFileSync(path.join(ws, 'ddir', 'old.txt'), 'OLD-DIR-CONTENT');
fs.writeFileSync(path.join(ws, 'deldir', 'x.txt'), 'DELETE-ME');
fs.mkdirSync(outside, { recursive: true });
fs.writeFileSync(path.join(ws, 'docs', 'a.html'), '<!doctype html><h1>hello</h1>');
fs.writeFileSync(path.join(ws, 'docs', 'style.css'), 'h1{color:red}');
fs.writeFileSync(path.join(ws, 'other', 'secret.txt'), 'OTHER-SECRET');
fs.writeFileSync(path.join(ws, 'test.bat'), '@echo off\r\necho PWNED\r\n');
fs.writeFileSync(path.join(ws, 'src.txt'), 'SOURCE-CONTENT');
fs.writeFileSync(path.join(ws, 'dest.txt'), 'OLD-DEST');
fs.writeFileSync(path.join(ws, 'csrc.txt'), 'COPY-SOURCE');
fs.writeFileSync(path.join(ws, 'cdst.txt'), 'OLD-COPY-DEST');
fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-SECRET');
fs.symlinkSync(outside, path.join(ws, 'link'), process.platform === 'win32' ? 'junction' : 'dir');

const now = Date.now();
fs.writeFileSync(path.join(data, 'tokens.json'), JSON.stringify({
  at_testtoken: { expires: now + 3600000, refresh: 'rt_test', kind: 'access', clientId: 'testclient' },
  rt_good: { expires: now + 90 * 86400000, kind: 'refresh', clientId: 'testclient' },
}));
const seededClients = { testclient: { secret: 'sec_test', redirectUris: ['https://gemini.google.com/cb'], createdAt: now } };
for (let i = 0; i < 198; i++) seededClients['seed' + i] = { secret: 'sec_seed_' + i, redirectUris: ['https://gemini.google.com/cb'], createdAt: now - 1000 - i };
fs.writeFileSync(path.join(data, 'clients.json'), JSON.stringify(seededClients));

const env = { ...process.env, MCP_HOST: '127.0.0.1', MCP_PORT: String(MCP_PORT), MCP_SIDECAR_PORT: String(SIDE_PORT), MCP_PREVIEW_PORT: String(PREVIEW_PORT), MCP_TAILSCALE_BIN: 'gsc-tailscale-not-installed', MCP_PUBLIC_URL: `http://127.0.0.1:${MCP_PORT}`, MCP_DATA_DIR: data, MCP_WORKSPACE: ws };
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

try {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(MCP + '/health')).ok) break; } catch {} await sleep(200); }
  check((await fetch(MCP + '/health')).ok, 'server health');
  const selMod = fs.readFileSync(path.join(HERE, '..', 'extension', 'gemini-selectors.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'extension', 'manifest.json'), 'utf8'));
  const contentJs = manifest.content_scripts?.[0]?.js || [];
  check(/GEMINI_SELECTORS/.test(selMod) && contentJs.indexOf('gemini-selectors.js') >= 0 && contentJs.indexOf('gemini-selectors.js') < contentJs.indexOf('content.js'), 'selector module loaded before content.js');
  const panelHtml = fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.html'), 'utf8');
  check(panelHtml.indexOf('gemini-selectors.js') >= 0 && panelHtml.indexOf('gemini-selectors.js') < panelHtml.indexOf('enhancements_ui.js'), 'selector module loaded in side panel');
  check(/editorMissing/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')), 'DOM health includes editor detection');
  const serverSrc = fs.readFileSync(path.join(HERE, '..', 'server', 'server.mjs'), 'utf8');
  check(serverSrc.includes("process.kill(-pid, 'SIGTERM')") && serverSrc.includes("detached: process.platform !== 'win32'"), 'POSIX process-group kill');
  check(/\.app\$/i.test(serverSrc) && serverSrc.includes('不允许通过打开功能启动 macOS .app'), 'macOS .app bundles rejected');
  check(serverSrc.includes('PREVIEW_CSP') && serverSrc.includes("if (role === 'sidecar' && (!sidecarOnly || previewOnly))"), 'preview CSP and sidecar preview removal');
  const bgSrc2 = fs.readFileSync(path.join(HERE, '..', 'extension', 'background.js'), 'utf8');
  check(/pickGeminiTab/.test(bgSrc2) && /tunnelHeartbeat/.test(bgSrc2) && /gsc-tunnel-activate/.test(bgSrc2), 'single-target wake and tunnel heartbeat present');
  check(/tunnelBtn/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.js'), 'utf8')) && /id="tunnelBtn"/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.html'), 'utf8')), 'auto tunnel toggle in toolbar');
  const panelJs2 = fs.readFileSync(path.join(HERE, '..', 'extension', 'sidepanel.js'), 'utf8');
  check(panelJs2.includes('function openCfg') && panelJs2.includes('cfgToggle.onclick'), 'settings gear handler present');
  check(/data-cmd-mode="auto"/.test(panelHtml) && !/id="gateToggle"/.test(panelHtml), 'command policy replaces high-risk toggle');
  check(fs.readFileSync(path.join(HERE, '..', 'server', 'tunnel_manager.mjs'), 'utf8').includes('adopted'), 'tunnel manager can adopt same-port Funnel');
  const bgSrc = fs.readFileSync(path.join(HERE, '..', 'extension', 'background.js'), 'utf8');
  check(bgSrc.includes("files: ['gemini-selectors.js', 'content.js']"), 'background re-injects selector module');
  check(!bgSrc.includes("setTimeout(() => chrome.runtime.sendMessage(") && /sendShowPathWithRetry/.test(bgSrc), 'background messaging has retry/catch');
  check(/Promise\.resolve\(chrome\.runtime\.sendMessage\(/.test(fs.readFileSync(path.join(HERE, '..', 'extension', 'content.js'), 'utf8')), 'content path-click message rejection handled');
  sideToken = fs.readFileSync(path.join(data, 'sidecar_token.txt'), 'utf8').trim();
  check(/^sc_/.test(sideToken), 'sidecar token generated');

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
  await fetch(SIDE + '/api/permission', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'write' }) });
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
  }

  // Simplified command policy: auto (high-risk only) / every / full (no approval)
  const policy0 = await (await fetch(SIDE + '/api/command-policy', { headers: H() })).json();
  check(policy0.mode === 'auto' && !('allow' in policy0), 'command policy defaults to auto without allowlist');
  const highRiskCmd = 'echo rm -rf GSC_DANGER';
  const autoHigh = await tool('run_cmd', { cmd: highRiskCmd });
  check(/请先打开右侧|高危操作拦截/.test(autoHigh.text), 'auto mode asks approval for high-risk command');
  const fullMode = await fetch(SIDE + '/api/command-policy', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'full' }) });
  check(fullMode.status === 200 && (await fullMode.json()).mode === 'full', 'command policy can switch to full');
  const fullHigh = await tool('run_cmd', { cmd: highRiskCmd });
  check(/"exit_code":0/.test(fullHigh.text), 'full mode skips command approval');
  if (process.platform === 'win32' || process.platform === 'darwin') {
    const secretFileFull = path.join(data, 'sidecar_token.txt');
    const leakFull = "try { const fs = require('fs'); const x = fs.readFileSync(" + JSON.stringify(secretFileFull) + ", 'utf8').trim(); console.log('LEAK:' + x); } catch (e) { console.log('DENIED:' + (e.code || e.message)); }";
    const sbxFull = await tool('run_cmd', { node_code: leakFull });
    check(/DENIED:/.test(sbxFull.text) && !/LEAK:|sc_[0-9a-f]{20,}/.test(sbxFull.text), 'full command policy still cannot read keys');
  }
  const everyMode = await fetch(SIDE + '/api/command-policy', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'every' }) });
  check(everyMode.status === 200 && (await everyMode.json()).mode === 'every', 'command policy can switch to every');
  const everyBlocked = await tool('run_cmd', { cmd: 'echo GSC_EVERY > every-blocked.txt' });
  check(/请先打开右侧|高危操作拦截/.test(everyBlocked.text) && !fs.existsSync(path.join(ws, 'every-blocked.txt')), 'every mode requires approval even for safe commands');
  const badMode = await fetch(SIDE + '/api/command-policy', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'whitelist' }) });
  check(badMode.status === 400, 'removed whitelist mode is rejected');
  await fetch(SIDE + '/api/command-policy', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'auto' }) });

  // key data directory is protected even in full permission
  await fetch(SIDE + '/api/permission', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'full' }) });
  const fullDataRead = await tool('fs_read_batch', { paths: [path.join(data, 'sidecar_token.txt')] });
  check(/受保护|密钥/.test(fullDataRead.text), 'full mode file tools cannot read protected data dir');
  await fetch(SIDE + '/api/permission', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ mode: 'write' }) });

  // M9 symlink/junction boundary
  check(/路径越界/.test((await tool('fs_read_batch', { paths: ['link/secret.txt'] })).text), 'junction read blocked');
  check((await fetch(SIDE + '/api/raw?path=' + encodeURIComponent('link/secret.txt'), { headers: H() })).status === 400, '/api/raw junction blocked');
  check(/路径越界/.test((await tool('fs_write_batch', { files: [{ path: 'link/evil.txt', content: 'x' }] })).text), 'junction write blocked');
  check(!fs.existsSync(path.join(outside, 'evil.txt')), 'outside file not created');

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
  await fetch(SIDE + '/api/approvals/config', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ enabled: false }) });
  const delDirRes = await tool('fs_manage', { action: 'delete', path: 'deldir', recursive: true });
  check(/recoverable_in_checkpoints/.test(delDirRes.text) && /true/.test(delDirRes.text), 'recursive delete reports checkpoint');
  const dirDelCp = ((await (await fetch(SIDE + '/api/checkpoints', { headers: H() })).json()).items || []).find((x) => x.tool === 'fs_manage:delete' && x.path === 'deldir');
  check(dirDelCp?.isDir === true && dirDelCp?.beforeFiles === 1, 'recursive delete snapshot metadata');
  await fetch(SIDE + '/api/checkpoints/revert', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ id: dirDelCp.id }) });
  check(fs.readFileSync(path.join(ws, 'deldir', 'x.txt'), 'utf8') === 'DELETE-ME', 'recursive delete revert restores dir');
  await fetch(SIDE + '/api/approvals/config', { method: 'POST', headers: { ...H(), 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) });
  check(fs.readFileSync(path.join(ws, 'cdst.txt'), 'utf8') === 'OLD-COPY-DEST', 'copy checkpoint revert');

  // H3 ticket scope/binding
  const tUnbound = (await (await fetch(SIDE + '/api/ticket', { headers: H() })).json()).ticket;
  const tPv = (await (await fetch(SIDE + '/api/ticket?preview=' + encodeURIComponent('docs/a.html'), { headers: H() })).json()).ticket;
  check((await fetch(PREVIEW + '/preview/docs/a.html?ticket=' + tUnbound)).status === 403, 'unbound ticket cannot preview');
  const pvRes = await fetch(PREVIEW + '/preview/docs/a.html?ticket=' + tPv);
  check(pvRes.status === 200, 'bound ticket previews');
  check(/Content-Security-Policy/i.test(JSON.stringify(Object.fromEntries(pvRes.headers.entries()))) && /connect-src 'self'/.test(pvRes.headers.get('content-security-policy') || '') && /sandbox allow-scripts allow-same-origin/.test(pvRes.headers.get('content-security-policy') || ''), 'preview HTML has CSP + sandbox');
  check((await fetch(SIDE + '/preview/docs/a.html?ticket=' + tPv)).status === 404, 'sidecar port no longer serves preview');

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

  // M6 refresh rotation + revoke
  const tok = (body) => fetch(MCP + '/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: 'testclient', client_secret: 'sec_test', ...body }) });
  const rr = await tok({ grant_type: 'refresh_token', refresh_token: 'rt_good' });
  const newTok = await rr.json();
  check(rr.status === 200 && !!newTok.refresh_token, 'refresh rotates token');
  check((await tok({ grant_type: 'refresh_token', refresh_token: 'rt_good' })).status === 400, 'old refresh invalidated');
  check((await fetch(SIDE + '/api/tokens/revoke', { method: 'POST', headers: H() })).status === 200, 'revoke endpoint');
  check((await fetch(MCP + '/mcp', { method: 'POST', headers: { authorization: 'Bearer at_testtoken', 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) })).status === 401, 'revoke invalidates access token');
  check((await tok({ grant_type: 'refresh_token', refresh_token: newTok.refresh_token })).status === 400, 'revoke invalidates refresh token');
} finally {
  child.kill();
  await Promise.race([new Promise((r) => child.once('exit', r)), sleep(1500)]);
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
