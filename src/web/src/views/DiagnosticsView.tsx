import React, { useState } from "react";
import { HardDrive, RefreshCw } from "lucide-react";
import { apiRequest } from "../api";
import type { DaemonSnapshot, DiagnosticsSnapshot } from "../../../shared/types";

export function DiagnosticsView({ snapshot }: { snapshot: DaemonSnapshot }) {
  const [items, setItems] = useState<DiagnosticsSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [cleanupOut, setCleanupOut] = useState<string>("");

  const probe = async (probeMenu = false) => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: DiagnosticsSnapshot[] }>(`/api/diagnostics${probeMenu ? "?probeMenu=1" : ""}`);
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  };

  const runCleanup = async (dry: boolean) => {
    const res = await apiRequest<Record<string, unknown>>("/api/disk-cleanup", {
      method: "POST",
      body: JSON.stringify({ dry }),
    });
    setCleanupOut(JSON.stringify(res, null, 2));
  };

  return (
    <>
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16 }}>实时 DOM 选择器探针</h2>
            <div className="kpi-sub">Google 改版或出现「对话/任务」界面异常时，直接采集真实页面信号核对。</div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-tonal" disabled={loading || !snapshot.cdpConnected} onClick={() => void probe(true)}>
              探测模型菜单（分辨任务/对话）
            </button>
            <button className="btn btn-primary" disabled={loading || !snapshot.cdpConnected} onClick={() => void probe(false)}>
              <RefreshCw size={14} /> {loading ? "采集中…" : "采集当前打开标签"}
            </button>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="code-box" style={{ color: "var(--md-on-surface-variant)" }}>
            点击「采集当前打开标签」读取各标签的 layout variant、模式信号、身份校验、侧边栏策略及流请求数。
          </div>
        ) : (
          items.map((d) => (
            <div key={d.tabId} className="card-tonal" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <strong className="mono">{d.convId || d.tabId.slice(0, 8)}</strong>
                <span className="chip chip-primary">{d.variant}</span>
                <span className="chip">mode: {d.mode}</span>
                <span className="chip">stream: {d.openStreams}</span>
                <span className={`chip ${d.identity.ok ? "chip-success" : "chip-error"}`}>
                  identity: {d.identity.reason}
                </span>
                <span className="chip">sidebar: {d.sidebarStrategy} (置顶 {d.pinnedCount} / 最近 {d.recentCount})</span>
              </div>
              <pre className="code-box mono">{JSON.stringify({ modeSignals: d.modeSignals, turnNotice: d.turnNotice, sampleItems: d.sampleItems }, null, 2)}</pre>
            </div>
          ))
        )}
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 16, display: "flex", alignItems: "center", gap: 8 }}>
              <HardDrive size={16} /> 沙箱远程代码执行数据清理
            </h2>
            <div className="kpi-sub">仅定位「删除远程代码执行数据」这一行，跳过网络开关和取消按钮；建议先执行 Dry-run。</div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-tonal" onClick={() => void runCleanup(true)}>Dry-run 定位</button>
            <button className="btn" onClick={() => void runCleanup(false)}>执行清理</button>
          </div>
        </div>
        {cleanupOut && <pre className="code-box mono">{cleanupOut}</pre>}
      </section>
    </>
  );
}
