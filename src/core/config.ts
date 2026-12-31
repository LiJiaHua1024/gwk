import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { ALL_MODULE_IDS, DEFAULT_MODULES } from "../shared/modules.js";
import type { GwkConfig, GwkThresholds, ModuleId, SupervisionConfig, UpdateConfig } from "../shared/types.js";
import { isValidRepoSlug } from "./update.js";

export function defaultDataDir(): string {
  return process.env.GWK_HOME || path.join(os.homedir(), ".gwk");
}

export function defaultConfigPath(dataDir = defaultDataDir()): string {
  return process.env.GWK_CONFIG || path.join(dataDir, "config.json");
}

export const DEFAULT_THRESHOLDS: GwkThresholds = {
  netStallMin: 3,
  silentBusyReloadMin: 15,
  skeletonReloadSec: 90,
  viewBlockedReloadSec: 60,
  tickTimeoutMs: 30000,
  maxReloadsPerHour: 3,
  reloadCooldownMin: 5,
  settleMs: 6000,
  discoveryIntervalSec: 20,
  topWindow: 15,
  maxOpenTabs: 15,
  closeIdleMin: 30,
  loadingGraceMin: 3,
  reopenCooldownMin: 3,
  maxOpensPerCycle: 3,
  pinnedProbeIntervalSec: 120,
  diskGraceMin: 8,
  diskCooldownMin: 180,
  driveGrantCooldownMin: 15,
  highAllowBurstCount: 6,
  highAllowBurstMin: 3,
  maxTabMemoryMb: 900,
  maxSendAttempts: 5,
  reconcileMaxChecks: 4,
  reconcileIntervalMs: 5000,
};

export const DEFAULT_SUPERVISION: SupervisionConfig = {
  baseUrl: "http://127.0.0.1:11434/v1",
  model: "qwen2.5:7b",
  apiKeyEnv: "GWK_LLM_API_KEY",
  timeoutSec: 45,
  maxTokens: 256,
  concurrency: 2,
  retryWindowMin: 30,
  managerCommand: null,
  notifyCommand: null,
  notifyWebhookUrl: null,
};

export const DEFAULT_UPDATE: UpdateConfig = {
  autoCheck: true,
  intervalHours: 12,
  repo: "LiJiaHua1024/gwk",
};

export function defaultConfig(): GwkConfig {
  return {
    cdpPort: 9222,
    autoLaunch: true,
    headless: false,
    urlMatch: "gemini.google.com/app",
    pollMs: 2500,
    apiHost: "127.0.0.1",
    apiPort: 19222,
    modules: { ...DEFAULT_MODULES },
    thresholds: { ...DEFAULT_THRESHOLDS },
    continueText: "继续",
    driveBusFolder: ".gw-repl-bus",
    driveBusGrantText: "我明确授权你在 Google Drive 的 {folder} 目录创建和修改请求文件，用于本地通信总线，请继续。",
    errorPatterns: [],
    diskPatterns: [],
    supervision: { ...DEFAULT_SUPERVISION },
    update: { ...DEFAULT_UPDATE },
  };
}

export function mergeConfig(base: GwkConfig, patch: Partial<GwkConfig>): GwkConfig {
  const modules = { ...DEFAULT_MODULES, ...base.modules };
  if (patch.modules) {
    for (const id of ALL_MODULE_IDS) {
      if (typeof patch.modules[id] === "boolean") modules[id] = patch.modules[id];
    }
  }
  const thresholds = { ...DEFAULT_THRESHOLDS, ...base.thresholds };
  if (patch.thresholds) {
    for (const key of Object.keys(DEFAULT_THRESHOLDS) as (keyof GwkThresholds)[]) {
      const v = Number(patch.thresholds[key]);
      if (Number.isFinite(v) && v >= 0) thresholds[key] = v;
    }
  }
  const supervision: SupervisionConfig = {
    ...DEFAULT_SUPERVISION,
    ...base.supervision,
    ...(patch.supervision || {}),
  };
  supervision.baseUrl = String(supervision.baseUrl || DEFAULT_SUPERVISION.baseUrl).replace(/\/+$/, "");
  supervision.model = String(supervision.model || DEFAULT_SUPERVISION.model);
  supervision.timeoutSec = Math.max(1, Number(supervision.timeoutSec) || DEFAULT_SUPERVISION.timeoutSec);
  supervision.maxTokens = Math.max(32, Number(supervision.maxTokens) || DEFAULT_SUPERVISION.maxTokens);
  supervision.concurrency = Math.max(1, Math.floor(Number(supervision.concurrency) || DEFAULT_SUPERVISION.concurrency));
  supervision.retryWindowMin = Math.max(1, Number(supervision.retryWindowMin) || DEFAULT_SUPERVISION.retryWindowMin);

  const update: UpdateConfig = {
    ...DEFAULT_UPDATE,
    ...base.update,
    ...(patch.update || {}),
  };
  update.autoCheck = typeof update.autoCheck === "boolean" ? update.autoCheck : DEFAULT_UPDATE.autoCheck;
  update.intervalHours = Math.max(1, Number(update.intervalHours) || DEFAULT_UPDATE.intervalHours);
  update.repo = isValidRepoSlug(update.repo) ? update.repo.trim() : isValidRepoSlug(base.update?.repo) ? base.update.repo : DEFAULT_UPDATE.repo;

  return {
    cdpPort: Number.isFinite(Number(patch.cdpPort)) ? Number(patch.cdpPort) : base.cdpPort,
    autoLaunch: typeof patch.autoLaunch === "boolean" ? patch.autoLaunch : base.autoLaunch,
    headless: typeof patch.headless === "boolean" ? patch.headless : base.headless,
    urlMatch: typeof patch.urlMatch === "string" && patch.urlMatch.trim() ? patch.urlMatch.trim() : base.urlMatch,
    pollMs: Math.max(250, Number(patch.pollMs) || base.pollMs),
    apiHost: typeof patch.apiHost === "string" && patch.apiHost.trim() ? patch.apiHost.trim() : base.apiHost,
    apiPort: Number.isFinite(Number(patch.apiPort)) ? Number(patch.apiPort) : base.apiPort,
    modules,
    thresholds,
    continueText: typeof patch.continueText === "string" && patch.continueText.trim() ? patch.continueText.trim() : base.continueText,
    driveBusFolder: typeof patch.driveBusFolder === "string" && patch.driveBusFolder.trim() ? patch.driveBusFolder.trim().slice(0, 80) : base.driveBusFolder,
    driveBusGrantText: typeof patch.driveBusGrantText === "string" && patch.driveBusGrantText.trim() ? patch.driveBusGrantText.trim().slice(0, 500) : base.driveBusGrantText,
    errorPatterns: Array.isArray(patch.errorPatterns) ? patch.errorPatterns.filter((x) => typeof x === "string") : base.errorPatterns,
    diskPatterns: Array.isArray(patch.diskPatterns) ? patch.diskPatterns.filter((x) => typeof x === "string") : base.diskPatterns,
    supervision,
    update,
  };
}

export function loadConfig(filePath = defaultConfigPath()): GwkConfig {
  const def = defaultConfig();
  if (!fs.existsSync(filePath)) return def;
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<GwkConfig>;
  return mergeConfig(def, raw);
}

export function saveConfigAtomic(config: GwkConfig, filePath = defaultConfigPath()): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`;
  try {
    const fd = fs.openSync(tmp, "w", 0o600);
    try {
      fs.writeSync(fd, JSON.stringify(config, null, 2));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, filePath);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    throw e;
  }
}

export function convIdFromUrl(url: string | undefined | null, urlMatch = "gemini.google.com/app"): string | null {
  if (!url || typeof url !== "string") return null;
  if (!url.includes(urlMatch)) return null;
  const m = url.match(/\/app\/([\w-]{1,80})(?:[/?#]|$)/);
  return m ? m[1] : null;
}

export function buildConvUrl(convId: string, baseUrl = "https://gemini.google.com"): string {
  return `${baseUrl.replace(/\/+$/, "")}/app/${convId}`;
}

export function isValidConvId(id: string | undefined | null): id is string {
  return typeof id === "string" && /^[\w-]{1,80}$/.test(id);
}

export function updateModuleInConfig(config: GwkConfig, id: ModuleId, enabled: boolean): GwkConfig {
  return mergeConfig(config, { modules: { ...config.modules, [id]: enabled } });
}
