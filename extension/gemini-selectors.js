// Central Gemini Web DOM selector registry.
// Loaded in the content script before content.js, in the Side Panel before
// enhancements_ui.js, and passed into page-injected functions as `sel`.
// Each list is ordered: the first selector with matches wins, later entries
// are fallbacks for Gemini UI rollouts.
(function (root) {
  const GEMINI_SELECTORS = {
    // Gemini serves both the legacy Angular chat custom elements and the React
    // rewrite (sections with data-test-id) to different accounts.
    user: ['user-query', 'section[data-test-id="user-query"]', 'section[data-testid="user-query"]', '.user-query-container', '.user-query'],
    model: ['model-response', 'section[data-test-id="model-response"]', 'section[data-testid="model-response"]', '.model-response-container', '.response-content', 'message-content', '.message-content', 'main.chat-app article', 'article'],
    queryText: ['.query-text', '.query-text-line'],
    modelText: ['section[data-test-id="model-response"] .markdown', 'section[data-testid="model-response"] .markdown', '.model-response-text', '.response-content', 'message-content'],
    editor: [
      'div.ql-editor[role="textbox"]',
      'rich-textarea [contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
      '.ql-editor[contenteditable="true"]',
      '.ql-editor',
      '[role="textbox"]',
      'div[contenteditable="true"]',
      '[contenteditable="true"]',
      'textarea',
    ],
    attachments: [
      'uploader-file-preview',
      '[data-test-id*="file-preview"]',
      '.file-preview-wrapper',
      '.file-preview-container',
      'img.gem-attachment-style-img',
      'mat-chip-row',
      '.uploaded-file-chip',
      'file-preview',
    ],
    stopButton: ['button[aria-label*="Stop"]', 'button[aria-label*="停止"]'],
    sendButton: ['button.send-button', 'button[aria-label*="Send"]', 'button[aria-label*="发送"]'],
  };

  function gscRoots(rootEl = document) {
    const roots = [rootEl];
    const visit = (root) => {
      let els = [];
      try { els = Array.from(root.querySelectorAll('*')); } catch {}
      for (const el of els) {
        if (el.shadowRoot) {
          roots.push(el.shadowRoot);
          visit(el.shadowRoot);
        }
      }
    };
    // Include the search root's own shadow tree before walking descendants.
    if (rootEl && rootEl.shadowRoot) {
      roots.push(rootEl.shadowRoot);
      visit(rootEl.shadowRoot);
    }
    visit(rootEl);
    return roots;
  }

  function gscAll(list, rootEl = document) {
    const roots = gscRoots(rootEl);
    for (const selector of list || []) {
      const out = [];
      const seen = new Set();
      for (const root of roots) {
        try {
          for (const el of root.querySelectorAll(selector)) {
            if (!seen.has(el)) { seen.add(el); out.push(el); }
          }
        } catch {}
      }
      if (out.length) return out;
    }
    return [];
  }

  function gscFirst(list, rootEl = document) {
    for (const selector of list || []) {
      try {
        const node = rootEl.querySelector(selector);
        if (node) return node;
      } catch {}
    }
    const roots = gscRoots(rootEl);
    for (const selector of list || []) {
      for (const root of roots) {
        try {
          const node = root.querySelector(selector);
          if (node) return node;
        } catch {}
      }
    }
    return null;
  }

  function gscClosest(el, list) {
    let cur = el;
    while (cur) {
      for (const selector of list || []) {
        try {
          const hit = cur.closest(selector);
          if (hit) return hit;
        } catch {}
      }
      let root = null;
      try { root = cur.getRootNode ? cur.getRootNode() : null; } catch {}
      if (root && root.host) cur = root.host;
      else break;
    }
    return null;
  }

  root.GEMINI_SELECTORS = GEMINI_SELECTORS;
  root.gscAll = gscAll;
  root.gscFirst = gscFirst;
  root.gscClosest = gscClosest;
  root.gscRoots = gscRoots;
})(typeof globalThis !== 'undefined' ? globalThis : this);
