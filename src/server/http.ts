import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODULE_DEFINITIONS, ALL_MODULE_IDS } from "../shared/modules.js";
import { buildCustomInstructionEntries, buildCustomInstructions, buildGlobalMemoryPrompt, hasActiveHelpHandler, parseSentinels } from "../shared/sentinel.js";
import { CLASSIFIER_PROMPT_TEMPLATE } from "../modules/supervision.js";
import type { ConversationMode, DaemonSnapshot, ModuleId } from "../shared/types.js";
import type { GwkEngine } from "../core/engine.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
  });
  res.end(data);
}

async function readJsonBody<T>(req: http.IncomingMessage, maxBytes = 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error("Request body too large");
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? (JSON.parse(raw) as T) : ({} as T);
}

export function defaultWebDistDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "../web");
}

export function createApiServer(engine: GwkEngine, { webDistDir = defaultWebDistDir() }: { webDistDir?: string } = {}): http.Server {
  const sseClients = new Set<http.ServerResponse>();

  const broadcast = (event: string, data: unknown) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of [...sseClients]) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  let lastPush = 0;
  let pendingSnap: DaemonSnapshot | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  const onSnapshot = (snap: DaemonSnapshot) => {
    pendingSnap = snap;
    const now = Date.now();
    if (now - lastPush >= 400) {
      lastPush = now;
      pendingSnap = null;
      broadcast("snapshot", snap);
    } else if (!pushTimer) {
      pushTimer = setTimeout(() => {
        pushTimer = null;
        if (pendingSnap) {
          lastPush = Date.now();
          const s = pendingSnap;
          pendingSnap = null;
          broadcast("snapshot", s);
        }
      }, 400);
    }
  };
  const pushSnapshotNow = () => {
    if (pushTimer) {
      clearTimeout(pushTimer);
      pushTimer = null;
    }
    pendingSnap = null;
    lastPush = Date.now();
    broadcast("snapshot", engine.getSnapshot());
  };
  const onAudit = (entry: unknown) => broadcast("audit", entry);
  engine.on("snapshot", onSnapshot);
  engine.on("audit", onAudit);

  const heartbeat = setInterval(() => {
    for (const c of [...sseClients]) {
      try { c.write(": ping\n\n"); } catch { sseClients.delete(c); }
    }
  }, 15_000);
  heartbeat.unref?.();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
      const method = req.method || "GET";
      const pathname = url.pathname;

      if (pathname === "/api/events" && method === "GET") {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(engine.getSnapshot())}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      if (pathname === "/api/snapshot" && method === "GET") return sendJson(res, 200, engine.getSnapshot());
      if (pathname === "/api/update" && method === "GET") return sendJson(res, 200, engine.getUpdateStatus());
      if (pathname === "/api/update/check" && method === "POST") {
        const result = await engine.checkForUpdates({ manual: true });
        pushSnapshotNow();
        return sendJson(res, 200, result);
      }
      if (pathname === "/api/browser" && method === "GET") return sendJson(res, 200, await engine.getBrowserStatus());
      if (pathname === "/api/browser/launch" && method === "POST") {
        const result = await engine.launchBrowser();
        pushSnapshotNow();
        return sendJson(res, 200, result);
      }
      if (pathname === "/api/browser/open-login" && method === "POST") {
        const result = await engine.openLoginTab();
        pushSnapshotNow();
        return sendJson(res, 200, result);
      }
      if (pathname === "/api/modules" && method === "GET") return sendJson(res, 200, { modules: MODULE_DEFINITIONS });
      if (pathname === "/api/prompts" && method === "GET") {
        const cfg = engine.config;
        const flags = {
          continueEnabled: cfg.modules["continue.sentinel"] === true,
          diskCleanupEnabled: cfg.modules["sandbox.diskCleanup"] === true,
          driveWriteEnabled: cfg.modules["sandbox.driveBusGrant"] === true,
          helpEnabled: hasActiveHelpHandler(cfg),
          driveBusFolder: cfg.driveBusFolder,
        };
        return sendJson(res, 200, {
          customInstructionsZh: buildCustomInstructions({ lang: "zh", ...flags }),
          customInstructionsEn: buildCustomInstructions({ lang: "en", ...flags }),
          customInstructionEntriesZh: buildCustomInstructionEntries({ lang: "zh", ...flags }),
          customInstructionEntriesEn: buildCustomInstructionEntries({ lang: "en", ...flags }),
          globalMemoryZh: buildGlobalMemoryPrompt({ lang: "zh", ...flags }),
          globalMemoryEn: buildGlobalMemoryPrompt({ lang: "en", ...flags }),
          included: flags,
          classifierPrompt: CLASSIFIER_PROMPT_TEMPLATE,
        });
      }

      if (pathname === "/api/config" && method === "PUT") {
        const patch = await readJsonBody<Record<string, unknown>>(req);
        const updated = engine.updateConfig(patch);
        pushSnapshotNow();
        return sendJson(res, 200, { ok: true, config: updated });
      }

      const modMatch = pathname.match(/^\/api\/modules\/([^/]+)$/);
      if (modMatch && method === "PUT") {
        const id = decodeURIComponent(modMatch[1]) as ModuleId;
        if (!ALL_MODULE_IDS.includes(id)) return sendJson(res, 404, { error: "unknown-module" });
        const body = await readJsonBody<{ enabled?: boolean }>(req);
        if (typeof body.enabled !== "boolean") return sendJson(res, 400, { error: "enabled must be boolean" });
        const updated = engine.setGlobalModule(id, body.enabled);
        pushSnapshotNow();
        return sendJson(res, 200, { ok: true, config: updated });
      }

      const convOvMatch = pathname.match(/^\/api\/conversations\/([\w-]{1,80})\/modules\/([^/]+)$/);
      if (convOvMatch && method === "PUT") {
        const convId = convOvMatch[1];
        const moduleId = decodeURIComponent(convOvMatch[2]) as ModuleId;
        if (!ALL_MODULE_IDS.includes(moduleId)) return sendJson(res, 404, { error: "unknown-module" });
        const body = await readJsonBody<{ value?: boolean | null }>(req);
        if (body.value !== null && typeof body.value !== "boolean") return sendJson(res, 400, { error: "value must be boolean or null" });
        engine.setConversationModuleOverride(convId, moduleId, body.value);
        pushSnapshotNow();
        return sendJson(res, 200, { ok: true });
      }

      const convMatch = pathname.match(/^\/api\/conversations\/([\w-]{1,80})$/);
      if (convMatch && method === "PATCH") {
        const body = await readJsonBody<{ paused?: boolean; pinWatch?: boolean; modeOverride?: ConversationMode | null; goal?: string | null; wakeCommand?: string | null }>(req);
        engine.patchConversation(convMatch[1], body);
        pushSnapshotNow();
        return sendJson(res, 200, { ok: true });
      }

      const convActMatch = pathname.match(/^\/api\/conversations\/([\w-]{1,80})\/(open|close-tab|reload|send|screenshot)$/);
      if (convActMatch) {
        const convId = convActMatch[1];
        const action = convActMatch[2];
        if (action === "open" && method === "POST") {
          const result = await engine.manualOpenConversation(convId);
          pushSnapshotNow();
          return sendJson(res, 200, result);
        }
        if (action === "close-tab" && method === "POST") {
          const ok = await engine.manualCloseConversationTab(convId);
          pushSnapshotNow();
          return sendJson(res, 200, { ok });
        }
        if (action === "reload" && method === "POST") return sendJson(res, 200, { ok: await engine.manualReload(convId) });
        if (action === "send" && method === "POST") {
          const body = await readJsonBody<{ text?: string }>(req);
          const out = await engine.manualSend(convId, String(body.text || ""));
          return sendJson(res, 200, out);
        }
        if (action === "screenshot" && method === "GET") {
          const file = await engine.captureScreenshot(convId, url.searchParams.get("fresh") === "1");
          if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: "no-screenshot" });
          const png = fs.readFileSync(file);
          res.writeHead(200, { "content-type": "image/png", "content-length": png.length, "cache-control": "no-store" });
          return res.end(png);
        }
      }

      if (pathname === "/api/audit" && method === "GET") {
        const limit = Number(url.searchParams.get("limit") || 120);
        const convId = url.searchParams.get("convId") || null;
        const category = url.searchParams.get("category") || null;
        return sendJson(res, 200, { items: engine.store.listAudit({ limit, convId, category }) });
      }

      if (pathname === "/api/diagnostics" && method === "GET") {
        const convId = url.searchParams.get("convId") || null;
        const probeMenu = url.searchParams.get("probeMenu") === "1";
        const items = await engine.captureDiagnostics(convId, { probeMenu });
        return sendJson(res, 200, { items });
      }

      if (pathname === "/api/sentinel/test" && method === "POST") {
        const body = await readJsonBody<{ text?: string }>(req);
        return sendJson(res, 200, { requests: parseSentinels(String(body.text || "")) });
      }

      if (pathname === "/api/disk-cleanup" && method === "POST") {
        const body = await readJsonBody<{ dry?: boolean; convId?: string | null }>(req);
        const result = await engine.triggerDiskCleanup(body.dry !== false, body.convId ?? null);
        return sendJson(res, 200, result);
      }

      if (pathname.startsWith("/api/")) return sendJson(res, 404, { error: "not-found" });

      // Static Web UI serving with path traversal protection.
      if (!fs.existsSync(webDistDir)) {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        return res.end("gwk Web UI 尚未构建，请运行 npm run build。");
      }
      const reqRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      const root = path.resolve(webDistDir);
      let filePath = path.resolve(root, reqRel);
      if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, "index.html")) {
        return sendJson(res, 403, { error: "forbidden" });
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(root, "index.html");
      }
      const ext = path.extname(filePath).toLowerCase();
      const buf = fs.readFileSync(filePath);
      res.writeHead(200, {
        "content-type": MIME[ext] || "application/octet-stream",
        "content-length": buf.length,
        "cache-control": ext === ".html" ? "no-store" : "public, max-age=3600",
      });
      res.end(buf);
    } catch (e) {
      sendJson(res, 500, { error: String((e as Error)?.message || e) });
    }
  });

  server.on("close", () => {
    clearInterval(heartbeat);
    if (pushTimer) clearTimeout(pushTimer);
    engine.off("snapshot", onSnapshot);
    engine.off("audit", onAudit);
    for (const c of sseClients) {
      try { c.end(); } catch {}
    }
    sseClients.clear();
  });

  return server;
}
