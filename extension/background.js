// 后台：侧栏开关、桥代理、目标提醒、对话统计中转
async function getBridgeCfg() {
  try {
    const s = await chrome.storage.local.get(['gscApiBase', 'gscToken']);
    let base = String(s.gscApiBase || 'http://127.0.0.1:8769').replace(/\/$/, '');
    if (base === 'http://127.0.0.1:8768') base = 'http://127.0.0.1:8769';
    return { api: base + '/api', token: String(s.gscToken || '').trim() };
  } catch {
    return { api: 'http://127.0.0.1:8769/api', token: '' };
  }
}

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

let bgLang = 'zh';
function bgT(zh, en) { return bgLang === 'en' ? en : zh; }
function syncActionTitle(lang) {
  bgLang = lang === 'en' ? 'en' : 'zh';
  try {
    const title = bgLang === 'en' ? 'Open GemSideMCP local workspace' : '打开 GemSideMCP 本地工作区';
    const p = chrome.action.setTitle({ title });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) {}
}
try {
  chrome.storage.local.get(['gscLang']).then((s) => syncActionTitle(s && s.gscLang === 'en' ? 'en' : 'zh')).catch(() => {});
} catch (e) {}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes && changes.gscLang) {
    syncActionTitle(changes.gscLang.newValue === 'en' ? 'en' : 'zh');
  }
});

// —— Tailscale 隧道的浏览器生命周期心跳 ——
// 只有当前浏览器会话里用户打开过侧栏（active=true）且心跳持续时，桥才会托管隧道。
const TUNNEL_ALARM = 'tunnel-heartbeat';
function tunnelSession() {
  return chrome.storage.session.get('gscTunnelSession').then((s) => s.gscTunnelSession || null).catch(() => null);
}
async function tunnelHeartbeat() {
  try {
    const { api, token } = await getBridgeCfg();
    if (!token) return;
    let st = await tunnelSession();
    if (!st) {
      st = { sessionId: crypto.randomUUID(), active: false };
      await chrome.storage.session.set({ gscTunnelSession: st }).catch(() => {});
    }
    await fetch(api + '/tunnel/heartbeat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gsc-token': token },
      body: JSON.stringify({ sessionId: st.sessionId, active: !!st.active }),
    }).catch(() => {});
  } catch {}
}
async function activateTunnel() {
  let st = await tunnelSession();
  if (!st) st = { sessionId: crypto.randomUUID(), active: false };
  st.active = true;
  await chrome.storage.session.set({ gscTunnelSession: st }).catch(() => {});
  await tunnelHeartbeat();
}

function pickGeminiTab(tabs, wakeTarget) {
  const list = (tabs || []).filter((t) => (t.url || '').includes('gemini.google.com'));
  if (!list.length) return null;
  const target = String(wakeTarget || '').trim();
  if (target && target !== '@latest') {
    const needle = target.toLowerCase();
    return list.find((t) => (t.url || '').toLowerCase().includes(needle) || (t.title || '').toLowerCase().includes(needle)) || null;
  }
  const active = list.find((t) => t.active);
  if (active) return active;
  return list.slice().sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0] || null;
}

async function bridge(action, path) {
  const { api, token } = await getBridgeCfg();
  if (!token) throw new Error('Token not configured');
  const qs = new URLSearchParams({ path });
  const r = await fetch(`${api}/${action}?${qs}`, { headers: { 'x-gsc-token': token } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

// —— 目标提醒：每分钟检查一次待提醒队列，弹系统通知并确认 ——
try { Promise.resolve(chrome.alarms.create('goal-check', { periodInMinutes: 1 })).catch(() => {}); } catch {}
try { Promise.resolve(chrome.alarms.create('tunnel-heartbeat', { periodInMinutes: 1 })).catch(() => {}); } catch {}
chrome.runtime.onInstalled.addListener(() => {
  try { Promise.resolve(chrome.alarms.create('goal-check', { periodInMinutes: 1 })).catch(() => {}); } catch {}
  try { Promise.resolve(chrome.alarms.create('tunnel-heartbeat', { periodInMinutes: 1 })).catch(() => {}); } catch {}
});

// 扩展重载后已打开的 Gemini 页内容脚本会失联，这里主动重注入一次
function reinjectContentScripts() {
  return new Promise((resolve) => {
    try {
      chrome.tabs.query({ url: 'https://gemini.google.com/*' }, (tabs) => {
        const qErr = chrome.runtime.lastError;
        if (qErr) return resolve({ ok: false, error: qErr.message || String(qErr) });
        const list = tabs || [];
        if (!list.length) return resolve({ ok: false, error: 'no_gemini_tab' });
        let pending = list.length;
        const errors = [];
        let expected = '';
        try { expected = chrome.runtime.getManifest().version || ''; } catch {}
        const finish = () => {
          if (--pending !== 0) return;
          resolve({ ok: errors.length === 0, tabs: list.length, errors });
        };
        for (const t of list) {
          (async () => {
            try {
              // Force the old tab script to tear down before injecting the new
              // version. Chrome may keep the previous isolated world alive
              // across an extension reload, and its stale guard would
              // otherwise swallow the fresh content.js.
              await chrome.scripting.executeScript({
                target: { tabId: t.id },
                func: () => {
                  try { window.__gscForceReload = true; } catch (e) {}
                  try { if (typeof window.__gscContentCleanup === 'function') window.__gscContentCleanup(); } catch (e) {}
                  try { window.__gscContentLoaded = false; } catch (e) {}
                },
              });
              await chrome.scripting.executeScript({ target: { tabId: t.id }, files: ['gemini-selectors.js', 'content.js'] });
              const pong = await new Promise((res) => {
                chrome.tabs.sendMessage(t.id, { type: 'gsc-ping' }, (r) => {
                  const err = chrome.runtime.lastError;
                  res(err ? null : r);
                });
              });
              if (!pong || !pong.ok) errors.push('content script did not answer gsc-ping');
              else if (expected && pong.version && pong.version !== expected) errors.push('content script version mismatch: ' + pong.version + ' != ' + expected);
            } catch (e) {
              errors.push(String((e && e.message) || e));
            }
            finish();
          })();
        }
      });
    } catch (e) {
      resolve({ ok: false, error: String((e && e.message) || e) });
    }
  });
}
chrome.runtime.onInstalled.addListener(() => { setTimeout(reinjectContentScripts, 1500); });
chrome.runtime.onStartup.addListener(() => { setTimeout(reinjectContentScripts, 1500); });
chrome.runtime.onStartup.addListener(() => { setTimeout(() => { tunnelHeartbeat(); }, 2000); });

async function runGoalCheck() {
  try {
    const { api, token } = await getBridgeCfg();
    if (!token) return;
    let isEn = false;
    try { const st = await chrome.storage.local.get(['gscLang']); isEn = !!(st && st.gscLang === 'en'); } catch {}
    const langHeader = isEn ? 'en' : 'zh';
    const r = await fetch(`${api}/reminders`, { headers: { 'x-gsc-token': token, 'x-gsc-lang': langHeader } });
    if (!r.ok) return;
    const j = await r.json();
    const items = j.items || [];
    if (!items.length) return;
    let permMode = 'read';
    try {
      const pr = await fetch(`${api}/permission`, { headers: { 'x-gsc-token': token, 'x-gsc-lang': langHeader } });
      if (pr.ok) permMode = (await pr.json()).mode || 'read';
    } catch {}
    for (const g of items) {
      if (g.wakeText && permMode !== 'read') {
        try {
          const tabs = await chrome.tabs.query({});
          const target = pickGeminiTab(tabs, g.wakeTarget);
          if (target) {
            await new Promise((resolve) => {
              chrome.tabs.sendMessage(target.id, { type: 'gsc-send-text', text: g.wakeText }, () => {
                void chrome.runtime.lastError;
                resolve();
              });
            });
          }
        } catch (e) {}
      }
      try {
        await chrome.notifications.create('goal-' + g.id + '-' + Date.now(), {
          type: 'basic',
          iconUrl: 'icon128.png',
          title: isEn ? 'Goal reminder' : '目标提醒',
          message: g.title || (isEn ? '(no title)' : '(无标题)'),
          contextMessage: isEn ? 'This goal is still active' : '该目标仍在进行中',
          priority: 2,
        });
      } catch (e) {}
    }
    await fetch(`${api}/reminders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-gsc-token': token, 'x-gsc-lang': langHeader },
      body: JSON.stringify({ ids: items.map((i) => i.id) }),
    });
  } catch (e) {}
}

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'goal-check') runGoalCheck().catch(() => {});
  if (a.name === TUNNEL_ALARM) tunnelHeartbeat();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'gsc-reinject') {
    reinjectContentScripts().then((r) => sendResponse(r)).catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }
  if (msg && msg.type === 'gsc-tunnel-activate') {
    activateTunnel().then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }
  if (msg && msg.type === 'gsc-quota-relay') {
    chrome.tabs.query({}, (all) => {
      const list = (all || []).filter((t) => (t.url || '').includes('gemini.google.com'));
      if (!list.length) { sendResponse({ ok: false, error: bgT('没有 Gemini 标签页', 'No Gemini tab found') }); return; }
      const ordered = list.slice().sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
      let i = 0;
      const tryNext = () => {
        if (i >= ordered.length) { sendResponse({ ok: false, error: bgT('内容脚本未响应（刷新 Gemini 页面）', 'Content script did not respond (refresh the Gemini tab)') }); return; }
        const t = ordered[i++];
        chrome.tabs.sendMessage(t.id, { type: 'gsc-quota-fetch' }, (res) => {
          if (chrome.runtime.lastError || !res) return tryNext();
          sendResponse(res);
        });
      };
      tryNext();
    });
    return true;
  }

  if (!msg) return;

  // 对话规模统计中转（找任一能响应的 Gemini 标签）
  if (msg.type === 'gsc-conv-relay') {
    chrome.tabs.query({}, (all) => {
      const list = (all || []).filter((t) => (t.url || '').includes('gemini.google.com'));
      if (!list.length) { sendResponse({ ok: false, error: bgT('没有 Gemini 标签页', 'No Gemini tab found') }); return; }
      const ordered = list.slice().sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0));
      let i = 0;
      const tryNext = () => {
        if (i >= ordered.length) { sendResponse({ ok: false, error: bgT('内容脚本未注入（刷新 Gemini 页面）', 'Content script not injected (refresh the Gemini tab)') }); return; }
        const t = ordered[i++];
        chrome.tabs.sendMessage(t.id, { type: 'gsc-conv-stats' }, (res) => {
          if (chrome.runtime.lastError || !res) return tryNext();
          sendResponse(res);
        });
      };
      tryNext();
    });
    return true;
  }

  // 侧栏可能还在加载：发送失败（无接收端 / 扩展重载后 No SW）时静默重试，避免未处理的 Promise 拒绝
  function sendShowPathWithRetry(path, tries = 8) {
    try {
      chrome.runtime.sendMessage({ type: 'gsc-show-path', path }).catch(() => {
        if (tries > 0) setTimeout(() => sendShowPathWithRetry(path, tries - 1), 400);
      });
    } catch {}
  }

  // 对话里的路径点击：默认进侧栏，Ctrl=定位，Alt=打开
  if (msg.type === 'gsc-click') {
    if (msg.action === 'preview') {
      chrome.runtime.sendMessage({ type: 'gsc-show-path', path: msg.path }, () => {
        if (chrome.runtime.lastError) {
          const lastErr = chrome.runtime.lastError.message || 'side panel unavailable';
          try {
            chrome.sidePanel.open({ windowId: sender.tab && sender.tab.windowId }).then(() => {
              setTimeout(() => sendShowPathWithRetry(msg.path), 800);
            }).catch(() => {});
          } catch (e) {}
          sendResponse({ ok: false, error: lastErr });
          return;
        }
        sendResponse({ ok: true });
      });
      return true;
    }
    bridge(msg.action === 'open' ? 'open' : 'reveal', msg.path)
      .then((j) => sendResponse({ ok: true, data: j }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }

  if (msg.type !== 'gsc-action') return;
  bridge(msg.action === 'open' ? 'open' : 'reveal', msg.path)
    .then((j) => sendResponse({ ok: true, data: j }))
    .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
