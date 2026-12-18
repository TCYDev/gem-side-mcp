// Tailscale Funnel supervisor with three explicit modes:
//   off   - no managed Funnel
//   keep  - keep the managed Funnel running while the bridge is alive
//   auto  - manage the Funnel for the browser/side-panel session only
//
// Auto mode starts a FOREGROUND `tailscale funnel <port>` child after the
// extension reports that the side panel has been opened in this browser session
// and keeps it alive while heartbeats arrive. Keep mode starts without any
// browser heartbeat. Off mode stops the child.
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
import https from 'node:https';
import { spawn, spawnSync } from 'node:child_process';
import { findTailscale, systemBin, trustedEnv } from './trusted_bin.mjs';

const PUBLIC_DOH_PROVIDERS = [
  { name: 'AliDNS', url: 'https://dns.alidns.com/resolve', headers: {} },
  { name: 'Cloudflare', url: 'https://cloudflare-dns.com/dns-query', headers: { accept: 'application/dns-json' } },
  { name: 'Google', url: 'https://dns.google/resolve', headers: {} },
];

function isPublicIp(ip) {
  const s = String(ip || '').trim();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) {
    const [a, b] = s.split('.').map(Number);
    if ([a, b].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (s.includes(':')) {
    const low = s.toLowerCase();
    return !(
      low === '::' || low === '::1' || low.startsWith('fe80:') ||
      low.startsWith('ff') || low.startsWith('fc') || low.startsWith('fd')
    );
  }
  return false;
}

async function readDoh(provider, host, type, timeoutMs) {
  const url = new URL(provider.url);
  url.searchParams.set('name', host);
  url.searchParams.set('type', type);
  const res = await fetch(url, {
    headers: { 'User-Agent': 'GemSideMCP-tunnel-health/1.0', ...(provider.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function resolvePublicHost(host, type, timeoutMs) {
  let answered = false;
  let lastError = '';
  for (const provider of PUBLIC_DOH_PROVIDERS) {
    try {
      const json = await readDoh(provider, host, type, timeoutMs);
      const status = Number(json && json.Status);
      if (status === 0) {
        answered = true;
        const wantType = type === 'A' ? 1 : 28;
        const ips = (Array.isArray(json.Answer) ? json.Answer : [])
          .filter((a) => Number(a && a.type) === wantType)
          .map((a) => String((a && a.data) || '').trim())
          .filter(isPublicIp);
        if (ips.length) return [...new Set(ips)];
      } else if (status === 3) {
        answered = true;
      } else {
        lastError = `${provider.name}: DNS status ${json && json.Status}`;
      }
    } catch (e) {
      lastError = `${provider.name}: ${String((e && e.message) || e)}`;
    }
  }
  if (answered) return [];
  throw new Error(lastError || 'public DNS lookup failed');
}

function publicRequest(publicUrl, address, pathname, { timeoutMs, method = 'GET', headers = {}, body = '' } = {}) {
  const url = new URL(publicUrl);
  const host = url.hostname;
  const family = address.includes(':') ? 6 : 4;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value);
    };
    const req = https.request({
      protocol: 'https:',
      hostname: host,
      port: url.port || 443,
      path: pathname,
      method,
      servername: host,
      family,
      headers: {
        Host: url.host,
        'User-Agent': 'GemSideMCP-tunnel-health/1.0',
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        ...headers,
      },
      lookup: (_hostname, opts, cb) => {
        if (opts && opts.all) cb(null, [{ address, family }]);
        else cb(null, address, family);
      },
      timeout: timeoutMs,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        if (data.length < 32768) data += chunk;
      });
      res.on('end', () => done(null, { statusCode: res.statusCode, headers: res.headers, body: data }));
      res.on('error', done);
    });
    req.on('timeout', () => {
      try { req.destroy(new Error('request timed out')); } catch {}
    });
    req.on('error', (e) => done(e));
    if (body) req.write(body);
    req.end();
  });
}

async function assertPublicMcpReady(publicUrl, address, timeoutMs) {
  const health = await publicRequest(publicUrl, address, '/health', { timeoutMs });
  if (health.statusCode !== 200) throw new Error(`public /health returned HTTP ${health.statusCode}`);
  let healthJson;
  try {
    healthJson = JSON.parse(health.body);
  } catch {
    throw new Error('public /health returned non-JSON');
  }
  if (!healthJson || healthJson.ok !== true) throw new Error('public /health did not return ok:true');

  const mcp = await publicRequest(publicUrl, address, '/mcp', { timeoutMs });
  if (mcp.statusCode !== 401) throw new Error(`public /mcp returned HTTP ${mcp.statusCode} (expected 401 OAuth challenge)`);
  const challenge = String((mcp.headers && mcp.headers['www-authenticate']) || '');
  if (!/^Bearer\b/i.test(challenge) || !/resource_metadata=/i.test(challenge)) {
    throw new Error('public /mcp did not return an OAuth protected-resource challenge');
  }

  const oauth = await publicRequest(publicUrl, address, '/.well-known/oauth-protected-resource', { timeoutMs });
  if (oauth.statusCode !== 200) throw new Error(`public OAuth metadata returned HTTP ${oauth.statusCode}`);
  let metadata;
  try {
    metadata = JSON.parse(oauth.body);
  } catch {
    throw new Error('public OAuth metadata returned non-JSON');
  }
  if (!metadata || typeof metadata !== 'object') throw new Error('public OAuth metadata is invalid');
}

export async function probePublicFunnel(publicUrl, { timeoutMs = 5000 } = {}) {
  const url = new URL(publicUrl);
  if (url.protocol !== 'https:') throw new Error('public URL is not HTTPS');
  if (/^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(url.hostname)) throw new Error('public URL points at localhost');
  let addresses = await resolvePublicHost(url.hostname, 'A', timeoutMs);
  if (!addresses.length) addresses = await resolvePublicHost(url.hostname, 'AAAA', timeoutMs);
  if (!addresses.length) throw new Error(`public DNS has no Funnel ingress address for ${url.hostname}`);
  let lastError = null;
  for (const address of addresses.slice(0, 4)) {
    try {
      await assertPublicMcpReady(publicUrl, address, timeoutMs);
      return { ok: true, host: url.hostname, via: address, addresses: addresses.slice(0, 4), mcp: true };
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error('public MCP health check failed: ' + String((lastError && lastError.message) || lastError || 'no ingress address'));
}

export function createTunnelManager({
  dataDir,
  port,
  publicUrl = '',
  publicGraceMs = 180000,
  publicCheckMs = 60000,
  publicHealthFn = probePublicFunnel,
  bin = findTailscale(),
  graceMs = 150000,
  tickMs = 10000,
  spawnFn = spawn,
  execFn = spawnSync,
  pushEvent = () => {},
  now = () => Date.now(),
}) {
  const cfgFile = path.join(dataDir, 'tunnel_auto.json');
  let mode = 'off';
  try {
    const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    if (j && ['off', 'keep', 'auto'].includes(j.mode)) mode = j.mode;
    else if (typeof j.enabled === 'boolean') mode = j.enabled ? 'auto' : 'off';
  } catch {}

  let sessionId = '';
  let active = false;
  let lastHeartbeatAt = 0;
  let lastStartAttempt = 0;
  let child = null;
  let adopted = false;
  let error = '';
  let disposed = false;
  const publicEligible = (() => {
    try {
      const u = new URL(publicUrl);
      return u.protocol === 'https:' && !/^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(u.hostname);
    } catch {
      return false;
    }
  })();
  let publicHealth = { state: 'disabled', error: '', checkedAt: '' };
  let publicStartedAt = 0;
  let publicLastCheckAt = 0;
  let publicInFlight = false;
  let publicGeneration = 0;

  function saveCfg() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(cfgFile, JSON.stringify({ mode }), { encoding: 'utf8', mode: 0o600 });
    } catch {}
  }

  function heartbeatFresh() {
    return lastHeartbeatAt > 0 && now() - lastHeartbeatAt <= graceMs;
  }

  function autoBrowsing() {
    return mode === 'auto' && active && heartbeatFresh();
  }

  function wantsManagedTunnel() {
    return mode === 'keep' || autoBrowsing();
  }

  function setPublicHealth(state, errorText = '', checkedAt = publicHealth.checkedAt) {
    const next = { state, error: errorText || '', checkedAt: checkedAt || '' };
    if (publicHealth.state === next.state && publicHealth.error === next.error && publicHealth.checkedAt === next.checkedAt) return;
    publicHealth = next;
    notify();
  }

  function markManagedStarted() {
    publicGeneration += 1;
    publicStartedAt = now();
    publicLastCheckAt = 0;
    publicInFlight = false;
    publicHealth = {
      state: publicEligible ? 'pending' : 'disabled',
      error: '',
      checkedAt: '',
    };
  }

  function resetPublicHealth() {
    publicGeneration += 1;
    publicStartedAt = 0;
    publicLastCheckAt = 0;
    publicInFlight = false;
    publicHealth = { state: 'disabled', error: '', checkedAt: '' };
  }

  function maybeCheckPublicHealth() {
    if (!publicEligible || !publicUrl) return;
    if (!(child || adopted) || !publicStartedAt) return;
    if (mode === 'off') return;
    if (now() - publicStartedAt < publicGraceMs) return;
    if (publicInFlight) return;
    if (publicLastCheckAt && now() - publicLastCheckAt < publicCheckMs) return;
    publicLastCheckAt = now();
    publicInFlight = true;
    const generation = publicGeneration;
    Promise.resolve()
      .then(() => publicHealthFn(publicUrl, { timeoutMs: 5000 }))
      .then((result) => {
        if (generation !== publicGeneration || disposed || !(child || adopted)) return;
        if (result && result.ok) {
          setPublicHealth('ok', '', new Date(now()).toISOString());
        } else {
          setPublicHealth('unreachable', String((result && result.error) || 'public endpoint unreachable'), new Date(now()).toISOString());
        }
      })
      .catch((e) => {
        if (generation === publicGeneration && !disposed && (child || adopted)) {
          setPublicHealth('unreachable', String((e && e.message) || e), new Date(now()).toISOString());
        }
      })
      .finally(() => {
        if (generation === publicGeneration) publicInFlight = false;
      });
  }

  function state() {
    return {
      enabled: mode !== 'off',
      mode,
      active: !!(mode !== 'off' && active && heartbeatFresh()),
      running: !!(child || adopted),
      managed: adopted ? 'adopted' : (child ? 'foreground' : ''),
      error: error || '',
      publicHealth: { ...publicHealth },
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
    resetPublicHealth();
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
    if (disposed || !wantsManagedTunnel()) return;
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
      markManagedStarted();
      notify();
      return;
    }
    if (probe.state === 'other') {
      error = 'Tailscale 的 443 端口上已有其他 Serve/Funnel 条目（文件、文本、TCP 转发或指向其他端口）；为避免改动它们，MCP 隧道不会启动。用 tailscale funnel status 查看并手动处理后再试。';
      notify();
      return;
    }
    if (probe.state === 'external') {
      error = '已有另一个前台 tailscale funnel 指向本端口；MCP 隧道不接管它。请先结束那个进程。';
      notify();
      return;
    }
    if (probe.state === 'private') {
      error = '已有指向本端口的 Tailscale Serve，但没有开启 Funnel（只在 tailnet 内可见）；MCP 隧道不改动它。';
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
      markManagedStarted();
      let errBuf = '';
      c.stdout?.on('data', () => {});
      c.stderr?.on('data', (d) => { errBuf = (errBuf + String(d)).slice(-800); });
      c.once('error', (e) => {
        if (child === c) child = null;
        if (!disposed) {
          resetPublicHealth();
          error = 'tailscale 启动失败：' + String(e?.message || e);
          notify();
        }
      });
      c.once('exit', (code, signal) => {
        if (child === c) child = null;
        if (!disposed && !c.__gscIntentionalStop) {
          resetPublicHealth();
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
      resetPublicHealth();
      error = 'tailscale 启动失败：' + String(e?.message || e);
      notify();
    }
  }

  function tick() {
    if (disposed) return;
    if (!wantsManagedTunnel()) {
      if (child || adopted) {
        stopManaged();
        notify();
      }
      return;
    }
    startIfNeeded();
    maybeCheckPublicHealth();
  }

  function config(patch = {}) {
    let nextMode = mode;
    if (patch.mode !== undefined) {
      if (!['off', 'keep', 'auto'].includes(patch.mode)) throw new Error('invalid tunnel mode');
      nextMode = patch.mode;
    } else if (typeof patch.enabled === 'boolean') {
      // Backward compatibility with older Side Panel builds.
      nextMode = patch.enabled ? 'auto' : 'off';
    }
    if (nextMode !== mode) {
      mode = nextMode;
      saveCfg();
      lastStartAttempt = 0;
      if (mode === 'off') {
        active = false;
        lastHeartbeatAt = 0;
        stopManaged();
        error = '';
      } else if (!wantsManagedTunnel()) {
        if (child || adopted) stopManaged();
      } else {
        startIfNeeded();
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
      if ((child || adopted) && mode === 'auto') stopManaged();
    }
    active = payload.active === true;
    lastHeartbeatAt = now();
    if (mode !== 'keep' && !wantsManagedTunnel()) {
      if (child || adopted) stopManaged();
      error = '';
    }
    startIfNeeded();
    notify();
    return state();
  }

  function restart() {
    if (mode === 'off') return state();
    lastStartAttempt = 0;
    error = '';
    if (child || adopted) stopManaged();
    if (wantsManagedTunnel()) startIfNeeded();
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
    process.removeListener('exit', handleExit);
  }

  function handleExit() {
    try { stopManaged(); } catch {}
  }

  const timer = setInterval(tick, Math.max(200, tickMs));
  timer.unref?.();
  process.once('exit', handleExit);

  return { state, config, heartbeat, restart, tick, stop, dispose };
}
