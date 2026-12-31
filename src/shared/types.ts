export type ModuleId =
  | "health.netStallReload"
  | "health.silentBusyReload"
  | "health.skeletonReload"
  | "health.hungRendererReload"
  | "health.viewBlockedReload"
  | "health.tabDriftRecovery"
  | "health.dedupeTabs"
  | "health.breakDismiss"
  | "discovery.autoOpen"
  | "discovery.memoryReclaim"
  | "approval.autoAllow"
  | "approval.choiceCard"
  | "continue.sentinel"
  | "continue.errorPattern"
  | "sandbox.diskCleanup"
  | "sandbox.driveBusGrant"
  | "supervision.llmClassifier"
  | "supervision.manager"
  | "supervision.notify";

export type ModuleGroup = "health" | "discovery" | "approval" | "continue" | "sandbox" | "supervision";
export type SupervisionTier = "unsupervised" | "supervised";
export type ConversationMode = "task" | "chat" | "unknown";
export type ModuleOverride = boolean | null;

export interface ModuleDefinition {
  id: ModuleId;
  group: ModuleGroup;
  title: string;
  description: string;
  defaultEnabled: boolean;
  tier: SupervisionTier;
  thresholdKeys: (keyof GwkThresholds)[];
}

export interface GwkThresholds {
  netStallMin: number;
  silentBusyReloadMin: number;
  skeletonReloadSec: number;
  viewBlockedReloadSec: number;
  tickTimeoutMs: number;
  maxReloadsPerHour: number;
  reloadCooldownMin: number;
  settleMs: number;
  discoveryIntervalSec: number;
  topWindow: number;
  maxOpenTabs: number;
  closeIdleMin: number;
  loadingGraceMin: number;
  reopenCooldownMin: number;
  maxOpensPerCycle: number;
  pinnedProbeIntervalSec: number;
  diskGraceMin: number;
  diskCooldownMin: number;
  driveGrantCooldownMin: number;
  highAllowBurstCount: number;
  highAllowBurstMin: number;
  maxTabMemoryMb: number;
  maxSendAttempts: number;
  reconcileMaxChecks: number;
  reconcileIntervalMs: number;
}

export interface SupervisionConfig {
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  timeoutSec: number;
  maxTokens: number;
  concurrency: number;
  retryWindowMin: number;
  managerCommand: string | null;
  notifyCommand: string | null;
  notifyWebhookUrl: string | null;
}

export interface UpdateConfig {
  autoCheck: boolean;
  intervalHours: number;
  repo: string;
}

export interface UpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  hasUpdate: boolean;
  releaseUrl: string | null;
  source: "release" | "package" | null;
  checkedAt: number | null;
  checking: boolean;
  error: string | null;
}

export interface GwkConfig {
  cdpPort: number;
  autoLaunch: boolean;
  headless: boolean;
  urlMatch: string;
  pollMs: number;
  apiHost: string;
  apiPort: number;
  modules: Record<ModuleId, boolean>;
  thresholds: GwkThresholds;
  continueText: string;
  driveBusFolder: string;
  driveBusGrantText: string;
  errorPatterns: string[];
  diskPatterns: string[];
  supervision: SupervisionConfig;
  update: UpdateConfig;
}

export type SentinelKind = "CONTINUE" | "DISK_CLEANUP" | "DRIVE_WRITE" | "HELP";

export interface SentinelRequest {
  kind: SentinelKind;
  reason?: string;
  lineIndex: number;
  rawLine: string;
}

export type ClassifierLabel = "NEEDS_CONTINUE" | "DONE_REPORT" | "WAITING_ASYNC" | "NEEDS_HELP";

export interface ClassifierResult {
  label: ClassifierLabel;
  reason: string;
  raw: string;
}

export interface GoalConfig {
  condition: string;
  wakeCommand?: string | null;
  setAt: string;
  doneAt?: string | null;
  doneReason?: string | null;
}

export interface ConversationMeta {
  id: string;
  title: string;
  url: string;
  pinned: boolean;
  pinWatch: boolean;
  paused: boolean;
  modeOverride: ConversationMode | null;
  overrides: Partial<Record<ModuleId, boolean>>;
  goal: GoalConfig | null;
  firstSeenAt: number;
  lastSeenAt: number;
}

export type HealthStatus = "ok" | "busy" | "waiting_allow" | "reloading" | "view_blocked" | "login_lost" | "paused" | "uncertain" | "closed";

export interface ConversationRuntime {
  id: string;
  title: string;
  url: string;
  tabId: string | null;
  open: boolean;
  pinned: boolean;
  pinWatch: boolean;
  paused: boolean;
  mode: ConversationMode;
  modeOverride: ConversationMode | null;
  modeReason: string;
  status: HealthStatus;
  busy: boolean;
  taskMode: boolean;
  hasComposer: boolean;
  loginLost: boolean;
  pendingAllows: number;
  approvedCount: number;
  choiceCount: number;
  breakDismissCount: number;
  responses: number;
  lastResponseDone: boolean | null;
  lastResponsePreview: string;
  openStreams: number;
  domSilentSec: number;
  silentSec: number;
  reloads: number;
  reloadsLastHour: number;
  viewBlockedReason: string | null;
  turnNotice: string | null;
  lastContinueAt: number | null;
  lastContinueOutcome: string | null;
  lastClassification: ClassifierLabel | null;
  lastError: string | null;
  memoryMb: number | null;
  effectiveModules: Record<ModuleId, boolean>;
  overrides: Partial<Record<ModuleId, boolean>>;
  goal: GoalConfig | null;
  updatedAt: number;
}

export interface AuditEntry {
  id?: number;
  ts: number;
  convId: string | null;
  category: "health" | "discovery" | "approval" | "continue" | "sandbox" | "supervision" | "system" | "manual";
  action: string;
  outcome: "ok" | "skipped" | "blocked" | "uncertain" | "error" | "info";
  summary: string;
  detail?: Record<string, unknown> | null;
}

export interface SidebarItem {
  id: string;
  title: string;
  href: string;
  pinned: boolean;
  running?: boolean;
  needsAction?: boolean;
}

export interface DiagnosticsSnapshot {
  convId: string | null;
  tabId: string;
  url: string;
  agentVersion: number | null;
  variant: string;
  mode: ConversationMode;
  modeSignals: Record<string, unknown>;
  identity: { ok: boolean; reason: string; documentId: string };
  hasComposer: boolean;
  busy: boolean;
  taskMode: boolean;
  pendingAllows: number;
  turnNotice: string | null;
  openStreams: number;
  sidebarStrategy: string;
  sidebarCount: number;
  pinnedCount: number;
  recentCount: number;
  sampleItems: SidebarItem[];
  capturedAt: number;
}

export interface CookieSummaryItem {
  name: string;
  domain: string | null;
  present: boolean;
  session: boolean;
  httpOnly: boolean;
  secure: boolean;
  expiresAt: number | null;
  expired: boolean;
}

export interface BrowserStatus {
  cdpReachable: boolean;
  cdpPort: number;
  browserVersion: string | null;
  protocolVersion: string | null;
  chromeBinary: string | null;
  profileDir: string | null;
  profileManagedExternally: boolean;
  autoLaunch: boolean;
  headless: boolean;
  urlMatch: string;
  openPages: number;
  attachedTabs: number;
  loginLostTabs: number;
  loginState: "logged_in" | "login_lost" | "unknown" | "offline";
  googleCookieCount: number;
  earliestExpiryAt: number | null;
  keyCookies: CookieSummaryItem[];
  checkedAt: number;
  error: string | null;
}

export interface DaemonSnapshot {
  version: string;
  startedAt: number;
  uptimeSec: number;
  cdpConnected: boolean;
  cdpPort: number;
  openTabs: number;
  maxOpenTabs: number;
  totalMemoryMb: number | null;
  lastDiscoveryAt: number | null;
  update: UpdateStatus;
  config: GwkConfig;
  conversations: ConversationRuntime[];
  recentAudit: AuditEntry[];
}
