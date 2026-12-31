import React, { useEffect, useState } from "react";
import { apiRequest } from "../api";
import type { AuditEntry } from "../../../shared/types";

const CATS = ["", "health", "discovery", "approval", "continue", "sandbox", "supervision", "manual", "system"];

export function AuditView({ initialItems }: { initialItems: AuditEntry[] }) {
  const [cat, setCat] = useState("");
  const [items, setItems] = useState<AuditEntry[]>(initialItems);

  useEffect(() => {
    if (!cat) {
      setItems(initialItems);
      return;
    }
    apiRequest<{ items: AuditEntry[] }>(`/api/audit?category=${encodeURIComponent(cat)}&limit=150`)
      .then((d) => setItems(d.items))
      .catch(() => {});
  }, [cat, initialItems.length]);

  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {CATS.map((c) => (
          <button key={c || "all"} className={`chip chip-filter ${cat === c ? "active" : ""}`} onClick={() => setCat(c)}>
            {c || "全部"}
          </button>
        ))}
      </div>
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
              <td className="mono" style={{ whiteSpace: "nowrap" }}>{new Date(a.ts).toLocaleString()}</td>
              <td><span className="chip">{a.category}</span></td>
              <td className="mono">{a.convId ? a.convId.slice(0, 10) : "-"}</td>
              <td className="mono">{a.action}</td>
              <td>
                <span className={`chip ${a.outcome === "ok" ? "chip-success" : a.outcome === "error" || a.outcome === "uncertain" ? "chip-error" : a.outcome === "blocked" ? "chip-warning" : ""}`}>
                  {a.outcome}
                </span>
              </td>
              <td>{a.summary}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
