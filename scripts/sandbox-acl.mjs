#!/usr/bin/env node
// List or remove the Windows ACL entries the bridge added for its run_cmd
// sandbox (data directory, helper directory, code directories, extension
// storage, and the "guard" entries on their parent folders).
//
//   node scripts/sandbox-acl.mjs --list   [--data <dir>]
//   node scripts/sandbox-acl.mjs --remove [--data <dir>]
//
// --data defaults to MCP_DATA_DIR or <repo>/data. Stop the bridge before
// --remove: a running bridge re-applies the protections every 10 minutes.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readSandboxAcl, removeSandboxAcl } from '../server/key_sandbox.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const i = args.indexOf('--data');
const dataDir = path.resolve(i >= 0 && args[i + 1] ? args[i + 1] : (process.env.MCP_DATA_DIR || path.join(HERE, '..', 'data')));

if (args.includes('--remove')) {
  try {
    const r = removeSandboxAcl({ dataDir });
    if (r.note) console.log(r.note);
    console.log('removed/clean: ' + r.removed.length);
    for (const f of r.failed) console.log('FAILED ' + f.path + ' ' + f.msg);
    process.exit(r.failed.length ? 1 : 0);
  } catch (e) {
    console.error(String(e && e.message || e));
    process.exit(1);
  }
} else {
  const m = readSandboxAcl(dataDir);
  if (!m.sid) {
    console.log('no recorded protections in ' + dataDir);
  } else {
    console.log('capability SID ' + m.sid);
    for (const it of m.items) console.log(String(it.mode).padEnd(6) + ' ' + it.path);
  }
}
