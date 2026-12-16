# GemSideMCP Side Panel Guide

1. Call `show_in_panel(path)` right after generating a key deliverable (image, PDF, video, HTML, or document) so it opens directly in the user's Chrome Side Panel.
2. You can also call `show_in_panel(url="http://localhost:3000")` to preview a local dev server inline in the side panel.
3. Keep tool outputs concise; always include the workspace-relative path in your reply so the user can click to preview or reveal it.
4. Use `fs_edit_file` for surgical edits (automatic Checkpoint Diff/Undo) and `fs_manage` for file/directory operations.

## Interactive HTML pages (many images / complex review)

When the user needs to browse many images or complex content, filter categories, or pick items, do **not** push them one by one. Generate a local HTML page (for example `review/index.html`), then call `show_in_panel("review/index.html")`. Keep the complete selection in JS (not only the DOM currently visible) and pass it when saving.

Declare the opt-in meta tag in `<head>` so the preview injects the save helper; pages without it are served untouched (no `<script>`, no `window.GSC`):

```html
<meta name="gsc-preview-save" content="1">
```

```html
<button type="button" onclick="GSC.saveCurrentPage(getBoardPayload())">保存当前页面内容</button>
```

`getBoardPayload()` must return the complete state, including selected items in other categories. `GSC.saveCurrentPage(payload)` stores that object under **`payload`**; use `GSC.saveCurrentPage(payload, { notify: false })` to opt out of the automatic wake message.

- No-argument calls, `GSC.saveCurrentPage()`, fall back to `window.gscGetPageState()` if defined, then to DOM collection stored under **`state`**. The fallback's `selected` list recognizes only true selection markers: `[data-selected="true"]`, `[aria-selected="true"]`, `[aria-checked="true"]`, `.selected`, checked inputs and checked options. `[data-id]` / `[data-gsc-id]` alone do **not** mean selected; those attributes are only used as identifiers. Fallback IDs use id → name → non-`"on"` value → data-* → associated/parent label text.
- Each save writes the latest `<name>.saved.json` / `<name>.saved.html` **and** archives a timestamped copy under `<name>.saved-history/`. The latest files are overwritten (with a Checkpoint snapshot); history files are never overwritten.
- Saving requires **workspace-write or full permission**. Read-only mode refuses the save. Symlinked target paths are refused, and the save endpoint stays within the workspace/ticket directory.
- After a successful save, if **auto-wake is enabled**, the current permission allows it, and the Side Panel is connected, the bridge queues a wake message that tells Gemini to read the saved result. Otherwise the page shows that Gemini was not notified; tell the model to read `<name>.saved.json` manually.
- After the user saves, read `<name>.saved.json` with `fs_read_batch`: use `payload` when present, otherwise `state`. Read `.saved.html` only when the page snapshot is needed; use the `saved-history` folder for previous rounds.
- Page assets (images/CSS/JS) must be in or below the HTML's directory; external network access is blocked.