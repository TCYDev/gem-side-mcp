# GemSideMCP Side Panel Guide

1. Call `show_in_panel(path)` right after generating a key deliverable (image, PDF, video, HTML, or document) so it opens directly in the user's Chrome Side Panel.
2. You can also call `show_in_panel(url="http://localhost:3000")` to preview a local dev server inline in the side panel.
3. Keep tool outputs concise; always include the workspace-relative path in your reply so the user can click to preview or reveal it.
4. Use `fs_edit_file` for surgical edits (automatic Checkpoint Diff/Undo) and `fs_manage` for file/directory operations.

## Interactive HTML pages (many images / complex review)

When the user needs to browse many images or complex content, filter categories, or pick items, do **not** push them one by one. Generate a local HTML page (for example `review/index.html`), then call `show_in_panel("review/index.html")`. Give the page a button labelled **保存当前页面内容**:

```html
<button type="button" onclick="GSC.saveCurrentPage()">保存当前页面内容</button>
```

- The preview server automatically injects the `GSC` helper into local HTML previews; you do not need a script tag.
- For an exact state, define `window.gscGetPageState = () => ({ selected: [...], category: ... })` in the page (it may return a Promise). If it is absent, the helper collects form controls and elements matching `[data-gsc-id]`, `[data-id]`, `.selected`, `[aria-selected="true"]`, `[data-selected="true"]` and checked inputs.
- Clicking the button writes two files beside the HTML: `<name>.saved.json` (the user's `state`, page, title, timestamp and `htmlFile`) and `<name>.saved.html` (the current DOM snapshot).
- After the user saves, read `<name>.saved.json` with `fs_read_batch`; its `state` is the selection to act on. Read `.saved.html` only when page text/structure is needed.
- Page assets (images/CSS/JS) must be in or below the HTML's directory; external network access is blocked. The save endpoint is confined to the same preview directory.
