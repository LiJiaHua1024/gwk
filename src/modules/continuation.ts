import crypto from "node:crypto";
import { sleep, type CdpSession } from "../cdp/client.js";
import type { FocusLease } from "../cdp/focus-lease.js";

export interface ContinueJournal {
  turnKey: string;
  marker: string;
  clickAttempted: boolean;
  attemptedAt: number;
  before: {
    documentId: string;
    userCount: number;
    lastUserTextHash: string | null;
    lastResponseKey: string | null;
    noticeKey: string | null;
  };
}

export interface ContinuePrecondition {
  ok: boolean;
  status: "ok" | "blocked" | "superseded";
  reason?: string;
}

export interface ContinueContext {
  ok: boolean;
  reason?: string;
  documentId?: string;
  busy?: boolean;
  pending?: number;
  userCount?: number;
  lastUserTextHash?: string | null;
  lastResponseKey?: string | null;
  noticeKey?: string | null;
  composerText?: string;
}

export interface SendContinueResult {
  status: "sent" | "blocked" | "superseded" | "uncertain";
  reason?: string;
  noClick?: boolean;
  journal?: ContinueJournal;
  reconciled?: boolean;
}

export function checkContinuePreconditions(
  ctx: ContinueContext | null | undefined,
  expected: {
    source: "sentinel" | "error_pattern" | "llm_classifier" | "manual";
    expectedResponseKey?: string | null;
    expectedNoticeKey?: string | null;
    expectedUserHash?: string | null;
    continueText: string;
  },
): ContinuePrecondition {
  if (!ctx || ctx.ok !== true) return { ok: false, status: "blocked", reason: ctx?.reason || "context-unavailable" };
  if (ctx.busy) return { ok: false, status: "blocked", reason: "page-busy" };
  if (Number(ctx.pending || 0) > 0) return { ok: false, status: "blocked", reason: "pending-approvals" };
  const draft = String(ctx.composerText || "").trim();
  if (draft && draft !== expected.continueText) {
    return { ok: false, status: "blocked", reason: "composer-has-draft" };
  }
  if (expected.expectedUserHash !== undefined && expected.expectedUserHash !== null && ctx.lastUserTextHash !== expected.expectedUserHash) {
    return { ok: false, status: "superseded", reason: "user-turn-changed" };
  }
  if (expected.source !== "error_pattern" && expected.source !== "manual" && expected.expectedResponseKey && ctx.lastResponseKey !== expected.expectedResponseKey) {
    return { ok: false, status: "superseded", reason: "response-changed" };
  }
  if (expected.source === "error_pattern" && expected.expectedNoticeKey && ctx.noticeKey !== expected.expectedNoticeKey) {
    return { ok: false, status: "superseded", reason: "notice-changed" };
  }
  return { ok: true, status: "ok" };
}

/**
 * Only pre-click transient failures (clickAttempted === false) may ever retry;
 * uncertain/reconciling/sent turns are strictly terminal to prevent duplicate sends.
 */
export function canRetryPreClickFailure(
  rec: { state: string; clickAttempted: boolean; attempts: number; updatedAt: number; lastError: string | null } | null | undefined,
  { nowMs, maxAttempts = 5, baseDelayMs = 15_000 }: { nowMs: number; maxAttempts?: number; baseDelayMs?: number },
): boolean {
  if (!rec) return false;
  if (rec.state !== "failed" || rec.clickAttempted) return false;
  if (rec.lastError === "composer-has-draft") return false;
  if (rec.attempts >= maxAttempts) return false;
  const backoff = Math.min(120_000, baseDelayMs * 2 ** Math.max(0, rec.attempts - 1));
  return nowMs - rec.updatedAt >= backoff;
}

async function invokeAgent<T>(session: CdpSession, method: string, args: unknown[] = []): Promise<T> {
  return session.eval<T>(
    `(() => { const a = window.__gwkAgent; if (!a || typeof a[${JSON.stringify(method)}] !== 'function') return { ok: false, reason: 'agent-unavailable' }; return a[${JSON.stringify(method)}](...${JSON.stringify(args)}); })()`,
  );
}

export async function reconcileContinueDelivery(
  session: CdpSession,
  expectedUrl: string,
  journal: ContinueJournal,
  continueText: string,
): Promise<{ status: "sent" | "superseded" | "unsent" | "uncertain"; reason?: string }> {
  try {
    const echo = await invokeAgent<{ ok?: boolean; inConversation?: boolean; boxEmpty?: boolean; reason?: string }>(
      session,
      "continueEcho",
      [expectedUrl, journal.before.documentId, { marker: journal.marker, userCount: journal.before.userCount }, continueText],
    );
    if (echo?.inConversation && echo?.boxEmpty) return { status: "sent" };
    const ctx = await invokeAgent<ContinueContext>(session, "continueContext", [expectedUrl, null]);
    if (!ctx?.ok) return { status: "uncertain", reason: ctx?.reason || "context-unavailable" };
    if (journal.before.lastUserTextHash && ctx.lastUserTextHash !== journal.before.lastUserTextHash) {
      // A new user bubble appeared, either ours (wait/uncertain) or manual user message.
      return { status: "superseded", reason: "user-turn-changed" };
    }
    if (ctx.busy) return { status: "superseded", reason: "page-busy" };
    const draft = String(ctx.composerText || "").trim();
    if (!draft || draft === continueText) return { status: "unsent", reason: echo?.reason || "not-submitted" };
    return { status: "uncertain", reason: echo?.reason || "composer-modified" };
  } catch (e) {
    return { status: "uncertain", reason: String((e as Error)?.message || e) };
  }
}

export async function sendExactTextViaCdp({
  session,
  focusLease,
  expectedUrl,
  turnKey,
  text,
  source,
  expectedResponseKey,
  expectedNoticeKey,
  expectedUserHash,
  priorJournal,
  persistJournal,
  trustedInput = true,
  echoPolls = 10,
  echoPollMs = 500,
}: {
  session: CdpSession;
  focusLease: FocusLease;
  expectedUrl: string;
  turnKey: string;
  text: string;
  source: "sentinel" | "error_pattern" | "llm_classifier" | "manual";
  expectedResponseKey?: string | null;
  expectedNoticeKey?: string | null;
  expectedUserHash?: string | null;
  priorJournal?: ContinueJournal | null;
  persistJournal: (journal: ContinueJournal) => void;
  trustedInput?: boolean;
  echoPolls?: number;
  echoPollMs?: number;
}): Promise<SendContinueResult> {
  // Never re-click blindly if a prior attempt was already logged.
  if (priorJournal?.clickAttempted) {
    const rec = await reconcileContinueDelivery(session, expectedUrl, priorJournal, text);
    if (rec.status === "sent") return { status: "sent", reconciled: true, journal: priorJournal };
    if (rec.status === "superseded") return { status: "superseded", reason: rec.reason, reconciled: true, journal: priorJournal };
    if (rec.status === "uncertain") return { status: "uncertain", reason: rec.reason, reconciled: true, journal: priorJournal };
    // Only status === "unsent" (proven same user hash + not busy + no foreign draft) may proceed.
  }

  return focusLease.withFocus(async () => {
    const marker = "m-" + crypto.randomBytes(10).toString("hex");
    const before = await invokeAgent<ContinueContext>(session, "continueContext", [expectedUrl, marker]);
    const pre = checkContinuePreconditions(before, {
      source,
      expectedResponseKey,
      expectedNoticeKey,
      expectedUserHash,
      continueText: text,
    });
    if (!pre.ok) return { status: pre.status === "superseded" ? "superseded" : "blocked", reason: pre.reason, noClick: true };

    const journal: ContinueJournal = {
      turnKey,
      marker,
      clickAttempted: false,
      attemptedAt: Date.now(),
      before: {
        documentId: String(before.documentId || ""),
        userCount: Number(before.userCount || 0),
        lastUserTextHash: before.lastUserTextHash ?? null,
        lastResponseKey: before.lastResponseKey ?? null,
        noticeKey: before.noticeKey ?? null,
      },
    };

    if (trustedInput) {
      await session.send("Page.bringToFront").catch(() => {});
      await sleep(160);
      for (let i = 0; i < 2; i++) {
        await session.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
        await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }).catch(() => {});
      }
      await sleep(120);
      const focused = await invokeAgent<{ ok?: boolean; reason?: string }>(session, "focusComposer");
      if (!focused?.ok) return { status: "blocked", reason: focused?.reason || "focus-failed", noClick: true };
      await session.send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, modifiers: 2 });
      await session.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
      await session.send("Input.insertText", { text });
    } else {
      const pasted = await invokeAgent<{ ok?: boolean; reason?: string }>(session, "pasteText", [text, expectedUrl, journal.before.documentId, { allowTurnError: true }]);
      if (!pasted?.ok) return { status: "blocked", reason: pasted?.reason || "paste-failed", noClick: true };
    }

    // Re-check preconditions right before click to close race windows.
    const checkNow = await invokeAgent<ContinueContext>(session, "continueContext", [expectedUrl, null]);
    const pre2 = checkContinuePreconditions(checkNow, {
      source,
      expectedResponseKey,
      expectedNoticeKey,
      expectedUserHash,
      continueText: text,
    });
    if (!pre2.ok) {
      return { status: pre2.status === "superseded" ? "superseded" : "blocked", reason: pre2.reason, noClick: true };
    }

    // Persist click intent BEFORE dispatching the click.
    journal.clickAttempted = true;
    journal.attemptedAt = Date.now();
    persistJournal(journal);

    let clicked = false;
    let lastReason = "send-unavailable";
    for (let i = 0; i < 6; i++) {
      await sleep(i === 0 ? 250 : 250);
      if (trustedInput) {
        const pt = await invokeAgent<{ ok?: boolean; x?: number; y?: number; reason?: string }>(
          session,
          "getSendButtonPoint",
          [expectedUrl, journal.before.documentId, { allowTurnError: true }],
        );
        if (pt?.ok && typeof pt.x === "number" && typeof pt.y === "number") {
          await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y });
          await session.send("Input.dispatchMouseEvent", { type: "mousePressed", x: pt.x, y: pt.y, button: "left", buttons: 1, clickCount: 1 });
          await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pt.x, y: pt.y, button: "left", buttons: 0, clickCount: 1 });
          clicked = true;
          break;
        }
        lastReason = pt?.reason || "send-unavailable";
      } else {
        const res = await invokeAgent<{ ok?: boolean; reason?: string }>(
          session,
          "clickSend",
          [expectedUrl, journal.before.documentId, { allowTurnError: true }],
        );
        if (res?.ok) { clicked = true; break; }
        lastReason = res?.reason || "send-unavailable";
      }
    }

    if (!clicked) {
      // Only fall back to Enter if composer still holds exact text and user turn is unchanged.
      const afterCtx = await invokeAgent<ContinueContext>(session, "continueContext", [expectedUrl, null]);
      const draft = String(afterCtx?.composerText || "").trim();
      if (trustedInput && afterCtx?.ok && !afterCtx.busy && draft === text && afterCtx.lastUserTextHash === journal.before.lastUserTextHash) {
        await invokeAgent(session, "focusComposer");
        await session.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        await session.send("Input.dispatchKeyEvent", { type: "char", text: "\r", unmodifiedText: "\r", key: "Enter", code: "Enter" });
        await session.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
        clicked = true;
      } else {
        journal.clickAttempted = false;
        persistJournal(journal);
        return { status: "blocked", reason: lastReason, noClick: true, journal };
      }
    }

    // Poll echo read-only; NEVER issue a blind Enter while a valid click may already be in flight.
    for (let p = 0; p < echoPolls; p++) {
      await sleep(echoPollMs);
      const echo = await invokeAgent<{ inConversation?: boolean; boxEmpty?: boolean }>(
        session,
        "continueEcho",
        [expectedUrl, journal.before.documentId, { marker: journal.marker, userCount: journal.before.userCount }, text],
      );
      if (echo?.inConversation && echo?.boxEmpty) {
        return { status: "sent", journal };
      }
    }

    const finalRec = await reconcileContinueDelivery(session, expectedUrl, journal, text);
    if (finalRec.status === "sent") return { status: "sent", journal, reconciled: true };
    if (finalRec.status === "superseded") return { status: "superseded", reason: finalRec.reason, journal, reconciled: true };
    return { status: "uncertain", reason: finalRec.reason || "echo-timeout", journal };
  });
}
