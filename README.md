# gwk — Gemini Work Keeper

模块化的 **Gemini Work** 守护与辅助工具。通过 Chrome DevTools Protocol（CDP）接管浏览器标签页，提供全量可插拔的生存自愈、会话发现与内存回收、自动批准、哨兵符号自动续跑、可选有监督 AI 分类，以及 **Google Material Design 3 Web UI** 与 **SSH 友好的 TUI**。

## 解决了哪些真实痛点

重度或隔夜跑 Gemini Work 时，网页端本身有一堆让人崩溃的摩擦。`gwk` 的每一项能力都来自真实踩坑：

| 真实痛点 | `gwk` 的解法 |
| --- | --- |
| **每步都要手点 Allow**，离开几分钟就停在权限弹窗 | `approval.autoAllow` 优先点「在此对话中允许 / Allow for this chat」，兜底单按钮 Allow，永不点「不允许」，兼容虚拟滚动隐藏的激活按钮 |
| **死流 / 假忙 / 空壳 / 弹窗挡死**，看到的根本不是真实状态 | 集合网络层死流重载、忙无变化重载（保留 `<crust-task>` 长步骤豁免）、无输入框空壳重载、渲染卡死重载、视图阻断重载、漂移回跳、后台保活与「休息一下」自动关闭 |
| **撞 120 步上限或遇到「Gemini 目前无法回答。请稍后重试。」**，睡一觉起来全停了 | 零 LLM 识别 `<<<GW_REQ:CONTINUE>>>`（代码块/引用块外出现即命中，宁宽勿漏）+ 内联报错规则自动发精确「继续」；按回合实例键去重（同一句话撞 10 次也续 10 次），带焦点租约与 SQLite 回执对账防双发与死循环 |
| **云端沙箱磁盘写满**，连 `rm` 都起不来彻底卡死 | 优先响应 `<<<GW_REQ:DISK_CLEANUP>>>`，兜底匹配满盘报错，冷却与行级安全校验后自动从 `/gemini-spark` 重置远程代码执行数据 |
| **Drive 写保护拦截（`Blocked unrequested Workspace write`）**，导致退回外部 RPC 狂弹 Allow | 可选 `sandbox.driveBusGrant` 发送本地固定授权模板到总线目录（绝不回显模型文本）；有监督模式下短时间高频 Allow（`HIGH_ALLOW_RATE`）会提醒 Manager 主动排查 |
| **开新会话就得手动贴链接，多开重复标签把内存卡进 Swap** | 侧边栏自动发现新会话并默认套用全局配置；单权威标签表严禁同会话多开；区分置顶区与最近区，仅对带 `progress_activity` 运行图标（或手动设为 Pin-Watch）的置顶会话开标签，按 `maxOpenTabs` 与内存预算回收空闲旧标签 |
| **新版隐藏了「对话 / 任务」切换**，网络差时甚至会渲染错模式 | 结合被动 DOM 信号与空闲态只读 `probeModelMenu()`（3 项无「自动」无思考强度 → 任务；含「自动」/思考强度 → 对话；菜单未加载 → `unknown`），并支持单会话手动覆盖 |
| **只能靠 SSH 调零散脚本或外层看守补丁**，改一个开关都费劲 | 19 个模块全部独立可插拔、全局默认 + 单会话覆盖实时热生效；默认纯无监督（零 LLM），有监督按需开启（无需强行预设 `goal`），同时提供 Material Design 3 Web UI、实时截图、DOM 诊断探针与 Ink TUI |

## 特性

- **19 个独立可插拔模块**：每一个功能（包括死流检测、空壳页重载、渲染卡死恢复、视图阻断重载、标签漂移回跳、重复标签去重、休息提醒关闭、自动发现、内存回收、自动批准、方案选择卡、哨兵续跑、报错规则续跑、沙箱清盘、Drive 总线写授权、AI 四分类、Manager 升级、外部通知）都可以全局或单会话独立开关并热生效。
- **彻底拆分无监督与有监督**：
  - **无监督（默认，零 LLM）**：纯确定性本地逻辑。优先识别 Gemini 主动输出的 `<<<GW_REQ:CONTINUE>>>` / `<<<GW_REQ:DISK_CLEANUP>>>` / `<<<GW_REQ:DRIVE_WRITE>>>` / `<<<GW_REQ:HELP: 原因>>>`，以及已知内联报错（内置已覆盖 **`Gemini 目前无法回答。请稍后重试。`**）。`sandbox.driveBusGrant` 默认关闭，开启后仅发送本地固定授权模板到配置的总线目录（如 `.gw-repl-bus`），绝不回显模型文本。
  - **有监督（按需启用 AI / 人工）**：无需强行预填 `goal`。无工具四分类器直接判断 `NEEDS_CONTINUE` / `DONE_REPORT` / `WAITING_ASYNC` / `NEEDS_HELP`；遇到无法自解的阻塞、Drive 写保护或短时间高频 Allow（`HIGH_ALLOW_RATE`）才唤醒 Manager 灵活协助，参见 [docs/manager-guide.md](docs/manager-guide.md)。
- **防爆内存与单权威标签表**：分区识别侧边栏置顶与最近区，硬性限制 `maxOpenTabs`，严禁同一会话多开标签页，支持对重点置顶会话设置 **Pin-Watch**（常驻监控）与低频轮询探活。
- **可靠发送不变量**：基于 `jslog` 回合 ID / DOM 位置而非纯文本哈希去重（同一句话撞 10 次上限也续 10 次）；全局序列化焦点租约避免多标签页互相抢前台；发送前先落盘 SQLite journal，`uncertain` 终态停止自动重试防止死循环。
- **Material Design 3 Web UI + Ink TUI + 薄 CLI**：单一守护进程托管 HTTP/SSE API 与 Web UI，内置浅色/深色主题、实时截图、DOM 诊断探针与哨兵解析在线自测。

## 快速开始与使用指南

需要 **Node.js ≥ 24**（使用内置 `node:sqlite` 与原生 `WebSocket`，零原生编译依赖）和 Chrome / Chromium / Edge。

### 1. 启动守护进程与控制台

```bash
npm install
npm run build
node dist/cli/main.js start
```

打开 `http://127.0.0.1:19222` 使用 Material Design 3 Web UI（首次需在弹出的专用浏览器窗口登录 Google），或在 SSH 终端里运行：

```bash
node dist/cli/main.js tui
```

若已有开启调试端口的浏览器，加上 `--no-launch --port 9222` 直接附着即可。

### 2. 配置 Gemini 的「自定义指令」和「全局记忆」（强烈建议同时做）

为了让 Gemini Work 在撞到步数上限或沙箱满盘时主动发出确定性标记，请把 `gwk prompt zh`（或 `en`，也可直接在 Web UI「协议指令」页一键复制）输出的短文本**同时配置到两处**：

1. **自定义指令（Custom Instructions / Saved info）**：打开 Gemini 设置 → 将短文本粘贴保存，对新开会话默认生效。
2. **全局记忆（Global Memory）**：在任意一次对话里让 Gemini 把这段约定记入全局记忆（例如发送：“请把下面这段 gwk 协议记入你的全局记忆，后续对话中仅在确实需要对应动作时输出标记：……”），避免任务模式或上下文压缩时丢失约定。

> **按需裁剪**：`gwk prompt` 与 Web UI「协议指令」页会自动根据你当前的配置生成最小集合——默认只包含 `CONTINUE` 和 `DISK_CLEANUP`；只有启用 `sandbox.driveBusGrant` 时才会出现 `DRIVE_WRITE`；只有启用并配置了 `supervision.manager` 或 `supervision.notify` 时才会出现 `HELP`，防止模型发出无人接应的求助后停工干等。详见 [docs/custom-instructions.md](docs/custom-instructions.md)。

### 3. 选择运行模式（无监督 vs 有监督）

- **无监督（默认，零 LLM）**：开箱即用。自动发现新会话与运行中的置顶会话、控制标签页上限与内存、自愈死流/空壳/卡死、自动点 `Allow`、响应 `CONTINUE` / `DISK_CLEANUP` 标记及已知内联报错。
- **有监督（按需开启）**：在 Web UI「模块配置」或 TUI `[2] 模块` / `[4] 模型与服务` 中配置 OpenAI 兼容接口、`notify` 或 `managerCommand` 后开启对应模块。无工具四分类器不要求预填 `goal`；Manager 接入指南与提示词模板见 [docs/manager-guide.md](docs/manager-guide.md)。
- **可选 Drive 总线写授权（`sandbox.driveBusGrant`）**：若你配合本地总线工具（如独立的 `gw-repl`）使用 Google Drive 通信目录且遇到 `Blocked unrequested Workspace write`，可开启该模块并在 Web UI / TUI / `config.json` 中自定义你的 `driveBusFolder`（默认示例为 `.gw-repl-bus`）与固定授权文案模板 `driveBusGrantText`。

### 4. 常用命令

```bash
gwk start [--port 9222] [--api-port 19222] [--headless] [--no-launch]
gwk status
gwk tui
gwk module                                # 查看所有模块开关
gwk module approval.choiceCard on         # 热开关模块
gwk conv <id> pause|resume|pin|unpin|reload|send "继续"
gwk prompt zh                             # 输出与当前配置匹配的中文短协议
gwk prompt en                             # 输出英文短协议
gwk cleanup-disk --dry                    # 安全定位沙箱清盘按钮
gwk doctor                                # 环境自检
```

## 匹配策略说明

- **`<<<GW_REQ:CONTINUE>>>`**：风险不对称设计（误发一次「继续」代价极小，漏发一整夜代价很大），在代码块（` ``` ` / `~~~`）与引用块（`>`）之外的任意位置出现即触发；每回合最多发送一次。
- **`DISK_CLEANUP` / `DRIVE_WRITE` / `HELP`**：副作用更大，要求独立成行（允许可选列表符 `-`/`*`/`•`、末尾句号/感叹号与中英文冒号），忽略代码块、引用块、反引号与句中讨论。

## 测试

```bash
npm run typecheck
npm test          # 单元测试（哨兵、发现与去重、健康重载、续跑、四分类监督、SQLite）
npm run test:all  # 含真 Chromium headless + 本地 mock 页端到端测试
```

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE)
