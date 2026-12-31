import React, { useState } from "react";
import { Save } from "lucide-react";
import { apiRequest, type NotifyFn, type OptimisticHandle, type SnapshotUpdater } from "../api";
import { MODULE_DEFINITIONS } from "../../../shared/modules";
import type { DaemonSnapshot, GwkConfig, GwkThresholds, ModuleGroup, ModuleId } from "../../../shared/types";

const GROUP_TITLES: Record<ModuleGroup, string> = {
  health: "自愈",
  discovery: "发现与内存",
  approval: "自动交互",
  continue: "自动续跑",
  sandbox: "沙箱",
  supervision: "有监督",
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

export function ModulesView({
  snapshot,
  patchSnapshot,
  beginOptimistic,
  notify,
}: {
  snapshot: DaemonSnapshot;
  patchSnapshot: (updater: SnapshotUpdater) => void;
  beginOptimistic: (key: string, updater: SnapshotUpdater) => OptimisticHandle;
  notify: NotifyFn;
}) {
  const [thresholds, setThresholds] = useState<GwkThresholds>({ ...snapshot.config.thresholds });
  const [supervision, setSupervision] = useState({ ...snapshot.config.supervision });
  const [updateCfg, setUpdateCfg] = useState({ ...snapshot.config.update });
  const [continueText, setContinueText] = useState(snapshot.config.continueText);
  const [driveBusFolder, setDriveBusFolder] = useState(snapshot.config.driveBusFolder);
  const [driveBusGrantText, setDriveBusGrantText] = useState(snapshot.config.driveBusGrantText);
  const [extraErrors, setExtraErrors] = useState(snapshot.config.errorPatterns.join("\n"));
  const [saving, setSaving] = useState(false);

  const toggleModule = async (id: ModuleId, title: string, enabled: boolean) => {
    const handle = beginOptimistic(`mod:${id}`, (s) => ({
      ...s,
      config: { ...s.config, modules: { ...s.config.modules, [id]: enabled } },
    }));
    try {
      await apiRequest(`/api/modules/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      });
      handle.commit();
      notify(`${title}${enabled ? "已开启" : "已关闭"}`);
    } catch (e) {
      handle.rollback();
      notify(`切换失败：${String((e as Error)?.message || e)}`, "error");
    }
  };

  const saveSettings = async () => {
    setSaving(true);
    try {
      const res = await apiRequest<{ config?: GwkConfig }>("/api/config", {
        method: "PUT",
        body: JSON.stringify({
          thresholds,
          continueText,
          driveBusFolder,
          driveBusGrantText,
          errorPatterns: extraErrors.split("\n").map((s) => s.trim()).filter(Boolean),
          supervision,
          update: updateCfg,
        }),
      });
      if (res.config) patchSnapshot((s) => ({ ...s, config: res.config! }));
      notify("配置已保存并生效");
    } catch (e) {
      notify(`保存失败：${String((e as Error)?.message || e)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const groups: ModuleGroup[] = ["health", "discovery", "approval", "continue", "sandbox", "supervision"];

  return (
    <>
      {groups.map((g) => {
        const mods = MODULE_DEFINITIONS.filter((m) => m.group === g);
        return (
          <section key={g} className="card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>{GROUP_TITLES[g]}</h2>
              {g === "supervision" && <span className="tag tag-chat">需配置服务</span>}
            </div>
            <div className="module-grid">
              {mods.map((m) => {
                const on = snapshot.config.modules[m.id] === true;
                return (
                  <div key={m.id} className="module-row">
                    <div style={{ fontWeight: 500 }} title={m.id}>{m.title}</div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={m.title}
                      className={`md-switch ${on ? "on" : ""}`}
                      onClick={() => void toggleModule(m.id, m.title, !on)}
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
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600 }}>阈值与服务</h2>
          <button className="btn btn-primary" disabled={saving} onClick={() => void saveSettings()}>
            <Save size={14} /> {saving ? "保存中" : "保存"}
          </button>
        </div>

        <div className="form-grid">
          {(Object.keys(THRESHOLD_LABELS) as (keyof GwkThresholds)[]).map((k) => (
            <div className="field" key={k}>
              <label>{THRESHOLD_LABELS[k]}</label>
              <input
                className="input tabular"
                type="number"
                min={0}
                value={Number.isFinite(thresholds[k]) ? thresholds[k] : 0}
                onChange={(e) => setThresholds((prev) => ({ ...prev, [k]: Math.max(0, Number(e.target.value) || 0) }))}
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
            <label>额外报错正则</label>
            <textarea className="textarea mono" style={{ minHeight: 72 }} value={extraErrors} onChange={(e) => setExtraErrors(e.target.value)} />
          </div>
        </div>

        <div className="split-2">
          <div className="field">
            <label>Drive 目录</label>
            <input className="input mono" value={driveBusFolder} onChange={(e) => setDriveBusFolder(e.target.value)} />
          </div>
          <div className="field">
            <label>Drive 授权模板</label>
            <input className="input" value={driveBusGrantText} onChange={(e) => setDriveBusGrantText(e.target.value)} />
          </div>
        </div>

        <div className="form-grid">
          <div className="field">
            <label>LLM Base URL</label>
            <input className="input mono" value={supervision.baseUrl} onChange={(e) => setSupervision((p) => ({ ...p, baseUrl: e.target.value }))} />
          </div>
          <div className="field">
            <label>模型</label>
            <input className="input mono" value={supervision.model} onChange={(e) => setSupervision((p) => ({ ...p, model: e.target.value }))} />
          </div>
          <div className="field">
            <label>API Key 环境变量</label>
            <input className="input mono" value={supervision.apiKeyEnv} onChange={(e) => setSupervision((p) => ({ ...p, apiKeyEnv: e.target.value }))} />
          </div>
          <div className="field">
            <label>Webhook URL</label>
            <input className="input mono" value={supervision.notifyWebhookUrl || ""} onChange={(e) => setSupervision((p) => ({ ...p, notifyWebhookUrl: e.target.value || null }))} />
          </div>
          <div className="field">
            <label>Notify 命令</label>
            <input className="input mono" value={supervision.notifyCommand || ""} onChange={(e) => setSupervision((p) => ({ ...p, notifyCommand: e.target.value || null }))} />
          </div>
          <div className="field">
            <label>Manager 命令</label>
            <input className="input mono" value={supervision.managerCommand || ""} onChange={(e) => setSupervision((p) => ({ ...p, managerCommand: e.target.value || null }))} />
          </div>
          <div className="field">
            <label>自动检查更新</label>
            <div style={{ height: 38, display: "flex", alignItems: "center" }}>
              <button
                type="button"
                role="switch"
                aria-checked={updateCfg.autoCheck}
                aria-label="自动检查更新"
                className={`md-switch ${updateCfg.autoCheck ? "on" : ""}`}
                onClick={() => setUpdateCfg((p) => ({ ...p, autoCheck: !p.autoCheck }))}
              />
            </div>
          </div>
          <div className="field">
            <label>检查更新间隔 (小时)</label>
            <input
              className="input tabular"
              type="number"
              min={1}
              value={Number.isFinite(updateCfg.intervalHours) ? updateCfg.intervalHours : 12}
              onChange={(e) => setUpdateCfg((p) => ({ ...p, intervalHours: Math.max(1, Number(e.target.value) || 1) }))}
            />
          </div>
          <div className="field">
            <label>更新源仓库</label>
            <input className="input mono" value={updateCfg.repo} onChange={(e) => setUpdateCfg((p) => ({ ...p, repo: e.target.value }))} />
          </div>
        </div>
      </section>
    </>
  );
}
