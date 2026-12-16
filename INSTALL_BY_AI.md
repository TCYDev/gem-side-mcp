# AI Agent Installation Guide — GemSideMCP

This file is designed for coding agents (Claude Code, Cursor, Codex, Windsurf, etc.) to install, configure, and verify **GemSideMCP** automatically with minimal user interaction.

## 1. Environment Pre-Check (Run Automatically)

1. Verify **Node.js >= 20**:
   ```bash
   node -v
   ```
2. Check available HTTPS tunnel CLI (pick the first available):
   - `tailscale status` (recommended when available)
   - `cloudflared --version`
   - Otherwise ask the user for their public HTTPS URL pointing to `127.0.0.1:8768`.
   - **Do not run `node scripts/tunnel.mjs` before `setup.mjs`**: the helper requires `.env`, which setup creates. If the user already knows the HTTPS URL, pass it to setup with `--public-url`. If not, run setup first (step 2), then run `node scripts/tunnel.mjs`; it writes `MCP_PUBLIC_URL` into `.env`. Detailed guide: `TUNNEL.md`.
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
  --non-interactive --json --redact-secrets
```

Capture `mcp_url`, `health_url`, `sidecar_url`, `sidecar_health_url`, `preview_url`, and `extension_dir` from the JSON output. **Do not read or echo secret values** (`token`, `oauth_client_secret`, `oauth_approval_pin` are null with `--redact-secrets`); tell the user to copy them from the `secret_files` paths (`data/sidecar_token.txt`, `data/client_secret.txt`, `data/auth_pin.txt`).

If the tunnel URL is not known yet, run setup **first** without `--public-url` (this creates `.env` and the keys), then run `node scripts/tunnel.mjs --provider tailscale|cloudflare` and capture the resulting URL (the helper writes `MCP_PUBLIC_URL` into `.env`). Re-run setup with `--public-url` to get the final URLs in JSON, or simply start the server; it reads the updated `.env`. Never run the tunnel helper before the first setup.

## 3. Start Server & Verify Health (Run Automatically)

1. Start the server in the background:
   - Windows: `wscript scripts/windows/start-hidden.vbs` (or `node server/server.mjs`)
   - macOS / Linux: `nohup node server/server.mjs > data/server.log 2>&1 &`
2. Assert local health returns HTTP 200 with `"ok": true`:
   ```bash
   curl -s http://127.0.0.1:8768/health
   curl -s http://127.0.0.1:8769/api/health   # sidecar API (local only; sidecar_port may differ)
   ```
3. Assert public tunnel reaches the same server:
   ```bash
   curl -s <PUBLIC_HTTPS_URL>/health
   ```

## 4. Hand Off the Final 3 Manual Clicks to the User

Never ask the user to edit config files. **Do not print secrets (Sidecar Token, OAuth Client Secret, Approval PIN) in chat** — point the user to the files under `data/` (`sidecar_token.txt`, `client_secret.txt`, `auth_pin.txt`) and present this 3-step summary:

```text
GemSideMCP is running and verified! Complete these 3 clicks:
1. Chrome: open chrome://extensions -> enable Developer mode -> Load unpacked -> select: <extension_dir>
2. Side Panel: open GemSideMCP side panel on gemini.google.com -> set Sidecar API URL: <sidecar_url> (default http://127.0.0.1:8769) -> paste the Sidecar Token from data/sidecar_token.txt -> Test & Save
3. Gemini Web: Customize → Apps → Add custom → Connect to an MCP server (中文: 自定义 → 关联应用 → + 自定义 → 连接到 MCP 服务器); server URL -> <mcp_url>
   (If prompted for OAuth credentials: read Client ID from data/client_id.txt and Client Secret from data/client_secret.txt)
   When the OAuth consent page opens, read the Approval PIN from data/auth_pin.txt and enter it
```

## 5. Command Sandbox Notes (Windows / macOS)

- `run_cmd` runs in a narrow sandbox. On first start (Windows) the bridge compiles `server/win-sandbox/GscSandbox.cs` with the system `csc.exe` into `%LOCALAPPDATA%\GemSideMCP\bin`; if that fails, `run_cmd` is refused. Check `GET /api/sandbox` (sidecar auth) for `ready`, protected paths and warnings.
- Commands cannot read `data/` or the extension's browser storage, and cannot modify `server/`, the repository checkout the bridge runs from, the Node runtime directory or the unpacked extension source. **Do not use a workspace inside the GemSideMCP checkout**: commands could not write there.
- If launcher scripts live outside the repository (for example a `run-bridge.cmd`), add their folder to `MCP_PROTECT_PATHS` (separated by `;` on Windows, `:` on macOS) so commands cannot rewrite them.
- If the bridge runs elevated, commands still run de-elevated (no administrator rights). git gets `safe.directory=*` through `GIT_CONFIG_*` so Administrators-owned repositories keep working.
- Tailscale is used only from its standard install location (or `MCP_TAILSCALE_BIN`), never from PATH. Programs the bridge starts outside the sandbox use absolute paths.
- To uninstall, stop the bridge and run `node scripts/sandbox-acl.mjs --remove` to remove the ACL entries it added (Windows).
- With write permission, commands can still change anything else the user can and take over the account. Recommend the **Confirm every command** policy when the user raises permissions.
