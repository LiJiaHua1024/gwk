import React, { useEffect, useState } from "react";
import { ArrowLeft, Copy, RefreshCw, Send, X } from "lucide-react";
import { apiRequest, copyText, type NotifyFn, type OptimisticHandle, type SnapshotUpdater } from "../api";
import { MODULE_DEFINITIONS } from "../../../shared/modules";
import type { AuditEntry, ConversationMode, ConversationRuntime, DaemonSnapshot, ModuleId } from "../../../shared/types";

export function ConversationView({
  snapshot,
  conv,
  onBack,
  onReload,
  beginOptimistic,
  notify,
}: {
  snapshot: DaemonSnapshot;
  conv: ConversationRuntime | null;
  onBack: () => void;
  onReload: () => void;
  beginOptimistic: (key: string, updater: SnapshotUpdater) => OptimisticHandle;
  notify: NotifyFn;
}) {
  const [msg, setMsg] = useState("");
  const [sending, setSending] = useState(false);
  const [shotTick, setShotTick] = useState(Date.now());
  const [shotLoading, setShotLoading] = useState(false);
  const [shotError, setShotError] = useState(false);
  const [goalInput, setGoalInput] = useState(conv?.goal?.condition || "");
  const [wakeInput, setWakeInput] = useState(conv?.goal?.wakeCommand || "");
  const [audit, setAudit] = useState<AuditEntry[]>([]);

  // Reset form inputs ONLY when switching conversations, never on background audit updates.
  useEffect(() => {
    setGoalInput(conv?.goal?.condition || "");
    setWakeInput(conv?.goal?.wakeCommand || "");
    setShotError(false);
    setShotLoading(!!conv?.open);
    setShotTick(Date.now());
  }, [conv?.id]);

  const latestAuditId = snapshot.recentAudit[0]?.id ?? 0;
  useEffect(() => {
    if (!conv) return;
    apiRequest<{ items: AuditEntry[] }>(`/api/audit?convId=${encodeURIComponent(conv.id)}&limit=40`)
      .then((d) => setAudit(d.items))
      .catch(() => {});
  }, [conv?.id, latestAuditId]);

  if (!conv) {
    return (
      <div className="card">
        <button className="btn" onClick={onBack}><ArrowLeft size={14} /> 返回</button>
        <div className="empty-line">未找到该会话</div>
      </div>
    );
  }

  const mapConv = (s: DaemonSnapshot, fn: (c: ConversationRuntime) => ConversationRuntime): DaemonSnapshot => ({
    ...s,
    conversations: s.conversations.map((c) => (c.id === conv.id ? fn(c) : c)),
  });

  const patchConv = async (
    key: string,
    body: Record<string, unknown>,
    updater: (c: ConversationRuntime) => ConversationRuntime,
    okMsg: string,
  ) => {
    const handle = beginOptimistic(`conv:${conv.id}:${key}`, (s) => mapConv(s, updater));
    try {
      await apiRequest(`/api/conversations/${conv.id}`, { method: "PATCH", body: JSON.stringify(body) });
      handle.commit();
      notify(okMsg);
    } catch (e) {
      handle.rollback();
      notify(String((e as Error)?.message || e), "error");
    }
  };

  const setOverride = async (id: ModuleId, value: boolean | null) => {
    const handle = beginOptimistic(`conv:${conv.id}:ov:${id}`, (s) =>
      mapConv(s, (c) => {
        const overrides = { ...c.overrides };
        if (value === null) delete overrides[id];
        else overrides[id] = value;
        return { ...c, overrides };
      }),
    );
    try {
      await apiRequest(`/api/conversations/${conv.id}/modules/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ value }),
      });
      handle.commit();
      notify(value === null ? "已恢复继承" : value ? "已覆盖为开启" : "已覆盖为关闭");
    } catch (e) {
      handle.rollback();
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
          <button
            className="btn"
            onClick={() => {
              const nextPaused = !conv.paused;
              void patchConv("paused", { paused: nextPaused }, (c) => ({ ...c, paused: nextPaused, status: nextPaused ? "paused" : (c.busy ? "busy" : c.pendingAllows > 0 ? "waiting_allow" : "ok") }), nextPaused ? "已暂停接管" : "已恢复接管");
            }}
          >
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
          {conv.viewBlockedReason && (
            <div className="tag tag-pin" style={{ whiteSpace: "normal", height: "auto", padding: "6px 10px" }}>
              视图受阻：{conv.viewBlockedReason}
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>页面截图</h3>
            <button
              className="btn"
              disabled={!conv.open || shotLoading}
              onClick={() => {
                setShotError(false);
                setShotLoading(true);
                setShotTick(Date.now());
              }}
            >
              <RefreshCw size={13} className={shotLoading ? "spin" : ""} /> {shotLoading ? "截图中" : "重新截图"}
            </button>
          </div>
          {conv.open ? (
            shotError ? (
              <div className="code-box empty-line">截图暂不可用（页面渲染繁忙或超时，可稍后重试）</div>
            ) : (
              <img
                key={shotTick}
                src={`/api/conversations/${conv.id}/screenshot?fresh=1&t=${shotTick}`}
                alt="conversation screenshot"
                onLoad={() => setShotLoading(false)}
                onError={() => {
                  setShotLoading(false);
                  setShotError(true);
                  notify("截图失败或超时", "error");
                }}
                style={{ width: "100%", borderRadius: 14, border: "1px solid var(--md-outline-variant)", background: "var(--md-surface-container)" }}
              />
            )
          ) : (
            <div className="code-box empty-line">会话当前未打开标签页</div>
          )}

          <div>
            <h3 style={{ margin: "6px 0 8px", fontSize: 15 }}>发送消息</h3>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input className="input" style={{ height: 34, padding: "0 12px" }} placeholder="输入消息" value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void doSend()} />
              <button className="btn btn-primary" disabled={!conv.open || !msg.trim() || sending} onClick={() => void doSend()}>
                <Send size={14} /> {sending ? "发送中" : "发送"}
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>会话模式</h3>
            <div className="segmented segmented-block">
              {(["auto", "task", "chat"] as const).map((m) => {
                const active = (m === "auto" && !conv.modeOverride) || conv.modeOverride === m;
                const nextOverride = m === "auto" ? null : (m as ConversationMode);
                return (
                  <button
                    key={m}
                    type="button"
                    className={active ? "active" : ""}
                    onClick={() => {
                      if (active) return;
                      void patchConv(
                        "modeOverride",
                        { modeOverride: nextOverride },
                        (c) => ({ ...c, modeOverride: nextOverride }),
                        "已更新会话模式",
                      );
                    }}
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
              <button
                className="btn btn-tonal"
                onClick={() => {
                  const trimmed = goalInput.trim();
                  const nextGoal = trimmed ? { condition: trimmed, wakeCommand: wakeInput || null, setAt: new Date().toISOString() } : null;
                  void patchConv("goal", { goal: trimmed || null, wakeCommand: wakeInput || null }, (c) => ({ ...c, goal: nextGoal }), "已保存完成条件");
                }}
              >
                保存
              </button>
              {conv.goal && (
                <button
                  className="btn"
                  onClick={() => {
                    setGoalInput("");
                    setWakeInput("");
                    void patchConv("goal", { goal: null }, (c) => ({ ...c, goal: null }), "已清除完成条件");
                  }}
                >
                  清除
                </button>
              )}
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
                <div className="segmented segmented-equal">
                  <button type="button" className={state === "default" ? "active" : ""} onClick={() => state !== "default" && void setOverride(m.id, null)}>继承</button>
                  <button type="button" className={state === "on" ? "active" : ""} onClick={() => state !== "on" && void setOverride(m.id, true)}>开</button>
                  <button type="button" className={state === "off" ? "active" : ""} onClick={() => state !== "off" && void setOverride(m.id, false)}>关</button>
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
                    <td className="tabular nowrap-cell">{new Date(a.ts).toLocaleTimeString()}</td>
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
