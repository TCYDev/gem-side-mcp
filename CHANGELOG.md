# Changelog

All notable changes to **GemSideMCP** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
- **Documentation & Scripts**: Bilingual `README.md` with UI previews (`assets/preview-themes.png`, `assets/preview-diffs.png`), `INSTALL_BY_AI.md`, and Windows silent launcher (`scripts/windows/start-hidden.vbs`).
