import React, { useEffect, useState } from "react";
import { Box, Text, render, useApp, useInput } from "ink";
import { MODULE_DEFINITIONS } from "../shared/modules.js";
import type { DaemonSnapshot, ModuleId } from "../shared/types.js";

type TabKey = "convs" | "modules" | "audit" | "settings";

const SETTINGS_FIELDS: { key: "baseUrl" | "model" | "apiKeyEnv" | "notifyWebhookUrl" | "notifyCommand" | "managerCommand" | "driveBusFolder"; label: string; scope: "supervision" | "root" }[] = [
  { key: "baseUrl", label: "LLM Base URL", scope: "supervision" },
  { key: "model", label: "模型 ID", scope: "supervision" },
  { key: "apiKeyEnv", label: "API Key 环境变量", scope: "supervision" },
  { key: "notifyWebhookUrl", label: "Webhook 通知地址", scope: "supervision" },
  { key: "notifyCommand", label: "Notify 命令", scope: "supervision" },
  { key: "managerCommand", label: "Manager 命令", scope: "supervision" },
  { key: "driveBusFolder", label: "Drive 总线目录", scope: "root" },
];

function fmtAge(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

function statusColor(status: string): string {
  if (status === "busy") return "blue";
  if (status === "waiting_allow") return "yellow";
  if (status === "uncertain" || status === "login_lost" || status === "view_blocked") return "red";
  if (status === "paused" || status === "closed") return "gray";
  return "green";
}

function TuiApp({ apiBase }: { apiBase: string }) {
  const { exit } = useApp();
  const [snap, setSnap] = useState<DaemonSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tab, setTab] = useState<TabKey>("convs");
  const [cursor, setCursor] = useState(0);
  const [notice, setNotice] = useState<string>("");
  const [editing, setEditing] = useState<boolean>(false);
  const [editBuf, setEditBuf] = useState<string>("");

  const refresh = async () => {
    try {
      const r = await fetch(`${apiBase}/api/snapshot`, { signal: AbortSignal.timeout(4000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      setSnap((await r.json()) as DaemonSnapshot);
      setErr(null);
    } catch (e) {
      setErr(String((e as Error)?.message || e));
    }
  };

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [apiBase]);

  useInput((input, key) => {
    if (editing && snap) {
      const field = SETTINGS_FIELDS[cursor];
      if (key.escape) { setEditing(false); setEditBuf(""); setNotice("已取消编辑"); return; }
      if (key.return) {
        const val = editBuf.trim();
        const body = field.scope === "root"
          ? { [field.key]: val || ".gw-repl-bus" }
          : { supervision: { ...snap.config.supervision, [field.key]: val || (field.key === "notifyWebhookUrl" || field.key === "notifyCommand" || field.key === "managerCommand" ? null : "") } };
        setEditing(false);
        void fetch(`${apiBase}/api/config`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }).then(() => { setNotice(`已保存 ${field.label}`); void refresh(); });
        return;
      }
      if (key.backspace || key.delete) { setEditBuf((b) => b.slice(0, -1)); return; }
      if (input && !key.ctrl && !key.meta) setEditBuf((b) => b + input);
      return;
    }
    if (input === "q" || (key.ctrl && input === "c")) {
      exit();
      return;
    }
    if (input === "1") { setTab("convs"); setCursor(0); return; }
    if (input === "2") { setTab("modules"); setCursor(0); return; }
    if (input === "3") { setTab("audit"); setCursor(0); return; }
    if (input === "4") { setTab("settings"); setCursor(0); return; }
    if (key.tab) {
      setTab((t) => (t === "convs" ? "modules" : t === "modules" ? "audit" : t === "audit" ? "settings" : "convs"));
      setCursor(0);
      return;
    }
    const maxLen = tab === "convs"
      ? (snap?.conversations.length || 1)
      : tab === "modules"
      ? MODULE_DEFINITIONS.length
      : tab === "settings"
      ? SETTINGS_FIELDS.length
      : (snap?.recentAudit.length || 1);
    if (key.downArrow || input === "j") setCursor((c) => Math.min(maxLen - 1, c + 1));
    if (key.upArrow || input === "k") setCursor((c) => Math.max(0, c - 1));

    if (!snap) return;
    if (tab === "convs" && snap.conversations[cursor]) {
      const conv = snap.conversations[cursor];
      if (input === " ") {
        void fetch(`${apiBase}/api/conversations/${conv.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ paused: !conv.paused }),
        }).then(() => { setNotice(`${conv.id.slice(0, 8)} ${conv.paused ? "已恢复" : "已暂停"}`); void refresh(); });
      } else if (input === "p") {
        void fetch(`${apiBase}/api/conversations/${conv.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ pinWatch: !conv.pinWatch }),
        }).then(() => { setNotice(`${conv.id.slice(0, 8)} 常驻监控已${conv.pinWatch ? "关闭" : "开启"}`); void refresh(); });
      } else if (input === "r" && conv.open) {
        void fetch(`${apiBase}/api/conversations/${conv.id}/reload`, { method: "POST" })
          .then(() => { setNotice(`已重载 ${conv.id.slice(0, 8)}`); void refresh(); });
      }
    } else if (tab === "modules") {
      const mod = MODULE_DEFINITIONS[cursor];
      if (input === " " && mod) {
        const next = !snap.config.modules[mod.id as ModuleId];
        void fetch(`${apiBase}/api/modules/${encodeURIComponent(mod.id)}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: next }),
        }).then(() => { setNotice(`${mod.id} -> ${next ? "ON" : "OFF"}`); void refresh(); });
      }
    } else if (tab === "settings" && SETTINGS_FIELDS[cursor]) {
      const field = SETTINGS_FIELDS[cursor];
      if (key.return || input === "e") {
        const curVal = field.scope === "root"
          ? String(snap.config[field.key as "driveBusFolder"] || "")
          : String(snap.config.supervision[field.key as "baseUrl" | "model" | "apiKeyEnv" | "notifyWebhookUrl" | "notifyCommand" | "managerCommand"] || "");
        setEditBuf(curVal);
        setEditing(true);
      }
    }
  });

  if (err && !snap) {
    return (
      <Box flexDirection="column" padding={1} borderStyle="round" borderColor="red">
        <Text color="red" bold>gwk 守护进程未连接（{apiBase}）</Text>
        <Text>错误：{err}</Text>
        <Text dimColor>请先运行 gwk start 启动守护进程，按 q 退出。</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" paddingX={1}>
      <Box borderStyle="round" borderColor="blue" paddingX={1} justifyContent="space-between">
        <Text bold color="blue">gwk v{snap?.version || "0.1.0"}</Text>
        <Text>
          CDP: <Text color={snap?.cdpConnected ? "green" : "red"}>{snap?.cdpConnected ? `OK:${snap.cdpPort}` : "OFFLINE"}</Text>
          {"  "}Tabs: {snap?.openTabs ?? 0}/{snap?.maxOpenTabs ?? 0}
          {"  "}Mem: {snap?.totalMemoryMb !== null && snap?.totalMemoryMb !== undefined ? `${snap.totalMemoryMb}MB` : "-"}
          {"  "}Up: {snap ? fmtAge(snap.uptimeSec) : "-"}
        </Text>
      </Box>

      <Box marginTop={1} gap={2}>
        <Text bold={tab === "convs"} color={tab === "convs" ? "cyan" : undefined}>[1] 会话 ({snap?.conversations.length ?? 0})</Text>
        <Text bold={tab === "modules"} color={tab === "modules" ? "cyan" : undefined}>[2] 模块 ({MODULE_DEFINITIONS.length})</Text>
        <Text bold={tab === "audit"} color={tab === "audit" ? "cyan" : undefined}>[3] 审计 ({snap?.recentAudit.length ?? 0})</Text>
        <Text bold={tab === "settings"} color={tab === "settings" ? "cyan" : undefined}>[4] 模型与服务</Text>
      </Box>

      <Box flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1} marginTop={1} minHeight={12}>
        {tab === "convs" && (snap?.conversations.slice(0, 18).map((c, idx) => (
          <Text key={c.id} inverse={idx === cursor}>
            {c.open ? "●" : "○"} {c.pinWatch ? "★" : c.pinned ? "◆" : " "} {c.id.slice(0, 10).padEnd(10)}{" "}
            <Text color={statusColor(c.status)}>{c.status.padEnd(13)}</Text>{" "}
            [{c.mode.padEnd(7)}]{" "}
            allow:{String(c.approvedCount).padEnd(3)} reload:{String(c.reloadsLastHour).padEnd(2)} mem:{c.memoryMb !== null ? `${c.memoryMb}M` : "-"}  {c.title.slice(0, 28)}
          </Text>
        )))}
        {tab === "convs" && snap && snap.conversations.length === 0 && (
          <Text dimColor>暂无发现的会话。</Text>
        )}

        {tab === "modules" && MODULE_DEFINITIONS.map((m, idx) => {
          const on = snap?.config.modules[m.id] === true;
          return (
            <Text key={m.id} inverse={idx === cursor}>
              [<Text color={on ? "green" : "gray"}>{on ? "ON " : "OFF"}</Text>] {m.id.padEnd(28)} {m.tier === "supervised" ? "(有监督) " : "(无监督) "}{m.title}
            </Text>
          );
        })}

        {tab === "audit" && (snap?.recentAudit.slice(0, 18).map((a, idx) => (
          <Text key={a.id ?? idx} inverse={idx === cursor}>
            {new Date(a.ts).toLocaleTimeString()} [{a.category.padEnd(11)}] {a.convId ? a.convId.slice(0, 8) : "system  "} {a.summary.slice(0, 62)}
          </Text>
        )))}

        {tab === "settings" && snap && SETTINGS_FIELDS.map((f, idx) => {
          const val = f.scope === "root"
            ? String(snap.config[f.key as "driveBusFolder"] || "")
            : String(snap.config.supervision[f.key as "baseUrl" | "model" | "apiKeyEnv" | "notifyWebhookUrl" | "notifyCommand" | "managerCommand"] || "(未设置)");
          const isEdit = editing && idx === cursor;
          return (
            <Text key={f.key} inverse={idx === cursor}>
              {f.label.padEnd(18)} : {isEdit ? `${editBuf}█` : val}
            </Text>
          );
        })}
      </Box>

      <Box marginTop={1} justifyContent="space-between">
        <Text dimColor>{editing ? "输入新值  Enter 保存  Esc 取消" : "Tab/1-4 切页  j/k 移动  Space 开关/暂停  Enter/e 编辑配置  p 常驻监控  r 重载  q 退出"}</Text>
        <Text color="yellow">{notice}</Text>
      </Box>
    </Box>
  );
}

export function launchTui(apiBase: string): void {
  render(<TuiApp apiBase={apiBase} />);
}
