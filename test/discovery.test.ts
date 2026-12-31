import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_THRESHOLDS } from "../src/core/config.js";
import { emptyDiscoveryState, planDiscovery, type TabRuntimeInfo } from "../src/modules/discovery.js";
import type { SidebarItem } from "../src/shared/types.js";

const convOf = (url: string) => url.match(/\/app\/([\w-]+)/)?.[1] || null;

test("planDiscovery: closes duplicate tabs immediately and caps maxOpenTabs", () => {
  const sidebar: SidebarItem[] = [
    { id: "c1", title: "One", href: "/app/c1", pinned: false },
    { id: "c2", title: "Two", href: "/app/c2", pinned: false },
    { id: "c3", title: "Three", href: "/app/c3", pinned: false },
  ];
  const targets = [
    { id: "t1", url: "https://gemini.google.com/app/c1" },
    { id: "t1-dup", url: "https://gemini.google.com/app/c1" },
    { id: "t2", url: "https://gemini.google.com/app/c2" },
  ];
  const infos = new Map<string, TabRuntimeInfo>([
    ["t1", { targetId: "t1", convId: "c1", busy: false, pendingAllows: 0, loading: false, memoryMb: 200, lastActivityAt: 1000 }],
    ["t2", { targetId: "t2", convId: "c2", busy: false, pendingAllows: 0, loading: false, memoryMb: 200, lastActivityAt: 1000 }],
  ]);
  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets,
    tabInfos: infos,
    pinWatchIds: new Set(),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state: emptyDiscoveryState(),
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 2 },
    nowMs: 10_000,
    convOf,
  });
  assert.deepEqual(plan.closeTargetIds, [{ targetId: "t1-dup", convId: "c1", reason: "duplicate" }]);
  assert.equal(plan.openItems.length, 0); // Budget is 2 and c1+c2 are open.
  // c3 must remain unseen so it opens as soon as a slot frees up.
  assert.equal(plan.nextState.seenIds.includes("c3"), false);
});

test("planDiscovery: protects busy/pending/pinWatch tabs and probes pinned items when spare slot exists", () => {
  const sidebar: SidebarItem[] = [
    { id: "p1", title: "Pinned 1", href: "/app/p1", pinned: true },
    { id: "p2", title: "Pinned 2", href: "/app/p2", pinned: true },
    { id: "r1", title: "Recent 1", href: "/app/r1", pinned: false },
    { id: "r2", title: "Recent 2", href: "/app/r2", pinned: false },
  ];
  const state = emptyDiscoveryState();
  state.seenIds = ["r1", "r2"];
  state.openedAt = { r1: 0, r2: 0 };
  const infos = new Map<string, TabRuntimeInfo>([
    ["tr1", { targetId: "tr1", convId: "r1", busy: false, pendingAllows: 1, loading: false, memoryMb: 150, lastActivityAt: 0 }],
    ["tr2", { targetId: "tr2", convId: "r2", busy: false, pendingAllows: 0, loading: false, memoryMb: 150, lastActivityAt: 0 }],
  ]);
  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets: [
      { id: "tr1", url: "https://gemini.google.com/app/r1" },
      { id: "tr2", url: "https://gemini.google.com/app/r2" },
    ],
    tabInfos: infos,
    pinWatchIds: new Set(["p1"]),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state,
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 3, closeIdleMin: 1, pinnedProbeIntervalSec: 10 },
    nowMs: 120_000,
    convOf,
  });
  assert.equal(plan.openItems[0]?.id, "p1");
  assert.equal(plan.openItems[0]?.reason, "pin_watch");
  // r1 has a pending Allow so it must NOT be reclaimed!
  assert.equal(plan.closeTargetIds.some((c) => c.convId === "r1"), false);
});

test("planDiscovery: opens pinned conversations displaying live running spinner without keeping idle pinned chats open", () => {
  const sidebar: SidebarItem[] = [
    { id: "p-idle", title: "Idle Pin", href: "/app/p-idle", pinned: true, running: false },
    { id: "p-run", title: "Running Pin", href: "/app/p-run", pinned: true, running: true },
  ];
  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets: [],
    tabInfos: new Map(),
    pinWatchIds: new Set(),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state: emptyDiscoveryState(),
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 3, pinnedProbeIntervalSec: 0 },
    nowMs: 10_000,
    convOf,
  });
  assert.deepEqual(plan.openItems.map((i) => ({ id: i.id, reason: i.reason })), [{ id: "p-run", reason: "pinned_running" }]);
});

test("planDiscovery: does not exceed maxOpenTabs for pinWatch or pinned_running when slots are full", () => {
  const sidebar: SidebarItem[] = [
    { id: "c1", title: "Open 1", href: "/app/c1", pinned: false },
    { id: "c2", title: "Open 2", href: "/app/c2", pinned: false },
    { id: "p-watch", title: "Watch Pin", href: "/app/p-watch", pinned: true },
    { id: "p-run", title: "Running Pin", href: "/app/p-run", pinned: true, running: true },
  ];
  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets: [
      { id: "t1", url: "https://gemini.google.com/app/c1" },
      { id: "t2", url: "https://gemini.google.com/app/c2" },
    ],
    tabInfos: new Map(),
    pinWatchIds: new Set(["p-watch"]),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state: emptyDiscoveryState(),
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 2, pinnedProbeIntervalSec: 0 },
    nowMs: 10_000,
    convOf,
  });
  assert.equal(plan.openItems.length, 0);
});

test("planDiscovery: keeps manually closed chats closed while idle, reopens auto-closed recent chats, and seeds idle baseline", () => {
  const sidebar: SidebarItem[] = [
    { id: "m-idle", title: "Manual Idle", href: "/app/m-idle", pinned: false, running: false },
    { id: "m-run", title: "Manual Running", href: "/app/m-run", pinned: true, running: true },
    { id: "a-idle", title: "Auto Idle", href: "/app/a-idle", pinned: false, running: false },
    { id: "b-idle", title: "Old Idle", href: "/app/b-idle", pinned: false, running: false },
  ];
  const state = emptyDiscoveryState();
  state.seenIds = ["m-idle", "m-run", "a-idle"];
  state.manualClosedAt = { "m-idle": 1000, "m-run": 1000 };
  state.autoClosedAt = { "a-idle": 1000 };

  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets: [],
    tabInfos: new Map(),
    pinWatchIds: new Set(),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state,
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 10, reopenCooldownMin: 1, pinnedProbeIntervalSec: 0 },
    nowMs: 600_000,
    convOf,
    seedIdleBaseline: true,
  });

  assert.deepEqual(
    plan.openItems.map((i) => ({ id: i.id, reason: i.reason })),
    [
      { id: "m-run", reason: "pinned_running" },
      { id: "a-idle", reason: "reopen" },
    ],
  );
  assert.equal(plan.nextState.manualClosedAt?.["m-run"], undefined);
  assert.equal(Boolean(plan.nextState.manualClosedAt?.["m-idle"]), true);
  assert.equal(plan.nextState.seenIds.includes("b-idle"), true);
});

test("planDiscovery: prioritizes flagged chats and urgently evicts idle tabs to free slots", () => {
  const sidebar: SidebarItem[] = [
    { id: "old-idle", title: "Old Idle", href: "/app/old-idle", pinned: false, running: false, needsAction: false },
    { id: "flag-1", title: "Flagged", href: "/app/flag-1", pinned: false, running: false, needsAction: true },
    { id: "run-1", title: "Running", href: "/app/run-1", pinned: false, running: true, needsAction: false },
  ];
  const infos = new Map<string, TabRuntimeInfo>([
    ["t-old", { targetId: "t-old", convId: "old-idle", busy: false, pendingAllows: 0, loading: false, memoryMb: 80, lastActivityAt: 1000 }],
  ]);
  const state = emptyDiscoveryState();
  state.manualClosedAt = { "flag-1": 500 };

  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets: [{ id: "t-old", url: "https://gemini.google.com/app/old-idle" }],
    tabInfos: infos,
    pinWatchIds: new Set(),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state,
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 1, closeIdleMin: 30, pinnedProbeIntervalSec: 0 },
    nowMs: 2000,
    convOf,
  });

  assert.deepEqual(plan.closeTargetIds, [{ targetId: "t-old", convId: "old-idle", reason: "urgent_evict" }]);
  assert.equal(plan.nextState.manualClosedAt?.["flag-1"], undefined);

  // Next cycle once t-old closes, flag-1 opens immediately with reason "flagged".
  const plan2 = planDiscovery({
    sidebarItems: sidebar,
    targets: [],
    tabInfos: new Map(),
    pinWatchIds: new Set(),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state: plan.nextState,
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 1, closeIdleMin: 30, pinnedProbeIntervalSec: 0 },
    nowMs: 4000,
    convOf,
  });
  assert.deepEqual(plan2.openItems.map((i) => ({ id: i.id, reason: i.reason })), [{ id: "flag-1", reason: "flagged" }]);
});

test("planDiscovery: never auto-opens paused conversations even when running or flagged", () => {
  const sidebar: SidebarItem[] = [
    { id: "paused-run", title: "Paused Running", href: "/app/paused-run", pinned: true, running: true, needsAction: true },
  ];
  const plan = planDiscovery({
    sidebarItems: sidebar,
    targets: [],
    tabInfos: new Map(),
    pinWatchIds: new Set(["paused-run"]),
    pausedIds: new Set(["paused-run"]),
    autoOpenEnabled: true,
    memoryReclaimEnabled: true,
    dedupeEnabled: true,
    state: emptyDiscoveryState(),
    thresholds: { ...DEFAULT_THRESHOLDS, maxOpenTabs: 5, pinnedProbeIntervalSec: 0 },
    nowMs: 5000,
    convOf,
  });
  assert.equal(plan.openItems.length, 0);
});
