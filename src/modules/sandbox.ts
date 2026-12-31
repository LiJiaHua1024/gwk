import { CdpSession, closeTarget, createTarget, listTargets, sleep } from "../cdp/client.js";

export const SPARK_URL = "https://gemini.google.com/gemini-spark";

// Strictly targets the "Delete remote code execution data" row; ignores switches and cancel buttons.
export const FIND_DELETE_JS = `(function(){
  var vis = function(e){ var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  var labels = ['删除远程代码执行数据', 'Delete remote code execution data'];
  var leafs = [], all = document.querySelectorAll('*');
  for (var i = 0; i < all.length; i++) {
    var e = all[i];
    if (e.children.length) continue;
    var t = (e.textContent || '').trim();
    if (labels.indexOf(t) < 0 || !vis(e)) continue;
    leafs.push(e);
  }
  if (!leafs.length) return { found: false, why: 'row-not-found' };
  var del = /^(删除|清除|Delete|Remove)$/i;
  var cancel = /^(取消|关闭|Cancel|Close)$/i;
  for (var L = 0; L < leafs.length; L++) {
    var cur = leafs[L];
    for (var k = 0; k < 8 && cur && cur !== document.body; k++) {
      var bs = cur.querySelectorAll ? cur.querySelectorAll('button,[role=button]') : [];
      for (var j = 0; j < bs.length; j++) {
        var b = bs[j];
        var tx = (b.innerText || '').trim().replace(/\\s+/g, ' ');
        var ar = b.getAttribute('aria-label') || '';
        if ((b.getAttribute('role') || '').toLowerCase() === 'switch') continue;
        if (/网络|network/i.test(tx + ar)) continue;
        if (cancel.test(tx) || !del.test(tx) || b.disabled || !vis(b)) continue;
        __DO_CLICK__
        return { found: true, clicked: __CLICKED__, tx: tx };
      }
      if ((cur.innerText || '').length > 800) break;
      cur = cur.parentElement;
    }
  }
  return { found: false, why: 'delete-button-not-found' };
})()`;

export const CONFIRM_DELETE_JS = `(function(){
  var vis = function(e){ var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  var sel = ['[role=dialog]','[role=alertdialog]','[aria-modal=true]','mat-dialog-container','.cdk-overlay-pane'];
  var dlg = null;
  for (var i = 0; i < sel.length && !dlg; i++) {
    var ns = document.querySelectorAll(sel[i]);
    for (var j = ns.length - 1; j >= 0; j--) { if (vis(ns[j])) { dlg = ns[j]; break; } }
  }
  if (!dlg) return { found: false };
  var txt = (dlg.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 300);
  var want = /^(删除|删除数据|确认|确认删除|确定|确定删除|Delete|Delete data|Remove|Confirm|Yes)$/i;
  var cancel = /^(取消|关闭|Cancel|Close|No)$/i;
  var bs = dlg.querySelectorAll('button,[role=button]'), hit = null, cands = [];
  for (var k = 0; k < bs.length; k++) {
    var b = bs[k], tx = (b.innerText || '').trim().replace(/\\s+/g, ' ');
    if (!tx || b.disabled || !vis(b) || cancel.test(tx)) continue;
    cands.push(tx);
    if (want.test(tx)) hit = b;
  }
  if (hit) { hit.click(); return { found: true, clicked: true, txt: txt, cands: cands }; }
  return { found: true, clicked: false, txt: txt, cands: cands };
})()`;

export interface DiskCleanupResult {
  ok: boolean;
  dry: boolean;
  found: boolean;
  clicked: boolean;
  confirmed: boolean;
  why?: string;
  dialog?: string | null;
  candidates?: string[];
}

export async function cleanupRemoteData({
  port,
  url = SPARK_URL,
  dry = false,
  tries = 25,
  waitMs = 1000,
}: {
  port: number;
  url?: string;
  dry?: boolean;
  tries?: number;
  waitMs?: number;
}): Promise<DiskCleanupResult> {
  const out: DiskCleanupResult = { ok: false, dry, found: false, clicked: false, confirmed: false, dialog: null, candidates: [] };
  const targets = await listTargets(port);
  let tab = targets.find((t) => (t.url || "").split("#")[0] === url);
  let created = false;
  if (!tab) {
    tab = await createTarget(port, url);
    created = true;
  }
  if (!tab.webSocketDebuggerUrl) return { ...out, why: "no-ws-url" };
  const session = await CdpSession.connect(tab.webSocketDebuggerUrl);
  try {
    await session.send("Page.enable");
    const expr = FIND_DELETE_JS
      .replace("__DO_CLICK__", dry ? "" : "b.click();")
      .replace("__CLICKED__", dry ? "false" : "true");
    let hit: { found?: boolean; clicked?: boolean; why?: string } | null = null;
    for (let i = 0; i < tries; i++) {
      await sleep(waitMs);
      hit = await session.eval<{ found?: boolean; clicked?: boolean; why?: string }>(expr).catch((e) => ({ found: false, why: String(e?.message || e) }));
      if (hit?.found || hit?.why === "delete-button-not-found") break;
    }
    out.found = !!hit?.found;
    out.clicked = !!hit?.clicked;
    out.why = hit?.why;
    if (!out.found || dry) return out;

    for (let i = 0; i < 12; i++) {
      await sleep(1000);
      const c = await session.eval<{ found?: boolean; clicked?: boolean; txt?: string; cands?: string[] }>(CONFIRM_DELETE_JS).catch(() => ({ found: false as boolean, clicked: false, txt: "", cands: [] }));
      if (!c?.found) continue;
      out.dialog = c.txt || null;
      out.candidates = c.cands || [];
      out.confirmed = !!c.clicked;
      if (c.clicked || i > 3) break;
    }
    out.ok = out.clicked && (out.confirmed || !out.dialog);
    return out;
  } finally {
    session.close();
    if (created) await closeTarget(port, tab.id);
  }
}
