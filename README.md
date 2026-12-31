# gwk

Gemini Work 的本地守护与辅助工具。通过 Chrome DevTools Protocol 接管浏览器标签页，处理权限批准、异常恢复、长任务续跑与会话调度，并提供 Web 界面和终端界面。

## 界面预览

<table>
  <tr>
    <td width="50%" align="center">
      <a href="docs/assets/overview-light.png"><img src="docs/assets/overview-light.png" alt="gwk 会话总览（浅色）" /></a>
      <br /><sub>会话总览（浅色）</sub>
    </td>
    <td width="50%" align="center">
      <a href="docs/assets/overview-dark.png"><img src="docs/assets/overview-dark.png" alt="gwk 会话总览（深色）" /></a>
      <br /><sub>会话总览（深色）</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <a href="docs/assets/conversation-light.png"><img src="docs/assets/conversation-light.png" alt="gwk 会话详情" /></a>
      <br /><sub>会话详情</sub>
    </td>
    <td width="50%" align="center">
      <a href="docs/assets/modules-light.png"><img src="docs/assets/modules-light.png" alt="gwk 模块配置" /></a>
      <br /><sub>模块配置</sub>
    </td>
  </tr>
</table>

## 背景

长时间使用 Gemini Work 网页端时，常遇到以下问题：

| 常见问题 | 处理方式 |
| --- | --- |
| 频繁弹出权限确认，离开后任务停滞 | 自动点击允许，优先选择当前对话内允许，忽略拒绝按钮 |
| 断流假忙、空壳页、卡死或休息弹窗遮挡 | 按冷却与次数上限自动重载恢复，并关闭纯告知弹窗 |
| 达到步数上限或遇到临时报错后停止 | 识别约定标记及常见报错，自动发送“继续” |
| 沙箱磁盘写满导致命令无法执行 | 识别满盘标记或报错后，自动重置远程代码执行数据 |
| Google Drive 写保护拦截通信目录写入 | 开启对应开关后，发送本地固定的授权文案 |
| 新会话需手动接管，重复多开占用内存 | 侧边栏自动发现新会话与运行中的置顶会话，限制标签页数量并回收空闲页面 |
| 对话与任务模式隐藏且易受网络影响 | 结合页面状态与模型菜单判断，支持手动覆盖 |

## 功能概览

- 19 个独立模块，支持全局配置和单会话覆盖，修改后即时生效。
- 死流与空壳自愈默认开启；对运行长步骤的计算机使用任务跳过死流重载。
- 续跑标记在代码块和引用块外出现即触发，减少漏检；每条回复按实例去重，防止重复发送。
- 沙箱清理、Drive 写授权和求助标记保留独立行匹配，避免普通讨论误触发。
- 默认采用无监督模式，不调用外部模型；按需开启有监督模式，支持四分类判定、通知与外部 Manager 协助。
- 提供浅色和深色主题的 Web 界面，以及适合 SSH 环境的终端界面。

## 快速开始

环境要求：Node.js 24+，Chrome、Chromium 或 Edge。

```bash
npm install
npm run build
node dist/cli/main.js start
```

打开 `http://127.0.0.1:19222` 进入 Web 界面。首次运行会打开专用浏览器窗口，登录一次 Google 账号即可。

使用已有调试端口浏览器时，附加参数启动：

```bash
node dist/cli/main.js start --no-launch --port 9222
```

在 SSH 终端中可改用终端界面：

```bash
node dist/cli/main.js tui
```

## 配置要点

### 1. 自定义指令与全局记忆

在 Web 界面“协议指令”页（或运行 `gwk prompt zh` / `gwk prompt en`）复制对应内容，并配置到两处：

1. Gemini 设置 → 个性化智能服务 → 给 Gemini 的指令 → 逐条添加（防止平台将多行规则压缩成一句导致丢失对应条件）。
2. 切换到“全局记忆”选项，复制整段发给 Gemini Work，由它写入全局记忆。

生成内容会按当前配置自动裁剪：默认只含续跑与清盘；开启 Drive 写授权后增加对应标记；启用并配置通知或 Manager 后增加求助标记，避免发出无人接应的请求。详见 [docs/custom-instructions.md](docs/custom-instructions.md)。

### 2. 无监督与有监督模式

- 无监督模式（默认）：仅依赖本地规则与约定标记，不调用外部模型。
- 有监督模式（可选）：在 Web 界面“模块配置”或终端界面设置页填入 OpenAI 兼容接口、通知或 Manager 命令后开启对应模块。接入说明见 [docs/manager-guide.md](docs/manager-guide.md)。

### 3. Drive 总线写授权（可选）

若配合本地工具使用 Google Drive 通信目录并遇到写保护提示，可开启该模块，并自定义目录名（默认 `.gw-repl-bus`）与固定授权文案模板。

## 常用命令

```bash
gwk start [--port 9222] [--api-port 19222] [--headless] [--no-launch]
gwk status
gwk tui
gwk module
gwk module approval.choiceCard on
gwk conv <id> pause|resume|pin|unpin|reload|send "继续"
gwk prompt zh|en
gwk cleanup-disk --dry
gwk doctor
```

## 测试

```bash
npm run typecheck
npm test
npm run test:all
```

## 许可

[MIT](LICENSE-MIT) OR [Apache-2.0](LICENSE-APACHE)
