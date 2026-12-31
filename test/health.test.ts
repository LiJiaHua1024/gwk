import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_MODULES } from "../src/shared/modules.js";
import { DEFAULT_THRESHOLDS } from "../src/core/config.js";
import { evaluateHealthReload, planDriftRecovery, shouldWakeViewBlocked } from "../src/modules/health.js";
import { FocusLease } from "../src/cdp/focus-lease.js";

const baseInput = () => ({
  enabled: { ...DEFAULT_MODULES },
  thresholds: { ...DEFAULT_THRESHOLDS },
  nowMs: 10 * 60_000,
  busy: true,
  taskMode: false,
  hasComposer: true,
  loginLost: false,
  domSilentMs: 4 * 60_000,
  silentMs: 4 * 60_000,
  netArmed: true,
  openStreams: 0,
  netSilentMs: 4 * 60_000,
  skeletonSinceMs: 0,
  viewBlockedReason: null,
  viewBlockedSinceMs: 0,
  recentReloadTs: [] as number[],
});

test("evaluateHealthReload: dead-stream triggers by default and respects taskMode exemption & toggle", () => {
  assert.deepEqual(evaluateHealthReload(baseInput()), { shouldReload: true, reason: "net-stall" });
  assert.equal(evaluateHealthReload({ ...baseInput(), taskMode: true }).shouldReload, false);
  const off = { ...DEFAULT_MODULES, "health.netStallReload": false };
  assert.equal(evaluateHealthReload({ ...baseInput(), enabled: off }).shouldReload, false);
});

test("evaluateHealthReload: skeleton reload obeys hourly budget and cooldown", () => {
  const input = { ...baseInput(), busy: false, hasComposer: false, skeletonSinceMs: 10 * 60_000 - 120_000 };
  assert.deepEqual(evaluateHealthReload(input), { shouldReload: true, reason: "skeleton" });
  const cooling = evaluateHealthReload({ ...input, recentReloadTs: [10 * 60_000 - 60_000] });
  assert.equal(cooling.shouldReload, false);
  assert.equal(cooling.reason, "reload-cooldown");
  const exhausted = evaluateHealthReload({
    ...input,
    recentReloadTs: [10 * 60_000 - 50 * 60_000, 10 * 60_000 - 40 * 60_000, 10 * 60_000 - 30 * 60_000],
  });
  assert.equal(exhausted.shouldReload, false);
  assert.equal(exhausted.budgetExhausted, true);
});

test("evaluateHealthReload: dead-stream and silent-busy skip unhydrated view-blocked or zero-response tabs", () => {
  const unhydrated = {
    ...baseInput(),
    busy: true,
    taskMode: false,
    viewBlockedReason: "history-empty",
    viewBlockedSinceMs: 10 * 60_000 - 120_000,
    responses: 0,
    silentMs: 20 * 60_000,
  };
  assert.equal(evaluateHealthReload(unhydrated).shouldReload, false);
  assert.equal(evaluateHealthReload({ ...unhydrated, viewBlockedReason: null }).shouldReload, false);
  assert.deepEqual(evaluateHealthReload({ ...baseInput(), responses: 2 }), { shouldReload: true, reason: "net-stall" });
});

test("shouldWakeViewBlocked: wakes stalled shell states with exponential backoff and attempt cap", () => {
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 1000, nowMs: 5000 }),
    false,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 1000, nowMs: 11_000 }),
    true,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "load-error-visible", viewBlockedSinceMs: 1000, nowMs: 60_000 }),
    false,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 0, nowMs: 100_000, lastWakeAt: 80_000, wakeAttempts: 1 }),
    false,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 1000, nowMs: 126_000, lastWakeAt: 80_000, wakeAttempts: 1 }),
    true,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 1000, nowMs: 160_000, lastWakeAt: 80_000, wakeAttempts: 2 }),
    false,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 1000, nowMs: 171_000, lastWakeAt: 80_000, wakeAttempts: 2 }),
    true,
  );
  assert.equal(
    shouldWakeViewBlocked({ viewBlockedReason: "history-empty", viewBlockedSinceMs: 1000, nowMs: 900_000, lastWakeAt: 100_000, wakeAttempts: 4 }),
    false,
  );
});

test("evaluateHealthReload: stale-busy and stale-flag reload frozen task views", () => {
  const staleBusy = {
    ...baseInput(),
    busy: true,
    taskMode: true,
    responses: 2,
    openStreams: 0,
    domSilentMs: 130_000,
    sidebarSelfRunning: false,
    staleMismatchSinceMs: 10 * 60_000 - 130_000,
  };
  assert.deepEqual(evaluateHealthReload(staleBusy), { shouldReload: true, reason: "stale-busy" });
  assert.equal(evaluateHealthReload({ ...staleBusy, sidebarSelfRunning: true }).shouldReload, false);
  assert.equal(evaluateHealthReload({ ...staleBusy, sidebarSelfRunning: null }).shouldReload, false);
  assert.equal(evaluateHealthReload({ ...staleBusy, openStreams: 1 }).shouldReload, false);
  assert.equal(evaluateHealthReload({ ...staleBusy, domSilentMs: 60_000 }).shouldReload, false);

  const staleFlag = {
    ...baseInput(),
    busy: false,
    taskMode: true,
    responses: 2,
    openStreams: 0,
    domSilentMs: 70_000,
    pendingAllows: 0,
    sidebarSelfFlagged: true,
    staleMismatchSinceMs: 10 * 60_000 - 70_000,
  };
  assert.deepEqual(evaluateHealthReload(staleFlag), { shouldReload: true, reason: "stale-flag" });
  assert.equal(evaluateHealthReload({ ...staleFlag, pendingAllows: 1 }).shouldReload, false);
});

test("evaluateHealthReload: view-blocked reload skips freshly busy tabs and rescues persistently stuck ones after wakes", () => {
  const busyBlocked = {
    ...baseInput(),
    busy: true,
    viewBlockedReason: "history-empty",
    viewBlockedSinceMs: 10 * 60_000 - 120_000,
    wakeAttempts: 1,
  };
  assert.equal(evaluateHealthReload({ ...busyBlocked, taskMode: true }).shouldReload, false);
  assert.deepEqual(
    evaluateHealthReload({
      ...busyBlocked,
      taskMode: true,
      wakeAttempts: 2,
      viewBlockedSinceMs: 10 * 60_000 - 185_000,
    }),
    { shouldReload: true, reason: "view-blocked:history-empty" },
  );
  assert.deepEqual(evaluateHealthReload({ ...busyBlocked, busy: false }), {
    shouldReload: true,
    reason: "view-blocked:history-empty",
  });
});

test("planDriftRecovery and FocusLease serialize cleanly", async () => {
  const s1 = planDriftRecovery(undefined, 1000, 2, 5000);
  assert.equal(s1.action, "navigate");
  assert.equal(planDriftRecovery(s1.nextState, 2000, 2, 5000).action, "wait");
  const s2 = planDriftRecovery(s1.nextState, 7000, 2, 5000);
  assert.equal(s2.action, "navigate");
  assert.equal(planDriftRecovery(s2.nextState, 20000, 2, 5000).action, "give_up");

  const lease = new FocusLease();
  const events: string[] = [];
  await Promise.all([
    lease.withFocus(async () => {
      events.push("a:start");
      await new Promise((r) => setTimeout(r, 25));
      events.push("a:end");
    }),
    lease.withFocus(async () => {
      events.push("b:start");
      await new Promise((r) => setTimeout(r, 10));
      events.push("b:end");
    }),
  ]);
  assert.deepEqual(events, ["a:start", "a:end", "b:start", "b:end"]);
});
