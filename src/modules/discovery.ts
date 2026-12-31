import type { GwkThresholds, SidebarItem } from "../shared/types.js";

export interface DiscoveryState {
  seenIds: string[];
  openedAt: Record<string, number>;
  autoClosedAt: Record<string, number>;
  manualClosedAt?: Record<string, number>;
  tabFirstSeenAt: Record<string, number>;
  lastPinnedProbeIdx: number;
  lastPinnedProbeAt: number;
}

export function emptyDiscoveryState(): DiscoveryState {
  return {
    seenIds: [],
    openedAt: {},
    autoClosedAt: {},
    manualClosedAt: {},
    tabFirstSeenAt: {},
    lastPinnedProbeIdx: 0,
    lastPinnedProbeAt: 0,
  };
}

export interface TabRuntimeInfo {
  targetId: string;
  convId: string;
  busy: boolean;
  pendingAllows: number;
  loading: boolean;
  memoryMb: number | null;
  lastActivityAt: number;
}

export interface DiscoveryPlan {
  openItems: { id: string; title: string; href: string; pinned: boolean; reason: "new" | "reopen" | "pin_watch" | "flagged" | "pinned_running" | "running" | "pinned_probe" }[];
  closeTargetIds: { targetId: string; convId: string; reason: "duplicate" | "idle_reclaim" | "memory_reclaim" | "urgent_evict" }[];
  nextState: DiscoveryState;
}

/**
 * Pure single-authority planner for sidebar discovery, pinned-chat coverage,
 * strict duplicate prevention, and memory/tab-budget reclamation.
 *
 * Key invariants:
 * - Never opens a conversation that already has an open tab or is already scheduled this cycle.
 * - Immediately closes any duplicate tab belonging to the same conversation ID.
 * - Respects maxOpenTabs hard cap while protecting pinWatch, busy, pendingAllows, and loading tabs.
 * - Keeps pinned chats out of blind "always open" bloat: supports explicit pinWatch AND low-frequency round-robin probe.
 */
export function planDiscovery({
  sidebarItems,
  targets,
  tabInfos,
  pinWatchIds,
  pausedIds = new Set(),
  autoOpenEnabled,
  memoryReclaimEnabled,
  dedupeEnabled,
  state: rawState,
  thresholds,
  nowMs,
  convOf,
  seedIdleBaseline = false,
}: {
  sidebarItems: SidebarItem[];
  targets: { id: string; url: string }[];
  tabInfos: Map<string, TabRuntimeInfo>;
  pinWatchIds: Set<string>;
  pausedIds?: Set<string>;
  autoOpenEnabled: boolean;
  memoryReclaimEnabled: boolean;
  dedupeEnabled: boolean;
  state: DiscoveryState;
  thresholds: GwkThresholds;
  nowMs: number;
  convOf: (url: string) => string | null;
  seedIdleBaseline?: boolean;
}): DiscoveryPlan {
  const nextState: DiscoveryState = {
    seenIds: [...rawState.seenIds],
    openedAt: { ...rawState.openedAt },
    autoClosedAt: { ...rawState.autoClosedAt },
    manualClosedAt: { ...(rawState.manualClosedAt || {}) },
    tabFirstSeenAt: { ...rawState.tabFirstSeenAt },
    lastPinnedProbeIdx: rawState.lastPinnedProbeIdx || 0,
    lastPinnedProbeAt: rawState.lastPinnedProbeAt || 0,
  };
  const seen = new Set(nextState.seenIds);
  const manualClosed = nextState.manualClosedAt!;

  // Clear manual-close suppression automatically once a conversation becomes actively running or flagged (needs action).
  for (const item of sidebarItems) {
    if ((item.running || item.needsAction) && manualClosed[item.id]) {
      delete manualClosed[item.id];
    }
  }

  const byConv = new Map<string, { id: string; url: string }[]>();
  const activeTargetIds = new Set<string>();
  for (const t of targets) {
    const conv = convOf(t.url);
    if (!conv) continue;
    activeTargetIds.add(t.id);
    if (!nextState.tabFirstSeenAt[t.id]) nextState.tabFirstSeenAt[t.id] = nowMs;
    const list = byConv.get(conv) || [];
    list.push(t);
    byConv.set(conv, list);
  }
  for (const tid of Object.keys(nextState.tabFirstSeenAt)) {
    if (!activeTargetIds.has(tid)) delete nextState.tabFirstSeenAt[tid];
  }

  const closeTargetIds: DiscoveryPlan["closeTargetIds"] = [];
  const closedSet = new Set<string>();

  // 1) Duplicate tabs are closed immediately regardless of budget.
  if (dedupeEnabled) {
    for (const [convId, list] of byConv) {
      if (list.length < 2) continue;
      for (const extra of list.slice(1)) {
        closeTargetIds.push({ targetId: extra.id, convId, reason: "duplicate" });
        closedSet.add(extra.id);
      }
    }
  }

  const openItems: DiscoveryPlan["openItems"] = [];
  const scheduled = new Set<string>();
  const maxOpenTabs = Math.max(1, Math.floor(thresholds.maxOpenTabs));
  const openDistinctCount = byConv.size;

  const trySchedule = (item: SidebarItem, reason: DiscoveryPlan["openItems"][number]["reason"]) => {
    if (pausedIds.has(item.id)) return false;
    if (byConv.has(item.id) || scheduled.has(item.id)) return false;
    if (openItems.length >= thresholds.maxOpensPerCycle) return false;
    scheduled.add(item.id);
    nextState.openedAt[item.id] = nowMs;
    if (!seen.has(item.id)) {
      seen.add(item.id);
      nextState.seenIds.push(item.id);
    }
    openItems.push({ id: item.id, title: item.title, href: item.href, pinned: item.pinned, reason });
    return true;
  };

  // 2) Auto-open: pinWatch first, then reopened recent active, then new recent items, then low-freq pinned probe.
  if (autoOpenEnabled) {
    const pinnedItems = sidebarItems.filter((i) => i.pinned);
    const recentItems = sidebarItems.filter((i) => !i.pinned);
    const topRecent = recentItems.slice(0, thresholds.topWindow);

    const slotsLeft = () => (memoryReclaimEnabled ? Math.max(0, maxOpenTabs - openDistinctCount - openItems.length) : thresholds.maxOpensPerCycle);

    // Highest priority: conversations with Gemini sidebar flag (waiting for user approval/input).
    for (const item of sidebarItems) {
      if (slotsLeft() <= 0) break;
      if (item.needsAction) trySchedule(item, "flagged");
    }

    for (const item of sidebarItems) {
      if (slotsLeft() <= 0) break;
      if (pinWatchIds.has(item.id)) trySchedule(item, "pin_watch");
    }

    // Live Gemini sidebar shows progress_activity on currently running conversations (pinned or recent).
    for (const item of sidebarItems) {
      if (slotsLeft() <= 0) break;
      if (item.running) trySchedule(item, item.pinned ? "pinned_running" : "running");
    }

    // Reopen auto-closed recent conversations after cooldown when slots are available, even if !item.running
    // (tasks waiting for Allow, hitting step limits, or showing retryable errors appear idle in the sidebar).
    // Manually closed conversations remain suppressed while idle, and reopen automatically once running again.
    for (const item of topRecent) {
      if (slotsLeft() <= 0) break;
      if (manualClosed[item.id]) continue;
      const closedAt = nextState.autoClosedAt[item.id] || 0;
      if (closedAt > 0 && nowMs - closedAt >= thresholds.reopenCooldownMin * 60_000) {
        trySchedule(item, "reopen");
      }
    }

    // Open brand-new recent conversations (or actively running ones).
    // On an empty initial baseline scan, seed idle history without mass-opening unrelated chats.
    for (let idx = 0; idx < recentItems.length; idx++) {
      const item = recentItems[idx];
      if (seen.has(item.id)) continue;
      if (manualClosed[item.id] && !item.running) continue;
      if (seedIdleBaseline && !item.running) {
        seen.add(item.id);
        nextState.seenIds.push(item.id);
        continue;
      }
      if (idx >= thresholds.topWindow) {
        seen.add(item.id);
        nextState.seenIds.push(item.id);
        continue;
      }
      if (slotsLeft() <= 0 && !byConv.has(item.id)) {
        continue;
      }
      trySchedule(item, "new");
    }

    // Optional low-frequency round-robin probe for pinned items (disabled by default: pinnedProbeIntervalSec = 0).
    const probeCandidates = pinnedItems.filter((i) => !pinWatchIds.has(i.id) && !byConv.has(i.id) && !manualClosed[i.id]);
    if (
      probeCandidates.length > 0 &&
      slotsLeft() > 0 &&
      thresholds.pinnedProbeIntervalSec > 0 &&
      nowMs - nextState.lastPinnedProbeAt >= thresholds.pinnedProbeIntervalSec * 1000
    ) {
      const idx = nextState.lastPinnedProbeIdx % probeCandidates.length;
      if (trySchedule(probeCandidates[idx], "pinned_probe")) {
        nextState.lastPinnedProbeIdx = (idx + 1) % probeCandidates.length;
        nextState.lastPinnedProbeAt = nowMs;
      }
    }
  }

  // 3) Reclaim excess / high-memory idle tabs safely.
  // If urgent flagged/running conversations still cannot open because slots are full, evict oldest non-busy,
  // non-pending, non-flagged, non-running, non-pinWatch open tabs so stalled tasks never starve waiting for Allow.
  if (memoryReclaimEnabled) {
    const flaggedOrRunning = new Set(sidebarItems.filter((i) => i.needsAction || i.running).map((i) => i.id));
    const urgentPending = autoOpenEnabled
      ? sidebarItems.filter((i) => (i.needsAction || i.running) && !pausedIds.has(i.id) && !byConv.has(i.id) && !scheduled.has(i.id)).length
      : 0;
    const recencyOrder: string[] = [];
    const recSeen = new Set<string>();
    for (const item of sidebarItems) {
      if (byConv.has(item.id) && !recSeen.has(item.id)) {
        recSeen.add(item.id);
        recencyOrder.push(item.id);
      }
    }
    const rest = [...byConv.keys()].filter((id) => !recSeen.has(id)).sort((a, b) => {
      const ta = nextState.openedAt[a] || 0;
      const tb = nextState.openedAt[b] || 0;
      return tb - ta;
    });
    for (const id of rest) recencyOrder.push(id);

    let urgentNeeded = urgentPending > 0
      ? Math.max(0, Math.min(urgentPending, thresholds.maxOpensPerCycle) - Math.max(0, maxOpenTabs - openDistinctCount - openItems.length))
      : 0;

    if (urgentNeeded > 0) {
      const evictable = recencyOrder
        .filter((convId) => !pinWatchIds.has(convId) && !flaggedOrRunning.has(convId))
        .reverse();
      for (const convId of evictable) {
        if (urgentNeeded <= 0) break;
        const list = byConv.get(convId) || [];
        for (const t of list) {
          if (closedSet.has(t.id)) continue;
          const info = tabInfos.get(t.id);
          if (!info || info.busy || info.pendingAllows > 0) continue;
          closeTargetIds.push({ targetId: t.id, convId, reason: "urgent_evict" });
          closedSet.add(t.id);
          nextState.autoClosedAt[convId] = nowMs;
          urgentNeeded--;
          break;
        }
      }
    }

    const protectedSet = new Set<string>([...pinWatchIds, ...flaggedOrRunning, ...recencyOrder.slice(0, maxOpenTabs)]);
    const overBudget = byConv.size + openItems.length > maxOpenTabs;
    const reclaimable = recencyOrder
      .filter((convId) => !protectedSet.has(convId))
      .reverse(); // Oldest first.

    for (const convId of reclaimable) {
      const list = byConv.get(convId) || [];
      for (const t of list) {
        if (closedSet.has(t.id)) continue;
        const info = tabInfos.get(t.id);
        if (!info || info.busy || info.pendingAllows > 0) continue;
        const firstSeen = nextState.tabFirstSeenAt[t.id] || nowMs;
        const stillLoading = info.loading && nowMs - firstSeen < thresholds.loadingGraceMin * 60_000;
        if (stillLoading) continue;
        const highMem = info.memoryMb !== null && thresholds.maxTabMemoryMb > 0 && info.memoryMb > thresholds.maxTabMemoryMb;
        const lastActive = Math.max(info.lastActivityAt || 0, nextState.openedAt[convId] || 0, firstSeen);
        const idleLongEnough = nowMs - lastActive >= thresholds.closeIdleMin * 60_000;
        if (highMem && nowMs - firstSeen >= thresholds.loadingGraceMin * 60_000) {
          closeTargetIds.push({ targetId: t.id, convId, reason: "memory_reclaim" });
          closedSet.add(t.id);
          nextState.autoClosedAt[convId] = nowMs;
        } else if (overBudget && idleLongEnough) {
          closeTargetIds.push({ targetId: t.id, convId, reason: "idle_reclaim" });
          closedSet.add(t.id);
          nextState.autoClosedAt[convId] = nowMs;
        }
      }
    }
  }

  for (const [id, ts] of Object.entries(nextState.autoClosedAt)) {
    if (nowMs - ts > 24 * 3600_000) delete nextState.autoClosedAt[id];
  }
  for (const [id, ts] of Object.entries(manualClosed)) {
    if (nowMs - ts > 7 * 24 * 3600_000) delete manualClosed[id];
  }

  return { openItems, closeTargetIds, nextState };
}
