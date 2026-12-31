import type { SentinelRequest } from "./types.js";

const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const CONTINUE_LINE_RE = /^<<<GW_REQ:CONTINUE>>>$/;
const DISK_CLEANUP_LINE_RE = /^<<<GW_REQ:DISK_CLEANUP>>>$/;
const DRIVE_WRITE_LINE_RE = /^<<<GW_REQ:DRIVE_WRITE>>>$/;
const HELP_LINE_RE = /^<<<GW_REQ:HELP(?:[:：]\s*([^>\r\n]+?))?\s*>>>$/;

/**
 * Parse standalone gwk sentinel lines from Gemini response text.
 * Strictly ignores fenced code blocks (``` / ~~~), blockquotes (>), and inline markers.
 * Each line match carries its lineIndex so identical markers across turns never collide.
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
    // Ignore Markdown blockquotes and lines mentioning markers inline.
    if (trimmed.startsWith(">")) continue;
    if (!trimmed.startsWith("<<<GW_REQ:") || !trimmed.endsWith(">>>")) continue;
    if (trimmed.includes("`")) continue;

    if (CONTINUE_LINE_RE.test(trimmed)) {
      requests.push({ kind: "CONTINUE", lineIndex: i, rawLine: trimmed });
      continue;
    }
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

export const CUSTOM_INSTRUCTIONS_ZH = `我本地有 gwk 守护程序监听此对话。需要它替我动作时，在回复末尾另起一行只输出对应标记（不要放进代码块、引用块或列表符号后）：
<<<GW_REQ:CONTINUE>>> — 撞到步数/轮次上限或中途暂停，需要回复“继续”才能接着执行。
<<<GW_REQ:DISK_CLEANUP>>> — 云端沙箱磁盘已满且命令无法自清，需要从设置页重置远程代码执行数据。
<<<GW_REQ:DRIVE_WRITE>>> — Google Drive 总线写入被平台写保护拦截（如 Blocked unrequested Workspace write），需要我显式授权写入本地通信总线目录。
<<<GW_REQ:HELP: 一句话原因>>> — 遇到你无法自行解决的阻塞（如授权/重置后仍异常、需要人工判断或本地介入）。
正常汇报最终结果、或正在等待异步子智能体完成时，不要输出以上标记。`;

export const CUSTOM_INSTRUCTIONS_EN = `A local gwk watcher monitors this chat. When you need it to act, put the matching marker alone on its own line at the end of your reply (outside code blocks, blockquotes, and list bullets):
<<<GW_REQ:CONTINUE>>> — you hit a step/turn limit or paused mid-task and need a "continue" reply to proceed.
<<<GW_REQ:DISK_CLEANUP>>> — the remote sandbox disk is full and commands cannot clear it, so remote code execution data must be reset.
<<<GW_REQ:DRIVE_WRITE>>> — Google Drive bus writes are blocked by platform write protection (e.g., Blocked unrequested Workspace write) and you need explicit authorization to write to the local bus folder.
<<<GW_REQ:HELP: one-line reason>>> — you hit a blocker you cannot resolve yourself and need human or manager intervention.
Do not emit these markers on final reports or while waiting for background subagents.`;
