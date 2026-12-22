# AI Agent Installation Guide — GemSideMCP

This file is designed for coding agents (Claude Code, Cursor, Codex, Windsurf, etc.) to install, configure, and verify **GemSideMCP** automatically with minimal user interaction.

## 1. Environment Pre-Check (Run Automatically)

1. Confirm **Google Chrome** is installed. GemSideMCP is a Chrome Manifest V3 Side Panel extension; it requires Chrome 123 or later.
2. Verify **Node.js >= 20**:
   ```bash
   node -v
   ```
3. Check available HTTPS tunnel CLI (pick the first available):
   - `tailscale status` (recommended when available; Tailscale Funnel must be enabled for the tailnet)
   - `cloudflared --version`
   - Otherwise ask the user for their public HTTPS URL pointing to the local MCP port (default `8768`).
   - **Do not run `node scripts/tunnel.mjs` before `setup.mjs`**: the helper requires `.env`, which setup creates. If the user already knows the HTTPS URL, pass it to setup with `--public-url`. If not, run setup first (step 2), then run `node scripts/tunnel.mjs`; it writes `MCP_PUBLIC_URL` into `.env`. Detailed guide: `TUNNEL.md`.
4. Optional (only if the user wants `preview_grid` image/PDF contact sheets):
   ```bash
   pip install -r requirements-optional.txt
   ```
   Use the Python interpreter the bridge will use (`python` on Windows, `python3` elsewhere; override with `MCP_PYTHON`). Pillow is required for image grids and pypdfium2 for PDFs.

## 2. Non-Interactive Setup (Run Automatically)

Run `setup.mjs` in non-interactive JSON mode:

```bash
node setup.mjs \
  --workspace "<USER_WORKSPACE_PATH>" \
  --public-url "<PUBLIC_HTTPS_URL>" \
  --non-interactive --json --redact-secrets
```

Capture `mcp_url`, `health_url`, `sidecar_url`, `sidecar_health_url`, `preview_url`, and `extension_dir` from the JSON output. **Do not print, quote, or echo secret values** in chat or logs. With `--redact-secrets`, `token`, `oauth_client_secret`, and `oauth_approval_pin` are null and `secret_files` lists all credential paths (`data/sidecar_token.txt`, `data/client_id.txt`, `data/client_secret.txt`, `data/auth_pin.txt`); the non-secret `oauth_client_id` is still returned. Tell the user to copy the needed values from those files, and read secrets from disk locally only when a command requires authentication.

If the tunnel URL is not known yet, run setup **first** without `--public-url` (this creates `.env` and the keys), then run `node scripts/tunnel.mjs --provider tailscale|cloudflare` and capture the resulting URL (the helper writes `MCP_PUBLIC_URL` into `.env`). Start the bridge after this step so it reads the final URL. If the first setup ran without `--public-url`, ignore its `mcp_url` (it points at localhost) and use the tunnel URL in Gemini. **Do not rerun setup just to add the public URL.** If you must rerun it, repeat the original full command with all flags (including `--workspace`, ports, `--non-interactive --json --redact-secrets`) and add or update `--public-url`.

**Tunnel lifetime.** During and after installation, the local bridge must be running for the tunnel to serve requests.

- With Tailscale, `scripts/tunnel.mjs` defaults to `tailscale funnel --bg`, which keeps the Funnel mapping after a reboot until someone runs `tailscale funnel --https=443 off`. Tell the user which mode they are in:
  - For everyday use with Tailscale, recommend the Side Panel **Settings → Tunnel** modes: **Keep on** keeps the managed tunnel running while the bridge is alive; **Auto (browser session)** starts after the side panel is opened and stops about 2–3 minutes after Chrome fully closes. Both modes adopt an existing same-port `--bg` Funnel and remove it when the managed mode stops, so a `--bg` tunnel you started for verification is cleaned up too.
  - `--foreground` closes the tunnel when its process stops (Ctrl+C). A foreground tunnel started from your own agent shell usually ends with your session, so use it only for verification, or in a terminal the user keeps open.
  - If the user wants an always-on tunnel, the default `--bg` is fine, but include the stop command in the hand-off (section 4).
- **Cloudflare Quick Tunnel:** `node scripts/tunnel.mjs --provider cloudflare` keeps running in the foreground, and the random `trycloudflare.com` URL exists only while that process stays alive. Keep the process running in a persistent terminal or background job. Each restart produces a new URL, so update `MCP_PUBLIC_URL` and the Gemini custom MCP URL when that happens. Use a named Cloudflare tunnel (see `TUNNEL.md`) for a stable URL.

## 3. Start Server & Verify Health (Run Automatically)

1. Start the server in the background:
   - Windows: `wscript scripts/windows/start-hidden.vbs` (or `node server/server.mjs`)
   - macOS / Linux: `nohup node server/server.mjs > data/server.log 2>&1 &`
2. Assert local health returns HTTP 200 with `"ok": true`. Use the URLs from the setup JSON, because the ports change when `--port` was used:
   ```bash
   curl -s <health_url>           # default http://127.0.0.1:8768/health
   curl -s <sidecar_health_url>   # default http://127.0.0.1:8769/api/health (sidecar API, local only)
   ```
3. Assert public tunnel reaches the same server:
   ```bash
   curl -s <PUBLIC_HTTPS_URL>/health
   ```

## 4. Hand Off the Final 3 Manual Clicks to the User

Never ask the user to edit config files. **Do not print secrets (Sidecar Token, OAuth Client Secret, Approval PIN) in chat** — point the user to the files under `data/` (`sidecar_token.txt`, `client_id.txt`, `client_secret.txt`, `auth_pin.txt`) and present this 3-step summary:

```text
GemSideMCP is running and verified! Complete these 3 clicks:
1. Chrome: open chrome://extensions -> enable Developer mode -> Load unpacked -> select: <extension_dir>
2. Side Panel: open GemSideMCP side panel on gemini.google.com -> Connection settings -> set Local bridge address: <sidecar_url> (default http://127.0.0.1:8769) -> paste the Sidecar Token from data/sidecar_token.txt into Access token -> Test & Save
3. Gemini Web: Customize → Apps → Add custom → Connect to an MCP server (中文: 自定义 → 关联应用 → + 自定义 → 连接到 MCP 服务器); server URL -> <mcp_url>
   (If prompted for OAuth credentials: read Client ID from data/client_id.txt and Client Secret from data/client_secret.txt)
   When the OAuth consent page opens, read the Approval PIN from data/auth_pin.txt and enter it

Before you use it:
- Fresh installs start in Read-only mode. Before switching to Workspace (write), set the command policy to "Confirm every command" in the Side Panel: with write permission, commands run as your user and can take over your account.<LINUX_NOTE>
- Your bridge is reachable from the internet while the tunnel runs. <TUNNEL_STOP_NOTE>
- Gemini custom MCP apps may be unavailable for work/school accounts or in some regions. Tool results, including file contents Gemini reads, can appear in your Gemini activity.
```

Fill the placeholders before presenting the summary:
- `<LINUX_NOTE>`: on Linux append ` Linux has no command sandbox, so commands can also read the bridge's keys.`; on Windows/macOS remove it.
- `<TUNNEL_STOP_NOTE>`: say how this tunnel stops, for example `It stops when you close that terminal (Ctrl+C).`, `It stops a few minutes after you close the browser.` or `To turn it off, run: tailscale funnel --https=443 off`.

## 5. Command Sandbox Notes

- **Linux has no command sandbox**: `run_cmd` runs unconfined with the user's privileges and can read `data/`. Tell Linux users this explicitly. The notes below apply to Windows and macOS.

- `run_cmd` runs in a narrow sandbox. On first start (Windows) the bridge compiles `server/win-sandbox/GscSandbox.cs` with the system `csc.exe` into `%LOCALAPPDATA%\GemSideMCP\bin`; if that fails, `run_cmd` is refused. Check `GET /api/sandbox` on the sidecar port with the `x-gsc-token` header (or `Authorization: Bearer <sidecar_token>`) for `ready`, `protections`, and `warnings`.
- Commands cannot read `data/` or the extension's browser storage, and cannot modify `server/`, the repository checkout the bridge runs from, the Node runtime directory or the unpacked extension source. **Do not use a workspace inside the GemSideMCP checkout**: commands could not write there.
- If launcher scripts live outside the repository (for example a `run-bridge.cmd`), add their folder to `MCP_PROTECT_PATHS` (separated by `;` on Windows, `:` on macOS) so commands cannot rewrite them.
- If the bridge runs elevated, commands still run de-elevated (no administrator rights). git gets `safe.directory=*` through `GIT_CONFIG_*` so Administrators-owned repositories keep working.
- The bridge itself (including the Side Panel's managed MCP tunnel) uses Tailscale only from its standard install location (or `MCP_TAILSCALE_BIN`), never from PATH, and starts other programs outside the sandbox by absolute path. The pre-check in section 1 and `scripts/tunnel.mjs` are run by you, not the bridge, and call the `tailscale` / `cloudflared` CLI from PATH as usual.
- To uninstall, stop the bridge and run `node scripts/sandbox-acl.mjs --remove` to remove the ACL entries it added (Windows).
- With write permission, commands can still change anything else the user can and take over the account. Recommend the **Confirm every command** policy when the user raises permissions.
