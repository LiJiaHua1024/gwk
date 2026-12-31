import React, { useRef, useState } from "react";
import { HardDrive, RefreshCw } from "lucide-react";
import { apiRequest, type NotifyFn } from "../api";
import type { DaemonSnapshot, DiagnosticsSnapshot } from "../../../shared/types";

export function DiagnosticsView({ snapshot, notify }: { snapshot: DaemonSnapshot; notify: NotifyFn }) {
  const [items, setItems] = useState<DiagnosticsSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [confirmClean, setConfirmClean] = useState(false);
  const confirmTimer = useRef<number | null>(null);
  const [cleanupOut, setCleanupOut] = useState<string>("");

  const probe = async (probeMenu = false) => {
    setLoading(true);
    try {
      const res = await apiRequest<{ items: DiagnosticsSnapshot[] }>(`/api/diagnostics${probeMenu ? "?probeMenu=1" : ""}`);
      setItems(res.items);
      notify(`已采集 ${res.items.length} 个标签页`);
    } catch (e) {
      notify(`采集失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setLoading(false);
    }
  };

  const runCleanup = async (dry: boolean) => {
    if (!dry && !confirmClean) {
      setConfirmClean(true);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmClean(false), 4500);
      return;
    }
    setConfirmClean(false);
    setCleaning(true);
    try {
      const res = await apiRequest<Record<string, unknown>>("/api/disk-cleanup", {
        method: "POST",
        body: JSON.stringify({ dry }),
      });
      setCleanupOut(JSON.stringify(res, null, 2));
      notify(dry ? "Dry-run 完成" : res.ok ? "沙箱清理完成" : "清理未完全成功", res.ok || dry ? "ok" : "error");
    } catch (e) {
      notify(`操作失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setCleaning(false);
    }
  };

  return (
    <>
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>DOM 探针</h2>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-tonal" disabled={loading || !snapshot.cdpConnected} onClick={() => void probe(true)}>
              探测模式菜单
            </button>
            <button className="btn btn-primary" disabled={loading || !snapshot.cdpConnected} onClick={() => void probe(false)}>
              <RefreshCw size={14} /> {loading ? "采集中" : "采集"}
            </button>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="empty-line">暂无数据</div>
        ) : (
          items.map((d) => (
            <div key={d.tabId} className="card-tonal" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="conv-tags">
                <strong className="mono" style={{ marginRight: 4 }}>{d.convId || d.tabId.slice(0, 8)}</strong>
                <span className="tag tag-task">{d.variant}</span>
                <span className="tag">mode {d.mode}</span>
                <span className="tag">stream {d.openStreams}</span>
                <span className={`tag ${d.identity.ok ? "tag-ok" : "tag-error"}`}>
                  {d.identity.reason}
                </span>
                <span className="tag">{d.sidebarStrategy} ({d.pinnedCount}/{d.recentCount})</span>
              </div>
              <pre className="code-box mono">{JSON.stringify({ modeSignals: d.modeSignals, turnNotice: d.turnNotice, sampleItems: d.sampleItems }, null, 2)}</pre>
            </div>
          ))
        )}
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 16, display: "flex", alignItems: "center", gap: 8 }}>
            <HardDrive size={16} /> 沙箱清理
          </h2>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn btn-tonal" disabled={cleaning} onClick={() => void runCleanup(true)}>Dry-run</button>
            <button className={`btn ${confirmClean ? "btn-danger" : ""}`} disabled={cleaning} onClick={() => void runCleanup(false)}>
              {cleaning ? "执行中" : confirmClean ? "确认清理" : "清理"}
            </button>
          </div>
        </div>
        {cleanupOut && <pre className="code-box mono">{cleanupOut}</pre>}
      </section>
    </>
  );
}
