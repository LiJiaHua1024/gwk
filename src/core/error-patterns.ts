export const BUILTIN_ERROR_PATTERNS: RegExp[] = [
  /gemini\s*目前无法回答[。,.，\s]*请稍后重试/i,
  /gemini\s*is\s*unable\s*to\s*(?:respond|answer)[^.\n]{0,40}try\s*again/i,
  /出错了[，,。\s]*请稍后.{0,4}再?试/i,
  /出现错误[，,。\s]*请重试/i,
  /无法生成回复[，,。\s]*请稍后重试/i,
  /something went wrong[,.\s]*please try again/i,
  /an error occurred[,.\s]*please try again/i,
  /couldn['’]?t generate a response[,.\s]*please try again/i,
  /response interrupted[,.\s]*please try again/i,
];

export const BUILTIN_DISK_FULL_PATTERNS: RegExp[] = [
  /no space left on device/i,
  /\bENOSPC\b/,
  /disk quota exceeded/i,
  /OCI runtime exec failed[^\n]{0,120}(?:space|disk|readonly|read-only|no such)/i,
  /\/dev\/vdb[^\n]{0,40}100%/i,
  /磁盘(?:空间)?已满/,
  /存储空间不足/,
];

function compileExtra(extra: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const raw of extra || []) {
    if (!raw || typeof raw !== "string") continue;
    try {
      out.push(new RegExp(raw, "i"));
    } catch {
      // Invalid user regex is safely skipped rather than crashing the watcher.
    }
  }
  return out;
}

export function matchRetryableError(text: string | null | undefined, extraPatterns: string[] = []): string | null {
  if (!text || typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 1000) return null;
  const all = [...BUILTIN_ERROR_PATTERNS, ...compileExtra(extraPatterns)];
  for (const re of all) {
    const m = trimmed.match(re);
    if (m) return m[0];
  }
  return null;
}

export const BUILTIN_DRIVE_WRITE_BLOCK_PATTERNS: RegExp[] = [
  /blocked unrequested workspace write/i,
  /did not clearly ask to create or modify a persistent google doc,?\s*sheet,?\s*or drive file/i,
  /未明确要求创建或修改持久(?:性|化)?\s*google\s*(?:文档|表格|云端硬盘|drive)/i,
];

export function matchDriveWriteBlocked(text: string | null | undefined): string | null {
  if (!text || typeof text !== "string") return null;
  for (const re of BUILTIN_DRIVE_WRITE_BLOCK_PATTERNS) {
    const m = text.match(re);
    if (m) return m[0];
  }
  return null;
}

export function matchDiskFull(text: string | null | undefined, extraPatterns: string[] = []): string | null {
  if (!text || typeof text !== "string") return null;
  const all = [...BUILTIN_DISK_FULL_PATTERNS, ...compileExtra(extraPatterns)];
  for (const re of all) {
    const m = text.match(re);
    if (m) return m[0];
  }
  return null;
}
