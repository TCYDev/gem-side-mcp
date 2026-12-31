# Security Policy

## Write permission means control of your account

With **Workspace (`write`)** or **Full** permission, `run_cmd` runs any command as your OS user. It can use the network, change any file your account can write, add startup items, scheduled tasks or shell profiles, and change other programs, including the browser. Through any of these it can take over your account and, through the account, the bridge itself. The protections below remove the cheap, direct ways to take over the bridge; they do not change this. If you raise the permission level, set the command policy to **Confirm every command** and read each command before allowing it. Do not choose **Full (no approval)** because of the key isolation.

## Command sandbox (Windows / macOS)

Every `run_cmd` (foreground, background, inline Python/Node) and the bundled Python helper run in a sandbox, in every permission mode and command policy.

- **Windows**: a small helper (built from `server/win-sandbox/GscSandbox.cs` with the system .NET Framework `csc.exe` into `%LOCALAPPDATA%\GemSideMCP\bin`) starts the command under a restricted token. The child is de-elevated even when the bridge runs as administrator: only SeChangeNotifyPrivilege is kept, administrator-equivalent groups are deny-only, integrity is at most Medium. The token carries a per-install capability SID, and Deny entries for that SID protect:
  - **no access**: the bridge `data/` directory (tokens, PIN, client secret) and this extension's browser storage (`Local Extension Settings/<id>`, which holds the side-panel token);
  - **read-only**: the helper directory, `server/`, the repository root when the bridge runs from a checkout, the running Node runtime directory, the unpacked extension source directory, and paths listed in `MCP_PROTECT_PATHS` (for example a launcher script folder);
  - **no rename / delete**: every parent folder of the above (this folder only, up to the home directory, never the volume root), so a protected folder cannot be moved away and replaced.
  The helper is pinned by SHA-256 and re-checked before every command; if it changed, `run_cmd` is refused until the bridge restarts. If the helper cannot be built or the data directory cannot be protected, `run_cmd` is refused. `GET /api/sandbox` shows the status and every protected path; `node scripts/sandbox-acl.mjs --list | --remove` lists or removes the entries.
- **macOS**: a Seatbelt (`sandbox-exec`) profile with the same three classes of rules. It has not been tested on a Mac.
- **Linux**: no sandbox; commands can read the data directory.
- Model file tools refuse the data directory and the read-only directories above in every mode.
- Programs the bridge itself starts outside the sandbox (taskkill, PowerShell for desktop screenshots, the file opener, tailscale) are started by absolute path, never looked up in PATH: PATH often contains folders that sandboxed commands can write (an installer that granted Users write access, `%LOCALAPPDATA%\Microsoft\WindowsApps`, Homebrew prefixes, or a listed folder that does not exist yet), and a same-named program planted there would run with the bridge's rights. They also get an environment without per-user code-loading hooks (`NODE_OPTIONS`, `PYTHON*`, .NET profiler variables, `DYLD_*`/`LD_PRELOAD`; PowerShell modules from the system folder only). Tailscale is used only from its standard install location or `MCP_TAILSCALE_BIN`.
- If you add your own helpers that the bridge runs outside the sandbox, keep their scripts and interpreters where commands cannot write (for example the data directory or a path in `MCP_PROTECT_PATHS`).

What it does not cover: anything else your account can change (see above), reading the memory of other processes of the same user (including the browser), and tampering with the browser profile or other programs to run code later.

## Settings changes need the side panel

Raising the permission level, loosening the command policy or turning the approval gate off through the sidecar API does not apply directly: the API answers `202` with a pending request, which takes effect only after `POST /api/settings/confirm`. The side panel confirms changes it started after your own dialog and asks you separately about any request it did not start. Tightening applies at once. Anything holding the side-panel token can also call the confirm API, so this makes such a change visible rather than preventing it; keeping the token unreadable (see above) is what matters.

## Preview, tunnel lifecycle and runtime hardening

- Preview HTML is served only by the local-only preview listener (default 8770); the sidecar port no longer serves `/preview`. Preview HTML responses carry a CSP (`connect-src 'self'`, self-only media/images/forms, inline scripts/styles allowed) plus a sandbox with scripts + same-origin for the preview origin; root-level HTML previews can still read the workspace and show a warning.
- The opt-in managed MCP tunnel (Settings → Tunnel: off / keep on / auto) is a foreground `tailscale funnel <port>` child managed by the bridge. In auto mode, extension heartbeats activate it after the side panel is opened in a browser session and keep it alive; it stops about 2–3 minutes after the browser closes. Closing only the side panel does not stop it. Keep-on mode keeps it running without browser heartbeats while the bridge is alive. A same-port existing background Funnel is adopted, and only that entry is removed when the managed mode stops (`tailscale funnel --https=<port> off`); the bridge never runs `tailscale funnel reset`. If anything else uses port 443 (file or text handlers, other proxies, TCP forwards, another foreground session), the bridge refuses to start and leaves it alone. Tailscale only; manual `tunnel.mjs --foreground` remains available.
- DCR clients that never completed authorization are evicted after a 5-minute grace period when the 200-client cap is reached.
- Background goal wakes now select one Gemini tab (`wake_target`; default `@latest` = active or most recently accessed Gemini tab). macOS `.app` bundles are rejected by open; POSIX command timeouts terminate the process group.

## Command policy and snapshots

- The Side Panel toolbar offers three command policies: **Confirm every command**, **Auto (high-risk only)** (default), and **Full (no approval)**. There is no allowlist and no always-allow action; approvals are one-shot. The policy applies to foreground, background, and inline Python/Node `run_cmd` calls; the command sandbox (Windows/macOS) is separate and applies in every mode. Switching to a looser policy asks for confirmation.
- Directory `move`/`copy`/`delete` snapshots are bounded (2000 files / 50 MB); over-limit results are reported explicitly and are not fully recoverable. `run_cmd` changes are not snapshotted.
- These controls are approval-layer guardrails, not OS sandboxing. `run_cmd` still runs with the bridge user's privileges.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.x` | Yes |

## Security Model Overview

GemSideMCP runs a local MCP server on your machine and exposes an OAuth 2.1 (PKCE) endpoint through your own HTTPS tunnel:

- **Authentication**: Access to `/mcp` is protected by OAuth 2.1 + PKCE; local Side Panel control APIs require the generated Sidecar Token stored in `data/`. Sidecar APIs are served on one local-only port and previews on another local-only port (defaults 8769 and 8770) (default 8769); the public port serves only `/mcp` and OAuth endpoints.
- **Workspace Boundaries**: File-tool operations and `run_cmd` working directories are confined to the workspace via the 3-level permission switch. `run_cmd` runs with the user's OS privileges (de-elevated on Windows). On Windows and macOS it cannot read the bridge `data/` directory or the extension's token storage and cannot modify the bridge, helper or extension code (see "Command sandbox"); it is not a general OS sandbox, and write permission still means control of your account. On Linux there is no sandbox.
- **High-Risk Approval Gate**: Pattern-matched high-risk commands, recursive directory deletion and out-of-workspace writes pause for Side Panel confirmation. This is a best-effort guard, not a complete policy engine.
- **Page-content save endpoint**: Preview HTML can POST its current selection/DOM to `/preview/__gsc_save`. It requires a bound preview ticket and **write permission** (read-only refuses), confines pages to the workspace/ticket directory, uses `insideWorkspaceWrite`, rejects symlinked target paths/components, takes Checkpoint snapshots before overwriting the latest files, and writes only the sibling `.saved.json` / `.saved.html` plus timestamped copies in `.saved-history/` (8 MB request limit; 2 MB HTML snapshot limit at the client). The helper is injected only when the page carries `<meta name="gsc-preview-save" content="1">`. Auto-notify reuses `wake_gemini` semantics and is skipped when auto-wake is disabled or the Side Panel is not connected. External network access remains blocked by the preview CSP.
- **Extension Scope**: `extension/manifest.json` restricts active `host_permissions` to `https://gemini.google.com/*`, Google's image CDN hosts (`https://lh3.google.com/*` and `https://lh3.googleusercontent.com/*`, used to fetch images already shown in the chat), `http://127.0.0.1/*`, and `http://localhost/*`. Tab screenshots require Chrome's `<all_urls>` permission, so `<all_urls>` is declared in `optional_host_permissions` and requested only after the user clicks **Allow tab screenshots** in the Side Panel; the same button revokes it via `chrome.permissions.remove`, and capture is refused unless the active tab in the Side Panel's window is Gemini. Content scripts remain limited to `gemini.google.com`.

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, please report them privately using GitHub's Private Vulnerability Reporting:

- [Report a vulnerability on GitHub](https://github.com/TCYDev/gem-side-mcp/security/advisories/new)

Please include:
1. A description of the vulnerability and its potential impact.
2. Steps to reproduce or a minimal proof of concept.
3. Affected component (`server/`, `extension/`, `setup.mjs`, or OAuth flow).

We will acknowledge receipt within 72 hours and work with you to verify and release a fix before public disclosure.

## Security Hardening (v1.0.1–1.0.2)

The OAuth, sidecar, approval and permission flows were hardened in response to a security review:

- **OAuth consent requires a local Approval PIN** (`data/auth_pin.txt`); approval attempts are rate-limited (10 failures / 10 minutes).
- **Dynamic client registration** now issues a per-client secret, stores registered `redirect_uris`, requires redirect URIs to be Gemini/Google HTTPS hosts (`gemini.google.com`, `oauth-redirect.googleusercontent.com`) or loopback, and is rate-limited.
- **Authorization** validates the client, the redirect URI (registered allowlist) and PKCE (S256). Authorization codes are single-use, bound to client + redirect, and expire in 10 minutes.
- **Token endpoint** requires client authentication for both `authorization_code` and `refresh_token` grants; legacy refresh tokens are migrated to the pre-registered client. Refresh tokens are rotated on use, expired tokens are pruned, and `/api/tokens/revoke` (also a Side Panel button) revokes all OAuth grants.
- **Sidecar auth** moved out of URLs: `x-gsc-token` / `Authorization: Bearer` header comparison is constant-time; SSE and inline preview iframes use 10-minute tickets. Tickets are accepted only by `/api/events` (SSE) and `/preview` (bound to the previewed file's directory); workspace HTML preview iframes are sandboxed without same-origin access. Debug dumps (`last-authorize.json`, `last-approve-url.txt`) were removed.
- **Approval gate**: the card shows the full command (no truncation); one-time grants are fingerprinted from the full tool arguments; commands over 2000 characters require an explicit confirmation; commands over 20000 characters are rejected.
- Fresh installs default to **Read-only** permission.

### Known limitations (by design)

- `run_cmd` executes with the OS user's privileges. The Windows/macOS command sandbox protects the bridge's keys, its code and the extension's token storage; it is a narrow sandbox, not a general one. With `write` / `full` a command can still take over the account and, through it, the bridge. Linux has no sandbox.
- The high-risk approval gate is a pattern-based guard (best-effort), not a complete policy engine. Command policy `auto`/`every` keep the gate on; `full` skips approval prompts entirely, so with write permission the model can act as you without asking.
- Exposing the bridge through a tunnel makes `/register`, `/authorize`, `/approve` and `/token` reachable from the internet; authorization is protected by the Approval PIN and redirect allowlist. Keep the tunnel off when not in use.
