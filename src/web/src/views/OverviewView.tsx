import React, { useState } from "react";
import { Pause, Pin, Play, RefreshCw, Star, ExternalLink, X } from "lucide-react";
import { apiRequest, type NotifyFn, type OptimisticHandle, type SnapshotUpdater } from "../api";
import type { ConversationRuntime, DaemonSnapshot } from "../../../shared/types";

function statusMeta(s: ConversationRuntime["status"]): { label: string; cls: string } {
  switch (s) {
    case "busy": return { label: "运行中", cls: "tag-task" };
    case "waiting_allow": return { label: "待批准", cls: "tag-pin" };
    case "uncertain": return { label: "待确认", cls: "tag-error" };
    case "login_lost": return { label: "需登录", cls: "tag-error" };
    case "view_blocked": return { label: "视图受阻", cls: "tag-pin" };
    case "reloading": return { label: "重载中", cls: "tag-pin" };
    case "paused": return { label: "已暂停", cls: "" };
    case "closed": return { label: "未打开", cls: "" };
    default: return { label: "空闲", cls: "tag-ok" };
  }
}

function modeClass(mode: ConversationRuntime["mode"]): string {
  return mode === "task" ? "tag-task" : mode === "chat" ? "tag-chat" : "";
}

function modeLabel(mode: ConversationRuntime["mode"]): string {
  return mode === "task" ? "任务" : mode === "chat" ? "对话" : "未知";
}

function shortTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function OverviewView({
  snapshot,
  onInspect,
  onReload,
  beginOptimistic,
  notify,
}: {
  snapshot: DaemonSnapshot;
  onInspect: (id: string) => void;
  onReload: () => void;
  beginOptimistic: (key: string, updater: SnapshotUpdater) => OptimisticHandle;
  notify: NotifyFn;
}) {
  const [showAllClosed, setShowAllClosed] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const openConvs = snapshot.conversations.filter((c) => c.open);
  const closedConvs = snapshot.conversations.filter((c) => !c.open);
  const visibleClosed = showAllClosed ? closedConvs : closedConvs.slice(0, 10);
  const totalAllows = openConvs.reduce((sum, c) => sum + c.approvedCount, 0);
  const totalReloadsHr = snapshot.conversations.reduce((sum, c) => sum + c.reloadsLastHour, 0);
  const uncertainCount = snapshot.conversations.filter((c) => c.status === "uncertain" || c.status === "login_lost").length;
  const supervisedOn = snapshot.config.modules["supervision.llmClassifier"] || snapshot.config.modules["supervision.manager"];
  const budgetPct = Math.min(100, Math.round((snapshot.openTabs / Math.max(1, snapshot.maxOpenTabs)) * 100));
  const overCap = snapshot.openTabs > snapshot.maxOpenTabs;

  const run = async (key: string, fn: () => Promise<unknown>, okMsg: string) => {
    setBusyKey(key);
    try {
      await fn();
      notify(okMsg);
      onReload();
    } catch (e) {
      notify(String((e as Error)?.message || e), "error");
    } finally {
      setBusyKey(null);
    }
  };

  const patchConvOptimistic = async (
    id: string,
    field: string,
    body: Record<string, unknown>,
    updater: (c: ConversationRuntime) => ConversationRuntime,
    okMsg: string,
  ) => {
    const handle = beginOptimistic(`conv:${id}:${field}`, (s) => ({
      ...s,
      conversations: s.conversations.map((c) => (c.id === id ? updater(c) : c)),
    }));
    try {
      await apiRequest(`/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify(body) });
      handle.commit();
      notify(okMsg);
    } catch (e) {
      handle.rollback();
      notify(String((e as Error)?.message || e), "error");
    }
  };

  return (
    <>
      <div className="kpi-grid">
        <div className="card-tonal">
          <div className="kpi-label">标签页</div>
          <div className="kpi-value" style={overCap ? { color: "var(--md-warning)" } : undefined}>
            {overCap ? (
              snapshot.openTabs
            ) : (
              <>
                {snapshot.openTabs} <span style={{ fontSize: 16, fontWeight: 400, color: "var(--md-on-surface-variant)" }}>/ {snapshot.maxOpenTabs}</span>
              </>
            )}
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${budgetPct}%`, background: overCap ? "var(--md-warning)" : undefined }} />
          </div>
          {overCap && (
            <div className="kpi-sub" style={{ color: "var(--md-warning)" }}>
              超出上限 {snapshot.maxOpenTabs}（+{snapshot.openTabs - snapshot.maxOpenTabs}）
            </div>
          )}
        </div>
        <div className="card-tonal">
          <div className="kpi-label">自动批准</div>
          <div className="kpi-value">{totalAllows}</div>
        </div>
        <div className="card-tonal">
          <div className="kpi-label">1h 重载</div>
          <div className="kpi-value">{totalReloadsHr}</div>
        </div>
        <div className="card-tonal">
          <div className="kpi-label">监督状态</div>
          <div className="kpi-value" style={{ fontSize: 20, marginTop: 10 }}>
            {supervisedOn ? "有监督" : "无监督"}
          </div>
          {uncertainCount > 0 && (
            <div className="kpi-sub" style={{ color: "var(--md-error)" }}>{uncertainCount} 项异常</div>
          )}
        </div>
      </div>

      <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>已打开（{openConvs.length}）</h2>
          <button className="btn" onClick={() => { onReload(); notify("已刷新状态"); }}><RefreshCw size={14} /> 刷新</button>
        </div>

        {openConvs.length === 0 ? (
          <div className="card empty-line">
            暂无已打开会话
          </div>
        ) : (
          <div className="conv-grid">
            {openConvs.map((c) => {
              const sm = statusMeta(c.status);
              return (
                <article key={c.id} className="conv-card" onClick={() => onInspect(c.id)}>
                  <div className="conv-head">
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <h3 className="conv-title" title={c.title}>{c.title}</h3>
                      <div className="conv-id mono">{c.id}</div>
                    </div>
                    <span className={`tag ${sm.cls}`} title={c.status === "view_blocked" && c.viewBlockedReason ? `原因：${c.viewBlockedReason}` : undefined}>
                      {sm.label}
                    </span>
                  </div>

                  <div className="conv-tags">
                    <span className={`tag ${modeClass(c.mode)}`}>
                      {modeLabel(c.mode)}{c.modeOverride ? " 手动" : ""}
                    </span>
                    {c.pinned && <span className="tag tag-pin"><Pin size={11} /> 置顶</span>}
                    {c.pinWatch && <span className="tag tag-pin"><Star size={11} fill="currentColor" /> 常驻</span>}
                    {c.pendingAllows > 0 && <span className="tag tag-pin">待批 {c.pendingAllows}</span>}
                    {c.lastClassification && <span className="tag tag-chat">{c.lastClassification}</span>}
                  </div>

                  {c.turnNotice && (
                    <div className="tag tag-error" style={{ whiteSpace: "normal", padding: "6px 10px" }}>
                      {c.turnNotice}
                    </div>
                  )}

                  {c.lastResponsePreview && (
                    <div className="conv-preview-wrap">{c.lastResponsePreview}</div>
                  )}

                  <div className="conv-stat-grid">
                    <div className="conv-stat">
                      <span className="conv-stat-label">流</span>
                      <span className="conv-stat-value" style={c.openStreams > 0 ? { color: "var(--md-primary)" } : undefined}>{c.openStreams}</span>
                    </div>
                    <div className="conv-stat">
                      <span className="conv-stat-label">批准</span>
                      <span className="conv-stat-value">{c.approvedCount}</span>
                    </div>
                    <div className="conv-stat">
                      <span className="conv-stat-label">重载</span>
                      <span className="conv-stat-value" style={c.reloadsLastHour > 0 ? { color: "var(--md-warning)" } : undefined}>{c.reloadsLastHour}</span>
                    </div>
                    <div className="conv-stat">
                      <span className="conv-stat-label">内存</span>
                      <span className="conv-stat-value">{c.memoryMb !== null ? `${c.memoryMb} MB` : "-"}</span>
                    </div>
                  </div>

                  <div className="conv-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="btn"
                      onClick={() => {
                        const nextPaused = !c.paused;
                        void patchConvOptimistic(
                          c.id,
                          "paused",
                          { paused: nextPaused },
                          (item) => ({ ...item, paused: nextPaused, status: nextPaused ? "paused" : (item.busy ? "busy" : item.pendingAllows > 0 ? "waiting_allow" : "ok") }),
                          nextPaused ? "已暂停接管" : "已恢复接管",
                        );
                      }}
                    >
                      {c.paused ? <><Play size={13} /> 恢复</> : <><Pause size={13} /> 暂停</>}
                    </button>
                    <button
                      className="btn btn-icon"
                      title={c.pinWatch ? "取消常驻" : "设为常驻"}
                      onClick={() => {
                        const nextPin = !c.pinWatch;
                        void patchConvOptimistic(
                          c.id,
                          "pinWatch",
                          { pinWatch: nextPin },
                          (item) => ({ ...item, pinWatch: nextPin }),
                          nextPin ? "已设为常驻监控" : "已取消常驻监控",
                        );
                      }}
                    >
                      <Star size={14} fill={c.pinWatch ? "currentColor" : "none"} />
                    </button>
                    <button
                      className="btn btn-icon"
                      title="刷新标签页"
                      disabled={busyKey === `reload:${c.id}`}
                      onClick={() => void run(
                        `reload:${c.id}`,
                        () => apiRequest(`/api/conversations/${c.id}/reload`, { method: "POST" }),
                        "已触发标签页重载",
                      )}
                    >
                      <RefreshCw size={14} />
                    </button>
                    <button
                      className="btn btn-icon"
                      title="关闭标签（保留云端历史）"
                      aria-label="关闭标签"
                      onClick={() => {
                        const handle = beginOptimistic(`conv:${c.id}:open`, (s) => ({
                          ...s,
                          conversations: s.conversations.map((item) => (item.id === c.id ? { ...item, open: false, status: item.paused ? "paused" : "closed" } : item)),
                        }));
                        void apiRequest(`/api/conversations/${c.id}/close-tab`, { method: "POST" })
                          .then(() => { handle.commit(); notify("已关闭标签页"); })
                          .catch((e) => { handle.rollback(); notify(String((e as Error)?.message || e), "error"); });
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {closedConvs.length > 0 && (
        <section className="card">
          <h2 style={{ margin: "0 0 10px", fontSize: 16, fontWeight: 600 }}>未打开（{closedConvs.length}）</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>会话</th>
                  <th>模式</th>
                  <th>时间</th>
                  <th style={{ width: 120 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleClosed.map((c) => (
                  <tr key={c.id}>
                    <td className="title-cell" title={c.title}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 500 }}>{c.title}</span>
                        {c.pinned && <span className="tag tag-pin"><Pin size={11} /> 置顶</span>}
                        {c.pinWatch && <span className="tag tag-pin"><Star size={11} fill="currentColor" /> 常驻</span>}
                      </div>
                    </td>
                    <td className="nowrap-cell"><span className={`tag ${modeClass(c.mode)}`}>{modeLabel(c.mode)}</span></td>
                    <td className="nowrap-cell" style={{ color: "var(--md-on-surface-variant)", fontVariantNumeric: "tabular-nums" }} title={new Date(c.updatedAt).toLocaleString()}>
                      {shortTime(c.updatedAt)}
                    </td>
                    <td className="actions-cell">
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <button
                          className="btn"
                          title="在托管浏览器中打开并接管"
                          disabled={busyKey === `open:${c.id}`}
                          onClick={() => {
                            setBusyKey(`open:${c.id}`);
                            void apiRequest<{ ok: boolean; alreadyOpen?: boolean }>(`/api/conversations/${c.id}/open`, { method: "POST" })
                              .then((res) => {
                                notify(res.alreadyOpen ? "已接入已有标签页" : "已在托管浏览器中打开并接管");
                                onReload();
                              })
                              .catch((e) => notify(String((e as Error)?.message || e), "error"))
                              .finally(() => setBusyKey(null));
                          }}
                        >
                          <ExternalLink size={13} /> 打开
                        </button>
                        <button
                          className="btn btn-icon"
                          title={c.pinWatch ? "取消常驻" : "设为常驻"}
                          onClick={() => {
                            const nextPin = !c.pinWatch;
                            void patchConvOptimistic(
                              c.id,
                              "pinWatch",
                              { pinWatch: nextPin },
                              (item) => ({ ...item, pinWatch: nextPin }),
                              nextPin ? "已设为常驻监控" : "已取消常驻监控",
                            );
                          }}
                        >
                          <Star size={14} fill={c.pinWatch ? "currentColor" : "none"} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {closedConvs.length > 10 && (
            <div style={{ marginTop: 12, display: "flex", justifyContent: "center" }}>
              <button className="btn" onClick={() => setShowAllClosed((v) => !v)}>
                {showAllClosed ? "收起" : `显示更多（剩余 ${closedConvs.length - 10}）`}
              </button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
