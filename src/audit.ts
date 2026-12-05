/**
 * Audit / activity log for real daily tool usage.
 *
 * One JSONL file per Home: .switchboard/audit.jsonl. Every line is one event. The file is
 * append-only and best effort: a failure to write must never break the operation it describes.
 *
 * Standard fields:
 *   ts       ISO timestamp
 *   action   secret_run | memory_write | memory_search | memory_read | skill_list | skill_get |
 *            secret_list | inbox_submit | inbox_decide
 *   harness  which harness did it (hermes, claude-code, switchboard-ui, ...), when known
 *   target   the note path, secret name, skill name or card id the action touched
 *   outcome  ok | denied | error
 *   summary  a short, human-readable, already-scrubbed one-liner
 *
 * Backwards compatibility: older entries written by secret-run.ts have no `action`/`outcome`/
 * `harness` fields (they used `tool`/`secret`/`exit`/`status`). readAudit() normalises them into
 * the standard shape so a mixed log is still readable. Anything that is not valid JSON is
 * skipped, never thrown on.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export type AuditOutcome = "ok" | "denied" | "error";

export interface AuditEvent {
  ts?: string;
  action: string;
  harness?: string;
  target?: string;
  outcome: AuditOutcome;
  summary?: string;
  /** Extra structured detail (program, host, exit, status, redactions, error, ...). */
  [key: string]: unknown;
}

/** A normalised, read-side view of one audit line. */
export interface AuditEntry {
  ts: string;
  action: string;
  harness?: string;
  target?: string;
  outcome: AuditOutcome;
  summary?: string;
  detail: Record<string, unknown>;
}

export interface AuditFilter {
  action?: string;
  outcome?: string;
  harness?: string;
  /** Case-insensitive substring search over action, harness, target, summary and detail. */
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AuditSummary {
  byAction: Record<string, number>;
  byOutcome: Record<string, number>;
}

export interface AuditResult {
  entries: AuditEntry[];
  total: number;
  summary: AuditSummary;
}

export const AUDIT_ACTIONS = [
  "secret_run",
  "secret_list",
  "memory_write",
  "memory_search",
  "memory_read",
  "skill_list",
  "skill_get",
  "inbox_submit",
  "inbox_decide",
  "session_capture",
  "auto_context",
] as const;

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;
const MAX_SUMMARY = 300;
/** Field names that live at the top level of a normalised entry; everything else is `detail`. */
const CANONICAL = new Set(["ts", "action", "harness", "target", "outcome", "summary"]);

/** Append one event. Best effort; never throws. `ts` defaults to now. */
export function appendAudit(auditPath: string | undefined, event: AuditEvent): void {
  if (!auditPath) return;
  try {
    mkdirSync(dirname(auditPath), { recursive: true });
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
    appendFileSync(auditPath, line + "\n", { mode: 0o600 });
  } catch {
    /* the audit log is never allowed to break the thing it records */
  }
}

function firstString(...vals: unknown[]): string | undefined {
  for (const v of vals) if (typeof v === "string" && v) return v;
  return undefined;
}

/** Legacy secret-run entries carry no `outcome`; infer one from exit/status/ok. */
function deriveOutcome(raw: Record<string, unknown>): AuditOutcome {
  const o = raw.outcome;
  if (o === "ok" || o === "denied" || o === "error") return o;
  if (typeof raw.exit === "number") return raw.exit === 0 ? "ok" : "error";
  if (typeof raw.status === "number") return raw.status >= 200 && raw.status < 300 ? "ok" : "error";
  if (raw.ok === true) return "ok";
  if (raw.ok === false) return "error";
  return "ok";
}

/** Build a summary for a legacy entry that never had one (secret_run command/http). */
function legacySummary(raw: Record<string, unknown>): string | undefined {
  const parts = [raw.kind, raw.program ?? raw.host].filter((x) => typeof x === "string" && x);
  return parts.length ? (parts as string[]).join(" ") : undefined;
}

function normalize(raw: unknown): AuditEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const action = firstString(r.action, r.tool) ?? "unknown";
  const target = firstString(r.target, r.secret, r.name, r.path, r.card);
  const summary = firstString(r.summary) ?? legacySummary(r);
  const detail: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(r)) if (!CANONICAL.has(k)) detail[k] = v;
  const entry: AuditEntry = {
    ts: typeof r.ts === "string" ? r.ts : "",
    action,
    outcome: deriveOutcome(r),
    detail,
  };
  if (typeof r.harness === "string" && r.harness) entry.harness = r.harness;
  if (target) entry.target = target;
  if (summary) entry.summary = summary.slice(0, MAX_SUMMARY);
  return entry;
}

function matches(e: AuditEntry, f: AuditFilter): boolean {
  if (f.action && e.action !== f.action) return false;
  if (f.outcome && e.outcome !== f.outcome) return false;
  if (f.harness && e.harness !== f.harness) return false;
  if (f.q && f.q.trim()) {
    const needle = f.q.trim().toLowerCase();
    const hay = [e.action, e.harness ?? "", e.target ?? "", e.summary ?? "", JSON.stringify(e.detail)].join(" ").toLowerCase();
    if (!hay.includes(needle)) return false;
  }
  return true;
}

function summarize(entries: AuditEntry[]): AuditSummary {
  const byAction: Record<string, number> = {};
  const byOutcome: Record<string, number> = {};
  for (const e of entries) {
    byAction[e.action] = (byAction[e.action] ?? 0) + 1;
    byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;
  }
  return { byAction, byOutcome };
}

function clampInt(v: number | undefined, def: number, min: number, max: number): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.floor(v) : def;
  return Math.min(Math.max(n, min), max);
}

/**
 * Read + normalise + filter the log. Newest first. `total` and `summary` describe the whole
 * filtered set (before pagination); `entries` is the requested page.
 */
export function readAudit(auditPath: string | undefined, filter: AuditFilter = {}): AuditResult {
  const normalized: { e: AuditEntry; i: number }[] = [];
  if (auditPath && existsSync(auditPath)) {
    let text = "";
    try {
      text = readFileSync(auditPath, "utf8");
    } catch {
      text = "";
    }
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue; // malformed line: skip, never throw
      }
      const e = normalize(parsed);
      if (e) normalized.push({ e, i });
    }
  }
  // newest first: by timestamp desc, keeping later file lines first on ties
  normalized.sort((a, b) => (a.e.ts < b.e.ts ? 1 : a.e.ts > b.e.ts ? -1 : b.i - a.i));
  const filtered = normalized.map((x) => x.e).filter((e) => matches(e, filter));
  const summary = summarize(filtered);
  const limit = clampInt(filter.limit, DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = clampInt(filter.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  return { entries: filtered.slice(offset, offset + limit), total: filtered.length, summary };
}
