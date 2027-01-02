// Builds the versioned browser-injected page agent script (window.__gwkAgent).
// Pure JS string so it injects identically into any Chromium page with zero bundler dependency.
export const PAGE_AGENT_VERSION = 3;

export function buildPageAgentScript(urlMatch = "gemini.google.com/app"): string {
  return `(() => {
  const VERSION = ${PAGE_AGENT_VERSION};
  const MATCH = ${JSON.stringify(urlMatch)};
  const prev = window.__gwkAgent;
  if (prev && prev.version === VERSION) return true;
  if (prev && typeof prev.dispose === "function") { try { prev.dispose(); } catch {} }
  else if (prev && prev.observer) { try { prev.observer.disconnect(); } catch {} }

  const st = {
    version: VERSION,
    approved: 0,
    choices: 0,
    lastChoice: "",
    lastClickAt: 0,
    lastChoiceAt: 0,
    lastDomChange: Date.now(),
    breaksDismissed: 0,
    lastBreakAt: 0,
    lastBreakText: "",
    autoAllow: false,
    choiceCard: false,
    breakDismiss: false,
    continueText: "继续",
    _continueBases: Object.create(null),
    observer: null,
    sweepTimer: null,
    pollTimer: null,
    choiceTimer: null,
    disposed: false,
  };
  window.__gwkAgent = st;

  let documentId = "";
  try {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    documentId = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {}

  let visibilityPatched = false;
  const onVisChange = (e) => e.stopImmediatePropagation();
  try {
    Object.defineProperty(document, "visibilityState", { get: () => "visible", configurable: true });
    Object.defineProperty(document, "hidden", { get: () => false, configurable: true });
    window.addEventListener("visibilitychange", onVisChange, true);
    visibilityPatched = true;
  } catch {}

  const onTarget = () => !MATCH || location.href.includes(MATCH);
  const label = (b) => (b && b.getAttribute ? (b.getAttribute("aria-label") || "").trim() : "");
  const text = (b) => (b && b.textContent ? b.textContent.trim() : "");

  const hash = (s) => {
    let h = 0x811c9dc5;
    const str = String(s || "");
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16) + ":" + str.length;
  };

  const visible = (el) => {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    for (let p = el; p; p = p.parentElement) {
      const css = getComputedStyle(p);
      if (
        p.hidden ||
        p.getAttribute("aria-hidden") === "true" ||
        css.display === "none" ||
        css.visibility === "hidden" ||
        css.visibility === "collapse" ||
        css.opacity === "0"
      ) return false;
    }
    return true;
  };

  const visibleGeometry = (el) => {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    for (let p = el; p; p = p.parentElement) {
      const css = getComputedStyle(p);
      if (
        p.hidden ||
        p.getAttribute("aria-hidden") === "true" ||
        css.display === "none" ||
        css.visibility === "hidden" ||
        css.visibility === "collapse"
      ) return false;
    }
    return true;
  };

  const queryButtons = () => {
    const out = Array.from(document.querySelectorAll("button"));
    const visit = (root) => {
      for (const el of Array.from(root.querySelectorAll("*"))) {
        if (el.shadowRoot) {
          out.push(...Array.from(el.shadowRoot.querySelectorAll("button")));
          visit(el.shadowRoot);
        }
      }
    };
    visit(document);
    return out;
  };
  const responses = () => Array.from(document.querySelectorAll("model-response"));
  const composers = () => Array.from(document.querySelectorAll('rich-textarea [contenteditable="true"][role="textbox"], rich-textarea div[contenteditable="true"], div[contenteditable="true"][role="textbox"]')).filter(visible);
  const composerOne = () => composers()[0] || null;
  const inputArea = (box) => (box && box.closest ? box.closest("input-area-v2,input-area") : null);
  const historyEl = () => Array.from(document.querySelectorAll('infinite-scroller[data-test-id="chat-history-container"]')).filter(visible)[0] || null;

  const isDone = (el) => Array.from(el.querySelectorAll("button")).some((b) => ["复制", "Copy"].includes(label(b)));
  const isBusy = () => queryButtons().some((b) => /停止|Stop/i.test(label(b) || text(b)) && visibleGeometry(b));

  const walkElements = (root) => {
    const out = [];
    const visit = (n) => {
      for (const c of Array.from(n.childNodes || [])) {
        if (c.nodeType !== 1) continue;
        out.push(c);
        visit(c);
      }
    };
    visit(root);
    return out;
  };

  const userCleanText = (el) => {
    if (!el) return "";
    const q = el.querySelector(".query-content") || el.querySelector("[user-query-bubble]");
    const raw = String((q ? (q.innerText || q.textContent) : (el.innerText || el.textContent)) || "").trim();
    const dup = raw.match(/^(?:你说|You said)\\s*([\\s\\S]+?)\\n\\n\\1$/);
    return dup ? dup[1].trim() : raw;
  };

  // Decode BardVeMetadataKey tokens from jslog for exact conversation (c_*) and response (r_*) IDs.
  const decodeJslogIds = (root, prefix) => {
    const ids = new Set();
    if (!root) return ids;
    const nodes = [root, ...(root.querySelectorAll ? root.querySelectorAll("[jslog]") : [])];
    const re = new RegExp("^" + prefix + "_[a-zA-Z0-9_-]+$");
    for (const el of nodes) {
      const log = el.getAttribute && el.getAttribute("jslog") || "";
      if (!log.includes("BardVeMetadataKey:")) continue;
      const tokens = Array.from(log.matchAll(/BardVeMetadataKey:\\s*([^;\\s]+)/g));
      if (!tokens.length) return null;
      for (const token of tokens) {
        try {
          const stack = [JSON.parse(atob(token[1]))];
          while (stack.length) {
            const v = stack.pop();
            if (Array.isArray(v)) stack.push(...v);
            else if (typeof v === "string" && re.test(v)) ids.add(v);
          }
        } catch {
          return null;
        }
      }
    }
    return ids;
  };

  // Allow priority: Allow for this chat (3) > Allow (2) > Allow once (1); Don't allow is always 0.
  const allowRank = (t) => {
    const s = String(t || "").trim().toLowerCase();
    if (s === "allow for this chat" || s === "在此对话中允许" || s === "在此聊天中允许" || s === "允许此次对话") return 3;
    if (s === "allow" || s === "允许") return 2;
    if (s === "allow once" || s === "允许一次") return 1;
    return 0;
  };
  const allowRankOf = (b) => Math.max(allowRank(text(b)), allowRank(label(b)));
  const isFallbackPendingBtn = (b) => {
    if (!b.isConnected || b.disabled || b.getAttribute("aria-disabled") === "true") return false;
    if (b.closest && b.closest("[inert]")) return false;
    if (b.closest && b.closest(".cdk-overlay-pane, [role='dialog']")) return true;
    const mrs = responses();
    const lastMr = mrs[mrs.length - 1];
    return !!(lastMr && b.closest && b.closest("model-response") === lastMr);
  };
  const visibleAllowButtons = () => queryButtons()
    .filter((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true" && allowRankOf(b) > 0)
    .filter((b) => visible(b));
  const allowButtons = () => {
    const vis = visibleAllowButtons();
    const extra = queryButtons()
      .filter((b) => allowRankOf(b) > 0 && !vis.includes(b) && isFallbackPendingBtn(b));
    return [...vis, ...extra];
  };

  st.clickAllow = () => {
    if (st.disposed || !onTarget() || st.autoAllow !== true) return 0;
    const all = allowButtons();
    const visSet = new Set(visibleAllowButtons());
    const vis = all.filter((b) => visSet.has(b));
    const btns = vis.length ? vis : all;
    if (!btns.length) return 0;
    const now = Date.now();
    if (now - st.lastClickAt < 800) return 0;
    let best = btns[0], bestRank = allowRankOf(best);
    for (const b of btns.slice(1)) {
      const r = allowRankOf(b);
      if (r >= bestRank) { best = b; bestRank = r; }
    }
    st.lastClickAt = now;
    try {
      best.click();
      st.approved++;
      return 1;
    } catch {
      return 0;
    }
  };

  const isSubmitBtn = (b) => /^(提交|Submit)$/i.test(text(b)) && !b.disabled;
  const choiceCard = () => {
    const sub = Array.from(document.querySelectorAll("button")).find((b) => isSubmitBtn(b) && visible(b));
    if (!sub) return null;
    let p = sub.parentElement;
    for (let k = 0; k < 8 && p; k++, p = p.parentElement) {
      const txt = p.innerText || "";
      if (txt.length > 1500) break;
      if (!/选择|方案|选项|choose|option/i.test(txt)) continue;
      const radios = Array.from(p.querySelectorAll("[role=radio],[role=option],mat-radio-button"));
      if (radios.length >= 2) return { root: p, sub, radios };
    }
    return null;
  };
  st.clickChoice = () => {
    if (st.disposed || !onTarget() || st.choiceCard !== true) return 0;
    const c = choiceCard();
    if (!c) return 0;
    const now = Date.now();
    if (now - st.lastChoiceAt < 2000) return 0;
    st.lastChoiceAt = now;
    const pick = c.radios.find((r) => /推荐|Recommended|默认/i.test(r.innerText || "")) || c.radios[0];
    pick.click();
    st.choices++;
    st.lastChoice = (pick.innerText || "").replace(/\\s+/g, " ").slice(0, 240);
    st.choiceTimer = setTimeout(() => {
      st.choiceTimer = null;
      if (!st.disposed && st.choiceCard === true) { try { c.sub.click(); } catch {} }
    }, 300);
    return 1;
  };

  const BREAK_MARKERS = ["休息一下", "你已经与 Gemini 聊了好一会儿", "take a break"];
  const BREAK_ACK = ["知道了", "Got it"];
  st.dismissBreakReminder = () => {
    if (st.disposed || !onTarget() || st.breakDismiss !== true) return { dismissed: false, reason: "disabled" };
    const all = Array.from(document.querySelectorAll('mat-dialog-container[role="dialog"],[role="dialog"]')).filter(visible);
    const outer = all.filter((d) => {
      for (let p = d.parentElement; p; p = p.parentElement) if (all.includes(p)) return false;
      return true;
    });
    const hits = outer.filter((d) => BREAK_MARKERS.some((m) => (d.innerText || d.textContent || "").toLowerCase().includes(m)));
    if (hits.length !== 1) return { dismissed: false, reason: hits.length ? "ambiguous" : "none" };
    const buttons = Array.from(hits[0].querySelectorAll("button"))
      .filter((b) => visible(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true");
    if (buttons.length !== 1) return { dismissed: false, reason: "not-acknowledgement-only" };
    if (!BREAK_ACK.includes(text(buttons[0]))) return { dismissed: false, reason: "unexpected-button" };
    st.lastBreakText = (hits[0].innerText || hits[0].textContent || "").replace(/\\s+/g, " ").slice(0, 200);
    st.lastBreakAt = Date.now();
    st.breaksDismissed++;
    buttons[0].click();
    return { dismissed: true, reason: "dismissed", text: st.lastBreakText };
  };

  // Turn-level inline error notice detection (outside model-response).
  const TURN_NOTICE_RE = /目前无法回答|无法生成回复|重试|try\\s+again|retry|something went wrong|went wrong|unable to (?:respond|answer)|出错了|出现错误|稍后.{0,6}再试|达到.{0,24}(?:上限|限制)|120\\s*(?:步|轮|steps?|turns?)|(?:step|turn)\\s*limit/i;
  const normNotice = (s) => String(s || "").replace(/\\s+/g, " ").trim().slice(0, 1200);
  const lastVisibleUser = () => {
    const hist = historyEl();
    const users = hist ? Array.from(hist.querySelectorAll("user-query")).filter(visible) : [];
    return users[users.length - 1] || null;
  };
  const turnNoticeElement = () => {
    const hist = historyEl();
    if (!hist) return null;
    const nodes = walkElements(hist);
    const users = Array.from(hist.querySelectorAll("user-query")).filter(visible);
    const lastUserIdx = users.length ? nodes.indexOf(users[users.length - 1]) : -1;
    const candidates = [];
    for (let i = lastUserIdx + 1; i < nodes.length; i++) {
      const el = nodes[i];
      if (!visible(el) || (el.closest && el.closest("model-response"))) continue;
      const tag = String(el.tagName || "").toUpperCase();
      if (el.getAttribute("role") === "alert") {
        const t = normNotice(el.innerText || el.textContent);
        if (t && TURN_NOTICE_RE.test(t)) candidates.push({ el, t });
      } else if (tag === "BUTTON" && !el.disabled && el.getAttribute("aria-disabled") !== "true") {
        const bt = text(el) || label(el);
        if (/重试|try\\s+again|retry/i.test(bt)) {
          for (let p = el.parentElement, depth = 0; p && p !== hist && depth < 4; p = p.parentElement, depth++) {
            const pt = normNotice(p.innerText || p.textContent);
            if (pt.length >= 4 && pt.length <= 600 && TURN_NOTICE_RE.test(pt)) { candidates.push({ el: p, t: pt }); break; }
          }
        }
      }
    }
    candidates.sort((a, b) => a.t.length - b.t.length);
    return candidates[0] || null;
  };
  const turnNotice = () => {
    const hit = turnNoticeElement();
    if (!hit) return null;
    const hist = historyEl();
    const uCount = hist ? hist.querySelectorAll("user-query").length : 0;
    const mCount = responses().length;
    const lastU = lastVisibleUser();
    const uIds = lastU ? decodeJslogIds(lastU, "c") : null;
    const anchor = lastU ? (lastU.getAttribute("data-turn-id") || hash(userCleanText(lastU))) : "none";
    return {
      text: hit.t,
      key: "notice:" + uCount + ":" + mCount + ":" + anchor + ":" + hash(hit.t) + ":" + (uIds ? uIds.size : 0),
    };
  };

  // Multi-signal passive mode detection: honest "unknown" when signals conflict or are absent.
  // Note: computer-use-action-menu now also appears on bare /app in Chat mode, so only specific Remy/task elements indicate Task mode.
  const REMY_TASK_SELECTOR = "remy-plan-pill, remy-goal-status-badge, remy-confirmation-card-v2, remy-subagents-status-row, remy-output-artifact-card";
  const detectMode = () => {
    const hasCrust = !!document.querySelector("crust-task");
    const hasRemy = Array.from(document.querySelectorAll("chat-window.is-remy-mode, .is-remy-mode")).some((el) => !el.hidden && el.getAttribute("aria-hidden") !== "true");
    const hasRemyTaskMarker = !!document.querySelector(REMY_TASK_SELECTOR);
    const segButtons = Array.from(document.querySelectorAll("button.gem-segmented-button-action, [role='tab']"));
    const taskBtn = segButtons.find((b) => /^(任务|工作|Work|Tasks?)$/i.test(text(b)));
    const chatBtn = segButtons.find((b) => /^(对话|聊天|Chat)$/i.test(text(b)));
    const taskActive = !!(taskBtn && (taskBtn.getAttribute("aria-pressed") === "true" || taskBtn.getAttribute("aria-selected") === "true"));
    const chatActive = !!(chatBtn && (chatBtn.getAttribute("aria-pressed") === "true" || chatBtn.getAttribute("aria-selected") === "true"));
    const hasAllowHistory = Array.from(document.querySelectorAll("button")).some((b) => allowRankOf(b) > 0);
    const bodyBox = composerOne();
    const placeholder = bodyBox ? (bodyBox.getAttribute("data-placeholder") || bodyBox.getAttribute("aria-label") || "") : "";
    const modeBtn = document.querySelector('button[data-test-id="bard-mode-menu-button"]');
    const modeBtnText = modeBtn ? text(modeBtn) : "";
    const signals = { hasCrust, hasRemy, hasRemyTaskMarker, taskActive, chatActive, hasAllowHistory, modeBtnText, placeholder: placeholder.slice(0, 80) };

    if (hasCrust) return { mode: "task", reason: "crust-task-element", signals };
    if (taskActive && !chatActive) return { mode: "task", reason: "segmented-task-active", signals };
    if (hasAllowHistory) return { mode: "task", reason: "permission-card-present", signals };
    if (hasRemyTaskMarker && !chatActive) return { mode: "task", reason: "remy-task-element", signals };
    if (/任务|task/i.test(placeholder)) return { mode: "task", reason: "composer-placeholder", signals };
    if (chatActive && !taskActive && !hasAllowHistory && !hasCrust) return { mode: "chat", reason: "segmented-chat-active", signals };
    if (hasRemy) return { mode: "unknown", reason: "merged-remy-layout-needs-menu-probe", signals };
    return { mode: "unknown", reason: "insufficient-signals", signals };
  };

  // Active read-only model menu probe (called only on idle tabs under FocusLease).
  // Verified against live Gemini web DOM (2026-12-31):
  // - Task: exactly 3 gem-menu-item[role="menuitemradio"] items, NO "自动/Auto", NO thinking/reasoning strength control.
  // - Chat: has "自动/Auto" AND/OR thinking/reasoning intensity control.
  // - Empty/unloaded menu (e.g. network hiccup): returns mode="unknown" with unloaded=true.
  st.probeModelMenu = async () => {
    const btn = document.querySelector('button[data-test-id="bard-mode-menu-button"]') ||
      Array.from(document.querySelectorAll("button")).find((b) => /模式选择器|mode selector/i.test(label(b)));
    if (!btn || btn.disabled) return { ok: false, mode: "unknown", reason: "mode-button-missing", unloaded: true, items: [] };
    if (isBusy()) return { ok: false, mode: "unknown", reason: "page-busy", unloaded: false, items: [] };
    const beforePanes = new Set(Array.from(document.querySelectorAll(".cdk-overlay-pane")));
    btn.click();
    let items = [];
    let paneText = "";
    let hasThinkingControl = false;
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const menus = Array.from(document.querySelectorAll("gem-menu, [role='menu'], .cdk-overlay-pane"))
        .filter((el) => !beforePanes.has(el) && el.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="menuitem"]').length > 0);
      const target = menus[menus.length - 1];
      if (!target) continue;
      items = Array.from(target.querySelectorAll('gem-menu-item[role="menuitemradio"], [role="menuitemradio"], [role="menuitem"]'))
        .map((el) => (el.innerText || el.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim())
        .filter(Boolean);
      paneText = (target.innerText || "").replace(/\\s+/g, " ").trim();
      hasThinkingControl = !!target.querySelector('[role="slider"], mat-slider, [data-test-id*="think" i], [data-test-id*="reason" i]') ||
        /思考(?:等级|强度|深度)|推理(?:等级|强度|深度)|thinking\\s*(?:level|effort|budget)|reasoning\\s*(?:level|effort)/i.test(paneText);
      if (items.length > 0) break;
    }
    // Always close the popover with Escape regardless of outcome.
    try {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }));
      const backdrop = document.querySelector(".cdk-overlay-backdrop");
      if (backdrop) backdrop.click();
    } catch {}
    if (items.length === 0) {
      return { ok: true, mode: "unknown", reason: "model-menu-unloaded", unloaded: true, items: [], hasAuto: false, hasThinkingControl: false };
    }
    const hasAuto = items.some((t) => /(?:^|\\s)(?:自动|auto)(?:\\s|$)/i.test(t));
    if (hasAuto || hasThinkingControl) {
      return { ok: true, mode: "chat", reason: "model-menu-auto-or-thinking", unloaded: false, items, hasAuto, hasThinkingControl };
    }
    if (items.length === 3 && !hasAuto && !hasThinkingControl) {
      return { ok: true, mode: "task", reason: "model-menu-3-items-no-auto-no-thinking", unloaded: false, items, hasAuto, hasThinkingControl };
    }
    return { ok: true, mode: "unknown", reason: "model-menu-ambiguous", unloaded: false, items, hasAuto, hasThinkingControl };
  };

  // Stable turn-instance key for each model-response (NEVER pure text hash alone!).
  const responseMeta = (el, idx, total) => {
    const t = el.innerText || "";
    const done = isDone(el);
    const rIds = decodeJslogIds(el, "r");
    const rId = rIds && rIds.size === 1 ? Array.from(rIds)[0] : null;
    const hist = historyEl();
    let precedingUsers = 0;
    if (hist) {
      for (const u of Array.from(hist.querySelectorAll("user-query"))) {
        if (u.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) precedingUsers++;
      }
    }
    const key = rId ? ("rid:" + rId) : ("pos:u" + precedingUsers + ":r" + idx + ":t" + total);
    return { key, idx, textHash: hash(t), len: t.length, done, precedingUsers };
  };

  const messageBody = (el) => {
    if (!visible(el) || el.matches('button,[role="button"],[role="toolbar"],mat-icon,svg,script,style,[contenteditable="true"]')) return false;
    return Array.from(el.childNodes).some((n) => n.nodeType === 3 ? !!n.textContent.trim() : n.nodeType === 1 && messageBody(n));
  };

  st.conversationIdentity = (expectedUrl, opts = {}) => {
    const allowTurnError = opts && opts.allowTurnError === true;
    const res = (ok, reason) => ({ ok, reason, documentId });
    try {
      if (!documentId) return res(false, "document-id-unavailable");
      let expected, current;
      try {
        if (typeof expectedUrl !== "string" || !expectedUrl) return res(false, "invalid-expected-url");
        expected = new URL(expectedUrl);
        current = new URL(location.href);
      } catch { return res(false, "invalid-expected-url"); }
      const id = expected.pathname.match(/^\\/app\\/([a-zA-Z0-9_-]+)$/)?.[1];
      if (!id || !/^https?:$/.test(expected.protocol) || expected.username || expected.password) return res(false, "invalid-expected-url");
      if (current.origin !== expected.origin || current.pathname !== expected.pathname) return res(false, "url-mismatch");
      if (!["interactive", "complete"].includes(document.readyState)) return res(false, "document-loading");

      const errRe = /fail|unable|cannot|can['’]t|couldn['’]t|could not|something went wrong|error|retry|try again|reload|失败|出错|错误|重试|无法|未能|重新加载/i;
      const errors = Array.from(document.querySelectorAll('[role="alert"],[role="dialog"],[role="alertdialog"],dialog'))
        .filter((el) => visible(el) && errRe.test(el.innerText || el.textContent || ""));
      if (errors.length) {
        if (!allowTurnError) return res(false, "load-error-visible");
        const noticeHit = turnNoticeElement();
        const hist = historyEl();
        const allowedAlert = (el) => {
          if (el.getAttribute("role") !== "alert") return false;
          if (noticeHit && noticeHit.el === el) return true;
          return !!(hist && TURN_NOTICE_RE.test(el.innerText || el.textContent || "") && (el === hist || walkElements(hist).includes(el)));
        };
        if (errors.some((el) => !allowedAlert(el))) return res(false, "load-error-visible");
      }

      const hist = historyEl();
      if (!hist) return res(false, "history-missing-or-ambiguous");
      if (!Array.from(hist.querySelectorAll("user-query,model-response")).some(messageBody)) {
        return res(false, "history-empty");
      }
      const cIds = decodeJslogIds(hist, "c");
      if (!cIds) return res(false, "history-identity-invalid");
      if (Array.from(cIds).some((v) => v !== "c_" + id)) return res(false, "history-identity-mismatch");
      if (cIds.size > 0 && !cIds.has("c_" + id)) return res(false, "history-identity-missing");

      // Legacy sidebar anchor check only when data-conversation-id exists on the page.
      const legacyNav = Array.from(document.querySelectorAll("gem-nav-list-item[data-conversation-id]"));
      if (legacyNav.length > 0) {
        const matches = legacyNav.filter((el) => el.getAttribute("data-conversation-id") === "c_" + id);
        if (matches.length !== 1 && !cIds.has("c_" + id)) return res(false, "conversation-anchor-missing-or-ambiguous");
      }
      return res(true, "ready");
    } catch {
      return res(false, "readiness-error");
    }
  };

  // Sidebar discovery: verified against live Gemini DOM (2026-12-31):
  // - Conversation row container is [data-test-id="conversation"] containing a[href="/app/<id>"].
  // - Pinned indicator: mat-icon[data-mat-icon-name="push_pin"] or aria-label containing "固定的对话"/"Pinned".
  // - Live running indicator: mat-icon[data-mat-icon-name="progress_activity"].
  // - Needs-action indicator (waiting for approval / input): mat-icon[data-mat-icon-name="flag"].
  st.sidebar = () => {
    const seen = new Set();
    const items = [];
    let strategy = "none";
    const rowOf = (el) => el.closest('[data-test-id="conversation"]') || el.closest("gem-nav-list-item") || el.parentElement || el;
    const isPinnedItem = (el) => {
      const row = rowOf(el);
      if (el.getAttribute("data-pinned") === "true" || row.getAttribute("data-pinned") === "true" || el.closest("[data-pinned='true'], .pinned-conversations, .pinned-section")) return true;
      if (row.querySelector('[aria-label*="固定的对话"], [aria-label*="固定"], [aria-label*="Pinned" i], [aria-label*="置顶"], mat-icon[fonticon="keep"], mat-icon[data-mat-icon-name="keep"], mat-icon[data-mat-icon-name="push_pin"], mat-icon[fonticon="push_pin"]')) return true;
      const prevSection = row.closest("section, [role='region'], div")?.previousElementSibling;
      const heading = prevSection && /固定|置顶|Pinned/i.test((prevSection.textContent || "").trim()) && (prevSection.textContent || "").length < 40;
      return !!heading;
    };
    const isRunningItem = (el) => {
      const row = rowOf(el);
      return !!row.querySelector('mat-icon[data-mat-icon-name="progress_activity"], mat-icon[fonticon="progress_activity"]');
    };
    const needsActionItem = (el) => {
      const row = rowOf(el);
      return !!row.querySelector('mat-icon[data-mat-icon-name="flag"], mat-icon[fonticon="flag"]');
    };

    const legacy = Array.from(document.querySelectorAll("gem-nav-list-item[data-conversation-id]"));
    if (legacy.length) {
      strategy = "gem-nav-data-id";
      for (const el of legacy) {
        const id = (el.getAttribute("data-conversation-id") || "").replace(/^c_/, "");
        if (!/^[\\w-]{1,80}$/.test(id) || seen.has(id)) continue;
        seen.add(id);
        const a = el.querySelector("a[href]");
        items.push({
          id,
          title: ((el.innerText || "").trim().split("\\n")[0] || "").slice(0, 80),
          href: a ? (a.getAttribute("href") || "/app/" + id) : "/app/" + id,
          pinned: isPinnedItem(el),
          running: isRunningItem(el),
          needsAction: needsActionItem(el),
        });
      }
    } else {
      const links = Array.from(document.querySelectorAll('a[href*="/app/"], mat-list-item[href*="/app/"], [data-href*="/app/"]'));
      if (links.length) {
        strategy = "href-items";
        for (const el of links) {
          const href = el.getAttribute("href") || el.getAttribute("data-href") || "";
          const m = href.match(/\\/app\\/([\\w-]{1,80})(?:[/?#]|$)/);
          if (!m) continue;
          const id = m[1];
          if (seen.has(id)) continue;
          seen.add(id);
          items.push({
            id,
            title: ((el.innerText || el.textContent || "").trim().split("\\n")[0] || "").slice(0, 80),
            href: "/app/" + id,
            pinned: isPinnedItem(el),
            running: isRunningItem(el),
            needsAction: needsActionItem(el),
          });
        }
      }
    }

    const pinned = items.filter((i) => i.pinned);
    const recent = items.filter((i) => !i.pinned);
    return { strategy, items, pinned, recent };
  };

  st.snapshot = (includeResponses = true) => {
    const box = composerOne();
    const signIn = box ? false : Array.from(document.querySelectorAll("a,button")).some((e) => ["登录", "Sign in"].includes(text(e)) && visible(e));
    const mrs = responses();
    const modeInfo = detectMode();
    const hist = historyEl();
    const userCount = hist ? hist.querySelectorAll("user-query").length : 0;
    const lastU = lastVisibleUser();
    return {
      version: VERSION,
      documentId,
      url: location.href,
      readyState: document.readyState,
      visible: document.visibilityState,
      approved: st.approved,
      choices: st.choices,
      lastChoice: st.lastChoice,
      breaksDismissed: st.breaksDismissed,
      pending: allowButtons().length,
      choicePending: !!choiceCard(),
      busy: isBusy(),
      // Only <crust-task> computer-use pages exempt dead-stream reload; normal Task chats still recover dead streams!
      taskMode: !!document.querySelector("crust-task"),
      mode: modeInfo.mode,
      modeReason: modeInfo.reason,
      hasBox: !!box,
      loginLost: !box && signIn,
      domSilentMs: Date.now() - st.lastDomChange,
      turnNotice: turnNotice(),
      userCount,
      lastUserTextHash: lastU ? hash(userCleanText(lastU)) : null,
      responseCount: mrs.length,
      responses: includeResponses ? mrs.map((el, idx) => responseMeta(el, idx, mrs.length)) : [],
    };
  };

  st.fetchResponse = (idx) => {
    const mrs = responses();
    const el = mrs[idx];
    if (!el) return null;
    const meta = responseMeta(el, idx, mrs.length);
    return { ...meta, text: el.innerText || "" };
  };

  st.diagnostics = () => {
    const modeInfo = detectMode();
    const sb = st.sidebar();
    const idCheck = st.conversationIdentity(location.href, { allowTurnError: true });
    return {
      url: location.href,
      agentVersion: VERSION,
      variant: document.querySelector("chat-window.is-remy-mode") ? "merged-remy" : document.querySelector("button.gem-segmented-button-action") ? "classic-segmented" : document.querySelector("chat-window") ? "angular-chat" : "unknown-shell",
      mode: modeInfo.mode,
      modeSignals: modeInfo.signals,
      identity: idCheck,
      hasComposer: !!composerOne(),
      busy: isBusy(),
      taskMode: !!document.querySelector("crust-task"),
      pendingAllows: allowButtons().length,
      turnNotice: turnNotice()?.text || null,
      sidebarStrategy: sb.strategy,
      sidebarCount: sb.items.length,
      pinnedCount: sb.pinned.length,
      recentCount: sb.recent.length,
      sampleItems: sb.items.slice(0, 8),
    };
  };

  st.focusComposer = () => {
    const box = composerOne();
    if (!box) return { ok: false, reason: "composer-missing" };
    box.focus();
    const sel = window.getSelection ? window.getSelection() : null;
    if (sel) { sel.selectAllChildren(box); sel.collapseToEnd(); }
    return { ok: true };
  };

  st.getSendButtonPoint = (expectedUrl, expectedDocumentId, opts = {}) => {
    const idCheck = st.conversationIdentity(expectedUrl, opts);
    if (!idCheck.ok) return idCheck;
    if (!expectedDocumentId || idCheck.documentId !== expectedDocumentId) return { ok: false, reason: "document-mismatch" };
    const box = composerOne();
    if (!box) return { ok: false, reason: "composer-missing" };
    const scope = inputArea(box) || document;
    const buttons = Array.from(scope.querySelectorAll("button")).filter((b) =>
      visibleGeometry(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true" &&
      ["Send", "Send message", "发送", "发送消息"].includes(label(b))
    );
    if (buttons.length !== 1) return { ok: false, reason: "send-unavailable" };
    const r = buttons[0].getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return { ok: false, reason: "send-unavailable" };
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
    const hit = document.elementFromPoint(cx, cy);
    if (!hit || !buttons[0].contains(hit)) return { ok: false, reason: "send-covered-by-overlay" };
    return { ok: true, x: cx, y: cy };
  };

  st.pasteText = (msg, expectedUrl, expectedDocumentId, opts = {}) => {
    const idCheck = st.conversationIdentity(expectedUrl, opts);
    if (!idCheck.ok) return idCheck;
    if (!expectedDocumentId || idCheck.documentId !== expectedDocumentId) return { ok: false, reason: "document-mismatch" };
    const box = composerOne();
    if (!box) return { ok: false, reason: "composer-missing" };
    box.focus();
    if ((box.textContent || "").trim()) {
      const sel = window.getSelection();
      if (sel) { sel.selectAllChildren(box); sel.deleteFromDocument(); }
    }
    const dt = new DataTransfer();
    dt.setData("text/plain", String(msg || ""));
    box.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    return { ok: true };
  };

  st.clickSend = (expectedUrl, expectedDocumentId, opts = {}) => {
    const idCheck = st.conversationIdentity(expectedUrl, opts);
    if (!idCheck.ok) return idCheck;
    if (!expectedDocumentId || idCheck.documentId !== expectedDocumentId) return { ok: false, reason: "document-mismatch" };
    const box = composerOne();
    if (!box) return { ok: false, reason: "composer-missing" };
    const scope = inputArea(box) || document;
    const buttons = Array.from(scope.querySelectorAll("button")).filter((b) =>
      visibleGeometry(b) && !b.disabled && b.getAttribute("aria-disabled") !== "true" &&
      ["Send", "Send message", "发送", "发送消息"].includes(label(b))
    );
    if (buttons.length !== 1) return { ok: false, reason: "send-unavailable" };
    buttons[0].click();
    return { ok: true };
  };

  st.continueContext = (expectedUrl, marker) => {
    const idCheck = st.conversationIdentity(expectedUrl, { allowTurnError: true });
    if (!idCheck.ok) return idCheck;
    const hist = historyEl();
    const uqs = hist ? Array.from(hist.querySelectorAll("user-query")).filter(visible) : [];
    const lastU = uqs[uqs.length - 1] || null;
    const mrs = responses();
    const lastM = mrs[mrs.length - 1] || null;
    const box = composerOne();
    const notice = turnNotice();
    if (typeof marker === "string" && marker) {
      st._continueBases[marker] = { el: lastU, userCount: uqs.length, respCount: mrs.length, documentId };
      const keys = Object.keys(st._continueBases);
      if (keys.length > 64) delete st._continueBases[keys[0]];
    }
    return {
      ok: true,
      documentId,
      busy: isBusy(),
      pending: allowButtons().length,
      userCount: uqs.length,
      lastUserTextHash: lastU ? hash(userCleanText(lastU)) : null,
      lastResponseKey: lastM ? responseMeta(lastM, mrs.length - 1, mrs.length).key : null,
      noticeKey: notice ? notice.key : null,
      composerText: box ? String(box.textContent || box.innerText || "").trim() : "",
    };
  };

  st.continueEcho = (expectedUrl, expectedDocumentId, before = {}, expectedText = st.continueText) => {
    const idCheck = st.conversationIdentity(expectedUrl, { allowTurnError: true });
    if (!idCheck.ok) return idCheck;
    if (!expectedDocumentId || idCheck.documentId !== expectedDocumentId) return { ok: false, reason: "document-mismatch" };
    const hist = historyEl();
    if (!hist) return { ok: false, reason: "history-missing" };
    const uqs = Array.from(hist.querySelectorAll("user-query")).filter(visible);
    const lastU = uqs[uqs.length - 1] || null;
    const base = before.marker ? st._continueBases[before.marker] : null;
    const appended = base
      ? !!(lastU && (lastU !== base.el || !base.el.isConnected || uqs.length > base.userCount))
      : uqs.length > Number(before.userCount || 0);
    if (!appended || !lastU) return { ok: true, inConversation: false, boxEmpty: false, reason: "user-not-appended" };
    if (userCleanText(lastU) !== String(expectedText || "继续")) return { ok: true, inConversation: false, boxEmpty: false, reason: "text-mismatch" };
    const mrs = responses();
    const lastM = mrs[mrs.length - 1] || null;
    const order = walkElements(hist);
    const uIdx = order.indexOf(lastU);
    const mIdx = lastM ? order.indexOf(lastM) : -1;
    const mt = lastM ? String(lastM.innerText || "").replace(/Gemini 说|Gemini said/g, "").trim() : "";
    const turnStarted = isBusy() || (mIdx > uIdx && mt.length >= 2);
    if (!turnStarted) return { ok: true, inConversation: false, boxEmpty: false, reason: "turn-not-started" };
    const box = composerOne();
    return { ok: true, inConversation: true, boxEmpty: !box || !(box.textContent || "").trim() };
  };

  const sweep = () => {
    if (st.disposed || !onTarget()) return;
    st.clickAllow();
    st.clickChoice();
    st.dismissBreakReminder();
  };
  const scheduleSweep = () => {
    if (st.disposed || st.sweepTimer) return;
    st.sweepTimer = setTimeout(() => { st.sweepTimer = null; sweep(); }, 100);
  };

  st.dispose = () => {
    if (st.disposed) return;
    st.disposed = true;
    if (st.observer) { st.observer.disconnect(); st.observer = null; }
    if (st.sweepTimer) { clearTimeout(st.sweepTimer); st.sweepTimer = null; }
    if (st.pollTimer) { clearInterval(st.pollTimer); st.pollTimer = null; }
    if (st.choiceTimer) { clearTimeout(st.choiceTimer); st.choiceTimer = null; }
    if (visibilityPatched) {
      try {
        window.removeEventListener("visibilitychange", onVisChange, true);
        delete document.visibilityState;
        delete document.hidden;
      } catch {}
    }
    if (window.__gwkAgent === st) delete window.__gwkAgent;
  };

  const start = () => {
    if (st.disposed) return;
    st.observer = new MutationObserver((records) => {
      // Attribute-only updates (disabled/aria-disabled cleared) trigger Allow without masking dead streams.
      if (records && records.length && records.every((r) => r.type === "attributes")) {
        scheduleSweep();
        return;
      }
      st.lastDomChange = Date.now();
      scheduleSweep();
    });
    st.observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-disabled", "hidden"],
    });
    st.pollTimer = setInterval(() => { try { if (st.autoAllow) st.clickAllow(); } catch {} }, 2000);
    sweep();
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
  return true;
})();`;
}
