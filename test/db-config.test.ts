import test from "node:test";
import assert from "node:assert/strict";
import { defaultConfig } from "../src/core/config.js";
import { resolveEffectiveModules } from "../src/shared/modules.js";
import { GwkStore } from "../src/store/db.js";

test("GwkStore + module overrides: persists distinct turns even with identical text", () => {
  const store = new GwkStore(":memory:");
  try {
    const cfg = defaultConfig();
    store.upsertConversation({ id: "conv-1", title: "Alpha", pinned: true, pinWatch: true });
    store.setModuleOverride("conv-1", "approval.choiceCard", true);
    store.setModuleOverride("conv-1", "health.netStallReload", false);

    const meta = store.getConversation("conv-1")!;
    assert.equal(meta.pinned, true);
    assert.equal(meta.pinWatch, true);
    const eff = resolveEffectiveModules(cfg, meta.overrides);
    assert.equal(eff["approval.choiceCard"], true);
    assert.equal(eff["health.netStallReload"], false);
    assert.equal(eff["approval.autoAllow"], true); // Inherited default.

    store.setModuleOverride("conv-1", "health.netStallReload", null);
    assert.equal(resolveEffectiveModules(cfg, store.getConversation("conv-1")!.overrides)["health.netStallReload"], true);

    // Two distinct turn keys with the exact same textHash must both coexist.
    store.upsertTurn({
      convId: "conv-1", turnKey: "rid:r_1", source: "sentinel", state: "sent",
      textHash: "same-hash", attempts: 1, reconcileChecks: 0, clickAttempted: true,
      journalJson: null, decisionLabel: "CONTINUE", lastError: null, createdAt: 100, updatedAt: 100,
    });
    store.upsertTurn({
      convId: "conv-1", turnKey: "rid:r_2", source: "sentinel", state: "sent",
      textHash: "same-hash", attempts: 1, reconcileChecks: 0, clickAttempted: true,
      journalJson: null, decisionLabel: "CONTINUE", lastError: null, createdAt: 200, updatedAt: 200,
    });
    assert.equal(store.listTurnsByState("conv-1", ["sent"]).length, 2);

    store.recordReload("conv-1", "net-stall", 5000);
    assert.deepEqual(store.getReloadTimestamps("conv-1", 0), [5000]);

    store.addAudit({ ts: 5000, convId: "conv-1", category: "continue", action: "sentinel", outcome: "ok", summary: "ok" });
    assert.equal(store.listAudit({ convId: "conv-1" }).length, 1);
  } finally {
    store.close();
  }
});
