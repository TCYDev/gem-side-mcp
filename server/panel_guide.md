# GemSideMCP Side Panel Guide

1. Call `show_in_panel(path)` right after generating a key deliverable (image, PDF, video, HTML, or document) so it opens directly in the user's Chrome Side Panel.
2. You can also call `show_in_panel(url="http://localhost:3000")` to preview a local dev server inline in the side panel.
3. Keep tool outputs concise; always include the workspace-relative path in your reply so the user can click to preview or reveal it.
4. Use `fs_edit_file` for surgical edits (automatic Checkpoint Diff/Undo) and `fs_manage` for file/directory operations.
