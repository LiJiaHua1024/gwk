import { useEffect, useState } from "react";
import type { AuditEntry, DaemonSnapshot } from "../../shared/types";

export async function apiRequest<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(url, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
  });
  const text = await resp.text();
  if (!resp.ok) {
    let msg = text || `HTTP ${resp.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (parsed?.error) msg = parsed.error;
    } catch {}
    throw new Error(msg);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

// Works on both HTTPS/localhost (Clipboard API) and plain HTTP LAN origins (execCommand fallback).
export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export type NotifyKind = "ok" | "error";
export type NotifyFn = (text: string, kind?: NotifyKind) => void;

export function useDaemonStream(): { snapshot: DaemonSnapshot | null; connected: boolean; error: string | null; reload: () => void } {
  const [snapshot, setSnapshot] = useState<DaemonSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let closed = false;
    apiRequest<DaemonSnapshot>("/api/snapshot")
      .then((s) => {
        if (!closed) {
          setSnapshot(s);
          setError(null);
        }
      })
      .catch((e) => {
        if (!closed) setError(String(e?.message || e));
      });

    const es = new EventSource("/api/events");
    es.onopen = () => {
      if (!closed) {
        setConnected(true);
        setError(null);
      }
    };
    es.addEventListener("snapshot", (ev) => {
      if (closed) return;
      try {
        setSnapshot(JSON.parse((ev as MessageEvent).data) as DaemonSnapshot);
        setConnected(true);
      } catch {}
    });
    es.addEventListener("audit", (ev) => {
      if (closed) return;
      try {
        const entry = JSON.parse((ev as MessageEvent).data) as AuditEntry;
        setSnapshot((prev) => prev ? { ...prev, recentAudit: [entry, ...prev.recentAudit].slice(0, 100) } : prev);
      } catch {}
    });
    es.onerror = () => {
      if (!closed) setConnected(false);
    };
    return () => {
      closed = true;
      es.close();
    };
  }, [nonce]);

  return { snapshot, connected, error, reload: () => setNonce((n) => n + 1) };
}
