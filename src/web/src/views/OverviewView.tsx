import React from "react";
import { Pause, Play, RefreshCw, ShieldCheck, Star, ExternalLink, AlertTriangle, Cpu } from "lucide-react";
import { apiRequest } from "../api";
import type { ConversationRuntime, DaemonSnapshot } from "../../../shared/types";

function statusMeta(s: ConversationRuntime["status"]): { label: string; cls: string } {
  switch (s) {
    case "busy": return { label: "运行中", cls: "chip-primary" };
    case "waiting_allow": return { label: "等待批准", cls: "chip-warning" };
    case "uncertain": return { label: "发送待确认", cls: "chip-error" };
    case "login_lost": return { label: "需重新登录", cls: "chip-error" };
    case "view_blocked": return { label: "视图受阻", cls: "chip-warning" };
    case "reloading": return { label: "重载中", cls: "chip-warning" };
    case "paused": return { label: "已暂停", cls: "" };
    case "closed": return { label: "未打开", cls: "" };
    default: return { label: "空闲就绪", cls: "chip-success" };
  }
}

function modeLabel(mode: ConversationRuntime["mode"]): string {
  return mode === "task" ? "任务" : mode === "chat" ? "对话" : "未知";
}

export function OverviewView({
  snapshot,
  onInspect,
  onReload,
}: {
  snapshot: DaemonSnapshot;
  onInspect: (id: string) => void;
  onReload: () => void;
}) {
  const openConvs = snapshot.conversations.filter((c) => c.open);
  const closedConvs = snapshot.conversations.filter((c) => !c.open);
  const totalAllows = openConvs.reduce((sum, c) => sum + c.approvedCount, 0);
  const totalReloadsHr = snapshot.conversations.reduce((sum, c) => sum + c.reloadsLastHour, 0);
  const uncertainCount = snapshot.conversations.filter((c) => c.status === "uncertain" || c.status === "login_lost").length;
  const enabledCount = Object.values(snapshot.config.modules).filter(Boolean).length;
  const supervisedOn = snapshot.config.modules["supervision.llmClassifier"] || snapshot.config.modules["supervision.manager"];
  const budgetPct = Math.min(100, Math.round((snapshot.openTabs / Math.max(1, snapshot.maxOpenTabs)) * 100));

  const patchConv = async (id: string, body: Record<string, unknown>) => {
    await apiRequest(`/api/conversations/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    onReload();
  };

  return (
    <>
      <div className="kpi-grid">
        <div className="card-tonal">
          <div className="kpi-label"><Cpu size={14} /> 活跃标签槽位</div>
          <div className="kpi-value">{snapshot.openTabs} <span style={{ fontSize: 16, fontWeight: 400, color: "var(--md-on-surface-variant)" }}>/ {snapshot.maxOpenTabs}</span></div>
          <div className="progress-track"><div className="progress-fill" style={{ width: `${budgetPct}%` }} /></div>
        </div>
        <div className="card-tonal">
          <div className="kpi-label"><ShieldCheck size={14} /> 累计自动批准</div>
          <div className="kpi-value">{totalAllows}</div>
          <div className="kpi-sub">仅当前打开标签计数</div>
        </div>
        <div className="card-tonal">
          <div className="kpi-label"><RefreshCw size={14} /> 近 1 小时自愈重载</div>
          <div className="kpi-value">{totalReloadsHr}</div>
          <div className="kpi-sub">含死流 / 空壳 / 卡死</div>
        </div>
        <div className="card-tonal">
          <div className="kpi-label"><AlertTriangle size={14} /> 运行模式与异常</div>
          <div className="kpi-value" style={{ fontSize: 20, marginTop: 10 }}>
            {supervisedOn ? "有监督 + 确定性" : "纯无监督（零 LLM）"}
          </div>
          <div className="kpi-sub">已启用 {enabledCount} 个模块 · 待关注 {uncertainCount}</div>
        </div>
      </div>

      <section style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>已打开会话（{openConvs.length}）</h2>
          <button className="btn" onClick={onReload}><RefreshCw size={14} /> 刷新</button>
        </div>

        {openConvs.length === 0 ? (
          <div className="card" style={{ color: "var(--md-on-surface-variant)" }}>
            当前没有匹配的 Gemini Work 标签页。确认浏览器已登录并打开 <span className="mono">gemini.google.com/app</span>，新会话会被自动发现接管。
          </div>
        ) : (
          <div className="conv-grid">
            {openConvs.map((c) => {
              const sm = statusMeta(c.status);
              return (
                <article key={c.id} className="conv-card">
                  <div className="conv-head">
                    <div style={{ minWidth: 0 }}>
                      <h3 className="conv-title" title={c.title}>{c.title}</h3>
                      <div className="conv-id mono">{c.id}</div>
                    </div>
                    <span className={`chip ${sm.cls}`}>
                      <span className="dot" />
                      {sm.label}
                    </span>
                  </div>

                  <div className="conv-metrics">
                    <span className={`chip ${c.mode === "task" ? "chip-primary" : c.mode === "chat" ? "chip-purple" : ""}`}>
                      {modeLabel(c.mode)}{c.modeOverride ? " · 手动" : ""}
                    </span>
                    {c.pinned && <span className="chip">置顶</span>}
                    {c.pinWatch && <span className="chip chip-warning"><Star size={12} /> 常驻监控</span>}
                    {c.pendingAllows > 0 && <span className="chip chip-warning">待批 {c.pendingAllows}</span>}
                    {c.lastClassification && <span className="chip chip-purple">{c.lastClassification}</span>}
                    <span className="chip">流 {c.openStreams}</span>
                    <span className="chip">批准 {c.approvedCount}</span>
                    <span className="chip">重载/h {c.reloadsLastHour}</span>
                    {c.memoryMb !== null && <span className="chip">{c.memoryMb} MB</span>}
                  </div>

                  {c.turnNotice && (
                    <div className="chip chip-error" style={{ whiteSpace: "normal", borderRadius: 12, padding: "8px 10px" }}>
                      {c.turnNotice}
                    </div>
                  )}

                  {c.lastResponsePreview && (
                    <div className="conv-preview">{c.lastResponsePreview}</div>
                  )}

                  <div className="conv-actions">
                    <button className="btn btn-tonal" onClick={() => onInspect(c.id)}>详情 / 覆盖</button>
                    <button className="btn" onClick={() => void patchConv(c.id, { paused: !c.paused })}>
                      {c.paused ? <><Play size={13} /> 恢复</> : <><Pause size={13} /> 暂停</>}
                    </button>
                    <button className="btn" title="常驻监控（不参与空闲回收）" onClick={() => void patchConv(c.id, { pinWatch: !c.pinWatch })}>
                      <Star size={13} fill={c.pinWatch ? "currentColor" : "none"} />
                    </button>
                    <button className="btn" title="刷新该标签页" onClick={() => void apiRequest(`/api/conversations/${c.id}/reload`, { method: "POST" }).then(onReload)}>
                      <RefreshCw size={13} />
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
          <h2 style={{ margin: "0 0 12px", fontSize: 16, fontWeight: 600 }}>已发现但未打开（{closedConvs.length}）</h2>
          <table className="table">
            <thead>
              <tr>
                <th>会话</th>
                <th>属性</th>
                <th>模式</th>
                <th>上次看到</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {closedConvs.slice(0, 30).map((c) => (
                <tr key={c.id}>
                  <td>
                    <div style={{ fontWeight: 500 }}>{c.title}</div>
                    <div className="conv-id mono">{c.id}</div>
                  </td>
                  <td>
                    <div style={{ display: "flex", gap: 6 }}>
                      {c.pinned && <span className="chip">置顶</span>}
                      {c.pinWatch && <span className="chip chip-warning">常驻监控</span>}
                    </div>
                  </td>
                  <td><span className="chip">{modeLabel(c.mode)}</span></td>
                  <td style={{ color: "var(--md-on-surface-variant)" }}>{new Date(c.updatedAt).toLocaleString()}</td>
                  <td>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="btn" onClick={() => void apiRequest(`/api/conversations/${c.id}/open`, { method: "POST" }).then(onReload)}>
                        <ExternalLink size={13} /> 打开接管
                      </button>
                      <button className="btn" onClick={() => void patchConv(c.id, { pinWatch: !c.pinWatch })}>
                        <Star size={13} fill={c.pinWatch ? "currentColor" : "none"} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
