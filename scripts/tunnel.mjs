#!/usr/bin/env node
// One-click HTTPS tunnel for GemSideMCP.
// Detects Tailscale Funnel (stable URL, recommended) or cloudflared (quick tunnel, random URL),
// starts it, and (optionally) writes MCP_PUBLIC_URL into .env.
//
// Usage:
//   node scripts/tunnel.mjs                     # auto-detect
//   node scripts/tunnel.mjs --provider tailscale
//   node scripts/tunnel.mjs --provider cloudflare
//   node scripts/tunnel.mjs --port 8768 --dry-run
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const has = (name) => argv.includes(name);
const opt = (name, def) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : def; };

if (has('--help') || has('-h')) {
  console.log(`GemSideMCP tunnel helper

  node scripts/tunnel.mjs [options]

Options:
  --provider <tailscale|cloudflare>   Force a provider (default: auto-detect)
  --port <port>                       Local bridge port (default: MCP_PORT in .env or 8768)
  --dry-run                           Only show the command that would be run
  --no-update-env                     Do not write MCP_PUBLIC_URL into .env
  --foreground                        Tailscale: run Funnel attached to this terminal (Ctrl+C stops); default is --bg

Docs: TUNNEL.md`);
  process.exit(0);
}

const dryRun = has('--dry-run');
const noUpdate = has('--no-update-env');
const foreground = has('--foreground');
const envFile = path.join(ROOT, '.env');
const env = (() => {
  try {
    return Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/)
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
  } catch { return {}; }
})();
const port = String(opt('--port', env.MCP_PORT || '8768'));

function setEnv(key, val) {
  if (noUpdate) return false;
  if (!fs.existsSync(envFile)) {
    console.error('  ! .env not found. Run `node setup.mjs` first, then rerun this script.');
    return false;
  }
  let t = fs.readFileSync(envFile, 'utf8');
  const re = new RegExp('^' + key + '=.*$', 'm');
  t = re.test(t) ? t.replace(re, key + '=' + val) : t.trimEnd() + '\n' + key + '=' + val + '\n';
  fs.writeFileSync(envFile, t, 'utf8');
  console.log(`  ✓ .env updated: ${key}=${val}`);
  return true;
}

function findBin(name) {
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const r = spawnSync(cmd, [name], { encoding: 'utf8' });
  return r.status === 0 ? String(r.stdout).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '' : '';
}

const installHints = {
  tailscale: 'Install Tailscale: https://tailscale.com/download  (Windows / macOS / Linux)',
  cloudflare: 'Install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
};

async function bridgeAlive() {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch { return false; }
}

function showNextSteps(publicUrl) {
  const mcp = `${publicUrl.replace(/\/$/, '')}/mcp`;
  console.log(`
Next steps:
  1. Restart the bridge so it picks up the new MCP_PUBLIC_URL (if it was already running):
       node server/server.mjs
  2. Verify:  ${publicUrl.replace(/\/$/, '')}/health
  3. In Gemini Web → custom Remote MCP server → add:
       ${mcp}
     (OAuth; on the consent page enter the Approval PIN from setup.mjs / data/auth_pin.txt)

Note: Tailscale Funnel starts with --bg and persists across restarts. Stop exposing it with: tailscale funnel --https=443 off  ("tailscale funnel reset" clears ALL Serve/Funnel config on this machine)

Tip: first-time setup needs both sides to agree on this exact public URL.
`);
}

function tailscaleFlow(provider) {
  const bin = provider === 'tailscale' ? 'tailscale' : 'cloudflared';
  if (!findBin(bin)) {
    console.error(`\n  ✗ ${bin} not found in PATH.\n  ${installHints[bin === 'tailscale' ? 'tailscale' : 'cloudflare']}\n`);
    process.exit(1);
  }
  if (provider === 'cloudflare') return cloudflareFlow();
  return tailscaleFlow2();
}

function tailscaleFlow2() {
  console.log(`\n[Tailscale Funnel] exposing http://127.0.0.1:${port} …`);
  if (dryRun) {
    console.log(`  would run: tailscale funnel ${foreground ? '' : '--bg '}${port}`);
    return;
  }
  if (foreground) {
    let fgUrl = env.MCP_PUBLIC_URL || '';
    if (!fgUrl) {
      const st = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8' });
      try {
        const dns = JSON.parse(st.stdout).Self?.DNSName?.replace(/\.$/, '');
        if (dns) fgUrl = 'https://' + dns;
      } catch {}
    }
    if (!fgUrl) {
      console.error('  Could not determine the public URL automatically. Run `tailscale status --json` or set MCP_PUBLIC_URL manually.');
      process.exit(1);
    }
    fgUrl = fgUrl.replace(/\/$/, '');
    console.log('  Funnel URL: ' + fgUrl);
    setEnv('MCP_PUBLIC_URL', fgUrl);
    showNextSteps(fgUrl);
    console.log('\n  Foreground mode: running `tailscale funnel ' + port + '` (Ctrl+C stops). If a background entry remains, remove it with `tailscale funnel --https=443 off`.');
    const fg = spawnSync('tailscale', ['funnel', port], { stdio: 'inherit' });
    if (fg.status !== 0) {
      console.error('\n  ! tailscale funnel exited with code ' + (fg.status ?? 'unknown'));
      process.exit(fg.status || 1);
    }
    return;
  }
  // Start funnel in the background; Tailscale may print an authorization URL on first use.
  const r = spawnSync('tailscale', ['funnel', '--bg', port], { encoding: 'utf8', timeout: 120000 });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  if (out.trim()) console.log(out.trim());
  if (r.status !== 0) {
    console.error('\n  ! tailscale funnel failed. Common causes:');
    console.error('    - Tailscale is not logged in (`tailscale up`) or not installed as a service');
    console.error('    - HTTPS certificates are disabled in the tailnet admin console (DNS → HTTPS Certificates)');
    console.error('    - Funnel not enabled / node attribute not granted (follow the link Tailscale prints)');
    process.exit(1);
  }
  let url = (out.match(/https:\/\/[a-z0-9.-]+\.ts\.net/i) || [])[0] || '';
  if (!url) {
    const st = spawnSync('tailscale', ['status', '--json'], { encoding: 'utf8' });
    try {
      const dns = JSON.parse(st.stdout).Self?.DNSName?.replace(/\.$/, '');
      if (dns) url = `https://${dns}`;
    } catch {}
  }
  if (!url) {
    console.error('  Could not determine the public URL automatically. Run `tailscale funnel status` and copy the URL manually into .env (MCP_PUBLIC_URL=...).');
    process.exit(1);
  }
  url = url.replace(/\/$/, '');
  console.log(`  Funnel URL: ${url}`);
  setEnv('MCP_PUBLIC_URL', url);
  showNextSteps(url);
}

function cloudflareFlow() {
  console.log(`\n[Cloudflare quick tunnel] exposing http://127.0.0.1:${port} … (Ctrl+C to stop)`);
  const args = ['tunnel', '--url', `http://127.0.0.1:${port}`];
  if (dryRun) {
    console.log('  would run: cloudflared ' + args.join(' '));
    return;
  }
  const child = spawn('cloudflared', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let found = '';
  const onData = (buf) => {
    const text = buf.toString('utf8');
    process.stdout.write(text);
    if (found) return;
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (m) {
      found = m[0].replace(/\/$/, '');
      console.log(`\n  Quick tunnel URL: ${found}`);
      setEnv('MCP_PUBLIC_URL', found);
      console.log('  NOTE: a quick tunnel gets a NEW random URL every restart.');
      console.log('  For a stable URL use Tailscale Funnel, or a named Cloudflare tunnel (see TUNNEL.md).');
      showNextSteps(found);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('exit', (code) => {
    console.log(`\n  cloudflared exited (code ${code ?? 'unknown'}).`);
    process.exit(code ?? 0);
  });
  process.on('SIGINT', () => { try { child.kill(); } catch {} process.exit(0); });
}

const providerArg = String(opt('--provider', '')).toLowerCase();
let provider = providerArg;
if (!provider) {
  if (findBin('tailscale')) provider = 'tailscale';
  else if (findBin('cloudflared')) provider = 'cloudflare';
  else {
    console.error(`\nNo tunnel CLI found (tailscale or cloudflared).\n${installHints.tailscale}\n${installHints.cloudflare}\n\nSee TUNNEL.md for step-by-step setup.`);
    process.exit(1);
  }
}

const alive = await bridgeAlive();
if (!alive && !dryRun) {
  console.log(`\n  ! Bridge is not answering at http://127.0.0.1:${port} — start it first: node server/server.mjs`);
  console.log('    (the tunnel can still start; /mcp will work once the bridge is running)\n');
}
tailscaleFlow(provider);
