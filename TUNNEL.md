# Tunnel Setup Guide · 隧道配置指南

Gemini Web 运行在云端，它需要能通过 **HTTPS** 访问你本机的桥（默认 `http://127.0.0.1:8768`）。
`localhost` 不行，所以需要一条 HTTPS 隧道把 `https://<你的域名>` 转发到本机端口。

> 隧道本身只负责转发；真正的访问控制由 GemSideMCP 的 OAuth Approval PIN、Sidecar Token 和权限模式完成。
> 但隧道 URL 一旦公开，**任何知道地址的人都能访问 `/authorize` 页面**——所以 Approval PIN 不要泄露，不用时关掉隧道更稳妥。

## MCP 隧道模式（可选，仅 Tailscale）

侧栏 **设置 →「MCP 隧道」** 标签页中的三态选择器（默认 **关闭**）：

- **关闭**：桥停止并移除它托管的前台 `tailscale funnel 8768`。
- **保持开启**：桥托管前台 `tailscale funnel 8768`，不依赖浏览器心跳；只要桥进程还活着就保持运行，直到切回关闭或桥退出。桥重启后按保存的模式恢复。
- **随浏览器自动**：当前浏览器会话里打开过侧栏 → 启动；扩展后台每分钟发心跳；**仅关闭侧栏不会关闭隧道**；关闭浏览器实例后心跳停止，约 2–3 分钟后桥自动结束该子进程；重新打开浏览器并打开侧栏 → 重新启动。
- 该标签页的 **「重启隧道」** 按钮：重启桥托管的 Funnel。顶栏 **「隧道」** 状态灯检查公网 `/health`、`/mcp` 的 401 OAuth 挑战和 OAuth 元数据。
- 桥未运行或在标准安装位置（Windows `Program Files\Tailscale`，macOS `/Applications/Tailscale.app`、`/usr/local/bin`、`/opt/homebrew/bin`，Linux `/usr/bin`、`/usr/sbin`、`/usr/local/bin`）找不到 `tailscale` 时不会启动；桥不会从 PATH 里找它（避免被同名程序冒充），装在别处请用环境变量 `MCP_TAILSCALE_BIN` 指定完整路径；悬停提示会显示错误；Cloudflare 快速隧道地址每次会变，不适用；
- 如果已有指向桥端口的后台 Funnel（例如手动 `--bg`），托管模式会**接管**它，托管模式停止时只删除这一条（`tailscale funnel --https=443 off`），**不会** `tailscale funnel reset`，其他 Serve/Funnel 配置保持不动；
- 443 端口上若还有别的条目（文件/文本、指向其他端口的代理、TCP 转发、另一个前台会话），托管模式不会启动，界面会提示，请先用 `tailscale funnel status` 查看并自行处理；
- 也可以继续手动运行 `node scripts/tunnel.mjs --foreground`，两者互不影响（但不要同时占用同一 Funnel）。

## 实测验证（2026-12-16，Windows）

- 在 **随浏览器自动** 模式下，Chrome 完全关闭（Chrome 进程数为 0）后在心跳宽限期内停止：状态从 `active:true / running:true / managed:"foreground"` 变为 `mode:"auto" / active:false / running:false / managed:""`。
- 停止后 `tailscale funnel status --json` 返回 `{}`，公网地址的 `/health` 无法访问。
- 停止过程没有执行 `tailscale funnel reset`；正常停止后引擎状态中的 `error` 为空（1.0.16 起修复了此前残留的 `tailscale 已退出（1）` 显示）。

Field verification (Windows, 2026-12-16): in Auto mode, after Chrome fully exited (0 processes), the managed tunnel stopped within the heartbeat grace window; `tailscale funnel status --json` was empty and the public `/health` was unreachable. No `tailscale funnel reset` was run, and the engine state's `error` stays empty on an intentional stop since 1.0.16.

## 一键脚本

> 先运行 `node setup.mjs` 生成 `.env`；`scripts/tunnel.mjs` 需要读取并更新这个文件，未初始化时请先完成 setup。

> `node scripts/tunnel.mjs --foreground` runs Tailscale Funnel attached to the current terminal (Ctrl+C stops it). The default remains `--bg` for convenience; stop a background funnel with `tailscale funnel --https=443 off` (removes only that entry) or `tailscale funnel reset` (clears all Serve/Funnel config on this machine).

```bash
node scripts/tunnel.mjs                     # 自动检测 tailscale / cloudflared
node scripts/tunnel.mjs --provider tailscale
node scripts/tunnel.mjs --provider cloudflare
node scripts/tunnel.mjs --dry-run           # 只打印将要执行的命令
```

脚本会：

1. 检测本机装的是 `tailscale` 还是 `cloudflared`（都没有会提示安装）；
2. 启动隧道；
3. 发现公网 URL 后自动把 `MCP_PUBLIC_URL` 写进 `.env`；
4. 打印下一步要填的 MCP 地址和验证命令。

Windows 也可以直接双击 `scripts/windows/start-tunnel.bat`。

---

## Option A — Tailscale Funnel（推荐，URL 固定）

优点：免费、URL 固定（`https://<机器名>.<tailnet>.ts.net`）、不需要域名和证书。

### 步骤

1. **安装 Tailscale** 并登录（桥所在电脑）：
   https://tailscale.com/download
   确认桌面端已登录并且机器出现在你的 tailnet 里（`tailscale status`）。

2. **在 Tailscale 管理后台开启 HTTPS 证书**：
   https://login.tailscale.com/admin/dns → 打开 **HTTPS Certificates**。

3. **启动 Funnel**（任意一种）：

   ```bash
   node scripts/tunnel.mjs --provider tailscale
   # 或手动：
   tailscale funnel --bg 8768
   ```

   第一次使用按终端提示在浏览器里确认（Funnel 需要节点开启对应属性）。
   如果提示权限/ACL 问题，到管理后台 → Access Controls 按提示允许 Funnel。

4. 查看公网地址：

   ```bash
   tailscale funnel status
   ```

   URL 长这样：`https://your-pc.tailxxxx.ts.net`（没有路径）。

5. 验证桥是否可达（先启动桥）：

   ```bash
   node server/server.mjs
   curl https://your-pc.tailxxxx.ts.net/health
   ```

6. `.env` 里确认：

   ```text
   MCP_PUBLIC_URL=https://your-pc.tailxxxx.ts.net
   ```

   （一键脚本会自动写入；手动 `tailscale funnel` 时请自己改，然后**重启桥**。）

7. Gemini Web → 自定义 MCP：
   - Server URL：`https://your-pc.tailxxxx.ts.net/mcp`
   - 认证方式：OAuth
   - 授权页输入 `setup.mjs` 输出的 Approval PIN。

安全提醒：Funnel 是**对公网开放**的，Tailscale ACL 不会拦公网流量——访问控制靠 OAuth Approval PIN / Sidecar Token。不用时只关掉这一条：

```bash
tailscale funnel --https=443 off
```

（`tailscale funnel reset` 会清空本机全部 Serve/Funnel 配置，只在确定没有别的配置时用。）

---

## Option B — Cloudflare Tunnel

### B1. Quick Tunnel（无需账号，随机 URL，适合试用）

```bash
node scripts/tunnel.mjs --provider cloudflare
# 或手动：
cloudflared tunnel --url http://127.0.0.1:8768
```

输出里会有 `https://<random>.trycloudflare.com`。
**每次重启 tunnel URL 都会变**，变了以后要同步改 `.env` 里的 `MCP_PUBLIC_URL`，并在 Gemini Web 重新填 MCP 地址。

### B2. Named Tunnel（固定自定义域名）

前提：有一个域名托管在 Cloudflare。

```bash
cloudflared tunnel login
cloudflared tunnel create gem-side-mcp
cloudflared tunnel route dns gem-side-mcp mcp.example.com
```

`~/.cloudflared/config.yml`：

```yaml
tunnel: gem-side-mcp
credentials-file: C:\Users\<you>\.cloudflared\<tunnel-id>.json
ingress:
  - hostname: mcp.example.com
    service: http://127.0.0.1:8768
  - service: http_status:404
```

运行：

```bash
cloudflared tunnel run gem-side-mcp
```

`.env`：

```text
MCP_PUBLIC_URL=https://mcp.example.com
```

重启桥，然后在 Gemini Web 填 `https://mcp.example.com/mcp`。

> 不建议在 Cloudflare 前面再加 Access（要求额外 header 或登录页），Gemini Web 的 MCP 连接器拿不到这些 header，OAuth 流程会断。访问控制交给 GemSideMCP 自己的 Approval PIN。

---

## Option C — 其他 HTTPS 入口（Caddy / Nginx / ngrok / frp）

> 这里的 Caddy / Nginx 只是把**本机桥**暴露成 HTTPS 的入口，和项目宣传的「零反代」不矛盾——「零反代」指不反代 Gemini 网页接口、不抠 Cookie。

Caddy / Nginx / ngrok / frp 都行，要求：

- 必须提供 **HTTPS**（Gemini Web 要求）；
- 外网只需要转发本机 **MCP 端口 8768**（`/mcp` 与 OAuth 端点）；侧栏接口在独立的本机端口 `8769`、预览在 `8770`，**都不要暴露**；
- `MCP_PUBLIC_URL` 必须等于你从公网看到的 origin（不要带 `/mcp`，不要带尾斜杠）；
- 不要缓存 `/mcp` 和 `/api/events`（SSE 长连接）。

Nginx 示例：

```nginx
server {
  listen 443 ssl;
  server_name mcp.example.com;
  # ssl_certificate ... ;
  location / {
    proxy_pass http://127.0.0.1:8768;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_buffering off;          # SSE
    proxy_read_timeout 3600s;
  }
}
```

---

## 配好隧道后的检查清单

- [ ] `https://<你的地址>/health` 返回 `{"ok":true,...}`（侧栏接口 `/api/health` 只在 `127.0.0.1:8769`）
- [ ] `.env` 的 `MCP_PUBLIC_URL` 与公网 origin 完全一致（无尾斜杠）
- [ ] 桥已重启（读取新的 `MCP_PUBLIC_URL`）
- [ ] Gemini Web 的 MCP 地址是 `https://<你的地址>/mcp`
- [ ] 授权时输入的是 `data/auth_pin.txt` 里的 Approval PIN（不是 Sidecar Token）

## 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| 404 / 502 | 隧道指向的端口不对，或桥没启动；先开 `node server/server.mjs`，检查 `http://127.0.0.1:8768/health` |
| Gemini 添加 MCP 时报错 / OAuth 回调失败 | `MCP_PUBLIC_URL` 与 Gemini 里填的地址不一致（协议/http/https/域名/端口要完全一致）；改完 `.env` 后重启桥并重新添加连接器 |
| 授权页一直 400 `redirect_uri not allowed` | 回调地址只能是 `https://gemini.google.com/...`、`https://oauth-redirect.googleusercontent.com/...` 或本机回环；检查是否用了别的客户端/自建回调 |
| 授权页提示 PIN 错误 | 从 `data/auth_pin.txt` 复制完整值（`p_` 开头），不是 Sidecar Token；错 10 次会锁 10 分钟 |
| 侧栏一直 MCP 在线但 Gemini 调工具没反应 | 确认 Gemini 自定义 MCP 已启用；在对话里输入 `@GemSideMCP 列目录`；看桥终端日志有没有 `POST /mcp` |
| 隧道 URL 每次变 | 用 Tailscale Funnel 或 Cloudflare Named Tunnel 固定 URL |

更多安全说明见 [SECURITY.md](SECURITY.md)。
