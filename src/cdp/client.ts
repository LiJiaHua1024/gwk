// Lightweight zero-dependency CDP client built on Node 24's native WebSocket.
export interface CdpTarget {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpError extends Error {
  code?: string;
}

function makeCdpError(message: string, code: string): CdpError {
  const err = new Error(message) as CdpError;
  err.code = code;
  return err;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchCdpVersion(port: number, timeoutMs = 4000): Promise<{ Browser?: string; "Protocol-Version"?: string; webSocketDebuggerUrl?: string } | null> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!resp.ok) return null;
    return (await resp.json()) as { Browser?: string; "Protocol-Version"?: string; webSocketDebuggerUrl?: string };
  } catch {
    return null;
  }
}

export async function listTargets(port: number, timeoutMs = 5000): Promise<CdpTarget[]> {
  const resp = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
  if (!resp.ok) throw makeCdpError(`CDP /json/list HTTP ${resp.status}`, "CDP_HTTP");
  const all = (await resp.json()) as CdpTarget[];
  return Array.isArray(all) ? all.filter((t) => t && t.type === "page") : [];
}

export async function createTarget(port: number, url: string, timeoutMs = 8000): Promise<CdpTarget> {
  const resp = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, {
    method: "PUT",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!resp.ok) throw makeCdpError(`CDP /json/new HTTP ${resp.status}`, "CDP_HTTP");
  return (await resp.json()) as CdpTarget;
}

export async function closeTarget(port: number, targetId: string, timeoutMs = 5000): Promise<boolean> {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(targetId)}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

interface PendingCall {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CdpSession {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, PendingCall>();
  private eventListeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  private closed = false;
  readonly defaultTimeoutMs: number;

  private constructor(ws: WebSocket, defaultTimeoutMs: number) {
    this.ws = ws;
    this.defaultTimeoutMs = defaultTimeoutMs;
    ws.addEventListener("message", (event) => {
      let msg: { id?: number; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { message?: string } };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.reject(makeCdpError(msg.error.message || "CDP error", "CDP_ERROR"));
        else entry.resolve(msg.result || {});
      } else if (msg.method) {
        const set = this.eventListeners.get(msg.method);
        if (set) {
          for (const handler of set) {
            try {
              handler(msg.params || {});
            } catch {}
          }
        }
      }
    });
    const onDown = () => {
      if (this.closed) return;
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(makeCdpError("CDP connection closed", "CDP_CLOSED"));
      }
      this.pending.clear();
    };
    ws.addEventListener("close", onDown);
    ws.addEventListener("error", onDown);
  }

  static connect(wsUrl: string, { connectTimeoutMs = 8000, defaultTimeoutMs = 15000 } = {}): Promise<CdpSession> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(makeCdpError(`CDP connect timeout: ${wsUrl}`, "CDP_TIMEOUT"));
      }, connectTimeoutMs);
      ws.addEventListener("open", () => {
        clearTimeout(timer);
        resolve(new CdpSession(ws, defaultTimeoutMs));
      }, { once: true });
      ws.addEventListener("error", () => {
        clearTimeout(timer);
        reject(makeCdpError(`CDP connect failed: ${wsUrl}`, "CDP_ERROR"));
      }, { once: true });
    });
  }

  isOpen(): boolean {
    return !this.closed && this.ws.readyState === WebSocket.OPEN;
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = this.defaultTimeoutMs): Promise<Record<string, unknown>> {
    if (!this.isOpen()) return Promise.reject(makeCdpError("CDP session is closed", "CDP_CLOSED"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(makeCdpError(`CDP timeout: ${method}`, "CDP_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(makeCdpError(String((e as Error)?.message || e), "CDP_CLOSED"));
      }
    });
  }

  async eval<T = unknown>(expression: string, timeoutMs = this.defaultTimeoutMs): Promise<T> {
    const res = await this.send(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      timeoutMs,
    );
    const exc = res.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
    if (exc) {
      throw makeCdpError(exc.exception?.description || exc.text || "Runtime.evaluate exception", "CDP_EVAL_ERROR");
    }
    const result = res.result as { value?: T } | undefined;
    return result?.value as T;
  }

  async screenshotPng(timeoutMs = 15000): Promise<Buffer> {
    const res = await this.send("Page.captureScreenshot", { format: "png" }, timeoutMs);
    return Buffer.from(String(res.data || ""), "base64");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(makeCdpError("CDP session closed", "CDP_CLOSED"));
    }
    this.pending.clear();
    this.eventListeners.clear();
    try { this.ws.close(); } catch {}
  }
}

export function isHungRendererError(err: unknown): boolean {
  const code = (err as CdpError | undefined)?.code;
  const msg = String((err as Error | undefined)?.message || err || "");
  return code === "CDP_TIMEOUT" || /timeout/i.test(msg);
}
