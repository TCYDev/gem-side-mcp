# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `1.0.x` | Yes |

## Security Model Overview

GemSideMCP runs a local MCP server on your machine and exposes an OAuth 2.1 (PKCE) endpoint through your own HTTPS tunnel:

- **Authentication**: Access to `/mcp` is protected by OAuth 2.1 + PKCE; local Side Panel control APIs require the generated Sidecar Token stored in `data/`.
- **Workspace Sandbox**: File operations and commands are confined to the configured workspace directory unless explicitly elevated via the 3-level permission switch.
- **High-Risk Approval Gate**: Destructive or out-of-workspace operations require explicit confirmation in the Side Panel.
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

## Security Hardening (v1.0.1)

The OAuth and approval flows were hardened after an independent audit:

- **OAuth consent requires a local Approval PIN** (`data/auth_pin.txt`); approval attempts are rate-limited (10 failures / 10 minutes).
- **Dynamic client registration** now issues a per-client secret, stores registered `redirect_uris`, requires redirect URIs to be Gemini/Google HTTPS hosts (`gemini.google.com`, `*.google.com`, `oauth-redirect.googleusercontent.com`) or loopback, and is rate-limited.
- **Authorization** validates the client, the redirect URI (registered allowlist) and PKCE (S256). Authorization codes are single-use, bound to client + redirect, and expire in 10 minutes.
- **Token endpoint** requires client authentication for both `authorization_code` and `refresh_token` grants; legacy refresh tokens are migrated to the pre-registered client.
- **Sidecar auth** moved out of URLs: `x-gsc-token` / `Authorization: Bearer` header comparison is constant-time; SSE and inline preview iframes use 10-minute tickets. Debug dumps (`last-authorize.json`, `last-approve-url.txt`) were removed.
- **Approval gate**: the card shows the full command (no truncation); one-time grants are fingerprinted from the full tool arguments; commands over 2000 characters require an explicit confirmation; commands over 20000 characters are rejected.
- Fresh installs default to **Read-only** permission.

### Known limitations (by design)

- `run_cmd` executes with the OS user's privileges and is **not OS-sandboxed**. `write` / `full` permission modes and the high-risk approval gate are guardrails, not a security boundary.
- The high-risk approval gate is a pattern-based guard (best-effort), not a complete policy engine.
- Exposing the bridge through a tunnel makes `/register`, `/authorize`, `/approve` and `/token` reachable from the internet; authorization is protected by the Approval PIN and redirect allowlist. Keep the tunnel off when not in use.
