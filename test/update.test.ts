import test from "node:test";
import assert from "node:assert/strict";
import {
  checkForUpdates,
  compareSemver,
  emptyUpdateStatus,
  hydrateUpdateStatus,
  isValidRepoSlug,
  shouldAutoCheckUpdate,
} from "../src/core/update.js";

test("compareSemver handles v-prefix, ordering, prereleases, and invalid values", () => {
  assert.equal(compareSemver("0.1.0", "0.2.0"), -1);
  assert.equal(compareSemver("v1.2.3", "1.2.3"), 0);
  assert.equal(compareSemver("1.10.0", "1.2.9"), 1);
  assert.equal(compareSemver("1.0.0-alpha.1", "1.0.0"), -1);
  assert.equal(compareSemver("1.0.0-beta.2", "1.0.0-beta.10"), -1);
  assert.equal(compareSemver("not-a-version", "1.0.0"), null);
});

test("isValidRepoSlug accepts owner/repo and rejects URLs or traversal", () => {
  assert.equal(isValidRepoSlug("LiJiaHua1024/gwk"), true);
  assert.equal(isValidRepoSlug("https://github.com/a/b"), false);
  assert.equal(isValidRepoSlug("a/b/c"), false);
  assert.equal(isValidRepoSlug(""), false);
});

test("shouldAutoCheckUpdate obeys autoCheck flag and intervalHours", () => {
  const now = 10 * 3600_000;
  const base = emptyUpdateStatus("0.1.0");
  assert.equal(shouldAutoCheckUpdate({ autoCheck: false, intervalHours: 12, repo: "a/b" }, base, now), false);
  assert.equal(shouldAutoCheckUpdate({ autoCheck: true, intervalHours: 12, repo: "a/b" }, base, now), true);
  assert.equal(
    shouldAutoCheckUpdate({ autoCheck: true, intervalHours: 12, repo: "a/b" }, { ...base, checkedAt: now - 11 * 3600_000 }, now),
    false,
  );
  assert.equal(
    shouldAutoCheckUpdate({ autoCheck: true, intervalHours: 12, repo: "a/b" }, { ...base, checkedAt: now - 12 * 3600_000 }, now),
    true,
  );
});

test("hydrateUpdateStatus clears stale update flag after local upgrade", () => {
  const hydrated = hydrateUpdateStatus(
    { latestVersion: "0.2.0", hasUpdate: true, source: "release", checkedAt: 123 },
    "0.2.0",
  );
  assert.equal(hydrated.hasUpdate, false);
  assert.equal(hydrated.currentVersion, "0.2.0");
  assert.equal(hydrated.checking, false);
});

test("checkForUpdates reads GitHub releases latest when available", async () => {
  const mockFetch = (async () =>
    new Response(JSON.stringify({ tag_name: "v0.3.0", html_url: "https://github.com/LiJiaHua1024/gwk/releases/tag/v0.3.0" }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;

  const res = await checkForUpdates({ currentVersion: "0.1.0", repo: "LiJiaHua1024/gwk", fetchImpl: mockFetch, nowMs: 999 });
  assert.equal(res.hasUpdate, true);
  assert.equal(res.latestVersion, "0.3.0");
  assert.equal(res.source, "release");
  assert.equal(res.releaseUrl, "https://github.com/LiJiaHua1024/gwk/releases/tag/v0.3.0");
  assert.equal(res.error, null);
});

test("checkForUpdates falls back to main package.json on 404 release and handles network errors", async () => {
  const calls: string[] = [];
  const fallbackFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("/releases/latest")) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify({ version: "0.1.0" }), { status: 200 });
  }) as typeof fetch;

  const okRes = await checkForUpdates({ currentVersion: "0.1.0", repo: "LiJiaHua1024/gwk", fetchImpl: fallbackFetch });
  assert.equal(calls.length, 2);
  assert.equal(okRes.hasUpdate, false);
  assert.equal(okRes.source, "package");
  assert.equal(okRes.error, null);

  const errFetch = (async () => { throw new Error("network down"); }) as typeof fetch;
  const errRes = await checkForUpdates({ currentVersion: "0.1.0", repo: "LiJiaHua1024/gwk", fetchImpl: errFetch });
  assert.equal(errRes.hasUpdate, false);
  assert.match(errRes.error || "", /network down/);
});
