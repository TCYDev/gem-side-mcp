#!/usr/bin/env node
/**
 * GemSideMCP Dual-Mode Setup Script
 * - Interactive: node setup.mjs
 * - AI Agent:    node setup.mjs --workspace "D:\MyProject" --public-url "https://my-host.ts.net" --non-interactive --json
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.join(ROOT, 'data');
const DEFAULT_WORKSPACE = path.join(os.homedir(), 'GemSideMCP-workspace');
const EXT_DIR = path.join(ROOT, 'extension');

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--non-interactive') out.nonInteractive = true;
    else if (a === '--json') out.json = true;
    else if (a === '--redact-secrets') out.redactSecrets = true;
    else if (a.startsWith('--') && i + 1 < argv.length) {
      out[a.slice(2)] = argv[++i];
    }
  }
  return out;
}

function readOrCreate(file, factory) {
  try {
    const v = fs.readFileSync(file, 'utf8').trim();
    if (v) return v;
  } catch {}
  const val = factory();
  fs.writeFileSync(file, val + '\n', { encoding: 'utf8', mode: 0o600 });
  return val;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

  let workspace = args.workspace || '';
  let publicUrl = args['public-url'] || '';
  let port = Number(args.port || 8768);
  let mention = args.mention || '@GemSideMCP';

  if (!args.nonInteractive) {
    const rl = readline.createInterface({ input, output });
    console.log('\n=== GemSideMCP Interactive Setup ===\n');
    workspace = (await rl.question(`1. Default workspace directory [${DEFAULT_WORKSPACE}]: `)).trim() || DEFAULT_WORKSPACE;
    publicUrl = (await rl.question(`2. Public HTTPS tunnel URL (Tailscale/Cloudflare, optional) [http://127.0.0.1:${port}]: `)).trim() || `http://127.0.0.1:${port}`;
    const pAns = (await rl.question(`3. Local server port [${port}]: `)).trim();
    if (pAns) port = Number(pAns) || 8768;
    mention = (await rl.question(`4. MCP mention prefix in Gemini [${mention}]: `)).trim() || mention;
    rl.close();
  } else {
    workspace = workspace || DEFAULT_WORKSPACE;
    publicUrl = publicUrl || `http://127.0.0.1:${port}`;
  }

  let sidecarPort = Number(args['sidecar-port'] || 0) || (port + 1);
let previewPort = Number(args['preview-port'] || 0) || (sidecarPort + 1);
  workspace = path.resolve(String(workspace).replace(/^~(?=$|[\\/])/, os.homedir()));
  fs.mkdirSync(workspace, { recursive: true });
  publicUrl = publicUrl.replace(/\/$/, '');

  const sidecarToken = readOrCreate(path.join(DATA_DIR, 'sidecar_token.txt'), () => 'sc_' + randomBytes(16).toString('hex'));
  const clientId = readOrCreate(path.join(DATA_DIR, 'client_id.txt'), () => 'gem_' + randomBytes(10).toString('hex'));
  const clientSecret = readOrCreate(path.join(DATA_DIR, 'client_secret.txt'), () => 'sec_' + randomBytes(20).toString('hex'));
  const authPin = readOrCreate(path.join(DATA_DIR, 'auth_pin.txt'), () => 'p_' + randomBytes(6).toString('hex'));
  fs.writeFileSync(path.join(DATA_DIR, 'workspace.txt'), workspace + '\n', 'utf8');

  const envContent = [
    `MCP_PORT=${port}`,
    `MCP_SIDECAR_PORT=${sidecarPort}`,
  `MCP_PREVIEW_PORT=${previewPort}`,
    `MCP_PUBLIC_URL=${publicUrl}`,
    `MCP_WORKSPACE=${workspace}`,
    `MCP_MENTION=${mention}`,
  ].join('\n') + '\n';
  fs.writeFileSync(path.join(ROOT, '.env'), envContent, { encoding: 'utf8', mode: 0o600 });

  const result = {
    ok: true,
    workspace,
    port,
    mcp_url: `${publicUrl}/mcp`,
    health_url: `http://127.0.0.1:${port}/health`,
    sidecar_url: `http://127.0.0.1:${sidecarPort}`,
    sidecar_port: sidecarPort,
    sidecar_health_url: `http://127.0.0.1:${sidecarPort}/api/health`,
    preview_url: `http://127.0.0.1:${previewPort}/preview`,
    preview_port: previewPort,
    token: args.redactSecrets ? null : sidecarToken,
    oauth_client_id: clientId,
    oauth_client_secret: args.redactSecrets ? null : clientSecret,
    oauth_approval_pin: args.redactSecrets ? null : authPin,
    extension_dir: EXT_DIR,
    mention,
    ...(args.redactSecrets ? {
      secret_files: {
        sidecar_token: path.join(DATA_DIR, 'sidecar_token.txt'),
        client_id: path.join(DATA_DIR, 'client_id.txt'),
        client_secret: path.join(DATA_DIR, 'client_secret.txt'),
        auth_pin: path.join(DATA_DIR, 'auth_pin.txt'),
      },
    } : {}),
  };

  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log('\nSetup complete!\n');
  console.log('  MCP URL:       ', result.mcp_url);
  console.log('  Health URL:    ', result.health_url);
  console.log('  Sidecar URL:   ', result.sidecar_url);
  console.log('  Preview URL:   ', result.preview_url);
  console.log('  Sidecar Token: ', result.token);
  console.log('  OAuth Client ID:     ', result.oauth_client_id);
  console.log('  OAuth Client Secret: ', result.oauth_client_secret);
  console.log('  OAuth Approval PIN:  ', result.oauth_approval_pin);
  console.log('  Extension Dir: ', result.extension_dir);
  console.log('\nNext 3 steps:');
  console.log('  1. Start server: node server/server.mjs');
  console.log('  2. Open chrome://extensions -> Enable Developer Mode -> Load unpacked -> select extension/');
  console.log('  3. Open GemSideMCP side panel, set the sidecar URL to ' + result.sidecar_url + ', paste the Sidecar Token above, and add the MCP URL in Gemini.');

  if (!args.nonInteractive && process.platform === 'win32') {
    try { spawn('explorer.exe', [EXT_DIR], { detached: true, stdio: 'ignore' }).unref(); } catch {}
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
