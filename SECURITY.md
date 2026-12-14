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
