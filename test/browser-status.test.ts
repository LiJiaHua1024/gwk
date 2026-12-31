import test from "node:test";
import assert from "node:assert/strict";
import { deriveLoginState, summarizeGoogleAuthCookies } from "../src/core/browser-status.js";

test("summarizeGoogleAuthCookies redacts values, filters domains, and computes earliest expiry", () => {
  const now = 1_700_000_000_000;
  const cookies = [
    { name: "SID", domain: ".google.com", value: "SUPER_SECRET_1", expires: (now / 1000) + 86_400 * 30, httpOnly: false, secure: false, session: false },
    { name: "__Secure-1PSID", domain: ".google.com", value: "SUPER_SECRET_2", expires: (now / 1000) + 86_400 * 7, httpOnly: true, secure: true, session: false },
    { name: "__Secure-1PSIDTS", domain: ".google.com", value: "SUPER_SECRET_3", expires: (now / 1000) - 60, httpOnly: true, secure: true, session: false },
    { name: "SID", domain: "example.com", value: "OTHER_SITE", expires: (now / 1000) + 86_400 * 365, httpOnly: true, secure: true, session: false },
  ] as unknown as Parameters<typeof summarizeGoogleAuthCookies>[0];

  const out = summarizeGoogleAuthCookies(cookies, now);
  assert.equal(out.googleCookieCount, 3);
  const serialized = JSON.stringify(out);
  assert.equal(serialized.includes("SUPER_SECRET"), false);
  assert.equal(serialized.includes("value"), false);

  const sid = out.keyCookies.find((c) => c.name === "SID")!;
  assert.equal(sid.present, true);
  assert.equal(sid.expired, false);
  assert.equal(sid.domain, ".google.com");

  const psidts = out.keyCookies.find((c) => c.name === "__Secure-1PSIDTS")!;
  assert.equal(psidts.present, true);
  assert.equal(psidts.expired, true);

  assert.equal(out.earliestExpiryAt, Math.round(now + 86_400 * 7 * 1000));
});

test("deriveLoginState handles offline, login_lost, logged_in, and unknown", () => {
  const empty = summarizeGoogleAuthCookies([], 1000).keyCookies;
  assert.equal(deriveLoginState({ cdpReachable: false, loginLostTabs: 0, keyCookies: empty }), "offline");
  assert.equal(deriveLoginState({ cdpReachable: true, loginLostTabs: 1, keyCookies: empty }), "login_lost");
  assert.equal(deriveLoginState({ cdpReachable: true, loginLostTabs: 0, keyCookies: empty }), "unknown");

  const active = summarizeGoogleAuthCookies([{ name: "__Secure-1PSID", domain: ".google.com", expires: 10_000, httpOnly: true, secure: true }], 1000).keyCookies;
  assert.equal(deriveLoginState({ cdpReachable: true, loginLostTabs: 0, keyCookies: active }), "logged_in");
});
