# Changelog

All notable changes to **GemSideMCP** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.38] - 2026-12-31

### Fixed
- **Save Img / `harvest_gemini_images` on Gemini Web**: images hosted on `lh3.google.com` and `lh3.googleusercontent.com` are now fetched from the Chrome extension context when page-world fetch and canvas fail, avoiding tainted-canvas/CORS errors ("无法读取图片像素（可能跨域受限）"). Same-origin, `data:` and `blob:` images keep the existing page path.
- Added the two narrowly scoped Google image CDN hosts to extension `host_permissions`; reloading the unpacked extension is required.

### Tests
- Added regression checks for the image CDN host permissions and the extension-context harvest fallback.

## [1.0.37] - 2026-12-29

### Changed
- `run_cmd` timeouts relaxed: default raised from 45s to 180s, maximum from 300s to 600s, and foreground calls now enforce a 120s floor so short model-chosen timeouts cannot kill long JSON/image batches. The tool description points long tasks to `background=true`; background jobs retain at least a 30-minute budget.

### Tests
- Added a regression check for the new default, minimum and maximum run_cmd timeouts.

## [1.0.36] - 2026-12-24

### Fixed
- Intermittent **502 Bad Gateway** behind Tailscale Serve/Funnel: the public MCP listener now sets `keepAliveTimeout` to 120 seconds and `headersTimeout` to 125 seconds, outliving Tailscale's ~90-second idle proxy pool. Node's default 5-second keep-alive timeout made tailscaled reuse sockets Node had already closed, logging `http: proxy error` and returning random 502s after short idle gaps.

### Tests
- Added a regression check for the public MCP listener keep-alive and headers timeouts.

## [1.0.35] - 2026-12-22

### Changed
- **Side Panel rebuilt** in a mist and teal look: every screen, state, icon and illustration was redrawn for light and dark themes, English and Chinese, and widths from 340 px up. From 620 px, files and activity sit side by side. The extension and docs icons are recolored to match. Features, quick commands and bridge endpoints are unchanged.
- The header shows the connection as one line, **Chat → Tunnel → MCP → this computer**, and marks the part that is broken. Clicking Tunnel or MCP opens its settings.
- Bridge offline, missing or wrong token, tunnel down and dropped MCP each say what happened and offer the next step. A missing token no longer opens Settings by itself.
- Approvals open as a sheet over the panel and can be put aside. A command that needs extra confirmation can be allowed only after its end has been on screen and the confirmation box is ticked.
- Settings is a single page with Connection, Tunnel, Permissions and Display sections instead of left-side tabs.
- Tool records read as sentences (what was done, to which file, how long it took). A command that exits with a non-zero code is marked as failed.
- CSV and TSV files preview as a table; outputs show image thumbnails; empty tabs explain what will appear there.
- The workspace name in the header opens a menu of recent workspaces.
- The English command policy reads **Ask first: Every / Auto / Never** (previously Cmd: Every / Auto / Full).
- The extension now requires **Chrome 123** or later.

### Fixed
- The panel no longer sends requests before the saved token has loaded, and it reloads its lists after the event stream reconnects.
- The estimate of when the 5-hour quota runs out was wrong; it now appears only when the quota would run out before it resets.
- The log of a running job no longer closes by itself, and a failure to stop a job or complete a goal is reported.
- Expired approval requests are removed from the panel.
- Tunnel errors are explained in plain words in both languages.

### Tests
- Added checks for script loading order, tunnel failure steps, command failure detection, HTML escaping, CSV parsing and the long-command approval lock; checks tied to the old markup follow the new structure.

## [1.0.34] - 2026-12-22

### Fixed
- **Gemini React chat UI**: user turns are now detected via `section[data-test-id="user-query"]` and replies via `section[data-test-id="model-response"]` (plus `.markdown` reply text). **Retry @** / **补 @ 重发** and previous-prompt-based MCP-drop recovery no longer report "未找到上一条提问" / "No previous prompt found" for accounts on the React frontend. Conversation stats, copy reply/code and harvested images use the new containers too.

### Tests
- Added a selector regression check for the React frontend containers.

## [1.0.33] - 2026-12-20

### Added
- MCP call diagnostics for authenticated `/mcp` POST requests: each call logs its method, tool, duration and HTTP status (`mcp`, `mcp_http`), calls still running after 45 seconds log `mcp_slow`, and an early client disconnect is logged as `mcp_client_closed` before the eventual completion records `client=closed_early`. This separates Gemini-side RPC timeouts from local bridge or Tailscale Funnel failures.

### Tests
- Added a regression check for the diagnostic log fields.

## [1.0.32] - 2026-12-18

### Changed
- Side Panel header slimmed down to the MCP and tunnel status lights plus Settings; clicking a light opens its settings tab (Connection / MCP tunnel). The brand mark that repeated Chrome's side-panel title was removed.
- Language and theme moved from the header into a new **Settings → Display** tab.
- Access level and command policy now both carry a prefix label (**Access** / **Command**), an icon on every option and a color for the selected level: green (Read-only / Confirm every), blue (Workspace / Auto), amber (Full / No approval). Command policy options now run from strictest to loosest (Confirm every / Auto / No approval), matching the access row. Access options gained tooltips; auto-wake gained an icon; on narrow panels the row splits into "Access … Auto-wake" and "Command … Local website".
- The 3×3 quick buttons became one **Quick** row of three split buttons: **Pack & New**, **Copy Reply** and **Call MCP** are one click, and the rest sit in each ▾ menu (Handoff, New Chat / Copy Code, Save Img / Retry @). Menus close on Escape or an outside click and support arrow keys. Labels are never truncated: on very narrow panels the icons, then the prefix, drop out, measured with the actual font. **Open folder** moved to the file list header.
- Quota condensed into one line with the update time and ↻ refresh at the right; hovering an item shows its reset time.
- Status messages became a bottom toast: info and success fade after about 3.5 s, warnings and errors stay until closed with ✕, and hovering pauses the timer. The per-folder item-count message was removed.
- An empty bottom tab (Tools, Active, …) shrinks to one line with a hint and returns to the dragged height when content arrives.
- Side Panel stylesheet consolidated: dead rules and a duplicated override layer removed, shared type, radius and status-color variables.

### Fixed
- The high-risk approval banner follows the panel theme in dark mode; it previously followed the OS color scheme.

### Tests
- Added checks for zh/en coverage of every `data-i18n` key, toast lifetimes, status-light shortcuts, the Display tab, switch labels / icons / order, and quick-command menus keeping their button ids.

## [1.0.31] - 2026-12-18

### Added
- Three-state MCP tunnel control in Side Panel settings: **Off**, **Keep on**, and **Auto (browser session)**. Existing `{enabled: true}` settings migrate to Auto mode.
- Tunnel health detection now verifies public `/health`, the `/mcp` 401 OAuth challenge and OAuth protected-resource metadata; a public tunnel pill sits beside the MCP indicator.
- Restart tunnel action with the `/api/tunnel/restart` endpoint, plus a tunnel health summary in settings.

### Changed
- Side Panel settings reorganized into left-side tabs (Connection / MCP tunnel / Permissions), marking save-required and click-to-apply actions. Command policy is no longer duplicated in settings and remains on the toolbar.
- MCP tunnel mode and restart controls moved from the toolbar into settings.
- Documentation, website metadata and version notices updated for v1.0.31.

## [1.0.30] - 2026-12-17

### Added
- Added a `--stdio` transport for stdio-only MCP hosts and Glama's sandboxed build/evaluation. Glama tool discovery now succeeds with an overall quality score of **A (3.7/5)** and a mean TDQS of 3.9/5 across 19 tools.
- Added `glama.json` so Glama can verify repository maintainers.

### Changed
- Replaced the GemSideMCP icon with the new blue rounded-square browser/side-panel mark. The extension now ships 16/32/48/128px icons for Chrome's toolbar/side-panel chrome and notifications, and the Side Panel header brand uses the same icon instead of the previous monochrome SVG mark. The docs favicon was updated to the same icon.

### Documentation
- Refreshed the README and bilingual website promotional assets (overview, workflow GIF, gallery/auto-wake, checkpoint diff, optional-path preview and social preview), aligned Open Graph/Twitter metadata, added a backup high-resolution demo MP4, added the Glama quality-score badge to the README, and unified current-version notices at v1.0.30.

## [1.0.29] - 2026-12-17

### Fixed
- Remaining Side Panel language gaps: quota loading/limited/failure messages, page title, local website preview title and Insert URL labels, preview fallback text, durations and checkpoint-type labels now follow the selected language.
- Background relay errors (no Gemini tab, content script missing) and content-script editor/send errors are returned in the selected language.
- Tool logs now localize bridge result fields (`note`, `hint`, `error`, `warning`, `reason`) and plain errors without changing file paths, command output or other result data. Nested bridge API errors (paths, permissions, checkpoints, preview saves, approval and goal messages) are translated in Side Panel message bars and tool logs.
- The README and website preview assets were refreshed with the new overview, workflow GIF, gallery/auto-wake and checkpoint-diff images; obsolete preview images were removed.

## [1.0.28] - 2026-12-16

### Fixed
- The checkpoint undo confirmation and the project handoff confirmation were hardcoded Chinese native dialogs. Both now follow the Side Panel language, including the file/directory/new-file detail and the handoff summary counts.
- Audited all remaining native confirmations: permission changes, command-policy changes, OAuth token revocation and external settings requests already use language-aware text.
- The extension toolbar action tooltip now follows the Side Panel language (via `chrome.action.setTitle`) instead of staying Chinese.
- Diff view fallback text for directory snapshots, binary/oversized files and no-line changes now follows the Side Panel language.

### Documentation
- README Preview now uses the refreshed overview screenshot, end-to-end workflow GIF, gallery/auto-wake screenshot and checkpoint-diff screenshot. The English/Chinese website hero now uses the workflow GIF, the website diff screenshot uses the checkpoint-diff asset, and the Open Graph image uses the overview screenshot; the obsolete `preview-themes.png` / `preview-diffs.png` files were removed.

## [1.0.27] - 2026-12-16

### Fixed
- High-risk approval decisions are now single-flight in the Side Panel: Allow/Deny disable while a decision is in flight and the status bar shows progress immediately. The bridge also treats a repeated decision for the same approval id as idempotent for 60 seconds, so a double click can no longer replace the success toast with “审批单不存在或已过期”.
- The approval banner now follows the Side Panel language end to end: title, intercept reasons, character count, expand/collapse/confirmation text, Allow/Deny buttons, and the in-flight, success and error messages. Approval rejections now always show a clear result.
- Side Panel message-bar translations now cover image push, wake queue/send, image harvest, tab capture, file handoff, preview, direct upload and approval flows, plus the DOM-health warnings.
- Preview page save feedback and automatic wake text now follow the UI language. The preview helper receives the language query when opened and language updates from the Side Panel; the bridge formats save, background-job and approval wake prompts in the selected language.
- The Side Panel language is sent to the bridge (`x-gsc-lang`) and persisted in `ui_lang.txt`; system goal notifications from the background worker also follow it.

## [1.0.26] - 2026-12-16

### Fixed
- The path hover hint in the Gemini page now follows the Side Panel language switch (Chinese / English) instead of staying Chinese. The selected language is synced through `chrome.storage.local`; an already-visible hint refreshes immediately.
- Side Panel hover tooltips now localize with the interface language: header controls, 3×3 control deck, file-row send/cite buttons, preview chips and the MCP-drop alert all follow the language toggle. The alert's visible text was localized too.

## [1.0.25] - 2026-12-16

### Fixed
- Clicking a filename from chat (for example `shanghai-night-skyline-1.jpg`) no longer fails just because the file lives in a workspace subdirectory. `/api/stat`, `/api/open` and `/api/reveal` now try the exact path, then the Side Panel's current folder, then a bounded recursive unique basename/suffix lookup inside the workspace.
- Ambiguous basename matches are rejected with a candidate list instead of guessing. Loose lookup skips symlinks, verifies the real path stays in the workspace, and searches within explicit entry/depth/time budgets.
- The Side Panel passes its current folder when resolving a clicked path and surfaces the server's reason when resolution fails.

## [1.0.24] - 2026-12-16

### Fixed
- **New Gemini chat DOM (December 2026)**: the conversation no longer renders `<user-query>` / `<model-response>`; it uses `main.chat-app article` with plain section/div/p markup. Model detection now falls back to that article, clearing the false "conversation messages not detected" notice and restoring path clicks in the new UI.
- Path hover/click detection no longer depends on the old semantic message tags. Local path tokens are accepted inside the chat region (`main.chat-app` / `main`), while links, navigation, buttons and the composer are still excluded.
- Reply/code extraction and image harvest inherit the new article fallback.

## [1.0.23] - 2026-12-16

### Fixed
- Extension reloads could leave an older content script alive in an already-open Gemini tab even after 1.0.22's Shadow DOM fixes. Re-injection now first asks the old in-page script to tear down (and sets a force-reload marker), then injects the new selectors/content script and verifies the reported version with `gsc-ping`.
- A content-script version mismatch is reported to the Side Panel instead of silently accepting the old script.

## [1.0.22] - 2026-12-16

### Fixed
- **Shadow DOM support**: Gemini renders conversation components (and parts of the composer) inside open shadow roots. Selector helpers now pierce open shadow roots, and `gscClosest` follows shadow hosts, so user/model message detection no longer fails with the false "Gemini conversation/editor structure not detected" warning.
- **Conversation path clicks in Shadow DOM**: when `document.caretRangeFromPoint` returns an element instead of a text node, the content script now falls back to point-based token extraction using shadow-aware `elementFromPoint` and `Range.getClientRects()`. The hover hint and click-to-preview actions work for paths inside shadow-rendered messages again.
- DOM health warning no longer claims upload/send/wake/quota are all broken when only conversation messages are missing; it distinguishes editor failure from message failure and reports recovery. New-chat /app pages are not treated as having missing conversation structure.
- Page-injected side-panel helpers (upload previews, send-button detection, reply/code extraction, image harvest) now use shadow-aware selectors too.

## [1.0.21] - 2026-12-16

### Fixed
- Path-click content script could disappear after an extension reload/update, leaving conversation paths without the hover hint and click handling. The background now reinjects `gemini-selectors.js` + `content.js` on extension load/update and when the Side Panel opens, then verifies the page with a `gsc-ping` response.
- `content.js` now registers cleanup hooks and a version stamp so a new extension version can safely replace the old content script in an already-open Gemini tab instead of stopping at the stale `__gscContentLoaded` guard.
- If reinjection fails, the Side Panel reports the injection error instead of failing silently.

## [1.0.20] - 2026-12-16

### Security
- **N7**: the preview page-content save endpoint now requires write permission (read-only refuses), uses `insideWorkspaceWrite`, rejects symlinked target paths/components, confines pages to the workspace/ticket directory, and records Checkpoint snapshots before overwriting latest files.
- The save helper is injected only when the HTML declares `<meta name="gsc-preview-save" content="1">`; unmodified preview pages get no helper script and no `window.GSC`.

### Changed
- DOM fallback selection recognizes only true selected markers (`[data-selected="true"]`, `[aria-selected="true"]`, `[aria-checked="true"]`, `.selected`, checked inputs/options); `[data-id]`/`[data-gsc-id]` alone no longer count as selected.
- Each save archives a timestamped copy under `<name>.saved-history/`; latest `.saved.json` / `.saved.html` remain the convenient entry points.
- Successful saves can automatically notify Gemini (reusing deferred `wake_gemini`), respecting permission tier, the auto-wake setting and Side Panel connection. Pass `{ notify: false }` to opt out.
- The helper strips its own injected `<script>` and toast from the saved DOM snapshot.

## [1.0.19] - 2026-12-16

### Fixed
- `GSC.saveCurrentPage(payload)` now preserves a custom JSON payload under `payload` in `<name>.saved.json`; full off-screen selections survive category filtering and redraws. DOM/state collection remains the no-argument fallback under `state`.
- DOM fallback checkbox identifiers now use id → name → non-`"on"` value → data-* → associated/parent label text, instead of saving `{"id":"","label":"on"}`.

### Changed
- The preview save guide now recommends passing a complete JS payload (including items outside the current category) and explains reading `payload` first, then `state`.

## [1.0.18] - 2026-12-16

### Added
- **Save Current Page Content for interactive local HTML**: local HTML previews now receive an injected `GSC.saveCurrentPage()` helper. Add a `保存当前页面内容` button and clicking it saves the page's selected state plus a current DOM snapshot beside the HTML as `<name>.saved.json` / `<name>.saved.html`; Gemini can read the JSON with `fs_read_batch`.
- The helper accepts `window.gscGetPageState()` for exact app state and otherwise collects forms plus common selection markers.
- `sidecar_guide`, MCP instructions and the `show_in_panel` description now teach the multi-image/complex-content interactive-HTML workflow.
- The save endpoint requires a bound preview ticket, stays within the preview directory, and accepts only the sibling state files.

## [1.0.17] - 2026-12-16

### Fixed
- N6: tab capture now only captures the **active Gemini tab in the Side Panel's own window**; if the visible tab is another site, it refuses instead of capturing the current window's active page.
- The tab-screenshot permission button now toggles between granting and revoking `<all_urls>` via chrome.permissions.remove.

### Documentation
- README/SECURITY clarify the active-Gemini-tab prerequisite and revoke control for tab screenshots.

## [1.0.16] - 2026-12-16

### Fixed
- Graceful auto-tunnel shutdown no longer leaves a false `tailscale 已退出（1）` error in `/api/tunnel/state`. An intentional kill is marked, and stopping clears the previous error.
- Added a regression test for the graceful-stop state.

### Documentation
- Added a Windows field-verification note to `TUNNEL.md`: browser closed, auto tunnel stopped within the 150 s heartbeat grace, Funnel status empty and public `/health` unreachable, no global `funnel reset`.

## [1.0.15] - 2026-12-16

### Fixed
- `wake_gemini` called by the model during its own active reply no longer times out on the disabled/stop send button. The extension inserts the wake text, returns `queued: true`, and sends it after the current Gemini reply finishes; repeated calls replace the pending text instead of stacking sends.
- `wake_gemini` reports `queued: true` and describes the deferred behavior in its tool description.

## [1.0.14] - 2026-12-16

### Fixed
- Follow-up to 1.0.13: broaden composer attachment detection to all rendered images (including remote https thumbnails), composer canvases and CSS background images. A pending baseline is stored after the first accepted attachment so automatic sending only fires when newly attached media is still present.

## [1.0.13] - 2026-12-16

### Fixed
- **Tab screenshots now explain/fix the Chrome permission gate**: `capture_screenshot(mode="tab")` now requests the required `<all_urls>` permission as an opt-in optional host permission via **连接设置 → 允许截取标签页**; denial produces an actionable message.
- **Side-panel image pushes no longer duplicate or report false failure**: image thumbnails are now detected in the composer (generic image/blob detection), so upload strategies stop after the first success; captions are inserted only when an attachment was accepted.
- **Side-panel pushes now auto-send and no longer inject the local path automatically**; direct file-row/preview sends upload and then send, while `push_image_to_gemini` defers auto-send until the current Gemini reply ends instead of timing out in the same turn.
- `fs_read_batch` / directory listings ignore the stale `.chrome-debug-profile` directory.

### Changed
- `push_image_to_gemini` reports `auto_send_queued: true` when auto-send is scheduled after the current MCP reply.

## [1.0.12] - 2026-12-16

### Security
- **Programs the bridge runs outside the sandbox no longer come from PATH.** `taskkill`, PowerShell (desktop screenshots), the file opener (`cmd start` / `explorer` / `open` / `xdg-open`) and `tailscale` were started by bare name. PATH on a real machine contained a folder writable by sandboxed commands ahead of System32 and Tailscale, so a command could plant a same-named program that the bridge would then run with its own rights, reaching the keys. They are now started by absolute path (new `server/trusted_bin.mjs`).
- Those programs also get an environment without per-user code-loading hooks: `NODE_OPTIONS`, `PYTHON*`, .NET profiler variables (`COR_*`, `CORECLR_*`, `COMPLUS_*`, `DOTNET_*`), `DYLD_*`, `LD_PRELOAD`/`LD_LIBRARY_PATH` are removed, and PowerShell loads modules only from the system folder (by default the per-user Documents module folder comes first, and commands can write it).
- Tailscale is used only from its standard install location or `MCP_TAILSCALE_BIN`; if neither exists, the auto tunnel reports it instead of searching PATH. On macOS the resolved Tailscale binary (often in a user-writable Homebrew prefix) is write-protected for commands.

### Added
- Tests for the absolute paths, the cleaned environment, the Tailscale lookup and the tunnel refusing to start without a trusted Tailscale path.

## [1.0.11] - 2026-12-15

### Security
- **Sandboxed commands are de-elevated (Windows).** When the bridge itself runs elevated (UAC off, or started as administrator), `run_cmd` children kept the Administrators group and SeBackup/SeRestore/SeTakeOwnership privileges, so a backup-semantics read such as `robocopy /B` bypassed the data-directory ACL. Children now keep only SeChangeNotifyPrivilege, administrator-equivalent groups are deny-only, integrity is capped at Medium, and the token owner / default DACL are the user. Commands that need administrator rights no longer work through `run_cmd`. When the bridge is elevated, children get `safe.directory=*` through `GIT_CONFIG_*` so git keeps working in Administrators-owned repositories.
- **Key-isolation bypasses from the v1.0.10 review (N5):**
  - The sandbox helper is pinned by SHA-256 (recorded in the data directory) and re-verified before every command; a replaced helper makes `run_cmd` fail closed. Its directory (`%LOCALAPPDATA%\GemSideMCP`) is write-protected for commands.
  - Bridge code is write-protected for commands and refused by model file tools: `server/`, the repository root when the bridge runs from a checkout, the directory of the running Node runtime, and any paths in `MCP_PROTECT_PATHS`.
  - The extension's browser storage (`Local Extension Settings/<id>`, which holds the side-panel token) is denied to commands, and the unpacked extension source directory is write-protected. Both are found from the side panel's `chrome-extension://` Origin and the Chrome / Edge / Brave / Vivaldi profile preferences.
  - The parent folders of every protected directory get a this-folder-only guard entry, so a protected directory cannot be renamed away and replaced by a look-alike. The chain stops at the home directory and never touches the volume root.
  - The macOS Seatbelt profile gets the same deny / write / guard rules (not tested on a Mac).
  - The bundled Python helper (`preview_grid`) now runs inside the same sandbox; its temp files moved from `server/.tmp` to the run temp directory.
- **Loosening a setting needs a confirmation in the side panel.** Raising the permission level, loosening the command policy or turning the approval gate off through the API returns `202` with a pending request, applied only after `POST /api/settings/confirm`. The panel confirms requests it started right after the user's dialog and asks separately about any request it did not start. Tightening applies at once. Anything holding the token can still call the confirm API, so this makes such a change visible; it is not a boundary.
- The permission and command-policy dialogs, README and SECURITY.md say again that write permission lets commands take over the user account and through it the bridge. Switching to a looser command policy now asks first.

### Fixed
- **Auto tunnel no longer clears unrelated Tailscale config (N4).** Stopping removes only background entries that proxy to the bridge port (`tailscale funnel --https=<port> [--set-path=<mount>] off`) instead of running `tailscale funnel reset`. The start-up probe now also counts file and text handlers, TCP forwards, other foreground sessions and Serve-only entries on port 443, and refuses to start next to them.

### Added
- `GET /api/sandbox` (side-panel auth): sandbox status, protected paths and warnings.
- `node scripts/sandbox-acl.mjs --list | --remove` lists or removes the ACL entries the bridge added (for uninstalling).
- Environment variables `MCP_PROTECT_PATHS`, `MCP_SANDBOX_DEFAULT_PROTECT=0`, `MCP_SANDBOX_HOME`, `MCP_SANDBOX_GUARD_ROOT`, `MCP_BROWSER_DATA_DIRS`.

### Removed
- The leftover click handler of the removed high-risk gate toggle.

### Known limitations
- Commands still run as the user. They can add startup items, scheduled tasks or shell profiles, change other programs or the browser itself, and read the memory of other processes of the same user. With write permission and no approval this still amounts to control of the account. Linux has no isolation.

## [1.0.10] - 2026-12-15

### Changed
- Replaced the toolbar high-risk approval-gate switch with a three-way command policy control (**自动 / 逐条 / 不审批**), synced with the select in the connection card. `full` now skips all approval prompts; permission boundaries and OS-level key isolation still apply.
- Permission-switch confirmation no longer claims `run_cmd` can read local keys; it now describes the Windows/macOS data-directory isolation (and Linux fallback) and remaining permission boundaries.

### Fixed
- Connection settings (gear) and its Close/Cancel handler were accidentally removed together with the old command-policy allowlist block in 1.0.8; restored `openCfg`, gear toggle, and close handlers.

## [1.0.9] - 2026-12-15

### Added
- **OS-level key isolation for `run_cmd`** (Windows + macOS; Linux has no fallback): commands can no longer read or write the bridge `data/` directory in any permission mode.
  - Windows: a small C# helper (built automatically with the built-in .NET Framework `csc.exe` into `%LOCALAPPDATA%\GemSideMCP\bin`) runs commands under a restricted token while preserving the caller's enabled groups and integrity level; the data directory gets a Deny ACE for a per-install capability SID. Fail-closed if the helper cannot be built.
  - macOS: Seatbelt (`sandbox-exec`) profile denies read/metadata/write of the data directory.
  - All model file tools also refuse the data directory even in Full mode.
  - Bridge-control environment variables (`MCP_CLIENT_SECRET`, `MCP_AUTH_PIN`, etc.) are stripped from command environments.
- Tool descriptions updated; tests cover the data-directory read refusal on Windows/macOS.

## [1.0.8] - 2026-12-15

### Changed
- Command confirmation policy simplified to three modes: **auto (high-risk only, default)**, **every** (confirm every `run_cmd`), and **full (no approval for run_cmd)**. Legacy `high`/`all`/`whitelist` values migrate to auto/every/auto.
- Removed the command allowlist, JSON editor, `allow` API field, and the approval card's **Always allow this command**. Approvals are one-shot.

## [1.0.7] - 2026-12-15

### Changed
- Auto Tailscale tunnel switch moved from the connection settings card to the toolbar (compact pill switch with off / running / warning states); raw Tailscale diagnostics are no longer printed inline.
- The tunnel manager now detects an existing same-port Tailscale Funnel (for example one started manually with `--bg`), adopts it, and resets it via `tailscale funnel reset` when auto mode stops or the browser closes. A Funnel pointing at another target is reported without being clobbered.

### Fixed
- Enabling auto tunnel no longer fails with `listener already exists for port 443` when the same-port Funnel is already configured.

## [1.0.6] - 2026-12-15

### Added
- **Preview CSP + sandbox**: preview HTML responses now carry a same-origin CSP (`connect-src 'self'`, self-only media/images/forms, inline scripts/styles allowed) and a CSP sandbox; workspace root-level previews show a warning. The sidecar port (8769) no longer serves `/preview`; only the preview listener (8770) does.
- **Opt-in auto Tailscale tunnel**: bridge-managed foreground `tailscale funnel <port>` with extension heartbeat/alarm and side-panel activation. Starts after the panel is opened in the current browser session, stays alive while the browser is open (closing only the panel does not stop it), and stops ~2–3 minutes after the browser instance closes. Default off; Tailscale only; UI toggle in the connection card.
- **Single-target background wakes**: `wake_target` on `add_goal`/`update_goal`; background wakes pick one Gemini tab (default `@latest` = active/recent tab).
- **macOS `.app` bundles rejected** by `open_file`; POSIX command timeouts/kills terminate the whole process group.
- DCR registration evicts never-authorized clients older than 5 minutes when the 200-client cap is reached.

### Fixed
- Unhandled extension messaging rejections (`No SW`), selector module re-injection, and path-click message rejections (1.0.5) remain covered; tests extended for tunnel endpoints, preview CSP, and static hardening checks.

## [1.0.5] - 2026-12-15

### Fixed
- Extension: handle `chrome.runtime.sendMessage` promise rejections when the side panel or service worker is unavailable (`No SW` / extension-reload race); retry `gsc-show-path` delivery while the panel opens.
- Extension: background re-injection now loads `gemini-selectors.js` together with `content.js` (regression from 1.0.4 that could leave a Gemini tab without the selector registry).
- Extension: content-script path clicks catch rejected messages after an extension reload/disable.

## [1.0.4] - 2026-12-15

### Added
- **Independent preview port** (default 8770, `MCP_PREVIEW_PORT`): serves only `/preview` and `/preview-auth`; the control API stays on the sidecar port. Workspace HTML previews now run with `allow-scripts allow-same-origin allow-forms` on the preview origin, restoring `fetch` / `localStorage` for local front-end work while remaining isolated from `/api`. `setup.mjs` prints `preview_url` / `preview_port`.
- **Command confirmation policy**: `GET|POST /api/command-policy`; modes `high` (default), `all`, `whitelist`; exact full-command allowlist stored in `data/command_policy.json`. Connection card UI, approval-card **Always allow this command**, and the same rules for foreground, background and inline Python/Node runs.
- **Directory checkpoints**: `fs_manage` move/copy/delete snapshots directory trees (≤2000 files / 50 MB). Over-limit results are reported explicitly; the Changes panel shows directory entries and blocks undo when no snapshot exists.
- **Selector registry**: `extension/gemini-selectors.js` centralizes Gemini DOM selectors with fallbacks; content script and page-injected helpers use it. Conversation/editor DOM health is reported to the Panel.
- `scripts/tunnel.mjs --foreground` (Tailscale), keeping `--bg` as the default; reset hint for background funnels.

### Fixed
- Test harness cleanup waits for the server process before removing temp data. Preview and sidecar listeners are separately gated; MCP/preview ports reject control API requests.

## [1.0.3] - 2026-12-15

### Added
- Goal safety: reminder interval minimum 10 minutes, at most 50 goals, and a global **Auto-Wake** toggle (header button, persisted via `/api/auto-wake`) that pauses goal/background-job wakes.
- Preview "open in new tab" now uses `/preview-auth` to set the HttpOnly cookie and redirect to a clean URL, so the ticket no longer remains in the new-tab address.
- Content-script DOM health check: after 3 polls without Gemini conversation elements on a conversation URL, the Side Panel warns that page automation may be broken.
- `setup.mjs --redact-secrets` for AI-driven installs (secret fields nulled, `secret_files` paths returned); POSIX secret/data file modes.

### Fixed
- Goal and background auto-wake paths honor the global pause and readonly permission; legacy direct ticket URLs for preview remain supported for iframes.

## [1.0.2] - 2026-12-15

### Security
- Corrected MCP tool annotations; `open_file` now requires write permission and only opens document/media extensions (scripts and executables are rejected); `preview_grid` and `add_goal` require write.
- Workspace HTML previews run in a sandboxed iframe; preview tickets are bound to the previewed file's directory and tickets are accepted only by `/api/events` and `/preview`.
- Sidecar API moved to a separate local-only port (default `MCP_PORT+1`); the public tunnel port serves only `/mcp` and OAuth; `/api/health` no longer exposes paths.
- OAuth redirect allowlist narrowed to `gemini.google.com`, `oauth-redirect.googleusercontent.com` and loopback; consent page warns on non-official redirect hosts.
- OAuth refresh tokens rotate on use, expiry is enforced, expired tokens are pruned, and `POST /api/tokens/revoke` (plus a Side Panel button) revokes all grants.
- Request body limits (64 KB unauthenticated OAuth endpoints, 32 MB authenticated); realpath boundary checks for symlinks/junctions; `fs_manage` move/copy file snapshots; spawn error handling; cross-platform `run_cmd` shell/PATH; per-client PIN failure limits; DCR client cap no longer evicts existing clients.
- Removed hidden `get_status` / `update_plan` handlers and the legacy `/sidecar.user.js` route; server startup no longer logs the client secret; secret files are written with 0600 on POSIX.

### Changed
- `setup.mjs` now outputs `sidecar_url`, `sidecar_port` and `sidecar_health_url`; the extension defaults to `http://127.0.0.1:8769` and migrates the old 8768 default.
- Added `tests/security.test.mjs` and a CI step running it.

## [1.0.1] - 2026-12-15

### Security
- OAuth consent now requires the local **Approval PIN** (`data/auth_pin.txt`, printed by `setup.mjs`); dynamic client registration issues per-client secrets and validates redirect URIs (Gemini/Google HTTPS or loopback only); `/token` enforces client authentication + PKCE; authorization codes are bound to client + redirect; debug dumps removed.
- Sidecar token moved out of URLs: `/api/*` uses the `x-gsc-token` / `Authorization: Bearer` header; SSE and inline preview iframes use 10-minute tickets; token comparison is constant-time.
- High-risk approval cards show the **full command** (no 220-character truncation); one-time grants are fingerprinted from the full tool args; commands over 2000 characters require an explicit confirm checkbox; commands over 20000 characters are rejected.

### Fixed
- Fresh installs default to **Read-only** permission.
- Inline `node_code` runs as CommonJS unless it uses top-level `import` / `export`.
- Quota is fetched from the Gemini page context (content script), polls every 15 minutes, supports a manual refresh button, and content scripts are re-injected after extension reload.
- Legacy refresh tokens remain valid after the OAuth hardening.

## [1.0.0] - 2026-12-14

### Added
- **Zero-Dependency Node.js Remote MCP Server** (`server/server.mjs`, `server/enhancements.mjs`) implementing Streamable HTTP + OAuth 2.1 (PKCE) with dynamic client registration and interactive `setup.mjs`.
- **Complete Local Toolset**:
  - Files & search: `fs_read_batch`, `fs_write_batch`, `fs_edit_file` (CRLF/LF-preserving surgical patch), `fs_manage`, `search_files`.
  - Execution: `run_cmd` with sync execution, inline Python/Node scripts, background job streaming, kill control, and completion wake-up.
  - Multimodal & UI: `push_image_to_gemini` (images, chunked MP4/WebM up to 100MB, PDF, audio), `harvest_gemini_images`, `capture_screenshot`, `preview_grid`, `show_in_panel`, `get_panel_state`, `open_file`, `sidecar_guide`.
  - Goals & orchestration: `add_goal`, `update_goal`, `complete_goal`, `list_goals`, `wake_gemini`.
- **Chrome Manifest V3 Side Panel Extension** (`extension/`):
  - 100% zero-CDP / zero-`9222` browser RPC bridge.
  - Light / Dark theme toggle and full English / Chinese live i18n.
  - Real-time 5-hour & weekly Gemini quota tracker (same-origin `/usage` fetch via `content.js` with manual `↻` refresh and 15-minute polling).
  - 3×3 Chat Control Deck (`Pack & New`, `Handoff`, `New Chat`, `Copy Reply`, `Save Img`, `Copy Code`, `Call MCP`, `Retry @`, `Open Dir`).
  - Resizable bottom dock with 5 live-badged tabs (**Tools**, **Active Jobs**, **Outputs**, **Diffs** with one-click Checkpoint Undo, and **Goals**).
  - Inline local web preview for workspace `.html` files (Source/Page toggle) and `localhost` dev servers.
  - High-risk command approval gate with 18s fast-path and 5-minute one-time grant.
  - Automatic `content.js` re-injection into open Gemini tabs after extension reload.
- **Documentation & Scripts**: Bilingual `README.md` with UI previews (overview, end-to-end workflow GIF, gallery/auto-wake and checkpoint diff), `INSTALL_BY_AI.md`, and Windows silent launcher (`scripts/windows/start-hidden.vbs`).
