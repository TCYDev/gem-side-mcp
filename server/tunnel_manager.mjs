// Browser-lifecycle-managed Tailscale Funnel supervisor.
// The bridge starts a FOREGROUND `tailscale funnel <port>` child only while
// (a) the user enabled auto-tunnel, (b) the extension reports the side panel
// has been opened in this browser session, and (c) heartbeats keep arriving
// while that browser instance is alive.
//
// If Tailscale already has a background Funnel for this exact port (for example
// from a previous manual `tailscale funnel --bg`), the manager ADOPTS it and
// removes that entry (`tailscale funnel --https=<p> [--set-path=<m>] off`) when
// the browser closes. It never runs `tailscale funnel reset`, which would clear
// every Serve/Funnel entry on the machine; any other entry on the HTTPS port it
// needs (file/text handlers, proxies to other ports, TCP forwards, other
// foreground sessions) makes it refuse to start instead.
const FUNNEL_HTTPS_PORT = 443;
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { findTailscale, systemBin, trustedEnv } from './trusted_bin.mjs';

export function createTunnelManager({
  dataDir,
  port,
  bin = findTailscale(),
  graceMs = 150000,
  tickMs = 10000,
  spawnFn = spawn,
  execFn = spawnSync,
  pushEvent = () => {},
  now = () => Date.now(),
}) {
  const cfgFile = path.join(dataDir, 'tunnel_auto.json');
  let enabled = false;
  try {
    const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    if (typeof j.enabled === 'boolean') enabled = j.enabled;
  } catch {}

  let sessionId = '';
  let active = false;
  let lastHeartbeatAt = 0;
  let lastStartAttempt = 0;
  let child = null;
  let adopted = false;
  let error = '';
  let disposed = false;

  function saveCfg() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(cfgFile, JSON.stringify({ enabled }), { encoding: 'utf8', mode: 0o600 });
    } catch {}
  }

  function heartbeatFresh() {
    return lastHeartbeatAt > 0 && now() - lastHeartbeatAt <= graceMs;
  }

  function state() {
    return {
      enabled,
      active: !!(enabled && active && heartbeatFresh()),
      running: !!(child || adopted),
      managed: adopted ? 'adopted' : (child ? 'foreground' : ''),
      error: error || '',
      port,
      updatedAt: new Date(now()).toISOString(),
    };
  }

  function notify() {
    try { pushEvent('tunnel', state()); } catch {}
  }

  function readServeConfig() {
    try {
      const r = execFn(bin, ['funnel', 'status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (!r || r.status !== 0 || !r.stdout) return null;
      return JSON.parse(String(r.stdout));
    } catch {
      return null;
    }
  }

  /**
   * Split a ServeConfig into our background entries (web proxies to our port)
   * and everything else. TCP entries that only carry HTTPS for a web handler
   * are not counted; TCP forwards / TLS-terminated forwards are.
   */
  function classify(j) {
    const ours = [];
    let oursForeground = false;
    let othersOnPort = false;
    let othersElsewhere = false;
    const visit = (cfg, foreground) => {
      const web = (cfg && cfg.Web) || {};
      const allowFunnel = (cfg && cfg.AllowFunnel) || {};
      for (const [hostPort, conf] of Object.entries(web)) {
        const hp = String(hostPort);
        const httpsPort = Number(hp.slice(hp.lastIndexOf(':') + 1)) || FUNNEL_HTTPS_PORT;
        for (const [mount, h] of Object.entries((conf && conf.Handlers) || {})) {
          const proxy = String((h && h.Proxy) || '').trim();
          if (proxy && targetsOurPort(proxy)) {
            if (foreground) oursForeground = true;
            else ours.push({ hostPort: hp, httpsPort, mount: String(mount || '/'), funnel: !!allowFunnel[hp] });
            continue;
          }
          if (httpsPort === FUNNEL_HTTPS_PORT) othersOnPort = true;
          else othersElsewhere = true;
        }
      }
      for (const [p, h] of Object.entries((cfg && cfg.TCP) || {})) {
        if (!h || !(h.TCPForward || h.TerminateTLS)) continue;
        if (Number(p) === FUNNEL_HTTPS_PORT) othersOnPort = true;
        else othersElsewhere = true;
      }
    };
    visit(j, false);
    for (const fg of Object.values((j && j.Foreground) || {})) visit(fg, true);
    return { ours, oursForeground, othersOnPort, othersElsewhere };
  }

  /** Remove only background entries that proxy to our port. */
  function removeOurEntries() {
    const j = readServeConfig();
    if (!j) return 0;
    let removed = 0;
    for (const o of classify(j).ours) {
      const args = ['funnel', '--https=' + o.httpsPort];
      if (o.mount && o.mount !== '/') args.push('--set-path=' + o.mount);
      args.push('off');
      try {
        const r = execFn(bin, args, { windowsHide: true, stdio: 'ignore', timeout: 5000 });
        if (r && r.status === 0) removed++;
      } catch {}
    }
    return removed;
  }

  function killChild({ sync = true } = {}) {
    const c = child;
    child = null;
    if (!c) return;
    // Remember that this exit is an intentional stop; the exit handler must not
    // surface the taskkill/SIGTERM exit code as a tunnel error.
    try { c.__gscIntentionalStop = true; } catch {}
    if (!c.pid) return;
    try {
      if (process.platform === 'win32') {
        const args = ['/PID', String(c.pid), '/T', '/F'];
        if (sync) {
          spawnSync(systemBin('taskkill'), args, { windowsHide: true, stdio: 'ignore' });
        } else {
          const k = spawn(systemBin('taskkill'), args, { windowsHide: true, stdio: 'ignore' });
          k.on?.('error', () => {});
        }
      } else {
        try { process.kill(-c.pid, 'SIGTERM'); } catch {
          try { c.kill('SIGTERM'); } catch {}
        }
      }
    } catch {}
  }

  function stopManaged() {
    const had = !!(child || adopted);
    killChild();
    adopted = false;
    if (had) {
      // An intentional stop is not an error.
      error = '';
      // A foreground child's config disappears with the child; an adopted --bg
      // entry for our port is removed entry by entry. Nothing else is touched.
      removeOurEntries();
    }
    return had;
  }

  /** Probe the current Tailscale Funnel/Serve config. Read-only. */
  function probeFunnel() {
    const j = readServeConfig();
    if (!j) return { state: 'unknown' };
    const c = classify(j);
    if (c.othersOnPort) return { state: 'other', ...c };
    if (c.oursForeground) return { state: 'external', ...c };
    if (c.ours.length) {
      if (c.ours.every((o) => o.funnel)) return { state: 'ours', ...c };
      return { state: 'private', ...c };
    }
    return { state: 'none', ...c };
  }

  function targetsOurPort(proxy) {
    if (!/127\.0\.0\.1|localhost/i.test(proxy)) return false;
    const m = String(proxy).match(/:(\d+)(?:\/|$)/);
    return !!m && Number(m[1]) === Number(port);
  }

  function startIfNeeded() {
    if (disposed || !enabled || !active || !heartbeatFresh()) return;
    if (child || adopted) return;
    if (now() - lastStartAttempt < 30000) return;
    lastStartAttempt = now();
    error = '';
    if (!bin) {
      error = '未在标准安装位置找到 Tailscale（不会从 PATH 里找，避免被同名程序冒充）；可用环境变量 MCP_TAILSCALE_BIN 指定完整路径。';
      notify();
      return;
    }
    const probe = probeFunnel();
    if (probe.state === 'ours') {
      adopted = true;
      error = '';
      notify();
      return;
    }
    if (probe.state === 'other') {
      error = 'Tailscale 的 443 端口上已有其他 Serve/Funnel 条目（文件、文本、TCP 转发或指向其他端口）；为避免改动它们，自动隧道不会启动。用 tailscale funnel status 查看并手动处理后再试。';
      notify();
      return;
    }
    if (probe.state === 'external') {
      error = '已有另一个前台 tailscale funnel 指向本端口；自动隧道不接管它。请先结束那个进程。';
      notify();
      return;
    }
    if (probe.state === 'private') {
      error = '已有指向本端口的 Tailscale Serve，但没有开启 Funnel（只在 tailnet 内可见）；自动隧道不改动它。';
      notify();
      return;
    }
    try {
      const c = spawnFn(bin, ['funnel', String(port)], {
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: trustedEnv(),
      });
      child = c;
      let errBuf = '';
      c.stdout?.on('data', () => {});
      c.stderr?.on('data', (d) => { errBuf = (errBuf + String(d)).slice(-800); });
      c.once('error', (e) => {
        if (child === c) child = null;
        if (!disposed) {
          error = 'tailscale 启动失败：' + String(e?.message || e);
          notify();
        }
      });
      c.once('exit', (code, signal) => {
        if (child === c) child = null;
        if (!disposed && !c.__gscIntentionalStop) {
          const tail = errBuf.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
          if (/listener already exists/i.test(tail)) {
            error = 'Tailscale Funnel 端口已被现有配置占用；下一次探测会自动接管同一端口的 Funnel。';
          } else {
            error = 'tailscale 已退出（' + (signal || (code ?? 'unknown')) + '）' + (tail ? '：' + tail : '');
          }
          notify();
        }
      });
      notify();
    } catch (e) {
      error = 'tailscale 启动失败：' + String(e?.message || e);
      notify();
    }
  }

  function tick() {
    if (disposed) return;
    if (!enabled || !heartbeatFresh() || !active) {
      if (child || adopted) {
        stopManaged();
        notify();
      }
      return;
    }
    startIfNeeded();
  }

  function config(patch = {}) {
    if (patch.enabled !== undefined) {
      enabled = !!patch.enabled;
      saveCfg();
      if (!enabled) {
        active = false;
        lastHeartbeatAt = 0;
        stopManaged();
        error = '';
      }
      notify();
    }
    return state();
  }

  function heartbeat(payload = {}) {
    const sid = String(payload.sessionId || '').slice(0, 120);
    if (sid && sessionId !== sid) {
      sessionId = sid;
      // A new browser session must explicitly activate (open the side panel)
      // before the tunnel can start; do not inherit the previous session.
      active = false;
      if (child || adopted) stopManaged();
    }
    active = payload.active === true;
    lastHeartbeatAt = now();
    if (!enabled || !active) {
      if (child || adopted) stopManaged();
      error = '';
    }
    startIfNeeded();
    notify();
    return state();
  }

  function stop() {
    active = false;
    lastHeartbeatAt = 0;
    stopManaged();
    notify();
  }

  function dispose() {
    disposed = true;
    clearInterval(timer);
    stopManaged();
  }

  const timer = setInterval(tick, Math.max(200, tickMs));
  timer.unref?.();
  process.once('exit', () => { try { stopManaged(); } catch {} });

  return { state, config, heartbeat, tick, stop, dispose };
}
