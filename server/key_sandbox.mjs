// OS-level key-read isolation for run_cmd.
// Windows: restricted-token helper (see win-sandbox/GscSandbox.cs) + Deny ACE
//          on the bridge data directory for a per-install capability SID.
// macOS:   Seatbelt (sandbox-exec) profile that denies read/write of data dir.
// Other platforms: not enforced (documented as unsupported for key isolation).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function sbplQuote(value) {
  return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

function canonical(p) {
  try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

export function capabilitySidFor(dataDir) {
  const h = createHash('sha256').update(canonical(dataDir)).digest();
  return 'S-1-4-' + h.readUInt32BE(0) + '-' + h.readUInt32BE(4);
}

function findCsc() {
  const win = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(win, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(win, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  return candidates.find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || '';
}

export function createKeySandbox({ dataDir, log = () => {} }) {
  const state = {
    platform: process.platform,
    supported: false,
    ready: false,
    error: '',
    helper: '',
    sid: '',
    dataReal: canonical(dataDir),
    source: path.join(HERE, 'win-sandbox', 'GscSandbox.cs'),
  };

  if (process.platform === 'win32') {
    state.supported = true;
    state.sid = capabilitySidFor(dataDir);
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    const binDir = path.join(base, 'GemSideMCP', 'bin');
    const helper = path.join(binDir, 'gsc-sandbox.exe');
    state.helper = helper;
    try {
      fs.mkdirSync(binDir, { recursive: true });
      const needBuild = (() => {
        try {
          const hs = fs.statSync(helper);
          const ss = fs.statSync(state.source);
          return hs.size < 1024 || hs.mtimeMs < ss.mtimeMs;
        } catch { return true; }
      })();
      if (needBuild) {
        const csc = findCsc();
        if (!csc) throw new Error('csc.exe not found (.NET Framework 4.x is required)');
        const r = spawnSync(csc, ['/nologo', '/out:' + helper, state.source], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
        if (r.status !== 0 || !fs.existsSync(helper)) {
          throw new Error('helper compile failed: ' + String(r.stderr || r.stdout || r.error || '').slice(0, 400));
        }
        log('helper compiled ->', helper);
      }
      const p = spawnSync(helper, ['--protect', state.dataReal, state.sid], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      if (p.status !== 0) throw new Error('protect data directory failed: ' + String(p.stderr || p.stdout || '').trim());
      state.ready = true;
      log('Windows restricted-token sandbox ready; capability SID', state.sid);
    } catch (e) {
      state.error = String(e && e.message || e);
      state.ready = false;
      log('Windows key sandbox unavailable (run_cmd will be refused):', state.error);
    }
  } else if (process.platform === 'darwin') {
    state.supported = true;
    const se = '/usr/bin/sandbox-exec';
    try {
      if (!fs.existsSync(se)) throw new Error('/usr/bin/sandbox-exec not found');
      state.profile = [
        '(version 1)',
        '(allow default)',
        '(deny file-read* (subpath ' + sbplQuote(state.dataReal) + '))',
        '(deny file-read-metadata (subpath ' + sbplQuote(state.dataReal) + '))',
        '(deny file-write* (subpath ' + sbplQuote(state.dataReal) + '))',
      ].join('\n');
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

  function wrap(bin, args, cwd) {
    if (process.platform === 'win32') {
      if (!state.ready) return { ok: false, error: state.error || 'Windows key sandbox is not available' };
      return { ok: true, bin: state.helper, args: [state.sid, cwd, bin, ...args] };
    }
    if (process.platform === 'darwin') {
      if (!state.ready) return { ok: false, error: state.error || 'macOS key sandbox is not available' };
      return { ok: true, bin: '/usr/bin/sandbox-exec', args: ['-p', state.profile, bin, ...args] };
    }
    return { ok: true, bin, args, unconfined: true };
  }

  return {
    get supported() { return state.supported; },
    get ready() { return state.ready; },
    get error() { return state.error; },
    get capabilitySid() { return state.sid; },
    dataReal: state.dataReal,
    wrap,
  };
}
