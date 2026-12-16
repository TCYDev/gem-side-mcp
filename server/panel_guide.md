# GemSideMCP Side Panel Guide

1. Call `show_in_panel(path)` right after generating a key deliverable (image, PDF, video, HTML, or document) so it opens directly in the user's Chrome Side Panel.
2. You can also call `show_in_panel(url="http://localhost:3000")` to preview a local dev server inline in the side panel.
3. Keep tool outputs concise; always include the workspace-relative path in your reply so the user can click to preview or reveal it.
4. Use `fs_edit_file` for surgical edits (automatic Checkpoint Diff/Undo) and `fs_manage` for file/directory operations.

## Interactive HTML pages (many images / complex review)

When the user needs to browse many images or complex content, filter categories, or pick items, do **not** push them one by one. Generate a local HTML page (for example `review/index.html`), then call `show_in_panel("review/index.html")`. Keep the full selection in JS (not only the DOM currently visible) and pass it when saving:

```html
<button type="button" onclick="GSC.saveCurrentPage(getBoardPayload())">保存当前页面内容</button>
```

`getBoardPayload()` must return the complete state the user wants saved, including selected items in other categories. `GSC.saveCurrentPage(payload)` stores that object under **`payload`** in the saved JSON.

- The preview server automatically injects the `GSC` helper into local HTML previews; you do not need a script tag.
- No-argument calls, `GSC.saveCurrentPage()`, fall back to `window.gscGetPageState()` if defined, then to DOM collection; that fallback is stored under **`state`**. DOM collection looks at forms and selected elements (`[data-gsc-id]`, `[data-id]`, `.selected`, `[aria-selected="true"]`, `[data-selected="true"]`, checked inputs) and identifies a checkbox by id → name → non-`"on"` value → data-* → associated/parent `<label>` text.
- Clicking the button writes two files beside the HTML: `<name>.saved.json` (`payload` if custom data was passed, otherwise `state`, plus page/title/timestamp/htmlFile) and `<name>.saved.html` (current DOM snapshot).
- After the user saves, read `<name>.saved.json` with `fs_read_batch`. Use `payload` when present, otherwise `state`; read `.saved.html` only when page text/structure is needed.
- Page assets (images/CSS/JS) must be in or below the HTML's directory; external network access is blocked. The save endpoint is confined to the same preview directory.