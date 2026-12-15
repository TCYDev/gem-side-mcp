// Browser-lifecycle-managed Tailscale Funnel supervisor.
// The bridge starts a FOREGROUND `tailscale funnel <port>` child only while
// (a) the user enabled auto-tunnel, (b) the extension reports the side panel
// has been opened in this browser session, and (c) heartbeats keep arriving
// while that browser instance is alive.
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
      running: !!child,
      error: error || '',
      port,
      updatedAt: new Date(now()).toISOString(),
    };
  }

  function notify() {
    try { pushEvent('tunnel', state()); } catch {}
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

  function startIfNeeded() {
    if (disposed || !enabled || !active || !heartbeatFresh()) return;
    if (child) return;
    if (now() - lastStartAttempt < 30000) return;
    lastStartAttempt = now();
    error = '';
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
          error = 'tailscale 已退出（' + (signal || (code ?? 'unknown')) + '）' + (tail ? '：' + tail : '');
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
      if (child) {
        killChild();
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
        killChild();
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
      if (child) killChild();
    }
    active = payload.active === true;
    lastHeartbeatAt = now();
    if (!enabled || !active) {
      if (child) killChild();
      error = '';
    }
    startIfNeeded();
    notify();
    return state();
  }

  function stop() {
    active = false;
    lastHeartbeatAt = 0;
    killChild();
    notify();
  }

  function dispose() {
    disposed = true;
    clearInterval(timer);
    killChild();
  }

  const timer = setInterval(tick, Math.max(200, tickMs));
  timer.unref?.();
  process.once('exit', () => { try { killChild(); } catch {} });

  return { state, config, heartbeat, tick, stop, dispose };
}
