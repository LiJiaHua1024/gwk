import type { SentinelRequest } from "./types.js";

const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const CONTINUE_ANY_RE = /<<<GW_REQ:CONTINUE>>>/g;
const STANDALONE_PREFIX_RE = /^(?:[-*•]\s*)?/;
const STANDALONE_SUFFIX_RE = /[。.!！]*$/;
const DISK_CLEANUP_LINE_RE = /^(?:[-*•]\s*)?<<<GW_REQ:DISK_CLEANUP>>>[。.!！]*$/;
const DRIVE_WRITE_LINE_RE = /^(?:[-*•]\s*)?<<<GW_REQ:DRIVE_WRITE>>>[。.!！]*$/;
const HELP_LINE_RE = /^(?:[-*•]\s*)?<<<GW_REQ:HELP(?:[:：]\s*([^>\r\n]+?))?\s*>>>[。.!！]*$/;

/**
 * Risk-asymmetric sentinel parser:
 * - CONTINUE (cheap false positive, catastrophic overnight false negative): matches anywhere outside fenced code blocks and blockquotes (including bullets, trailing punctuation, or inline backticks).
 * - DISK_CLEANUP / DRIVE_WRITE / HELP (higher side-effect cost): relaxed standalone line (allows optional Markdown bullet, trailing punctuation, and ASCII/Chinese colon; still ignores fences, blockquotes, and inline prose).
 */
export function parseSentinels(text: string): SentinelRequest[] {
  if (!text || typeof text !== "string") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const requests: SentinelRequest[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    const fenceMatch = raw.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }

    if (inFence) continue;
    if (trimmed.startsWith(">")) continue;

    // Asymmetric rule: CONTINUE triggers broadly outside fences and blockquotes so long runs never stall overnight.
    if (CONTINUE_ANY_RE.test(trimmed)) {
      CONTINUE_ANY_RE.lastIndex = 0;
      requests.push({ kind: "CONTINUE", lineIndex: i, rawLine: trimmed });
    }
    CONTINUE_ANY_RE.lastIndex = 0;

    if (!trimmed.includes("<<<GW_REQ:")) continue;
    const bare = trimmed.replace(STANDALONE_PREFIX_RE, "").replace(STANDALONE_SUFFIX_RE, "");
    if (bare.includes("`")) continue;

    if (DISK_CLEANUP_LINE_RE.test(trimmed)) {
      requests.push({ kind: "DISK_CLEANUP", lineIndex: i, rawLine: trimmed });
      continue;
    }
    if (DRIVE_WRITE_LINE_RE.test(trimmed)) {
      requests.push({ kind: "DRIVE_WRITE", lineIndex: i, rawLine: trimmed });
      continue;
    }
    const helpMatch = trimmed.match(HELP_LINE_RE);
    if (helpMatch) {
      requests.push({
        kind: "HELP",
        reason: (helpMatch[1] || "未说明具体原因").trim().slice(0, 300),
        lineIndex: i,
        rawLine: trimmed,
      });
    }
  }

  return requests;
}

export interface CustomInstructionOptions {
  lang?: "zh" | "en";
  continueEnabled?: boolean;
  diskCleanupEnabled?: boolean;
  driveWriteEnabled?: boolean;
  helpEnabled?: boolean;
  driveBusFolder?: string;
}

export interface CustomInstructionEntry {
  kind: "CONTINUE" | "DISK_CLEANUP" | "DRIVE_WRITE" | "HELP";
  text: string;
}

export function hasActiveHelpHandler(config: {
  modules: Record<string, boolean>;
  supervision?: { managerCommand?: string | null; notifyCommand?: string | null; notifyWebhookUrl?: string | null };
}): boolean {
  const s = config.supervision || {};
  const managerReady = config.modules["supervision.manager"] === true && !!s.managerCommand?.trim();
  const notifyReady = config.modules["supervision.notify"] === true && !!(s.notifyCommand?.trim() || s.notifyWebhookUrl?.trim());
  return managerReady || notifyReady;
}

export function buildCustomInstructionEntries(opts: CustomInstructionOptions = {}): CustomInstructionEntry[] {
  const lang = opts.lang === "en" ? "en" : "zh";
  const includeContinue = opts.continueEnabled !== false;
  const includeDisk = opts.diskCleanupEnabled !== false;
  const includeDrive = opts.driveWriteEnabled === true;
  const includeHelp = opts.helpEnabled === true;
  const folder = (opts.driveBusFolder || ".gw-repl-bus").trim() || ".gw-repl-bus";

  const entries: CustomInstructionEntry[] = [];
  if (lang === "zh") {
    if (includeContinue) {
      entries.push({
        kind: "CONTINUE",
        text: "仅在任务尚未完成、需要用户回复“继续”后才能推进时，在回复末尾输出 <<<GW_REQ:CONTINUE>>>；汇报最终结果或等待后台任务时，直接说明进展，不输出该标记。",
      });
    }
    if (includeDisk) {
      entries.push({
        kind: "DISK_CLEANUP",
        text: "工作空间磁盘空间不足且无法自行清理、需要用户在设置中清理临时数据时，在回复末尾单独一行输出 <<<GW_REQ:DISK_CLEANUP>>>。",
      });
    }
    if (includeDrive) {
      entries.push({
        kind: "DRIVE_WRITE",
        text: `需要在 Google Drive 的 ${folder} 目录创建或修改文件、并需要用户明确同意时，在回复末尾单独一行输出 <<<GW_REQ:DRIVE_WRITE>>>。`,
      });
    }
    if (includeHelp) {
      entries.push({
        kind: "HELP",
        text: "遇到无法自行解决的阻塞、需要用户介入处理时，在回复末尾单独一行输出 <<<GW_REQ:HELP: 一句话原因>>>。",
      });
    }
    return entries;
  }

  if (includeContinue) {
    entries.push({
      kind: "CONTINUE",
      text: 'Output <<<GW_REQ:CONTINUE>>> at the end of the reply only when a task is incomplete and requires a "continue" reply to proceed; when presenting a final report or waiting on background tasks, state progress directly without this marker.',
    });
  }
  if (includeDisk) {
    entries.push({
      kind: "DISK_CLEANUP",
      text: "When workspace disk space is insufficient, cannot be cleared directly, and temporary data must be cleared in settings, output <<<GW_REQ:DISK_CLEANUP>>> on its own line at the end of the reply.",
    });
  }
  if (includeDrive) {
    entries.push({
      kind: "DRIVE_WRITE",
      text: `When a task needs to create or modify files in the Google Drive ${folder} folder and requires explicit user consent, output <<<GW_REQ:DRIVE_WRITE>>> on its own line at the end of the reply.`,
    });
  }
  if (includeHelp) {
    entries.push({
      kind: "HELP",
      text: "When blocked by an issue that cannot be resolved independently and requires user intervention, output <<<GW_REQ:HELP: one-line reason>>> on its own line at the end of the reply.",
    });
  }
  return entries;
}

export function buildCustomInstructions(opts: CustomInstructionOptions = {}): string {
  return buildCustomInstructionEntries(opts).map((e) => e.text).join("\n");
}

export function buildGlobalMemoryPrompt(opts: CustomInstructionOptions = {}): string {
  const rules = buildCustomInstructions(opts);
  if (!rules) return "";
  if (opts.lang === "en") {
    return `Save each rule below to global memory and apply it under the stated condition in future tasks:\n\n${rules}`;
  }
  return `请将以下规则逐条写入全局记忆，并在后续任务中按对应条件使用：\n\n${rules}`;
}

// Default minimal standalone snippets omit DRIVE_WRITE and HELP unless their handlers are explicitly configured.
export const CUSTOM_INSTRUCTIONS_ZH = buildCustomInstructions({ lang: "zh", continueEnabled: true, diskCleanupEnabled: true, driveWriteEnabled: false, helpEnabled: false });
export const CUSTOM_INSTRUCTIONS_EN = buildCustomInstructions({ lang: "en", continueEnabled: true, diskCleanupEnabled: true, driveWriteEnabled: false, helpEnabled: false });
