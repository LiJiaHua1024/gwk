import React, { useEffect, useState } from "react";
import {
  Activity,
  FileCode2,
  LayoutDashboard,
  Moon,
  ScrollText,
  SlidersHorizontal,
  Stethoscope,
  Sun,
} from "lucide-react";
import { useDaemonStream } from "./api";
import { OverviewView } from "./views/OverviewView";
import { ConversationView } from "./views/ConversationView";
import { ModulesView } from "./views/ModulesView";
import { ProtocolsView } from "./views/ProtocolsView";
import { AuditView } from "./views/AuditView";
import { DiagnosticsView } from "./views/DiagnosticsView";

type Page = "overview" | "conversation" | "modules" | "protocols" | "audit" | "diagnostics";

const PAGE_META: Record<Page, string> = {
  overview: "会话总览",
  conversation: "会话详情与接管",
  modules: "模块与阈值配置",
  protocols: "协议指令与自测",
  audit: "监督与审计日志",
  diagnostics: "DOM 诊断与沙箱维护",
};

export function App() {
  const { snapshot, connected, error, reload } = useDaemonStream();
  const [page, setPage] = useState<Page>("overview");
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("gwk-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("gwk-theme", theme);
  }, [theme]);

  const openConv = (id: string) => {
    setSelectedConvId(id);
    setPage("conversation");
  };

  const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
    { id: "overview", label: "会话总览", icon: <LayoutDashboard size={18} /> },
    { id: "modules", label: "模块配置", icon: <SlidersHorizontal size={18} /> },
    { id: "protocols", label: "协议指令", icon: <FileCode2 size={18} /> },
    { id: "audit", label: "审计日志", icon: <ScrollText size={18} /> },
    { id: "diagnostics", label: "DOM 诊断", icon: <Stethoscope size={18} /> },
  ];

  const selectedConv = snapshot?.conversations.find((c) => c.id === selectedConvId) || snapshot?.conversations[0] || null;
  const activeNav = page === "conversation" ? "overview" : page;

  return (
    <div className="app-shell">
      <aside className="nav-rail">
        <div className="brand">
          <div className="brand-mark">G</div>
          <div>
            <div className="brand-title">gwk</div>
            <div className="brand-sub">Gemini Work Keeper</div>
          </div>
        </div>
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${activeNav === item.id ? "active" : ""}`}
            onClick={() => setPage(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
        <div className="nav-footer">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Activity size={14} />
            <span>SSE: {connected ? "实时已连接" : "重连中…"}</span>
          </div>
          <div>版本 v{snapshot?.version ?? "0.1.0"}</div>
          <div>单机回环监听 · 零遥测</div>
        </div>
      </aside>

      <div className="main-area">
        <header className="top-bar">
          <div className="top-title">{PAGE_META[page]}</div>
          <div className="top-pills">
            <span className={`chip ${snapshot?.cdpConnected ? "chip-success" : "chip-error"}`}>
              <span className="dot" />
              CDP {snapshot?.cdpConnected ? `:${snapshot.cdpPort}` : "未连接"}
            </span>
            <span className="chip chip-primary">
              标签槽位 {snapshot?.openTabs ?? 0} / {snapshot?.maxOpenTabs ?? 5}
            </span>
            {snapshot?.totalMemoryMb !== null && snapshot?.totalMemoryMb !== undefined && (
              <span className="chip">JS Heap {snapshot.totalMemoryMb} MB</span>
            )}
            <button
              className="btn btn-icon"
              title="切换浅色/深色主题"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            >
              {theme === "light" ? <Moon size={16} /> : <Sun size={16} />}
            </button>
          </div>
        </header>

        <main className="content">
          {error && !snapshot && (
            <div className="card" style={{ borderColor: "var(--md-error)" }}>
              <strong>无法连接 gwk 守护进程</strong>：{error}
            </div>
          )}

          {page === "overview" && snapshot && (
            <OverviewView snapshot={snapshot} onInspect={openConv} onReload={reload} />
          )}

          {page === "conversation" && snapshot && (
            <ConversationView
              snapshot={snapshot}
              conv={selectedConv}
              onBack={() => setPage("overview")}
              onReload={reload}
            />
          )}

          {page === "modules" && snapshot && (
            <ModulesView snapshot={snapshot} onReload={reload} />
          )}

          {page === "protocols" && <ProtocolsView />}

          {page === "audit" && snapshot && <AuditView initialItems={snapshot.recentAudit} />}

          {page === "diagnostics" && snapshot && <DiagnosticsView snapshot={snapshot} />}
        </main>
      </div>
    </div>
  );
}
