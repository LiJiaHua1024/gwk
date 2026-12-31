import React, { useEffect, useState } from "react";
import { ArrowLeft, RefreshCw, Send, X } from "lucide-react";
import { apiRequest } from "../api";
import { MODULE_DEFINITIONS } from "../../../shared/modules";
import type { AuditEntry, ConversationMode, ConversationRuntime, DaemonSnapshot, ModuleId } from "../../../shared/types";

export function ConversationView({
  snapshot,
  conv,
  onBack,
  onReload,
}: {
  snapshot: DaemonSnapshot;
  conv: ConversationRuntime | null;
  onBack: () => void;
  onReload: () => void;
}) {
  const [msg, setMsg] = useState("");
  const [sendResult, setSendResult] = useState<string>("");
  const [shotTick, setShotTick] = useState(Date.now());
  const [goalInput, setGoalInput] = useState(conv?.goal?.condition || "");
  const [wakeInput, setWakeInput] = useState(conv?.goal?.wakeCommand || "");
  const [audit, setAudit] = useState<AuditEntry[]>([]);

  useEffect(() => {
    setGoalInput(conv?.goal?.condition || "");
    setWakeInput(conv?.goal?.wakeCommand || "");
    if (!conv) return;
    apiRequest<{ items: AuditEntry[] }>(`/api/audit?convId=${encodeURIComponent(conv.id)}&limit=40`)
      .then((d) => setAudit(d.items))
      .catch(() => {});
  }, [conv?.id, snapshot.recentAudit.length]);

  if (!conv) {
    return (
      <div className="card">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} /> 返回总览</button>
        <p style={{ color: "var(--md-on-surface-variant)" }}>未选中任何会话。</p>
      </div>
    );
  }

  const patchConv = async (body: Record<string, unknown>) => {
    await apiRequest(`/api/conversations/${conv.id}`, { method: "PATCH", body: JSON.stringify(body) });
    onReload();
  };

  const setOverride = async (id: ModuleId, value: boolean | null) => {
    await apiRequest(`/api/conversations/${conv.id}/modules/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ value }),
    });
    onReload();
  };

  const doSend = async () => {
    if (!msg.trim()) return;
    const out = await apiRequest<{ status: string; reason?: string }>(`/api/conversations/${conv.id}/send`, {
      method: "POST",
      body: JSON.stringify({ text: msg }),
    });
    setSendResult(`${out.status}${out.reason ? `: ${out.reason}` : ""}`);
    if (out.status === "sent") setMsg("");
    onReload();
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <button className="btn" onClick={onBack}><ArrowLeft size={14} /> 返回</button>
          <div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>{conv.title}</div>
            <div className="conv-id mono">{conv.id} · 模式判定依据：{conv.modeReason}</div>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn" onClick={() => void patchConv({ paused: !conv.paused })}>{conv.paused ? "恢复接管" : "暂停接管"}</button>
          {conv.open && (
            <>
              <button className="btn" onClick={() => void apiRequest(`/api/conversations/${conv.id}/reload`, { method: "POST" }).then(onReload)}>
                <RefreshCw size={14} /> 刷新标签页
              </button>
              <button className="btn" onClick={() => void apiRequest(`/api/conversations/${conv.id}/close-tab`, { method: "POST" }).then(onReload)}>
                <X size={14} /> 关闭标签页
              </button>
            </>
          )}
        </div>
      </div>

      <div className="split-2">
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>页面截图</h3>
            <button className="btn" onClick={() => setShotTick(Date.now())}><RefreshCw size={13} /> 重新截图</button>
          </div>
          {conv.open ? (
            <img
              src={`/api/conversations/${conv.id}/screenshot?fresh=1&t=${shotTick}`}
              alt="conversation screenshot"
              style={{ width: "100%", borderRadius: 14, border: "1px solid var(--md-outline-variant)", background: "var(--md-surface-container)" }}
            />
          ) : (
            <div className="code-box" style={{ color: "var(--md-on-surface-variant)" }}>该会话当前未打开浏览器标签页。</div>
          )}

          <div>
            <h3 style={{ margin: "6px 0 8px", fontSize: 15 }}>手动发送消息（经统一焦点租约）</h3>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input" placeholder="输入例如：继续" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void doSend()} />
              <button className="btn btn-primary" disabled={!conv.open || !msg.trim()} onClick={() => void doSend()}>
                <Send size={14} /> 发送
              </button>
            </div>
            {sendResult && <div className="kpi-sub mono">{sendResult}</div>}
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>模式覆盖（对话 vs 任务）</h3>
            <div className="segmented">
              {(["auto", "task", "chat"] as const).map((m) => {
                const active = (m === "auto" && !conv.modeOverride) || conv.modeOverride === m;
                return (
                  <button
                    key={m}
                    className={active ? "active" : ""}
                    onClick={() => void patchConv({ modeOverride: m === "auto" ? null : (m as ConversationMode) })}
                  >
                    {m === "auto" ? "自动识别" : m === "task" ? "强制任务" : "强制对话"}
                  </button>
                );
              })}
            </div>
            <div className="kpi-sub">网络抽风导致 Gemini 渲染错模式时，可在这里强制指定，避免误触发死流重载。</div>
          </div>

          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>可选完成条件（Goal · 仅监督模式使用）</h3>
            <input className="input" placeholder="留空表示不绑定具体目标（推荐）" value={goalInput} onChange={(e) => setGoalInput(e.target.value)} />
            <input className="input" placeholder="可选：达成时执行的唤醒命令（wake）" value={wakeInput} onChange={(e) => setWakeInput(e.target.value)} />
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-tonal" onClick={() => void patchConv({ goal: goalInput || null, wakeCommand: wakeInput || null })}>保存条件</button>
              {conv.goal && <button className="btn" onClick={() => { setGoalInput(""); setWakeInput(""); void patchConv({ goal: null }); }}>清除</button>}
            </div>
            {conv.goal?.doneAt && (
              <span className="chip chip-success">已完成：{conv.goal.doneReason}</span>
            )}
          </div>
        </div>
      </div>

      <section className="card">
        <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>单会话模块覆盖（默认继承全局）</h3>
        <div className="module-grid">
          {MODULE_DEFINITIONS.map((m) => {
            const ov = conv.overrides[m.id];
            const state = typeof ov === "boolean" ? (ov ? "on" : "off") : "default";
            return (
              <div key={m.id} className="module-row">
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500 }}>{m.title}</div>
                  <div className="conv-id mono">{m.id}</div>
                </div>
                <div className="segmented">
                  <button className={state === "default" ? "active" : ""} onClick={() => void setOverride(m.id, null)}>继承</button>
                  <button className={state === "on" ? "active" : ""} onClick={() => void setOverride(m.id, true)}>开</button>
                  <button className={state === "off" ? "active" : ""} onClick={() => void setOverride(m.id, false)}>关</button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="card">
        <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>该会话审计时间线</h3>
        <table className="table">
          <thead>
            <tr><th>时间</th><th>分类</th><th>动作</th><th>结果</th><th>摘要</th></tr>
          </thead>
          <tbody>
            {audit.map((a) => (
              <tr key={a.id}>
                <td className="mono" style={{ whiteSpace: "nowrap" }}>{new Date(a.ts).toLocaleTimeString()}</td>
                <td><span className="chip">{a.category}</span></td>
                <td className="mono">{a.action}</td>
                <td><span className={`chip ${a.outcome === "ok" ? "chip-success" : a.outcome === "error" || a.outcome === "uncertain" ? "chip-error" : ""}`}>{a.outcome}</span></td>
                <td>{a.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
