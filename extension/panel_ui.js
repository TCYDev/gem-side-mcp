// panel_ui.js — 侧栏的图标、文件标记、示意图，以及把工具记录说成人话。只负责画，不发请求。
(function (root) {
  const p = (d, c) => `<path d="${d}"${c ? ` class="${c}"` : ''}/>`;
  const r = (x, y, w, h, rx, c) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"${c ? ` class="${c}"` : ''}/>`;
  const o = (cx, cy, rr, c) => `<circle cx="${cx}" cy="${cy}" r="${rr}"${c ? ` class="${c}"` : ''}/>`;
  const F = (d, fill, extra = '') => `<path d="${d}" fill="${fill}" ${extra}/>`;
  const R = (x, y, w, h, rx, fill, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
  const L = (d, c, w, extra = '') => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;

  // 20 格网格、1.6 线宽；class="d" 的那一块带一层浅色底
  const ICONS = {
    chat: p('M3 5.5A2.5 2.5 0 0 1 5.5 3h9A2.5 2.5 0 0 1 17 5.5v6a2.5 2.5 0 0 1-2.5 2.5H9l-4 3v-3.1A2.5 2.5 0 0 1 3 11.5z', 'd'),
    tunnel: o(10, 10, 7, 'd') + p('M3 10h14M10 3c2.4 2 3.4 4.4 3.4 7s-1 5-3.4 7c-2.4-2-3.4-4.4-3.4-7S7.6 5 10 3z'),
    plug: p('M6 7.5h8V10a4 4 0 0 1-8 0z', 'd') + p('M8 7.5V3.5M12 7.5V3.5M10 14v3'),
    pc: r(2.5, 3.5, 15, 10, 2, 'd') + p('M7 17h6M10 13.5V17'),
    down: p('M5 7.5l5 5 5-5'),
    right: p('M7.5 5l5 5-5 5'),
    back: p('M12.5 4.5L7 10l5.5 5.5'),
    gear: o(10, 10, 2.6, 'd') + p('M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M15.3 4.7l-1.4 1.4M6.1 13.9l-1.4 1.4') + o(10, 10, 5.4),
    sync: p('M16.5 10a6.5 6.5 0 1 1-2-4.7M16.5 3v3.5H13'),
    eye: p('M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z', 'd') + o(10, 10, 2.3),
    folder: p('M2.5 6A1.5 1.5 0 0 1 4 4.5h3.6l1.8 2H16A1.5 1.5 0 0 1 17.5 8v6.5A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z', 'd'),
    unlock: r(4, 9, 12, 8, 2, 'd') + p('M7 9V6.2a3 3 0 0 1 5.9-.8'),
    steps: p('M3 5.5l1.3 1.3L6.8 4M3 12.5l1.3 1.3 2.5-2.8M10 5.5h7M10 13h7'),
    shield: p('M10 2.5l6 2.2v4.6c0 4-2.6 6.6-6 8.2-3.4-1.6-6-4.2-6-8.2V4.7z', 'd') + p('M7.4 9.8l1.9 1.9 3.4-3.7'),
    bolt: p('M11 2.5L4.5 11.5H10l-1 6 6.5-9H10z', 'd'),
    alarm: o(10, 11, 6, 'd') + p('M10 8v3.2l2 1.3M4 3.5L2.3 5.2M16 3.5l1.7 1.7'),
    web: r(2.5, 3.5, 15, 13, 2.5, 'd') + p('M2.5 7.5h15M5.3 5.5h.01M7.6 5.5h.01'),
    pack: p('M12 4.5L16.5 9 12 13.5M16.5 9H8a4.5 4.5 0 0 0-4.5 4.5v2'),
    clip: r(4, 4, 12, 13.5, 2, 'd') + p('M7.5 4V2.5h5V4M7.5 9h5M7.5 12.5h3'),
    plus: p('M3 5.5A2.5 2.5 0 0 1 5.5 3h9A2.5 2.5 0 0 1 17 5.5v6a2.5 2.5 0 0 1-2.5 2.5H9l-4 3v-3.1A2.5 2.5 0 0 1 3 11.5z', 'd') + p('M10 6.2v4.6M7.7 8.5h4.6'),
    copy: r(7, 7, 10, 10, 2, 'd') + p('M13 4.5A1.5 1.5 0 0 0 11.5 3h-7A1.5 1.5 0 0 0 3 4.5v7A1.5 1.5 0 0 0 4.5 13'),
    code: p('M6.5 6L2.5 10l4 4M13.5 6l4 4-4 4M11.3 4.5L8.7 15.5'),
    image: r(3, 3.5, 14, 13, 2.5, 'd') + o(7.3, 7.8, 1.3) + p('M17 12.5l-3.5-3.5L6 16.5'),
    at: o(10, 10, 3, 'd') + p('M13 7v4a2 2 0 0 0 4 0v-1a7 7 0 1 0-2.8 5.6'),
    retry: p('M3.5 10a6.5 6.5 0 1 0 2-4.7M3.5 3v3.5H7'),
    find: o(9, 9, 5.5) + p('M13.2 13.2L17 17'),
    open: p('M8 4.5H5A1.5 1.5 0 0 0 3.5 6v9A1.5 1.5 0 0 0 5 16.5h9a1.5 1.5 0 0 0 1.5-1.5v-3M11.5 3.5h5v5M16.5 3.5L9.5 10.5'),
    send: p('M17 3L9 11M17 3l-5 14-3-6-6-3z', 'd'),
    quote: p('M4 6h12M4 10h8M4 14h5'),
    term: p('M4 6l4 4-4 4M10.5 14.5H16'),
    pen: p('M12.8 4.2l3 3L7.5 15.5 4 16l.5-3.5z', 'd'),
    book: p('M5 3h7l3.5 3.5V17H5z', 'd') + p('M7.8 9.5h4.7M7.8 12.5h4.7'),
    run: p('M2.5 10h3.3L8 4l4 12 2.2-6h3.3'),
    box: p('M10 2.7l6.3 3.5v7.6L10 17.3l-6.3-3.5V6.2z', 'd') + p('M3.9 6.3L10 9.7l6.1-3.4M10 9.7v7.5'),
    diff: r(3.5, 3, 13, 14, 2, 'd') + p('M10 6v4M8 8h4M8 13.3h4'),
    goal: o(10, 10, 7) + o(10, 10, 3, 'd'),
    ok: p('M4.5 10.5l3.5 3.5 7.5-8'),
    x: p('M5.5 5.5l9 9M14.5 5.5l-9 9'),
    warn: p('M10 3l7.5 13h-15z', 'd') + p('M10 8v3.5M10 13.7h.01'),
    trash: p('M5 6.5h10l-.8 9a1.5 1.5 0 0 1-1.5 1.5H7.3a1.5 1.5 0 0 1-1.5-1.5z', 'd') + p('M3.5 6.5h13M8 6.5V4.5A1 1 0 0 1 9 3.5h2a1 1 0 0 1 1 1v2'),
  };

  const icon = (name, cls) => `<svg class="ico${cls ? ' ' + cls : ''}" viewBox="0 0 20 20" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- 头部示意图：对话窗口 + 停靠在旁边的侧栏，跟着连接状态变 ----------
  // broken: '' 正常；'chat' / 'tunnel' 两个窗口被拉开；'mcp' 侧栏只剩虚线框
  function picture(broken, live) {
    const off = broken === 'mcp';
    const apart = !!broken && !off;
    const w = apart ? 62 : 92;
    const bar = (x, y, len, cls) => R(x, y, len, 3, 1.5, 'var(--a-line)', cls ? `class="${cls}"` : '');
    const win = R(1.5, 6.5, w, 50, 8, 'var(--a-win)')
      + F(`M1.5 17.5v-3a8 8 0 0 1 8-8h${w - 16}a8 8 0 0 1 8 8v3z`, 'var(--a-bar)')
      + [9.5, 14.7, 19.9].map((x) => `<circle cx="${x}" cy="12" r="1.5" fill="var(--a-line)"/>`).join('')
      + R(27, 9.7, apart ? 26 : 36, 4.6, 2.3, 'var(--a-win)')
      + R(1.5, 6.5, w, 50, 8, 'none', 'stroke="var(--a-edge)"')
      + R(apart ? 33 : 45, 22, 25, 8, 4, 'var(--a-bub)')
      + '<circle cx="12.5" cy="37" r="3.2" fill="var(--a-bub)"/>'
      + bar(20, 35.5, apart ? 34 : 44) + bar(20, 41.5, apart ? 38 : 50) + bar(20, 47.5, apart ? 22 : 30, live ? 'a-type' : '');
    const row = (y, len) => F(`M83 ${y + 1.2}a1 1 0 0 1 1-1h2.2l1 1.1h3.3a1 1 0 0 1 1 1v3.4a1 1 0 0 1-1 1H84a1 1 0 0 1-1-1z`, 'var(--fold2)') + R(95, y + 2.2, len, 2.6, 1.3, 'var(--a-pline)');
    const panel = '<g class="a-pan">' + R(76.5, 1.5, 42, 60, 8, 'var(--a-pan)', 'stroke="var(--a-pan)"')
      + `<circle cx="85.5" cy="10" r="2.5" fill="var(${apart ? '--a-bad' : '--a-ok'})"/>` + R(91, 8.7, 18, 2.6, 1.3, 'var(--a-pline)')
      + row(17.5, 15) + row(27, 10) + R(82, 38.5, 31, 17, 4.5, 'var(--a-term)')
      + L('M87 43.5l3.2 3.2-3.2 3.2', 'var(--a-tink)', 1.7) + R(93.5, 48.8, 7, 1.7, 0.85, 'var(--a-tink)', live ? 'class="a-cur"' : '') + '</g>';
    const gone = R(82.5, 2.5, 38, 58, 8, 'none', 'stroke="var(--a-line)" stroke-width="1.3" stroke-dasharray="3 3.5"')
      + L('M103.5 28.5l6.5 6.5M110 28.5l-6.5 6.5', 'var(--a-x)', 2);
    const gap = `<circle cx="${w + 5.5}" cy="32" r="1.4" fill="var(--a-x)"/><circle cx="${w + 10.5}" cy="32" r="1.4" fill="var(--a-x)"/>`;
    return `<svg class="duo" viewBox="0 0 122 64" aria-hidden="true">${off ? gone + win : win + (apart ? gap : '') + panel}</svg>`;
  }

  // ---------- 文件标记 ----------
  const FOLDER = '<svg width="22" height="18" viewBox="0 0 24 20" aria-hidden="true">'
    + F('M1 4.5A2.5 2.5 0 0 1 3.5 2h5.2l2.5 2.7h9.3A2.5 2.5 0 0 1 23 7.2v8.3A2.5 2.5 0 0 1 20.5 18h-17A2.5 2.5 0 0 1 1 15.5z', 'var(--fold1)')
    + F('M1 9.2A2.2 2.2 0 0 1 3.2 7h17.6A2.2 2.2 0 0 1 23 9.2v6.3a2.5 2.5 0 0 1-2.5 2.5h-17A2.5 2.5 0 0 1 1 15.5z', 'var(--fold2)')
    + F('M1 9.2A2.2 2.2 0 0 1 3.2 7h17.6A2.2 2.2 0 0 1 23 9.2v.8a2.2 2.2 0 0 0-2.2-2.2H3.2A2.2 2.2 0 0 0 1 10z', '#fff', 'opacity=".45"') + '</svg>';
  const MARKS = {
    web: ['web', L('M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5', 'currentColor', 1.7)],
    csv: ['data', R(2, 3, 12, 10, 1.5, 'currentColor', 'fill-opacity=".2"') + L('M2.8 3h10.4a.8.8 0 0 1 .8.8v8.4a.8.8 0 0 1-.8.8H2.8a.8.8 0 0 1-.8-.8V3.8a.8.8 0 0 1 .8-.8zM2 6.3h12M6.5 6.3V13', 'currentColor', 1.3)],
    json: ['data', L('M6 3C3.8 3 5.3 7.2 2.8 8 5.3 8.8 3.8 13 6 13M10 3c2.2 0 .7 4.2 3.2 5-2.5.8-1 5-3.2 5', 'currentColor', 1.5)],
    md: ['doc', L('M1.8 11.5v-7l3 3.6 3-3.6v7M12 4.5v6.6M9.9 9.2l2.1 2.2 2.1-2.2', 'currentColor', 1.5)],
    img: ['img', R(2, 3, 12, 10, 2, 'currentColor', 'fill-opacity=".2"') + F('M2.5 12l3.7-4.2 2.6 2.7 1.7-1.6 3 3.1a1.5 1.5 0 0 1-1.2.8H3.7a1.5 1.5 0 0 1-1.2-.8z', 'currentColor') + '<circle cx="10.6" cy="6" r="1.2" fill="currentColor"/>'],
    video: ['img', R(1.8, 3, 12.4, 10, 2, 'currentColor', 'fill-opacity=".2"') + F('M6.5 5.6l4 2.4-4 2.4z', 'currentColor')],
    audio: ['data', L('M6 11.5V4l6-1.3v7.5', 'currentColor', 1.5) + '<circle cx="4.4" cy="11.6" r="1.8" fill="currentColor"/><circle cx="10.4" cy="10.3" r="1.8" fill="currentColor"/>'],
    pdf: ['pdf', F('M4 1.8h5.2L13 5.6v8a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8v-11a.8.8 0 0 1 .8-.8z', 'currentColor', 'fill-opacity=".2"') + L('M5.5 11.5c2-1.4 2.7-3.7 2.5-5.3 0 2.3 1.3 3.8 2.8 4-1.8-.1-3.7.3-5.3 1.3z', 'currentColor', 1.2)],
    office: ['doc', F('M4 1.8h5.2L13 5.6v8a.8.8 0 0 1-.8.8H4a.8.8 0 0 1-.8-.8v-11a.8.8 0 0 1 .8-.8z', 'currentColor', 'fill-opacity=".2"') + L('M5.8 7.5h4.7M5.8 10.5h4.7', 'currentColor', 1.4)],
    txt: ['doc', L('M3 4.5h10M3 8h10M3 11.5h6', 'currentColor', 1.5)],
    box: ['doc', L('M8 2l5.3 3v6L8 14l-5.3-3V5zM2.9 5.2L8 8l5.1-2.8M8 8v5.8', 'currentColor', 1.3)],
  };
  const EXT_MARK = {
    html: 'web', htm: 'web', css: 'web', js: 'web', mjs: 'web', cjs: 'web', ts: 'web', tsx: 'web', jsx: 'web', py: 'web', sh: 'web', ps1: 'web', bat: 'web', cmd: 'web', java: 'web', c: 'web', cpp: 'web', h: 'web', go: 'web', rs: 'web', php: 'web', rb: 'web', vue: 'web', sql: 'web',
    csv: 'csv', tsv: 'csv', xls: 'csv', xlsx: 'csv', ods: 'csv', json: 'json', jsonl: 'json', yaml: 'json', yml: 'json', xml: 'json', toml: 'json',
    md: 'md', markdown: 'md', pdf: 'pdf', doc: 'office', docx: 'office', ppt: 'office', pptx: 'office', odt: 'office', rtf: 'office',
    png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', bmp: 'img', svg: 'img', ico: 'img', tif: 'img', tiff: 'img',
    mp4: 'video', webm: 'video', mov: 'video', mkv: 'video', m4v: 'video', mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', flac: 'audio', aac: 'audio',
    zip: 'box', rar: 'box', '7z': 'box', gz: 'box', tar: 'box', exe: 'box', msi: 'box', dll: 'box',
  };
  const KIND_MARK = { image: 'img', video: 'video', pdf: 'pdf', office: 'office', text: 'txt', web: 'web' };
  function fileMark(name, kind) {
    if (kind === 'dir') return `<span class="g">${FOLDER}</span>`;
    const base = String(name || '').split(/[\\/]/).pop();
    const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '';
    const [tone, body] = MARKS[EXT_MARK[ext] || KIND_MARK[kind] || (kind === 'other' ? 'box' : 'txt')];
    return `<span class="g m-${tone}"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">${body}</svg></span>`;
  }
  // 文件名正常显示，扩展名调淡
  function fileName(name) {
    const s = String(name || '');
    const k = s.lastIndexOf('.');
    return k > 0 && s.length - k <= 9 ? `${esc(s.slice(0, k))}<i>${esc(s.slice(k))}</i>` : esc(s);
  }

  // ---------- 目标的圆环 ----------
  function ring(fraction, color) {
    const c = 2 * Math.PI * 25;
    const f = Math.max(0, Math.min(1, Number(fraction) || 0));
    return '<svg viewBox="0 0 58 58" aria-hidden="true"><circle cx="29" cy="29" r="25" fill="none" stroke="var(--sub2)" stroke-width="5"/>'
      + (f > 0 ? `<circle cx="29" cy="29" r="25" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 29 29)"/>` : '') + '</svg>';
  }

  // ---------- 工具记录：把工具名和参数说成人话 ----------
  // 桥只保留参数的前 200 个、结果的前 180 个字符，JSON 常常是断的，所以按字段名取值，不强求能整段解析。
  function pick(raw, name) {
    const m = new RegExp('"' + name + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)').exec(String(raw || ''));
    if (!m) return '';
    try { return JSON.parse('"' + m[1].replace(/[\u0000-\u001f]/g, ' ').replace(/\\u[0-9a-fA-F]{0,3}$/, '') + '"'); } catch { return m[1]; }
  }
  function pickNum(raw, name) {
    const m = new RegExp('"' + name + '"\\s*:\\s*(-?\\d+)').exec(String(raw || ''));
    return m ? Number(m[1]) : null;
  }
  function pickList(raw, name) {
    const m = new RegExp('"' + name + '"\\s*:\\s*\\[([^\\]]*)').exec(String(raw || ''));
    return m ? [...m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1].replace(/\\\\/g, '\\')) : [];
  }
  const firstLine = (s) => (String(s || '').split(/\r?\n/).find((x) => x.trim()) || '').trim();
  const lastLine = (s) => (String(s || '').trim().split(/\r?\n/).filter((x) => x.trim()).pop() || '').trim();
  const baseName = (s) => String(s || '').split(/[\\/]/).filter(Boolean).pop() || String(s || '');

  function describeTool(it, L10n) {
    const T = L10n || ((zh) => zh);
    const a = it.args || '';
    const r = it.result || '';
    const files = (n) => T(`${n} 个文件`, n === 1 ? '1 file' : `${n} files`);
    const names = (list) => list.slice(0, 2).map(baseName).join(T('、', ', ')) + (list.length > 2 ? T(' 等', '…') : '');
    const path = pick(a, 'path');
    const out = { icon: 'plug', title: it.tool || T('工具', 'Tool'), detail: '', state: it.ok ? 'ok' : 'bad', error: it.ok ? '' : String(it.error || '') };
    const set = (ic, title, detail) => { out.icon = ic; out.title = title; out.detail = detail || ''; };
    switch (it.tool) {
      case 'run_cmd': {
        const py = pick(a, 'python_code');
        const js = pick(a, 'node_code');
        const bg = /"background"\s*:\s*true/.test(a);
        set('term', bg ? T('后台运行', 'Run in background') : py ? T('运行 Python', 'Run Python') : js ? T('运行 Node', 'Run Node') : T('运行命令', 'Run command'), firstLine(pick(a, 'cmd') || py || js));
        const code = pickNum(r, 'exit_code');
        if (it.ok && code) {
          out.state = 'bad';
          out.error = /"timed_out"\s*:\s*true/.test(r) ? T('超时，已停止', 'Timed out and stopped') : lastLine(pick(r, 'stderr') || pick(r, 'stdout')) || T('退出码 ' + code, 'Exit code ' + code);
        }
        break;
      }
      case 'fs_read_batch': {
        const list = pickList(a, 'paths');
        set('book', T('读取 ', 'Read ') + files(pickNum(r, 'count') || list.length || 1), names(list));
        break;
      }
      case 'fs_write_batch': {
        const n = pickNum(r, 'count') || 1;
        set('pen', T('写入 ', 'Write ') + files(n), path + (n > 1 ? T(' 等', '…') : ''));
        break;
      }
      case 'fs_edit_file': {
        const n = pickNum(r, 'replaced');
        set('pen', T('修改文件', 'Edit file') + (n ? T(`，${n} 处`, `, ${n} change${n > 1 ? 's' : ''}`) : ''), path);
        break;
      }
      case 'fs_manage': {
        const act = pick(a, 'action');
        const dest = pick(a, 'dest');
        const label = { mkdir: T('新建文件夹', 'New folder'), move: T('移动', 'Move'), copy: T('复制', 'Copy'), delete: T('删除', 'Delete') }[act] || T('整理文件', 'Manage files');
        set(act === 'copy' ? 'copy' : act === 'delete' ? 'trash' : 'folder', label, path + (dest ? ' → ' + dest : ''));
        break;
      }
      case 'search_files': {
        const n = pickNum(r, 'total_matches') ?? pickNum(r, 'total') ?? pickNum(r, 'count');
        set('find', T('搜索', 'Search') + (n == null ? '' : n ? T(`，找到 ${n} 处`, `, ${n} found`) : T('，没有找到', ', nothing found')), pick(a, 'query'));
        break;
      }
      case 'open_file': set('open', T('打开文件', 'Open file'), path); break;
      case 'show_in_panel': set('eye', T('在侧栏显示', 'Show in panel'), path || pick(a, 'url')); break;
      case 'preview_grid': set('image', T('拼图预览', 'Preview grid'), names(pickList(a, 'inputs'))); break;
      case 'push_image_to_gemini': set('send', T('把图片发给对话', 'Send images to chat'), names(pickList(a, 'paths'))); break;
      case 'harvest_gemini_images': set('image', T('保存生成的图', 'Save generated images'), pick(a, 'out_dir') || names(pickList(r, 'saved'))); break;
      case 'capture_screenshot': set('image', pick(a, 'mode') === 'tab' ? T('截取标签页', 'Capture tab') : T('截取屏幕', 'Capture screen'), pick(r, 'path')); break;
      case 'wake_gemini': set('alarm', T('叫醒对话', 'Wake the chat'), firstLine(pick(a, 'text'))); break;
      case 'add_goal': set('goal', T('建立目标', 'Add goal'), pick(a, 'title')); break;
      case 'update_goal': set('goal', T('更新目标', 'Update goal'), pick(a, 'title') || pick(r, 'title')); break;
      case 'complete_goal': set('goal', T('完成目标', 'Complete goal'), pick(a, 'title') || pick(r, 'title')); break;
      case 'list_goals': set('goal', T('查看目标', 'List goals')); break;
      case 'get_panel_state': set('eye', T('查看侧栏状态', 'Check panel state')); break;
      case 'sidecar_guide': set('book', T('查看使用说明', 'Read the guide')); break;
      default: break;
    }
    if (it.ok && /^(?:等待侧栏审批|Awaiting Side Panel approval)$/.test(r)) out.state = 'wait';
    if (/^用户拒绝了高危操作|^The user denied/.test(out.error)) { out.state = 'deny'; out.error = ''; }
    return out;
  }

  // ---------- 审批单里的命令：把危险的那一段标出来（只是提示，判定以桥为准） ----------
  const HOT = /\brm\s+-[a-zA-Z]*[rf][a-zA-Z]*|\bRemove-Item\b|\b(?:del|erase)\s+(?:\/[a-zA-Z]\s*)+|\b(?:rd|rmdir)\s+(?:\/[a-zA-Z]\s*)+|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-zA-Z]*|\bgit\s+push\b[^\n]*?(?:--force|\s-f)\b|\b(?:shutdown|restart-computer|diskpart|bcdedit)\b|\breg\s+delete\b|\bshutil\.rmtree\b|\bos\.(?:remove|unlink)\b|\bfs\.(?:rmSync|unlinkSync)\b|\bfsp\.rm\b/gi;
  function markCommand(text) {
    const s = String(text || '');
    let html = '';
    let at = 0;
    for (const m of s.matchAll(HOT)) {
      html += esc(s.slice(at, m.index)) + '<mark>' + esc(m[0]) + '</mark>';
      at = m.index + m[0].length;
    }
    return html + esc(s.slice(at));
  }

  // ---------- 表格预览（CSV / TSV 的开头一段） ----------
  function parseTable(text, sep, maxRows) {
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    const s = String(text || '').replace(/^\ufeff/, '');
    for (let i = 0; i < s.length && rows.length < maxRows; i++) {
      const c = s[i];
      if (quoted) {
        if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
      } else if (c === '"' && !cell) quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += c;
    }
    if (rows.length < maxRows && (cell || row.length)) { row.push(cell); rows.push(row); }
    return rows;
  }

  // ---------- 设置里的浅色 / 深色小样 ----------
  function themeThumb(dark) {
    const [b, h, hl, on, p1, g, m, w, l] = dark
      ? ['#111416', '#191e21', '#32383c', '#eaedef', '#89cad6', '#1b1f22', '#1f4248', '#50301f', '#272d31']
      : ['#fff', '#e9eef1', '#cfd5d9', '#21272c', '#105e6a', '#eff3f5', '#c4e5eb', '#ffdec5', '#e1e7eb'];
    return '<svg viewBox="0 0 160 92" aria-hidden="true">' + R(0, 0, 160, 92, 0, b) + R(0, 0, 160, 32, 0, h) + R(10, 9, 44, 6, 3, on) + R(112, 7, 26, 18, 3, hl) + R(130, 5, 14, 22, 3, p1)
      + L('M12 23h50', dark ? '#6ba887' : '#5b9c7a', 2) + `<circle cx="12" cy="23" r="3" fill="${p1}"/><circle cx="62" cy="23" r="3" fill="${p1}"/>`
      + R(10, 41, 42, 12, 4, m) + R(57, 41, 42, 12, 4, g) + R(104, 41, 42, 12, 4, w) + R(10, 62, 96, 5, 2.5, l) + R(10, 73, 120, 5, 2.5, l) + R(10, 84, 72, 5, 2.5, l) + '</svg>';
  }

  root.GscUI = { icon, esc, picture, fileMark, fileName, ring, describeTool, markCommand, parseTable, themeThumb };
})(typeof globalThis !== 'undefined' ? globalThis : this);
