#!/usr/bin/env node
import { spawn } from "node:child_process";
import { findChromeBinary } from "../cdp/chrome.js";
import { fetchCdpVersion } from "../cdp/client.js";
import { defaultConfigPath, defaultDataDir, loadConfig } from "../core/config.js";
import { GwkEngine } from "../core/engine.js";
import { createApiServer } from "../server/http.js";
import { ALL_MODULE_IDS, MODULE_DEFINITIONS } from "../shared/modules.js";
import { buildCustomInstructions, buildGlobalMemoryPrompt, hasActiveHelpHandler } from "../shared/sentinel.js";
import type { ConversationMode, ModuleId } from "../shared/types.js";
import { launchTui } from "./tui.js";

function apiBaseFromConfig(cfg: ReturnType<typeof loadConfig>): string {
  return process.env.GWK_API || `http://${cfg.apiHost}:${cfg.apiPort}`;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await resp.text();
  if (!resp.ok) throw new Error(`HTTP ${resp.status}: ${text}`);
  return (text ? JSON.parse(text) : {}) as T;
}

function parseFlag(args: string[], name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx < 0 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function printHelp(): void {
  console.log(`gwk — 模块化 Gemini Work 守望工具

用法：
  gwk start [--port <cdp>] [--api-port <port>] [--headless] [--no-launch]
      启动守护进程（同时托管 Material Design 3 Web UI 与本地 API/SSE）
  gwk status              查看当前守护进程与会话状态
  gwk tui                 启动终端实时控制台（适合 SSH）
  gwk web                 打印并尝试打开 Web UI 地址
  gwk module [id] [on|off]
      查看或热切换全局模块开关
  gwk conv <id> <action>  操作会话：open | close | reload | pause | resume | pin | unpin | mode <task|chat|auto> | send <文本> | override <moduleId> <on|off|default>
  gwk prompt [zh|en]      打印可复制到 Gemini 自定义指令/全局记忆的短协议
  gwk cleanup-disk [--dry]
      调用远程代码执行数据清理（建议先 --dry）
  gwk check-update        立即检查是否有新版本
  gwk doctor              检查 Node、Chrome、CDP 与守护进程连通性`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cmd = args[0] || "help";
  const cfg = loadConfig(defaultConfigPath(defaultDataDir()));
  const apiBase = apiBaseFromConfig(cfg);

  switch (cmd) {
    case "help":
    case "-h":
    case "--help":
      printHelp();
      return;

    case "start": {
      const port = parseFlag(args, "--port");
      const apiPort = parseFlag(args, "--api-port");
      if (port) cfg.cdpPort = Number(port);
      if (apiPort) cfg.apiPort = Number(apiPort);
      if (args.includes("--headless")) cfg.headless = true;
      if (args.includes("--no-launch")) cfg.autoLaunch = false;

      const engine = new GwkEngine({ initialConfig: cfg });
      const server = createApiServer(engine);
      await engine.start();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(cfg.apiPort, cfg.apiHost, () => resolve());
      });
      console.log(`gwk v${engine.version} running`);
      console.log(`  Web UI / API : http://${cfg.apiHost}:${cfg.apiPort}`);
      console.log(`  CDP port     : ${cfg.cdpPort}`);
      console.log(`  Data dir     : ${engine.dataDir}`);

      const shutdown = async () => {
        server.close();
        await engine.stop();
        process.exit(0);
      };
      process.once("SIGINT", () => void shutdown());
      process.once("SIGTERM", () => void shutdown());
      return;
    }

    case "status": {
      const snap = await apiJson<Record<string, unknown>>(`${apiBase}/api/snapshot`);
      console.log(JSON.stringify(snap, null, 2));
      return;
    }

    case "tui": {
      launchTui(apiBase);
      return;
    }

    case "web": {
      console.log(apiBase);
      const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
      try {
        const p = spawn(opener, [apiBase], { detached: true, stdio: "ignore" });
        p.unref();
      } catch {}
      return;
    }

    case "module": {
      const id = args[1] as ModuleId | undefined;
      const action = args[2];
      if (!id) {
        const snap = await apiJson<{ config: { modules: Record<ModuleId, boolean> } }>(`${apiBase}/api/snapshot`);
        for (const m of MODULE_DEFINITIONS) {
          console.log(`${snap.config.modules[m.id] ? "ON " : "OFF"}  ${m.id.padEnd(28)} ${m.tier === "supervised" ? "[有监督]" : "[无监督]"} ${m.title}`);
        }
        return;
      }
      if (!ALL_MODULE_IDS.includes(id)) throw new Error(`未知模块：${id}`);
      if (action !== "on" && action !== "off") throw new Error("请指定 on 或 off");
      const out = await apiJson(`${apiBase}/api/modules/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ enabled: action === "on" }),
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    case "conv": {
      const id = args[1];
      const action = args[2];
      if (!id || !action) throw new Error("用法：gwk conv <id> <action>");
      if (action === "open" || action === "reload") {
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}/${action}`, { method: "POST" }), null, 2));
      } else if (action === "close") {
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}/close-tab`, { method: "POST" }), null, 2));
      } else if (action === "pause" || action === "resume") {
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ paused: action === "pause" }) }), null, 2));
      } else if (action === "pin" || action === "unpin") {
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ pinWatch: action === "pin" }) }), null, 2));
      } else if (action === "mode") {
        const m = args[3];
        const modeOverride: ConversationMode | null = m === "auto" ? null : m === "task" || m === "chat" ? m : null;
        if (m !== "auto" && !modeOverride) throw new Error("mode 必须是 task | chat | auto");
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify({ modeOverride }) }), null, 2));
      } else if (action === "send") {
        const text = args.slice(3).join(" ");
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}/send`, { method: "POST", body: JSON.stringify({ text }) }), null, 2));
      } else if (action === "override") {
        const modId = args[3] as ModuleId;
        const val = args[4];
        if (!ALL_MODULE_IDS.includes(modId)) throw new Error(`未知模块：${modId}`);
        const value = val === "default" ? null : val === "on" ? true : val === "off" ? false : undefined;
        if (value === undefined) throw new Error("值必须是 on | off | default");
        console.log(JSON.stringify(await apiJson(`${apiBase}/api/conversations/${id}/modules/${encodeURIComponent(modId)}`, { method: "PUT", body: JSON.stringify({ value }) }), null, 2));
      } else {
        throw new Error(`未知操作：${action}`);
      }
      return;
    }

    case "prompt": {
      const lang = args.includes("en") ? "en" : "zh";
      const opts = {
        lang: lang as "zh" | "en",
        continueEnabled: cfg.modules["continue.sentinel"] === true,
        diskCleanupEnabled: cfg.modules["sandbox.diskCleanup"] === true,
        driveWriteEnabled: cfg.modules["sandbox.driveBusGrant"] === true,
        helpEnabled: hasActiveHelpHandler(cfg),
        driveBusFolder: cfg.driveBusFolder,
      };
      console.log(args.includes("--memory") ? buildGlobalMemoryPrompt(opts) : buildCustomInstructions(opts));
      return;
    }

    case "cleanup-disk": {
      const dry = args.includes("--dry");
      const out = await apiJson(`${apiBase}/api/disk-cleanup`, {
        method: "POST",
        body: JSON.stringify({ dry }),
      });
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    case "check-update": {
      const out = await apiJson(`${apiBase}/api/update/check`, { method: "POST" });
      console.log(JSON.stringify(out, null, 2));
      return;
    }

    case "doctor": {
      const chrome = findChromeBinary();
      const cdp = await fetchCdpVersion(cfg.cdpPort, 2000);
      let daemonOk = false;
      try {
        await apiJson(`${apiBase}/api/snapshot`);
        daemonOk = true;
      } catch {}
      console.log(JSON.stringify({
        node: process.version,
        platform: process.platform,
        dataDir: defaultDataDir(),
        configPath: defaultConfigPath(defaultDataDir()),
        chromeBinary: chrome,
        cdpReachable: !!cdp,
        cdpPort: cfg.cdpPort,
        daemonReachable: daemonOk,
        apiBase,
      }, null, 2));
      return;
    }

    default:
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error("gwk error:", String((e as Error)?.message || e));
  process.exit(1);
});
