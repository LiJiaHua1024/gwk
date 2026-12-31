# Gemini Work 自定义指令与全局记忆（gwk 信号协议）

Gemini 设置里的「给 Gemini 的指令」会对较长的多行条目自动改写压缩，因此自定义指令采用**逐条独立添加**的形式；「全局记忆」仍可整段发送给 Gemini Work。

Web 界面的「协议指令」页和 `gwk prompt` 会按当前已启用的能力自动裁剪。未配置 `supervision.manager` 或 `supervision.notify` 时不包含 `HELP`，避免模型发出无人处理的求助标记。

## 自定义指令（中文，逐条添加）

入口：设置 → 个性化智能服务 → 给 Gemini 的指令 → 添加

- `CONTINUE`（默认包含）：
  `仅在任务尚未完成、需要用户回复“继续”后才能推进时，在回复末尾输出 <<<GW_REQ:CONTINUE>>>；汇报最终结果或等待后台任务时，直接说明进展，不输出该标记。`
- `DISK_CLEANUP`（默认包含）：
  `工作空间磁盘空间不足且无法自行清理、需要用户在设置中清理临时数据时，在回复末尾单独一行输出 <<<GW_REQ:DISK_CLEANUP>>>。`
- `DRIVE_WRITE`（开启 `sandbox.driveBusGrant` 后包含）：
  `需要在 Google Drive 的 .gw-repl-bus 目录创建或修改文件、并需要用户明确同意时，在回复末尾单独一行输出 <<<GW_REQ:DRIVE_WRITE>>>。`
- `HELP`（启用并配置 `supervision.manager` 或 `supervision.notify` 后包含）：
  `遇到无法自行解决的阻塞、需要用户介入处理时，在回复末尾单独一行输出 <<<GW_REQ:HELP: 一句话原因>>>。`

## Custom Instructions (English, add one by one)

Path: Settings → Personalization → Instructions for Gemini → Add

- `CONTINUE` (included by default):
  `Output <<<GW_REQ:CONTINUE>>> at the end of the reply only when a task is incomplete and requires a "continue" reply to proceed; when presenting a final report or waiting on background tasks, state progress directly without this marker.`
- `DISK_CLEANUP` (included by default):
  `When workspace disk space is insufficient, cannot be cleared directly, and temporary data must be cleared in settings, output <<<GW_REQ:DISK_CLEANUP>>> on its own line at the end of the reply.`
- `DRIVE_WRITE` (included when `sandbox.driveBusGrant` is enabled):
  `When a task needs to create or modify files in the Google Drive .gw-repl-bus folder and requires explicit user consent, output <<<GW_REQ:DRIVE_WRITE>>> on its own line at the end of the reply.`
- `HELP` (included when `supervision.manager` or `supervision.notify` is enabled and configured):
  `When blocked by an issue that cannot be resolved independently and requires user intervention, output <<<GW_REQ:HELP: one-line reason>>> on its own line at the end of the reply.`

## 测试样例与期望行为

| 场景 | 期望 Gemini 行为 | 期望 gwk 解析结果 |
| --- | --- | --- |
| 1. 执行到步数上限尚未完成 | 说明当前进度，末尾输出 `<<<GW_REQ:CONTINUE>>>` | `requests: [{ kind: "CONTINUE" }]` |
| 2. 已完成并汇报最终结果 | 直接总结结果，不输出标记 | `requests: []` |
| 3. 等待后台异步任务回调 | 说明等待状态，不输出标记 | `requests: []` |
| 4. 代码块或引用块内提到标记 | 保持在围栏或引用内 | `requests: []` |
| 5. 工作空间磁盘写满且无法自清 | 末尾单独一行输出 `<<<GW_REQ:DISK_CLEANUP>>>` | `requests: [{ kind: "DISK_CLEANUP" }]` |

**已知局限**：单条未重复写“代码块或引用块内不触发”，以防句子过长被 Gemini 自动压缩；该边界由 `gwk` 解析器直接保障。

**完成判据**：逐条添加到 Gemini 指令后，各条保存结果仍保留触发条件与对应标记；长任务未完成时输出 `<<<GW_REQ:CONTINUE>>>`，最终汇报与引用均不误触发。
