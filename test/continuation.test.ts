import test from "node:test";
import assert from "node:assert/strict";
import { matchDiskFull, matchDriveWriteBlocked, matchRetryableError } from "../src/core/error-patterns.js";
import { canRetryPreClickFailure, checkContinuePreconditions } from "../src/modules/continuation.js";

test("matchRetryableError: matches user-observed Gemini error and ignores normal prose", () => {
  assert.ok(matchRetryableError("Gemini 目前无法回答。请稍后重试。"));
  assert.ok(matchRetryableError("出错了，请稍后再试"));
  assert.ok(matchRetryableError("Something went wrong, please try again."));
  assert.equal(matchRetryableError("我已经为你修好了重试逻辑和错误处理。"), null);
  assert.ok(matchRetryableError("自定义网关限流码 9901", ["限流码 9901"]));
});

test("matchDiskFull: catches ENOSPC, no space left, and Chinese phrasing", () => {
  assert.ok(matchDiskFull("write failed: no space left on device"));
  assert.ok(matchDiskFull("OCI runtime exec failed: readonly disk space"));
  assert.ok(matchDiskFull("当前沙箱磁盘空间已满，请清理"));
  assert.equal(matchDiskFull("磁盘使用率 38%，空间充足。"), null);
});

test("matchDriveWriteBlocked: catches Workspace write-protection block", () => {
  assert.ok(matchDriveWriteBlocked("Blocked unrequested Workspace write: the user did not clearly ask to create or modify a persistent Google Doc, Sheet, or Drive file."));
  assert.equal(matchDriveWriteBlocked("已成功写入本地文件。"), null);
});

test("checkContinuePreconditions: blocks busy/pending/draft and supersedes stale turns", () => {
  const base = {
    ok: true,
    busy: false,
    pending: 0,
    composerText: "",
    lastUserTextHash: "u1",
    lastResponseKey: "rid:r1",
    noticeKey: null,
  };
  assert.equal(checkContinuePreconditions(base, { source: "sentinel", expectedResponseKey: "rid:r1", expectedUserHash: "u1", continueText: "继续" }).ok, true);
  assert.equal(checkContinuePreconditions({ ...base, busy: true }, { source: "sentinel", continueText: "继续" }).reason, "page-busy");
  assert.equal(checkContinuePreconditions({ ...base, pending: 1 }, { source: "sentinel", continueText: "继续" }).reason, "pending-approvals");
  assert.equal(checkContinuePreconditions({ ...base, composerText: "人工草稿" }, { source: "sentinel", continueText: "继续" }).reason, "composer-has-draft");
  assert.equal(checkContinuePreconditions({ ...base, lastUserTextHash: "u2" }, { source: "sentinel", expectedUserHash: "u1", continueText: "继续" }).status, "superseded");
  assert.equal(checkContinuePreconditions({ ...base, lastResponseKey: "rid:r2" }, { source: "sentinel", expectedResponseKey: "rid:r1", continueText: "继续" }).status, "superseded");
});

test("canRetryPreClickFailure: retries transient pre-click blocks only and respects backoff and caps", () => {
  const base = { state: "failed", clickAttempted: false, attempts: 1, updatedAt: 10_000, lastError: "page-busy" };
  assert.equal(canRetryPreClickFailure(base, { nowMs: 20_000 }), false);
  assert.equal(canRetryPreClickFailure(base, { nowMs: 26_000 }), true);
  assert.equal(canRetryPreClickFailure({ ...base, clickAttempted: true }, { nowMs: 90_000 }), false);
  assert.equal(canRetryPreClickFailure({ ...base, state: "uncertain" }, { nowMs: 90_000 }), false);
  assert.equal(canRetryPreClickFailure({ ...base, lastError: "composer-has-draft" }, { nowMs: 90_000 }), false);
  assert.equal(canRetryPreClickFailure({ ...base, attempts: 5 }, { nowMs: 900_000, maxAttempts: 5 }), false);
});
