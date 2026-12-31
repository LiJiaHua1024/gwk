import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { defaultConfig } from "../src/core/config.js";
import { GwkEngine } from "../src/core/engine.js";
import { createApiServer } from "../src/server/http.js";
import { CdpSession, fetchCdpVersion, listTargets, sleep } from "../src/cdp/client.js";

function findChromium(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    path.join(os.homedir(), ".cache/ms-playwright/chromium-1255/chrome-linux/chrome"),
    path.join(os.homedir(), ".cache/ms-playwright/chromium-1194/chrome-linux/chrome"),
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ].filter(Boolean) as string[];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

test("e2e: real Chromium + GwkEngine + HTTP/SSE API", { timeout: 60_000 }, async (t) => {
  const chromeBin = findChromium();
  if (!chromeBin) {
    t.skip("No Chromium binary found");
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "gwk-e2e-"));
  const mockHtml = fs.readFileSync(path.resolve("test/mock.html"), "utf8");
  const mockServer = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(mockHtml);
  });
  await new Promise<void>((r) => mockServer.listen(0, "127.0.0.1", r));
  const mockPort = (mockServer.address() as { port: number }).port;

  const cdpPort = 19330 + Math.floor(Math.random() * 500);
  const apiPort = 19900 + Math.floor(Math.random() * 400);
  const depsLib = path.join(os.homedir(), ".local/share/gwp-chrome-deps/usr/lib/x86_64-linux-gnu");
  const env = { ...process.env };
  if (fs.existsSync(depsLib)) {
    env.LD_LIBRARY_PATH = env.LD_LIBRARY_PATH ? `${depsLib}:${env.LD_LIBRARY_PATH}` : depsLib;
  }

  const chrome = spawn(
    chromeBin,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${path.join(tmpDir, "profile")}`,
      `http://127.0.0.1:${mockPort}/app/conv-alpha`,
    ],
    { env, stdio: "ignore" },
  );

  let engine: GwkEngine | null = null;
  let apiServer: http.Server | null = null;
  let helper: CdpSession | null = null;

  try {
    let ready = false;
    for (let i = 0; i < 40; i++) {
      if (await fetchCdpVersion(cdpPort, 1000)) { ready = true; break; }
      await sleep(250);
    }
    assert.equal(ready, true, "Chromium CDP should start");

    const cfg = defaultConfig();
    cfg.cdpPort = cdpPort;
    cfg.apiPort = apiPort;
    cfg.autoLaunch = false;
    cfg.urlMatch = `127.0.0.1:${mockPort}/app`;
    cfg.pollMs = 400;
    cfg.modules["discovery.autoOpen"] = false;
    cfg.thresholds.settleMs = 400;
    cfg.thresholds.reconcileIntervalMs = 400;

    engine = new GwkEngine({ dataDir: path.join(tmpDir, "data"), initialConfig: cfg });
    apiServer = createApiServer(engine);
    await engine.start();
    await new Promise<void>((r) => apiServer!.listen(apiPort, "127.0.0.1", r));

    const target = (await listTargets(cdpPort)).find((x) => x.url.includes("/app/conv-alpha"));
    assert.ok(target?.webSocketDebuggerUrl);
    helper = await CdpSession.connect(target!.webSocketDebuggerUrl!);

    // Wait for both mock page script, page-agent injection, and initial flag sync.
    let loaded = false;
    for (let i = 0; i < 40; i++) {
      const ok = await helper.eval<boolean>("document.readyState === 'complete' && typeof window.__addPermissionCard === 'function' && !!window.__gwkAgent && window.__gwkAgent.autoAllow === true");
      if (ok) { loaded = true; break; }
      await sleep(250);
    }
    if (!loaded) {
      const info = await helper.eval("({ href: location.href, rs: document.readyState, agent: !!window.__gwkAgent, autoAllow: window.__gwkAgent?.autoAllow, add: typeof window.__addPermissionCard, body: (document.body?.innerText || '').slice(0, 200) })");
      assert.fail("Mock page/agent did not finish loading: " + JSON.stringify(info));
    }

    // 1) Allow priority: clicks "Allow for this chat", never "Don't allow".
    await helper.eval("window.__addPermissionCard()");
    for (let i = 0; i < 20; i++) {
      if ((await helper.eval<string[]>("window.__clicks")).length >= 1) break;
      await sleep(150);
    }
    assert.deepEqual(await helper.eval("window.__clicks"), ["Allow for this chat"]);

    // 2) Break reminder auto-dismisses; multi-button confirmation stays untouched.
    await helper.eval("window.__addBreakDialog(); window.__addMultiButtonDialog();");
    for (let i = 0; i < 20; i++) {
      if ((await helper.eval<string[]>("window.__clicks")).length >= 2) break;
      await sleep(150);
    }
    await sleep(300);
    assert.deepEqual(await helper.eval("window.__clicks"), ["Allow for this chat", "break:知道了"]);

    // 3) Fenced code block containing sentinel MUST NOT trigger send.
    await helper.eval(`window.__addResponse("r_fence", "文档说明：\\n\`\`\`\\n<<<GW_REQ:CONTINUE>>>\\n\`\`\`")`);
    await sleep(1600);
    assert.deepEqual(await helper.eval("window.__sentMessages"), []);

    // 4) Two DIFFERENT turns with IDENTICAL sentinel text must BOTH trigger "继续"!
    await helper.eval(`window.__addResponse("r_c1", "达到 120 步上限\\n<<<GW_REQ:CONTINUE>>>")`);
    for (let i = 0; i < 20; i++) {
      const sent = await helper.eval<string[]>("window.__sentMessages");
      if (sent.length >= 1) break;
      await sleep(300);
    }
    const sent1 = await helper.eval<string[]>("window.__sentMessages");
    if (sent1.length !== 1) {
      const audit = await (await fetch(`http://127.0.0.1:${apiPort}/api/audit?limit=30`)).json();
      const diag = await (await fetch(`http://127.0.0.1:${apiPort}/api/diagnostics`)).json();
      assert.fail(`Expected 1 continue send, got ${JSON.stringify(sent1)}\naudit=${JSON.stringify(audit)}\ndiag=${JSON.stringify(diag)}`);
    }
    assert.deepEqual(sent1, ["继续"]);

    await sleep(800);
    await helper.eval(`window.__addResponse("r_c2", "达到 120 步上限\\n<<<GW_REQ:CONTINUE>>>")`);
    for (let i = 0; i < 20; i++) {
      const sent = await helper.eval<string[]>("window.__sentMessages");
      if (sent.length >= 2) break;
      await sleep(300);
    }
    assert.deepEqual(await helper.eval("window.__sentMessages"), ["继续", "继续"]);

    // 5) User-observed inline error text triggers exact "继续"!
    await sleep(800);
    await helper.eval(`window.__addTurnError("Gemini 目前无法回答。请稍后重试。")`);
    for (let i = 0; i < 25; i++) {
      const sent = await helper.eval<string[]>("window.__sentMessages");
      if (sent.length >= 3) break;
      await sleep(300);
    }
    assert.deepEqual(await helper.eval("window.__sentMessages"), ["继续", "继续", "继续"]);

    // 6) Diagnostics API + real model-menu probe (Task vs Chat vs unloaded).
    for (let i = 0; i < 20; i++) {
      if (!(await helper.eval<boolean>("!!document.getElementById('stop-btn')"))) break;
      await sleep(100);
    }
    await helper.eval("window.__menuVariant = 'task'");
    const diagTask = await (await fetch(`http://127.0.0.1:${apiPort}/api/diagnostics?probeMenu=1`)).json() as { items: { pinnedCount: number; recentCount: number; variant: string; mode: string; taskMode: boolean; modeSignals: Record<string, unknown> }[] };
    assert.equal(diagTask.items.length, 1);
    assert.equal(diagTask.items[0].variant, "merged-remy");
    assert.equal(diagTask.items[0].pinnedCount, 1);
    assert.equal(diagTask.items[0].recentCount, 1);
    assert.equal(diagTask.items[0].mode, "task");
    assert.equal(diagTask.items[0].taskMode, false); // No <crust-task>: dead-stream reload must stay active!
    assert.equal((diagTask.items[0].modeSignals.modelMenuProbe as { reason?: string })?.reason, "model-menu-3-items-no-auto-no-thinking");

    await helper.eval("window.__menuVariant = 'chat'");
    const diagChat = await (await fetch(`http://127.0.0.1:${apiPort}/api/diagnostics?probeMenu=1`)).json() as { items: { mode: string; modeSignals: Record<string, unknown> }[] };
    assert.equal(diagChat.items[0].mode, "chat", JSON.stringify(diagChat.items[0].modeSignals));

    await helper.eval("window.__menuVariant = 'empty'");
    const diagEmpty = await (await fetch(`http://127.0.0.1:${apiPort}/api/diagnostics?probeMenu=1`)).json() as { items: { mode: string; modeSignals: Record<string, unknown> }[] };
    assert.equal(diagEmpty.items[0].mode, "unknown", JSON.stringify(diagEmpty.items[0].modeSignals));

    // 7) Live screenshot endpoint returns valid PNG.
    const shotResp = await fetch(`http://127.0.0.1:${apiPort}/api/conversations/conv-alpha/screenshot?fresh=1`);
    assert.equal(shotResp.status, 200);
    const png = Buffer.from(await shotResp.arrayBuffer());
    assert.equal(png.subarray(0, 4).toString("hex"), "89504e47");

    // 8) Web UI & module toggle API.
    const htmlResp = await fetch(`http://127.0.0.1:${apiPort}/`);
    assert.equal(htmlResp.status, 200);
    assert.ok((await htmlResp.text()).includes("gwk"));

    const togResp = await fetch(`http://127.0.0.1:${apiPort}/api/modules/approval.choiceCard`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(togResp.status, 200);
    const snap = await (await fetch(`http://127.0.0.1:${apiPort}/api/snapshot`)).json() as { config: { modules: Record<string, boolean> } };
    assert.equal(snap.config.modules["approval.choiceCard"], true);

    // 9) Drive bus write authorization sentinel sends ONLY the fixed local template when enabled.
    await fetch(`http://127.0.0.1:${apiPort}/api/modules/sandbox.driveBusGrant`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    await helper.eval(`window.__addResponse("r_drive1", "Blocked unrequested Workspace write\\n<<<GW_REQ:DRIVE_WRITE>>>")`);
    for (let i = 0; i < 20; i++) {
      if ((await helper.eval<string[]>("window.__sentMessages")).length >= 4) break;
      await sleep(300);
    }
    const sentFinal = await helper.eval<string[]>("window.__sentMessages");
    assert.equal(sentFinal.length, 4);
    assert.ok(sentFinal[3].includes(".gw-repl-bus"));
    assert.equal(sentFinal[3].includes("Blocked"), false);
  } finally {
    helper?.close();
    apiServer?.close();
    if (engine) await engine.stop();
    chrome.kill("SIGKILL");
    mockServer.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
