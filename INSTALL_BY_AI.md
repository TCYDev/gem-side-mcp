# AI Agent Installation Guide — GemSideMCP

This file is designed for coding agents (Claude Code, Cursor, Codex, Windsurf, etc.) to install, configure, and verify **GemSideMCP** automatically with minimal user interaction.

## 1. Environment Pre-Check (Run Automatically)

1. Verify **Node.js >= 20**:
   ```bash
   node -v
   ```
2. Check available HTTPS tunnel CLI (pick the first available):
   - `tailscale status` (Recommended: `tailscale funnel 8768`)
   - `cloudflared --version` (`cloudflared tunnel --url http://127.0.0.1:8768`)
   - Otherwise ask the user for their public HTTPS URL pointing to `127.0.0.1:8768`.
3. Optional (only if user wants PDF contact-sheet grids via `preview_grid`):
   ```bash
   pip install -r requirements-optional.txt
   ```

## 2. Non-Interactive Setup (Run Automatically)

Run `setup.mjs` in non-interactive JSON mode:

```bash
node setup.mjs \
  --workspace "<USER_WORKSPACE_PATH>" \
  --public-url "<PUBLIC_HTTPS_URL>" \
  --non-interactive --json
```

Capture `token`, `oauth_approval_pin`, `mcp_url`, `health_url`, and `extension_dir` from the JSON output.

## 3. Start Server & Verify Health (Run Automatically)

1. Start the server in the background:
   - Windows: `wscript scripts/windows/start-hidden.vbs` (or `node server/server.mjs`)
   - macOS / Linux: `nohup node server/server.mjs > data/server.log 2>&1 &`
2. Assert local health returns HTTP 200 with `"ok": true`:
   ```bash
   curl -s http://127.0.0.1:8768/api/health
   ```
3. Assert public tunnel reaches the same server:
   ```bash
   curl -s <PUBLIC_HTTPS_URL>/api/health
   ```

## 4. Hand Off the Final 3 Manual Clicks to the User

Never ask the user to edit config files. Present this exact 3-step summary:

```text
GemSideMCP is running and verified! Complete these 3 clicks:
1. Chrome: open chrome://extensions -> enable Developer mode -> Load unpacked -> select: <extension_dir>
2. Side Panel: open GemSideMCP side panel on gemini.google.com -> paste Sidecar Token: <token> -> Test & Save
3. Gemini Web: add Remote MCP server URL -> <mcp_url>
   (If prompted for OAuth credentials: Client ID = <oauth_client_id>, Client Secret = <oauth_client_secret>)
   When the OAuth consent page opens, enter the local OAuth Approval PIN: <oauth_approval_pin>
```
