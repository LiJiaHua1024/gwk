import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  FileCode2,
  Globe,
  LayoutDashboard,
  Moon,
  RefreshCw,
  ScrollText,
  SlidersHorizontal,
  Stethoscope,
  Sun,
} from "lucide-react";
import { apiRequest, useDaemonStream, type NotifyKind } from "./api";
import type { UpdateStatus } from "../../shared/types";
import { OverviewView } from "./views/OverviewView";
import { ConversationView } from "./views/ConversationView";
import { ModulesView } from "./views/ModulesView";
import { ProtocolsView } from "./views/ProtocolsView";
import { AuditView } from "./views/AuditView";
import { BrowserView } from "./views/BrowserView";
import { DiagnosticsView } from "./views/DiagnosticsView";

type Page = "overview" | "conversation" | "modules" | "protocols" | "audit" | "browser" | "diagnostics";

const PAGE_META: Record<Page, string> = {
  overview: "会话总览",
  conversation: "会话详情",
  modules: "模块配置",
  protocols: "协议指令",
  audit: "审计日志",
  browser: "浏览器",
  diagnostics: "诊断",
};

function parseHash(): { page: Page; convId: string | null } {
  const h = window.location.hash.replace(/^#/, "");
  if (h.startsWith("conv/")) {
    const id = decodeURIComponent(h.slice(5)).trim();
    if (id) return { page: "conversation", convId: id };
  }
  if (h === "modules" || h === "protocols" || h === "audit" || h === "browser" || h === "diagnostics") {
    return { page: h, convId: null };
  }
  return { page: "overview", convId: null };
}

export function App() {
  const { snapshot, connected, error, reload, patchSnapshot, beginOptimistic } = useDaemonStream();
  const initial = parseHash();
  const [page, setPage] = useState<Page>(initial.page);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(initial.convId);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [toast, setToast] = useState<{ text: string; kind: NotifyKind } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("gwk-theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("gwk-theme", theme);
  }, [theme]);

  useEffect(() => {
    const onHash = () => {
      const next = parseHash();
      setPage(next.page);
      setSelectedConvId(next.convId);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const notify = useCallback((text: string, kind: NotifyKind = "ok") => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "error" ? 4000 : 2400);
  }, []);

  const navigate = (nextPage: Page, convId: string | null = null) => {
    setPage(nextPage);
    setSelectedConvId(convId);
    window.location.hash = nextPage === "conversation" && convId ? `conv/${encodeURIComponent(convId)}` : nextPage;
  };

  const navItems: { id: Page; label: string; icon: React.ReactNode }[] = [
    { id: "overview", label: "会话总览", icon: <LayoutDashboard size={18} /> },
    { id: "modules", label: "模块配置", icon: <SlidersHorizontal size={18} /> },
    { id: "protocols", label: "协议指令", icon: <FileCode2 size={18} /> },
    { id: "audit", label: "审计日志", icon: <ScrollText size={18} /> },
    { id: "browser", label: "浏览器", icon: <Globe size={18} /> },
    { id: "diagnostics", label: "DOM 诊断", icon: <Stethoscope size={18} /> },
  ];

  const selectedConv = snapshot?.conversations.find((c) => c.id === selectedConvId) || snapshot?.conversations[0] || null;
  const activeNav = page === "conversation" ? "overview" : page;
  const update = snapshot?.update;
  const isCheckingUpdate = checkingUpdate || update?.checking === true;

  const handleCheckUpdate = async () => {
    if (isCheckingUpdate) return;
    setCheckingUpdate(true);
    try {
      const res = await apiRequest<UpdateStatus>("/api/update/check", { method: "POST" });
      if (res.error) {
        notify(`检查更新失败：${res.error}`, "error");
      } else if (res.hasUpdate && res.latestVersion) {
        notify(`发现新版本 v${res.latestVersion}`);
      } else {
        notify("当前已是最新版本");
      }
    } catch (e) {
      notify(`检查更新失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setCheckingUpdate(false);
    }
  };

  return (
    <div className="app-shell">
      <aside className="nav-rail">
        <div className="brand">
          <img src="/favicon.svg" alt="gwk" width={36} height={36} style={{ borderRadius: 10, display: "block", flexShrink: 0 }} />
          <div>
            <div className="brand-title">gwk</div>
          </div>
        </div>
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${activeNav === item.id ? "active" : ""}`}
            onClick={() => navigate(item.id)}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
        <div className="nav-footer">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Activity size={14} />
            <span>{connected ? "已连接" : "重连中"}</span>
          </div>
          <div className="nav-version-row">
            <span className="tabular">v{snapshot?.version ?? "0.1.0"}</span>
            <button
              type="button"
              className="nav-check-btn"
              title={update?.checkedAt ? `检查更新（上次 ${new Date(update.checkedAt).toLocaleString()}）` : "检查更新"}
              aria-label="检查更新"
              disabled={isCheckingUpdate}
              onClick={() => void handleCheckUpdate()}
            >
              <RefreshCw size={13} className={isCheckingUpdate ? "spin" : ""} />
            </button>
          </div>
          {update?.hasUpdate && update.latestVersion && (
            <a
              className="nav-update-hint"
              href={update.releaseUrl || "https://github.com/LiJiaHua1024/gwk"}
              target="_blank"
              rel="noreferrer"
            >
              <span className="dot" style={{ width: 6, height: 6 }} />
              <span>可更新 v{update.latestVersion}</span>
            </a>
          )}
        </div>
      </aside>

      <div className="main-area">
        <header className="top-bar">
          <div className="top-title">{PAGE_META[page]}</div>
          <div className="top-pills">
            {toast && (
              <div className={`snackbar ${toast.kind === "error" ? "error" : ""}`} role="status" aria-live="polite">
                {toast.kind === "error" ? <AlertCircle size={15} /> : <CheckCircle2 size={15} />}
                <span>{toast.text}</span>
              </div>
            )}
            {!snapshot?.cdpConnected && (
              <span className="chip chip-error">CDP 离线</span>
            )}
            {snapshot?.cdpConnected && (
              <span style={{ fontSize: 12.5, color: "var(--md-on-surface-variant)", fontVariantNumeric: "tabular-nums" }}>
                CDP {snapshot.cdpPort}
              </span>
            )}
            {snapshot?.totalMemoryMb !== null && snapshot?.totalMemoryMb !== undefined && (
              <span style={{ fontSize: 12.5, color: "var(--md-on-surface-variant)", fontVariantNumeric: "tabular-nums" }}>
                {snapshot.totalMemoryMb} MB
              </span>
            )}
            <button
              className="btn btn-icon"
              title="切换主题"
              aria-label="切换主题"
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
            <OverviewView snapshot={snapshot} onInspect={(id) => navigate("conversation", id)} onReload={reload} beginOptimistic={beginOptimistic} notify={notify} />
          )}

          {page === "conversation" && snapshot && (
            <ConversationView
              snapshot={snapshot}
              conv={selectedConv}
              onBack={() => navigate("overview")}
              onReload={reload}
              beginOptimistic={beginOptimistic}
              notify={notify}
            />
          )}

          {page === "modules" && snapshot && (
            <ModulesView snapshot={snapshot} patchSnapshot={patchSnapshot} beginOptimistic={beginOptimistic} notify={notify} />
          )}

          {page === "protocols" && (
            <ProtocolsView
              configVersion={JSON.stringify(snapshot?.config.modules || {}) + JSON.stringify(snapshot?.config.supervision || {}) + (snapshot?.config.driveBusFolder || "")}
              notify={notify}
            />
          )}

          {page === "audit" && snapshot && <AuditView initialItems={snapshot.recentAudit} notify={notify} />}

          {page === "browser" && snapshot && (
            <BrowserView snapshot={snapshot} patchSnapshot={patchSnapshot} notify={notify} />
          )}

          {page === "diagnostics" && snapshot && <DiagnosticsView snapshot={snapshot} notify={notify} />}
        </main>
      </div>
    </div>
  );
}
