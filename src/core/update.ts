import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { UpdateConfig, UpdateStatus } from "../shared/types.js";

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function readPackageVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [path.resolve(here, "../../package.json"), path.resolve(here, "../package.json")];
    for (const file of candidates) {
      if (!fs.existsSync(file)) continue;
      const pkg = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: unknown };
      if (typeof pkg.version === "string" && pkg.version.trim()) return pkg.version.trim();
    }
  } catch {}
  return "0.1.0";
}

export function isValidRepoSlug(repo: unknown): repo is string {
  return typeof repo === "string" && REPO_SLUG_RE.test(repo.trim());
}

export function normalizeVersion(raw: string): string | null {
  const m = raw.trim().match(SEMVER_RE);
  if (!m) return null;
  return `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ""}`;
}

function compareIdentifiers(a: string, b: string): number {
  const aNum = /^\d+$/.test(a);
  const bNum = /^\d+$/.test(b);
  if (aNum && bNum) {
    const na = Number(a);
    const nb = Number(b);
    return na === nb ? 0 : na > nb ? 1 : -1;
  }
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a === b ? 0 : a > b ? 1 : -1;
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const ma = a.trim().match(SEMVER_RE);
  const mb = b.trim().match(SEMVER_RE);
  if (!ma || !mb) return null;
  for (let i = 1; i <= 3; i++) {
    const na = Number(ma[i]);
    const nb = Number(mb[i]);
    if (na !== nb) return na > nb ? 1 : -1;
  }
  const pa = ma[4];
  const pb = mb[4];
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  const partsA = pa.split(".");
  const partsB = pb.split(".");
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    if (partsA[i] === undefined) return -1;
    if (partsB[i] === undefined) return 1;
    const cmp = compareIdentifiers(partsA[i], partsB[i]);
    if (cmp !== 0) return cmp as -1 | 1;
  }
  return 0;
}

export function emptyUpdateStatus(currentVersion: string): UpdateStatus {
  return {
    currentVersion,
    latestVersion: null,
    hasUpdate: false,
    releaseUrl: null,
    source: null,
    checkedAt: null,
    checking: false,
    error: null,
  };
}

export function hydrateUpdateStatus(cached: Partial<UpdateStatus> | null | undefined, currentVersion: string): UpdateStatus {
  const base = emptyUpdateStatus(currentVersion);
  if (!cached) return base;
  const latestVersion = typeof cached.latestVersion === "string" ? cached.latestVersion : null;
  const cmp = latestVersion ? compareSemver(latestVersion, currentVersion) : null;
  return {
    currentVersion,
    latestVersion,
    hasUpdate: cmp === 1,
    releaseUrl: typeof cached.releaseUrl === "string" ? cached.releaseUrl : null,
    source: cached.source === "release" || cached.source === "package" ? cached.source : null,
    checkedAt: typeof cached.checkedAt === "number" ? cached.checkedAt : null,
    checking: false,
    error: typeof cached.error === "string" ? cached.error : null,
  };
}

export function shouldAutoCheckUpdate(cfg: UpdateConfig, status: UpdateStatus, nowMs = Date.now()): boolean {
  if (!cfg.autoCheck) return false;
  if (!status.checkedAt) return true;
  const intervalMs = Math.max(1, cfg.intervalHours) * 3600_000;
  return nowMs - status.checkedAt >= intervalMs;
}

export async function checkForUpdates({
  currentVersion,
  repo,
  fetchImpl = fetch,
  timeoutMs = 8000,
  nowMs = Date.now(),
}: {
  currentVersion: string;
  repo: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<UpdateStatus> {
  const slug = repo.trim();
  if (!isValidRepoSlug(slug)) {
    return { ...emptyUpdateStatus(currentVersion), checkedAt: nowMs, error: "invalid-repo" };
  }
  const headers = {
    accept: "application/vnd.github+json",
    "user-agent": `gwk/${currentVersion}`,
  };

  try {
    const relResp = await fetchImpl(`https://api.github.com/repos/${slug}/releases/latest`, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (relResp.ok) {
      const data = (await relResp.json()) as { tag_name?: unknown; html_url?: unknown };
      const rawTag = typeof data.tag_name === "string" ? data.tag_name : "";
      const latest = normalizeVersion(rawTag);
      const cmp = latest ? compareSemver(latest, currentVersion) : null;
      if (!latest || cmp === null) {
        return { ...emptyUpdateStatus(currentVersion), checkedAt: nowMs, error: "invalid-remote-version" };
      }
      return {
        currentVersion,
        latestVersion: latest,
        hasUpdate: cmp === 1,
        releaseUrl: typeof data.html_url === "string" && data.html_url.startsWith("https://") ? data.html_url : `https://github.com/${slug}/releases`,
        source: "release",
        checkedAt: nowMs,
        checking: false,
        error: null,
      };
    }

    if (relResp.status !== 404) {
      return { ...emptyUpdateStatus(currentVersion), checkedAt: nowMs, error: `HTTP ${relResp.status}` };
    }

    const pkgResp = await fetchImpl(`https://raw.githubusercontent.com/${slug}/main/package.json`, {
      headers: { "user-agent": `gwk/${currentVersion}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!pkgResp.ok) {
      return { ...emptyUpdateStatus(currentVersion), checkedAt: nowMs, error: `HTTP ${pkgResp.status}` };
    }
    const pkg = (await pkgResp.json()) as { version?: unknown };
    const latest = typeof pkg.version === "string" ? normalizeVersion(pkg.version) : null;
    const cmp = latest ? compareSemver(latest, currentVersion) : null;
    if (!latest || cmp === null) {
      return { ...emptyUpdateStatus(currentVersion), checkedAt: nowMs, error: "invalid-remote-version" };
    }
    return {
      currentVersion,
      latestVersion: latest,
      hasUpdate: cmp === 1,
      releaseUrl: `https://github.com/${slug}`,
      source: "package",
      checkedAt: nowMs,
      checking: false,
      error: null,
    };
  } catch (e) {
    return { ...emptyUpdateStatus(currentVersion), checkedAt: nowMs, error: String((e as Error)?.message || e) };
  }
}
