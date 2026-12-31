import React, { useEffect, useState } from "react";
import { ArrowLeft, Copy, RefreshCw, Send, X } from "lucide-react";
import { apiRequest, copyText, type NotifyFn } from "../api";
import { MODULE_DEFINITIONS } from "../../../shared/modules";
import type { AuditEntry, ConversationMode, ConversationRuntime, DaemonSnapshot, ModuleId } from "../../../shared/types";

export function ConversationView({
  snapshot,
  conv,
  onBack,
  onReload,
  notify,
}: {
  snapshot: DaemonSnapshot;
  conv: ConversationRuntime | null;
  onBack: () => void;
  onReload: () => void;
  notify: NotifyFn;
}) {
  const [msg, setMsg] = useState("");
  const [sending, setSending] = useState(false);
  const [shotTick, setShotTick] = useState(Date.now());
  const [shotError, setShotError] = useState(false);
  const [goalInput, setGoalInput] = useState(conv?.goal?.condition || "");
  const [wakeInput, setWakeInput] = useState(conv?.goal?.wakeCommand || "");
  const [audit, setAudit] = useState<AuditEntry[]>([]);

  // Reset form inputs ONLY when switching conversations, never on background audit updates.
  useEffect(() => {
    setGoalInput(conv?.goal?.condition || "");
    setWakeInput(conv?.goal?.wakeCommand || "");
    setShotError(false);
    setShotTick(Date.now());
  }, [conv?.id]);

  useEffect(() => {
    if (!conv) return;
    apiRequest<{ items: AuditEntry[] }>(`/api/audit?convId=${encodeURIComponent(conv.id)}&limit=40`)
      .then((d) => setAudit(d.items))
      .catch(() => {});
  }, [conv?.id, snapshot.recentAudit.length]);

  if (!conv) {
    return (
      <div className="card">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} /> 返回</button>
        <div className="empty-line">未找到该会话</div>
      </div>
    );
  }

  const patchConv = async (body: Record<string, unknown>, okMsg: string) => {
    try {
      await apiRequest(`/api/conversations/${conv.id}`, { method: "PATCH", body: JSON.stringify(body) });
      notify(okMsg);
      onReload();
    } catch (e) {
      notify(String((e as Error)?.message || e), "error");
    }
  };

  const setOverride = async (id: ModuleId, value: boolean | null) => {
    try {
      await apiRequest(`/api/conversations/${conv.id}/modules/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ value }),
      });
      notify(value === null ? "已恢复继承" : value ? "已覆盖为开启" : "已覆盖为关闭");
      onReload();
    } catch (e) {
      notify(String((e as Error)?.message || e), "error");
    }
  };

  const doSend = async () => {
    if (!msg.trim() || sending) return;
    setSending(true);
    try {
      const out = await apiRequest<{ status: string; reason?: string }>(`/api/conversations/${conv.id}/send`, {
        method: "POST",
        body: JSON.stringify({ text: msg }),
      });
      if (out.status === "sent") {
        setMsg("");
        notify("消息已发送");
      } else {
        notify(`发送状态：${out.status}${out.reason ? ` (${out.reason})` : ""}`, "error");
      }
      onReload();
    } catch (e) {
      notify(`发送失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setSending(false);
    }
  };

  const copyId = async () => {
    const ok = await copyText(conv.id);
    notify(ok ? "已复制会话 ID" : "复制失败，请手动选中", ok ? "ok" : "error");
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          <button className="btn" onClick={onBack}><ArrowLeft size={14} /> 返回</button>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 18, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{conv.title}</div>
            <button
              type="button"
              onClick={() => void copyId()}
              style={{ border: "none", background: "transparent", padding: 0, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 5 }}
              className="conv-id mono"
              title="点击复制"
            >
              <span>{conv.id}</span>
              <Copy size={11} />
            </button>
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn" onClick={() => void patchConv({ paused: !conv.paused }, conv.paused ? "已恢复接管" : "已暂停接管")}>
            {conv.paused ? "恢复接管" : "暂停接管"}
          </button>
          {conv.open && (
            <>
              <button
                className="btn"
                onClick={() => void apiRequest(`/api/conversations/${conv.id}/reload`, { method: "POST" }).then(() => { notify("已触发标签页重载"); onReload(); }).catch((e) => notify(String(e?.message || e), "error"))}
              >
                <RefreshCw size={14} /> 刷新
              </button>
              <button
                className="btn"
                onClick={() => void apiRequest(`/api/conversations/${conv.id}/close-tab`, { method: "POST" }).then(() => { notify("已关闭标签页"); onReload(); }).catch((e) => notify(String(e?.message || e), "error"))}
              >
                <X size={14} /> 关闭标签
              </button>
            </>
          )}
        </div>
      </div>

      <div className="split-2">
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>页面截图</h3>
            <button className="btn" onClick={() => { setShotError(false); setShotTick(Date.now()); }}>
              <RefreshCw size={13} /> 重新截图
            </button>
          </div>
          {conv.open ? (
            shotError ? (
              <div className="code-box empty-line">截图暂不可用</div>
            ) : (
              <img
                key={shotTick}
                src={`/api/conversations/${conv.id}/screenshot?fresh=1&t=${shotTick}`}
                alt="conversation screenshot"
                onError={() => setShotError(true)}
                style={{ width: "100%", borderRadius: 14, border: "1px solid var(--md-outline-variant)", background: "var(--md-surface-container)" }}
              />
            )
          ) : (
            <div className="code-box empty-line">会话当前未打开标签页</div>
          )}

          <div>
            <h3 style={{ margin: "6px 0 8px", fontSize: 15 }}>发送消息</h3>
            <div style={{ display: "flex", gap: 8 }}>
              <input className="input" placeholder="输入消息" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void doSend()} />
              <button className="btn btn-primary" disabled={!conv.open || !msg.trim() || sending} onClick={() => void doSend()}>
                <Send size={14} /> {sending ? "发送中" : "发送"}
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>会话模式</h3>
            <div className="segmented">
              {(["auto", "task", "chat"] as const).map((m) => {
                const active = (m === "auto" && !conv.modeOverride) || conv.modeOverride === m;
                return (
                  <button
                    key={m}
                    className={active ? "active" : ""}
                    onClick={() => void patchConv({ modeOverride: m === "auto" ? null : (m as ConversationMode) }, "已更新会话模式")}
                  >
                    {m === "auto" ? "自动" : m === "task" ? "任务" : "对话"}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>完成条件</h3>
            <input className="input" placeholder="可选" value={goalInput} onChange={(e) => setGoalInput(e.target.value)} />
            <input className="input" placeholder="唤醒命令（可选）" value={wakeInput} onChange={(e) => setWakeInput(e.target.value)} />
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn btn-tonal" onClick={() => void patchConv({ goal: goalInput || null, wakeCommand: wakeInput || null }, "已保存完成条件")}>保存</button>
              {conv.goal && <button className="btn" onClick={() => { setGoalInput(""); setWakeInput(""); void patchConv({ goal: null }, "已清除完成条件"); }}>清除</button>}
            </div>
            {conv.goal?.doneAt && (
              <span className="tag tag-ok">已完成：{conv.goal.doneReason}</span>
            )}
          </div>
        </div>
      </div>

      <section className="card">
        <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>模块覆盖</h3>
        <div className="module-grid">
          {MODULE_DEFINITIONS.map((m) => {
            const ov = conv.overrides[m.id];
            const state = typeof ov === "boolean" ? (ov ? "on" : "off") : "default";
            return (
              <div key={m.id} className="module-row">
                <div style={{ fontWeight: 500 }} title={m.id}>{m.title}</div>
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
        <h3 style={{ margin: "0 0 12px", fontSize: 15 }}>审计记录</h3>
        {audit.length === 0 ? (
          <div className="empty-line">暂无记录</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>时间</th><th>分类</th><th>动作</th><th>结果</th><th>摘要</th></tr>
              </thead>
              <tbody>
                {audit.map((a) => (
                  <tr key={a.id}>
                    <td className="mono nowrap-cell">{new Date(a.ts).toLocaleTimeString()}</td>
                    <td className="nowrap-cell"><span className="tag">{a.category}</span></td>
                    <td className="mono nowrap-cell">{a.action}</td>
                    <td className="nowrap-cell"><span className={`tag ${a.outcome === "ok" ? "tag-ok" : a.outcome === "error" || a.outcome === "uncertain" ? "tag-error" : a.outcome === "blocked" ? "tag-pin" : ""}`}>{a.outcome}</span></td>
                    <td>{a.summary}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
