import { useCallback, useEffect, useRef, useState } from "react";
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
export type SnapshotUpdater = (prev: DaemonSnapshot) => DaemonSnapshot;
export type OptimisticHandle = { commit: () => void; rollback: () => void };

export function useDaemonStream(): {
  snapshot: DaemonSnapshot | null;
  connected: boolean;
  error: string | null;
  reload: () => void;
  patchSnapshot: (updater: SnapshotUpdater) => void;
  beginOptimistic: (key: string, updater: SnapshotUpdater) => OptimisticHandle;
} {
  const [snapshot, setSnapshot] = useState<DaemonSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseRef = useRef<DaemonSnapshot | null>(null);
  const overlaysRef = useRef<Map<string, { token: number; updater: SnapshotUpdater }>>(new Map());
  const tokenRef = useRef(0);
  const fetchSeqRef = useRef(0);

  const applyOverlays = useCallback((base: DaemonSnapshot | null): DaemonSnapshot | null => {
    if (!base) return null;
    let next = base;
    for (const entry of overlaysRef.current.values()) {
      next = entry.updater(next);
    }
    return next;
  }, []);

  const commitBase = useCallback((nextBase: DaemonSnapshot) => {
    baseRef.current = nextBase;
    setSnapshot(applyOverlays(nextBase));
  }, [applyOverlays]);

  const reload = useCallback(() => {
    const seq = ++fetchSeqRef.current;
    apiRequest<DaemonSnapshot>("/api/snapshot")
      .then((s) => {
        if (seq !== fetchSeqRef.current) return;
        commitBase(s);
        setError(null);
      })
      .catch((e) => {
        if (seq !== fetchSeqRef.current) return;
        setError(String(e?.message || e));
      });
  }, [commitBase]);

  const patchSnapshot = useCallback((updater: SnapshotUpdater) => {
    if (!baseRef.current) return;
    commitBase(updater(baseRef.current));
  }, [commitBase]);

  const beginOptimistic = useCallback((key: string, updater: SnapshotUpdater): OptimisticHandle => {
    const token = ++tokenRef.current;
    overlaysRef.current.set(key, { token, updater });
    setSnapshot(applyOverlays(baseRef.current));
    return {
      commit: () => {
        const cur = overlaysRef.current.get(key);
        if (!cur || cur.token !== token) return;
        if (baseRef.current) {
          baseRef.current = cur.updater(baseRef.current);
        }
        overlaysRef.current.delete(key);
        setSnapshot(applyOverlays(baseRef.current));
      },
      rollback: () => {
        const cur = overlaysRef.current.get(key);
        if (!cur || cur.token !== token) return;
        overlaysRef.current.delete(key);
        setSnapshot(applyOverlays(baseRef.current));
      },
    };
  }, [applyOverlays]);

  useEffect(() => {
    let closed = false;
    reload();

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
        fetchSeqRef.current++;
        commitBase(JSON.parse((ev as MessageEvent).data) as DaemonSnapshot);
        setConnected(true);
      } catch {}
    });
    es.addEventListener("audit", (ev) => {
      if (closed) return;
      try {
        const entry = JSON.parse((ev as MessageEvent).data) as AuditEntry;
        if (!baseRef.current) return;
        commitBase({ ...baseRef.current, recentAudit: [entry, ...baseRef.current.recentAudit].slice(0, 100) });
      } catch {}
    });
    es.onerror = () => {
      if (!closed) setConnected(false);
    };
    return () => {
      closed = true;
      es.close();
    };
  }, [commitBase, reload]);

  return { snapshot, connected, error, reload, patchSnapshot, beginOptimistic };
}
