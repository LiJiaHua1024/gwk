import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AuditEntry, ConversationMeta, ConversationMode, GoalConfig, ModuleId } from "../shared/types.js";

export type TurnState =
  | "pending"
  | "classifying"
  | "sending"
  | "reconciling"
  | "sent"
  | "done_report"
  | "waiting_async"
  | "help_escalated"
  | "disk_cleanup_queued"
  | "disk_cleanup_done"
  | "superseded"
  | "uncertain"
  | "failed";

export interface TurnRecord {
  convId: string;
  turnKey: string;
  source: "sentinel" | "error_pattern" | "llm_classifier" | "disk_sentinel" | "disk_pattern" | "drive_grant_sentinel" | "drive_grant_pattern";
  state: TurnState;
  textHash: string;
  attempts: number;
  reconcileChecks: number;
  clickAttempted: boolean;
  journalJson: string | null;
  decisionLabel: string | null;
  lastError: string | null;
  createdAt: number;
  updatedAt: number;
}

export class GwkStore {
  readonly db: DatabaseSync;
  readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        pin_watch INTEGER NOT NULL DEFAULT 0,
        paused INTEGER NOT NULL DEFAULT 0,
        mode_override TEXT,
        overrides_json TEXT NOT NULL DEFAULT '{}',
        goal_json TEXT,
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS turns (
        conv_id TEXT NOT NULL,
        turn_key TEXT NOT NULL,
        source TEXT NOT NULL,
        state TEXT NOT NULL,
        text_hash TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        reconcile_checks INTEGER NOT NULL DEFAULT 0,
        click_attempted INTEGER NOT NULL DEFAULT 0,
        journal_json TEXT,
        decision_label TEXT,
        last_error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (conv_id, turn_key)
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        conv_id TEXT,
        category TEXT NOT NULL,
        action TEXT NOT NULL,
        outcome TEXT NOT NULL,
        summary TEXT NOT NULL,
        detail_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_conv ON audit_log(conv_id, ts DESC);

      CREATE TABLE IF NOT EXISTS reloads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conv_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        ts INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_reloads_conv_ts ON reloads(conv_id, ts DESC);

      CREATE TABLE IF NOT EXISTS kv (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getKv<T>(key: string, fallback: T): T {
    const row = this.db.prepare("SELECT value_json FROM kv WHERE key = ?").get(key) as { value_json: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value_json) as T;
    } catch {
      return fallback;
    }
  }

  setKv(key: string, value: unknown): void {
    this.db
      .prepare("INSERT INTO kv(key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at")
      .run(key, JSON.stringify(value), Date.now());
  }

  getConversation(id: string): ConversationMeta | null {
    const r = this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? this.rowToConv(r) : null;
  }

  listConversations(): ConversationMeta[] {
    const rows = this.db.prepare("SELECT * FROM conversations ORDER BY pinned DESC, last_seen_at DESC").all() as Record<string, unknown>[];
    return rows.map((r) => this.rowToConv(r));
  }

  upsertConversation(patch: {
    id: string;
    title?: string;
    url?: string;
    pinned?: boolean;
    pinWatch?: boolean;
    paused?: boolean;
    modeOverride?: ConversationMode | null;
    overrides?: Partial<Record<ModuleId, boolean>>;
    goal?: GoalConfig | null;
    now?: number;
  }): ConversationMeta {
    const ts = patch.now ?? Date.now();
    const cur = this.getConversation(patch.id);
    const next: ConversationMeta = {
      id: patch.id,
      title: patch.title !== undefined && patch.title !== "" ? patch.title : (cur?.title ?? ""),
      url: patch.url ?? cur?.url ?? `https://gemini.google.com/app/${patch.id}`,
      pinned: patch.pinned ?? cur?.pinned ?? false,
      pinWatch: patch.pinWatch ?? cur?.pinWatch ?? false,
      paused: patch.paused ?? cur?.paused ?? false,
      modeOverride: patch.modeOverride !== undefined ? patch.modeOverride : (cur?.modeOverride ?? null),
      overrides: patch.overrides ?? cur?.overrides ?? {},
      goal: patch.goal !== undefined ? patch.goal : (cur?.goal ?? null),
      firstSeenAt: cur?.firstSeenAt ?? ts,
      lastSeenAt: ts,
    };
    this.db.prepare(`
      INSERT INTO conversations (id, title, url, pinned, pin_watch, paused, mode_override, overrides_json, goal_json, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = excluded.title,
        url = excluded.url,
        pinned = excluded.pinned,
        pin_watch = excluded.pin_watch,
        paused = excluded.paused,
        mode_override = excluded.mode_override,
        overrides_json = excluded.overrides_json,
        goal_json = excluded.goal_json,
        last_seen_at = excluded.last_seen_at
    `).run(
      next.id,
      next.title,
      next.url,
      next.pinned ? 1 : 0,
      next.pinWatch ? 1 : 0,
      next.paused ? 1 : 0,
      next.modeOverride,
      JSON.stringify(next.overrides),
      next.goal ? JSON.stringify(next.goal) : null,
      next.firstSeenAt,
      next.lastSeenAt,
    );
    return next;
  }

  setModuleOverride(id: string, moduleId: ModuleId, value: boolean | null): ConversationMeta {
    const cur = this.getConversation(id) ?? this.upsertConversation({ id });
    const overrides = { ...cur.overrides };
    if (value === null) delete overrides[moduleId];
    else overrides[moduleId] = value;
    return this.upsertConversation({ id, overrides });
  }

  getTurn(convId: string, turnKey: string): TurnRecord | null {
    const r = this.db.prepare("SELECT * FROM turns WHERE conv_id = ? AND turn_key = ?").get(convId, turnKey) as Record<string, unknown> | undefined;
    return r ? this.rowToTurn(r) : null;
  }

  upsertTurn(rec: TurnRecord): void {
    this.db.prepare(`
      INSERT INTO turns (conv_id, turn_key, source, state, text_hash, attempts, reconcile_checks, click_attempted, journal_json, decision_label, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conv_id, turn_key) DO UPDATE SET
        source = excluded.source,
        state = excluded.state,
        text_hash = excluded.text_hash,
        attempts = excluded.attempts,
        reconcile_checks = excluded.reconcile_checks,
        click_attempted = excluded.click_attempted,
        journal_json = excluded.journal_json,
        decision_label = excluded.decision_label,
        last_error = excluded.last_error,
        updated_at = excluded.updated_at
    `).run(
      rec.convId,
      rec.turnKey,
      rec.source,
      rec.state,
      rec.textHash,
      rec.attempts,
      rec.reconcileChecks,
      rec.clickAttempted ? 1 : 0,
      rec.journalJson,
      rec.decisionLabel,
      rec.lastError,
      rec.createdAt,
      rec.updatedAt,
    );
  }

  listTurnsByState(convId: string, states: TurnState[]): TurnRecord[] {
    if (!states.length) return [];
    const ph = states.map(() => "?").join(",");
    const rows = this.db
      .prepare(`SELECT * FROM turns WHERE conv_id = ? AND state IN (${ph}) ORDER BY created_at ASC`)
      .all(convId, ...states) as Record<string, unknown>[];
    return rows.map((r) => this.rowToTurn(r));
  }

  recordReload(convId: string, reason: string, ts = Date.now()): void {
    this.db.prepare("INSERT INTO reloads (conv_id, reason, ts) VALUES (?, ?, ?)").run(convId, reason, ts);
  }

  getReloadTimestamps(convId: string, sinceTs: number): number[] {
    const rows = this.db
      .prepare("SELECT ts FROM reloads WHERE conv_id = ? AND ts >= ? ORDER BY ts ASC")
      .all(convId, sinceTs) as { ts: number }[];
    return rows.map((r) => Number(r.ts));
  }

  addAudit(entry: AuditEntry): AuditEntry {
    const ts = entry.ts || Date.now();
    const res = this.db.prepare(`
      INSERT INTO audit_log (ts, conv_id, category, action, outcome, summary, detail_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      ts,
      entry.convId ?? null,
      entry.category,
      entry.action,
      entry.outcome,
      entry.summary,
      entry.detail ? JSON.stringify(entry.detail) : null,
    );
    // Keep audit table bounded to 10,000 rows so long-running deployments stay lean.
    if (Number(res.lastInsertRowid) % 500 === 0) {
      this.db.exec("DELETE FROM audit_log WHERE id NOT IN (SELECT id FROM audit_log ORDER BY id DESC LIMIT 10000)");
    }
    return { ...entry, id: Number(res.lastInsertRowid), ts };
  }

  listAudit({ limit = 120, convId = null, category = null }: { limit?: number; convId?: string | null; category?: string | null } = {}): AuditEntry[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];
    if (convId) { clauses.push("conv_id = ?"); params.push(convId); }
    if (category) { clauses.push("category = ?"); params.push(category); }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    params.push(Math.max(1, Math.min(500, limit)));
    const rows = this.db.prepare(`SELECT * FROM audit_log ${where} ORDER BY ts DESC, id DESC LIMIT ?`).all(...params) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      convId: (r.conv_id as string | null) ?? null,
      category: r.category as AuditEntry["category"],
      action: String(r.action),
      outcome: r.outcome as AuditEntry["outcome"],
      summary: String(r.summary),
      detail: r.detail_json ? (JSON.parse(String(r.detail_json)) as Record<string, unknown>) : null,
    }));
  }

  private rowToConv(r: Record<string, unknown>): ConversationMeta {
    let overrides: Partial<Record<ModuleId, boolean>> = {};
    let goal: GoalConfig | null = null;
    try { overrides = JSON.parse(String(r.overrides_json || "{}")); } catch {}
    try { goal = r.goal_json ? JSON.parse(String(r.goal_json)) : null; } catch {}
    return {
      id: String(r.id),
      title: String(r.title || ""),
      url: String(r.url),
      pinned: r.pinned === 1,
      pinWatch: r.pin_watch === 1,
      paused: r.paused === 1,
      modeOverride: (r.mode_override as ConversationMode | null) ?? null,
      overrides,
      goal,
      firstSeenAt: Number(r.first_seen_at),
      lastSeenAt: Number(r.last_seen_at),
    };
  }

  private rowToTurn(r: Record<string, unknown>): TurnRecord {
    return {
      convId: String(r.conv_id),
      turnKey: String(r.turn_key),
      source: r.source as TurnRecord["source"],
      state: r.state as TurnState,
      textHash: String(r.text_hash),
      attempts: Number(r.attempts),
      reconcileChecks: Number(r.reconcile_checks),
      clickAttempted: r.click_attempted === 1,
      journalJson: (r.journal_json as string | null) ?? null,
      decisionLabel: (r.decision_label as string | null) ?? null,
      lastError: (r.last_error as string | null) ?? null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }
}
