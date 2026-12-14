# GemSideMCP

[![CI](https://github.com/TCYDev/gem-side-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/TCYDev/gem-side-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Chrome MV3](https://img.shields.io/badge/Chrome-Manifest%20V3-4285F4?logo=googlechrome&logoColor=white)](extension/manifest.json)
[![Last Commit](https://img.shields.io/github/last-commit/TCYDev/gem-side-mcp)](https://github.com/TCYDev/gem-side-mcp/commits/main)
[![Glama MCP server](https://glama.ai/mcp/servers/TCYDev/gem-side-mcp/badges/score.svg)](https://glama.ai/mcp/servers/TCYDev/gem-side-mcp)
[![Website](https://img.shields.io/badge/Website-tcydev.github.io%2Fgem--side--mcp-1a73e8)](https://tcydev.github.io/gem-side-mcp/)

**Turn official Gemini Web (`gemini.google.com`) into a local desktop AI workspace — zero reverse proxy, zero Cookie scraping, zero CDP/9222 debugging port.**

GemSideMCP combines a zero-dependency **Node.js Remote MCP Server** (Streamable HTTP + OAuth 2.1 PKCE) with a **Chrome Manifest V3 Side Panel Extension**. Without leaving your everyday Chrome browser, Gemini can safely read/edit local files, run background scripts, inspect multimodal outputs, preview local web apps, and hand off long conversations automatically.

[English Overview](#what-it-can-do) · [Quick Start](#quick-start-step-by-step) · [中文完整介绍与使用指南](#中文完整介绍与使用指南)

## Preview

![GemSideMCP Side Panel — Light & Dark themes](assets/preview-themes.png)

![Checkpoints Diff / Undo and Live File Watcher](assets/preview-diffs.png)

> **Install with your AI assistant (copy & paste to Claude Code / Cursor / Codex):**
>
> ```text
> Clone this repo, read INSTALL_BY_AI.md, detect my Node.js and Tailscale/Cloudflare tunnel environment, run setup.mjs in non-interactive mode, start and verify /api/health, then give me the final 3 manual clicks.
> ```

> 🤖 **For AI agents**: machine-readable summary at [llms.txt](llms.txt) · non-interactive install steps at [INSTALL_BY_AI.md](INSTALL_BY_AI.md).

## Architecture & Security Boundary

- **Official Protocol Only**: Connects to `gemini.google.com` via Gemini's native Remote MCP (OAuth 2.1 + PKCE) over your own HTTPS tunnel (Tailscale Funnel, Cloudflare Tunnel, or a Caddy/Nginx HTTPS ingress).
- **100% Zero CDP / Zero `9222`**: All browser interactions (file/video uploads, image harvesting, tab screenshots, auto-wake) run through standard Chrome Extension RPC — no debug flags, no dedicated Chrome profile.
- **Strict Permission Scope**: Extension `host_permissions` are locked strictly to `https://gemini.google.com/*` and `http://127.0.0.1/*`. It never touches third-party websites or external cookies.
- **Workspace Sandbox & 3-Level Permissions**: File access and command execution are locked to the active workspace directory with live switching between **Read-only**, **Workspace**, and **Full** modes.

## What It Can Do

### 1. Local Files, Surgical Edits & One-Click Undo
- **Tools**: `fs_read_batch`, `fs_write_batch`, `fs_edit_file` (surgical patch preserving CRLF/LF), `fs_manage` (`mkdir` / `move` / `copy` / `delete`), `search_files`.
- **Automatic Checkpoint Diff / Undo**: Every file write or single-file deletion saves a snapshot automatically. Inspect red/green diffs and revert any change in one click from the Side Panel.

### 2. Command Runner & Timeout-Proof High-Risk Approval Gate
- **Sync & Background Jobs (`run_cmd`)**: Run shell commands or inline Python/Node scripts with live log streaming, instant kill, and automatic chat wake-up on completion.
- **High-Risk Approval Gate**: Destructive commands (recursive delete, out-of-workspace writes, etc.) pause and trigger a high-visibility approval card in the Side Panel. Uses an 18s fast-path + 5-minute one-time grant so delayed approvals still wake Gemini cleanly without hitting MCP timeouts.

### 3. Zero-CDP Multimodal Bridge & Local Web Preview
- **Reverse Feed to Chat**: Send local images, video frames, **full MP4/WebM videos** (3MB chunked MAIN-world injection, up to 100MB), PDFs, and audio straight into Gemini's composer.
- **Harvest, Screenshot & Contact Sheets**: Save Gemini-generated images back to disk with zero tokens (`harvest_gemini_images`), capture full desktop or active tab screenshots (`capture_screenshot`), and stitch multi-image or multi-page PDF grids (`preview_grid`).
- **Inline Local Web Preview**: Preview local `.html` files (with Source/Page toggle) or `localhost` dev servers right inside the Side Panel.

### 4. Warm Desktop Side Panel & 3x3 Chat Control Deck
- **Pro Desktop UI**: Unified 1.5px monochrome SVG icons, **Light / Dark theme toggle**, and full **English / Chinese** live language switching.
- **Real-Time Quota + 3x3 Control Deck**: Left side tracks official 5-hour & weekly Gemini quotas; right side puts 9 high-frequency actions one click away:
  - **Chat**: `Pack & New` (Smart Project Handoff + auto Task mode + send), `Handoff`, `New Chat`
  - **Content**: `Copy Reply`, `Save Img` (zero tokens), `Copy Code`
  - **MCP**: `Call MCP` (insert `@GemSideMCP`), `Retry @` (auto-prepend `@` and resend last prompt if MCP drops), `Open Dir`
- **Resizable, Collapsible Bottom Dock**: 5 live-badged tabs — **Tools** (click to expand full args/output), **Active Jobs**, **Outputs**, **Diffs**, and **Goals** — plus automatic dropped-MCP detection.

### Complete MCP Toolset
| Category | Tools |
| :--- | :--- |
| Files & Search | `fs_read_batch`, `fs_write_batch`, `fs_edit_file`, `fs_manage`, `search_files` |
| Execution | `run_cmd` (sync, background, inline Python/Node, completion wake) |
| Multimodal & UI | `push_image_to_gemini`, `harvest_gemini_images`, `capture_screenshot`, `preview_grid`, `show_in_panel`, `get_panel_state`, `open_file`, `sidecar_guide` |
| Goals & Wake | `add_goal`, `update_goal`, `complete_goal`, `list_goals`, `wake_gemini` |

## What Makes GemSideMCP Different

- **Official protocol, not browser automation**: uses Gemini Web's native Remote MCP connector (Streamable HTTP + OAuth 2.1 PKCE) over your own HTTPS tunnel — no API key, no reverse-proxy/cookie scraping, no CDP/9222.
- **Change safety, not just writes**: every file write/edit/delete creates a Checkpoint; inspect red/green diffs and revert any change in one click.
- **Security by design**: local OAuth Approval PIN, per-client secrets for dynamic registration, redirect-URI allowlist, Sidecar Token only in request headers (short-lived tickets for SSE/preview), and a high-risk approval card that shows the **full** command (explicit confirm over 2000 chars, hard reject over 20000).
- **A real workbench, not a chat wrapper**: Side Panel with file tree & previews, tool log, active jobs, outputs, diffs, goals, quota widget, light/dark themes, EN/ZH i18n and inline localhost preview.

## Quick Start (Step-by-Step)

### Step 1 — Setup & Start Local Bridge
1. Require **Node.js >= 20** (optional: `pip install -r requirements-optional.txt` for PDF grids via `preview_grid`).
2. Expose port `8768` over HTTPS (default `8768`; customizable via `node setup.mjs --port <PORT>` — the extension permits any local port). **One-click helper** (auto-detects Tailscale / cloudflared, starts the tunnel and writes `MCP_PUBLIC_URL` into `.env`):
   ```bash
   node scripts/tunnel.mjs
   ```
   Manual options — full step-by-step guide: **[TUNNEL.md](TUNNEL.md)**:
   - **Tailscale Funnel (Recommended, stable URL)**: `tailscale funnel 8768`
   - **Cloudflare Tunnel**: `cloudflared tunnel --url http://127.0.0.1:8768`
   - **Custom HTTPS**: Caddy / Nginx / ngrok / Frp forwarding to `127.0.0.1:8768`
3. Run setup (auto-generates Sidecar Token, OAuth Client ID / Secret and OAuth Approval PIN in `data/`):
   ```bash
   node setup.mjs
   ```
4. Start the server:
   ```bash
   node server/server.mjs
   ```
   *(Windows silent launcher: double-click `scripts/windows/start-hidden.vbs`.)*

### Step 2 — Enable Chrome Developer Mode & Load Extension
1. Open `chrome://extensions` in Chrome.
2. Turn ON **Developer mode** (top-right).
3. Click **Load unpacked** (top-left) and select the `extension/` folder in this repo.
4. Pin **GemSideMCP** to your Chrome toolbar.
5. Open `https://gemini.google.com`, open the **GemSideMCP** Side Panel, paste your **Sidecar Token** from `setup.mjs`, and click **Test & Save** until the header shows `● MCP Online`.

### Step 3 — Add Custom Remote MCP Server in Gemini Web
1. On `https://gemini.google.com`, open **Settings / Extensions / MCP Connectors** and click **Add custom MCP server**.
2. Fill in:
   - **Name**: `GemSideMCP`
   - **Server URL**: `<YOUR_HTTPS_URL>/mcp` (e.g. `https://your-host.tailxxxx.ts.net/mcp`)
   - **Authentication**: **OAuth** (enter the auto-generated `OAuth Client ID` and `OAuth Client Secret` from `setup.mjs` if prompted; dynamic registration is also supported)
3. Click **Save / Connect** → the local OAuth consent page opens. Enter the **OAuth Approval PIN** (printed by `setup.mjs`, also stored in `data/auth_pin.txt`) and approve. The PIN is required so that nobody who knows your tunnel URL can authorize themselves.
4. Type `@GemSideMCP list files in my workspace` in Gemini chat to verify.

> **Security notes**
> - OAuth consent requires the local Approval PIN; dynamic clients get their own secret, and `/token` verifies client credentials + PKCE. Keep `data/` private (it is gitignored).
> - OAuth redirect URIs are restricted to Gemini/Google HTTPS hosts and loopback (`http://127.0.0.1` / `http://localhost`); `/authorize` and `/approve` re-check the redirect against the client's registered allowlist.
> - Fresh installs start in **Read-only** mode. **Workspace (`write`)** allows file edits and `run_cmd`; **Full** additionally allows paths outside the workspace. `run_cmd` executes with your OS user privileges and is **not OS-sandboxed** — the high-risk approval card is a best-effort guard, not a sandbox. Only raise permissions when you trust the client.
> - Your bridge is exposed through your own HTTPS tunnel; anyone who can reach it can call `/mcp` only with a valid OAuth token.
> - The Sidecar Token is sent in an `x-gsc-token` request header; SSE and inline preview iframes use short-lived (10 min) tickets, so the long-lived token never appears in URLs.

## FAQ

**Do I need a Gemini API key?** No. GemSideMCP uses Gemini's official Remote MCP connector and your existing `gemini.google.com` session — no API key, no reverse proxy, no cookie scraping.

**Is this affiliated with Google?** No. It is an independent open-source project.

**Does it require CDP / a `9222` debugging port?** No. All browser interactions (file attach, image harvest, wake-up, quota) run through the Chrome Side Panel extension. No `--remote-debugging-port`, no dedicated Chrome profile.

**Which MCP clients work?** Any client that supports Streamable HTTP + OAuth 2.1 (Gemini Web custom MCP connectors, Claude Code, Cursor, …). The Side Panel UI is tailored for Gemini Web.

**Is it safe to expose through a tunnel?** Defaults to Read-only; OAuth consent requires a local Approval PIN; dynamic clients get per-client secrets; redirect URIs are allowlisted; high-risk commands require side-panel approval with the full command shown. `run_cmd` runs with your OS privileges and is **not** an OS sandbox — only raise permissions for clients you trust.

**What are the requirements?** Node.js >= 20, Chrome (Manifest V3), an HTTPS ingress for the local bridge (Tailscale Funnel, Cloudflare Tunnel, or your own Caddy/Nginx tunnel), and optionally Python + `requirements-optional.txt` for `preview_grid` PDF contact sheets.

**What does "zero reverse proxy" mean?** It means GemSideMCP does not reverse-proxy Gemini's web API or scrape cookies — Gemini reaches the local bridge through its official MCP connector. Exposing the local bridge over HTTPS still needs a tunnel (Tailscale Funnel, Cloudflare Tunnel, Caddy/Nginx, …).

---

## 中文完整介绍与使用指南

### 项目定位
**把日常 Chrome 里的官方网页版 Gemini（`gemini.google.com`）变成能读写本机文件、跑脚本、收发多模态素材、预览本地网页的桌面级 AI 工作台。**  
无需逆向反代抠 Cookie、无需等官方桌面客户端、无需开启 `9222` 调试端口，纯 Node.js（≥ 20）零 npm 依赖。

> 界面预览：见上方 [Preview](#preview)（浅色 / 深色主题与 Checkpoint Diff 面板）。

### 架构与安全边界
- **官方协议直连**：通过 Gemini 网页版原生 Remote MCP（Streamable HTTP + OAuth 2.1 PKCE）配合自建 HTTPS 隧道（Tailscale / Cloudflare 等）接入。
- **100% 零 9222 / CDP**：传图/传视频、收生成图、标签页截图、自动唤醒全部通过 Chrome 侧栏扩展 RPC 完成，无需启动调试模式浏览器。
- **严格安全隔离**：扩展权限严格锁死在 `gemini.google.com` 与 `127.0.0.1`，绝不接管任何第三方外部网站；所有文件与命令默认限定在当前工作区目录，支持 **只读 / 工作区 / 完全** 三档权限实时切换。

### 核心功能一览
1. **本地文件、局部改写与一键撤回**
   - 内置 `fs_read_batch`、`fs_write_batch`、`fs_edit_file`（局部精准补丁，保留 CRLF/LF）、`fs_manage`、`search_files`。
   - 每次写入或单文件删除自动记录 **Checkpoint 快照**，侧栏「变更」面板支持查看红绿 Diff 与一键撤回。
2. **命令托管与防超时高危审批门**
   - `run_cmd` 支持同步、内联 Python/Node 脚本与后台托管（实时日志尾、随时终止、跑完自动唤醒对话）。
   - 命中删目录、越界写入等高危操作时自动拦截并在侧栏顶部弹出醒目审批卡；18 秒快速通道 + 5 分钟一次性放行凭证，超时后点击允许也能自动唤醒续跑。
3. **零 9222 多模态双向传输与本地网页预览**
   - 侧栏一键向对话发送本地原图、视频当前帧、**整段视频**（3MB 分片直传，最高 100MB）、PDF 与音频；
   - 支持零额度保存 Gemini 生成图（`harvest_gemini_images`）、桌面全屏/标签页截图（`capture_screenshot`）、多图与大 PDF 按页拼图（`preview_grid`）；
   - 内置 **本地网站预览**，支持工作区 `.html`（网页/源码一键切换）及 `localhost` 开发服务器内联预览。
4. **温润桌面风侧栏 & 3×3 对话控制台**
   - 统一 1.5px 单色线性 SVG 图标，支持 **浅色 / 深色主题** 与 **全量中 / 英双语** 实时切换；
   - 左侧展示官方 5 小时 / 每周真实额度，右侧提供 **3×3 快捷控制台**：
     - **对话**：`交接新开`（自动打包项目上下文 + 切任务模式并发送）、`生成交接`、`新建对话`
     - **内容**：`复制回复`、`保存新图`（零额度）、`复制代码`
     - **协作**：`调用 MCP`、`补 @ 重发`（掉工具一键救场）、`打开目录`
   - 底部可拖拽调高、可一键折叠的 5 面板（`工具` 可展开完整参数与返回、`运行中`、`交付`、`变更`、`目标`）+ 掉 MCP 自动检测提醒。

### 差异化亮点

- **官方协议直连，不是浏览器自动化黑魔法**：走 Gemini Web 原生 Remote MCP 连接器（Streamable HTTP + OAuth 2.1 PKCE）+ 你自己的 HTTPS 隧道，不用 API Key、不反代抠 Cookie、不开 CDP/9222。
- **写操作可撤回**：每次写入 / 改写 / 删除自动生成 Checkpoint，侧栏看红绿 Diff、一键撤回。
- **安全是设计的一部分**：OAuth 授权页本机批准码、动态注册客户端独立密钥、回调地址白名单、侧栏令牌只走请求头（SSE / 预览用短时 ticket）、高危审批卡展示**完整命令**（>2000 字符需显式勾选，>20000 字符直接拒绝）。
- **侧栏工作台，不是聊天壳**：文件树与预览、工具日志、运行中、交付物、变更、目标、额度、浅色/深色主题、中英双语、本地网页内联预览。

### 快速上手（三步完成）
1. **初始化并启动本地桥**
   - 安装 **Node.js >= 20**（如需大 PDF 按页拼图可选装 `pip install -r requirements-optional.txt`）；
   - 暴露端口（默认 `8768`，可通过 `node setup.mjs --port <端口>` 自定义，扩展已允许任意本地端口）。一键脚本 `node scripts/tunnel.mjs` 会自动检测 Tailscale / cloudflared 并把公网地址写入 `.env`；详细步骤见 [TUNNEL.md](TUNNEL.md)（Tailscale Funnel（`tailscale funnel 8768`）/ Cloudflare Tunnel（`cloudflared tunnel --url http://127.0.0.1:8768`）等）；
   - 运行 `node setup.mjs`（自动随机生成 Sidecar Token 与 OAuth Client ID / Secret，无需去任何平台申请），然后运行 `node server/server.mjs`（Windows 可双击 `scripts/windows/start-hidden.vbs` 无黑窗后台启动）。
2. **Chrome 开启开发者模式并安装扩展**
   - 打开 `chrome://extensions` → 开启右上角 **「开发者模式」** → 点击左上角 **「加载已解压的扩展程序」** 选中 `extension/` 文件夹 → 将 **GemSideMCP** 固定到工具栏；
   - 打开 `https://gemini.google.com`，点开右侧边栏，粘贴 `Sidecar Token` 点击 **「测试并保存」**，看到顶栏亮绿灯 `● MCP 在线` 即可。
3. **在 Gemini 网页版添加自定义 Remote MCP**
   - 打开 `https://gemini.google.com` → 进入设置/工具里的 **添加自定义 MCP 服务器**；
   - 名称填 `GemSideMCP`，服务器地址填 `<公网HTTPS地址>/mcp`，认证选 **OAuth**（如要求填写 Client ID / Secret 直接粘贴 `setup.mjs` 生成的值）；
   - 保存后在跳转的本机授权页输入 **本机授权码**（`setup.mjs` 输出的 `oauth_approval_pin`，也存于 `data/auth_pin.txt`）再点 **允许**，回到对话输入 `@GemSideMCP 列出当前工作区文件` 验证连通即可。

   > **安全说明**：OAuth 授权页必须输入本机授权码，别人即使知道你的公网地址也无法自助授权；动态注册客户端各自持有独立密钥，`/token` 会校验客户端凭据 + PKCE；回调地址只允许 Gemini/Google HTTPS 或本机回环（127.0.0.1 / localhost），`/authorize` 与 `/approve` 会再次核对。全新安装默认 **只读** 权限；`run_cmd` 以当前系统用户身份执行、**没有 OS 沙箱**，高危审批只是模式匹配兜底，请在信任客户端时才调高权限。`data/` 已被 gitignore，请勿手动提交。

### 常见问题（FAQ）

- **需要 Gemini API Key 吗？** 不需要。走官方 Remote MCP + 你自己的 `gemini.google.com` 会话，不用 API Key、不用反代、不抠 Cookie。
- **和 Google 官方有关系吗？** 没有，独立开源项目。
- **必须开 9222 / CDP 吗？** 不用，浏览器操作全部由 Chrome 侧栏扩展完成，不需要调试端口和独立 Chrome Profile。
- **安全吗？** 默认只读；OAuth 授权要填本机授权码；动态注册客户端独立密钥；回调地址白名单；高危命令需在侧栏确认并展示完整命令。`run_cmd` 以当前系统用户身份运行、**没有 OS 沙箱**，请只对你信任的客户端提高权限。
- **支持哪些 MCP 客户端？** 任何支持 Streamable HTTP + OAuth 2.1 的客户端（Gemini Web 自定义连接器、Claude Code、Cursor 等），侧栏 UI 主要面向 Gemini Web。
- **环境要求？** Node.js ≥ 20、Chrome（Manifest V3）、一个把本机桥暴露成 HTTPS 的公网入口（Tailscale Funnel / Cloudflare Tunnel，或 Caddy、Nginx 等隧道）；PDF 拼图可选装 Python 依赖。
- **「零反代」是什么意思？** 指不反代 Gemini 网页接口、不抠 Cookie（Gemini 通过官方 MCP 连接器连本机桥）；把本机桥暴露给 Gemini Web 仍然需要一个 HTTPS 入口——Tailscale Funnel、Cloudflare Tunnel 或 Caddy / Nginx 都可以。

## License & Disclaimer

Released under the [MIT License](LICENSE). GemSideMCP is an independent open-source project and is not affiliated with or endorsed by Google. Users are responsible for reviewing commands approved through the high-risk gate and securing their HTTPS tunnel.
