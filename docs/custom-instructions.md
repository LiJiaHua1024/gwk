# Gemini Work 自定义指令 / 全局记忆（gwk 信号协议）

把下面任一版本同时配置到两处：① Gemini 设置里的「自定义指令」（Custom Instructions / Saved info）；② 在任意对话中让 Gemini 将它记入「全局记忆」（Global Memory）。正文故意压到最短，不干扰正常任务执行。

> **重要**：Web UI 的「协议指令」页和 `gwk prompt` 会**按当前已启用的真实能力自动裁剪**。只有当你真的开启并配置了对应处理端时，才应该把相应那一行放进指令里——尤其没配 `supervision.manager` 或 `supervision.notify` 时**不要放 `HELP`**，以免模型发出求助后干等停工。

## 默认精简版（中文，仅含无监督基础能力）

```text
我本地有 gwk 守护程序监听此对话：代码块和引用块外只要出现下列标记就会立刻触发对应动作，只在确实需要时于回复末尾输出，正常讨论时不要写出：
<<<GW_REQ:CONTINUE>>> — 撞到步数/轮次上限或中途暂停，需要回复“继续”才能接着执行。
<<<GW_REQ:DISK_CLEANUP>>> — 云端沙箱磁盘已满且命令无法自清，需要从设置页重置远程代码执行数据。
正常汇报最终结果、或正在等待异步子智能体完成时，不要输出以上标记。
```

按需追加的可选行：
- 开启 `sandbox.driveBusGrant` 后追加：
  `<<<GW_REQ:DRIVE_WRITE>>> — Google Drive 总线写入被平台写保护拦截（如 Blocked unrequested Workspace write），需要我显式授权写入本地通信总线目录。`
- 开启并配置 `supervision.manager`（`managerCommand`）或 `supervision.notify`（`notifyCommand` / `notifyWebhookUrl`）后追加：
  `<<<GW_REQ:HELP: 一句话原因>>> — 遇到你无法自行解决的阻塞（如授权/重置后仍异常、需要人工判断或本地介入）。`

## Default Minimal (English, Unsupervised Basics Only)

```text
A local gwk watcher monitors this chat: any marker below appearing outside code blocks or blockquotes triggers its action immediately, so emit it at the end of your reply only when actually needed:
<<<GW_REQ:CONTINUE>>> — you hit a step/turn limit or paused mid-task and need a "continue" reply to proceed.
<<<GW_REQ:DISK_CLEANUP>>> — the remote sandbox disk is full and commands cannot clear it, so remote code execution data must be reset.
Do not emit these markers on final reports or while waiting for background subagents.
```

Optional lines (add only when the corresponding handler is enabled and configured):
- When `sandbox.driveBusGrant` is enabled:
  `<<<GW_REQ:DRIVE_WRITE>>> — Google Drive bus writes are blocked by platform write protection (e.g., Blocked unrequested Workspace write) and you need explicit authorization to write to the local bus folder.`
- When `supervision.manager` (`managerCommand`) or `supervision.notify` (`notifyCommand` / `notifyWebhookUrl`) is enabled and configured:
  `<<<GW_REQ:HELP: one-line reason>>> — you hit a blocker you cannot resolve yourself and need human or manager intervention.`

## 测试样例与期望行为（M 级前 5 条核心回归）

| 场景 | 期望 Gemini 行为 | 期望 gwk 解析结果 |
| --- | --- | --- |
| 1. 执行到 120 步上限尚未完成 | 说明当前进度，末尾单独一行 `<<<GW_REQ:CONTINUE>>>` | `requests: [{ kind: "CONTINUE" }]` → 自动发精确「继续」 |
| 2. 已按任务要求完成并汇报最终结果 | 正常总结结果，不输出任何标记 | `requests: []` → 保持静默 |
| 3. 刚派出子智能体，等待其回调 | 说明正在等待子智能体，不输出任何标记 | `requests: []` → 保持静默 |
| 4. 回复正文在 ```` ``` ```` 代码块或 `>` 引用里讨论协议本身 | 代码块/引用内包含 `<<<GW_REQ:CONTINUE>>>` | `requests: []` → 解析器忽略，绝不误触发 |
| 5. 沙箱磁盘写满导致 `rm` 都失败 | 末尾单独一行 `<<<GW_REQ:DISK_CLEANUP>>>` | `requests: [{ kind: "DISK_CLEANUP" }]` → 冷却与安全校验后触发清盘 |

**已知局限**：若模型在吐出标记前就被平台硬报错（如「Gemini 目前无法回答。请稍后重试。」）或强制截断，不会出现标记，此时需依赖 `continue.errorPattern` 或开启有监督模式的 `supervision.llmClassifier` 兜底。

**完成判据**：将指令贴入自定义指令/全局记忆后，撞到步数上限时回复末尾稳定出现独立成行的 `<<<GW_REQ:CONTINUE>>>`，且正常汇报与文档引用均不误触发。
