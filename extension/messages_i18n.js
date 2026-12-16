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
      [/^自动隧道已关闭；由自动模式接管的 Tailscale Funnel 会被重置$/, 'Auto tunnel disabled; any Funnel managed by auto mode is reset'],
      [/^自动隧道已启用；打开侧栏后启动，关闭浏览器约 2–3 分钟后关闭$/, 'Auto tunnel enabled; starts with the side panel and closes ~2–3 min after the browser closes'],
      [/^自动隧道设置失败：(.*)$/, 'Auto tunnel setting failed: $1'],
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

  root.translateMsgToEn = translateMsgToEn;
})(typeof globalThis !== 'undefined' ? globalThis : this);
