// Message-bar translations (zh -> en). Loaded by sidepanel.html before sidepanel.js.
(function (root) {
  'use strict';

  const APPROVAL_REASON_FRAGMENTS = [
    [/递归强制删除文件 \(rm -rf\)/g, 'recursive forced delete (rm -rf)'],
    [/PowerShell 递归\/强制删除 \(Remove-Item\)/g, 'PowerShell recursive/forced delete (Remove-Item)'],
    [/批量删除文件 \(del \/s \/f\)/g, 'batch file deletion (del /s /f)'],
    [/递归删除目录 \(rmdir \/s\)/g, 'recursive directory deletion (rmdir /s)'],
    [/强制丢弃 Git 改动 \(git reset --hard\)/g, 'discard Git changes (git reset --hard)'],
    [/强制清理未跟踪文件 \(git clean -f\)/g, 'remove untracked files (git clean -f)'],
    [/强制推送覆盖远程分支 \(git push --force\)/g, 'force-push remote branch (git push --force)'],
    [/高危系统级命令/g, 'high-risk system command'],
    [/Python 删除文件\/目录操作/g, 'Python file/directory deletion'],
    [/Node\.js 删除文件\/目录操作/g, 'Node.js file/directory deletion'],
    [/命令工作目录超出工作区范围/g, 'command working directory is outside the workspace'],
    [/递归删除整个目录 \(fs_manage delete\)/g, 'recursively delete an entire directory (fs_manage delete)'],
    [/写入工作区外部路径/g, 'write to a path outside the workspace'],
    [/命令策略：逐条确认/g, 'command policy: confirm every command'],
  ];

  // Messages returned from content/background/extension RPCs, bridge tool
  // results, and bridge API errors. These are applied as substrings so they
  // also translate details nested inside a message-bar prefix or JSON result.
  const EXTRA_FRAGMENTS = [
    // Extension / content-script / background RPC errors
    [/未找到打开的 Gemini 标签页/g, 'No open Gemini tab found'],
    [/未找到 Gemini 输入框/g, 'Gemini editor not found'],
    [/未找到输入框/g, 'Editor not found'],
    [/未找到 Gemini 标签页/g, 'Gemini tab not found'],
    [/页面未响应，请刷新 Gemini 标签页/g, 'The page did not respond; refresh the Gemini tab'],
    [/抓取脚本无返回/g, 'Harvest script returned no result'],
    [/脚本无返回/g, 'Script returned no result'],
    [/文件分片丢失/g, 'File chunks were lost'],
    [/文件未被页面接收，可尝试手动拖入/g, 'The page did not accept the file; try dragging it in manually'],
    [/发送按钮一直不可用/g, 'The send button stayed inactive'],
    [/当前对话未找到尺寸 >=400px 的生成图/g, 'No generated image >=400px was found in the current chat'],
    [/无法读取图片像素（可能跨域受限）/g, 'Could not read image pixels (possibly blocked by CORS)'],
    [/截图结果为空/g, 'Screenshot result is empty'],
    [/未知 RPC action: /g, 'Unknown RPC action: '],
    [/桌面截图失败: /g, 'Desktop capture failed: '],
    [/标签页截图失败：/g, 'Tab capture failed: '],
    [/标签页截图失败/g, 'Tab capture failed'],
    [/标签页截图未授权：请在 GemSideMCP 侧栏「连接设置」中点击「允许截取标签页」，授权后再试。/g, 'Tab capture is not authorized: open GemSideMCP Side Panel Settings and click "Allow tab screenshots", then retry.'],
    [/截图前请先切到当前窗口里正在显示的 Gemini 标签页；为避免截到其他网站，本次截图已拒绝。/g, 'Switch to the Gemini tab visible in the current window first; capture was refused to avoid capturing another website.'],
    [/目标 Gemini 标签页当前没有显示；为避免截到其他网站，本次截图已拒绝。请切换回 Gemini 标签页后重试。/g, 'The target Gemini tab is not currently visible; capture was refused to avoid capturing another website. Switch back to the Gemini tab and retry.'],
    [/侧栏扩展响应超时（([^）]*)）/g, 'Side Panel extension response timed out ($1)'],
    [/侧栏扩展响应超时：/g, 'Side Panel extension response timed out: '],
    [/正在上传「([^」]*)」，请稍候/g, 'Uploading "$1"; wait for it to finish'],
    [/文件 ([0-9.]+)MB 超过 100MB 直传上限，请改用「仅插路径」/g, 'File ($1MB) exceeds the 100MB direct-upload limit; use "Path Only" instead'],
    [/推送失败：/g, 'Push failed: '],
    [/没有 Gemini 标签页/g, 'No Gemini tab found'],
    [/内容脚本未响应（刷新 Gemini 页面）/g, 'Content script did not respond (refresh the Gemini tab)'],
    [/内容脚本未注入（刷新 Gemini 页面）/g, 'Content script is not injected (refresh the Gemini tab)'],

    // Tunnel status reasons (shown in the tunnel strip and in Settings)
    [/未在标准安装位置找到 Tailscale（不会从 PATH 里找，避免被同名程序冒充）；可用环境变量 MCP_TAILSCALE_BIN 指定完整路径。/g, 'Tailscale was not found in its standard install location (PATH is not searched, so a same-named program cannot stand in for it); set MCP_TAILSCALE_BIN to the full path.'],
    [/Tailscale 的 443 端口上已有其他 Serve\/Funnel 条目（文件、文本、TCP 转发或指向其他端口）；为避免改动它们，MCP 隧道不会启动。用 tailscale funnel status 查看并手动处理后再试。/g, 'Other Serve/Funnel entries already use Tailscale port 443, so the tunnel does not start and leaves them unchanged. Check them with tailscale funnel status, then try again.'],
    [/已有另一个前台 tailscale funnel 指向本端口；MCP 隧道不接管它。请先结束那个进程。/g, 'Another foreground tailscale funnel already points at this port; stop that process first.'],
    [/已有指向本端口的 Tailscale Serve，但没有开启 Funnel（只在 tailnet 内可见）；MCP 隧道不改动它。/g, 'A Tailscale Serve entry points at this port without Funnel (visible only inside your tailnet); the tunnel leaves it unchanged.'],
    [/Tailscale Funnel 端口已被现有配置占用；下一次探测会自动接管同一端口的 Funnel。/g, 'The Tailscale Funnel port is used by an existing configuration; the next check takes over a Funnel on the same port.'],
    [/tailscale 启动失败：/g, 'tailscale failed to start: '],
    [/tailscale 已退出（([^）]*)）：?/g, 'tailscale exited ($1) '],

    // Bridge tool tips / hints
    [/已转入后台托管，可在侧栏「运行中」查看实时日志或中止/g, 'Moved to background — view the live log or stop it in the Side Panel Active tab'],
    [/已通过侧栏扩展从当前 Chrome 收图存盘/g, 'Saved images from the current Chrome chat via the Side Panel extension'],
    [/已注入当前 Gemini 页面，并会在本轮回复结束后自动发送/g, 'Injected into the current Gemini page; will send automatically after this reply ends'],
    [/已通过扩展注入当前 Gemini 页面/g, 'Injected into the current Gemini page via the extension'],
    [/已推送到侧栏/g, 'Pushed to the Side Panel'],
    [/侧栏当前未打开，打开时会显示该文件/g, 'The Side Panel is not open; the file will show when it opens'],
    [/等待侧栏审批/g, 'Awaiting Side Panel approval'],
    [/目标已建立，每\s*(\d+)\s*分钟提醒一次/g, 'Goal created; reminds every $1 minute(s)'],
    [/目标已建立（无周期提醒）/g, 'Goal created (no periodic reminder)'],
    [/；若需要它自己醒来继续，请再调用 update_goal 补 wake_text/g, '; to let it wake up on its own, call update_goal with wake_text'],
    [/目标已标记完成，提醒停止/g, 'Goal marked complete; reminders stopped'],
    [/目标已更新/g, 'Goal updated'],
    [/侧栏计划已更新/g, 'Side Panel plan updated'],
    [/已排队，等本轮 Gemini 回复结束后自动发送/g, 'Queued; will send after the current Gemini reply ends'],
    [/未发送（输入框或发送按钮状态异常）/g, 'Not sent (composer or send button state is abnormal)'],

    // Bridge tool / API errors
    [/路径受保护：桥的密钥\/数据目录不可通过模型工具访问/g, 'Protected path: the bridge secrets/data directory cannot be accessed by model tools'],
    [/路径受保护：桥、扩展或沙箱助手的代码目录不可通过模型工具写入/g, 'Protected path: the bridge, extension and sandbox helper code directories cannot be written by model tools'],
    [/高危操作拦截（([^）]*)）：请先打开右侧「本地工作区」侧栏，再重新执行并在侧栏点击「允许执行」。/g, 'High-risk operation blocked ($1): open the "Local Workspace" Side Panel on the right, then run it again and click "Allow" there.'],
    [/侧栏未连接：请先点开右侧 GemSideMCP 侧栏，并保持 Gemini 标签页开启（本工具通过扩展直连当前浏览器，无需调试端口）/g, 'Side Panel is not connected: open the GemSideMCP Side Panel on the right and keep the Gemini tab open (this tool connects through the extension, with no debugging port).'],
    [/截取当前标签页需要右侧 Gemini 侧栏处于打开状态；若要截整个桌面请传 mode="desktop"/g, 'Tab capture requires the Gemini Side Panel to be open; pass mode="desktop" to capture the whole desktop'],
    [/当前对话没有可回收的大图（先让 Gemini 生成图并停在对话里）/g, 'No large generated images to harvest in the current chat (generate images and keep them in the conversation)'],
    [/出于安全限制，不允许通过打开功能启动 macOS \.app 应用包；请使用「定位」或 run_cmd。/g, 'For safety, macOS .app bundles cannot be launched via Open; use Reveal or run_cmd instead.'],
    [/出于安全限制，打开功能仅支持 PDF、图片、Office、纯文本与常见音视频文件；可执行脚本\/程序请改用 run_cmd，或使用「定位」在文件管理器中查看。/g, 'For safety, Open only supports PDFs, images, Office files, plain text and common audio/video files; use run_cmd for executables/scripts or Reveal in the file manager.'],
    [/用户拒绝了高危操作（([^）]*)）/g, 'The user denied the high-risk action ($1)'],
    [/权限不足：(.+?) 需要「[^」]*」，当前是「[^」]*」。请让用户在侧栏把权限调高。/g, 'Insufficient permission: $1 requires a higher permission mode. Raise it in the Side Panel.'],
    [/路径越界：([^\n]*?)（当前权限「[^」]*」，只允许 ([^）]*) 内）/g, 'Path outside allowed scope: $1 (only $2 is allowed under the current permission mode)'],
    [/路径越界/g, 'path outside the workspace'],
    [/第 (\d+) 条 edit 的 old_text 不能为空/g, 'old_text of edit #$1 cannot be empty'],
    [/第 (\d+) 条 edit 未找到匹配片段：/g, 'No match found for edit #$1: '],
    [/第 (\d+) 条 edit 命中了 (\d+) 处（有歧义），请增加上下文或设 replace_all=true/g, 'Edit #$1 matched $2 locations (ambiguous); add more context or set replace_all=true'],
    [/找到多个匹配文件：/g, 'Multiple matching files found: '],
    [/（搜索结果可能未完整）/g, ' (results may be incomplete)'],
    [/目录快照未完成，无法通过检查点完整撤回：/g, 'Directory snapshot incomplete; cannot fully undo via checkpoints: '],
    [/目录快照未完成（([^）]*)），本次递归删除无法通过检查点撤回/g, 'Directory snapshot incomplete ($1); this recursive delete cannot be undone via checkpoints'],
    [/目录备份不可用，无法撤回：/g, 'Directory backup unavailable; cannot undo: '],
    [/备份文件已丢失，无法撤回/g, 'Backup file is missing; cannot undo'],
    [/文件数超过上限（(\d+)）/g, 'File count exceeds limit ($1)'],
    [/总大小超过上限（(\d+)MB）/g, 'Total size exceeds limit ($1MB)'],
    [/目录快照失败：/g, 'Directory snapshot failed: '],
    [/命令过长（/g, 'Command too long ('],
    [/ 字符，审批上限 /g, ' characters, approval limit '],
    [/），无法安全展示完整内容，已拒绝执行。请拆分命令，或先把脚本写入工作区文件再执行。/g, '); cannot safely display the full command, so execution was refused. Split the command or write the script to a workspace file first.'],
    [/），无法安全展示完整内容，已拒绝执行。请拆分命令或把脚本写入工作区文件后执行。/g, '); cannot safely display the full command, so execution was refused. Split the command or write the script to a workspace file first.'],
    [/删除目录需显式传入 recursive=true（会触发高危审批保护）/g, 'Deleting a directory requires recursive=true (protected by high-risk approval)'],
    [/cmd \/ python_code \/ node_code 至少提供一个/g, 'Provide at least one of cmd / python_code / node_code'],
    [/密钥沙箱不可用，已拒绝执行命令：/g, 'Key sandbox unavailable; command refused: '],
    [/action 必须是 mkdir \/ move \/ copy \/ delete/g, 'action must be mkdir / move / copy / delete'],
    [/必须提供 dest 目标路径/g, 'requires a destination path (dest)'],
    [/一次最多 24 个输入/g, 'Up to 24 inputs at a time'],
    [/一次最多 50 个文件/g, 'Up to 50 files at a time'],
    [/一次最多推送 6 张图片/g, 'Up to 6 images can be pushed at a time'],
    [/inputs 不能为空/g, 'inputs cannot be empty'],
    [/paths 不能为空/g, 'paths cannot be empty'],
    [/files 不能为空/g, 'files cannot be empty'],
    [/path 不能为空/g, 'path cannot be empty'],
    [/edits 不能为空/g, 'edits cannot be empty'],
    [/title 不能为空/g, 'title cannot be empty'],
    [/text 不能为空/g, 'text cannot be empty'],
    [/query 不能为空/g, 'query cannot be empty'],
    [/root 不能为空/g, 'root cannot be empty'],
    [/enabled 必须是布尔值/g, 'enabled must be a boolean'],
    [/请求不存在或已过期/g, 'Request not found or expired'],
    [/目标数量已达上限（50 个），请先完成旧目标/g, 'Goal limit reached (50); complete existing goals first'],
    [/未知命令策略：/g, 'Unknown command policy: '],
    [/未知权限模式：/g, 'Unknown permission mode: '],
    [/未知工具：/g, 'Unknown tool: '],
    [/未实现：/g, 'Not implemented: '],
    [/仅支持在侧栏内嵌预览 localhost 或 127\.0\.0\.1 本地网页/g, 'Only localhost / 127.0.0.1 pages can be previewed in the Side Panel'],
    [/扩展收图失败/g, 'Extension image harvest failed'],
    [/收图成功但保存失败/g, 'Harvest succeeded but saving failed'],
    [/扩展推送失败/g, 'Extension push failed'],
    [/扩展发送失败/g, 'Extension send failed'],
    [/图片不存在：/g, 'Image not found: '],
    [/目标不存在/g, 'Target does not exist'],
    [/任务不存在/g, 'Task not found'],
    [/请求体过大/g, 'Request body too large'],
    [/目录不存在：/g, 'Directory not found: '],
    [/源路径不存在：/g, 'Source path not found: '],
    [/预览文件不存在：/g, 'Preview file not found: '],
    [/快照不存在：/g, 'Snapshot not found: '],
    [/路径不存在：/g, 'Path not found: '],
    [/文件不存在：/g, 'File not found: '],
    [/找不到该目标：/g, 'Goal not found: '],
    [/不是有效目录：/g, 'Not a valid directory: '],
    [/打开失败：/g, 'Open failed: '],
    [/保存当前页面内容需要写权限；当前为只读，请先在侧栏提高权限档位。/g, 'Saving page content requires write permission; raise the permission level in the Side Panel first.'],
    [/保存目标路径包含符号链接，已拒绝写入/g, 'The save target path contains a symlink; write refused'],
    [/保存目标是符号链接，已拒绝写入/g, 'The save target is a symlink; write refused'],
    [/保存目标不是普通文件/g, 'The save target is not a regular file'],
    [/保存历史目录是符号链接，已拒绝写入/g, 'The history directory is a symlink; write refused'],
    [/保存历史路径不是目录/g, 'The history path is not a directory'],
    [/保存历史失败：/g, 'Failed to save history: '],
    [/保存失败：/g, 'Save failed: '],
  ];

  function translateMsgToEn(raw) {
    let s = String(raw ?? '');
    if (!s || !/[\u4e00-\u9fa5]/.test(s)) return s;
    const rules = [
      [/^就绪$/, 'Ready'],
      [/^切换中…$/, 'Switching…'],
      [/^已返回文件列表$/, 'Back to file list'],
      [/^已打开空白新对话$/, 'Opened new blank chat'],
      [/^已关闭全部标签$/, 'Closed all tabs'],
      [/^未找到 Gemini 标签页$/, 'Gemini tab not found'],
      [/^当前页面未找到可复制的回复$/, 'No reply found to copy'],
      [/^当前对话未找到可复制的代码块$/, 'No code block found to copy'],
      [/^正在提取当前对话最新生成图…$/, 'Extracting latest generated image…'],
      [/^正在打包项目交接包…$/, 'Packing project handoff…'],
      [/^正在打开新对话并切换到任务模式…$/, 'Opening new chat & switching to Task mode…'],
      [/^正在扫描项目全貌与对话脉络，打包交接包…$/, 'Scanning workspace & packing handoff…'],
      [/^✓?\s*已新开对话、切到任务模式并发送交接包$/, 'New Task chat opened & handoff sent'],
      [/^✓?\s*已新开对话并发送交接包（未检测到任务模式入口）$/, 'New chat opened & handoff sent (Task mode button not found)'],
      [/^已新开对话并复制交接包到剪贴板，按 Ctrl\+V 粘贴发送$/, 'New chat opened & handoff copied — press Ctrl+V'],
      [/^已复制项目级交接包并打开新对话，按 Ctrl\+V 粘贴$/, 'Project handoff copied; new chat opened — press Ctrl+V'],
      [/^交接包已填入当前输入框（也已复制到剪贴板）$/, 'Handoff inserted into the composer (also copied to clipboard)'],
      [/^交接包已复制到剪贴板$/, 'Handoff copied to clipboard'],
      [/^已补 @GemSideMCP 并重发上一句$/, 'Resent last prompt with @GemSideMCP'],
      [/^未找到上一条提问，请直接点「调用 MCP」$/, 'No previous prompt found — click Call MCP'],
      [/^插入失败，请先切到 Gemini 页面$/, 'Insert failed — focus the Gemini tab first'],
      [/^后台任务完成，已自动唤醒对话$/, 'Background job finished — chat woken'],
      [/^目标提醒，已自动唤醒对话$/, 'Goal reminder — chat woken'],
      [/^已允许执行，并已自动唤醒对话继续$/, 'Approved & chat woken to continue'],
      [/^已允许执行$/, 'Approved'],
      [/^已拒绝该高危操作$/, 'High-risk action denied'],
      [/^已发送$/, 'Sent'],
      [/^打开失败$/, 'Open failed'],
      [/^正在处理审批…$/, 'Processing approval…'],
      [/^审批未生效：(.*)$/, 'Approval failed: $1'],
      [/^审批操作失败：(.*)$/, 'Approval action failed: $1'],
      [/^已允许执行（自动唤醒失败：(.*)）$/, 'Approved (auto-wake failed: $1)'],
      [/^(\d+)\s*项$/, '$1 items'],
      [/^已复制最新回复（(\d+)\s*字）$/, 'Copied latest reply ($1 chars)'],
      [/^已复制最新代码块（(\d+)\s*行\s*·\s*(\d+)\s*字）$/, 'Copied code block ($1 lines · $2 chars)'],
      [/^已保存最新生成图：(.*)$/, 'Saved latest image: $1'],
      [/^已在资源管理器定位：(.*)$/, 'Revealed in Explorer: $1'],
      [/^已用默认程序打开：(.*)$/, 'Opened: $1'],
      [/^已插入路径到对话：(.*)$/, 'Inserted path: $1'],
      [/^已插入\s+(.*)$/, 'Inserted $1'],
      [/^已发送(?:原图|视频|当前帧|文件|PDF|音频)?到对话：?(.*)$/, 'Sent to chat: $1'],
      [/^工作区已切换到\s*(.*)$/, 'Workspace switched to $1'],
      [/^权限已切换为「只读」$/, 'Permission set to "Read-only"'],
      [/^权限已切换为「工作区可写」$/, 'Permission set to "Workspace write"'],
      [/^权限已切换为「完全权限」$/, 'Permission set to "Full access"'],
      [/^权限已切换为「完全」$/, 'Permission set to "Full access"'],
      [/^权限已切换为「(.*)」$/, 'Permission set to "$1"'],
      [/^侧栏已切到：(.*)$/, 'Panel focused: $1'],
      [/^目录：(.*)$/, 'Folder: $1'],
      [/^预览：(.*)$/, 'Preview: $1'],
      [/^已终止：(.*)$/, 'Killed: $1'],
      [/^终止失败：(.*)$/, 'Stop failed: $1'],
      [/^目标已标记完成$/, 'Goal marked complete'],
      [/^标记失败：(.*)$/, 'Mark failed: $1'],
      [/^正在刷新额度…$/, 'Refreshing quota…'],
      [/^警告：未检测到 Gemini 输入框（页面可能已改版），发送\/上传\/唤醒可能失效。$/, 'Warning: Gemini editor not detected (the page may have changed). Sending/upload/wake may not work.'],
      [/^提示：未检测到 Gemini 对话消息（可能仍在加载或页面已改版）；侧栏发送仍可用，复制回复\/收图可能失效。$/, 'Notice: Gemini conversation messages not detected (still loading or page changed?). Sending still works; copy-reply/image-harvest may not.'],
      [/^Gemini 页面结构已恢复。$/, 'Gemini page structure recovered.'],
      [/^提示：根目录 HTML 预览可读取整个工作区文件（已限制外发）；仅预览可信页面。$/, 'Note: a root-level HTML preview can read files across the workspace (external sending is blocked); even so, only preview trusted pages.'],
      [/^页面脚本注入失败：(.*)$/, 'Page script injection failed: $1'],
      [/^未找到：(.*)$/, 'Not found: $1'],
      [/^⚠\s*等待审批：(.*)$/, 'Approval required: $1'],
      [/^⏰\s*目标提醒：(.*)$/, 'Goal reminder: $1'],

      // Media upload / push / wake progress
      [/^正在上传「(.*)」，请等当前传输完成后再操作$/, 'Uploading "$1" — wait for the current transfer to finish'],
      [/^正在传输 (.*)…$/, 'Transferring $1…'],
      [/^正在上传 (.*)（(\d+)\/(\d+) 片 · (\d+)%）…$/, 'Uploading $1 ($2/$3 chunks · $4%)…'],
      [/^✓ 已传进对话框：(.*)（(.*)）$/, '✓ Uploaded to chat: $1 ($2)'],
      [/^传输失败：(.*)$/, 'Transfer failed: $1'],
      [/^传输异常：(.*)$/, 'Transfer error: $1'],
      [/^已自动发送上传内容$/, 'Uploaded content sent automatically'],
      [/^已注入输入框，但未能自动发送：(.*)；请手动点击发送$/, 'Inserted into the composer, but auto-send failed: $1; click Send manually'],
      [/^✓ 已插入路径：(.*)$/, '✓ Inserted path: $1'],
      [/^插入失败：(.*)$/, 'Insert failed: $1'],
      [/^当前未打开文件$/, 'No file is currently open'],
      [/^视频尚未加载完成，请稍候再试$/, 'The video is still loading; try again shortly'],
      [/^视频帧 (.*) 已上传，稍后自动发送$/, 'Video frame $1 uploaded; auto-send follows'],
      [/^发送失败：(.*)$/, 'Send failed: $1'],
      [/^截帧失败：(.*)$/, 'Frame capture failed: $1'],
      [/^正在读取并上传(.*)…$/, 'Reading and uploading $1…'],
      [/^(.*) 已上传（(.*)MB），稍后自动发送$/, '$1 uploaded ($2 MB); auto-send follows'],
      [/^发送(.*)失败：(.*)$/, 'Failed to send $1: $2'],
      [/^正在推送 (\d+) 张图片到对话…$/, 'Pushing $1 image(s) to chat…'],
      [/^已推送 (\d+) 张图片到输入框，稍后自动发送$/, 'Queued $1 image(s) in the composer; auto-send follows'],
      [/^已推送 (\d+) 张图片到输入框$/, 'Pushed $1 image(s) to the composer'],
      [/^正在排队唤醒消息…$/, 'Queueing wake message…'],
      [/^正在发送唤醒消息…$/, 'Sending wake message…'],
      [/^正在从当前对话收图存盘…$/, 'Saving images from the current chat…'],
      [/^已从对话收取 (\d+) 张大图$/, 'Saved $1 image(s) from chat'],
      [/^正在截取当前 Gemini 标签页…$/, 'Capturing the current Gemini tab…'],
      [/^标签页截图完成$/, 'Tab screenshot complete'],
      [/^正在直传 (.*) 到对话…$/, 'Uploading $1 to chat…'],
      [/^直传失败：(.*)$/, 'Direct upload failed: $1'],
      [/^正在预览：(.*)$/, 'Previewing: $1'],
      [/^预览失败：(.*)$/, 'Preview failed: $1'],
      [/^已刷新网页预览$/, 'Web preview refreshed'],
      [/^读取源码失败：(.*)$/, 'Failed to read source: $1'],
      [/^切换自动唤醒失败：(.*)$/, 'Auto-wake toggle failed: $1'],
      [/^MCP 隧道已关闭：桥已停止并移除它托管的 Tailscale Funnel$/, 'MCP tunnel off: the bridge stopped and removed its managed Tailscale Funnel'],
      [/^MCP 隧道已切换为保持开启：不随浏览器关闭而停止，直到切回关闭或桥退出$/, 'MCP tunnel set to Keep on: stays up after the browser closes until switched off or the bridge exits'],
      [/^MCP 隧道已切换为随浏览器自动：侧栏打开后启动，Chrome 完全关闭后停止$/, 'MCP tunnel set to Auto: starts after the side panel opens and stops after Chrome fully closes'],
      [/^切换 MCP 隧道模式失败：(.*)$/, 'Failed to change the MCP tunnel mode: $1'],
      [/^已请求重启 MCP 隧道，正在重新发布公网入口…$/, 'Requested an MCP tunnel restart; republishing the public endpoint…'],
      [/^重启 MCP 隧道失败：(.*)$/, 'Failed to restart the MCP tunnel: $1'],
      [/^命令策略保存失败：(.*)$/, 'Command policy save failed: $1'],
      [/^权限操作失败：(.*)$/, 'Permission operation failed: $1'],
      [/^已允许标签页截图；现在可以重试截图。$/, 'Tab screenshot permission granted; retry the capture.'],
      [/^未授予标签页截图权限。$/, 'Tab screenshot permission was not granted.'],
      [/^已撤销全部 OAuth 授权（(\d+) 条令牌）；请在 Gemini 里重新连接$/, 'Revoked all OAuth tokens ($1); reconnect in Gemini'],
      [/^撤销失败：(.*)$/, 'Revoke failed: $1'],
      [/^请先填写 Sidecar Token$/, 'Please enter Sidecar Token'],
      [/^连接成功，正在刷新工作区…$/, 'Connected! Reloading workspace…'],
      [/^连接测试失败：(.*)$/, 'Connection failed: $1'],
      [/^首次使用请在上方填入本地桥 Token$/, 'First run: enter your local bridge token above'],
      [/^已批准外部设置请求$/, 'External settings request approved'],
      [/^已拒绝外部设置请求$/, 'External settings request denied'],
      [/^设置请求已失效$/, 'Settings request expired'],
      [/^已开启自动唤醒$/, 'Auto-wake enabled'],
      [/^已暂停自动唤醒（目标提醒\/后台完成不再自动发消息）$/, 'Auto-wake paused (goal reminders/background completions no longer send messages)'],
      [/^仅支持预览 localhost 或 127\.0\.0\.1 本地网页$/, 'Only localhost or 127.0.0.1 pages can be previewed'],
      [/^当前为只读权限，已跳过自动唤醒$/, 'Read-only permission — automatic wake skipped'],

      // Workbench / side panel helpers
      [/^查看快照 Diff：(.*)$/, 'Viewing snapshot diff: $1'],
      [/^读取 Diff 失败：(.*)$/, 'Failed to read diff: $1'],
      [/^已撤回修改：(.*)$/, 'Reverted: $1'],
      [/^撤回失败：(.*)$/, 'Revert failed: $1'],

      // Misc side panel messages
      [/^正在上传(?:视频|图片|文件)?([^%]*?\d+%.*)$/, 'Uploading $1'],
      [/^正在上传(.*)$/, 'Uploading $1'],
      [/^定位失败：(.*)$/, 'Reveal failed: $1'],
      [/^打开失败：(.*)$/, 'Open failed: $1'],
      [/^切换失败：(.*)$/, 'Switch failed: $1'],
      [/^工作区读取失败：(.*)$/, 'Workspace load failed: $1'],
      [/^复制失败：(.*)$/, 'Copy failed: $1'],
      [/^复制代码失败：(.*)$/, 'Copy code failed: $1'],
      [/^存图失败：(.*)$/, 'Save image failed: $1'],
      [/^重发失败：(.*)$/, 'Resend failed: $1'],
      [/^补 @ 重发失败：(.*)$/, 'Retry @ failed: $1'],
      [/^打包交接失败：(.*)$/, 'Handoff failed: $1'],
      [/^未找到可保存的生成图：(.*)$/, 'No generated image found: $1'],
    ];
    for (const [re, rep] of rules) {
      if (re.test(s)) {
        s = s.replace(re, rep);
        break;
      }
    }
    // Error details and approval reasons can arrive nested inside an already
    // matched message; translate those fragments too.
    for (const [re, rep] of APPROVAL_REASON_FRAGMENTS) s = s.replace(re, rep);
    for (const [re, rep] of EXTRA_FRAGMENTS) s = s.replace(re, rep);
    s = s
      .replace(/审批单不存在或已过期/g, 'the approval request does not exist or has expired')
      .replace(/该命令超过 2000 字符，请先展开查看完整命令并勾选确认后再允许/g, 'this command exceeds 2000 characters; expand it, review it, and check the confirmation box before allowing')
      .replace(/该审批已允许，不能再次拒绝/g, 'this approval was already allowed; it cannot be denied again')
      .replace(/该审批已拒绝，不能再次允许/g, 'this approval was already denied; it cannot be allowed again')
      .replace(/请刷新 Gemini 页面/g, 'please refresh the Gemini tab')
      .replace(/请确认对话里有图片/g, 'make sure there is an image in chat')
      .replace(/未连接 Gemini 页面/g, 'not connected to the Gemini page')
      .replace(/路径不存在/g, 'path does not exist')
      .replace(/等待发送超时/g, 'send timeout')
      .replace(/高危操作/g, 'high-risk action');
    return s;
  }

  const TOOL_LOG_MESSAGE_KEYS = new Set(['note', 'hint', 'error', 'warning', 'message', 'reason', 'detail', 'statusText']);
  function localizeToolLogFields(node) {
    if (Array.isArray(node)) return node.map(localizeToolLogFields);
    if (!node || typeof node !== 'object') return node;
    const out = {};
    for (const [key, value] of Object.entries(node)) {
      if (typeof value === 'string' && TOOL_LOG_MESSAGE_KEYS.has(key)) out[key] = translateMsgToEn(value);
      else if (value && typeof value === 'object') out[key] = localizeToolLogFields(value);
      else out[key] = value;
    }
    return out;
  }
  function translateToolLogTextToEn(raw) {
    const s = String(raw ?? '');
    if (!s || !/[\u4e00-\u9fa5]/.test(s)) return s;
    try {
      const parsed = JSON.parse(s);
      if (parsed && typeof parsed === 'object') return JSON.stringify(localizeToolLogFields(parsed));
      if (typeof parsed === 'string') return translateMsgToEn(parsed);
    } catch (e) {}
    return translateMsgToEn(s);
  }

  root.translateMsgToEn = translateMsgToEn;
  root.translateToolLogTextToEn = translateToolLogTextToEn;
})(typeof globalThis !== 'undefined' ? globalThis : this);
