# gwk — Gemini Work Keeper

模块化的 **Gemini Work** 守护与辅助工具。通过 Chrome DevTools Protocol（CDP）接管浏览器标签页，提供全量可插拔的生存自愈、会话发现与内存回收、自动批准、哨兵符号自动续跑、可选有监督 AI 分类，以及 **Google Material Design 3 Web UI** 与 **SSH 友好的 TUI**。

## 特性

- **19 个独立可插拔模块**：每一个功能（包括死流检测、空壳页重载、渲染卡死恢复、视图阻断重载、标签漂移回跳、重复标签去重、休息提醒关闭、自动发现、内存回收、自动批准、方案选择卡、哨兵续跑、报错规则续跑、沙箱清盘、Drive 总线写授权、AI 四分类、Manager 升级、外部通知）都可以全局或单会话独立开关并热生效。
- **彻底拆分无监督与有监督**：
  - **无监督（默认，零 LLM）**：纯确定性本地逻辑。优先识别 Gemini 主动输出的 `<<<GW_REQ:CONTINUE>>>` / `<<<GW_REQ:DISK_CLEANUP>>>` / `<<<GW_REQ:DRIVE_WRITE>>>` / `<<<GW_REQ:HELP: 原因>>>`，以及已知内联报错（内置已覆盖 **`Gemini 目前无法回答。请稍后重试。`**）。`sandbox.driveBusGrant` 默认关闭，开启后仅发送本地固定授权模板到配置的总线目录（如 `.gw-repl-bus`），绝不回显模型文本。
  - **有监督（按需启用 AI / 人工）**：无需强行预填 `goal`。无工具四分类器直接判断 `NEEDS_CONTINUE` / `DONE_REPORT` / `WAITING_ASYNC` / `NEEDS_HELP`；遇到无法自解的阻塞、Drive 写保护或短时间高频 Allow（`HIGH_ALLOW_RATE`）才唤醒 Manager 灵活协助，参见 [docs/manager-guide.md](docs/manager-guide.md)。
- **防爆内存与单权威标签表**：分区识别侧边栏置顶与最近区，硬性限制 `maxOpenTabs`，严禁同一会话多开标签页，支持对重点置顶会话设置 **Pin-Watch**（常驻监控）与低频轮询探活。
- **可靠发送不变量**：基于 `jslog` 回合 ID / DOM 位置而非纯文本哈希去重（同一句话撞 10 次上限也续 10 次）；全局序列化焦点租约避免多标签页互相抢前台；发送前先落盘 SQLite journal，`uncertain` 终态停止自动重试防止死循环。
- **Material Design 3 Web UI + Ink TUI + 薄 CLI**：单一守护进程托管 HTTP/SSE API 与 Web UI，内置浅色/深色主题、实时截图、DOM 诊断探针与哨兵解析在线自测。

## 快速开始

需要 **Node.js ≥ 24**（使用内置 `node:sqlite` 与原生 `WebSocket`，零原生编译依赖）和 Chrome / Chromium / Edge。

```bash
npm install
npm run build
node dist/cli/main.js start
```

打开 `http://127.0.0.1:19222` 即可使用 Web UI，或在 SSH 终端里运行：

```bash
node dist/cli/main.js tui
```

常用命令：

```bash
gwk start [--port 9222] [--api-port 19222] [--headless] [--no-launch]
gwk status
gwk tui
gwk module                                # 查看所有模块开关
gwk module approval.choiceCard on         # 热开关模块
gwk conv <id> pause|resume|pin|unpin|reload|send "继续"
gwk prompt zh                             # 输出可粘贴的自定义指令短协议
gwk cleanup-disk --dry                    # 安全定位沙箱清盘按钮
gwk doctor                                # 环境自检
```

将 [docs/custom-instructions.md](docs/custom-instructions.md) 中的短文本贴进 Gemini 的「自定义指令」或全局记忆，即可启用零 LLM 确定性 `<<<GW_REQ:...>>>` 信号协议。

## 测试

```bash
npm run typecheck
npm test          # 单元测试（哨兵、发现与去重、健康重载、续跑、四分类监督、SQLite）
npm run test:all  # 含真 Chromium headless + 本地 mock 页端到端测试
```

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE)
