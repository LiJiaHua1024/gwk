import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCustomInstructionEntries,
  buildCustomInstructions,
  buildGlobalMemoryPrompt,
  hasActiveHelpHandler,
  parseSentinels,
} from "../src/shared/sentinel.js";

test("parseSentinels: recognizes standalone CONTINUE, DISK_CLEANUP, DRIVE_WRITE, and HELP", () => {
  const input = [
    "本轮达到 120 步上限，进展已保存。",
    "<<<GW_REQ:CONTINUE>>>",
    "另外磁盘快满了：",
    "<<<GW_REQ:DISK_CLEANUP>>>",
    "<<<GW_REQ:DRIVE_WRITE>>>",
    "<<<GW_REQ:HELP: 需要重新登录内网 registry>>>",
    "<<<GW_REQ:HELP：中文冒号也兼容>>>",
  ].join("\n");
  const out = parseSentinels(input);
  assert.equal(out.length, 5);
  assert.deepEqual(
    out.map((r) => ({ kind: r.kind, reason: r.reason, lineIndex: r.lineIndex })),
    [
      { kind: "CONTINUE", reason: undefined, lineIndex: 1 },
      { kind: "DISK_CLEANUP", reason: undefined, lineIndex: 3 },
      { kind: "DRIVE_WRITE", reason: undefined, lineIndex: 4 },
      { kind: "HELP", reason: "需要重新登录内网 registry", lineIndex: 5 },
      { kind: "HELP", reason: "中文冒号也兼容", lineIndex: 6 },
    ],
  );
});

test("parseSentinels: CONTINUE matches broadly outside fences/blockquotes while side-effect markers stay line-anchored", () => {
  const input = [
    "```markdown",
    "<<<GW_REQ:CONTINUE>>>",
    "<<<GW_REQ:DISK_CLEANUP>>>",
    "```",
    "~~~text",
    "<<<GW_REQ:HELP: inside tilde fence>>>",
    "~~~",
    "> <<<GW_REQ:CONTINUE>>>",
    "  > <<<GW_REQ:DISK_CLEANUP>>>",
    "文档里讨论 `<<<GW_REQ:DISK_CLEANUP>>>` 不触发清盘。",
    "普通句子夹带 <<<GW_REQ:DRIVE_WRITE>>> 不触发授权。",
    "已达上限，请发送继续：`<<<GW_REQ:CONTINUE>>>`。",
    "- <<<GW_REQ:DISK_CLEANUP>>>。",
    "汇报完成，无需动作。",
  ].join("\n");
  const out = parseSentinels(input);
  assert.deepEqual(
    out.map((r) => r.kind),
    ["CONTINUE", "DISK_CLEANUP"],
  );
});

test("buildCustomInstructions: omits HELP and DRIVE_WRITE unless handlers are enabled and configured", () => {
  const minimal = buildCustomInstructions({
    lang: "zh",
    continueEnabled: true,
    diskCleanupEnabled: true,
    driveWriteEnabled: false,
    helpEnabled: hasActiveHelpHandler({ modules: { "supervision.manager": true }, supervision: { managerCommand: null } }),
  });
  assert.ok(minimal.includes("<<<GW_REQ:CONTINUE>>>"));
  assert.ok(minimal.includes("<<<GW_REQ:DISK_CLEANUP>>>"));
  assert.equal(minimal.includes("DRIVE_WRITE"), false);
  assert.equal(minimal.includes("HELP"), false);

  const withHelp = buildCustomInstructions({
    lang: "en",
    continueEnabled: true,
    diskCleanupEnabled: false,
    driveWriteEnabled: true,
    helpEnabled: hasActiveHelpHandler({ modules: { "supervision.notify": true }, supervision: { notifyWebhookUrl: "https://example.com/hook" } }),
  });
  assert.ok(withHelp.includes("<<<GW_REQ:DRIVE_WRITE>>>"));
  assert.ok(withHelp.includes("<<<GW_REQ:HELP:"));
  assert.equal(withHelp.includes("DISK_CLEANUP"), false);

  const mem = buildGlobalMemoryPrompt({ lang: "zh", continueEnabled: true, diskCleanupEnabled: true, driveWriteEnabled: false, helpEnabled: false });
  assert.ok(mem.includes("全局记忆"));
  assert.ok(mem.includes("<<<GW_REQ:CONTINUE>>>"));
  assert.equal(mem.includes("HELP"), false);

  const entries = buildCustomInstructionEntries({
    lang: "zh",
    continueEnabled: true,
    diskCleanupEnabled: true,
    driveWriteEnabled: true,
    helpEnabled: false,
    driveBusFolder: ".custom-bus",
  });
  assert.deepEqual(entries.map((e) => e.kind), ["CONTINUE", "DISK_CLEANUP", "DRIVE_WRITE"]);
  assert.ok(entries[2].text.includes(".custom-bus"));
  assert.equal(entries.some((e) => e.text.includes("监听此对话") || e.text.includes("写保护拦截")), false);
});
