import React, { useCallback, useEffect, useState } from "react";
import { ExternalLink, Play, RefreshCw, Save } from "lucide-react";
import { apiRequest, type NotifyFn, type SnapshotUpdater } from "../api";
import type { BrowserStatus, DaemonSnapshot, GwkConfig } from "../../../shared/types";

function loginMeta(state: BrowserStatus["loginState"]): { label: string; color: string } {
  switch (state) {
    case "logged_in": return { label: "已登录", color: "var(--md-success)" };
    case "login_lost": return { label: "需登录", color: "var(--md-error)" };
    case "offline": return { label: "离线", color: "var(--md-on-surface-variant)" };
    default: return { label: "未知", color: "var(--md-warning)" };
  }
}

function formatExpiry(ts: number | null, session: boolean, present: boolean): string {
  if (!present) return "-";
  if (session || ts === null) return "会话期";
  return new Date(ts).toLocaleDateString();
}

export function BrowserView({
  snapshot,
  patchSnapshot,
  notify,
}: {
  snapshot: DaemonSnapshot;
  patchSnapshot: (updater: SnapshotUpdater) => void;
  notify: NotifyFn;
}) {
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [acting, setActing] = useState<string | null>(null);
  const [cdpPort, setCdpPort] = useState(snapshot.config.cdpPort);
  const [urlMatch, setUrlMatch] = useState(snapshot.config.urlMatch);
  const [autoLaunch, setAutoLaunch] = useState(snapshot.config.autoLaunch);
  const [headless, setHeadless] = useState(snapshot.config.headless);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (toastOk = false) => {
    setLoading(true);
    try {
      const data = await apiRequest<BrowserStatus>("/api/browser");
      setStatus(data);
      if (toastOk) notify("已刷新浏览器状态");
    } catch (e) {
      notify(`加载失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void load(false);
  }, [load]);

  const saveConfig = async () => {
    setSaving(true);
    try {
      const res = await apiRequest<{ config?: GwkConfig }>("/api/config", {
        method: "PUT",
        body: JSON.stringify({
          cdpPort: Math.max(1, Math.min(65535, Number(cdpPort) || 9222)),
          urlMatch: urlMatch.trim() || "gemini.google.com/app",
          autoLaunch,
          headless,
        }),
      });
      if (res.config) patchSnapshot((s) => ({ ...s, config: res.config!, cdpPort: res.config!.cdpPort }));
      notify("浏览器配置已保存");
      void load(false);
    } catch (e) {
      notify(`保存失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const launch = async () => {
    setActing("launch");
    try {
      const res = await apiRequest<{ launched: boolean }>("/api/browser/launch", { method: "POST" });
      notify(res.launched ? "已启动浏览器" : "浏览器已在运行");
      void load(false);
    } catch (e) {
      notify(`启动失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setActing(null);
    }
  };

  const openLogin = async () => {
    setActing("login");
    try {
      await apiRequest("/api/browser/open-login", { method: "POST" });
      notify("已在浏览器打开登录页");
      void load(false);
    } catch (e) {
      notify(`打开失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setActing(null);
    }
  };

  const validKeyCookies = status ? status.keyCookies.filter((c) => c.present && !c.expired).length : 0;
  const loginInfo = loginMeta(status?.loginState ?? (snapshot.cdpConnected ? "unknown" : "offline"));

  return (
    <>
      <div className="kpi-grid">
        <div className="card-tonal">
          <div className="kpi-label">CDP 状态</div>
          <div className="kpi-value" style={{ fontSize: 20, marginTop: 10, color: !status ? "var(--md-on-surface-variant)" : status.cdpReachable ? "var(--md-success)" : "var(--md-error)" }}>
            {status ? (status.cdpReachable ? "在线" : "离线") : "检测中"}
          </div>
          <div className="kpi-sub tabular">127.0.0.1:{status?.cdpPort ?? snapshot.cdpPort}</div>
        </div>
        <div className="card-tonal">
          <div className="kpi-label">登录状态</div>
          <div className="kpi-value" style={{ fontSize: 20, marginTop: 10, color: loginInfo.color }}>{loginInfo.label}</div>
          {status && status.loginLostTabs > 0 && (
            <div className="kpi-sub" style={{ color: "var(--md-error)" }}>{status.loginLostTabs} 个标签需登录</div>
          )}
        </div>
        <div className="card-tonal">
          <div className="kpi-label">核心 Cookie</div>
          <div className="kpi-value">
            {status ? validKeyCookies : "-"} <span style={{ fontSize: 16, fontWeight: 400, color: "var(--md-on-surface-variant)" }}>/ 6</span>
          </div>
          {status && status.cdpReachable && (
            <div className="kpi-sub">Google 共 {status.googleCookieCount} 条</div>
          )}
        </div>
        <div className="card-tonal">
          <div className="kpi-label">最早过期</div>
          <div className="kpi-value" style={{ fontSize: 20, marginTop: 10, fontVariantNumeric: "tabular-nums" }}>
            {status?.earliestExpiryAt ? new Date(status.earliestExpiryAt).toLocaleDateString() : "-"}
          </div>
        </div>
      </div>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>连接与浏览器</h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn" disabled={loading} onClick={() => void load(true)}>
              <RefreshCw size={14} className={loading ? "spin" : ""} /> 探测
            </button>
            <button className="btn" disabled={!status?.cdpReachable || acting === "login"} onClick={() => void openLogin()}>
              <ExternalLink size={14} /> 打开登录页
            </button>
            <button className="btn" disabled={!!status?.cdpReachable || acting === "launch"} onClick={() => void launch()}>
              <Play size={14} /> 启动浏览器
            </button>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column" }}>
          {[
            { label: "浏览器版本", value: status?.browserVersion || "-", mono: true },
            { label: "可执行文件", value: status ? (status.chromeBinary || "未找到") : "-", mono: true },
            { label: "Profile 目录", value: status ? (status.profileManagedExternally ? "由外部浏览器管理" : status.profileDir || "-") : "-", mono: !status?.profileManagedExternally },
            { label: "标签页", value: status ? `${status.attachedTabs} / ${status.openPages}` : "-", mono: false },
          ].map((row, idx, arr) => (
            <div
              key={row.label}
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 16,
                padding: "11px 2px",
                borderBottom: idx === arr.length - 1 ? "none" : "1px solid var(--md-outline-variant)",
              }}
            >
              <span style={{ color: "var(--md-on-surface-variant)", flexShrink: 0 }}>{row.label}</span>
              <span className={row.mono ? "mono" : ""} style={{ overflowWrap: "anywhere", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {row.value}
              </span>
            </div>
          ))}
        </div>

        <div style={{ borderTop: "1px solid var(--md-outline-variant)", paddingTop: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="form-grid">
            <div className="field">
              <label>CDP 端口</label>
              <input
                className="input tabular"
                type="number"
                min={1}
                max={65535}
                value={cdpPort}
                onChange={(e) => setCdpPort(Number(e.target.value) || 0)}
              />
            </div>
            <div className="field">
              <label>目标 URL 匹配</label>
              <input
                className="input mono"
                value={urlMatch}
                onChange={(e) => setUrlMatch(e.target.value)}
              />
            </div>
            <div className="field">
              <label>自动启动浏览器</label>
              <div style={{ height: 38, display: "flex", alignItems: "center" }}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoLaunch}
                  aria-label="自动启动浏览器"
                  className={`md-switch ${autoLaunch ? "on" : ""}`}
                  onClick={() => setAutoLaunch((v) => !v)}
                />
              </div>
            </div>
            <div className="field">
              <label>无头模式</label>
              <div style={{ height: 38, display: "flex", alignItems: "center" }}>
                <button
                  type="button"
                  role="switch"
                  aria-checked={headless}
                  aria-label="无头模式"
                  className={`md-switch ${headless ? "on" : ""}`}
                  onClick={() => setHeadless((v) => !v)}
                />
              </div>
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button className="btn btn-primary" disabled={saving} onClick={() => void saveConfig()}>
              <Save size={14} /> {saving ? "保存中" : "保存"}
            </button>
          </div>
        </div>
      </section>

      <section className="card">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>Cookie 脱敏摘要</h2>
          <span className="tag">仅元信息</span>
        </div>
        {status?.error && (
          <div className="tag tag-error" style={{ marginBottom: 12, whiteSpace: "normal", height: "auto", padding: "6px 10px" }}>
            {status.error}
          </div>
        )}
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>名称</th>
                <th>域名</th>
                <th>状态</th>
                <th>属性</th>
                <th>过期时间</th>
              </tr>
            </thead>
            <tbody>
              {(status?.keyCookies || []).map((c) => {
                const attrs = [c.httpOnly ? "HttpOnly" : null, c.secure ? "Secure" : null, c.present && c.session ? "会话" : null].filter(Boolean);
                return (
                  <tr key={c.name}>
                    <td className="mono nowrap-cell">{c.name}</td>
                    <td className="nowrap-cell" style={{ color: "var(--md-on-surface-variant)" }}>{c.domain || "-"}</td>
                    <td className="nowrap-cell">
                      {!c.present ? (
                        <span className="tag">缺失</span>
                      ) : c.expired ? (
                        <span className="tag tag-error">已过期</span>
                      ) : (
                        <span className="tag tag-ok">有效</span>
                      )}
                    </td>
                    <td className="nowrap-cell" style={{ color: "var(--md-on-surface-variant)" }}>
                      {attrs.length ? attrs.join(" / ") : "-"}
                    </td>
                    <td className="nowrap-cell" style={{ color: "var(--md-on-surface-variant)", fontVariantNumeric: "tabular-nums" }}>
                      {formatExpiry(c.expiresAt, c.session, c.present)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
