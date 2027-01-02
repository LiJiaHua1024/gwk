import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { CdpSession, closeTarget, createTarget, fetchCdpVersion, isHungRendererError, listTargets, sleep, type CdpTarget } from "../cdp/client.js";
import { defaultProfileDir, ensureBrowser, findChromeBinary } from "../cdp/chrome.js";
import { FocusLease } from "../cdp/focus-lease.js";
import { buildPageAgentScript } from "../cdp/page-agent.js";
import { deriveLoginState, summarizeGoogleAuthCookies, type RawCookieLike } from "./browser-status.js";
import { buildConvUrl, convIdFromUrl, defaultConfigPath, defaultDataDir, isValidConvId, loadConfig, mergeConfig, saveConfigAtomic } from "./config.js";
import { matchDiskFull, matchDriveWriteBlocked, matchRetryableError } from "./error-patterns.js";
import { checkForUpdates as runUpdateCheck, hydrateUpdateStatus, readPackageVersion, shouldAutoCheckUpdate } from "./update.js";
import { GwkStore, type TurnRecord } from "../store/db.js";
import { resolveEffectiveModules } from "../shared/modules.js";
import { parseSentinels } from "../shared/sentinel.js";
import { emptyDiscoveryState, planDiscovery, type DiscoveryState, type TabRuntimeInfo } from "../modules/discovery.js";
import { evaluateHealthReload, canReload, planDriftRecovery, shouldWakeViewBlocked, type DriftState } from "../modules/health.js";
import { canRetryPreClickFailure, reconcileContinueDelivery, sendExactTextViaCdp, type ContinueJournal } from "../modules/continuation.js";
import { cleanupRemoteData, type DiskCleanupResult } from "../modules/sandbox.js";
import { classifyTurn, runShellHook, sendNotifyWebhook } from "../modules/supervision.js";
import type {
  AuditEntry,
  BrowserStatus,
  ConversationMode,
  ConversationRuntime,
  DaemonSnapshot,
  DiagnosticsSnapshot,
  GwkConfig,
  ModuleId,
  SidebarItem,
  UpdateStatus,
} from "../shared/types.js";

// Only genuine streaming endpoints may arm net-stall detection; short batchexecute RPCs fire constantly on page load.
const STREAM_URL_RE = /StreamGenerate|processSession/i;
const TASK_STREAM_URL_RE = /processSession/i;
const sha1 = (s: string) => crypto.createHash("sha1").update(s).digest("hex");

interface ResponseSnap {
  key: string;
  idx: number;
  textHash: string;
  len: number;
  done: boolean;
  precedingUsers: number;
}

interface PageSnap {
  version: number;
  documentId: string;
  url: string;
  readyState: string;
  visible: string;
  approved: number;
  choices: number;
  lastChoice: string;
  breaksDismissed: number;
  pending: number;
  choicePending: boolean;
  busy: boolean;
  taskMode: boolean;
  mode: ConversationMode;
  modeReason: string;
  hasBox: boolean;
  loginLost: boolean;
  domSilentMs: number;
  turnNotice: { text: string; key: string } | null;
  userCount: number;
  lastUserTextHash: string | null;
  responseCount: number;
  responses: ResponseSnap[];
}

interface TabActor {
  target: CdpTarget;
  session: CdpSession;
  convId: string | null;
  boundConvId: string | null;
  ticking: boolean;
  lastActivityAt: number;
  lastApproved: number;
  lastChoices: number;
  lastBreaks: number;
  skeletonSinceMs: number;
  viewBlockedReason: string | null;
  viewBlockedSinceMs: number;
  staleMismatchSinceMs?: number;
  lastWakeKickAt?: number;
  wakeAttempts?: number;
  attachedAt?: number;
  lastReloadAt?: number;
  lastBudgetAuditAt?: number;
  lastDocumentId?: string;
  everSawTask?: boolean;
  noticeKey: string | null;
  noticeStableTicks: number;
  consecutiveTimeouts?: number;
  drift?: DriftState;
  respChangedAt: Map<string, number>;
  respCache: Map<string, { text: string; textHash: string; done: boolean }>;
  netArmed: boolean;
  netOpen: Map<string, number>;
  netLastAt: number;
  diskFullAt: number;
  diskReason: string | null;
  lastDiskCleanupAt: number;
  cleaningDisk: boolean;
  lastDriveGrantAt: number;
  allowTimestamps: number[];
  lastHighAllowAlertAt: number;
  memoryMb: number | null;
  lastMemAt: number;
  lastShotAt: number;
  probedMode: { mode: ConversationMode; reason: string; items: string[]; unloaded: boolean; at: number } | null;
  detectedMode?: ConversationMode;
  detectedModeReason?: string;
  runtime: ConversationRuntime | null;
  unsubNet: (() => void)[];
}

export class GwkEngine extends EventEmitter {
  readonly version = readPackageVersion();
  readonly dataDir: string;
  readonly configPath: string;
  readonly screenshotDir: string;
  readonly store: GwkStore;
  readonly focusLease = new FocusLease();
  readonly startedAt = Date.now();
  config: GwkConfig;

  private tabs = new Map<string, TabActor>();
  private actorsByConv = new Map<string, string>();
  private openingConvs = new Set<string>();
  private cdpConnected = false;
  private running = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;
  private updateCheckPromise: Promise<UpdateStatus> | null = null;
  private updateStatus: UpdateStatus;
  private lastNotifiedVersion: string | null = null;
  private activeCycle: Promise<void> | null = null;
  private lastDiscoveryAt: number | null = null;
  private discoveryState: DiscoveryState;
  private lastSidebar: SidebarItem[] = [];
  private lastSidebarStrategy = "none";
  private pageAgentScript: string;
  private classifyActive = 0;
  private classifyQueue: (() => void)[] = [];
  private lastDiskGlobalAt = 0;
  private lastGlobalHungReloadAt = 0;
  private bareReloadTs = new Map<string, number[]>();

  constructor({
    dataDir = defaultDataDir(),
    configPath = defaultConfigPath(dataDir),
    dbPath = path.join(dataDir, "gwk.sqlite"),
    initialConfig,
  }: {
    dataDir?: string;
    configPath?: string;
    dbPath?: string;
    initialConfig?: GwkConfig;
  } = {}) {
    super();
    this.dataDir = dataDir;
    this.configPath = configPath;
    this.screenshotDir = path.join(dataDir, "screenshots");
    fs.mkdirSync(this.screenshotDir, { recursive: true });
    this.config = initialConfig ?? loadConfig(configPath);
    this.store = new GwkStore(dbPath);
    this.discoveryState = this.store.getKv<DiscoveryState>("discoveryState", emptyDiscoveryState());
    this.updateStatus = hydrateUpdateStatus(this.store.getKv<Partial<UpdateStatus> | null>("updateStatus", null), this.version);
    if (this.updateStatus.hasUpdate && this.updateStatus.latestVersion) {
      this.lastNotifiedVersion = this.updateStatus.latestVersion;
    }
    this.pageAgentScript = buildPageAgentScript(this.config.urlMatch);
  }

  private emitState(): void {
    this.emit("snapshot", this.getSnapshot());
  }

  private audit(entry: Omit<AuditEntry, "ts"> & { ts?: number }): AuditEntry {
    if (!this.running) return { ...entry, ts: entry.ts ?? Date.now() };
    const saved = this.store.addAudit({ ...entry, ts: entry.ts ?? Date.now() });
    this.emit("audit", saved);
    return saved;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    if (this.config.autoLaunch) {
      try {
        const res = await ensureBrowser({ port: this.config.cdpPort, headless: this.config.headless });
        if (res.launched) {
          this.audit({ convId: null, category: "system", action: "chrome.launch", outcome: "ok", summary: `已启动专用浏览器（CDP ${this.config.cdpPort}）` });
        }
      } catch (e) {
        this.audit({ convId: null, category: "system", action: "chrome.launch", outcome: "error", summary: String((e as Error)?.message || e) });
      }
    }
    this.audit({ convId: null, category: "system", action: "daemon.start", outcome: "ok", summary: `gwk ${this.version} 已启动（API ${this.config.apiHost}:${this.config.apiPort}）` });
    this.scheduleLoop(50);
    this.scheduleUpdateCheck(15_000);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (this.activeCycle) {
      await Promise.race([this.activeCycle.catch(() => {}), sleep(5000)]);
    }
    await Promise.allSettled(
      [...this.tabs.values()].map(async (actor) => {
        await actor.session.eval("window.__gwkAgent && window.__gwkAgent.dispose ? window.__gwkAgent.dispose() : true", 1500).catch(() => {});
        actor.unsubNet.forEach((fn) => fn());
        actor.session.close();
      }),
    );
    this.tabs.clear();
    this.actorsByConv.clear();
    this.cdpConnected = false;
    this.store.close();
  }

  updateConfig(patch: Partial<GwkConfig>): GwkConfig {
    const prevMatch = this.config.urlMatch;
    this.config = mergeConfig(this.config, patch);
    saveConfigAtomic(this.config, this.configPath);
    if (this.config.urlMatch !== prevMatch) {
      this.pageAgentScript = buildPageAgentScript(this.config.urlMatch);
    }
    this.audit({ convId: null, category: "system", action: "config.update", outcome: "ok", summary: "配置已热更新" });
    // Push updated module flags immediately to all live tabs.
    for (const actor of this.tabs.values()) {
      this.syncAgentFlags(actor).catch(() => {});
    }
    if (patch.update !== undefined) {
      this.scheduleUpdateCheck(15_000);
    }
    this.emitState();
    return this.config;
  }

  getUpdateStatus(): UpdateStatus {
    return this.updateStatus;
  }

  async getBrowserStatus(): Promise<BrowserStatus> {
    const nowMs = Date.now();
    const chromeBinary = findChromeBinary();
    const profileManagedExternally = !this.config.autoLaunch;
    const profileDir = profileManagedExternally ? null : defaultProfileDir();
    const attachedTabs = this.tabs.size;
    const loginLostTabs = [...this.tabs.values()].filter((a) => a.runtime?.loginLost).length;

    const ver = await fetchCdpVersion(this.config.cdpPort, 2500);
    if (!ver) {
      return {
        cdpReachable: false,
        cdpPort: this.config.cdpPort,
        browserVersion: null,
        protocolVersion: null,
        chromeBinary,
        profileDir,
        profileManagedExternally,
        autoLaunch: this.config.autoLaunch,
        headless: this.config.headless,
        urlMatch: this.config.urlMatch,
        openPages: 0,
        attachedTabs,
        loginLostTabs,
        loginState: "offline",
        googleCookieCount: 0,
        earliestExpiryAt: null,
        keyCookies: summarizeGoogleAuthCookies([], nowMs).keyCookies,
        checkedAt: nowMs,
        error: null,
      };
    }

    let openPages = 0;
    let error: string | null = null;
    let summary = summarizeGoogleAuthCookies([], nowMs);
    try {
      const targets = await listTargets(this.config.cdpPort, 3000);
      openPages = targets.length;
    } catch (e) {
      error = String((e as Error)?.message || e);
    }

    if (ver.webSocketDebuggerUrl) {
      let browserSession: CdpSession | null = null;
      try {
        browserSession = await CdpSession.connect(ver.webSocketDebuggerUrl, { connectTimeoutMs: 4000, defaultTimeoutMs: 5000 });
        const cookieRes = await browserSession.send("Storage.getCookies", {}, 5000);
        const raw = Array.isArray(cookieRes.cookies) ? (cookieRes.cookies as RawCookieLike[]) : [];
        summary = summarizeGoogleAuthCookies(raw, nowMs);
      } catch (e) {
        error = error || String((e as Error)?.message || e);
      } finally {
        browserSession?.close();
      }
    }

    return {
      cdpReachable: true,
      cdpPort: this.config.cdpPort,
      browserVersion: ver.Browser || null,
      protocolVersion: ver["Protocol-Version"] || null,
      chromeBinary,
      profileDir,
      profileManagedExternally,
      autoLaunch: this.config.autoLaunch,
      headless: this.config.headless,
      urlMatch: this.config.urlMatch,
      openPages,
      attachedTabs,
      loginLostTabs,
      loginState: deriveLoginState({ cdpReachable: true, loginLostTabs, keyCookies: summary.keyCookies }),
      googleCookieCount: summary.googleCookieCount,
      earliestExpiryAt: summary.earliestExpiryAt,
      keyCookies: summary.keyCookies,
      checkedAt: nowMs,
      error,
    };
  }

  async launchBrowser(): Promise<{ launched: boolean; pid?: number }> {
    const res = await ensureBrowser({ port: this.config.cdpPort, headless: this.config.headless });
    if (res.launched) {
      this.audit({ convId: null, category: "manual", action: "browser.launch", outcome: "ok", summary: `已启动浏览器（CDP ${this.config.cdpPort}）` });
    }
    return res;
  }

  async openLoginTab(): Promise<{ ok: boolean; url: string }> {
    const raw = this.config.urlMatch.trim();
    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw || "gemini.google.com/app"}`;
    await createTarget(this.config.cdpPort, url);
    this.audit({ convId: null, category: "manual", action: "browser.open_login", outcome: "ok", summary: `已打开登录页` });
    return { ok: true, url };
  }

  private scheduleUpdateCheck(initialMinDelayMs = 60_000): void {
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (!this.running || !this.config.update.autoCheck) return;
    const intervalMs = Math.max(1, this.config.update.intervalHours) * 3600_000;
    const elapsed = this.updateStatus.checkedAt ? Date.now() - this.updateStatus.checkedAt : intervalMs;
    const delayMs = elapsed >= intervalMs ? initialMinDelayMs : Math.max(initialMinDelayMs, intervalMs - elapsed);
    this.updateTimer = setTimeout(() => {
      this.updateTimer = null;
      if (!this.running || !this.config.update.autoCheck) return;
      if (shouldAutoCheckUpdate(this.config.update, this.updateStatus)) {
        void this.checkForUpdates({ manual: false }).finally(() => this.scheduleUpdateCheck(intervalMs));
      } else {
        this.scheduleUpdateCheck(intervalMs);
      }
    }, Math.min(delayMs, 2_147_000_000));
    this.updateTimer.unref?.();
  }

  async checkForUpdates({ manual = false }: { manual?: boolean } = {}): Promise<UpdateStatus> {
    if (this.updateCheckPromise) return this.updateCheckPromise;
    this.updateStatus = { ...this.updateStatus, checking: true, error: null };
    this.emitState();
    const job = (async () => {
      const result = await runUpdateCheck({
        currentVersion: this.version,
        repo: this.config.update.repo,
      });
      if (result.error) {
        this.updateStatus = {
          ...this.updateStatus,
          checking: false,
          checkedAt: result.checkedAt,
          error: result.error,
        };
      } else {
        this.updateStatus = result;
      }
      this.store.setKv("updateStatus", this.updateStatus);
      if (!result.error && result.hasUpdate && result.latestVersion && result.latestVersion !== this.lastNotifiedVersion) {
        this.lastNotifiedVersion = result.latestVersion;
        this.audit({
          convId: null,
          category: "system",
          action: "update.available",
          outcome: "info",
          summary: `检测到新版本 v${result.latestVersion}`,
        });
      } else if (manual) {
        this.audit({
          convId: null,
          category: "manual",
          action: "update.check",
          outcome: result.error ? "error" : "ok",
          summary: result.error
            ? `检查更新失败：${result.error}`
            : result.hasUpdate && result.latestVersion
            ? `发现新版本 v${result.latestVersion}`
            : `当前已是最新版本 v${this.version}`,
        });
      }
      this.emitState();
      return this.updateStatus;
    })();
    this.updateCheckPromise = job;
    try {
      return await job;
    } finally {
      this.updateCheckPromise = null;
    }
  }

  setGlobalModule(id: ModuleId, enabled: boolean): GwkConfig {
    const next = this.updateConfig({ modules: { ...this.config.modules, [id]: enabled } });
    this.audit({ convId: null, category: "system", action: `module.${id}`, outcome: "ok", summary: `全局模块 ${id} 已设为 ${enabled ? "开启" : "关闭"}` });
    return next;
  }

  setConversationModuleOverride(convId: string, id: ModuleId, value: boolean | null): void {
    if (!isValidConvId(convId)) throw new Error("无效的会话 ID");
    this.store.setModuleOverride(convId, id, value);
    const tid = this.actorsByConv.get(convId);
    if (tid && this.tabs.has(tid)) this.syncAgentFlags(this.tabs.get(tid)!).catch(() => {});
    this.audit({
      convId,
      category: "manual",
      action: `override.${id}`,
      outcome: "ok",
      summary: value === null ? `模块 ${id} 恢复跟随全局` : `模块 ${id} 覆盖为 ${value ? "开启" : "关闭"}`,
    });
    this.emitState();
  }

  patchConversation(convId: string, patch: { paused?: boolean; pinWatch?: boolean; modeOverride?: ConversationMode | null; goal?: string | null; wakeCommand?: string | null }): void {
    if (!isValidConvId(convId)) throw new Error("无效的会话 ID");
    const cur = this.store.getConversation(convId) ?? this.store.upsertConversation({ id: convId });
    const nextGoal = patch.goal === undefined
      ? cur.goal
      : patch.goal === null || !patch.goal.trim()
      ? null
      : { condition: patch.goal.trim(), wakeCommand: patch.wakeCommand ?? cur.goal?.wakeCommand ?? null, setAt: new Date().toISOString() };
    this.store.upsertConversation({
      id: convId,
      paused: patch.paused,
      pinWatch: patch.pinWatch,
      modeOverride: patch.modeOverride,
      goal: nextGoal,
    });
    this.audit({ convId, category: "manual", action: "conversation.patch", outcome: "ok", summary: `会话设置已更新` });
    this.emitState();
  }

  async manualReload(convId: string): Promise<boolean> {
    const actor = this.findActorByConv(convId);
    if (!actor) return false;
    await this.triggerReload(actor, "manual");
    return true;
  }

  async manualSend(convId: string, text: string): Promise<{ status: string; reason?: string }> {
    const actor = this.findActorByConv(convId);
    if (!actor) return { status: "blocked", reason: "tab-not-open" };
    const clean = text.trim();
    if (!clean) return { status: "blocked", reason: "empty-message" };
    const res = await sendExactTextViaCdp({
      session: actor.session,
      focusLease: this.focusLease,
      expectedUrl: actor.target.url,
      turnKey: `manual:${Date.now()}`,
      text: clean,
      source: "manual",
      persistJournal: () => {},
      echoPolls: 8,
      echoPollMs: 400,
    });
    this.audit({
      convId,
      category: "manual",
      action: "send",
      outcome: res.status === "sent" ? "ok" : res.status === "uncertain" ? "uncertain" : "blocked",
      summary: res.status === "sent" ? `已手动发送：${clean.slice(0, 60)}` : `手动发送 ${res.status}：${res.reason || ""}`,
    });
    this.emitState();
    return { status: res.status, reason: res.reason };
  }

  async manualOpenConversation(convId: string): Promise<{ ok: boolean; alreadyOpen: boolean }> {
    if (!isValidConvId(convId)) throw new Error("无效的会话 ID");
    const existing = this.findActorByConv(convId);
    if (existing) {
      if (!existing.runtime) this.seedInitialRuntime(existing, convId);
      this.emitState();
      return { ok: true, alreadyOpen: true };
    }
    if (this.openingConvs.has(convId)) return { ok: true, alreadyOpen: true };
    this.openingConvs.add(convId);
    try {
      const liveTargets = await listTargets(this.config.cdpPort, 4000).catch(() => [] as CdpTarget[]);
      const liveExisting = liveTargets.find((t) => convIdFromUrl(t.url, this.config.urlMatch) === convId);
      if (liveExisting?.webSocketDebuggerUrl) {
        if (!this.tabs.has(liveExisting.id)) {
          await this.attachActorBounded(liveExisting).catch(() => {});
        }
        const attached = this.tabs.get(liveExisting.id);
        if (attached && !attached.runtime) this.seedInitialRuntime(attached, convId);
        this.emitState();
        return { ok: true, alreadyOpen: true };
      }
      const anyTab = [...this.tabs.values()][0];
      const origin = anyTab ? (() => { try { return new URL(anyTab.target.url).origin; } catch { return "https://gemini.google.com"; } })() : "https://gemini.google.com";
      const url = buildConvUrl(convId, origin);
      const target = await createTarget(this.config.cdpPort, url);
      this.discoveryState.openedAt[convId] = Date.now();
      if (this.discoveryState.manualClosedAt) delete this.discoveryState.manualClosedAt[convId];
      this.store.setKv("discoveryState", this.discoveryState);
      this.store.upsertConversation({ id: convId, url });
      if (target.webSocketDebuggerUrl) {
        await this.attachActorBounded(target).catch(() => {});
        const attached = this.tabs.get(target.id);
        if (attached && !attached.runtime) this.seedInitialRuntime(attached, convId);
      }
      this.audit({ convId, category: "manual", action: "tab.open", outcome: "ok", summary: `已打开标签页 ${target.id.slice(0, 8)}` });
      this.emitState();
      return { ok: true, alreadyOpen: false };
    } finally {
      this.openingConvs.delete(convId);
    }
  }

  async manualCloseConversationTab(convId: string): Promise<boolean> {
    const actor = this.findActorByConv(convId);
    if (!actor) return false;
    await closeTarget(this.config.cdpPort, actor.target.id);
    this.detachActor(actor.target.id);
    if (!this.discoveryState.seenIds.includes(convId)) this.discoveryState.seenIds.push(convId);
    this.discoveryState.manualClosedAt = { ...(this.discoveryState.manualClosedAt || {}), [convId]: Date.now() };
    this.store.setKv("discoveryState", this.discoveryState);
    this.audit({ convId, category: "manual", action: "tab.close", outcome: "ok", summary: "已关闭浏览器标签页（云端会话历史保留）" });
    this.emitState();
    return true;
  }

  async triggerDiskCleanup(dry = true, convId: string | null = null): Promise<DiskCleanupResult> {
    const res = await cleanupRemoteData({ port: this.config.cdpPort, dry });
    this.audit({
      convId,
      category: "sandbox",
      action: dry ? "disk_cleanup.dry" : "disk_cleanup.run",
      outcome: dry ? (res.found ? "ok" : "info") : res.ok ? "ok" : "error",
      summary: dry
        ? (res.found ? "已定位远程代码执行数据删除按钮（dry-run）" : `未定位到删除按钮：${res.why || ""}`)
        : (res.ok ? "已清理远程代码执行数据" : `清理失败：${res.why || res.dialog || "unknown"}`),
      detail: res as unknown as Record<string, unknown>,
    });
    if (!dry && !res.ok && convId) {
      await this.escalate(convId, "DISK_CLEANUP_FAILED", `沙箱自动清理失败：${res.why || res.dialog || "unknown"}`);
    }
    return res;
  }

  async captureScreenshot(convId: string, force = false): Promise<string | null> {
    const actor = this.findActorByConv(convId);
    const outPath = path.join(this.screenshotDir, `${convId}.png`);
    if (!actor) return fs.existsSync(outPath) ? outPath : null;
    if (!force && fs.existsSync(outPath) && Date.now() - actor.lastShotAt < 8000) return outPath;
    try {
      const png = await actor.session.screenshotPng(12000);
      fs.writeFileSync(outPath, png);
      actor.lastShotAt = Date.now();
      return outPath;
    } catch {
      return fs.existsSync(outPath) ? outPath : null;
    }
  }

  async captureDiagnostics(convId?: string | null, { probeMenu = false }: { probeMenu?: boolean } = {}): Promise<DiagnosticsSnapshot[]> {
    const list = convId ? [this.findActorByConv(convId)].filter(Boolean) as TabActor[] : [...this.tabs.values()];
    const out: DiagnosticsSnapshot[] = [];
    for (const actor of list) {
      try {
        const diag = await actor.session.eval<Omit<DiagnosticsSnapshot, "convId" | "tabId" | "openStreams" | "capturedAt">>(
          "window.__gwkAgent && window.__gwkAgent.diagnostics ? window.__gwkAgent.diagnostics() : null",
          6000,
        );
        if (!diag) continue;
        if (probeMenu && !diag.busy) {
          const menuProbe = await this.probeActorModelMenu(actor);
          if (menuProbe) {
            diag.mode = menuProbe.mode;
            diag.modeSignals = { ...diag.modeSignals, modelMenuProbe: menuProbe };
          }
        }
        out.push({
          ...diag,
          convId: actor.convId,
          tabId: actor.target.id,
          openStreams: actor.netOpen.size,
          capturedAt: Date.now(),
        });
      } catch {}
    }
    return out;
  }

  private async probeActorModelMenu(actor: TabActor): Promise<{ mode: ConversationMode; reason: string; items: string[]; unloaded: boolean; at: number } | null> {
    return this.focusLease.withFocus(async () => {
      try {
        const res = await actor.session.eval<{ ok?: boolean; mode?: ConversationMode; reason?: string; unloaded?: boolean; items?: string[] }>(
          "window.__gwkAgent && window.__gwkAgent.probeModelMenu ? window.__gwkAgent.probeModelMenu() : null",
          6000,
        );
        if (!res || !res.ok) return null;
        const info = {
          mode: (res.mode || "unknown") as ConversationMode,
          reason: res.reason || "model-menu-probe",
          items: Array.isArray(res.items) ? res.items : [],
          unloaded: !!res.unloaded,
          at: Date.now(),
        };
        actor.probedMode = info;
        if (actor.convId) {
          this.audit({
            convId: actor.convId,
            category: "health",
            action: "mode.probe_menu",
            outcome: info.unloaded ? "blocked" : "ok",
            summary: info.unloaded
              ? `模型菜单未加载出来（可能网络问题）：${info.reason}`
              : `模型菜单判定为 ${info.mode}（${info.items.join(" / ")}）`,
          });
        }
        return info;
      } catch {
        return null;
      }
    });
  }

  getSnapshot(): DaemonSnapshot {
    const convMap = new Map<string, ConversationRuntime>();
    for (const meta of this.store.listConversations()) {
      const effective = resolveEffectiveModules(this.config, meta.overrides);
      convMap.set(meta.id, {
        id: meta.id,
        title: meta.title || meta.id,
        url: meta.url,
        tabId: null,
        open: false,
        pinned: meta.pinned,
        pinWatch: meta.pinWatch,
        paused: meta.paused,
        mode: meta.modeOverride ?? "unknown",
        modeOverride: meta.modeOverride,
        modeReason: meta.modeOverride ? "manual-override" : "closed",
        status: meta.paused ? "paused" : "closed",
        busy: false,
        taskMode: meta.modeOverride === "task",
        hasComposer: false,
        loginLost: false,
        pendingAllows: 0,
        approvedCount: 0,
        choiceCount: 0,
        breakDismissCount: 0,
        responses: 0,
        lastResponseDone: null,
        lastResponsePreview: "",
        openStreams: 0,
        domSilentSec: 0,
        silentSec: 0,
        reloads: 0,
        reloadsLastHour: this.store.getReloadTimestamps(meta.id, Date.now() - 3600_000).length,
        viewBlockedReason: null,
        turnNotice: null,
        lastContinueAt: null,
        lastContinueOutcome: null,
        lastClassification: null,
        lastError: null,
        memoryMb: null,
        effectiveModules: effective,
        overrides: meta.overrides,
        goal: meta.goal,
        updatedAt: meta.lastSeenAt,
      });
    }
    let totalMem = 0;
    let hasMem = false;
    for (const actor of this.tabs.values()) {
      if (actor.memoryMb !== null) {
        totalMem += actor.memoryMb;
        hasMem = true;
      }
      if (actor.convId && actor.runtime) {
        const base = convMap.get(actor.convId);
        if (base) {
          convMap.set(actor.convId, {
            ...actor.runtime,
            pinned: base.pinned,
            pinWatch: base.pinWatch,
            paused: base.paused,
            modeOverride: base.modeOverride,
            mode: base.modeOverride ?? actor.detectedMode ?? actor.runtime.mode,
            modeReason: base.modeOverride ? "manual-override" : (actor.detectedModeReason ?? actor.runtime.modeReason),
            overrides: base.overrides,
            goal: base.goal,
            effectiveModules: base.effectiveModules,
            status: base.paused
              ? "paused"
              : actor.runtime.status === "paused"
              ? (actor.runtime.loginLost ? "login_lost" : actor.runtime.pendingAllows > 0 ? "waiting_allow" : actor.runtime.busy ? "busy" : "ok")
              : actor.runtime.status,
          });
        } else {
          convMap.set(actor.convId, actor.runtime);
        }
      }
    }
    const conversations = [...convMap.values()].sort((a, b) =>
      Number(b.open) - Number(a.open) || Number(b.pinWatch) - Number(a.pinWatch) || b.updatedAt - a.updatedAt,
    );
    return {
      version: this.version,
      startedAt: this.startedAt,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      cdpConnected: this.cdpConnected,
      cdpPort: this.config.cdpPort,
      openTabs: conversations.filter((c) => c.open).length,
      maxOpenTabs: this.config.thresholds.maxOpenTabs,
      totalMemoryMb: hasMem ? Math.round(totalMem) : null,
      lastDiscoveryAt: this.lastDiscoveryAt,
      update: this.updateStatus,
      config: this.config,
      conversations,
      recentAudit: this.store.listAudit({ limit: 80 }),
    };
  }

  private findActorByConv(convId: string): TabActor | null {
    const tid = this.actorsByConv.get(convId);
    if (tid && this.tabs.has(tid)) return this.tabs.get(tid)!;
    for (const a of this.tabs.values()) {
      if (a.convId === convId) return a;
    }
    return null;
  }

  private scheduleLoop(delayMs = this.config.pollMs): void {
    if (!this.running) return;
    this.pollTimer = setTimeout(() => {
      if (!this.running) return;
      const run = this.cycle()
        .catch((e) => {
          if (this.running) {
            this.audit({ convId: null, category: "system", action: "cycle.error", outcome: "error", summary: String((e as Error)?.message || e) });
          }
        })
        .finally(() => {
          this.activeCycle = null;
          if (this.running) this.scheduleLoop(this.config.pollMs);
        });
      this.activeCycle = run;
    }, delayMs);
  }

  private async cycle(): Promise<void> {
    const ver = await fetchCdpVersion(this.config.cdpPort, 3000);
    if (!ver) {
      if (this.cdpConnected) {
        this.cdpConnected = false;
        this.emitState();
      }
      return;
    }
    this.cdpConnected = true;

    const allTargets = await listTargets(this.config.cdpPort, 5000);
    const matching = allTargets.filter((t) => t.url && t.url.includes(this.config.urlMatch));
    const aliveIds = new Set(matching.map((t) => t.id));

    for (const tid of [...this.tabs.keys()]) {
      if (!aliveIds.has(tid)) this.detachActor(tid);
    }

    const toAttach = matching.filter((t) => !this.tabs.has(t.id) && t.webSocketDebuggerUrl);
    for (const t of matching) {
      if (this.tabs.has(t.id)) this.tabs.get(t.id)!.target = t;
    }
    if (toAttach.length > 0) {
      await Promise.allSettled(toAttach.map((t) => this.attachActorBounded(t)));
    }

    // Per-tab isolated async ticks with timeout guard.
    await Promise.allSettled([...this.tabs.values()].map((actor) => this.runTabTick(actor)));

    // Discovery + strict single-tab dedupe + memory reclaim.
    const intervalMs = Math.max(5000, this.config.thresholds.discoveryIntervalSec * 1000);
    if (!this.lastDiscoveryAt || Date.now() - this.lastDiscoveryAt >= intervalMs) {
      await this.runDiscoveryAndReclaim(matching);
    }

    this.emitState();
  }

  private async attachActorBounded(target: CdpTarget, timeoutMs = 8000): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.attachActor(target),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("attach-timeout")), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private seedInitialRuntime(actor: TabActor, convId: string): void {
    const nowMs = Date.now();
    const meta = this.store.getConversation(convId) ?? this.store.upsertConversation({ id: convId, url: actor.target.url, now: nowMs });
    const eff = this.effectiveFor(convId);
    actor.convId = convId;
    if (!actor.boundConvId) actor.boundConvId = convId;
    this.actorsByConv.set(convId, actor.target.id);
    actor.runtime = {
      id: meta.id,
      title: meta.title || meta.id,
      url: actor.target.url,
      tabId: actor.target.id,
      open: true,
      pinned: meta.pinned,
      pinWatch: meta.pinWatch,
      paused: meta.paused,
      mode: meta.modeOverride ?? "unknown",
      modeOverride: meta.modeOverride,
      modeReason: meta.modeOverride ? "manual-override" : "loading",
      status: meta.paused ? "paused" : "ok",
      busy: false,
      taskMode: false,
      hasComposer: false,
      loginLost: false,
      pendingAllows: 0,
      approvedCount: 0,
      choiceCount: 0,
      breakDismissCount: 0,
      responses: 0,
      lastResponseDone: null,
      lastResponsePreview: "",
      openStreams: actor.netOpen.size,
      domSilentSec: 0,
      silentSec: 0,
      reloads: this.store.getReloadTimestamps(meta.id, 0).length,
      reloadsLastHour: this.store.getReloadTimestamps(meta.id, nowMs - 3600_000).length,
      viewBlockedReason: actor.viewBlockedReason,
      turnNotice: null,
      lastContinueAt: null,
      lastContinueOutcome: null,
      lastClassification: null,
      lastError: null,
      memoryMb: actor.memoryMb,
      effectiveModules: eff,
      overrides: meta.overrides,
      goal: meta.goal,
      updatedAt: nowMs,
    };
  }

  private async attachActor(target: CdpTarget): Promise<void> {
    const session = await CdpSession.connect(target.webSocketDebuggerUrl!, {
      connectTimeoutMs: 4000,
      defaultTimeoutMs: Math.max(5000, this.config.thresholds.tickTimeoutMs - 5000),
    });
    try {
      await Promise.all([
        session.send("Page.enable", {}, 4000).catch(() => {}),
        session.send("Runtime.enable", {}, 4000).catch(() => {}),
        session.send("Network.enable", {}, 4000).catch(() => {}),
        session.send("Performance.enable", {}, 4000).catch(() => {}),
        session.send("Emulation.setFocusEmulationEnabled", { enabled: true }, 4000).catch(() => {}),
        session.send("Page.setWebLifecycleState", { state: "active" }, 4000).catch(() => {}),
        session.send("Page.addScriptToEvaluateOnNewDocument", { source: this.pageAgentScript }, 4000).catch(() => {}),
      ]);
      await session.eval(this.pageAgentScript, 4000).catch(() => {});
    } catch (e) {
      session.close();
      throw e;
    }

    const convId = convIdFromUrl(target.url, this.config.urlMatch);
    const actor: TabActor = {
      target,
      session,
      convId,
      boundConvId: convId,
      ticking: false,
      lastActivityAt: Date.now(),
      lastApproved: 0,
      lastChoices: 0,
      lastBreaks: 0,
      skeletonSinceMs: 0,
      viewBlockedReason: null,
      viewBlockedSinceMs: 0,
      noticeKey: null,
      noticeStableTicks: 0,
      lastWakeKickAt: 0,
      wakeAttempts: 0,
      attachedAt: Date.now(),
      lastReloadAt: 0,
      lastBudgetAuditAt: 0,
      respChangedAt: new Map(),
      respCache: new Map(),
      netArmed: false,
      netOpen: new Map(),
      netLastAt: Date.now(),
      diskFullAt: 0,
      diskReason: null,
      lastDiskCleanupAt: 0,
      cleaningDisk: false,
      lastDriveGrantAt: 0,
      allowTimestamps: [],
      lastHighAllowAlertAt: 0,
      memoryMb: null,
      lastMemAt: 0,
      lastShotAt: 0,
      probedMode: null,
      runtime: null,
      unsubNet: [],
    };

    actor.unsubNet.push(
      session.on("Network.requestWillBeSent", (p) => {
        const req = p.request as { url?: string } | undefined;
        if (p.type === "Document") {
          actor.netOpen.clear();
        }
        if (req?.url && TASK_STREAM_URL_RE.test(req.url)) {
          actor.everSawTask = true;
        }
        if (req?.url && STREAM_URL_RE.test(req.url)) {
          const ts = Date.now();
          actor.netArmed = true;
          actor.netOpen.set(String(p.requestId || ""), ts);
          actor.netLastAt = ts;
        }
      }),
      session.on("Network.dataReceived", (p) => {
        const id = String(p.requestId || "");
        if (actor.netOpen.has(id)) {
          const ts = Date.now();
          actor.netOpen.set(id, ts);
          actor.netLastAt = ts;
        }
      }),
      session.on("Network.eventSourceMessageReceived", () => {
        actor.netLastAt = Date.now();
      }),
      session.on("Network.loadingFinished", (p) => {
        const id = String(p.requestId || "");
        if (actor.netOpen.delete(id)) actor.netLastAt = Date.now();
      }),
      session.on("Network.loadingFailed", (p) => {
        const id = String(p.requestId || "");
        if (actor.netOpen.delete(id)) actor.netLastAt = Date.now();
      }),
    );

    this.tabs.set(target.id, actor);
    if (convId) {
      if (!this.actorsByConv.has(convId)) this.actorsByConv.set(convId, target.id);
      this.seedInitialRuntime(actor, convId);
    }
    await this.syncAgentFlags(actor).catch(() => {});
  }

  private detachActor(targetId: string): void {
    const actor = this.tabs.get(targetId);
    if (!actor) return;
    actor.unsubNet.forEach((fn) => fn());
    actor.session.close();
    this.tabs.delete(targetId);
    if (actor.convId && this.actorsByConv.get(actor.convId) === targetId) {
      this.actorsByConv.delete(actor.convId);
    }
  }

  private effectiveFor(convId: string | null): Record<ModuleId, boolean> {
    if (!convId) return resolveEffectiveModules(this.config, {});
    const meta = this.store.getConversation(convId);
    if (meta?.paused) {
      const off = {} as Record<ModuleId, boolean>;
      for (const k of Object.keys(this.config.modules) as ModuleId[]) off[k] = false;
      return off;
    }
    return resolveEffectiveModules(this.config, meta?.overrides || {});
  }

  private async syncAgentFlags(actor: TabActor): Promise<void> {
    const eff = this.effectiveFor(actor.convId);
    await actor.session.eval(
      `(() => { const a = window.__gwkAgent; if (!a) return false; a.autoAllow = ${JSON.stringify(eff["approval.autoAllow"])}; a.choiceCard = ${JSON.stringify(eff["approval.choiceCard"])}; a.breakDismiss = ${JSON.stringify(eff["health.breakDismiss"])}; a.continueText = ${JSON.stringify(this.config.continueText)}; if (a.autoAllow) a.clickAllow(); if (a.choiceCard) a.clickChoice(); if (a.breakDismiss) a.dismissBreakReminder(); return true; })()`,
      5000,
    );
  }

  private async runTabTick(actor: TabActor): Promise<void> {
    if (actor.ticking) return;
    actor.ticking = true;
    const timeoutMs = Math.max(5000, this.config.thresholds.tickTimeoutMs);
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.tickActor(actor),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error("tick-timeout") as Error & { code: string };
            err.code = "CDP_TIMEOUT";
            reject(err);
          }, timeoutMs);
        }),
      ]);
      actor.consecutiveTimeouts = 0;
    } catch (e) {
      const eff = this.effectiveFor(actor.convId);
      if (isHungRendererError(e) && eff["health.hungRendererReload"]) {
        actor.consecutiveTimeouts = (actor.consecutiveTimeouts || 0) + 1;
        const nowMs = Date.now();
        const convId = actor.convId || actor.boundConvId;
        if (!convId) return; // Never hung-renderer reload bare /app landing tabs.
        const recent = this.store.getReloadTimestamps(convId, nowMs - 3600_000);
        const gate = canReload(recent, nowMs, this.config.thresholds.maxReloadsPerHour, this.config.thresholds.reloadCooldownMin);
        const globalReady = nowMs - this.lastGlobalHungReloadAt >= 20_000;
        // Require 2 consecutive timeouts, honor per-tab budget/cooldown, and pace global reloads so host spikes cannot cause reload storms.
        if (actor.consecutiveTimeouts >= 2 && gate.allowed && globalReady) {
          actor.consecutiveTimeouts = 0;
          this.lastGlobalHungReloadAt = nowMs;
          await this.triggerReload(actor, "hung-renderer").catch(() => {});
        }
      }
    } finally {
      if (timer) clearTimeout(timer);
      actor.ticking = false;
    }
  }

  private async tickActor(actor: TabActor): Promise<void> {
    const nowMs = Date.now();
    const snap = await actor.session.eval<PageSnap | null>("window.__gwkAgent && window.__gwkAgent.snapshot ? window.__gwkAgent.snapshot(true) : null");
    if (!snap) {
      await actor.session.eval(this.pageAgentScript).catch(() => {});
      return;
    }

    const convId = convIdFromUrl(snap.url, this.config.urlMatch);
    const meta = convId ? (this.store.getConversation(convId) ?? this.store.upsertConversation({ id: convId, url: snap.url, now: nowMs })) : null;
    const eff = this.effectiveFor(actor.boundConvId || convId);

    // Tab drift recovery: only treat real http(s) navigations off the bound conversation as drift.
    // Never redirect during transient about:blank / empty loading states, and preserve the tab origin.
    let snapOrigin = "https://gemini.google.com";
    let isHttpNav = false;
    try {
      const parsed = new URL(snap.url);
      isHttpNav = parsed.protocol === "http:" || parsed.protocol === "https:";
      if (isHttpNav) snapOrigin = parsed.origin;
    } catch {}
    if (actor.boundConvId && isHttpNav && convId !== actor.boundConvId) {
      if (eff["health.tabDriftRecovery"] && !(meta?.paused)) {
        const plan = planDriftRecovery(actor.drift, nowMs);
        actor.drift = plan.nextState;
        if (plan.action === "navigate") {
          const targetUrl = buildConvUrl(actor.boundConvId, snapOrigin);
          this.audit({ convId: actor.boundConvId, category: "health", action: "tab.drift_recover", outcome: "ok", summary: `标签漂移至 ${snap.url}，正在回跳（第 ${plan.nextState.attempts} 次）` });
          await actor.session.send("Page.navigate", { url: targetUrl }).catch(() => {});
        } else if (plan.action === "give_up") {
          await this.escalate(actor.boundConvId, "TAB_DRIFT_GIVE_UP", `标签页漂离原会话超过上限：${snap.url}`);
        }
      }
      return;
    }

    if (!convId) {
      // Bare /app tab: still capture sidebar items for discovery.
      const sb = await actor.session.eval<{ strategy: string; items: SidebarItem[] }>("window.__gwkAgent && window.__gwkAgent.sidebar ? window.__gwkAgent.sidebar() : { strategy: 'none', items: [] }").catch(() => null);
      if (sb && sb.items?.length) {
        this.lastSidebar = sb.items;
        this.lastSidebarStrategy = sb.strategy;
      }
      return;
    }

    actor.drift = undefined;
    actor.convId = convId;
    if (!actor.boundConvId) actor.boundConvId = convId;
    this.actorsByConv.set(convId, actor.target.id);
    await this.syncAgentFlags(actor).catch(() => {});

    // Record counters from page-agent.
    if (snap.approved > actor.lastApproved) {
      const diff = snap.approved - actor.lastApproved;
      actor.lastApproved = snap.approved;
      actor.lastActivityAt = nowMs;
      for (let k = 0; k < diff; k++) actor.allowTimestamps.push(nowMs);
      this.audit({ convId, category: "approval", action: "allow.click", outcome: "ok", summary: `已自动批准 ${diff} 次操作（累计 ${snap.approved}）` });

      // Detect high-frequency Allow bursts (e.g. Gemini falling back to third-party RPC instead of Drive Bus).
      const burstWinMs = Math.max(1, this.config.thresholds.highAllowBurstMin) * 60_000;
      actor.allowTimestamps = actor.allowTimestamps.filter((ts) => nowMs - ts < burstWinMs);
      if (
        this.config.thresholds.highAllowBurstCount > 0 &&
        actor.allowTimestamps.length >= this.config.thresholds.highAllowBurstCount &&
        nowMs - actor.lastHighAllowAlertAt >= Math.max(burstWinMs, 10 * 60_000)
      ) {
        actor.lastHighAllowAlertAt = nowMs;
        const msg = `${this.config.thresholds.highAllowBurstMin} 分钟内已连续自动批准 ${actor.allowTimestamps.length} 次，疑似频繁触发外部 RPC 弹窗（可检查是否改走 Drive 总线或提供授权）`;
        this.audit({ convId, category: "supervision", action: "allow.burst", outcome: "info", summary: msg });
        void this.escalate(convId, "HIGH_ALLOW_RATE", msg);
      }
    }
    if (snap.choices > actor.lastChoices) {
      actor.lastChoices = snap.choices;
      actor.lastActivityAt = nowMs;
      this.audit({ convId, category: "approval", action: "choice.submit", outcome: "ok", summary: `已提交方案选择卡：${snap.lastChoice || ""}` });
    }
    if (snap.breaksDismissed > actor.lastBreaks) {
      actor.lastBreaks = snap.breaksDismissed;
      actor.lastActivityAt = nowMs;
      this.audit({ convId, category: "health", action: "break.dismiss", outcome: "ok", summary: "已自动关闭「休息一下」提示" });
    }

    // Read lightweight JS heap memory every 30s.
    if (nowMs - actor.lastMemAt >= 30_000) {
      actor.lastMemAt = nowMs;
      try {
        const perf = await actor.session.send("Performance.getMetrics", {}, 4000);
        const metrics = (perf.metrics || []) as { name: string; value: number }[];
        const heap = metrics.find((m) => m.name === "JSHeapUsedSize");
        if (heap) actor.memoryMb = Math.round(heap.value / (1024 * 1024));
      } catch {}
    }

    // Track skeleton (missing composer without login prompt).
    if (!snap.hasBox && !snap.loginLost && !snap.busy) {
      if (!actor.skeletonSinceMs) actor.skeletonSinceMs = nowMs;
    } else {
      actor.skeletonSinceMs = 0;
    }

    if (snap.domSilentMs < 8000) actor.lastActivityAt = nowMs;

    // Clear stale stream handles if document changed or a stream went completely silent for >20 min.
    if (snap.documentId && actor.lastDocumentId && actor.lastDocumentId !== snap.documentId) {
      actor.netOpen.clear();
      actor.netArmed = false;
    }
    if (snap.documentId) actor.lastDocumentId = snap.documentId;
    for (const [reqId, lastAt] of actor.netOpen) {
      if (nowMs - lastAt > 20 * 60_000) actor.netOpen.delete(reqId);
    }

    // Fetch identity check (allow turn-level inline alerts when continuation or classifier is enabled).
    const allowTurnErr = eff["continue.errorPattern"] || eff["supervision.llmClassifier"];
    const idCheck = await actor.session.eval<{ ok: boolean; reason: string; documentId: string }>(
      `window.__gwkAgent.conversationIdentity(${JSON.stringify(snap.url)}, { allowTurnError: ${JSON.stringify(allowTurnErr)} })`,
    ).catch(() => ({ ok: false, reason: "identity-error", documentId: "" }));

    if (!idCheck.ok) {
      if (actor.viewBlockedReason !== idCheck.reason) {
        actor.viewBlockedReason = idCheck.reason;
        actor.viewBlockedSinceMs = nowMs;
      }
      if (
        shouldWakeViewBlocked({
          viewBlockedReason: actor.viewBlockedReason,
          viewBlockedSinceMs: actor.viewBlockedSinceMs,
          nowMs,
          lastWakeAt: actor.lastWakeKickAt || 0,
          wakeAttempts: actor.wakeAttempts || 0,
        })
      ) {
        actor.lastWakeKickAt = nowMs;
        actor.wakeAttempts = (actor.wakeAttempts || 0) + 1;
        await this.wakeStalledTab(actor, idCheck.reason);
      }
    } else {
      actor.viewBlockedReason = null;
      actor.viewBlockedSinceMs = 0;
      actor.lastWakeKickAt = 0;
      actor.wakeAttempts = 0;
    }

    // Detect stale conversation panes using the tab's OWN sidebar row (never another tab's cached sidebar).
    let sidebarSelfRunning: boolean | null = null;
    let sidebarSelfFlagged: boolean | null = null;
    if (idCheck.ok && snap.domSilentMs >= 55_000 && actor.netOpen.size === 0) {
      const selfRow = await actor.session
        .eval<{ running: boolean; needsAction: boolean } | null>(
          `(() => { const sb = window.__gwkAgent && window.__gwkAgent.sidebar ? window.__gwkAgent.sidebar() : null; const row = sb && sb.items ? sb.items.find((x) => x.id === ${JSON.stringify(convId)}) : null; return row ? { running: !!row.running, needsAction: !!row.needsAction } : null; })()`,
          4000,
        )
        .catch(() => null);
      if (selfRow) {
        sidebarSelfRunning = selfRow.running;
        sidebarSelfFlagged = selfRow.needsAction;
      }
    }
    const hasStaleMismatch =
      idCheck.ok &&
      ((snap.busy && sidebarSelfRunning === false) || (sidebarSelfFlagged === true && snap.pending === 0));
    if (hasStaleMismatch) {
      if (!actor.staleMismatchSinceMs) actor.staleMismatchSinceMs = nowMs;
    } else {
      actor.staleMismatchSinceMs = 0;
    }

    // Evaluate health self-healing reloads (NEVER gated behind supervision!).
    const recentReloads = this.store.getReloadTimestamps(convId, nowMs - 3600_000);
    const detectedMode: ConversationMode = snap.mode !== "unknown" ? snap.mode : (actor.probedMode?.mode ?? "unknown");
    const detectedModeReason = snap.mode !== "unknown" ? snap.modeReason : (actor.probedMode?.reason ?? snap.modeReason);
    actor.detectedMode = detectedMode;
    actor.detectedModeReason = detectedModeReason;
    const effectiveMode: ConversationMode = meta?.modeOverride ?? detectedMode;
    const effectiveModeReason = meta?.modeOverride ? "manual-override" : detectedModeReason;
    if (snap.taskMode || effectiveMode === "task") actor.everSawTask = true;
    let effectiveTaskMode = meta?.modeOverride === "chat" ? false : (snap.taskMode || actor.everSawTask === true);
    const reloadDecision = evaluateHealthReload({
      enabled: eff,
      thresholds: this.config.thresholds,
      nowMs,
      busy: snap.busy,
      taskMode: effectiveTaskMode,
      hasComposer: snap.hasBox,
      loginLost: snap.loginLost,
      domSilentMs: snap.domSilentMs,
      silentMs: nowMs - actor.lastActivityAt,
      netArmed: actor.netArmed,
      openStreams: actor.netOpen.size,
      netSilentMs: nowMs - actor.netLastAt,
      skeletonSinceMs: actor.skeletonSinceMs,
      viewBlockedReason: actor.viewBlockedReason,
      viewBlockedSinceMs: actor.viewBlockedSinceMs,
      wakeAttempts: actor.wakeAttempts || 0,
      responses: snap.responseCount,
      pendingAllows: snap.pending,
      sidebarSelfRunning,
      sidebarSelfFlagged,
      staleMismatchSinceMs: actor.staleMismatchSinceMs,
      recentReloadTs: recentReloads,
    });
    if (reloadDecision.budgetExhausted && nowMs - (actor.lastBudgetAuditAt || 0) >= 15 * 60_000) {
      actor.lastBudgetAuditAt = nowMs;
      const msg = "标签页已达每小时自动刷新上限，暂停自动刷新以避免刷新风暴（需人工检查）";
      this.audit({ convId, category: "health", action: "tab.reload_blocked", outcome: "blocked", summary: msg });
      void this.escalate(convId, "RELOAD_BUDGET_EXHAUSTED", msg);
    }
    if (reloadDecision.shouldReload && reloadDecision.reason) {
      if (
        meta?.modeOverride !== "chat" &&
        !effectiveTaskMode &&
        (reloadDecision.reason === "net-stall" || reloadDecision.reason === "silent-busy")
      ) {
        const hasTaskShell = await actor.session
          .eval<boolean>(
            "Boolean(document.querySelector('crust-task, remy-plan-pill, remy-goal-status-badge, remy-confirmation-card-v2, remy-subagents-status-row, remy-output-artifact-card'))",
            4000,
          )
          .catch(() => false);
        if (hasTaskShell) {
          actor.everSawTask = true;
          effectiveTaskMode = true;
        } else {
          await this.triggerReload(actor, reloadDecision.reason);
          return;
        }
      } else {
        await this.triggerReload(actor, reloadDecision.reason);
        return;
      }
    }

    // Login lost notification.
    if (snap.loginLost) {
      this.updateActorRuntime(actor, snap, meta!, eff, effectiveMode, effectiveModeReason, effectiveTaskMode, "login_lost");
      await this.escalate(convId, "LOGIN_LOST", "页面要求重新登录 Google 账号");
      return;
    }

    // Fetch updated response texts only for responses that changed.
    let lastPreview = "";
    const lastIdx = snap.responses.length - 1;
    if (idCheck.ok) {
      for (const rs of snap.responses) {
        const cached = actor.respCache.get(rs.key);
        if (!cached || cached.textHash !== rs.textHash || cached.done !== rs.done) {
          const fetched = await actor.session.eval<{ text: string; textHash: string; done: boolean } | null>(
            `window.__gwkAgent.fetchResponse(${rs.idx})`,
          ).catch(() => null);
          if (fetched) {
            actor.respCache.set(rs.key, fetched);
            actor.respChangedAt.set(rs.key, nowMs);
            actor.lastActivityAt = nowMs;
          }
        }
      }
      if (lastIdx >= 0) {
        const lr = actor.respCache.get(snap.responses[lastIdx].key);
        lastPreview = (lr?.text || "").replace(/\r\n/g, "\n").replace(/\n{2,}/g, "\n").trim().slice(0, 220);
      }
    }

    // Track inline turn notice stability (2 ticks required before acting).
    const nKey = snap.turnNotice?.key || null;
    if (nKey && actor.noticeKey === nKey) actor.noticeStableTicks++;
    else {
      actor.noticeKey = nKey;
      actor.noticeStableTicks = nKey ? 1 : 0;
    }

    // Reconcile any in-flight reconciling turns FIRST (never blind re-click!).
    await this.reconcileActiveTurns(actor, convId, snap);

    // Handle active turn actions when settled and not paused/busy/awaiting approval.
    if (idCheck.ok && !meta?.paused && !snap.busy && snap.pending === 0) {
      await this.processSettledTurn(actor, convId, snap, eff, meta?.goal?.condition ?? null);
    }

    // Execute queued disk cleanup after grace period & cooldown.
    if (eff["sandbox.diskCleanup"] && actor.diskFullAt > 0 && !actor.cleaningDisk) {
      const graceMs = this.config.thresholds.diskGraceMin * 60_000;
      const cooldownMs = this.config.thresholds.diskCooldownMin * 60_000;
      const lastAny = Math.max(actor.lastDiskCleanupAt, this.lastDiskGlobalAt);
      if (nowMs - actor.diskFullAt >= graceMs && nowMs - lastAny >= cooldownMs) {
        actor.cleaningDisk = true;
        actor.diskFullAt = 0;
        actor.lastDiskCleanupAt = nowMs;
        this.lastDiskGlobalAt = nowMs;
        this.triggerDiskCleanup(false, convId).finally(() => { actor.cleaningDisk = false; });
      }
    }

    const recentStatus = this.store.listTurnsByState(convId, ["uncertain"]).length > 0
      ? "uncertain"
      : meta?.paused
      ? "paused"
      : actor.viewBlockedReason
      ? "view_blocked"
      : snap.pending > 0
      ? "waiting_allow"
      : snap.busy
      ? "busy"
      : "ok";

    this.updateActorRuntime(actor, snap, meta!, eff, effectiveMode, effectiveModeReason, effectiveTaskMode, recentStatus, lastPreview);
  }

  private async reconcileActiveTurns(actor: TabActor, convId: string, snap: PageSnap): Promise<void> {
    const active = this.store.listTurnsByState(convId, ["reconciling"]);
    for (const rec of active) {
      const nowMs = Date.now();
      if (nowMs - rec.updatedAt < this.config.thresholds.reconcileIntervalMs) continue;
      if (!rec.journalJson) {
        this.store.upsertTurn({ ...rec, state: "uncertain", lastError: "missing-journal", updatedAt: nowMs });
        await this.escalate(convId, "SEND_UNCERTAIN", `发送回执缺失 journal，已停止自动重试（${rec.turnKey}）`);
        continue;
      }
      const journal = JSON.parse(rec.journalJson) as ContinueJournal;
      const res = await reconcileContinueDelivery(actor.session, snap.url, journal, this.config.continueText);
      if (res.status === "sent") {
        this.store.upsertTurn({ ...rec, state: "sent", lastError: null, updatedAt: nowMs });
        this.audit({ convId, category: "continue", action: "continue.reconciled", outcome: "ok", summary: "只读对账确认「继续」已发出" });
      } else if (res.status === "superseded") {
        this.store.upsertTurn({ ...rec, state: "superseded", lastError: res.reason || null, updatedAt: nowMs });
        this.audit({ convId, category: "continue", action: "continue.superseded", outcome: "info", summary: `对账发现回合已变化，作废本次续跑（${res.reason || ""}）` });
      } else if (rec.reconcileChecks + 1 >= this.config.thresholds.reconcileMaxChecks) {
        // Terminal uncertain state: stops automatic retry loops cleanly.
        this.store.upsertTurn({
          ...rec,
          state: "uncertain",
          reconcileChecks: rec.reconcileChecks + 1,
          lastError: res.reason || "reconcile-limit-reached",
          updatedAt: nowMs,
        });
        this.audit({ convId, category: "continue", action: "continue.uncertain", outcome: "uncertain", summary: `发送结果不确定，已停止自动重试（请人工确认）：${res.reason || ""}` });
        await this.escalate(convId, "SEND_UNCERTAIN", `自动发送「继续」回执未确认，已停止重试（${res.reason || ""}）`);
      } else {
        this.store.upsertTurn({
          ...rec,
          reconcileChecks: rec.reconcileChecks + 1,
          lastError: res.reason || null,
          updatedAt: nowMs,
        });
      }
    }
  }

  private async processSettledTurn(
    actor: TabActor,
    convId: string,
    snap: PageSnap,
    eff: Record<ModuleId, boolean>,
    goalCondition: string | null,
  ): Promise<void> {
    const nowMs = Date.now();
    const settleMs = Math.max(1000, this.config.thresholds.settleMs);

    // 1) Inline turn error notice (e.g. "Gemini 目前无法回答。请稍后重试。").
    const maxAttempts = Math.max(1, Math.floor(this.config.thresholds.maxSendAttempts || 5));
    if (snap.turnNotice && actor.noticeStableTicks >= 2) {
      const turnKey = snap.turnNotice.key;
      const existing = this.store.getTurn(convId, turnKey);
      const retryNotice = canRetryPreClickFailure(existing, { nowMs, maxAttempts });
      if (!existing || retryNotice) {
        const matchedErr = eff["continue.errorPattern"] ? matchRetryableError(snap.turnNotice.text, this.config.errorPatterns) : null;
        if (matchedErr) {
          await this.executeContinue(actor, convId, snap, turnKey, "error_pattern", null, snap.turnNotice.key, existing);
          return;
        }
        if (!existing && eff["supervision.llmClassifier"]) {
          this.enqueueClassify(actor, convId, snap, turnKey, snap.turnNotice.text, true, null, snap.turnNotice.key, goalCondition);
          return;
        }
      }
    }

    // 2) Latest settled model-response.
    if (!snap.responses.length) return;
    const latest = snap.responses[snap.responses.length - 1];
    const cached = actor.respCache.get(latest.key);
    if (!cached) return;
    const changedAt = actor.respChangedAt.get(latest.key) || nowMs;
    const isSettled = latest.done || nowMs - changedAt >= settleMs;
    if (!isSettled) return;

    const textHash = sha1(cached.text);
    const turnKey = latest.key;
    const existing = this.store.getTurn(convId, turnKey);
    const retryExisting = canRetryPreClickFailure(existing, { nowMs, maxAttempts });
    if (existing && !retryExisting) return;

    // 2a) Deterministic sentinel protocol (ZERO LLM!).
    const sentinels = parseSentinels(cached.text);
    const helpReq = sentinels.find((s) => s.kind === "HELP");
    if (helpReq) {
      const hasHandler =
        (eff["supervision.manager"] && !!this.config.supervision.managerCommand?.trim()) ||
        (eff["supervision.notify"] && !!(this.config.supervision.notifyCommand?.trim() || this.config.supervision.notifyWebhookUrl?.trim()));
      this.store.upsertTurn({
        convId, turnKey, source: "sentinel", state: "help_escalated", textHash,
        attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
        decisionLabel: "HELP", lastError: hasHandler ? (helpReq.reason || null) : "no-help-handler-configured", createdAt: nowMs, updatedAt: nowMs,
      });
      this.audit({
        convId,
        category: "supervision",
        action: "sentinel.help",
        outcome: hasHandler ? "info" : "blocked",
        summary: hasHandler
          ? `Gemini 求助：${helpReq.reason || ""}`
          : `收到 HELP 但未启用且配置 Manager/Notify，无人自动接应：${helpReq.reason || ""}`,
      });
      if (hasHandler) await this.escalate(convId, "GEMINI_HELP", helpReq.reason || "Gemini 发出了 HELP 标记");
      return;
    }

    const diskReq = sentinels.find((s) => s.kind === "DISK_CLEANUP");
    if (diskReq && eff["sandbox.diskCleanup"]) {
      this.store.upsertTurn({
        convId, turnKey, source: "disk_sentinel", state: "disk_cleanup_queued", textHash,
        attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
        decisionLabel: "DISK_CLEANUP", lastError: null, createdAt: nowMs, updatedAt: nowMs,
      });
      actor.diskFullAt = nowMs - this.config.thresholds.diskGraceMin * 60_000; // Sentinel triggers promptly (cooldown still enforced).
      actor.diskReason = "sentinel";
      this.audit({ convId, category: "sandbox", action: "disk.sentinel", outcome: "ok", summary: "收到 <<<GW_REQ:DISK_CLEANUP>>>，已排队安全清盘" });
      return;
    }

    const driveReq = sentinels.find((s) => s.kind === "DRIVE_WRITE");
    if (driveReq) {
      if (eff["sandbox.driveBusGrant"]) {
        await this.executeDriveBusGrant(actor, convId, snap, turnKey, "drive_grant_sentinel", existing);
      } else {
        this.store.upsertTurn({
          convId, turnKey, source: "drive_grant_sentinel", state: "help_escalated", textHash,
          attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
          decisionLabel: "DRIVE_WRITE", lastError: "drive-bus-grant-disabled", createdAt: nowMs, updatedAt: nowMs,
        });
        this.audit({ convId, category: "sandbox", action: "drive_grant.blocked", outcome: "blocked", summary: "收到 <<<GW_REQ:DRIVE_WRITE>>>，但 sandbox.driveBusGrant 未开启，已转交监督/通知" });
        await this.escalate(convId, "DRIVE_WRITE_BLOCKED", `Gemini 请求授权写入 Drive 总线目录（${this.config.driveBusFolder}），但自动授权开关未启用`);
      }
      return;
    }

    const continueReq = sentinels.find((s) => s.kind === "CONTINUE");
    if (continueReq && eff["continue.sentinel"]) {
      await this.executeContinue(actor, convId, snap, turnKey, "sentinel", latest.key, null, existing);
      return;
    }

    // 2b) Short retryable error rendered inside model-response instead of an inline role="alert" notice.
    if (eff["continue.errorPattern"] && cached.text.trim().length <= 300) {
      const inlineErr = matchRetryableError(cached.text, this.config.errorPatterns);
      if (inlineErr) {
        await this.executeContinue(actor, convId, snap, turnKey, "error_pattern", latest.key, null, existing);
        return;
      }
    }

    // 2c) Fallback Workspace Drive write-protection detection.
    const driveBlock = matchDriveWriteBlocked(cached.text);
    if (driveBlock) {
      if (eff["sandbox.driveBusGrant"]) {
        await this.executeDriveBusGrant(actor, convId, snap, turnKey, "drive_grant_pattern", existing);
      } else {
        this.store.upsertTurn({
          convId, turnKey, source: "drive_grant_pattern", state: "help_escalated", textHash,
          attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
          decisionLabel: "DRIVE_WRITE_BLOCKED", lastError: driveBlock, createdAt: nowMs, updatedAt: nowMs,
        });
        this.audit({ convId, category: "sandbox", action: "drive_grant.detected", outcome: "info", summary: `检测到 Google Drive 写保护拦截（${driveBlock}），已转交监督/通知` });
        await this.escalate(convId, "DRIVE_WRITE_BLOCKED", `检测到 Google Drive 写保护拦截：${driveBlock}`);
      }
      return;
    }

    // 2c) Fallback disk-full pattern detection.
    if (eff["sandbox.diskCleanup"]) {
      const diskMatch = matchDiskFull(cached.text, this.config.diskPatterns);
      if (diskMatch && !actor.diskFullAt) {
        actor.diskFullAt = nowMs;
        actor.diskReason = diskMatch;
        this.audit({ convId, category: "sandbox", action: "disk.pattern", outcome: "info", summary: `检测到疑似满盘（${diskMatch}），宽限期后自动清理` });
      }
    }

    // 2c) Optional supervised LLM 4-class classification (only when no deterministic sentinel fired!).
    if (eff["supervision.llmClassifier"]) {
      this.enqueueClassify(actor, convId, snap, turnKey, cached.text, !latest.done, latest.key, null, goalCondition);
    }
  }

  private renderDriveGrantMessage(): string {
    return this.config.driveBusGrantText.replaceAll("{folder}", this.config.driveBusFolder);
  }

  private async executeDriveBusGrant(
    actor: TabActor,
    convId: string,
    snap: PageSnap,
    turnKey: string,
    source: "drive_grant_sentinel" | "drive_grant_pattern",
    prior?: TurnRecord | null,
  ): Promise<void> {
    const nowMs = Date.now();
    const cooldownMs = Math.max(0, this.config.thresholds.driveGrantCooldownMin) * 60_000;
    const text = this.renderDriveGrantMessage();
    if (actor.lastDriveGrantAt > 0 && nowMs - actor.lastDriveGrantAt < cooldownMs) {
      this.store.upsertTurn({
        convId, turnKey, source, state: "help_escalated", textHash: sha1(text),
        attempts: prior ? prior.attempts + 1 : 0, reconcileChecks: 0, clickAttempted: false, journalJson: null,
        decisionLabel: "DRIVE_WRITE_COOLDOWN", lastError: "cooldown-active", createdAt: prior?.createdAt ?? nowMs, updatedAt: nowMs,
      });
      this.audit({ convId, category: "sandbox", action: "drive_grant.cooldown", outcome: "skipped", summary: "Drive 授权发送仍在冷却期，已转交监督/通知避免重复授权" });
      await this.escalate(convId, "DRIVE_WRITE_BLOCKED", "Drive 写授权已在冷却期内发送过但仍被拦截，需人工或 Manager 排查");
      return;
    }

    const rec: TurnRecord = {
      convId, turnKey, source, state: "sending", textHash: sha1(text),
      attempts: prior ? prior.attempts + 1 : 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
      decisionLabel: "DRIVE_WRITE", lastError: null, createdAt: prior?.createdAt ?? nowMs, updatedAt: nowMs,
    };
    this.store.upsertTurn(rec);

    // Strictly sends the local fixed authorization template — never echoes untrusted model text.
    const res = await sendExactTextViaCdp({
      session: actor.session,
      focusLease: this.focusLease,
      expectedUrl: snap.url,
      turnKey,
      text,
      source: "manual",
      expectedUserHash: snap.lastUserTextHash,
      persistJournal: (journal) => {
        rec.clickAttempted = journal.clickAttempted;
        rec.journalJson = JSON.stringify(journal);
        rec.updatedAt = Date.now();
        this.store.upsertTurn(rec);
      },
    });
    if (res.status === "sent") {
      actor.lastDriveGrantAt = Date.now();
      this.store.upsertTurn({ ...rec, state: "sent", lastError: null, updatedAt: Date.now() });
      this.audit({ convId, category: "sandbox", action: `drive_grant.${source}`, outcome: "ok", summary: `已发送本地固定授权模板（目录：${this.config.driveBusFolder}）` });
    } else if (res.status === "uncertain") {
      this.store.upsertTurn({ ...rec, state: "reconciling", clickAttempted: true, journalJson: res.journal ? JSON.stringify(res.journal) : rec.journalJson, lastError: res.reason || "uncertain", updatedAt: Date.now() });
      this.audit({ convId, category: "sandbox", action: `drive_grant.${source}`, outcome: "uncertain", summary: `Drive 授权发送待对账：${res.reason || ""}` });
    } else {
      this.store.upsertTurn({ ...rec, state: "failed", lastError: res.reason || res.status, updatedAt: Date.now() });
      this.audit({ convId, category: "sandbox", action: `drive_grant.${source}`, outcome: "blocked", summary: `Drive 授权发送受阻：${res.reason || res.status}` });
    }
  }

  private async executeContinue(
    actor: TabActor,
    convId: string,
    snap: PageSnap,
    turnKey: string,
    source: "sentinel" | "error_pattern" | "llm_classifier",
    expectedResponseKey: string | null,
    expectedNoticeKey: string | null,
    prior?: TurnRecord | null,
  ): Promise<void> {
    const nowMs = Date.now();
    const textHash = sha1(
      expectedNoticeKey
        ? (snap.turnNotice?.text || "")
        : (actor.respCache.get(expectedResponseKey || "")?.text || ""),
    );
    const rec: TurnRecord = {
      convId,
      turnKey,
      source,
      state: "sending",
      textHash,
      attempts: prior ? prior.attempts + 1 : 1,
      reconcileChecks: 0,
      clickAttempted: false,
      journalJson: null,
      decisionLabel: "CONTINUE",
      lastError: null,
      createdAt: prior?.createdAt ?? nowMs,
      updatedAt: nowMs,
    };
    this.store.upsertTurn(rec);

    const res = await sendExactTextViaCdp({
      session: actor.session,
      focusLease: this.focusLease,
      expectedUrl: snap.url,
      turnKey,
      text: this.config.continueText,
      source,
      expectedResponseKey,
      expectedNoticeKey,
      expectedUserHash: snap.lastUserTextHash,
      persistJournal: (journal) => {
        rec.clickAttempted = journal.clickAttempted;
        rec.journalJson = JSON.stringify(journal);
        rec.updatedAt = Date.now();
        this.store.upsertTurn(rec);
      },
    });

    if (res.status === "sent") {
      this.store.upsertTurn({ ...rec, state: "sent", lastError: null, updatedAt: Date.now() });
      this.audit({ convId, category: "continue", action: `continue.${source}`, outcome: "ok", summary: `已自动发送「${this.config.continueText}」（来源：${source}）` });
    } else if (res.status === "superseded") {
      this.store.upsertTurn({ ...rec, state: "superseded", lastError: res.reason || null, updatedAt: Date.now() });
      this.audit({ convId, category: "continue", action: `continue.${source}`, outcome: "info", summary: `发送前状态已变化，跳过续跑（${res.reason || ""}）` });
    } else if (res.status === "uncertain") {
      this.store.upsertTurn({
        ...rec,
        state: "reconciling",
        clickAttempted: true,
        journalJson: res.journal ? JSON.stringify(res.journal) : rec.journalJson,
        lastError: res.reason || "uncertain",
        updatedAt: Date.now(),
      });
      this.audit({ convId, category: "continue", action: `continue.${source}`, outcome: "uncertain", summary: `发送回执待对账（绝不盲目重发）：${res.reason || ""}` });
    } else {
      // Blocked before click: record as failed/blocked if non-transient, else allow next manual/auto review.
      this.store.upsertTurn({ ...rec, state: "failed", lastError: res.reason || "blocked", updatedAt: Date.now() });
      this.audit({ convId, category: "continue", action: `continue.${source}`, outcome: "blocked", summary: `未能发送「${this.config.continueText}」：${res.reason || ""}` });
    }
  }

  private enqueueClassify(
    actor: TabActor,
    convId: string,
    snap: PageSnap,
    turnKey: string,
    message: string,
    truncated: boolean,
    expectedResponseKey: string | null,
    expectedNoticeKey: string | null,
    goalCondition: string | null,
  ): void {
    const nowMs = Date.now();
    this.store.upsertTurn({
      convId,
      turnKey,
      source: "llm_classifier",
      state: "classifying",
      textHash: sha1(message),
      attempts: 1,
      reconcileChecks: 0,
      clickAttempted: false,
      journalJson: null,
      decisionLabel: null,
      lastError: null,
      createdAt: nowMs,
      updatedAt: nowMs,
    });

    const run = async () => {
      try {
        const res = await classifyTurn({
          message,
          config: this.config.supervision,
          truncated,
          goalCondition,
        });
        const label = res.label;
        this.audit({
          convId,
          category: "supervision",
          action: `classify.${label.toLowerCase()}`,
          outcome: "ok",
          summary: `AI 监督判定：${label}${res.reason ? " — " + res.reason : ""}`,
        });
        if (label === "NEEDS_CONTINUE") {
          await this.executeContinue(actor, convId, snap, turnKey, "llm_classifier", expectedResponseKey, expectedNoticeKey);
        } else if (label === "DONE_REPORT") {
          this.store.upsertTurn({
            convId, turnKey, source: "llm_classifier", state: "done_report", textHash: sha1(message),
            attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
            decisionLabel: label, lastError: null, createdAt: nowMs, updatedAt: Date.now(),
          });
          await this.handleGoalDoneIfAny(convId, res.reason || "模型已汇报最终结果");
        } else if (label === "WAITING_ASYNC") {
          this.store.upsertTurn({
            convId, turnKey, source: "llm_classifier", state: "waiting_async", textHash: sha1(message),
            attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
            decisionLabel: label, lastError: null, createdAt: nowMs, updatedAt: Date.now(),
          });
        } else {
          this.store.upsertTurn({
            convId, turnKey, source: "llm_classifier", state: "help_escalated", textHash: sha1(message),
            attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
            decisionLabel: label, lastError: res.reason || null, createdAt: nowMs, updatedAt: Date.now(),
          });
          await this.escalate(convId, "AI_NEEDS_HELP", res.reason || "AI 监督判定需要人工或 Manager 介入");
        }
      } catch (e) {
        const msg = String((e as Error)?.message || e);
        this.store.upsertTurn({
          convId, turnKey, source: "llm_classifier", state: "failed", textHash: sha1(message),
          attempts: 1, reconcileChecks: 0, clickAttempted: false, journalJson: null,
          decisionLabel: null, lastError: msg, createdAt: nowMs, updatedAt: Date.now(),
        });
        this.audit({ convId, category: "supervision", action: "classify.error", outcome: "error", summary: `AI 监督分类失败（绝不盲发继续）：${msg}` });
        await this.escalate(convId, "CLASSIFIER_FAILED", msg);
      } finally {
        this.classifyActive--;
        const next = this.classifyQueue.shift();
        if (next) next();
      }
    };

    if (this.classifyActive < this.config.supervision.concurrency) {
      this.classifyActive++;
      void run();
    } else {
      this.classifyQueue.push(() => {
        this.classifyActive++;
        void run();
      });
    }
  }

  private async handleGoalDoneIfAny(convId: string, reason: string): Promise<void> {
    const meta = this.store.getConversation(convId);
    if (!meta?.goal || meta.goal.doneAt) return;
    const doneGoal = { ...meta.goal, doneAt: new Date().toISOString(), doneReason: reason };
    this.store.upsertConversation({ id: convId, goal: doneGoal });
    this.audit({ convId, category: "supervision", action: "goal.done", outcome: "ok", summary: `完成条件达成：${reason}` });
    const eff = this.effectiveFor(convId);
    if (eff["supervision.notify"] && doneGoal.wakeCommand) {
      await runShellHook(doneGoal.wakeCommand, {
        GWK_CONV_ID: convId,
        GWK_GOAL: doneGoal.condition,
        GWK_REASON: reason,
      });
    }
  }

  private async wakeStalledTab(actor: TabActor, reason: string): Promise<void> {
    const convId = actor.convId || actor.boundConvId;
    await Promise.all([
      actor.session.send("Emulation.setFocusEmulationEnabled", { enabled: true }, 3000).catch(() => {}),
      actor.session.send("Page.setWebLifecycleState", { state: "active" }, 3000).catch(() => {}),
    ]);
    await actor.session
      .send("Page.captureScreenshot", { format: "jpeg", quality: 1, clip: { x: 0, y: 0, width: 1, height: 1, scale: 1 } }, 4000)
      .catch(() => {});
    this.audit({
      convId,
      category: "health",
      action: "tab.wake",
      outcome: "ok",
      summary: `已唤醒后台渲染帧（原因：${reason}，第 ${actor.wakeAttempts || 1} 次）`,
    });
  }

  private async triggerReload(actor: TabActor, reason: string): Promise<void> {
    const convId = actor.convId || actor.boundConvId;
    if (convId) this.store.recordReload(convId, reason, Date.now());
    else {
      const list = (this.bareReloadTs.get(actor.target.id) || []).filter((t) => Date.now() - t < 3600_000);
      list.push(Date.now());
      this.bareReloadTs.set(actor.target.id, list);
    }
    actor.lastActivityAt = Date.now();
    actor.lastReloadAt = Date.now();
    actor.netLastAt = Date.now();
    actor.netOpen.clear();
    actor.netArmed = false;
    actor.skeletonSinceMs = 0;
    actor.viewBlockedSinceMs = 0;
    actor.staleMismatchSinceMs = 0;
    actor.lastWakeKickAt = 0;
    actor.wakeAttempts = 0;
    this.audit({ convId, category: "health", action: "tab.reload", outcome: "ok", summary: `已自动刷新标签页（原因：${reason}）` });
    await actor.session.send("Page.reload").catch(() => {});
    await Promise.all([
      actor.session.send("Emulation.setFocusEmulationEnabled", { enabled: true }, 3000).catch(() => {}),
      actor.session.send("Page.setWebLifecycleState", { state: "active" }, 3000).catch(() => {}),
    ]);
  }

  private async escalate(convId: string, code: string, summary: string): Promise<void> {
    const eff = this.effectiveFor(convId);
    const payload = { convId, code, summary, ts: new Date().toISOString() };
    if (eff["supervision.notify"]) {
      if (this.config.supervision.notifyWebhookUrl) {
        await sendNotifyWebhook(this.config.supervision.notifyWebhookUrl, payload);
      }
      if (this.config.supervision.notifyCommand) {
        await runShellHook(this.config.supervision.notifyCommand, {
          GWK_EVENT_CODE: code,
          GWK_CONV_ID: convId,
          GWK_NOTIFY_TEXT: `[${convId}] ${summary}`,
        });
      }
    }
    if (eff["supervision.manager"] && this.config.supervision.managerCommand) {
      await runShellHook(this.config.supervision.managerCommand, {
        GWK_EVENT_CODE: code,
        GWK_CONV_ID: convId,
        GWK_SUMMARY: summary,
      });
    }
  }

  private async runDiscoveryAndReclaim(targets: CdpTarget[]): Promise<void> {
    this.lastDiscoveryAt = Date.now();
    const anyTab = [...this.tabs.values()][0];
    const origin = anyTab ? (() => { try { return new URL(anyTab.target.url).origin; } catch { return "https://gemini.google.com"; } })() : "https://gemini.google.com";
    // Prefer the most recently loaded/reloaded tab whose sidebar is hydrated so stale tabs do not override live flags/spinners.
    const sortedActors = [...this.tabs.values()].sort(
      (a, b) => Math.max(b.lastReloadAt || 0, b.attachedAt || 0) - Math.max(a.lastReloadAt || 0, a.attachedAt || 0),
    );
    for (const actor of sortedActors) {
      const sb = await actor.session.eval<{ strategy: string; items: SidebarItem[] }>(
        "window.__gwkAgent && window.__gwkAgent.sidebar ? window.__gwkAgent.sidebar() : { strategy: 'none', items: [] }",
        4000,
      ).catch(() => null);
      if (sb && sb.items?.length) {
        this.lastSidebar = sb.items;
        this.lastSidebarStrategy = sb.strategy;
        const baseNow = Date.now();
        // Preserve Gemini sidebar order (top item gets newest lastSeenAt) so newest tasks are never buried below older ones.
        for (let i = 0; i < sb.items.length; i++) {
          const item = sb.items[i];
          this.store.upsertConversation({
            id: item.id,
            title: item.title,
            pinned: item.pinned,
            url: buildConvUrl(item.id, origin),
            now: baseNow + (sb.items.length - i),
          });
        }
        break;
      }
    }

    const tabInfos = new Map<string, TabRuntimeInfo>();
    for (const actor of this.tabs.values()) {
      if (!actor.convId) continue;
      tabInfos.set(actor.target.id, {
        targetId: actor.target.id,
        convId: actor.convId,
        busy: actor.runtime?.busy ?? false,
        pendingAllows: actor.runtime?.pendingAllows ?? 0,
        loading: !(actor.runtime?.hasComposer ?? false),
        memoryMb: actor.memoryMb,
        lastActivityAt: actor.lastActivityAt,
      });
    }
    const allStored = this.store.listConversations();
    const pinWatchIds = new Set(allStored.filter((c) => c.pinWatch).map((c) => c.id));
    const pausedIds = new Set(allStored.filter((c) => c.paused).map((c) => c.id));
    const plan = planDiscovery({
      sidebarItems: this.lastSidebar,
      targets,
      tabInfos,
      pinWatchIds,
      pausedIds,
      autoOpenEnabled: this.config.modules["discovery.autoOpen"],
      memoryReclaimEnabled: this.config.modules["discovery.memoryReclaim"],
      dedupeEnabled: this.config.modules["health.dedupeTabs"],
      state: this.discoveryState,
      thresholds: this.config.thresholds,
      nowMs: Date.now(),
      convOf: (url) => convIdFromUrl(url, this.config.urlMatch),
      seedIdleBaseline: this.discoveryState.seenIds.length === 0,
    });
    this.discoveryState = plan.nextState;
    this.store.setKv("discoveryState", this.discoveryState);

    for (const item of plan.closeTargetIds) {
      await closeTarget(this.config.cdpPort, item.targetId);
      this.detachActor(item.targetId);
      this.audit({ convId: item.convId, category: "discovery", action: `tab.close.${item.reason}`, outcome: "ok", summary: `已回收标签页（${item.reason}）` });
    }
    for (const item of plan.openItems) {
      await createTarget(this.config.cdpPort, buildConvUrl(item.id, origin)).catch(() => null);
      this.store.upsertConversation({ id: item.id, title: item.title, pinned: item.pinned, url: buildConvUrl(item.id, origin) });
      this.audit({ convId: item.id, category: "discovery", action: `tab.open.${item.reason}`, outcome: "ok", summary: `已自动接管会话：${item.title || item.id}（${item.reason}）` });
    }
  }

  private updateActorRuntime(
    actor: TabActor,
    snap: PageSnap,
    meta: ReturnType<GwkStore["upsertConversation"]>,
    eff: Record<ModuleId, boolean>,
    mode: ConversationMode,
    modeReason: string,
    taskMode: boolean,
    status: ConversationRuntime["status"],
    lastPreview = "",
  ): void {
    const nowMs = Date.now();
    const recentTurns = this.store.listTurnsByState(meta.id, ["sent", "done_report", "waiting_async", "help_escalated", "uncertain", "failed", "superseded", "reconciling"]);
    const lastTurn = recentTurns.length ? recentTurns.reduce((a, b) => (a.updatedAt >= b.updatedAt ? a : b)) : null;
    const reloadsLastHour = this.store.getReloadTimestamps(meta.id, nowMs - 3600_000).length;
    actor.runtime = {
      id: meta.id,
      title: meta.title || meta.id,
      url: snap.url,
      tabId: actor.target.id,
      open: true,
      pinned: meta.pinned,
      pinWatch: meta.pinWatch,
      paused: meta.paused,
      mode,
      modeOverride: meta.modeOverride,
      modeReason,
      status,
      busy: snap.busy,
      taskMode,
      hasComposer: snap.hasBox,
      loginLost: snap.loginLost,
      pendingAllows: snap.pending,
      approvedCount: snap.approved,
      choiceCount: snap.choices,
      breakDismissCount: snap.breaksDismissed,
      responses: snap.responseCount,
      lastResponseDone: snap.responses.length ? snap.responses[snap.responses.length - 1].done : null,
      lastResponsePreview: lastPreview,
      openStreams: actor.netOpen.size,
      domSilentSec: Math.round(snap.domSilentMs / 1000),
      silentSec: Math.round((nowMs - actor.lastActivityAt) / 1000),
      reloads: this.store.getReloadTimestamps(meta.id, 0).length,
      reloadsLastHour,
      viewBlockedReason: actor.viewBlockedReason,
      turnNotice: snap.turnNotice?.text || null,
      lastContinueAt: lastTurn?.source !== "llm_classifier" || lastTurn?.decisionLabel === "CONTINUE" ? (lastTurn?.updatedAt ?? null) : null,
      lastContinueOutcome: lastTurn?.state ?? null,
      lastClassification: (lastTurn?.decisionLabel as ConversationRuntime["lastClassification"]) ?? null,
      lastError: lastTurn?.lastError ?? null,
      memoryMb: actor.memoryMb,
      effectiveModules: eff,
      overrides: meta.overrides,
      goal: meta.goal,
      updatedAt: nowMs,
    };
  }
}
