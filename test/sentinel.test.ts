import test from "node:test";
import assert from "node:assert/strict";
import { parseSentinels } from "../src/shared/sentinel.js";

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

test("parseSentinels: ignores fenced code blocks, tilde fences, blockquotes, and inline mentions", () => {
  const input = [
    "文档里写着 `<<<GW_REQ:CONTINUE>>>` 不要触发。",
    "普通正文夹带 <<<GW_REQ:CONTINUE>>> 也不要触发。",
    "```markdown",
    "<<<GW_REQ:CONTINUE>>>",
    "<<<GW_REQ:DISK_CLEANUP>>>",
    "```",
    "~~~text",
    "<<<GW_REQ:HELP: inside tilde fence>>>",
    "~~~",
    "> <<<GW_REQ:CONTINUE>>>",
    "  > <<<GW_REQ:DISK_CLEANUP>>>",
    "汇报完成，无需继续。",
  ].join("\n");
  assert.deepEqual(parseSentinels(input), []);
});
