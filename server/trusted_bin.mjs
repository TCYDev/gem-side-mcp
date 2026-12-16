// Programs the bridge itself runs OUTSIDE the command sandbox (taskkill,
// PowerShell for desktop screenshots, the file opener, tailscale) are started
// by absolute path with a cleaned environment.
//
// A bare name would be looked up in PATH, and PATH regularly contains
// directories that sandboxed commands can write: folders whose installer gave
// Users write access, %LOCALAPPDATA%\Microsoft\WindowsApps, Homebrew prefixes,
// or a listed folder that does not exist yet and can be created. A same-named
// program planted there would run with the bridge's own rights. Likewise,
// per-user hooks such as PowerShell modules under Documents, NODE_OPTIONS or
// .NET profiler variables would load code into those programs.
import fs from 'node:fs';
import path from 'node:path';

export function systemBin(name, { env = process.env, platform = process.platform } = {}) {
  if (platform === 'win32') {
    const root = env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:\\Windows';
    const sys32 = path.win32.join(root, 'System32');
    return {
      taskkill: path.win32.join(sys32, 'taskkill.exe'),
      powershell: path.win32.join(sys32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      cmd: path.win32.join(sys32, 'cmd.exe'),
      explorer: path.win32.join(root, 'explorer.exe'),
      psmodules: path.win32.join(sys32, 'WindowsPowerShell', 'v1.0', 'Modules'),
    }[name];
  }
  if (platform === 'darwin') return { open: '/usr/bin/open' }[name];
  return { 'xdg-open': '/usr/bin/xdg-open' }[name];
}

const HOOK_VARS = /^(NODE_OPTIONS|PYTHON\w*|COR_\w+|CORECLR_\w+|COMPLUS_\w+|DOTNET_\w+|PSModulePath|DYLD_\w+|LD_PRELOAD|LD_LIBRARY_PATH)$/i;

/** Environment for programs started outside the sandbox: no per-user code-loading hooks. */
export function trustedEnv(base = process.env, { platform = process.platform } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (HOOK_VARS.test(k)) continue;
    env[k] = v;
  }
  // Windows PowerShell 5.1 keeps a PSModulePath given in the environment and does
  // not add the per-user Documents module folder back.
  if (platform === 'win32') env.PSModulePath = systemBin('psmodules', { env: base, platform });
  return env;
}

/**
 * Tailscale CLI from its standard install location only (never a PATH lookup).
 * MCP_TAILSCALE_BIN overrides. Returns '' when none is found.
 */
export function findTailscale({ env = process.env, platform = process.platform, exists = fs.existsSync } = {}) {
  if (env.MCP_TAILSCALE_BIN) return env.MCP_TAILSCALE_BIN;
  const candidates = [];
  if (platform === 'win32') {
    for (const k of ['ProgramFiles', 'ProgramW6432']) {
      if (env[k]) candidates.push(path.win32.join(env[k], 'Tailscale', 'tailscale.exe'));
    }
    candidates.push('C:\\Program Files\\Tailscale\\tailscale.exe');
  } else if (platform === 'darwin') {
    candidates.push('/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale');
  } else {
    candidates.push('/usr/bin/tailscale', '/usr/sbin/tailscale', '/usr/local/bin/tailscale');
  }
  return candidates.find((p) => { try { return exists(p); } catch { return false; } }) || '';
}
