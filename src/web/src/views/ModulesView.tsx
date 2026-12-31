import React, { useState } from "react";
import { Save } from "lucide-react";
import { apiRequest } from "../api";
import { MODULE_DEFINITIONS } from "../../../shared/modules";
import type { DaemonSnapshot, GwkThresholds, ModuleGroup, ModuleId } from "../../../shared/types";

const GROUP_TITLES: Record<ModuleGroup, string> = {
  health: "生存与自愈",
  discovery: "会话发现与内存控制",
  approval: "自动交互",
  continue: "确定性自动续跑（零 LLM）",
  sandbox: "沙箱维护",
  supervision: "有监督能力（按需引入 AI / 人工）",
};

const THRESHOLD_LABELS: Record<keyof GwkThresholds, string> = {
  netStallMin: "死流判定 (分钟)",
  silentBusyReloadMin: "忙无变化重载 (分钟)",
  skeletonReloadSec: "空壳页重载 (秒)",
  viewBlockedReloadSec: "视图阻断重载 (秒)",
  tickTimeoutMs: "单 tick 超时 (ms)",
  maxReloadsPerHour: "每小时重载上限",
  reloadCooldownMin: "重载冷却 (分钟)",
  settleMs: "回复稳定等待 (ms)",
  discoveryIntervalSec: "发现轮询 (秒)",
  topWindow: "侧边栏新会话窗口",
  maxOpenTabs: "同时打开标签上限",
  closeIdleMin: "空闲回收阈值 (分钟)",
  loadingGraceMin: "加载保护期 (分钟)",
  reopenCooldownMin: "回收后重开冷却 (分钟)",
  maxOpensPerCycle: "每轮最多打开数",
  pinnedProbeIntervalSec: "置顶轮巡探活 (秒)",
  diskGraceMin: "满盘宽限期 (分钟)",
  diskCooldownMin: "清盘冷却 (分钟)",
  driveGrantCooldownMin: "Drive 授权冷却 (分钟)",
  highAllowBurstCount: "Allow 高频告警次数",
  highAllowBurstMin: "Allow 高频统计窗 (分钟)",
  maxTabMemoryMb: "单标签 JS 堆上限 (MB)",
  maxSendAttempts: "最大发送尝试次数",
  reconcileMaxChecks: "对账确认上限次",
  reconcileIntervalMs: "对账间隔 (ms)",
};

export function ModulesView({ snapshot, onReload }: { snapshot: DaemonSnapshot; onReload: () => void }) {
  const [thresholds, setThresholds] = useState<GwkThresholds>({ ...snapshot.config.thresholds });
  const [supervision, setSupervision] = useState({ ...snapshot.config.supervision });
  const [continueText, setContinueText] = useState(snapshot.config.continueText);
  const [driveBusFolder, setDriveBusFolder] = useState(snapshot.config.driveBusFolder);
  const [driveBusGrantText, setDriveBusGrantText] = useState(snapshot.config.driveBusGrantText);
  const [extraErrors, setExtraErrors] = useState(snapshot.config.errorPatterns.join("\n"));
  const [savedMsg, setSavedMsg] = useState("");

  const toggleModule = async (id: ModuleId, enabled: boolean) => {
    await apiRequest(`/api/modules/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ enabled }),
    });
    onReload();
  };

  const saveSettings = async () => {
    await apiRequest("/api/config", {
      method: "PUT",
      body: JSON.stringify({
        thresholds,
        continueText,
        driveBusFolder,
        driveBusGrantText,
        errorPatterns: extraErrors.split("\n").map((s) => s.trim()).filter(Boolean),
        supervision,
      }),
    });
    setSavedMsg("已保存并热生效");
    setTimeout(() => setSavedMsg(""), 2500);
    onReload();
  };

  const groups: ModuleGroup[] = ["health", "discovery", "approval", "continue", "sandbox", "supervision"];

  return (
    <>
      {groups.map((g) => {
        const mods = MODULE_DEFINITIONS.filter((m) => m.group === g);
        return (
          <section key={g} className="card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>{GROUP_TITLES[g]}</h2>
              <span className={`chip ${g === "supervision" ? "chip-purple" : "chip-success"}`}>
                {g === "supervision" ? "有监督 · AI/人工" : "无监督 · 零 LLM"}
              </span>
            </div>
            <div className="module-grid">
              {mods.map((m) => {
                const on = snapshot.config.modules[m.id] === true;
                return (
                  <div key={m.id} className="module-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 500 }}>
                        <span>{m.title}</span>
                        <span className="conv-id mono">{m.id}</span>
                      </div>
                      <div style={{ fontSize: 12, color: "var(--md-on-surface-variant)", marginTop: 2 }}>{m.description}</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={m.title}
                      className={`md-switch ${on ? "on" : ""}`}
                      onClick={() => void toggleModule(m.id, !on)}
                    />
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>阈值与有监督后端配置</h2>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {savedMsg && <span className="chip chip-success">{savedMsg}</span>}
            <button className="btn btn-primary" onClick={() => void saveSettings()}>
              <Save size={14} /> 保存并热生效
            </button>
          </div>
        </div>

        <div className="form-grid">
          {(Object.keys(THRESHOLD_LABELS) as (keyof GwkThresholds)[]).map((k) => (
            <div className="field" key={k}>
              <label>{THRESHOLD_LABELS[k]}</label>
              <input
                className="input mono"
                type="number"
                min={0}
                value={thresholds[k]}
                onChange={(e) => setThresholds((prev) => ({ ...prev, [k]: Number(e.target.value) }))}
              />
            </div>
          ))}
        </div>

        <div className="split-2">
          <div className="field">
            <label>自动续跑发送文本</label>
            <input className="input" value={continueText} onChange={(e) => setContinueText(e.target.value)} />
          </div>
          <div className="field">
            <label>额外可重试报错正则（每行一条，内置已含「Gemini 目前无法回答。请稍后重试。」）</label>
            <textarea className="textarea mono" style={{ minHeight: 72 }} value={extraErrors} onChange={(e) => setExtraErrors(e.target.value)} />
          </div>
        </div>

        <div className="split-2">
          <div className="field">
            <label>Drive 总线允许目录（仅用于固定模板替换 `{"{folder}"}`）</label>
            <input className="input mono" value={driveBusFolder} onChange={(e) => setDriveBusFolder(e.target.value)} />
          </div>
          <div className="field">
            <label>Drive 写授权固定模板（绝不拼接模型回复中的不可信文本）</label>
            <input className="input" value={driveBusGrantText} onChange={(e) => setDriveBusGrantText(e.target.value)} />
          </div>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>LLM Base URL（OpenAI 兼容）</label>
            <input className="input mono" value={supervision.baseUrl} onChange={(e) => setSupervision((p) => ({ ...p, baseUrl: e.target.value }))} />
          </div>
          <div className="field">
            <label>模型 ID</label>
            <input className="input mono" value={supervision.model} onChange={(e) => setSupervision((p) => ({ ...p, model: e.target.value }))} />
          </div>
          <div className="field">
            <label>API Key 环境变量名</label>
            <input className="input mono" value={supervision.apiKeyEnv} onChange={(e) => setSupervision((p) => ({ ...p, apiKeyEnv: e.target.value }))} />
          </div>
          <div className="field">
            <label>Webhook 通知地址（可选）</label>
            <input className="input mono" value={supervision.notifyWebhookUrl || ""} onChange={(e) => setSupervision((p) => ({ ...p, notifyWebhookUrl: e.target.value || null }))} />
          </div>
          <div className="field">
            <label>Notify 命令（可选）</label>
            <input className="input mono" value={supervision.notifyCommand || ""} onChange={(e) => setSupervision((p) => ({ ...p, notifyCommand: e.target.value || null }))} />
          </div>
          <div className="field">
            <label>Manager 升级命令（可选）</label>
            <input className="input mono" value={supervision.managerCommand || ""} onChange={(e) => setSupervision((p) => ({ ...p, managerCommand: e.target.value || null }))} />
          </div>
        </div>
      </section>
    </>
  );
}
