import React, { useEffect, useState } from "react";
import { apiRequest, type NotifyFn } from "../api";
import type { AuditEntry } from "../../../shared/types";

const CATS: { id: string; label: string }[] = [
  { id: "", label: "全部" },
  { id: "health", label: "自愈" },
  { id: "discovery", label: "发现" },
  { id: "approval", label: "批准" },
  { id: "continue", label: "续跑" },
  { id: "sandbox", label: "沙箱" },
  { id: "supervision", label: "监督" },
  { id: "manual", label: "手动" },
  { id: "system", label: "系统" },
];

const CAT_LABEL: Record<string, string> = Object.fromEntries(CATS.filter((c) => c.id).map((c) => [c.id, c.label]));

export function AuditView({ initialItems, notify }: { initialItems: AuditEntry[]; notify: NotifyFn }) {
  const [cat, setCat] = useState("");
  const [items, setItems] = useState<AuditEntry[]>(initialItems);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!cat) {
      setItems(initialItems);
      return;
    }
    setLoading(true);
    apiRequest<{ items: AuditEntry[] }>(`/api/audit?category=${encodeURIComponent(cat)}&limit=150`)
      .then((d) => setItems(d.items))
      .catch((e) => notify(`读取审计失败：${String((e as Error)?.message || e)}`, "error"))
      .finally(() => setLoading(false));
  }, [cat, initialItems.length, notify]);

  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {CATS.map((c) => (
          <button key={c.id || "all"} className={`chip chip-filter ${cat === c.id ? "active" : ""}`} onClick={() => setCat(c.id)}>
            {c.label}
          </button>
        ))}
      </div>
      {loading ? (
        <div className="empty-line">加载中</div>
      ) : items.length === 0 ? (
        <div className="empty-line">暂无记录</div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>时间</th>
                <th>分类</th>
                <th>会话</th>
                <th>动作</th>
                <th>状态</th>
                <th>摘要</th>
              </tr>
            </thead>
            <tbody>
              {items.map((a, idx) => (
                <tr key={a.id ?? idx}>
                  <td className="tabular nowrap-cell">{new Date(a.ts).toLocaleString()}</td>
                  <td className="nowrap-cell"><span className="tag">{CAT_LABEL[a.category] || a.category}</span></td>
                  <td className="mono nowrap-cell">{a.convId ? a.convId.slice(0, 10) : "-"}</td>
                  <td className="mono nowrap-cell">{a.action}</td>
                  <td className="nowrap-cell">
                    <span className={`tag ${a.outcome === "ok" ? "tag-ok" : a.outcome === "error" || a.outcome === "uncertain" ? "tag-error" : a.outcome === "blocked" ? "tag-pin" : ""}`}>
                      {a.outcome}
                    </span>
                  </td>
                  <td>{a.summary}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
