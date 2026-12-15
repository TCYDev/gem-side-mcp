// Browser-lifecycle-managed Tailscale Funnel supervisor.
// The bridge starts a FOREGROUND `tailscale funnel <port>` child only while
// (a) the user enabled auto-tunnel, (b) the extension reports the side panel
// has been opened in this browser session, and (c) heartbeats keep arriving
// while that browser instance is alive.
//
// If Tailscale already has a Funnel for this exact port (for example from a
// previous manual `tailscale funnel --bg`), the manager ADOPTS that config and
// resets it when the browser closes. Other Funnel targets are never clobbered.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

export function createTunnelManager({
  dataDir,
  port,
  bin = process.env.MCP_TAILSCALE_BIN || 'tailscale',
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

  function resetFunnel() {
    try {
      execFn(bin, ['funnel', 'reset'], { windowsHide: true, stdio: 'ignore', timeout: 5000 });
    } catch {}
  }

  function killChild({ sync = true } = {}) {
    const c = child;
    child = null;
    if (!c || !c.pid) return;
    try {
      if (process.platform === 'win32') {
        const args = ['/PID', String(c.pid), '/T', '/F'];
        if (sync) {
          spawnSync('taskkill', args, { windowsHide: true, stdio: 'ignore' });
        } else {
          const k = spawn('taskkill', args, { windowsHide: true, stdio: 'ignore' });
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
    if (had) resetFunnel();
    return had;
  }

  /** Probe the current Tailscale Funnel/Serve config. Read-only. */
  function probeFunnel() {
    try {
      const r = execFn(bin, ['funnel', 'status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      if (!r || r.status !== 0 || !r.stdout) return { state: 'unknown' };
      let j;
      try { j = JSON.parse(String(r.stdout)); } catch { return { state: 'unknown' }; }
      const web = j.Web || {};
      const allow = j.AllowFunnel && Object.values(j.AllowFunnel).some(Boolean);
      let sawProxy = false;
      let allOurs = true;
      for (const conf of Object.values(web)) {
        const handlers = conf?.Handlers || {};
        for (const h of Object.values(handlers)) {
          const proxy = String(h?.Proxy || '').trim();
          if (!proxy) continue;
          sawProxy = true;
          if (!targetsOurPort(proxy)) allOurs = false;
        }
      }
      if (!sawProxy) return { state: 'none' };
      if (allOurs && allow) return { state: 'ours' };
      return { state: 'other' };
    } catch {
      return { state: 'unknown' };
    }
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
    const probe = probeFunnel();
    if (probe.state === 'ours') {
      adopted = true;
      error = '';
      notify();
      return;
    }
    if (probe.state === 'other') {
      error = '现有 Tailscale Funnel/Serve 指向其他目标；请先运行 tailscale funnel reset，再启用自动隧道。';
      notify();
      return;
    }
    try {
      const c = spawnFn(bin, ['funnel', String(port)], {
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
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
        if (!disposed) {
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
