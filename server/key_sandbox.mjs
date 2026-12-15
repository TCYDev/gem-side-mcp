// OS-level isolation for run_cmd.
//
// Windows: restricted-token helper (win-sandbox/GscSandbox.cs). The child is
//          de-elevated (no privileges besides SeChangeNotify, administrator
//          groups deny-only, integrity <= Medium) and carries a per-install
//          capability SID. Deny ACEs for that SID:
//            all   - bridge data directory, this extension's browser storage
//            write - helper directory, bridge code, extension source, extra
//                    paths from MCP_PROTECT_PATHS
//            guard - ancestors of the above (this folder only), so a
//                    protected directory cannot be renamed away and replaced
//          The helper binary is pinned by SHA-256 (recorded in the data
//          directory) and re-verified before every command.
// macOS:   Seatbelt (sandbox-exec) profile with the same three classes.
// Other platforms: not enforced (documented as unsupported).
//
// This is not a general OS sandbox: the child still runs as the user and can
// change anything else the user can (startup items, scheduled tasks, shell
// profiles, other programs' files, browser processes).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT_ID_RE = /^[a-p]{32}$/;
const MAX_EXT_IDS = 8;
const REFRESH_MS = 10 * 60 * 1000;

function sbplQuote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function canonical(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

function isDir(p) {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function exists(p) {
  try { fs.statSync(p); return true; } catch { return false; }
}

function sha256File(p) {
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function under(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const p of list) {
    const k = process.platform === 'win32' ? p.toLowerCase() : p;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

export function capabilitySidFor(dataDir) {
  const h = createHash('sha256').update(canonical(dataDir)).digest();
  return 'S-1-4-' + h.readUInt32BE(0) + '-' + h.readUInt32BE(4);
}

/**
 * Ancestors of `target` that must not be renamable: parent upwards, never the
 * volume root, never above the home directory when the target is inside it,
 * never above `stopAt` when given.
 */
export function ancestorsToGuard(target, { home = os.homedir(), stopAt = '' } = {}) {
  const out = [];
  const t = path.resolve(target);
  const root = path.parse(t).root;
  const lim = stopAt ? path.resolve(stopAt) : '';
  const homeR = home ? path.resolve(home) : '';
  const underHome = !!homeR && under(t, homeR);
  let cur = path.dirname(t);
  while (cur && cur !== root && cur !== path.dirname(cur)) {
    if (lim && !under(cur, lim)) break;
    if (!lim && underHome && !under(cur, homeR)) break;
    out.push(cur);
    cur = path.dirname(cur);
  }
  return out;
}

export function browserUserDataDirs(env = process.env) {
  if (env.MCP_BROWSER_DATA_DIRS) return env.MCP_BROWSER_DATA_DIRS.split(path.delimiter).filter(Boolean);
  if (process.platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return [
      ['Google', 'Chrome', 'User Data'], ['Google', 'Chrome Beta', 'User Data'], ['Google', 'Chrome Dev', 'User Data'],
      ['Google', 'Chrome SxS', 'User Data'], ['Chromium', 'User Data'], ['Microsoft', 'Edge', 'User Data'],
      ['Microsoft', 'Edge Beta', 'User Data'], ['Microsoft', 'Edge Dev', 'User Data'], ['Microsoft', 'Edge SxS', 'User Data'],
      ['BraveSoftware', 'Brave-Browser', 'User Data'], ['Vivaldi', 'User Data'],
    ].map((parts) => path.join(local, ...parts));
  }
  if (process.platform === 'darwin') {
    const support = path.join(os.homedir(), 'Library', 'Application Support');
    return [
      ['Google', 'Chrome'], ['Google', 'Chrome Beta'], ['Google', 'Chrome Canary'], ['Chromium'],
      ['Microsoft Edge'], ['BraveSoftware', 'Brave-Browser'], ['Vivaldi'],
    ].map((parts) => path.join(support, ...parts));
  }
  return [];
}

/** Storage directories and unpacked source directory of one extension id. */
export function findExtensionPaths(id, roots) {
  const storage = [];
  const sources = [];
  if (!EXT_ID_RE.test(String(id || ''))) return { storage, sources };
  for (const root of roots) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const prof = path.join(root, e.name);
      for (const sub of ['Local Extension Settings', 'Sync Extension Settings']) {
        const d = path.join(prof, sub, id);
        if (isDir(d)) storage.push(d);
      }
      for (const prefName of ['Secure Preferences', 'Preferences']) {
        const f = path.join(prof, prefName);
        if (!exists(f)) continue;
        try {
          const j = JSON.parse(fs.readFileSync(f, 'utf8'));
          const p = j?.extensions?.settings?.[id]?.path;
          if (typeof p === 'string' && path.isAbsolute(p) && isDir(p)) sources.push(path.resolve(p));
        } catch {}
      }
    }
  }
  return { storage: dedupe(storage), sources: dedupe(sources) };
}

function findCsc() {
  const win = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(win, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  return candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || '';
}

function parseApplyOutput(stdout) {
  const rows = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [status, mode, p, msg = ''] = parts;
    if (!['OK', 'SKIP', 'FAIL'].includes(status)) continue;
    rows.push({ status, mode, path: p, msg });
  }
  return rows;
}

function defaultSandboxHome(env = process.env) {
  if (env.MCP_SANDBOX_HOME) return path.resolve(env.MCP_SANDBOX_HOME);
  if (process.platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'GemSideMCP');
  return '';
}

/** Paths and SID recorded by a bridge using `dataDir` (Windows). */
export function readSandboxAcl(dataDir) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dataDir, 'sandbox_acl.json'), 'utf8'));
    return { sid: String(m.sid || ''), items: Array.isArray(m.items) ? m.items : [] };
  } catch {
    return { sid: '', items: [] };
  }
}

/**
 * Remove every ACE this bridge added (uninstall / test cleanup). Windows only.
 * Afterwards run_cmd children can read the data directory again until the
 * bridge starts and re-applies the protections.
 */
export function removeSandboxAcl({ dataDir, env = process.env }) {
  if (process.platform !== 'win32') return { removed: [], failed: [], note: 'nothing to remove on this platform' };
  const { sid, items } = readSandboxAcl(dataDir);
  if (!sid || !items.length) return { removed: [], failed: [], note: 'no recorded protections' };
  let pin = {};
  try { pin = JSON.parse(fs.readFileSync(path.join(dataDir, 'sandbox_helper.json'), 'utf8')) || {}; } catch {}
  const helper = pin.file ? path.join(defaultSandboxHome(env), 'bin', path.basename(String(pin.file))) : '';
  if (!helper || !exists(helper)) throw new Error('sandbox helper not found; start the bridge once to rebuild it');
  if (pin.sha256 && sha256File(helper) !== pin.sha256) throw new Error('sandbox helper hash mismatch; refusing to run it');
  const paths = dedupe(items.map((i) => String(i.path || '')).filter(Boolean));
  const removed = [];
  const failed = [];
  for (let i = 0; i < paths.length; i += 40) {
    const chunk = paths.slice(i, i + 40);
    const r = spawnSync(helper, ['--unprotect', sid, ...chunk], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    for (const line of String(r.stdout || '').split(/\r?\n/)) {
      const [status, p, msg = ''] = line.split('\t');
      if (status === 'REMOVED' || status === 'NONE' || status === 'MISSING') removed.push(p);
      else if (status === 'FAIL') failed.push({ path: p, msg });
    }
  }
  if (!failed.length) { try { fs.rmSync(path.join(dataDir, 'sandbox_acl.json'), { force: true }); } catch {} }
  return { removed, failed };
}

export function createKeySandbox({
  dataDir,
  log = () => {},
  writeProtect = [],
  env = process.env,
  onChange = () => {},
}) {
  const state = {
    platform: process.platform,
    supported: false,
    ready: false,
    error: '',
    helper: '',
    helperSha: '',
    sid: '',
    elevated: false,
    dataReal: canonical(dataDir),
    source: path.join(HERE, 'win-sandbox', 'GscSandbox.cs'),
    protections: [],
    warnings: [],
    extensionIds: [],
    profile: '',
    lastRefresh: '',
  };
  const sandboxHome = defaultSandboxHome(env);
  const guardStop = env.MCP_SANDBOX_GUARD_ROOT ? path.resolve(env.MCP_SANDBOX_GUARD_ROOT) : '';
  const pinFile = path.join(dataDir, 'sandbox_helper.json');
  const extIdsFile = path.join(dataDir, 'extension_ids.json');
  const manifestFile = path.join(dataDir, 'sandbox_acl.json');
  const writeRoots = dedupe(writeProtect.filter(Boolean).map((p) => path.resolve(p)));

  try {
    const ids = JSON.parse(fs.readFileSync(extIdsFile, 'utf8'));
    if (Array.isArray(ids)) state.extensionIds = ids.filter((x) => EXT_ID_RE.test(x)).slice(0, MAX_EXT_IDS);
  } catch {}

  // ------------------------------------------------------------ the plan
  function buildPlan() {
    const items = [{ mode: 'all', path: state.dataReal, required: true }];
    if (process.platform === 'win32' && sandboxHome) items.push({ mode: 'write', path: sandboxHome, required: true });
    for (const p of writeRoots) items.push({ mode: 'write', path: p, required: false });
    const roots = browserUserDataDirs(env);
    for (const id of state.extensionIds) {
      const found = findExtensionPaths(id, roots);
      for (const d of found.storage) items.push({ mode: 'all', path: d, required: false, ext: id });
      for (const d of found.sources) items.push({ mode: 'write', path: d, required: false, ext: id });
    }
    const existing = items.filter((it) => exists(it.path));
    const guards = [];
    for (const it of existing) {
      for (const a of ancestorsToGuard(it.path, { stopAt: guardStop })) guards.push(a);
    }
    for (const g of dedupe(guards)) existing.push({ mode: 'guard', path: g, required: false });
    return existing;
  }

  function recordManifest(rows) {
    let prev = {};
    try { prev = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) || {}; } catch {}
    const map = new Map();
    for (const r of Array.isArray(prev.items) ? prev.items : []) map.set(r.mode + '|' + r.path, r);
    for (const r of rows) if (r.status !== 'FAIL') map.set(r.mode + '|' + r.path, { mode: r.mode, path: r.path });
    try {
      fs.writeFileSync(manifestFile, JSON.stringify({ sid: state.sid, items: [...map.values()] }, null, 1), { encoding: 'utf8', mode: 0o600 });
    } catch {}
  }

  function summarize(plan, rows) {
    const byKey = new Map(rows.map((r) => [r.mode + '|' + r.path.toLowerCase(), r]));
    const protections = plan.map((it) => {
      const r = byKey.get(it.mode + '|' + it.path.toLowerCase());
      return { mode: it.mode, path: it.path, status: r ? r.status : 'FAIL', msg: r ? r.msg : 'no result', required: !!it.required };
    });
    state.protections = protections;
    state.warnings = protections.filter((p) => p.status === 'FAIL').map((p) => p.mode + ' ' + p.path + ': ' + p.msg);
    state.lastRefresh = new Date().toISOString();
    return protections;
  }

  // ------------------------------------------------------------- Windows
  function helperArgsChunks(plan) {
    const specs = plan.map((it) => it.mode + '=' + it.path);
    const chunks = [];
    let cur = [];
    let len = 0;
    for (const s of specs) {
      if (cur.length && len + s.length > 24000) { chunks.push(cur); cur = []; len = 0; }
      cur.push(s);
      len += s.length + 3;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  }

  function applySync(plan) {
    const rows = [];
    for (const chunk of helperArgsChunks(plan)) {
      const r = spawnSync(state.helper, ['--apply', state.sid, ...chunk], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
      rows.push(...parseApplyOutput(r.stdout));
      if (r.error) log('apply error:', String(r.error.message || r.error));
    }
    return rows;
  }

  function applyAsync(plan) {
    return helperArgsChunks(plan).reduce((prev, chunk) => prev.then((rows) => new Promise((resolve) => {
      let out = '';
      const c = spawn(state.helper, ['--apply', state.sid, ...chunk], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
      c.stdout.on('data', (d) => { out += d; });
      c.on('error', () => resolve(rows));
      c.on('exit', () => resolve(rows.concat(parseApplyOutput(out))));
    })), Promise.resolve([]));
  }

  function verifyHelper() {
    try {
      if (state.helperSha && sha256File(state.helper) === state.helperSha) return true;
    } catch {}
    return false;
  }

  function prepareHelper() {
    const binDir = path.join(sandboxHome, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const srcSha = sha256File(state.source);
    let pin = {};
    try { pin = JSON.parse(fs.readFileSync(pinFile, 'utf8')) || {}; } catch {}
    const pinnedPath = pin.file ? path.join(binDir, path.basename(String(pin.file))) : '';
    if (pinnedPath && pin.src === srcSha && pin.sha256 && exists(pinnedPath)) {
      let cur = '';
      try { cur = sha256File(pinnedPath); } catch {}
      if (cur === pin.sha256) {
        state.helper = pinnedPath;
        state.helperSha = cur;
        return;
      }
      log('pinned helper hash mismatch; recompiling', pinnedPath);
    }
    const csc = findCsc();
    if (!csc) throw new Error('csc.exe not found (.NET Framework 4.x is required)');
    const name = 'gsc-sandbox-' + srcSha.slice(0, 8) + '-' + randomBytes(3).toString('hex') + '.exe';
    const out = path.join(binDir, name);
    const r = spawnSync(csc, ['/nologo', '/out:' + out, state.source], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (r.status !== 0 || !exists(out)) {
      throw new Error('helper compile failed: ' + String(r.stderr || r.stdout || r.error || '').slice(0, 400));
    }
    const sha = sha256File(out);
    fs.writeFileSync(pinFile, JSON.stringify({ file: name, sha256: sha, src: srcSha, at: new Date().toISOString() }), { encoding: 'utf8', mode: 0o600 });
    if (pinnedPath && pinnedPath !== out) { try { fs.rmSync(pinnedPath, { force: true }); } catch {} }
    state.helper = out;
    state.helperSha = sha;
    log('helper compiled ->', out);
  }

  function readElevation() {
    try {
      const r = spawnSync(state.helper, ['--info'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
      const m = String(r.stdout || '').match(/elevated=(\d)\s+integrity=(-?\d+)\s+admin=(\d)/);
      if (m) state.elevated = m[1] === '1' || m[3] === '1' || Number(m[2]) > 0x2000;
    } catch {}
  }

  function evaluateReady(protections) {
    const required = protections.filter((p) => p.required);
    const bad = required.filter((p) => p.status === 'FAIL');
    if (bad.length) {
      state.ready = false;
      state.error = 'protect failed: ' + bad.map((p) => p.mode + ' ' + p.path + ' (' + p.msg + ')').join('; ');
      return;
    }
    if (process.platform === 'win32' && !verifyHelper()) {
      state.ready = false;
      state.error = 'sandbox helper changed while it was being protected; restart the bridge';
      return;
    }
    state.ready = true;
    state.error = '';
  }

  // --------------------------------------------------------------- macOS
  function buildSeatbeltProfile(plan) {
    const lines = ['(version 1)', '(allow default)'];
    for (const it of plan) {
      const q = sbplQuote(canonical(it.path));
      if (it.mode === 'all') {
        lines.push('(deny file-read* (subpath ' + q + '))');
        lines.push('(deny file-read-metadata (subpath ' + q + '))');
        lines.push('(deny file-write* (subpath ' + q + '))');
      } else if (it.mode === 'write') {
        lines.push('(deny file-write* (subpath ' + q + '))');
      } else if (it.mode === 'guard') {
        // literal: the directory entry itself (rename/unlink/chmod), not its children
        lines.push('(deny file-write* (literal ' + q + '))');
      }
    }
    return lines.join('\n');
  }

  // ---------------------------------------------------------------- init
  if (process.platform === 'win32') {
    state.supported = true;
    state.sid = capabilitySidFor(dataDir);
    try {
      prepareHelper();
      readElevation();
      const plan = buildPlan();
      const rows = applySync(plan);
      recordManifest(rows);
      evaluateReady(summarize(plan, rows));
      if (state.ready) {
        log('Windows restricted-token sandbox ready; capability SID', state.sid, state.elevated ? '(bridge is elevated; child is de-elevated)' : '');
      } else {
        log('Windows key sandbox unavailable (run_cmd will be refused):', state.error);
      }
      for (const w of state.warnings) log('warning:', w);
    } catch (e) {
      state.error = String(e && e.message || e);
      state.ready = false;
      log('Windows key sandbox unavailable (run_cmd will be refused):', state.error);
    }
  } else if (process.platform === 'darwin') {
    state.supported = true;
    try {
      if (!fs.existsSync('/usr/bin/sandbox-exec')) throw new Error('/usr/bin/sandbox-exec not found');
      const plan = buildPlan();
      state.profile = buildSeatbeltProfile(plan);
      summarize(plan, plan.map((it) => ({ status: 'OK', mode: it.mode, path: it.path, msg: '' })));
      state.ready = true;
      log('macOS Seatbelt key sandbox ready');
    } catch (e) {
      state.error = String(e && e.message || e);
      state.ready = false;
      log('macOS key sandbox unavailable (run_cmd will be refused):', state.error);
    }
  } else {
    state.supported = false;
    state.ready = false;
    log('key sandbox is only implemented on Windows and macOS; run_cmd on this platform is not key-isolated');
  }

  // ------------------------------------------------------------- runtime
  let refreshing = null;
  function refresh() {
    if (refreshing) return refreshing;
    if (process.platform === 'darwin' && state.supported) {
      const plan = buildPlan();
      state.profile = buildSeatbeltProfile(plan);
      summarize(plan, plan.map((it) => ({ status: 'OK', mode: it.mode, path: it.path, msg: '' })));
      try { onChange(publicState()); } catch {}
      return Promise.resolve(publicState());
    }
    if (process.platform !== 'win32' || !state.helper) return Promise.resolve(publicState());
    if (!verifyHelper()) {
      state.ready = false;
      state.error = 'sandbox helper hash mismatch; run_cmd is refused until the bridge restarts';
      try { onChange(publicState()); } catch {}
      return Promise.resolve(publicState());
    }
    const plan = buildPlan();
    refreshing = applyAsync(plan).then((rows) => {
      recordManifest(rows);
      evaluateReady(summarize(plan, rows));
      for (const w of state.warnings) log('warning:', w);
      try { onChange(publicState()); } catch {}
      return publicState();
    }).finally(() => { refreshing = null; });
    return refreshing;
  }

  const timer = setInterval(() => { refresh().catch(() => {}); }, REFRESH_MS);
  timer.unref?.();

  function noteExtensionOrigin(origin) {
    const m = String(origin || '').match(/^chrome-extension:\/\/([a-p]{32})\/?$/);
    if (!m) return false;
    const id = m[1];
    if (state.extensionIds.includes(id)) return false;
    if (state.extensionIds.length >= MAX_EXT_IDS) return false;
    state.extensionIds.push(id);
    try { fs.writeFileSync(extIdsFile, JSON.stringify(state.extensionIds), { encoding: 'utf8', mode: 0o600 }); } catch {}
    log('extension origin noted', id, '- protecting its browser storage');
    refresh().catch(() => {});
    return true;
  }

  function wrap(bin, args, cwd) {
    if (process.platform === 'win32') {
      if (!state.ready) return { ok: false, error: state.error || 'Windows key sandbox is not available' };
      if (!verifyHelper()) {
        state.ready = false;
        state.error = 'sandbox helper hash mismatch (file was replaced); run_cmd is refused until the bridge restarts';
        log(state.error);
        return { ok: false, error: state.error };
      }
      return { ok: true, bin: state.helper, args: [state.sid, cwd, bin, ...args] };
    }
    if (process.platform === 'darwin') {
      if (!state.ready) return { ok: false, error: state.error || 'macOS key sandbox is not available' };
      return { ok: true, bin: '/usr/bin/sandbox-exec', args: ['-p', state.profile, bin, ...args] };
    }
    return { ok: true, bin, args, unconfined: true };
  }

  /** Extra environment for sandboxed children. */
  function childEnvExtras(baseEnv = process.env) {
    if (process.platform !== 'win32' || !state.elevated) return {};
    // The bridge runs elevated, so its files are usually owned by
    // Administrators; the de-elevated child would trip git's
    // safe.directory ownership check that the old elevated child passed.
    const n = Math.max(0, Number(baseEnv.GIT_CONFIG_COUNT) || 0);
    return {
      GIT_CONFIG_COUNT: String(n + 1),
      ['GIT_CONFIG_KEY_' + n]: 'safe.directory',
      ['GIT_CONFIG_VALUE_' + n]: '*',
    };
  }

  /** True when a model file tool must not write here (bridge code, helper, extension). */
  function isWriteProtected(absPath) {
    const real = (() => {
      try { return fs.realpathSync.native(absPath); } catch {}
      let cur = path.resolve(absPath);
      const parts = [];
      while (true) {
        const parent = path.dirname(cur);
        if (parent === cur) return path.resolve(absPath);
        parts.unshift(path.basename(cur));
        cur = parent;
        try { return path.join(fs.realpathSync.native(cur), ...parts); } catch {}
      }
    })();
    for (const p of state.protections) {
      if (p.mode !== 'write' && p.mode !== 'all') continue;
      if (under(real, canonical(p.path))) return true;
    }
    for (const p of writeRoots) if (under(real, canonical(p))) return true;
    if (sandboxHome && under(real, canonical(sandboxHome))) return true;
    return false;
  }

  function publicState() {
    return {
      platform: state.platform,
      supported: state.supported,
      ready: state.ready,
      error: state.error,
      elevated: state.elevated,
      capabilitySid: state.sid,
      helper: state.helper,
      helperSha256: state.helperSha ? state.helperSha.slice(0, 16) : '',
      extensionIds: state.extensionIds.slice(),
      lastRefresh: state.lastRefresh,
      protections: state.protections.map((p) => ({ mode: p.mode, path: p.path, status: p.status, msg: p.msg })),
      warnings: state.warnings.slice(),
    };
  }

  function dispose() { clearInterval(timer); }

  return {
    get supported() { return state.supported; },
    get ready() { return state.ready; },
    get error() { return state.error; },
    get capabilitySid() { return state.sid; },
    get elevated() { return state.elevated; },
    dataReal: state.dataReal,
    wrap,
    childEnvExtras,
    isWriteProtected,
    noteExtensionOrigin,
    refresh,
    state: publicState,
    dispose,
  };
}
