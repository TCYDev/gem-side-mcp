# Security Policy

## Preview, tunnel lifecycle and runtime hardening

- Preview HTML is served only by the local-only preview listener (default 8770); the sidecar port no longer serves `/preview`. Preview HTML responses carry a CSP (`connect-src 'self'`, self-only media/images/forms, inline scripts/styles allowed) plus a sandbox with scripts + same-origin for the preview origin; root-level HTML previews can still read the workspace and show a warning.
- The opt-in auto tunnel (toolbar Tunnel switch) is a foreground `tailscale funnel <port>` child managed by the bridge. Extension heartbeats activate it after the side panel is opened in a browser session and keep it alive; it stops about 2–3 minutes after the browser closes. Closing only the side panel does not stop it. A same-port existing Funnel is adopted and reset when auto mode stops; other Funnel targets are not clobbered. Tailscale only; manual `tunnel.mjs --foreground` remains available.
- DCR clients that never completed authorization are evicted after a 5-minute grace period when the 200-client cap is reached.
- Background goal wakes now select one Gemini tab (`wake_target`; default `@latest` = active or most recently accessed Gemini tab). macOS `.app` bundles are rejected by open; POSIX command timeouts terminate the process group.

## Command policy and snapshots

- The Side Panel connection card offers three command policies: **Auto (high-risk only)** (default), **Confirm every command**, and **Full (no approval)**. There is no allowlist and no always-allow action; approvals are one-shot. The policy applies to foreground, background, and inline Python/Node `run_cmd` calls; the OS-level key read isolation (Windows/macOS) is separate and applies in every mode.
- Directory `move`/`copy`/`delete` snapshots are bounded (2000 files / 50 MB); over-limit results are reported explicitly and are not fully recoverable. `run_cmd` changes are not snapshotted.
- These controls are approval-layer guardrails, not OS sandboxing. `run_cmd` still runs with the bridge user's privileges.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.x` | Yes |

## Security Model Overview

GemSideMCP runs a local MCP server on your machine and exposes an OAuth 2.1 (PKCE) endpoint through your own HTTPS tunnel:

- **Authentication**: Access to `/mcp` is protected by OAuth 2.1 + PKCE; local Side Panel control APIs require the generated Sidecar Token stored in `data/`. Sidecar APIs are served on one local-only port and previews on another local-only port (defaults 8769 and 8770) (default 8769); the public port serves only `/mcp` and OAuth endpoints.
- **Workspace Boundaries**: File-tool operations and `run_cmd` working directories are confined to the workspace via the 3-level permission switch. `run_cmd` runs with the user's OS privileges. On Windows and macOS it is key-isolated from the bridge `data/` directory at the OS level (Windows restricted token + Deny ACE; macOS Seatbelt), in every permission mode; it is not a general OS sandbox. On Linux there is no key-isolation fallback.
- **High-Risk Approval Gate**: Pattern-matched high-risk commands, recursive directory deletion and out-of-workspace writes pause for Side Panel confirmation. This is a best-effort guard, not a complete policy engine.
- **Extension Scope**: `extension/manifest.json` restricts `host_permissions` to `https://gemini.google.com/*`, `http://127.0.0.1/*`, and `http://localhost/*`.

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

- `run_cmd` executes with the OS user's privileges. On Windows/macOS the bridge `data/` directory is protected by an OS-level key-read sandbox in every permission mode (Windows helper is built from `server/win-sandbox/GscSandbox.cs`; macOS uses `sandbox-exec`); it remains a narrow key sandbox, not a general OS sandbox. `write` / `full` modes and the high-risk approval gate are guardrails for other resources, not a general security boundary. Linux has no key-isolation fallback.
- The high-risk approval gate is a pattern-based guard (best-effort), not a complete policy engine. Command policy `auto`/`every` keep the gate on; `full` skips approval prompts while permission boundaries and OS-level key isolation still apply.
- Exposing the bridge through a tunnel makes `/register`, `/authorize`, `/approve` and `/token` reachable from the internet; authorization is protected by the Approval PIN and redirect allowlist. Keep the tunnel off when not in use.
