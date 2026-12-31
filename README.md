# GemSideMCP

[![CI](https://github.com/TCYDev/gem-side-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/TCYDev/gem-side-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](extension/manifest.json)
[![GitHub Release](https://img.shields.io/github/v/release/TCYDev/gem-side-mcp?display_name=tag)](https://github.com/TCYDev/gem-side-mcp/releases)
[![Last Commit](https://img.shields.io/github/last-commit/TCYDev/gem-side-mcp)](https://github.com/TCYDev/gem-side-mcp/commits/main)
[![Glama MCP server](https://glama.ai/mcp/servers/TCYDev/gem-side-mcp/badges/score.svg)](https://glama.ai/mcp/servers/TCYDev/gem-side-mcp)
[![Glama quality score: A (3.7/5)](https://img.shields.io/badge/Glama%20quality-A%203.7%2F5-brightgreen)](https://glama.ai/mcp/servers/TCYDev/gem-side-mcp/score)
[![Website](https://img.shields.io/badge/Website-tcydev.github.io%2Fgem--side--mcp-1a73e8)](https://tcydev.github.io/gem-side-mcp/)

**Turn official Gemini Web (`gemini.google.com`) into a local desktop AI workspace — zero reverse proxy, zero Cookie scraping, zero CDP/9222 debugging port.**

GemSideMCP combines a zero-dependency **Node.js Remote MCP Server** (Streamable HTTP + OAuth 2.1 PKCE) with a **Chrome Manifest V3 Side Panel Extension**. Without leaving your everyday Chrome browser, Gemini can safely read/edit local files, run background scripts, inspect multimodal outputs, preview local web apps, and hand off long conversations automatically.

[English Overview](#what-it-can-do) · [Quick Start](#quick-start-step-by-step) · [Behind the Project](#behind-the-project) · [中文完整介绍与使用指南](#中文完整介绍与使用指南) · [项目背后的故事](#项目背后的故事) · [Changelog](CHANGELOG.md) · [Releases](https://github.com/TCYDev/gem-side-mcp/releases)

> **Latest — v1.0.38 (December 2026)**
>
> - **Save Img / `harvest_gemini_images` fixed**: images on `lh3.google.com` / `lh3.googleusercontent.com` are now fetched by the Chrome extension instead of the page, so tainted-canvas / CORS errors ("无法读取图片像素（可能跨域受限）") no longer block saving Gemini images.
> - Reload the unpacked extension once to pick up the new narrowly scoped Google image CDN host permissions.
> - Includes `run_cmd` timeout relaxation (v1.0.37), the Tailscale Funnel 502 fix (v1.0.36) and the rebuilt Side Panel (v1.0.35).
>
> Full history: [CHANGELOG.md](CHANGELOG.md) · [Releases](https://github.com/TCYDev/gem-side-mcp/releases).

## Preview

![GemSideMCP Side Panel alongside the full Gemini Web interface](assets/preview-overview.png)

![GemSideMCP end-to-end workflow (animated)](assets/gemside-mcp-readme.gif)

![Interactive gallery: pick assets, save the page, and auto-wake Gemini with the saved state](assets/preview-gallery-auto-wake.png)

![Checkpoint diff showing a single-line change in red and green](assets/preview-checkpoint-diff.png)

![The Side Panel in the light and dark themes](assets/preview-themes.png)

> **Install with your AI assistant (copy & paste to Claude Code / Cursor / Codex):**
>
> ```text
> Clone this repo, read INSTALL_BY_AI.md, detect my Node.js and Tailscale/Cloudflare tunnel environment, run setup.mjs in non-interactive mode, start and verify the health endpoint, then give me the final 3 manual clicks.
> ```

> 🤖 **For AI agents**: machine-readable summary at [llms.txt](llms.txt) · non-interactive install steps at [INSTALL_BY_AI.md](INSTALL_BY_AI.md).

## Architecture & Security Boundary

- **Official Protocol Only**: Connects to `gemini.google.com` via Gemini's native Remote MCP (OAuth 2.1 + PKCE) over your own HTTPS tunnel (Tailscale Funnel, Cloudflare Tunnel, or a Caddy/Nginx HTTPS ingress).
- **100% Zero CDP / Zero `9222`**: All browser interactions (file/video uploads, image harvesting, tab screenshots, auto-wake) run through standard Chrome Extension RPC — no debug flags, no dedicated Chrome profile.
- **Strict Permission Scope**: Extension `host_permissions` are limited to `https://gemini.google.com/*`, Google's image CDN hosts (`https://lh3.google.com/*` and `https://lh3.googleusercontent.com/*`, used to fetch images already displayed in the chat), `http://127.0.0.1/*`, and `http://localhost/*`. Tab screenshots need Chrome's `<all_urls>` permission, so it is declared as an **optional** host permission and requested only when you click **Allow tab screenshots** in the Side Panel settings; the same button revokes it via `chrome.permissions.remove`. Capture is refused unless the active tab in the Side Panel's window is Gemini (content scripts remain injected only on `gemini.google.com`). On request, the extension never touches third-party websites or external cookies for content-script work.
- **Workspace Boundaries & 3-Level Permissions**: File tools and `run_cmd` working directories are restricted to the active workspace with live switching between **Read-only**, **Workspace**, and **Full** modes. `run_cmd` runs with your OS user privileges. On **Windows and macOS** it runs in a narrow sandbox in every permission mode: commands cannot read the bridge `data/` directory (secrets) or the extension's token storage, cannot modify the bridge, helper or extension code, and on Windows are de-elevated even if the bridge runs as administrator. This is not a general OS sandbox: **with write permission a command can still change anything else your account can and take over the account, and through it the bridge.** Linux has no sandbox.

## What It Can Do

### 1. Local Files, Surgical Edits & One-Click Undo
- **Tools**: `fs_read_batch`, `fs_write_batch`, `fs_edit_file` (surgical patch preserving CRLF/LF), `fs_manage` (`mkdir` / `move` / `copy` / `delete`), `search_files`.
- **Automatic Checkpoint Diff / Undo**: `fs_write_batch`, `fs_edit_file`, single-file deletes, file `move`/`copy` overwrites, and directory `move`/`copy`/`delete` save snapshots automatically; inspect red/green diffs and revert from the Side Panel. Directory snapshots are capped at 2000 files / 50 MB — over-limit results are reported explicitly and cannot be fully undone. Changes made by `run_cmd` are not snapshotted.

### 2. Command Runner & Timeout-Proof High-Risk Approval Gate
- **Sync & Background Jobs (`run_cmd`)**: Run shell commands or inline Python/Node scripts with live log streaming, instant kill, and automatic chat wake-up on completion.
- **High-Risk Approval Gate**: Destructive commands (recursive delete, out-of-workspace writes, etc.) pause and trigger a high-visibility approval card in the Side Panel. Uses an 18s fast-path + 5-minute one-time grant so delayed approvals still wake Gemini cleanly without hitting MCP timeouts.
- **Command Policy**: In the toolbar choose **Confirm every command**, **Auto (high-risk only, default)**, or **Full (no approval)**. There is no allowlist and no always-allow action. Raising permissions or loosening the policy through the API requires a confirmation in the Side Panel. The same rules cover foreground, background and inline Python/Node runs.

### 3. Zero-CDP Multimodal Bridge & Local Web Preview
- **Reverse Feed to Chat**: Send local images, video frames, **full MP4/WebM videos** (3MB chunked MAIN-world injection, up to 100MB), PDFs, and audio straight into Gemini's composer.
- **Harvest, Screenshot & Contact Sheets**: Save Gemini-generated images back to disk with zero tokens (`harvest_gemini_images`), capture full desktop (Windows PowerShell) or active tab screenshots (`capture_screenshot`; tab capture needs the side panel open, a one-time **Allow tab screenshots** permission grant (revocable in the same settings card), and the active tab in the Side Panel's window must be Gemini; otherwise the capture is refused), and stitch multi-image or multi-page PDF grids (`preview_grid`).
- **Inline Local Web Preview**: Preview local `.html` files (with Source/Page toggle) or `localhost` dev servers right inside the Side Panel.
- **Interactive HTML Boards**: For many images or complex review, generate a local HTML page with categories, filtering and selection. Pages opt in with `<meta name="gsc-preview-save" content="1">`; only then does local preview inject `GSC.saveCurrentPage()` (unmodified pages stay untouched). A button labelled **保存当前页面内容** saves a custom `payload` (or DOM-fallback `state`) to `<name>.saved.json`, the current DOM to `<name>.saved.html`, and archives each round under `<name>.saved-history/`. Saves require write permission and are refused for symlinked targets; after a save, when auto-wake is on and the Side Panel is connected, the bridge notifies Gemini to read the result. Gemini reads the JSON with `fs_read_batch`.

### 4. Side Panel & Quick Commands
- **One consistent look**: mist and teal in **Light / Dark theme**, a connection line that shows which part is broken, and full **English / Chinese** live language switching (Settings → Display).
- **Real-Time Quota + Quick Commands**: two bars track the official 5-hour & weekly Gemini quotas and the time left until each resets; below it, three **Quick** split buttons keep the most-used action one click away and the rest in a ▾ menu:
  - **Chat**: `Pack & New` (Smart Project Handoff + auto Task mode + send); menu: `Build handoff`, `New chat`
  - **Reply**: `Copy Reply`; menu: `Copy code`, `Save new image` (zero tokens)
  - **MCP**: `Call MCP` (insert `@GemSideMCP`); menu: `Resend with @` (auto-prepend `@` and resend last prompt if MCP drops)
  - `Open folder` sits in the file list header.
- **Resizable, Collapsible Bottom Dock**: 5 live-badged tabs — **Tools** (click to expand full args/output), **Active Jobs**, **Outputs**, **Diffs**, and **Goals** — plus automatic dropped-MCP detection.

### 5. Two-Way Interaction, Live Previews & Workbench

**Chat → Side Panel**
- **Push deliverables to the panel**: `show_in_panel` sends files, folders or a localhost URL straight into the Side Panel (images / PDF / video / text open immediately; Office shows Locate/Open). Rapid pushes become numbered chips you can switch between; reopening the panel replays the last push (within 3 minutes).
- **Clickable path tokens**: local paths and filenames in Gemini's reply are clickable — click opens the item in the panel, Ctrl+click reveals it in the file manager, Alt+click opens it with the OS default app. Detection supports the legacy `<user-query>` / `<model-response>` markup, Gemini's current `main.chat-app article` UI, the React frontend's `section[data-test-id=user-query]` / `section[data-test-id=model-response]` sections, plus open Shadow DOM fallback. Bare filenames are resolved in the current Side Panel folder first, then as a unique workspace subdirectory match; ambiguous names report candidates instead of guessing.

  ![Clicking a path token opens the image in the Side Panel](assets/optional-path-preview.png)

- **Panel state for the model**: the panel reports what you're viewing (directory / file / kind) to the bridge; `get_panel_state` lets Gemini read the current view, permission mode, active jobs and pending approvals.
- **Zero-token harvest**: `harvest_gemini_images` saves generated images from the chat into the workspace (listed under **Outputs**); the **Save new image** quick command downloads the latest image through the browser instead.
- **Live file watcher**: the **Changes** tab lists live filesystem events; Checkpoints with red/green diff and Undo are created by the file tools above.

**Side Panel → Chat**
- **Push anything into Gemini's composer**: from the file list's row send button (images / PDF / video) or the preview toolbar — images, full PDFs, **full videos (≤100MB, 3MB chunks)**, audio, or the **current video frame** (with timestamp). Direct pushes upload and then auto-send; no local path is inserted automatically (use the row's cite button for paths). `push_image_to_gemini` with `auto_send=true` sends after the current reply ends. Large files also offer "Path Only" to insert a relative path instead.
- **Insert path / URL / @GemSideMCP** into the composer (`insertPathToChat`, "Insert Path" / "Insert URL"), or send a message directly (`send-text`).
- **Quick commands**: Pack & New (project handoff + open a new chat + send), Copy Reply and Call MCP one click away; Build handoff, New chat, Copy code, Save new image and Resend with @ in their ▾ menus; Open folder in the file list header.
- **Goals & wake**: goal reminders can auto-send `wake_text` (panel open via SSE, panel closed via background alarm); background job completion can wake the chat too.

**Built-in side panel viewers**
- **Images**: inline; **PDF**: built-in PDF viewer (iframe); **Video**: inline player (≤200MB, bigger files use "Open"); **Audio**: no inline player — click the file to open its preview toolbar and use "Send Audio" / "Path Only" (or Locate / Open).
- **Text / Markdown / source code**: fast preview (up to 20k chars, 5MB cap) with Locate / Open; **CSV / TSV** open as a table.
- **HTML**: Page ↔ Source toggle, refresh, open in new tab.
- **Office (docx / xlsx / pptx)**: Locate / Open (and `search_files` extracts .docx / .xlsx text).
- **Local frontend dev loop**: build/edit an `.html` / CSS / JS frontend with Gemini in the workspace, preview it in the panel (Page/Source), or point the **Web** bar at a `localhost` dev server (refresh + insert URL). Edit → preview → fix, all inside the panel.

**Workbench & session helpers**
- Resizable, collapsible bottom dock with live badges: **Tools** (expandable args/result), **Active Jobs** (tail + kill), **Outputs** (click to preview), **Changes** (diff + Undo), **Goals**.
- **Dropped-MCP detection**: detects when the connector is forgotten and offers "Resend with @" (auto-prepends `@GemSideMCP` and resends the last prompt) or inserts `@GemSideMCP`.
- **Quota & burn-rate ETA**: 5-hour & weekly usage from same-origin `/usage` (15-min polling + manual refresh) and, when the 5h quota would run out before it resets, an estimate of when.
- **Permissions & approvals**: read / write / full switch, high-risk approval sheet, three-way **Ask first** command policy (Every / Auto / Never; replaces the old approval-gate toggle); light/dark theme and EN/ZH live switch in Settings → Display.

**Panel UX & configuration details**
- **Workspace menu**: click the workspace name in the header, then pick a recent folder or paste a path and click Switch — the bridge switches its active workspace immediately (persisted to `data/workspace.txt`), the file tree resets to the new root and the file watcher follows. Recent workspaces are remembered in the menu.
- **File browser**: breadcrumb navigation, a filter box when a folder has 6+ items, and per-row buttons to send the file (images / PDF / video) or cite its relative path into the chat.
- **Side Panel settings**: one page with **Connection**, **Tunnel**, **Permissions** and **Display** sections. Connection (local bridge address, the Sidecar Token as access token, MCP mention prefix) requires **Test & Save** (probes `/api/permission` with the token, stores in `chrome.storage.local`, reloads the panel); tunnel mode/restart, permission and display choices apply immediately. The command policy lives on the toolbar and is not duplicated in settings. **Revoke all authorizations** removes OAuth access/refresh tokens. The sidecar API is served on a local-only port (default 8769); previews are served only from the local-only preview port (default 8770), and the tunnel exposes only MCP + OAuth.
- **Preview toolbar**: Back, **Locate** (reveal in the file manager) and **Open** (OS default app) — direct OS commands (`explorer /select`, `cmd start`, `open -R`, `xdg-open`), no helper process. Escape closes the preview, the web bar and Settings.
- **Web bar**: URL field + Go (`localhost` / `127.0.0.1` only), Refresh, ↗ open in a new browser tab, Page/Source toggle for workspace HTML (source view up to 30k chars), and Insert URL into the chat.
- **Bottom dock**: drag the splitter to resize (height remembered), ⌄ to collapse. **Tools** rows click to expand full args/result; **Active Jobs** rows click to tail the log live (1.5 s) and have a Kill button; recent background jobs show done or failed (click for the output tail); **Diffs** — View opens a line-numbered diff view, Undo reverts, reverted rows are marked, and Live File Watcher rows open previews on click; **Outputs** rows preview on click; **Goals** have a Mark done button.
- **Header**: the workspace name, the connection line Chat → Tunnel → MCP → this computer (click Tunnel or MCP to open its settings; the broken part is marked) and the Settings button. Language (EN/中文) and theme (first run follows the system preference, then remembers) live in **Settings → Display**; the ↻ button refreshes the quota and shows the last update time on hover; the auto-wake toggle (pause goal/background wakes; see Goals below) sits on the access row.
- **Path tokens**: hovering shows a hint (click = panel preview, Ctrl = locate, Alt = open). If the side panel is closed, clicking a path opens it automatically and then shows the file. Ordinary links, navigation, buttons and composer text are excluded. After an extension reload/update the in-page script is automatically replaced and verified with a version ping.
- **Save new image**: the quick command downloads the latest generated image via the browser (Downloads folder); the MCP tool `harvest_gemini_images` writes images into the workspace instead.
- **Tool caveats**: `capture_screenshot` desktop mode is Windows-only (PowerShell, DPI-aware primary screen); `mode="tab"` requires the side panel open. `open_file` / Open only allow document/media extensions (PDF, images, Office, text, common audio/video); executables, scripts and macOS `.app` bundles are rejected — use `run_cmd` for those. Locate and folder opens are unrestricted. `capture_screenshot mode="tab"` additionally needs the optional tab-screenshot grant from the Side Panel settings (revocable there) and refuses unless the active tab in the Side Panel's window is Gemini, so it cannot capture another site's active tab. Workspace HTML previews run in a sandboxed iframe with same-origin for the separate preview origin (CSP blocks external connections/images/forms while allowing local fetch and inline scripts/styles); root-level HTML previews can read the whole workspace and show a warning, so only preview trusted pages. localhost dev-server previews stay unsandboxed. On macOS/Linux, killed/timed-out commands terminate the whole process group.

### 6. Goals, Reminders & Auto-Wake

- **Goals instead of a to-do list**: `add_goal` creates a goal with `every` (minimum 10 minutes, e.g. "30m", "1h"; max 50 goals), optional `wake_text` / `wake_target` (default `@latest`, or a chat title/URL fragment to select one Gemini tab) and periodic reminders until `complete_goal`; `update_goal` / `list_goals` manage them. The **Wake** button beside the access switches pauses goal/background wakes (approval wakes still work). The panel's **Goals** tab shows elapsed time, interval, next reminder and wake text/status.
- **MCP tunnel modes (opt-in)**: **Settings → Tunnel** with **Off / Keep on / Auto (browser session)**. The bridge manages a foreground `tailscale funnel <port>`. Off stops the managed tunnel. Keep on keeps it running without any browser heartbeat while the bridge is alive. Auto starts it after the side panel has been opened in this browser session and stops it about 2–3 minutes after the browser instance closes (closing only the side panel does not stop it). If a same-port Tailscale Funnel already exists (e.g. from a manual `--bg`), the bridge adopts it and removes only its own entry when the managed mode stops; other entries on port 443 make the bridge refuse to start. Tailscale only; manual `tunnel.mjs` still works. **Tunnel** in the header's connection line reports the managed Funnel's public health (including the public `/mcp` OAuth challenge and OAuth metadata); **Restart tunnel** in the same settings section restarts the managed tunnel.
- **Wake on reminder**: when a goal fires with `wake_text`, the message is sent to the current Gemini conversation — panel open via SSE (content script), panel closed via the extension's background alarm polling `/api/reminders` every minute (system notification + send). Wakes trigger a reply and consume quota.
- **Wake on job completion**: background `run_cmd` supports `wake_on_done` + `wake_text`; when the job finishes, the chat is woken automatically so Gemini can continue without you polling.
- **Wake after delayed approval**: if you click "Allow" after the 18s fast path already returned `pending_approval`, the server issues a 5-minute one-time grant and wakes the chat to re-run the blocked command.
- **`wake_gemini` / direct send**: sends a message to the current Gemini tab (no debug port) — used for manual nudges and the automation above. When the model calls it during its own active reply, the wake text is queued and sent after that reply ends; repeated calls replace the pending text rather than stacking sends.
- **Handoff / Pack & New**: builds a project handoff (workspace, permission, panel focus, goals, artifacts, checkpoints, recent jobs, conversation summary) and injects it as the first message of a new chat.

### Complete MCP Toolset
| Category | Tools |
| :--- | :--- |
| Files & Search | `fs_read_batch`, `fs_write_batch`, `fs_edit_file`, `fs_manage`, `search_files` |
| Execution | `run_cmd` (sync, background, inline Python/Node, completion wake) |
| Multimodal & UI | `push_image_to_gemini`, `harvest_gemini_images`, `capture_screenshot`, `preview_grid`, `show_in_panel`, `get_panel_state`, `open_file`, `sidecar_guide` |
| Goals & Wake | `add_goal`, `update_goal`, `complete_goal`, `list_goals`, `wake_gemini` |

## What Makes GemSideMCP Different

- **Official MCP channel, no CDP**: uses Gemini Web's native Remote MCP connector (Streamable HTTP + OAuth 2.1 PKCE) over your own HTTPS tunnel — no API key, no reverse-proxy/cookie scraping, no CDP/9222. The Side Panel's file upload/harvest/wake/quota helpers still use page automation through the extension and depend on Gemini's current DOM/internal `/usage` endpoint, so future Gemini UI changes may temporarily break them. The selector registry currently covers the legacy `<user-query>` / `<model-response>` DOM, the plain-markup `main.chat-app article` UI (December 2026), the React frontend's `section[data-test-id=user-query]` / `section[data-test-id=model-response]` sections (v1.0.34) and open Shadow DOM variants; extension reloads force-reinject and version-check the in-page script.
- **Change safety**: file-tool writes/edits, single-file deletes, file move/copy overwrites, and directory move/copy/delete (bounded snapshots) create Checkpoints for diff/undo; `run_cmd` changes are not snapshotted.
- **Security by design**: local OAuth Approval PIN, per-client secrets for dynamic registration, redirect-URI allowlist, Sidecar Token only in request headers (short-lived tickets for SSE/preview), command confirmation policies (auto high-risk only / every command / full no-approval), and a high-risk approval card that shows the **full** command (explicit confirm over 2000 chars, hard reject over 20000).
- **Two-way, not one-way**: Gemini pushes deliverables into the panel (`show_in_panel`, clickable paths, focus reporting), and the panel pushes images / PDFs / full videos / audio / frames into Gemini's composer — plus built-in viewers for images, PDF, video, audio, text, HTML and Office files, and an edit→preview loop for local frontends.

## Quick Start (Step-by-Step)

### Step 1 — Setup, expose HTTPS & start the local bridge
1. Require **Node.js >= 20** on Windows, macOS or Linux (optional: `pip install -r requirements-optional.txt` for PDF grids via `preview_grid`; desktop screenshot mode is Windows-only). On Windows, the command sandbox compiles a small C# helper with the built-in .NET Framework `csc.exe`; if it cannot be built, `run_cmd` is refused (other tools still work). The bridge adds Deny entries for its own capability SID to its data, code and helper folders, the extension's storage and source folders, and their parent folders; `node scripts/sandbox-acl.mjs --remove` removes them when uninstalling.
2. Clone/download this repository and, from its root, run setup (generates Sidecar Token, OAuth Client ID / Secret and OAuth Approval PIN in `data/`, and creates `.env`):
   ```bash
   node setup.mjs
   ```
   Non-interactive (useful for AI agents): `node setup.mjs --workspace "<abs path>" --public-url "<https://...>" --non-interactive --json --redact-secrets`. If you do not know the public URL yet, you can leave the local default for now; the tunnel helper in the next step will write `MCP_PUBLIC_URL` into `.env`. Start the server only after the tunnel step so it reads the final URL.
3. Expose port `8768` over HTTPS (default `8768`; customizable via `node setup.mjs --port <PORT>` — the extension permits any local port). The Sidecar API is served on `127.0.0.1:8769` (MCP port + 1) and previews on `127.0.0.1:8770` (sidecar port + 1); neither local port is exposed by the tunnel. The helper below **requires the `.env` from the previous step**:
   ```bash
   node scripts/tunnel.mjs
   ```
   It auto-detects Tailscale / cloudflared, starts the tunnel, and writes `MCP_PUBLIC_URL` into `.env`. Manual options — full step-by-step guide: **[TUNNEL.md](TUNNEL.md)**:
   - **Tailscale Funnel (Recommended, stable URL)**: `tailscale funnel 8768` (manually use foreground; `scripts/tunnel.mjs` defaults to `--bg`; remove with `tailscale funnel --https=443 off`)
   - **Cloudflare Tunnel**: `cloudflared tunnel --url http://127.0.0.1:8768`
   - **Custom HTTPS**: Caddy / Nginx / ngrok / Frp forwarding to `127.0.0.1:8768`
4. Start the server:
   ```bash
   node server/server.mjs
   ```
   *(Windows silent launcher: double-click `scripts/windows/start-hidden.vbs`.)*

### Step 2 — Enable Chrome Developer Mode & Load Extension (Chrome only)
1. Open `chrome://extensions` in Chrome.
2. Turn ON **Developer mode** (top-right).
3. Click **Load unpacked** (top-left) and select the `extension/` folder in this repo.
4. Pin **GemSideMCP** to your Chrome toolbar.

> **Chrome developer mode is only for loading this unpacked extension** (`chrome://extensions` → Load unpacked). It is **not** the switch for the Gemini MCP connector — Gemini's custom MCP is added from `自定义 → 关联应用` as described in Step 3, and does not require developer mode.
5. Open `https://gemini.google.com`, open the **GemSideMCP** Side Panel, set the **Local bridge address** to the `sidecar_url` printed by `setup.mjs` (default `http://127.0.0.1:8769`; an old `http://127.0.0.1:8768` default is migrated automatically), paste your Sidecar Token into **Access token**, and click **Test & Save**. The MCP part of the connection line at the top turns teal when it is connected. Chrome 123 or later is required.

### Step 3 — Add Custom Remote MCP Server in Gemini Web
1. On `https://gemini.google.com`, open Gemini's custom apps entry: **Customize → Apps → Add custom → Connect to an MCP server** (Chinese UI: **自定义 → 关联应用 → + 自定义 → 连接到 MCP 服务器**; labels vary by account/region) and add a custom MCP server.
2. Fill in:
   - **Name**: `GemSideMCP`
   - **Server URL**: `<YOUR_HTTPS_URL>/mcp` (e.g. `https://your-host.tailxxxx.ts.net/mcp`)
   - **Authentication**: **OAuth** (enter the auto-generated `OAuth Client ID` and `OAuth Client Secret` from `setup.mjs` if prompted; dynamic registration is also supported)
3. Click **Save / Connect** → the local OAuth consent page opens. Enter the **OAuth Approval PIN** (printed by `setup.mjs`, also stored in `data/auth_pin.txt`) and approve. The PIN is required so that nobody who knows your tunnel URL can authorize themselves.
4. Type `@GemSideMCP list files in my workspace` in Gemini chat to verify.

> **Gemini prerequisites & privacy**: custom MCP apps may not be available on work/school accounts or in all regions. Tool results (including local file contents you ask Gemini to read) can appear in your Gemini activity/history. Check the current Gemini requirements; the Chinese UI works as well.

> **Security notes**
> - OAuth consent requires the local Approval PIN; dynamic clients get their own secret, and `/token` verifies client credentials + PKCE. Keep `data/` private (it is gitignored).
> - OAuth redirect URIs are restricted to Gemini/Google HTTPS hosts — `gemini.google.com` and Google's OAuth relay `oauth-redirect.googleusercontent.com` — plus loopback (`http://127.0.0.1` / `http://localhost`); `/authorize` and `/approve` re-check the redirect against the client's registered allowlist.
> - Fresh installs start in **Read-only** mode. **Workspace (`write`)** allows file edits and `run_cmd`; **Full** additionally allows paths outside the workspace. `run_cmd` executes with your OS user privileges. On Windows/macOS it cannot read the bridge `data/` directory or the extension's token storage and cannot modify the bridge or extension code, in every mode (Windows: de-elevated restricted token + ACL; macOS: Seatbelt). It is still not a general OS sandbox: **write permission lets a command take over your account and, through it, the bridge.** Linux has no sandbox. The high-risk approval card is a best-effort guard. If you raise permissions, prefer the **Confirm every command** policy. Raising permissions or loosening the command policy through the API needs a confirmation in the side panel.
> - Your bridge is exposed through your own HTTPS tunnel; anyone who can reach it can call `/mcp` only with a valid OAuth token.
> - The Sidecar Token is sent in an `x-gsc-token` request header; SSE and inline preview iframes use short-lived (10 min) tickets, so the long-lived token never appears in URLs. Tickets are accepted only by `/api/events` and path-bound `/preview` URLs. Previews are served only from a separate local-only port (default 8770; the sidecar port no longer serves `/preview`). Preview HTML responses carry a CSP (`connect-src 'self'`, self-only images/media/forms) plus a sandbox with scripts + same-origin for that preview origin, so it keeps fetch/localStorage while blocking external exfiltration. Root-level HTML still binds the whole workspace and shows a warning; only preview trusted pages.
> - Sidecar APIs (`127.0.0.1:8769`) and previews (`127.0.0.1:8770`) are bound to local-only ports; the public tunnel port serves only MCP + OAuth. OAuth refresh tokens rotate on use and can be revoked from the panel.

## FAQ

**Do I need a Gemini API key?** No. GemSideMCP uses Gemini's official Remote MCP connector and your existing `gemini.google.com` session — no API key, no reverse proxy, no cookie scraping.

**Is this affiliated with Google?** No. It is an independent open-source project.

**Does it require CDP / a `9222` debugging port?** No. All browser interactions (file attach, image harvest, wake-up, quota) run through the Chrome Side Panel extension. No `--remote-debugging-port`, no dedicated Chrome profile.

**Do path clicks work with the new Gemini chat UI?** Yes. The selector registry recognizes the legacy `user-query` / `model-response` markup, the plain-markup `main.chat-app article` UI used by Gemini in December 2026, the React frontend's `section[data-test-id=user-query]` / `section[data-test-id=model-response]` sections (added in v1.0.34), and open Shadow DOM variants. Bare filenames can resolve to files in workspace subdirectories; if the same name exists more than once, the panel reports the candidates instead of opening a guessed file.

**Which MCP clients work?** Any client that supports Streamable HTTP + OAuth 2.1 (Gemini Web custom MCP connectors, Claude Code, Cursor, …). The Side Panel UI is tailored for Gemini Web.

**Is it safe to expose through a tunnel?** Defaults to Read-only; OAuth consent requires a local Approval PIN; dynamic clients get per-client secrets; redirect URIs are allowlisted; high-risk commands require side-panel approval with the full command shown; command policies add confirm-every-command or full no-approval modes. `run_cmd` runs with your OS privileges; the Windows/macOS sandbox only protects the bridge's keys, its code and the extension's token storage, so write permission still means a command can take over your account. Only raise permissions for clients you trust, and prefer confirm-every-command when you do. Sidecar APIs are served on a local-only port (default 8769) and are not exposed by the tunnel.

**What are the requirements?** Node.js >= 20 on Windows, macOS or Linux, Chrome (Manifest V3), an HTTPS ingress for the local MCP port (Tailscale Funnel, Cloudflare Tunnel, or your own Caddy/Nginx tunnel), and optionally Python + `requirements-optional.txt` for `preview_grid` PDF contact sheets. Desktop screenshot mode is Windows-only.

**What does "zero reverse proxy" mean?** It means GemSideMCP does not reverse-proxy Gemini's web API or scrape cookies — Gemini reaches the local bridge through its official MCP connector. Exposing the local bridge over HTTPS still needs a tunnel (Tailscale Funnel, Cloudflare Tunnel, Caddy/Nginx, …).

## Behind the Project

GemSideMCP began as a personal project. I wanted a more seamless way to use Gemini Web on Windows, make better use of my existing quota, and give Gemini the ability to work directly with my local environment.

The entire project was developed in **four days, entirely through natural language**, in collaboration with several AI models.

| Contributor | Responsibility |
|---|---|
| **Author** | Product direction, technical ideas, solution design, workflow decisions, and final validation |
| **DeepSeek V4.1-1214** | Primary development and implementation |
| **Claude Opus 5.5** | Security reviews and vulnerability analysis |
| **Gemini 4 Neon** | Real-world functional testing and validation |
| **OpenAI Codex** | Visual identity, demo production, and README presentation |

Throughout development, I proposed ideas and implementation approaches, while the AI models helped translate them into working software. Each model contributed its own strengths to the process.

Most core features were completed within the first two days. The remaining time was dedicated to refining user interactions, strengthening security boundaries, and improving reliability.

Google may eventually bring similar native capabilities to Gemini on Windows. In the meantime, I built something that meets my own needs today and decided to share it with anyone who might find it useful.

---

## 中文完整介绍与使用指南

### 项目定位
**把日常 Chrome 里的官方网页版 Gemini（`gemini.google.com`）变成能读写本机文件、跑脚本、收发多模态素材、预览本地网页的桌面级 AI 工作台。**  
无需逆向反代抠 Cookie、无需等官方桌面客户端、无需开启 `9222` 调试端口，纯 Node.js（≥ 20）零 npm 依赖。

> 界面预览：见上方 [Preview](#preview)（完整界面、操作流程 GIF、画廊保存/自动唤醒与 Checkpoint Diff）。
>
> **最近更新（v1.0.38，2026-12）：**
> - 修复 **保存图片 / `harvest_gemini_images`**：`lh3.google.com` / `lh3.googleusercontent.com` 上的图片改由 Chrome 扩展上下文读取，不再被页面的 Canvas 跨域限制拦住（“无法读取图片像素（可能跨域受限）”）。
> - 需要重新加载一次未打包扩展，以授予新增的两个 Google 图片 CDN host 权限。
> - 包含 v1.0.37 的 `run_cmd` 超时放宽、v1.0.36 的 Tailscale Funnel 502 修复和 v1.0.35 的侧栏界面重做。
>
> 完整历史：[CHANGELOG.md](CHANGELOG.md) · [Releases](https://github.com/TCYDev/gem-side-mcp/releases)。

### 架构与安全边界
- **官方协议直连**：通过 Gemini 网页版原生 Remote MCP（Streamable HTTP + OAuth 2.1 PKCE）配合自建 HTTPS 隧道（Tailscale / Cloudflare 等）接入。
- **100% 零 9222 / CDP**：传图/传视频、收生成图、标签页截图、自动唤醒全部通过 Chrome 侧栏扩展 RPC 完成，无需启动调试模式浏览器。
- **最小权限范围**：扩展的 `host_permissions` 限于 `gemini.google.com`、Google 图片 CDN（`lh3.google.com` / `lh3.googleusercontent.com`，仅用于取回对话中已显示的图片）以及本机入口；标签页截图另需授权的 `<all_urls>` 是可选项，可在侧栏设置中授权或撤销，且只允许截当前窗口正在显示的 Gemini 标签页。
- **工作区边界与三档权限**：文件工具和 `run_cmd` 的工作目录限定在当前工作区；支持 **只读 / 工作区 / 完全** 三档实时切换。`run_cmd` 以你的系统用户身份运行。**Windows / macOS** 上，任何权限档位下命令都在一个窄沙箱里：读不到桥的 `data/` 密钥目录和扩展存 token 的浏览器存储，改不了桥、沙箱助手和扩展的代码；Windows 上即使桥以管理员身份运行，命令也会降为普通权限。这不是通用 OS 沙箱：**开了写权限，命令仍能改你账户能改的其他任何东西，进而接管你的账户和桥本身。** Linux 没有沙箱。

### 核心功能一览
1. **本地文件、局部改写与一键撤回**
   - 内置 `fs_read_batch`、`fs_write_batch`、`fs_edit_file`（局部精准补丁，保留 CRLF/LF）、`fs_manage`、`search_files`。
   - `fs_write_batch`、`fs_edit_file`、单文件删除、文件 `move`/`copy` 覆盖以及目录 `move`/`copy`/`delete` 会自动记录 **Checkpoint 快照**，侧栏「变更」面板支持 Diff 与撤回；目录快照上限 2000 文件 / 50MB，超限会明确提示且无法完整撤回；`run_cmd` 的改动不做快照。
2. **命令托管与防超时高危审批门**
   - `run_cmd` 支持同步、内联 Python/Node 脚本与后台托管（实时日志尾、随时终止、跑完自动唤醒对话）。
   - 命中删目录、越界写入等高危操作时自动拦截并在侧栏顶部弹出醒目审批卡；18 秒快速通道 + 5 分钟一次性放行凭证，超时后点击允许也能自动唤醒续跑。
   - 顶栏「命令」三选一可切「命令确认策略」：逐条确认 / 自动（仅高危，默认）/ 不审批（权限档位和命令沙箱仍生效，但写权限下等于让模型不经你同意以你的身份做事）；没有白名单，也没有「始终允许」；前台、后台、内联 Python/Node 同规则。通过接口调高权限、放宽命令策略都要在侧栏确认后才生效。
3. **零 9222 多模态双向传输与本地网页预览**
   - 侧栏一键向对话发送本地原图、视频当前帧、**整段视频**（3MB 分片直传，最高 100MB）、PDF 与音频；
   - 支持零额度保存 Gemini 生成图（`harvest_gemini_images`）、桌面全屏（Windows）/ 标签页截图（`capture_screenshot`，标签页截图需侧栏打开、当前窗口活动标签为 Gemini 且已授权，权限可在设置里撤销）、多图与大 PDF 按页拼图（`preview_grid`）；
   - 支持**交互式本地 HTML 看板**：页面主动声明 `<meta name="gsc-preview-save" content="1">` 后才注入 `GSC.saveCurrentPage()`；放「保存当前页面内容」按钮，自定义 `payload`（无参数时以 DOM 采集的 `state` 兜底）、当前 DOM 会保存为 HTML 同目录的 `<name>.saved.json` / `<name>.saved.html`，每轮另归档到 `<name>.saved-history/`；保存需要写权限，保存后若自动唤醒开启且侧栏已连接会自动通知 Gemini，随后用 `fs_read_batch` 读取；
   - 内置 **本地网站预览**，支持工作区 `.html`（网页/源码一键切换）及 `localhost` 开发服务器内联预览。
4. **侧栏与快捷命令**
   - 雾白配雾青的统一界面，顶部连接线直接标出断在哪一段；支持 **浅色 / 深色主题** 与 **全量中 / 英双语** 实时切换（设置 →「界面」）；
   - 两条额度进度条展示官方 5 小时 / 每周真实额度和距离重置的时间；下方 **快捷命令** 是三个拆分按钮，最常用的一键直达，其余在 ▾ 下拉里：
     - **对话**：`交接新开`（自动打包项目上下文 + 切任务模式并发送）；下拉：`生成交接`、`新建对话`
     - **内容**：`复制回复`；下拉：`复制代码`、`保存新图`（零额度）
     - **MCP**：`调用 MCP`；下拉：`补 @ 重发`（掉工具一键救场）
     - `打开目录` 移到文件列表头部右侧。
   - 底部可拖拽调高、可一键折叠的 5 面板（`工具` 可展开完整参数与返回、`运行中`、`交付`、`变更`、`目标`）+ 掉 MCP 自动检测提醒。

### 5. 双向互动、侧栏预览与工作台

**对话 → 侧栏**
- `show_in_panel` 把文件、目录或 localhost 网址直接推到侧栏：图片 / PDF / 视频 / 文本立即预览，Office 显示定位 / 打开；连续推送会变成可切换的编号标签；重新打开侧栏会回放最近一次推送（3 分钟内）。
- 对话回复里的本地路径 / 文件名**可点击**：点击 → 侧栏预览；Ctrl+点击 → 在资源管理器定位；Alt+点击 → 用系统默认程序打开。同时兼容旧版 `<user-query>` / `<model-response>`、Gemini 当前 `main.chat-app article` 结构、React 新版界面的 `section[data-test-id=user-query]` / `section[data-test-id=model-response]` 容器，并带 open Shadow DOM 后备；只出现文件名时会先在侧栏当前目录查找，再在工作区子目录中解析唯一匹配，重名会列出候选而不是猜一个。
- 侧栏把当前浏览的目录 / 文件 / 类型上报给桥，`get_panel_state` 让 Gemini 能读到你正在看什么、当前权限、运行中的任务和待审批项。
- `harvest_gemini_images` 把生成图零额度存回工作区（进入「交付」列表）；快捷命令里的「保存新图」则是通过浏览器下载。
- 文件一有变动，「变更」会显示实时文件事件；写/改/删的 Checkpoint（可 Diff/撤回）由上面列出的文件工具产生。

**侧栏 → 对话**
- 文件列表行内发送按钮（图片 / PDF / 视频）或预览工具栏一键把**原图**、**完整 PDF**、**整段视频（≤100MB，3MB 分片）**、**音频**、**视频当前帧（带时间戳）**直传进 Gemini 输入框；大文件还可选「仅插路径」。
- 「插路径」「插网址」「调用 MCP」把相对路径 / URL / `@GemSideMCP` 插入输入框；也可以用 `send-text` 直接替你发消息。
- 快捷命令：`交接新开`（打包上下文 + 新对话 + 发送）、`复制回复`、`调用 MCP` 一键直达；`生成交接`、`新建对话`、`复制代码`、`保存新图`、`补 @ 重发` 在各自的 ▾ 下拉里；`打开目录` 在文件列表头部。
- 目标提醒可自动发 `wake_text`（侧栏开着走 SSE，关着走后台定时）；后台任务结束也能自动唤醒对话。

**侧栏内置查看器**
- **图片**内嵌；**PDF** 内置阅读器（iframe）；**视频**内嵌播放（≤200MB，超大用「打开」）；**音频**没有内嵌播放——点开文件后在预览工具栏用「发音频」/「仅插路径」（或定位 / 打开）。
- **文本 / Markdown / 源码**快速预览（最多 20k 字符、5MB），带定位 / 打开；**CSV / TSV** 以表格显示。
- **HTML**：网页 / 源码一键切换、刷新、新标签页打开。
- **Office（docx / xlsx / pptx）**：定位 / 打开；`search_files` 还能抽取 .docx / .xlsx 文本。
- **本地前端边写边看**：让 Gemini 在工作区创建 / 修改 `.html` + CSS / JS，侧栏直接预览（可看源码、可刷新）；也可以把 **Web** 栏指向 `localhost` 开发服务器。改 → 看 → 再改，全程不用切窗口。

**工作台与会话辅助**
- 底部可拖拽 / 可折叠 5 面板：**工具**（展开参数与返回）、**运行中**（日志尾 + 终止）、**交付**（点击预览）、**变更**（Diff + 撤回）、**目标**。
- **掉 MCP 检测**：识别「连接器被忘掉」并给出「补 @ 重发上一句」或插入 `@GemSideMCP`。
- **额度与消耗速率**：5 小时 / 每周额度由内容脚本同源读取 `/usage`（15 分钟轮询 + 手动刷新），如果按当前速度会在重置前用完，会提示大约还能用多久。
- 权限三档切换、高危审批弹层、命令策略三选一（顶栏，逐条 / 自动 / 不审批，替代原审批门开关）；浅色 / 深色主题、中 / 英实时切换（设置 →「界面」）。

**侧栏细节与配置**
- **工作区切换**：点顶部的工作区名称，选最近用过的目录，或粘贴路径点「切换」，立即切换桥的活动工作区（写入 `data/workspace.txt`），文件树回到新根目录，文件监听跟随；最近用过的工作区会留在菜单里。
- **文件浏览**：面包屑导航；文件夹有 6 项以上出现筛选框；每行有「发送」按钮（图片 / PDF / 视频）和「引用路径」按钮（把相对路径插入对话）。
- **侧栏设置**：一页四段「连接 / 隧道 / 授权 / 界面」。连接里的本地桥地址（默认 `http://127.0.0.1:8769`，仅本机；旧默认 8768 会自动迁移）、访问令牌（即 Sidecar Token）、唤醒前缀需要「测试并保存」（探测 `/api/permission`、写入 `chrome.storage.local` 后重载侧栏）；隧道模式/重启、授权和界面选项点击即生效。命令确认策略在工具栏直接切换，设置页不再重复。「撤销全部授权」会撤销 OAuth access/refresh token；预览走独立本机端口 `http://127.0.0.1:8770`（侧栏端口 + 1）；隧道端口只暴露 MCP + OAuth，不转发侧栏接口与预览端口。
- **预览工具栏**：返回、**定位**（资源管理器选中）、**打开**（系统默认程序）——直接用系统命令（Windows `explorer /select` / `cmd start`，macOS `open -R` / `open`，Linux `xdg-open`），不需要额外 helper；Esc 关闭预览 / 网页栏 / 设置。
- **网页栏（Web）**：URL 输入 + 访问（仅 `localhost` / `127.0.0.1`）、刷新、↗ 浏览器新标签打开、工作区 HTML 的「看源码 / 看网页」切换（源码最多 30k 字符）、「插网址」到对话。
- **底部面板**：拖动分隔条调高（高度记忆）、⌄ 折叠；**工具** 行点击展开完整参数 / 返回；**运行中** 行点击实时看日志尾（1.5 秒刷新）+ 终止；最近后台任务显示完成 / 失败（点击看输出尾）；**变更** —— 「看改动」打开带行号的对比视图，撤回后该行标记「已撤回」，实时文件监听行点击即可预览；**交付** 行点击预览；**目标** 卡片有「完成」按钮。
- **顶栏**：工作区名称、连接线「对话 → 隧道 → MCP → 本机」（断开的一段会标出来，点隧道或 MCP 直达对应设置）和设置按钮。语言（中 / EN）与浅 / 深主题（首次跟随系统，之后记住选择）在 **设置 →「界面」**；额度旁的 ↻ 用来刷新，悬停可看更新时间；自动唤醒总开关（暂停目标/后台完成唤醒）在权限行。
- **路径点击**：悬停有提示（点击 = 侧栏预览，Ctrl = 定位，Alt = 打开）；侧栏没开时点击路径会自动打开侧栏再定位到该文件。普通链接、导航、按钮和输入框不参与路径识别；扩展更新后页面脚本会自动强制替换并通过版本握手校验。
- **保存新图**：快捷命令里的「保存新图」通过浏览器下载最新生成图（进浏览器下载目录）；MCP 工具 `harvest_gemini_images` 则是把图存进工作区。
- **工具注意**：`capture_screenshot` 的 desktop 模式仅 Windows（PowerShell，DPI 感知主屏全屏）；`mode="tab"` 需要侧栏打开、当前窗口活动标签为 Gemini 且已授权（可在设置里撤销）；否则拒绝截图。`open_file` / 「打开」只允许 PDF、图片、Office、纯文本与常见音视频，脚本/可执行文件和 macOS `.app` 包会被拒绝（请用 `run_cmd`）；定位和打开文件夹不受限。工作区 HTML 预览在独立预览源中允许 same-origin（CSP 禁止外部连接/图片/表单，保留本地 fetch 与内联脚本/样式）；根目录 HTML 仍可读取整个工作区并会提示，只预览可信页面。localhost 开发服务器预览不受影响。macOS/Linux 上超时或终止会结束整个进程组。

### 6. 目标、提醒与自动唤醒

- **用「目标」代替待办清单**：`add_goal` 可设周期 `every`（最小 10 分钟，如 30m / 1h；最多 50 个目标）和可选 `wake_text` / `wake_target`（默认 `@latest`，或对话标题/URL 片段以选择单个 Gemini 标签页），到点周期性提醒直到 `complete_goal`；`update_goal` / `list_goals` 管理。侧栏「目标」面板显示已进行时长、周期、下次提醒、唤醒内容/状态；权限行的「唤醒」按钮可暂停目标与后台完成唤醒（审批放行唤醒不受影响）。
- **MCP 隧道模式（可选，仅 Tailscale）**：侧栏 **设置 →「隧道」** 中的三态选择器：**关闭 / 保持开启 / 随浏览器自动**。由桥托管前台 `tailscale funnel <端口>`：**关闭**会停止并移除托管隧道；**保持开启**不依赖浏览器心跳，只要桥还活着就保持运行；**随浏览器自动**在当前浏览器会话打开过侧栏后启动，浏览器实例关闭约 2–3 分钟后自动关闭（仅关闭侧栏不会关闭）。若已存在同端口的 Tailscale Funnel（如手动 `--bg`），桥会接管并在托管模式停止时只撤自己的条目；443 端口上若还有其他 Serve/Funnel 条目，桥会拒绝启动。顶部连接线的「隧道」显示该托管 Funnel 的公网健康（含公网 `/mcp` 的 OAuth 挑战和 OAuth 元数据），同一段设置里的「重启隧道」按钮用于重启托管隧道。仅支持 Tailscale；手动 `tunnel.mjs` 仍可用。
- **到点自动唤醒**：带 `wake_text` 的目标触发时自动给当前 Gemini 对话发消息——侧栏开着走 SSE（内容脚本发送）；侧栏关着由扩展后台每分钟轮询 `/api/reminders`（系统通知 + 内容脚本发送）。唤醒会带动一轮回复、消耗额度。
- **运行结束唤醒**：后台 `run_cmd` 支持 `wake_on_done` + `wake_text`，命令跑完自动唤醒对话让 Gemini 继续处理。
- **延迟审批后唤醒**：若在 18 秒快速通道返回 `pending_approval` 之后才点「允许执行」，服务端颁发 5 分钟一次性放行凭证并自动唤醒对话重跑被拦截的命令。
- **`wake_gemini` / 直接发送**：无需调试端口，向当前 Gemini 标签页发送一条消息；手动催办和上面的自动唤醒都走它。模型在本轮回复执行期间调用时，消息会排队到本轮结束后自动发送（重复调用只替换待发文本，不叠加发送）。
- **交接（Handoff / Pack & New）**：把工作区、权限、侧栏焦点、目标、交付物、检查点、最近后台任务、最近对话打包成新对话的第一段消息。

### 差异化亮点

- **官方 MCP 通道，不是 CDP**：走 Gemini Web 原生 Remote MCP 连接器（Streamable HTTP + OAuth 2.1 PKCE）+ 你自己的 HTTPS 隧道，不用 API Key、不反代抠 Cookie、不开 CDP/9222。侧栏的传图/收图/唤醒/额度等功能仍依赖扩展对 Gemini 页面的自动化与内部 `/usage` 接口，未来 Gemini 前端改版仍可能让这些功能暂时失效；选择器已兼容旧版 `<user-query>` / `<model-response>`、2026-12 的 `main.chat-app article` 纯标签 UI、React 新版界面的 `section[data-test-id=user-query]` / `section[data-test-id=model-response]` 容器（v1.0.34）和 open Shadow DOM 变体，扩展更新后会自动强制重注入并校验内容脚本版本。
- **写操作可撤回**：文件工具的写/改/单文件删除、文件 move/copy 覆盖与目录 move/copy/delete 会生成 Checkpoint（目录快照有 2000 文件 / 50MB 上限），可看 Diff、一键撤回（`run_cmd` 除外）。
- **安全是设计的一部分**：OAuth 授权页本机批准码、动态注册客户端独立密钥、回调地址白名单、侧栏令牌只走请求头（SSE / 预览用短时 ticket）、高危审批卡展示**完整命令**（>2000 字符需显式勾选，>20000 字符直接拒绝）、命令确认策略（自动仅高危 / 逐条确认 / 完全）。
- **侧栏工作台，不是聊天壳**：文件树与预览、工具日志、运行中、交付物、变更、目标、额度、浅色/深色主题、中英双语、本地网页内联预览。

### 快速上手（三步完成）
1. **初始化并启动本地桥**
   - 安装 **Node.js >= 20**（如需大 PDF 按页拼图可选装 `pip install -r requirements-optional.txt`）；
   - 在本仓库根目录运行 `node setup.mjs`（自动生成 Sidecar Token、OAuth Client ID / Secret、Approval PIN，并创建 `.env`；非交互用法：`node setup.mjs --workspace "<路径>" --public-url "<HTTPS 地址>" --non-interactive --json --redact-secrets`）。如果暂时不知道公网地址，可先接受默认值，下一步隧道脚本会把 `MCP_PUBLIC_URL` 写入 `.env`；请在隧道步骤完成后再启动桥；
   - 暴露 **MCP 端口**（默认 `8768`，可通过 `node setup.mjs --port <端口>` 自定义）。侧栏接口走独立的本机端口 `127.0.0.1:8769`（MCP 端口 + 1），预览再走 `127.0.0.1:8770`（侧栏端口 + 1），**这两个本机端口都不要随隧道暴露**。`node scripts/tunnel.mjs` 依赖上一步生成的 `.env`，会自动检测 Tailscale / cloudflared 并把公网地址写入 `.env`；详细步骤见 [TUNNEL.md](TUNNEL.md)（Tailscale Funnel（`tailscale funnel 8768`）/ Cloudflare Tunnel（`cloudflared tunnel --url http://127.0.0.1:8768`）等）。注意该脚本默认以 Tailscale `--bg` 方式运行，可用 `tailscale funnel --https=443 off` 只撤这一条；
   - 启动 `node server/server.mjs`（Windows 可双击 `scripts/windows/start-hidden.vbs` 无黑窗后台启动）。
2. **Chrome 开启开发者模式并安装扩展（仅用于加载扩展，不是 Gemini MCP 开关）**
   - 打开 `chrome://extensions` → 开启右上角 **「开发者模式」** → 点击左上角 **「加载已解压的扩展程序」** 选中 `extension/` 文件夹 → 将 **GemSideMCP** 固定到工具栏；
   - 这里的「开发者模式」只是 Chrome 加载未打包扩展用的，**不是 Gemini MCP 的开关**；Gemini 的 MCP 连接按下面第 3 步在 Gemini 里添加，不需要开发者模式；
   - 打开 `https://gemini.google.com`，点开右侧边栏，填入本地桥地址（`setup.mjs` 输出的 `sidecar_url`，默认 `http://127.0.0.1:8769`；旧默认 8768 会自动迁移）并把 `Sidecar Token` 粘贴到「访问令牌」，点击 **「测试并保存」**，顶部连接线的 MCP 一段变成雾青色即可。需要 Chrome 123 或更高版本。
3. **在 Gemini 网页版添加自定义 Remote MCP**
   - 打开 `https://gemini.google.com` → **自定义 → 关联应用 → + 自定义 → 连接到 MCP 服务器**（中文界面可直接用，文案可能因区域/账号略有差异）；
   - 名称填 `GemSideMCP`，服务器地址填 `<公网HTTPS地址>/mcp`，认证选 **OAuth**（如要求填写 Client ID / Secret 直接粘贴 `setup.mjs` 生成的值）；
   - 保存后在跳转的本机授权页输入 **本机授权码**（`setup.mjs` 输出的 `oauth_approval_pin`，也存于 `data/auth_pin.txt`）再点 **允许**，回到对话输入 `@GemSideMCP 列出当前工作区文件` 验证连通即可。
   - 注意：Gemini 自定义 MCP 可能不支持工作/学校账号，部分地区或账号也不一定可见；工具返回的本地文件内容可能进入 Gemini 活动记录，请留意隐私。

   > **安全说明**：OAuth 授权页必须输入本机授权码，别人即使知道你的公网地址也无法自助授权；动态注册客户端各自持有独立密钥，`/token` 会校验客户端凭据 + PKCE；回调地址只允许 Gemini/Google HTTPS（`gemini.google.com` 与 Google OAuth 回调 `oauth-redirect.googleusercontent.com`）或本机回环（127.0.0.1 / localhost），`/authorize` 与 `/approve` 会再次核对。全新安装默认 **只读** 权限；`run_cmd` 以当前系统用户身份执行；Windows/macOS 上命令读不到 `data/` 密钥目录和扩展的 token 存储、改不了桥和扩展的代码，但仍不是通用 OS 沙箱：写权限下命令可以接管你的账户，进而接管桥。高危审批只是模式匹配兜底；请在信任客户端时才调高权限，并优先用「逐条确认」。`data/` 已被 gitignore，请勿手动提交。侧栏接口与本机预览分别监听独立本机端口（默认 8769 / 8770）；隧道端口只提供 MCP + OAuth。预授权 ticket 只用于 `/api/events` 与绑定目录的预览 iframe（预览含 CSP + sandbox，且预览只在 8770 提供）。OAuth refresh token 使用时轮换，可在侧栏「撤销全部授权」。

### 常见问题（FAQ）

- **需要 Gemini API Key 吗？** 不需要。走官方 Remote MCP + 你自己的 `gemini.google.com` 会话，不用 API Key、不用反代、不抠 Cookie。
- **和 Google 官方有关系吗？** 没有，独立开源项目。
- **必须开 9222 / CDP 吗？** 不用，浏览器操作全部由 Chrome 侧栏扩展完成，不需要调试端口和独立 Chrome Profile。
- **新版 Gemini 界面的路径点击还能用吗？** 可以。选择器同时识别旧版 `user-query` / `model-response`、2026-12 的 `main.chat-app article` 纯标签界面、React 新版界面的 `section[data-test-id=user-query]` / `section[data-test-id=model-response]` 容器（v1.0.34 起）和 open Shadow DOM 变体；只写文件名时可在工作区子目录中解析，若存在多个同名文件会列出候选而不会擅自打开。
- **安全吗？** 默认只读；OAuth 授权要填本机授权码；动态注册客户端独立密钥；回调地址白名单；高危命令需在侧栏确认并展示完整命令，可选「逐条确认」或「完全（不审批）」命令策略。`run_cmd` 以当前系统用户身份运行；Windows/macOS 上命令读不到桥的密钥目录和扩展 token、改不了桥和扩展代码，但仍不是通用 OS 沙箱，写权限下命令可以接管你的账户。请只对你信任的客户端提高权限，提高时优先选「逐条确认」。
- **支持哪些 MCP 客户端？** 任何支持 Streamable HTTP + OAuth 2.1 的客户端（Gemini Web 自定义连接器、Claude Code、Cursor 等），侧栏 UI 主要面向 Gemini Web。
- **环境要求？** Node.js ≥ 20（Windows / macOS / Linux 均可）、Chrome（Manifest V3）、一个把 MCP 端口暴露成 HTTPS 的公网入口（Tailscale Funnel / Cloudflare Tunnel，或 Caddy、Nginx 等隧道）；PDF 拼图可选装 Python 依赖；桌面截图模式仅支持 Windows。
- **「零反代」是什么意思？** 指不反代 Gemini 网页接口、不抠 Cookie（Gemini 通过官方 MCP 连接器连本机桥）；把本机桥暴露给 Gemini Web 仍然需要一个 HTTPS 入口——Tailscale Funnel、Cloudflare Tunnel 或 Caddy / Nginx 都可以。

### 项目背后的故事

我最初做 GemSideMCP，是为了让自己在 Windows 上用网页版 Gemini 时更顺手。我想充分利用已有的额度，也希望 Gemini 能直接在我的本地环境中工作。

我和多个 AI 模型一起，**全程用自然语言沟通，花了四天完成开发**。

| 参与者 | 主要分工 |
|---|---|
| **作者** | 确定产品方向，提出技术思路，设计解决方案和工作流程，负责最终验收 |
| **DeepSeek V4.1-1214** | 承担主要开发工作，负责功能实现 |
| **Claude Opus 5.5** | 安全审查与漏洞分析 |
| **Gemini 4 Neon** | 在实际使用场景中测试和验证功能 |
| **OpenAI Codex** | 视觉设计、演示制作与 README 排版优化 |

开发过程中，我经常会提出自己的想法和具体的实现思路。几个 AI 模型各有所长，帮我把这些想法变成了可以实际使用的软件。

前两天，我们完成了大部分核心功能。剩下的时间主要用来打磨交互细节、完善安全边界、提高可靠性。

将来，Google 或许会让 Windows 上的 Gemini 原生支持类似的功能。我想先解决自己眼下的需求，于是做了 GemSideMCP，也决定把它开源，分享给有需要的人。

## License & Disclaimer

Released under the [MIT License](LICENSE). GemSideMCP is an independent open-source project and is not affiliated with or endorsed by Google. Users are responsible for reviewing commands approved through the high-risk gate and securing their HTTPS tunnel.
