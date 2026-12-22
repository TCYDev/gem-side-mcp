# Contributing to GemSideMCP

Thank you for considering contributing to **GemSideMCP**! We welcome bug reports, feature suggestions, documentation improvements, and pull requests.

## Guiding Principles

Before making changes, please keep these core architectural boundaries in mind:

1. **Zero npm Dependencies**: `server/` and `setup.mjs` must remain pure Node.js (`>= 20`) with zero third-party npm runtime dependencies.
2. **100% Zero CDP / Zero `9222`**: All browser interactions must go through standard Chrome Manifest V3 Extension RPC (`extension/`). Do not introduce CDP/remote-debugging dependencies.
3. **Strict Permission Scope**: Extension `host_permissions` must remain restricted to `https://gemini.google.com/*`, `http://127.0.0.1/*`, and `http://localhost/*`.
4. **Workspace Sandbox**: File and command tools must enforce the active workspace boundary and respect the 3-level permission model (`read-only`, `workspace`, `full`).

## Local Development Setup

```bash
git clone https://github.com/TCYDev/gem-side-mcp.git
cd gem-side-mcp
npm run setup
npm start
```

1. Open `chrome://extensions`, enable **Developer mode**, and **Load unpacked** on the `extension/` folder.
2. Configure your Sidecar Token in the Side Panel and check that MCP in the connection line at the top shows as connected.
3. Never commit `.env`, `data/`, logs, or personal workspace paths (already listed in `.gitignore`).

## Verification Before Opening a PR

Run the built-in syntax and manifest check:

```bash
npm run check
```

This verifies:
- All `.mjs` and `.js` files pass `node --check`
- `extension/manifest.json` and `package.json` are valid JSON
- `server/preview_grid.py` passes Python bytecode compilation

## Submitting Pull Requests

1. Fork the repository and create a descriptive branch (e.g., `feat/sidepanel-filter` or `fix/quota-retry`).
2. Keep commits focused and clear (Conventional Commits style preferred, e.g., `feat(extension): ...`, `fix(server): ...`).
3. Fill out the Pull Request template and include screenshots/GIFs for UI changes.

## Reporting Bugs & Suggesting Features

- For bugs, use the [Bug Report](https://github.com/TCYDev/gem-side-mcp/issues/new?template=bug_report.yml) template.
- For feature ideas, use the [Feature Request](https://github.com/TCYDev/gem-side-mcp/issues/new?template=feature_request.yml) template.
- For security vulnerabilities, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
