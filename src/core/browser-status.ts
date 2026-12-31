import type { BrowserStatus, CookieSummaryItem } from "../shared/types.js";

export const KEY_GOOGLE_COOKIE_NAMES = [
  "SID",
  "__Secure-1PSID",
  "__Secure-3PSID",
  "SAPISID",
  "__Secure-1PSIDTS",
  "LSID",
] as const;

export interface RawCookieLike {
  name?: string;
  domain?: string;
  expires?: number;
  session?: boolean;
  httpOnly?: boolean;
  secure?: boolean;
}

const GOOGLE_DOMAIN_RE = /(?:^|\.)google\.com$/i;

function isGoogleDomain(domain: string | undefined): boolean {
  if (!domain) return false;
  return GOOGLE_DOMAIN_RE.test(domain.replace(/^\./, ""));
}

/**
 * Produces strictly redacted metadata for core Google auth cookies.
 * Cookie values are intentionally never read, copied, or returned.
 */
export function summarizeGoogleAuthCookies(
  cookies: RawCookieLike[],
  nowMs = Date.now(),
): { googleCookieCount: number; earliestExpiryAt: number | null; keyCookies: CookieSummaryItem[] } {
  const googleCookies = cookies.filter((c) => c && typeof c.name === "string" && isGoogleDomain(c.domain));
  const keyCookies: CookieSummaryItem[] = KEY_GOOGLE_COOKIE_NAMES.map((name) => {
    const matches = googleCookies.filter((c) => c.name === name);
    if (matches.length === 0) {
      return {
        name,
        domain: null,
        present: false,
        session: false,
        httpOnly: false,
        secure: false,
        expiresAt: null,
        expired: false,
      };
    }
    const chosen = [...matches].sort((a, b) => {
      const aExp = typeof a.expires === "number" && a.expires > 0 ? a.expires * 1000 : Number.POSITIVE_INFINITY;
      const bExp = typeof b.expires === "number" && b.expires > 0 ? b.expires * 1000 : Number.POSITIVE_INFINITY;
      return bExp - aExp;
    })[0];
    const hasExpiry = !chosen.session && typeof chosen.expires === "number" && chosen.expires > 0;
    const expiresAt = hasExpiry ? Math.round(chosen.expires! * 1000) : null;
    const expired = expiresAt !== null && expiresAt <= nowMs;
    return {
      name,
      domain: chosen.domain ?? null,
      present: true,
      session: Boolean(chosen.session) || expiresAt === null,
      httpOnly: Boolean(chosen.httpOnly),
      secure: Boolean(chosen.secure),
      expiresAt,
      expired,
    };
  });

  const activeExpiries = keyCookies
    .filter((c) => c.present && !c.session && !c.expired && c.expiresAt !== null)
    .map((c) => c.expiresAt as number);
  const earliestExpiryAt = activeExpiries.length ? Math.min(...activeExpiries) : null;

  return {
    googleCookieCount: googleCookies.length,
    earliestExpiryAt,
    keyCookies,
  };
}

export function deriveLoginState({
  cdpReachable,
  loginLostTabs,
  keyCookies,
}: {
  cdpReachable: boolean;
  loginLostTabs: number;
  keyCookies: CookieSummaryItem[];
}): BrowserStatus["loginState"] {
  if (!cdpReachable) return "offline";
  if (loginLostTabs > 0) return "login_lost";
  const hasCoreAuth = keyCookies.some(
    (c) =>
      (c.name === "SID" || c.name === "__Secure-1PSID" || c.name === "__Secure-3PSID") &&
      c.present &&
      !c.expired,
  );
  return hasCoreAuth ? "logged_in" : "unknown";
}
