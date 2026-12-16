// enhancements.mjs — 五大增强模块：文件快照 Diff/撤回、Smart Handoff、侧栏焦点感知、高危审批闸门
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const TEXT_EXTS = new Set([
  '.txt', '.md', '.json', '.jsonl', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.py', '.html', '.htm', '.css', '.scss', '.xml', '.svg', '.yaml', '.yml',
  '.toml', '.ini', '.cfg', '.conf', '.env', '.sh', '.bash', '.ps1', '.cmd', '.bat',
  '.csv', '.tsv', '.sql', '.log', '.vue', '.svelte', '.go', '.rs', '.java', '.c', '.cpp', '.h',
]);
const MAX_DIFF_BYTES = 512 * 1024;
const MAX_CHECKPOINTS = 60;
const MAX_DIR_SNAPSHOT_FILES = 2000;
const MAX_DIR_SNAPSHOT_BYTES = 50 * 1024 * 1024;

export function isTextFile(filePath) {
  return TEXT_EXTS.has(path.extname(filePath || '').toLowerCase());
}

// 简洁稳健的行级 Diff（LCS，超长文件自动降级防卡顿）
export function computeLineDiff(beforeText, afterText, contextLines = 3) {
  const a = String(beforeText ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = String(afterText ?? '').replace(/\r\n/g, '\n').split('\n');
  if (a.length === 1 && a[0] === '') a.length = 0;
  if (b.length === 1 && b[0] === '') b.length = 0;

  // 若行数过大（a.length * b.length > 2_000_000），先剥离公共前后缀
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  ) suf++;

  const midA = a.slice(pre, a.length - suf);
  const midB = b.slice(pre, b.length - suf);

  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: a[i] });

  if (midA.length * midB.length <= 2_500_000) {
    const n = midA.length, m = midB.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && midA[i] === midB[j]) {
        ops.push({ type: 'ctx', oldLine: pre + i + 1, newLine: pre + j + 1, text: midA[i] });
        i++; j++;
      } else if (i < n && (j === m || dp[i + 1][j] >= dp[i][j + 1])) {
        ops.push({ type: 'del', oldLine: pre + i + 1, newLine: null, text: midA[i] });
        i++;
      } else {
        ops.push({ type: 'add', oldLine: null, newLine: pre + j + 1, text: midB[j] });
        j++;
      }
    }
  } else {
    for (let i = 0; i < midA.length; i++) ops.push({ type: 'del', oldLine: pre + i + 1, newLine: null, text: midA[i] });
    for (let j = 0; j < midB.length; j++) ops.push({ type: 'add', oldLine: null, newLine: pre + j + 1, text: midB[j] });
  }

  for (let i = 0; i < suf; i++) {
    ops.push({
      type: 'ctx',
      oldLine: a.length - suf + i + 1,
      newLine: b.length - suf + i + 1,
      text: a[a.length - suf + i],
    });
  }

  let add = 0, del = 0;
  for (const op of ops) {
    if (op.type === 'add') add++;
    else if (op.type === 'del') del++;
  }

  // 裁剪上下文行，只保留改动附近 ±contextLines 行
  const keep = new Uint8Array(ops.length);
  for (let i = 0; i < ops.length; i++) {
    if (ops[i].type !== 'ctx') {
      const lo = Math.max(0, i - contextLines);
      const hi = Math.min(ops.length - 1, i + contextLines);
      for (let k = lo; k <= hi; k++) keep[k] = 1;
    }
  }
  const hunks = [];
  let skipping = false;
  for (let i = 0; i < ops.length; i++) {
    if (keep[i]) {
      if (skipping && hunks.length) hunks.push({ type: 'sep', text: '···' });
      skipping = false;
      hunks.push(ops[i]);
    } else {
      skipping = true;
    }
  }
  if (hunks.length > 800) {
    return { add, del, truncated: true, lines: hunks.slice(0, 800) };
  }
  return { add, del, truncated: false, lines: hunks };
}

export function createCheckpointManager({ baseDir, pushEvent }) {
  const dir = path.join(baseDir, '.checkpoints');
  const metaFile = path.join(dir, 'index.json');
  fs.mkdirSync(dir, { recursive: true });

  let items = [];
  try {
    items = JSON.parse(fs.readFileSync(metaFile, 'utf8')).items || [];
  } catch { items = []; }

  function saveMeta() {
    try {
      fs.writeFileSync(metaFile, JSON.stringify({ items }, null, 2), 'utf8');
    } catch {}
  }

  async function removeStored(r) {
    if (r?.beforeFile) await fsp.rm(r.beforeFile, { force: true }).catch(() => {});
    if (r?.afterFile) await fsp.rm(r.afterFile, { force: true }).catch(() => {});
    if (r?.beforeDir) await fsp.rm(r.beforeDir, { recursive: true, force: true }).catch(() => {});
  }

  async function prune() {
    while (items.length > MAX_CHECKPOINTS) {
      const old = items.pop();
      await removeStored(old);
    }
  }

  async function measureDir(root) {
    let files = 0, bytes = 0, links = 0, reason = '';
    async function walk(d) {
      if (reason) return;
      let ents;
      try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
      for (const ent of ents) {
        if (reason) return;
        const p = path.join(d, ent.name);
        if (ent.isSymbolicLink()) {
          files++; links++;
          if (files > MAX_DIR_SNAPSHOT_FILES) { reason = '文件数超过上限（' + MAX_DIR_SNAPSHOT_FILES + '）'; return; }
          continue;
        }
        if (ent.isDirectory()) { await walk(p); continue; }
        if (!ent.isFile()) continue;
        files++;
        if (files > MAX_DIR_SNAPSHOT_FILES) { reason = '文件数超过上限（' + MAX_DIR_SNAPSHOT_FILES + '）'; return; }
        try { bytes += (await fsp.lstat(p)).size; } catch {}
        if (bytes > MAX_DIR_SNAPSHOT_BYTES) { reason = '总大小超过上限（' + Math.round(MAX_DIR_SNAPSHOT_BYTES / 1048576) + 'MB）'; return; }
      }
    }
    await walk(root);
    return { files, bytes, links, ok: !reason, reason };
  }

  async function snapshotBefore(absPath, relPath, toolName, opts = {}) {
    const id = 'cp_' + randomUUID().slice(0, 10);
    const st = await fsp.stat(absPath).catch(() => null);
    const isDir = !!(st ? st.isDirectory() : (opts && opts.expectDir));
    const existed = !!(st && (st.isFile() || st.isDirectory()));
    let beforeFile = null;
    let beforeDir = null;
    let beforeBytes = 0;
    let beforeFiles = 0;
    let snapshotSkipped = null;
    if (existed && isDir) {
      const info = await measureDir(absPath);
      beforeFiles = info.files;
      beforeBytes = info.bytes;
      if (!info.ok) {
        snapshotSkipped = info.reason;
      } else {
        beforeDir = path.join(dir, id + '.before.dir');
        try {
          await fsp.cp(absPath, beforeDir, { recursive: true, dereference: false, verbatimSymlinks: true, force: true });
        } catch (e) {
          snapshotSkipped = '目录快照失败：' + (e?.message || e);
          await fsp.rm(beforeDir, { recursive: true, force: true }).catch(() => {});
          beforeDir = null;
        }
      }
    } else if (existed) {
      beforeBytes = st.size;
      beforeFile = path.join(dir, id + '.before');
      await fsp.copyFile(absPath, beforeFile).catch(() => { beforeFile = null; });
    }
    return {
      id, absPath, relPath: String(relPath || '').replace(/\\/g, '/'), tool: toolName,
      existed, isDir, beforeFile, beforeDir, beforeFiles, beforeBytes, snapshotSkipped,
    };
  }

  async function dirAfterState(absPath) {
    const st = await fsp.stat(absPath).catch(() => null);
    if (!st || !st.isDirectory()) return { files: 0, bytes: 0 };
    return measureDir(absPath);
  }

  async function commitAfter(token) {
    if (!token) return null;
    const st = await fsp.stat(token.absPath).catch(() => null);
    let afterFile = null;
    let afterBytes = 0;
    let afterFiles = 0;
    if (token.isDir) {
      if (st && st.isDirectory()) {
        const info = await dirAfterState(token.absPath);
        afterFiles = info.files;
        afterBytes = info.bytes;
      }
    } else {
      afterBytes = st && st.isFile() ? st.size : 0;
      if (st && st.isFile() && afterBytes <= 20 * 1024 * 1024) {
        afterFile = path.join(dir, token.id + '.after');
        await fsp.copyFile(token.absPath, afterFile).catch(() => { afterFile = null; });
      }
    }
    const textFlag = !token.isDir && isTextFile(token.absPath) && token.beforeBytes <= MAX_DIFF_BYTES && afterBytes <= MAX_DIFF_BYTES;
    let add = 0, del = 0;
    if (textFlag) {
      const bTxt = token.beforeFile ? await fsp.readFile(token.beforeFile, 'utf8').catch(() => '') : '';
      const aTxt = afterFile ? await fsp.readFile(afterFile, 'utf8').catch(() => '') : '';
      const d = computeLineDiff(bTxt, aTxt, 1);
      add = d.add;
      del = d.del;
    }
    const rec = {
      id: token.id,
      path: token.relPath,
      absPath: token.absPath,
      tool: token.tool,
      existed: token.existed,
      isDir: !!token.isDir,
      beforeFile: token.beforeFile,
      beforeDir: token.beforeDir || null,
      afterFile,
      beforeBytes: token.beforeBytes,
      beforeFiles: token.beforeFiles || 0,
      afterBytes,
      afterFiles,
      snapshotSkipped: token.snapshotSkipped || null,
      isText: textFlag,
      add,
      del,
      reverted: false,
      at: new Date().toISOString(),
    };
    items.unshift(rec);
    await prune();
    saveMeta();
    pushEvent?.('checkpoint', publicItem(rec));
    return publicItem(rec);
  }

  function publicItem(r) {
    return {
      id: r.id,
      path: r.path,
      tool: r.tool,
      existed: r.existed,
      isDir: !!r.isDir,
      beforeBytes: r.beforeBytes,
      afterBytes: r.afterBytes,
      beforeFiles: r.beforeFiles || 0,
      afterFiles: r.afterFiles || 0,
      snapshotSkipped: r.snapshotSkipped || null,
      isText: r.isText,
      add: r.add,
      del: r.del,
      reverted: !!r.reverted,
      at: r.at,
    };
  }

  function list(limit = 40) {
    return items.slice(0, limit).map(publicItem);
  }

  async function diff(id) {
    const r = items.find((x) => x.id === id);
    if (!r) throw new Error('快照不存在：' + id);
    if (!r.isText) {
      return {
        ...publicItem(r),
        isText: false,
        lines: [],
        note: r.isDir
          ? '目录快照暂不展示行级 Diff，可直接点击「撤回」恢复目录改前内容。'
          : '二进制或超大文件，暂不展示行级 Diff，可直接点击「撤回」恢复改前版本。',
      };
    }
    const bTxt = r.beforeFile ? await fsp.readFile(r.beforeFile, 'utf8').catch(() => '') : '';
    const aTxt = r.afterFile
      ? await fsp.readFile(r.afterFile, 'utf8').catch(() => '')
      : await fsp.readFile(r.absPath, 'utf8').catch(() => '');
    const d = computeLineDiff(bTxt, aTxt, 3);
    return { ...publicItem(r), ...d };
  }

  async function revert(id) {
    const r = items.find((x) => x.id === id);
    if (!r) throw new Error('快照不存在：' + id);
    if (r.isDir) {
      if (r.existed) {
        if (r.snapshotSkipped || !r.beforeDir || !fs.existsSync(r.beforeDir)) {
          throw new Error('目录备份不可用，无法撤回：' + (r.snapshotSkipped || '备份文件已丢失'));
        }
        await fsp.rm(r.absPath, { recursive: true, force: true });
        await fsp.mkdir(path.dirname(r.absPath), { recursive: true });
        await fsp.cp(r.beforeDir, r.absPath, { recursive: true, dereference: false, verbatimSymlinks: true });
      } else {
        await fsp.rm(r.absPath, { recursive: true, force: true });
      }
    } else if (r.existed) {
      if (!r.beforeFile || !fs.existsSync(r.beforeFile)) {
        throw new Error('备份文件已丢失，无法撤回');
      }
      await fsp.mkdir(path.dirname(r.absPath), { recursive: true });
      await fsp.copyFile(r.beforeFile, r.absPath);
    } else {
      await fsp.rm(r.absPath, { force: true });
    }
    r.reverted = true;
    r.revertedAt = new Date().toISOString();
    saveMeta();
    const pub = publicItem(r);
    pushEvent?.('checkpoint', { ...pub, action: 'reverted' });
    return pub;
  }

  return { snapshotBefore, commitAfter, list, diff, revert };
}

// ---------- 侧栏当前视角（焦点感知） ----------
export function createPanelFocus() {
  let state = { cwd: '.', file: null, kind: null, updatedAt: null };
  return {
    set(next = {}) {
      if (next.cwd !== undefined) state.cwd = String(next.cwd || '.');
      if (next.file !== undefined) state.file = next.file ? String(next.file) : null;
      if (next.kind !== undefined) state.kind = next.kind ? String(next.kind) : null;
      state.updatedAt = new Date().toISOString();
      return { ...state };
    },
    get() {
      return { ...state };
    },
  };
}

// ---------- 一键交接包（Smart Handoff） ----------
// ---------- 项目级智能交接（Smart Handoff v2） ----------
const IGNORE_SCAN_DIRS = new Set([
  '.git', 'node_modules', '.checkpoints', '__pycache__', '.venv', 'venv',
  '.idea', '.vscode', 'dist', 'build', '.cache', '.tmp', 'tmp', '_tmp', 'previews',
]);

const STATUS_DOC_CANDIDATES = (process.env.MCP_STATUS_DOCS
  ? process.env.MCP_STATUS_DOCS.split(',').map((s) => s.trim()).filter(Boolean)
  : ['HANDOFF.md', 'STATUS.md', 'PROGRESS.md', 'TODO.md', 'README.md']);

function scanProjectSnapshot(workspace) {
  const topDirs = [];
  const recentFiles = [];
  const statusDocs = [];
  if (!workspace || !fs.existsSync(workspace)) {
    return { topDirs, recentFiles, statusDocs };
  }

  // 1) 顶层目录概览
  try {
    const entries = fs.readdirSync(workspace, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.name.startsWith('.') || IGNORE_SCAN_DIRS.has(ent.name)) continue;
      if (ent.isDirectory()) {
        let subCount = 0;
        let subDirs = [];
        try {
          const subs = fs.readdirSync(path.join(workspace, ent.name), { withFileTypes: true });
          subCount = subs.filter((s) => !s.name.startsWith('.')).length;
          subDirs = subs
            .filter((s) => s.isDirectory() && !s.name.startsWith('.') && !IGNORE_SCAN_DIRS.has(s.name))
            .slice(0, 6)
            .map((s) => s.name);
        } catch {}
        topDirs.push({ name: ent.name, count: subCount, subDirs });
      }
    }
  } catch {}

  // 2) 探测项目状态/交接文档（最多 2 份）
  const seenDocs = new Set();
  for (const rel of STATUS_DOC_CANDIDATES) {
    if (statusDocs.length >= 2) break;
    const abs = path.join(workspace, rel);
    if (seenDocs.has(abs)) continue;
    try {
      const st = fs.statSync(abs);
      if (st.isFile() && st.size > 0 && st.size < 256 * 1024) {
        seenDocs.add(abs);
        const raw = fs.readFileSync(abs, 'utf8').trim();
        const excerpt = raw.length > 750 ? raw.slice(0, 750).trimEnd() + '\n…（已截断，完整内容请直接读取该文件）' : raw;
        statusDocs.push({ rel: rel.replace(/\\/g, '/'), excerpt, mtime: st.mtimeMs });
      }
    } catch {}
  }

  // 3) 浅层扫描最近 72 小时改动过的关键文件（限 4 层深度、最多访问 1200 项，保证毫秒级）
  const cutoff = Date.now() - 72 * 3600 * 1000;
  let visited = 0;
  function walk(dir, depth) {
    if (depth > 4 || visited > 1200) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (++visited > 1200) return;
      if (ent.name.startsWith('.') || IGNORE_SCAN_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= cutoff) {
            recentFiles.push({
              rel: path.relative(workspace, full).replace(/\\/g, '/'),
              mtime: st.mtimeMs,
              size: st.size,
            });
          }
        } catch {}
      }
    }
  }
  walk(workspace, 0);
  recentFiles.sort((a, b) => b.mtime - a.mtime);

  return { topDirs: topDirs.slice(0, 12), recentFiles: recentFiles.slice(0, 10), statusDocs };
}

function fmtShortTime(ms) {
  if (!ms) return '';
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function buildHandoff({
  workspace,
  permission,
  focus,
  goals = [],
  artifacts = [],
  checkpoints = [],
  recentJobs = [],
  conv = {},
  chatHistory = [],
}) {
  const openGoals = goals.filter((g) => g.status === 'open');
  const recentArts = artifacts.slice(0, 6);
  const recentCps = checkpoints.filter((c) => !c.reverted).slice(0, 6);
  const snap = scanProjectSnapshot(workspace);

  const lines = [
    (process.env.MCP_MENTION || '@GemSideMCP') + '\n\n# 项目交接包（新对话请直接基于以下上下文续接）',
    '',
    '## 1. 项目环境与目录概览',
    `- **工作区**：\`${workspace}\`（权限：${permission}）`,
  ];
  if (conv.title) {
    lines.push(`- **上一段对话**：${conv.title}`);
  }
  if (snap.topDirs.length) {
    lines.push('- **顶层目录结构**：');
    for (const d of snap.topDirs) {
      const subs = d.subDirs.length ? `（含：${d.subDirs.join(' / ')}）` : '';
      lines.push(`  - \`${d.name}/\`（${d.count} 项）${subs}`);
    }
  }

  if (snap.statusDocs.length) {
    lines.push('', '## 2. 项目核心状态文档摘录');
    for (const doc of snap.statusDocs) {
      lines.push(`### \`${doc.rel}\`（更新于 ${fmtShortTime(doc.mtime)}）`, doc.excerpt, '');
    }
  }

  lines.push('', '## 3. 当前进度与近期变动');
  if (openGoals.length) {
    lines.push('### 进行中的目标');
    for (const g of openGoals) {
      lines.push(`- ${g.title}${g.note ? '：' + g.note : ''}${g.every ? '（周期 ' + g.every + '）' : ''}`);
    }
  }
  if (recentCps.length) {
    lines.push('### 最近通过工具写入的文件改动');
    for (const c of recentCps) {
      const stat = c.added != null ? `（+${c.added}/-${c.removed} 行）` : '';
      lines.push(`- \`${c.path || c.rel || c.relPath || '未知文件'}\` [${c.existed ? '修改' : '新建'}]${stat}`);
    }
  }
  if (snap.recentFiles.length) {
    lines.push('### 工作区近 72 小时活跃文件');
    for (const f of snap.recentFiles) {
      lines.push(`- \`${f.rel}\`（${fmtShortTime(f.mtime)}）`);
    }
  }
  if (recentJobs.length) {
    lines.push('### 最近后台任务');
    for (const j of recentJobs.slice(0, 5)) {
      const status = j.running ? '运行中' : (j.exit_code === 0 ? '成功' : `退出码 ${j.exit_code}`);
      const tail = (j.tail || '').trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
      lines.push(`- [${status}] ${(j.cmd || '脚本').slice(0, 80)}${tail ? ' → ' + tail.slice(0, 100) : ''}`);
    }
  }
  if (recentArts.length) {
    lines.push('### 最近交付成品');
    for (const a of recentArts) {
      lines.push(`- \`${a.path}\`${a.note ? '（' + a.note + '）' : ''}`);
    }
  }

  lines.push('', '## 4. 从哪接手（当前焦点与上段对话脉络）');
  if (focus?.file) {
    lines.push(`- **侧栏正在预览**：\`${focus.file}\`（目录：\`${focus.cwd || '.'}\`）`);
    // 若正在预览文本/代码文件，附前 350 字片段
    try {
      const absFocus = path.resolve(workspace, focus.file);
      const st = fs.statSync(absFocus);
      if (st.isFile() && st.size > 0 && st.size < 256 * 1024 && /\.(md|txt|json|py|js|mjs|ts|html|css|yml|yaml|csv|sh|bat|cmd)$/i.test(focus.file)) {
        const snippet = fs.readFileSync(absFocus, 'utf8').trim().slice(0, 350);
        if (snippet) lines.push('  > 预览文件开头摘录：' + snippet.replace(/\r?\n/g, ' / '));
      }
    } catch {}
  } else if (focus?.cwd && focus.cwd !== '.') {
    lines.push(`- **侧栏当前浏览目录**：\`${focus.cwd}\``);
  }

  const validTurns = Array.isArray(chatHistory) ? chatHistory.filter((x) => x && x.text) : [];
  if (validTurns.length) {
    lines.push('### 上一段对话近期脉络');
    for (const turn of validTurns.slice(-8)) {
      const role = turn.role === 'user' ? '用户' : '助手';
      lines.push(`- **${role}**：${String(turn.text).replace(/\s+/g, ' ').trim().slice(0, 260)}`);
    }
  }

  lines.push(
    '',
    '## 5. 接手指令',
    '请先确认你已理解以上项目背景、当前进度和接手位置；如需细节请直接读取上面列出的状态文档或近期活跃文件，不要重复已完成的步骤，告诉我你的理解并准备从当前断点继续。'
  );

  return {
    text: lines.join('\n'),
    summary: {
      openGoals: openGoals.length,
      recentArtifacts: recentArts.length,
      recentChanges: recentCps.length,
      statusDocs: snap.statusDocs.length,
      recentFiles: snap.recentFiles.length,
      chatTurns: validTurns.length,
    },
  };
}

// ---------- 高危操作审批门（防超时：18s 快速通道 + 一次性放行凭证 + 自动唤醒） ----------
const HIGH_RISK_PATTERNS = [
  { re: /\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|--recursive|--force)\b/i, reason: '递归强制删除文件 (rm -rf)' },
  { re: /\bRemove-Item\b[^\n]*(-Recurse|-Force)/i, reason: 'PowerShell 递归/强制删除 (Remove-Item)' },
  { re: /\b(del|erase)\b[^\n]*(\/s|\/q|\/f)/i, reason: '批量删除文件 (del /s /f)' },
  { re: /\b(rd|rmdir)\b[^\n]*\/s/i, reason: '递归删除目录 (rmdir /s)' },
  { re: /\bgit\s+reset\s+--hard\b/i, reason: '强制丢弃 Git 改动 (git reset --hard)' },
  { re: /\bgit\s+clean\s+-[a-zA-Z]*f/i, reason: '强制清理未跟踪文件 (git clean -f)' },
  { re: /\bgit\s+push\b[^\n]*(--force|-f)\b/i, reason: '强制推送覆盖远程分支 (git push --force)' },
  { re: /\b(shutdown|restart-computer|format\s+[a-z]:|diskpart|reg\s+delete|bcdedit)\b/i, reason: '高危系统级命令' },
  { re: /\b(shutil\.rmtree|os\.remove|os\.unlink)\b/i, reason: 'Python 删除文件/目录操作' },
  { re: /\b(fs\.rmSync|fsp\.rm|fs\.unlinkSync)\b/i, reason: 'Node.js 删除文件/目录操作' },
];

const CONFIRM_APPROVAL_CODE = 2000;
const MAX_APPROVAL_CODE = 20000;

function makeFingerprint(tool, source) {
  return createHash('sha256').update(`${tool}\0${String(source || '').trim()}`).digest('hex').slice(0, 16);
}

export function createApprovalGate({ baseDir, pushEvent, getPanelClients, onDelayedAllow }) {
  const cfgFile = path.join(baseDir, 'approval_gate.json');
  let enabled = true;
  try {
    const j = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    if (typeof j.enabled === 'boolean') enabled = j.enabled;
  } catch {}

  const pending = new Map();
  const grants = new Map(); // fp -> { expiresAt, reason, summary }
  const recentlyResolved = new Map(); // id -> { decision, expiresAt }
  const RESOLVED_TTL_MS = 60 * 1000;
  function pruneResolved() {
    const now = Date.now();
    for (const [id, rec] of recentlyResolved.entries()) {
      if (!rec || rec.expiresAt < now) recentlyResolved.delete(id);
    }
  }
  function rememberResolved(id, allow) {
    recentlyResolved.set(id, { decision: allow ? 'allow' : 'deny', expiresAt: Date.now() + RESOLVED_TTL_MS });
  }

  function setEnabled(val) {
    enabled = !!val;
    try { fs.writeFileSync(cfgFile, JSON.stringify({ enabled }), 'utf8'); } catch {}
    pushEvent?.('approval-config', { enabled });
    return enabled;
  }

  function detectHighRisk(toolName, args, workspace) {
    if (!enabled) return null;
    if (toolName === 'run_cmd') {
      const code = [args?.cmd, args?.python_code, args?.node_code].filter(Boolean).join('\n');
      for (const p of HIGH_RISK_PATTERNS) {
        if (p.re.test(code)) {
          const full = code.trim();
          if (full.length > MAX_APPROVAL_CODE) {
            return {
              reason: p.reason,
              summary: '',
              reject: `命令过长（${full.length} 字符，审批上限 ${MAX_APPROVAL_CODE}），无法安全展示完整内容，已拒绝执行。请拆分命令，或先把脚本写入工作区文件再执行。`,
            };
          }
          return {
            reason: p.reason,
            summary: full,
            summaryLen: full.length,
            requireConfirm: full.length > CONFIRM_APPROVAL_CODE,
          };
        }
      }
      if (args?.cwd && workspace) {
        const abs = path.resolve(workspace, String(args.cwd));
        const rel = path.relative(workspace, abs);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          return { reason: '命令工作目录超出工作区范围', summary: abs };
        }
      }
    }
    if (toolName === 'fs_manage' && args?.action === 'delete' && args?.recursive) {
      return { reason: '递归删除整个目录 (fs_manage delete)', summary: String(args?.path || '') };
    }
    if ((toolName === 'fs_write_batch' || toolName === 'fs_edit_file' || toolName === 'fs_manage') && workspace) {
      const paths = toolName === 'fs_write_batch'
        ? (Array.isArray(args?.files) ? args.files.map((f) => f.path) : [])
        : [args?.path];
      for (const p of paths) {
        if (!p) continue;
        const abs = path.resolve(workspace, String(p));
        const rel = path.relative(workspace, abs);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          return { reason: '写入工作区外部路径', summary: abs };
        }
      }
    }
    return null;
  }

  function consumeGrant(tool, fpSource) {
    const fp = makeFingerprint(tool, fpSource);
    const g = grants.get(fp);
    if (!g) return false;
    grants.delete(fp);
    return Date.now() <= g.expiresAt;
  }

  function list() {
    const now = Date.now();
    for (const [k, p] of pending.entries()) {
      if (new Date(p.expiresAt).getTime() < now) pending.delete(k);
    }
    return [...pending.values()].map((p) => ({
      id: p.id,
      tool: p.tool,
      reason: p.reason,
      summary: p.summary,
      summaryLen: p.summaryLen ?? String(p.summary || '').length,
      requireConfirm: !!p.requireConfirm,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
    }));
  }

  function requestApproval({ tool, reason, summary, fpSource, requireConfirm = false, fastWaitMs = 18000, ticketTtlMs = 600000 }) {
    const fpSourceSafe = fpSource ?? summary;
    // 若用户之前已点击过允许并颁发了一次性放行凭证，直接放行
    if (consumeGrant(tool, fpSourceSafe)) {
      return Promise.resolve({ status: 'allowed', via: 'grant' });
    }
    if ((getPanelClients?.() || 0) <= 0) {
      return Promise.resolve({
        status: 'no_panel',
        reason,
        summary,
        message: `高危操作拦截（${reason}）：请先打开右侧「本地工作区」侧栏，再重新执行并在侧栏点击「允许执行」。`,
      });
    }
    const id = 'apr_' + randomUUID().slice(0, 8);
    const fp = makeFingerprint(tool, fpSourceSafe);
    const now = Date.now();
    const item = {
      id,
      fp,
      tool,
      reason,
      summary,
      summaryLen: String(summary || '').length,
      requireConfirm: !!requireConfirm,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ticketTtlMs).toISOString(),
      fastResolved: false,
      fastResolve: null,
      ttlTimer: null,
    };

    item.ttlTimer = setTimeout(() => {
      pending.delete(id);
      pushEvent?.('approval', { action: 'expired', id });
    }, ticketTtlMs);

    pending.set(id, item);
    pushEvent?.('approval', {
      action: 'request',
      item: { id, tool, reason, summary, summaryLen: item.summaryLen, requireConfirm: item.requireConfirm, createdAt: item.createdAt, expiresAt: item.expiresAt },
    });

    return new Promise((resolve) => {
      item.fastResolve = resolve;
      setTimeout(() => {
        if (!item.fastResolved) {
          item.fastResolved = true;
          item.fastResolve = null;
          // 18 秒内未点：先优雅返回 pending，避免触发网页 MCP 超时；横幅继续保留 10 分钟
          resolve({ status: 'pending', id, reason, summary });
        }
      }, fastWaitMs);
    });
  }

  function decide(id, decision, confirmReviewed) {
    pruneResolved();
    const allow = decision === 'allow' || decision === true;
    const item = pending.get(id);
    if (!item) {
      const prior = recentlyResolved.get(id);
      if (prior) {
        if ((prior.decision === 'allow') === allow) {
          return { ok: true, id, decision: prior.decision, mode: 'idempotent' };
        }
        return { ok: false, code: 'already_resolved', error: prior.decision === 'allow' ? '该审批已允许，不能再次拒绝' : '该审批已拒绝，不能再次允许' };
      }
      return { ok: false, code: 'not_found', error: '审批单不存在或已过期' };
    }
    if (allow && item.requireConfirm && !confirmReviewed) {
      return { ok: false, code: 'confirm_required', error: '该命令超过 2000 字符，请先展开查看完整命令并勾选确认后再允许' };
    }
    clearTimeout(item.ttlTimer);
    pending.delete(id);
    rememberResolved(id, allow);
    pushEvent?.('approval', { action: allow ? 'allowed' : 'denied', id });

    if (!item.fastResolved && item.fastResolve) {
      item.fastResolved = true;
      item.fastResolve({ status: allow ? 'allowed' : 'denied', via: 'inline' });
      return { ok: true, id, decision: allow ? 'allow' : 'deny', mode: 'inline' };
    }

    // 快速通道已返回 pending：如果用户点击「允许」，颁发 5 分钟一次性放行凭证并自动唤醒对话继续
    if (allow) {
      grants.set(item.fp, {
        expiresAt: Date.now() + 5 * 60 * 1000,
        reason: item.reason,
        summary: item.summary,
      });
      try { onDelayedAllow?.(item); } catch {}
    }
    return { ok: true, id, decision: allow ? 'allow' : 'deny', mode: 'delayed', wakeText: allow ? (item.wakeText || '') : '' };
  }

  return {
    get enabled() { return enabled; },
    setEnabled,
    detectHighRisk,
    consumeGrant,
    list,
    requestApproval,
    decide,
  };
}
