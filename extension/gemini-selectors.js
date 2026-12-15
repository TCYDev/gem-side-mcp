// Central Gemini Web DOM selector registry.
// Loaded in the content script before content.js, in the Side Panel before
// enhancements_ui.js, and passed into page-injected functions as `sel`.
// Each list is ordered: the first selector with matches wins, later entries
// are fallbacks for Gemini UI rollouts.
(function (root) {
  const GEMINI_SELECTORS = {
    user: ['user-query', '.user-query-container'],
    model: ['model-response', '.model-response-container'],
    queryText: ['.query-text', '.query-text-line'],
    modelText: ['.model-response-text'],
    editor: [
      'div.ql-editor[role="textbox"]',
      'rich-textarea [contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
      '.ql-editor[contenteditable="true"]',
      '.ql-editor',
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

  function gscAll(list, rootEl = document) {
    for (const selector of list || []) {
      try {
        const nodes = rootEl.querySelectorAll(selector);
        if (nodes && nodes.length) return Array.from(nodes);
      } catch {}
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
    return null;
  }

  function gscClosest(el, list) {
    if (!el) return null;
    for (const selector of list || []) {
      try {
        const hit = el.closest(selector);
        if (hit) return hit;
      } catch {}
    }
    return null;
  }

  root.GEMINI_SELECTORS = GEMINI_SELECTORS;
  root.gscAll = gscAll;
  root.gscFirst = gscFirst;
  root.gscClosest = gscClosest;
})(typeof globalThis !== 'undefined' ? globalThis : this);
