import type { GwkThresholds, ModuleId } from "../shared/types.js";

export interface ReloadDecision {
  shouldReload: boolean;
  reason: string | null;
  budgetExhausted?: boolean;
}

export interface HealthInput {
  enabled: Record<ModuleId, boolean>;
  thresholds: GwkThresholds;
  nowMs: number;
  busy: boolean;
  taskMode: boolean;
  hasComposer: boolean;
  loginLost: boolean;
  domSilentMs: number;
  silentMs: number;
  netArmed: boolean;
  openStreams: number;
  netSilentMs: number;
  skeletonSinceMs: number;
  viewBlockedReason: string | null;
  viewBlockedSinceMs: number;
  wakeAttempts?: number;
  responses?: number;
  pendingAllows?: number;
  sidebarSelfRunning?: boolean | null;
  sidebarSelfFlagged?: boolean | null;
  staleMismatchSinceMs?: number;
  recentReloadTs: number[];
}

const WAKEABLE_VIEW_BLOCKS = new Set(["history-empty", "history-missing-or-ambiguous", "document-loading"]);

/**
 * Decides whether a tab stuck in an unhydrated shell should receive a non-destructive
 * CDP compositor/lifecycle wake before any reload is considered.
 */
export function shouldWakeViewBlocked({
  viewBlockedReason,
  viewBlockedSinceMs,
  nowMs,
  lastWakeAt = 0,
  wakeAttempts = 0,
  initialDelayMs = 10_000,
  baseCooldownMs = 45_000,
  maxAttempts = 4,
}: {
  viewBlockedReason: string | null;
  viewBlockedSinceMs: number;
  nowMs: number;
  lastWakeAt?: number;
  wakeAttempts?: number;
  initialDelayMs?: number;
  baseCooldownMs?: number;
  maxAttempts?: number;
}): boolean {
  if (!viewBlockedReason || !WAKEABLE_VIEW_BLOCKS.has(viewBlockedReason)) return false;
  if (viewBlockedSinceMs <= 0 || nowMs - viewBlockedSinceMs < initialDelayMs) return false;
  if (wakeAttempts >= maxAttempts) return false;
  if (lastWakeAt > 0) {
    const cooldown = Math.min(300_000, baseCooldownMs * 2 ** Math.max(0, wakeAttempts - 1));
    if (nowMs - lastWakeAt < cooldown) return false;
  }
  return true;
}

export function canReload(recentReloadTs: number[], nowMs: number, maxPerHour: number, cooldownMin: number): { allowed: boolean; reason?: string } {
  if (maxPerHour <= 0) return { allowed: false, reason: "reload-budget-zero" };
  const inHour = recentReloadTs.filter((ts) => nowMs - ts < 3600_000);
  if (inHour.length >= maxPerHour) return { allowed: false, reason: "reload-budget-exhausted" };
  const last = inHour.length ? Math.max(...inHour) : 0;
  if (last > 0 && nowMs - last < cooldownMin * 60_000) return { allowed: false, reason: "reload-cooldown" };
  return { allowed: true };
}

/**
 * Pure evaluator for all page-level self-healing reload rules.
 * Preserves the hard-won <crust-task> (taskMode) exemption for dead-stream & silent-busy reloads.
 */
export function evaluateHealthReload(input: HealthInput): ReloadDecision {
  const { enabled, thresholds, nowMs, recentReloadTs } = input;
  const gate = () => canReload(recentReloadTs, nowMs, thresholds.maxReloadsPerHour, thresholds.reloadCooldownMin);

  if (
    enabled["health.skeletonReload"] &&
    !input.loginLost &&
    !input.hasComposer &&
    !input.busy &&
    thresholds.skeletonReloadSec > 0 &&
    input.skeletonSinceMs > 0 &&
    nowMs - input.skeletonSinceMs >= thresholds.skeletonReloadSec * 1000
  ) {
    const g = gate();
    if (!g.allowed) return { shouldReload: false, reason: g.reason || null, budgetExhausted: g.reason === "reload-budget-exhausted" };
    return { shouldReload: true, reason: "skeleton" };
  }

  if (
    enabled["health.viewBlockedReload"] &&
    input.viewBlockedReason &&
    thresholds.viewBlockedReloadSec > 0 &&
    input.viewBlockedSinceMs > 0
  ) {
    const blockedMs = nowMs - input.viewBlockedSinceMs;
    const idleReady = !input.busy && blockedMs >= thresholds.viewBlockedReloadSec * 1000;
    const stuckBusyReady =
      input.busy &&
      WAKEABLE_VIEW_BLOCKS.has(input.viewBlockedReason) &&
      (input.wakeAttempts ?? 0) >= 2 &&
      blockedMs >= Math.max(180_000, thresholds.viewBlockedReloadSec * 3 * 1000);
    if (idleReady || stuckBusyReady) {
      const g = gate();
      if (!g.allowed) return { shouldReload: false, reason: g.reason || null, budgetExhausted: g.reason === "reload-budget-exhausted" };
      return { shouldReload: true, reason: `view-blocked:${input.viewBlockedReason}` };
    }
  }

  // Catch stale Gemini client views (including task tabs) where the tab's own sidebar reports
  // the turn ended or awaits action while the conversation pane stays frozen.
  if (enabled["health.viewBlockedReload"] && !input.viewBlockedReason && (input.staleMismatchSinceMs ?? 0) > 0 && input.openStreams === 0) {
    const mismatchMs = nowMs - (input.staleMismatchSinceMs ?? 0);
    if (input.busy && input.sidebarSelfRunning === false && input.domSilentMs >= 120_000 && mismatchMs >= 120_000) {
      const g = gate();
      if (!g.allowed) return { shouldReload: false, reason: g.reason || null, budgetExhausted: g.reason === "reload-budget-exhausted" };
      return { shouldReload: true, reason: "stale-busy" };
    }
    if (input.sidebarSelfFlagged === true && (input.pendingAllows ?? 0) === 0 && input.domSilentMs >= 60_000 && mismatchMs >= 60_000) {
      const g = gate();
      if (!g.allowed) return { shouldReload: false, reason: g.reason || null, budgetExhausted: g.reason === "reload-budget-exhausted" };
      return { shouldReload: true, reason: "stale-flag" };
    }
  }

  // Computer-use / task pages run long cloud actions with zero open stream requests,
  // and unhydrated view-blocked shells must never be misdiagnosed as dead chat streams.
  if (!input.taskMode && input.busy && !input.viewBlockedReason && (input.responses === undefined || input.responses > 0)) {
    if (
      enabled["health.netStallReload"] &&
      thresholds.netStallMin > 0 &&
      input.netArmed &&
      input.openStreams === 0 &&
      input.netSilentMs >= thresholds.netStallMin * 60_000 &&
      input.domSilentMs >= thresholds.netStallMin * 60_000
    ) {
      const g = gate();
      if (!g.allowed) return { shouldReload: false, reason: g.reason || null, budgetExhausted: g.reason === "reload-budget-exhausted" };
      return { shouldReload: true, reason: "net-stall" };
    }

    if (
      enabled["health.silentBusyReload"] &&
      thresholds.silentBusyReloadMin > 0 &&
      input.silentMs >= thresholds.silentBusyReloadMin * 60_000
    ) {
      const g = gate();
      if (!g.allowed) return { shouldReload: false, reason: g.reason || null, budgetExhausted: g.reason === "reload-budget-exhausted" };
      return { shouldReload: true, reason: "silent-busy" };
    }
  }

  return { shouldReload: false, reason: null };
}

export interface DriftState {
  attempts: number;
  lastAttemptAt: number;
}

export function planDriftRecovery(
  state: DriftState | undefined,
  nowMs: number,
  maxAttempts = 3,
  cooldownMs = 30_000,
): { action: "navigate" | "wait" | "give_up"; nextState: DriftState } {
  const cur = state || { attempts: 0, lastAttemptAt: 0 };
  if (cur.attempts >= maxAttempts) return { action: "give_up", nextState: cur };
  if (cur.lastAttemptAt > 0 && nowMs - cur.lastAttemptAt < cooldownMs) return { action: "wait", nextState: cur };
  return {
    action: "navigate",
    nextState: { attempts: cur.attempts + 1, lastAttemptAt: nowMs },
  };
}

export function planDuplicateTabClose(
  targets: { id: string; url: string }[],
  convOf: (url: string) => string | null,
  preferredTargetByConv: Map<string, string>,
): { targetId: string; convId: string }[] {
  const groups = new Map<string, { id: string; url: string }[]>();
  for (const t of targets) {
    const conv = convOf(t.url);
    if (!conv) continue;
    const list = groups.get(conv) || [];
    list.push(t);
    groups.set(conv, list);
  }
  const toClose: { targetId: string; convId: string }[] = [];
  for (const [convId, list] of groups) {
    if (list.length < 2) continue;
    const preferred = preferredTargetByConv.get(convId);
    const keeper = list.find((t) => t.id === preferred) || list[0];
    for (const t of list) {
      if (t.id !== keeper.id) toClose.push({ targetId: t.id, convId });
    }
  }
  return toClose;
}
