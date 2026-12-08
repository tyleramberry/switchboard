/**
 * Morning to-do dispatch (spec 005, use case 5).
 *
 * - `todo import` turns a plain list (one task per line, `@codex` style pins, `!p1` priority)
 *   into agent tasks in Today, assignee `auto`.
 * - `todo dispatch` picks a harness per open agent task with fixed keyword rules (no model call),
 *   then runs each as a delegation in a detached background runner so the command returns at once.
 * - Reporting back happens in three places that all call the same idempotent `finalize`: the
 *   runner itself when its delegation ends, `switchboard auto` (autopilot), and `todo list/show`.
 *   Success comments the scrubbed result and completes the task. A failure, timeout or usage limit
 *   retries once on the next eligible harness, then blocks the task and opens an Inbox card whose
 *   decision is applied on the next pass.
 *
 * Attempts live in `todo_dispatches` (todos.db, additive). Every task write goes through
 * TodoStore, which refuses secrets; result text is the delegation's scrubbed output, scrubbed again.
 */
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { accessSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, statSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { homePaths } from "./home.js";
import { ADAPTERS, Delegation, Harness, HARNESSES, isHarness } from "./delegate.js";
import { Switchboard } from "./server.js";
import { SecretStore } from "./secrets/store.js";
import {
  DEFAULT_PROJECT,
  DEFAULT_SECTION,
  Priority,
  Todo,
  TodoError,
  TodoStore,
  TodoUsageError,
  TODO_LIMITS,
} from "./todos.js";

export const AUTO_ASSIGNEE = "auto";
/** `from` on every dispatched delegation and the author of dispatch comments. */
export const DISPATCH_AUTHOR = "switchboard";

export const DISPATCH_LIMITS = {
  importLines: 100,
  maxPerHarness: 2,
  timeoutMs: 15 * 60_000,
  summary: 1_500,
  error: 400,
  /** A runner that has not started its delegation after this long, and is gone, is lost. */
  startGraceMs: 30_000,
  /** A `finishing` claim older than this belonged to a process that died mid-finalize. */
  finishingStaleMs: 120_000,
  /** Outside delegations count against the cap only while plausibly alive (max timeout is 1h). */
  externalWindowMs: 3_600_000,
} as const;

const BIN_ENV: Record<Harness, string> = {
  "claude-code": "SWITCHBOARD_CLAUDE_BIN",
  codex: "SWITCHBOARD_CODEX_BIN",
  hermes: "SWITCHBOARD_HERMES_BIN",
  grokbot: "SWITCHBOARD_GROKBOT_BIN",
};

// ---------------------------------------------------------------------------
// Import parsing
// ---------------------------------------------------------------------------

export interface ImportedLine {
  title: string;
  description: string;
  ownerType: "personal" | "agent";
  assignee: string;
  priority: Priority;
  pin: Harness | null;
}

const PIN_RE = /(^|\s)@(claude-code|claude|codex|hermes|grokbot|me)(?![\w-])/gi;
const PRIO_RE = /(^|\s)!(p[0-3])(?![\w-])/gi;

/** One task per line; bullets, numbers and `[ ]` boxes are stripped, `[x]` lines and headings skipped. */
export function parseTodoList(input: string): ImportedLine[] {
  const out: ImportedLine[] = [];
  for (const raw of String(input ?? "").split(/\r?\n/)) {
    let s = raw.replace(/\0/g, "").trim();
    if (!s || /^#{1,6}(\s|$)/.test(s) || /^(```|---+$)/.test(s)) continue;
    s = s.replace(/^(?:[-*+•]\s+|\d{1,3}[.)]\s+)/, "");
    const box = /^\[( |x|X)\]\s*/.exec(s);
    if (box) {
      if (box[1] !== " ") continue;
      s = s.slice(box[0].length);
    }
    const tags = { pin: null as Harness | null, me: false, priority: "p2" as Priority };
    s = s.replace(PIN_RE, (_m, pre: string, tag: string) => {
      const t = tag.toLowerCase();
      if (t === "me") tags.me = true;
      else tags.pin = (t === "claude" ? "claude-code" : t) as Harness;
      return pre;
    });
    s = s.replace(PRIO_RE, (_m, pre: string, p: string) => {
      tags.priority = p.toLowerCase() as Priority;
      return pre;
    });
    s = s.replace(/\s+/g, " ").trim();
    if (!s) continue;
    const long = s.length > TODO_LIMITS.title;
    out.push({
      title: long ? `${s.slice(0, TODO_LIMITS.title - 3).trimEnd()}...` : s,
      description: long ? s.slice(0, TODO_LIMITS.description) : "",
      ownerType: tags.me ? "personal" : "agent",
      assignee: tags.me ? "tyler" : (tags.pin ?? AUTO_ASSIGNEE),
      priority: tags.priority,
      pin: tags.me ? null : tags.pin,
    });
    if (out.length >= DISPATCH_LIMITS.importLines) break;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Routing: plain keyword rules, no model call
// ---------------------------------------------------------------------------

export const CODE_WORDS = [
  "repo", "repository", "bug", "bugs", "fix", "fixes", "fixing", "test", "tests", "testing", "refactor",
  "build", "builds", "deploy", "deploys", "deployment", "pr", "prs", "pull request", "function", "functions",
  "script", "scripts", "typescript", "javascript", "python", "code", "coding", "commit", "merge", "lint",
  "typecheck", "compile", "endpoint", "api", "cli", "npm", "migration", "schema", "implement", "debug",
  "crash", "stack trace", "branch", "github", "wrangler",
];
export const RESEARCH_WORDS = [
  "research", "browse", "browsing", "web", "website", "search", "look up", "find out", "email", "emails",
  "inbox", "calendar", "schedule", "meeting", "meetings", "file", "files", "folder", "folders", "doc", "docs",
  "document", "documents", "spreadsheet", "spreadsheets", "sheet", "sheets", "slides", "summarize",
  "summarise", "summary", "compare", "read", "news", "long-running", "overnight", "monitor",
];
const SOURCE_FILE_RE = /\b[\w-]+\.(?:ts|tsx|js|mjs|py|go|rs|rb|java|swift)\b/i;

function hits(text: string, words: string[]): string[] {
  const t = text.toLowerCase();
  return words.filter((w) => new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(t));
}

export type WorkKind = "code" | "research" | "general";

export function classifyWork(text: string): { kind: WorkKind; matched: string[] } {
  const code = hits(text, CODE_WORDS);
  const m = SOURCE_FILE_RE.exec(text);
  if (m) code.push(m[0]);
  const research = hits(text, RESEARCH_WORDS);
  if (code.length > research.length) return { kind: "code", matched: code };
  if (research.length > code.length) return { kind: "research", matched: research };
  return { kind: "general", matched: [...code, ...research] };
}

export interface HarnessState {
  available: boolean;
  /** Absolute path of the CLI when found. */
  bin: string | null;
  /** Why it is unavailable. */
  why: string;
}

export interface RouteResult {
  harness: Harness | null;
  reason: string;
  pinned: boolean;
  kind: WorkKind | "pinned";
}

/** Ordered preference for a kind of work; code alternates by current load (codex wins ties). */
export function preferenceFor(kind: WorkKind, load: Record<Harness, number>): Harness[] {
  if (kind === "code") return (["codex", "claude-code"] as Harness[]).sort((a, b) => load[a] - load[b]);
  if (kind === "research") return ["hermes", "claude-code"];
  return ["claude-code", "hermes", "codex"];
}

export function routeTodo(
  todo: Pick<Todo, "title" | "description" | "assignee">,
  avail: Record<Harness, HarnessState>,
  load: Record<Harness, number>,
): RouteResult {
  if (isHarness(todo.assignee)) {
    const h = todo.assignee;
    return avail[h].available
      ? { harness: h, reason: `pinned @${h}`, pinned: true, kind: "pinned" }
      : { harness: null, reason: `pinned @${h}, but ${avail[h].why}`, pinned: true, kind: "pinned" };
  }
  const c = classifyWork(`${todo.title}\n${todo.description}`);
  const words = c.matched.slice(0, 4).join(", ");
  const why =
    c.kind === "code" ? `code work (matched: ${words})`
    : c.kind === "research" ? `research/files/long task (matched: ${words})`
    : c.matched.length ? `mixed signals (matched: ${words}), general default`
    : "general task (no code or research keywords)";
  const prefs = preferenceFor(c.kind, load);
  const skipped: string[] = [];
  for (const h of prefs) {
    if (!avail[h].available) {
      skipped.push(`${h} skipped: ${avail[h].why}`);
      continue;
    }
    const loadNote = c.kind === "code" ? `; ${prefs.map((p) => `${p} ${load[p]} busy`).join(", ")}` : "";
    return { harness: h, reason: `${why} -> ${h}${loadNote}${skipped.length ? `; ${skipped.join("; ")}` : ""}`, pinned: false, kind: c.kind };
  }
  return { harness: null, reason: `${why}; no eligible harness (${skipped.join("; ")})`, pinned: false, kind: c.kind };
}

// ---------------------------------------------------------------------------
// Harness CLI resolution
// ---------------------------------------------------------------------------

function isExecutable(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Where CLIs live when the caller's PATH is launchd's minimal one. */
function fallbackDirs(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME || homedir();
  const dirs = [join(home, ".local", "bin"), join(home, ".npm-global", "bin"), join(home, ".bun", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const nvm = join(home, ".nvm", "versions", "node");
  try {
    for (const v of readdirSync(nvm).sort().reverse()) dirs.push(join(nvm, v, "bin"));
  } catch {
    /* no nvm */
  }
  return dirs;
}

/** The harness CLI (honouring SWITCHBOARD_<X>_BIN, then PATH, then common install dirs), or null. */
export function resolveHarnessBin(h: Harness, env: NodeJS.ProcessEnv = process.env): string | null {
  const name = ADAPTERS[h].bin(env);
  if (name.includes("/")) return isAbsolute(name) && isExecutable(name) ? name : null;
  for (const d of [...String(env.PATH ?? "").split(delimiter), ...fallbackDirs(env)]) {
    if (d && isAbsolute(d) && isExecutable(join(d, name))) return join(d, name);
  }
  return null;
}

export function harnessAvailability(env: NodeJS.ProcessEnv = process.env): Record<Harness, HarnessState> {
  const out = {} as Record<Harness, HarnessState>;
  for (const h of HARNESSES) {
    const bin = resolveHarnessBin(h, env);
    const a = ADAPTERS[h];
    if (!bin) out[h] = { available: false, bin: null, why: `${h} CLI not found (${a.installHint})` };
    else if (a.kind === "chat" && !String(env[a.targetEnv] ?? "").trim()) out[h] = { available: false, bin, why: `no ${h} bot set (${a.targetEnv})` };
    else out[h] = { available: true, bin, why: "" };
  }
  return out;
}

/**
 * Working directory rule: a task whose project names a git repo at `<root>/<project>` (exact or
 * lowercase) runs there. Roots are SWITCHBOARD_PROJECT_DIRS (colon-separated) or ~, ~/code,
 * ~/projects, ~/src, ~/Developer. Anything else runs in Home.
 */
export function projectWorkdir(project: string, env: NodeJS.ProcessEnv = process.env): string {
  if (!project || project === DEFAULT_PROJECT) return "";
  const home = env.HOME || homedir();
  const roots = env.SWITCHBOARD_PROJECT_DIRS
    ? env.SWITCHBOARD_PROJECT_DIRS.split(delimiter).filter((d) => d && isAbsolute(d))
    : [home, join(home, "code"), join(home, "projects"), join(home, "src"), join(home, "Developer")];
  for (const r of roots) {
    for (const n of new Set([project, project.toLowerCase()])) {
      const p = join(r, n);
      if (existsSync(join(p, ".git")) && statSync(p).isDirectory()) return p;
    }
  }
  return "";
}

export function dispatchPrompt(todo: Todo, harness: Harness): string {
  const task = [`Task: ${todo.title}`];
  if (todo.project !== DEFAULT_PROJECT) task.push(`Project: ${todo.project}`);
  if (todo.description) task.push(`Notes:\n${todo.description}`);
  return [
    `Switchboard dispatched this to-do from Tyler's list to you (${harness}). Do the task now, without asking follow-up questions.`,
    "When you are done, reply with a short plain-language report: the first line is the outcome in one sentence,",
    "then up to 5 bullets on what you did and anything Tyler still has to do.",
    'If you cannot finish it (missing access, or a decision only Tyler can make), start the first line with "BLOCKED:" and say what you need.',
    "",
    ...task,
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Attempt store (todos.db, table todo_dispatches)
// ---------------------------------------------------------------------------

export type DispatchStatus = "queued" | "running" | "finishing" | "done" | "failed";
export type DispatchOutcome = "" | "completed" | "failed" | "timed_out" | "usage_limit" | "needs_tyler" | "runner_lost" | "refused";

export interface DispatchRow {
  id: string;
  todoId: string;
  attempt: number;
  harness: Harness;
  reason: string;
  pinned: boolean;
  status: DispatchStatus;
  delegationId: string | null;
  runnerPid: number | null;
  workdir: string;
  timeoutMs: number;
  outcome: DispatchOutcome;
  summary: string;
  error: string;
  cardId: string | null;
  cardApplied: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  updatedAt: string;
}

const SCHEMA = `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS todo_dispatches (
    id TEXT PRIMARY KEY,
    todo_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    harness TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    delegation_id TEXT,
    runner_pid INTEGER,
    workdir TEXT NOT NULL DEFAULT '',
    timeout_ms INTEGER NOT NULL,
    outcome TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    card_id TEXT,
    card_applied INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_todo_dispatches_todo ON todo_dispatches(todo_id, attempt);
  CREATE INDEX IF NOT EXISTS idx_todo_dispatches_status ON todo_dispatches(status, harness, created_at);
`;

function rowToDispatch(r: any): DispatchRow {
  return {
    id: r.id,
    todoId: r.todo_id,
    attempt: Number(r.attempt),
    harness: r.harness,
    reason: r.reason,
    pinned: !!r.pinned,
    status: r.status,
    delegationId: r.delegation_id ?? null,
    runnerPid: r.runner_pid === null || r.runner_pid === undefined ? null : Number(r.runner_pid),
    workdir: r.workdir,
    timeoutMs: Number(r.timeout_ms),
    outcome: r.outcome,
    summary: r.summary,
    error: r.error,
    cardId: r.card_id ?? null,
    cardApplied: !!r.card_applied,
    createdAt: r.created_at,
    startedAt: r.started_at ?? null,
    finishedAt: r.finished_at ?? null,
    updatedAt: r.updated_at,
  };
}

const DX_RE = /^dx_[0-9a-f]{12}$/;

export class DispatchStore {
  private db: DatabaseSync;

  constructor(readonly root: string, private readonly now: () => Date = () => new Date()) {
    const p = homePaths(root);
    mkdirSync(p.state, { recursive: true });
    this.db = new DatabaseSync(p.todosDb);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  private iso(): string {
    return this.now().toISOString();
  }

  create(input: { todoId: string; attempt: number; harness: Harness; reason: string; pinned: boolean; workdir: string; timeoutMs: number }): DispatchRow {
    const id = `dx_${randomBytes(6).toString("hex")}`;
    const ts = this.iso();
    this.db
      .prepare(
        `INSERT INTO todo_dispatches(id,todo_id,attempt,harness,reason,pinned,status,workdir,timeout_ms,created_at,updated_at)
         VALUES (?,?,?,?,?,?,'queued',?,?,?,?)`,
      )
      .run(id, input.todoId, input.attempt, input.harness, input.reason.slice(0, 500), input.pinned ? 1 : 0, input.workdir, input.timeoutMs, ts, ts);
    return this.get(id);
  }

  get(id: string): DispatchRow {
    if (typeof id !== "string" || !DX_RE.test(id)) throw new TodoError("invalid dispatch id");
    const r = this.db.prepare("SELECT * FROM todo_dispatches WHERE id = ?").get(id);
    if (!r) throw new TodoError(`dispatch ${id} not found`, "not_found");
    return rowToDispatch(r);
  }

  forTodo(todoId: string): DispatchRow[] {
    return this.db.prepare("SELECT * FROM todo_dispatches WHERE todo_id = ? ORDER BY attempt ASC, created_at ASC").all(todoId).map(rowToDispatch);
  }

  byStatus(...statuses: DispatchStatus[]): DispatchRow[] {
    const qs = statuses.map(() => "?").join(",");
    return this.db.prepare(`SELECT * FROM todo_dispatches WHERE status IN (${qs}) ORDER BY created_at ASC, rowid ASC`).all(...statuses).map(rowToDispatch);
  }

  openCards(): DispatchRow[] {
    return this.db.prepare("SELECT * FROM todo_dispatches WHERE card_id IS NOT NULL AND card_applied = 0 ORDER BY created_at ASC").all().map(rowToDispatch);
  }

  active(todoId: string): DispatchRow | null {
    const r = this.db.prepare("SELECT * FROM todo_dispatches WHERE todo_id = ? AND status IN ('queued','running','finishing') LIMIT 1").get(todoId);
    return r ? rowToDispatch(r) : null;
  }

  /** Atomic status transition; false when another process got there first. */
  claim(id: string, from: DispatchStatus, to: DispatchStatus): boolean {
    const ts = this.iso();
    const started = to === "running" && from === "queued" ? ", started_at = ?" : "";
    const args: (string | number)[] = [to, ts, ...(started ? [ts] : []), id, from];
    const r = this.db.prepare(`UPDATE todo_dispatches SET status = ?, updated_at = ?${started} WHERE id = ? AND status = ?`).run(...args);
    return Number(r.changes) === 1;
  }

  setDelegation(id: string, delegationId: string): void {
    this.db.prepare("UPDATE todo_dispatches SET delegation_id = ?, updated_at = ? WHERE id = ?").run(delegationId, this.iso(), id);
  }

  setPid(id: string, pid: number): void {
    this.db.prepare("UPDATE todo_dispatches SET runner_pid = ?, updated_at = ? WHERE id = ?").run(pid, this.iso(), id);
  }

  finish(id: string, out: { status: "done" | "failed"; outcome: DispatchOutcome; summary?: string; error?: string }): DispatchRow {
    const ts = this.iso();
    this.db
      .prepare("UPDATE todo_dispatches SET status = ?, outcome = ?, summary = ?, error = ?, finished_at = ?, updated_at = ? WHERE id = ?")
      .run(out.status, out.outcome, out.summary ?? "", out.error ?? "", ts, ts, id);
    return this.get(id);
  }

  setCard(id: string, cardId: string): void {
    this.db.prepare("UPDATE todo_dispatches SET card_id = ?, updated_at = ? WHERE id = ?").run(cardId, this.iso(), id);
  }

  markCardApplied(id: string): boolean {
    const r = this.db.prepare("UPDATE todo_dispatches SET card_applied = 1, updated_at = ? WHERE id = ? AND card_applied = 0").run(this.iso(), id);
    return Number(r.changes) === 1;
  }
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

const USAGE_LIMIT_RE = /usage limit|rate[- ]limit|quota|limit reached|reached your [\w\s-]*limit|hit your [\w\s-]*limit|too many requests|\b429\b|credit balance|out of credits/i;

const OUTCOME_LABEL: Record<DispatchOutcome, string> = {
  "": "pending",
  completed: "done",
  failed: "failed",
  timed_out: "timed out",
  usage_limit: "hit a usage limit",
  needs_tyler: "needs Tyler",
  runner_lost: "runner exited",
  refused: "refused",
};

function clip(s: string, max: number): string {
  const t = s.trim();
  return t.length > max ? `${t.slice(0, max - 3).trimEnd()}...` : t;
}

function pidAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function cliPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "cli.js");
}

export interface DispatcherOptions {
  root: string;
  store?: SecretStore;
  env?: NodeJS.ProcessEnv;
  /** `detached` (default) runs each delegation in its own background process; `inline` awaits in-process (tests). */
  launch?: "detached" | "inline";
  maxPerHarness?: number;
}

export interface PlanItem {
  todoId: string;
  title: string;
  harness: Harness | null;
  action: "start" | "queue" | "skip";
  reason: string;
  workdir: string;
  dispatchId?: string;
}

export interface DispatchReport {
  dryRun: boolean;
  section: string | null;
  items: PlanItem[];
  started: number;
  queued: number;
  skipped: number;
  maxPerHarness: number;
}

export interface ReconcileReport {
  finished: number;
  lost: number;
  decisions: number;
  started: number;
}

export class Dispatcher {
  readonly sb: Switchboard;
  readonly todos: TodoStore;
  readonly rows: DispatchStore;
  readonly env: NodeJS.ProcessEnv;
  readonly cap: number;
  private readonly launch: "detached" | "inline";
  private inflight: Promise<void>[] = [];

  constructor(readonly opts: DispatcherOptions) {
    this.env = opts.env ?? process.env;
    this.sb = new Switchboard({ root: opts.root, store: opts.store });
    this.todos = new TodoStore(opts.root, { leakCheck: (t) => this.sb.memoryLeakReason(t) });
    this.rows = new DispatchStore(opts.root);
    this.launch = opts.launch ?? "detached";
    const envCap = Number(this.env.SWITCHBOARD_DISPATCH_MAX);
    const cap = opts.maxPerHarness ?? (Number.isInteger(envCap) && envCap > 0 ? envCap : DISPATCH_LIMITS.maxPerHarness);
    this.cap = Math.min(Math.max(1, Math.trunc(cap)), 10);
  }

  /** Wait for inline runs, including fallbacks they queue. */
  async settle(): Promise<void> {
    while (this.inflight.length) {
      const batch = this.inflight;
      this.inflight = [];
      await Promise.all(batch);
    }
  }

  close(): void {
    this.rows.close();
    this.todos.close();
    this.sb.close();
  }

  async import(text: string, opts: { section?: string; project?: string; by?: string } = {}): Promise<Todo[]> {
    const lines = parseTodoList(text);
    const created: Todo[] = [];
    for (const l of lines) {
      created.push(
        await this.todos.create({
          title: l.title,
          description: l.description,
          ownerType: l.ownerType,
          assignee: l.assignee,
          priority: l.priority,
          section: opts.section ?? DEFAULT_SECTION,
          project: opts.project,
          createdBy: opts.by ?? "tyler",
        }),
      );
    }
    return created;
  }

  /** Busy slots per harness: our running attempts plus recent outside delegations still running. */
  busy(): Record<Harness, number> {
    const out = Object.fromEntries(HARNESSES.map((h) => [h, 0])) as Record<Harness, number>;
    const ours = this.rows.byStatus("running", "finishing");
    const ourIds = new Set(ours.map((r) => r.delegationId).filter(Boolean));
    for (const r of ours) out[r.harness]++;
    const since = Date.now() - DISPATCH_LIMITS.externalWindowMs;
    for (const d of this.sb.delegations.list({ status: "running", limit: 200 })) {
      if (!isHarness(d.toHarness) || ourIds.has(d.id)) continue;
      if (Date.parse(d.startedAt ?? d.createdAt) >= since) out[d.toHarness]++;
    }
    return out;
  }

  private queuedCounts(): Record<Harness, number> {
    const out = Object.fromEntries(HARNESSES.map((h) => [h, 0])) as Record<Harness, number>;
    for (const r of this.rows.byStatus("queued")) out[r.harness]++;
    return out;
  }

  candidates(opts: { section?: string | null; limit?: number } = {}): Todo[] {
    const section = opts.section === null ? undefined : (opts.section ?? DEFAULT_SECTION);
    const limit = Math.min(Math.max(1, Math.trunc(opts.limit ?? TODO_LIMITS.maxList)), TODO_LIMITS.maxList);
    return this.todos
      .list({ owner: "agent", status: "todo", section, limit: TODO_LIMITS.maxList })
      .todos.filter((t) => (t.assignee === AUTO_ASSIGNEE || isHarness(t.assignee)) && !this.rows.active(t.id))
      .sort((a, b) => a.priority.localeCompare(b.priority) || a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
  }

  async dispatch(opts: { dryRun?: boolean; section?: string | null; limit?: number; timeoutMs?: number } = {}): Promise<DispatchReport> {
    const dryRun = !!opts.dryRun;
    if (!dryRun) await this.reconcile();
    const timeoutMs = opts.timeoutMs ?? DISPATCH_LIMITS.timeoutMs;
    const avail = harnessAvailability(this.env);
    const busy = this.busy();
    const queued = this.queuedCounts();
    const report: DispatchReport = {
      dryRun,
      section: opts.section === null ? null : (opts.section ?? DEFAULT_SECTION),
      items: [],
      started: 0,
      queued: 0,
      skipped: 0,
      maxPerHarness: this.cap,
    };
    const toStart: string[] = [];
    for (const t of this.candidates(opts)) {
      const load = Object.fromEntries(HARNESSES.map((h) => [h, busy[h] + queued[h]])) as Record<Harness, number>;
      const r = routeTodo(t, avail, load);
      const workdir = projectWorkdir(t.project, this.env);
      if (!r.harness) {
        report.items.push({ todoId: t.id, title: t.title, harness: null, action: "skip", reason: r.reason, workdir });
        report.skipped++;
        continue;
      }
      const action = busy[r.harness] < this.cap && !queued[r.harness] ? "start" : "queue";
      if (action === "start") busy[r.harness]++;
      else queued[r.harness]++;
      const item: PlanItem = { todoId: t.id, title: t.title, harness: r.harness, action, reason: r.reason, workdir };
      report.items.push(item);
      if (action === "start") report.started++;
      else report.queued++;
      if (dryRun) continue;
      const row = this.rows.create({ todoId: t.id, attempt: 1, harness: r.harness, reason: r.reason, pinned: r.pinned, workdir, timeoutMs });
      item.dispatchId = row.id;
      await this.todos.update(t.id, { status: "in_progress", assignee: r.harness });
      await this.note(
        t.id,
        `Dispatched to ${r.harness}: ${r.reason}.` +
          (action === "start" ? " Running in the background." : ` Queued: ${r.harness} already has ${this.cap} running.`) +
          (workdir ? ` Working directory: ${workdir}.` : ""),
      );
      if (action === "start") toStart.push(row.id);
    }
    for (const id of toStart) await this.start(id);
    return report;
  }

  /** Claim a queued attempt and launch its runner. */
  async start(rowId: string): Promise<boolean> {
    if (!this.rows.claim(rowId, "queued", "running")) return false;
    if (this.launch === "inline") {
      this.rows.setPid(rowId, process.pid);
      this.inflight.push(this.runRow(rowId).catch(() => undefined));
      return true;
    }
    const row = this.rows.get(rowId);
    try {
      const pid = this.spawnRunner(row);
      this.rows.setPid(rowId, pid);
    } catch (e) {
      await this.finalize(rowId, null, { outcome: "failed", error: `could not start the background runner: ${(e as Error).message}` });
    }
    return true;
  }

  private spawnRunner(row: DispatchRow): number {
    const state = homePaths(this.opts.root).state;
    mkdirSync(state, { recursive: true });
    const env: NodeJS.ProcessEnv = { ...this.env, SWITCHBOARD_HOME: this.opts.root, SWITCHBOARD_DISPATCH_MAX: String(this.cap) };
    const pathDirs = String(env.PATH ?? "").split(delimiter).filter(Boolean);
    const add = (d: string) => {
      if (!pathDirs.includes(d)) pathDirs.push(d);
    };
    add(dirname(process.execPath));
    for (const h of HARNESSES) {
      const bin = resolveHarnessBin(h, this.env);
      if (!bin) continue;
      env[BIN_ENV[h]] = bin;
      add(dirname(bin));
    }
    env.PATH = pathDirs.join(delimiter);
    const log = openSync(join(state, "dispatch.log"), "a", 0o600);
    try {
      const child = spawn(process.execPath, [cliPath(), "todo", "_run-dispatch", row.id], {
        detached: true,
        shell: false,
        stdio: ["ignore", log, log],
        env,
        cwd: this.opts.root,
      });
      child.unref();
      if (!child.pid) throw new Error("no pid");
      return child.pid;
    } finally {
      closeSync(log);
    }
  }

  /** The runner body: one delegation for one attempt, then report back and drain the queue. */
  async runRow(rowId: string): Promise<void> {
    const row = this.rows.get(rowId);
    if (row.status !== "running") return;
    this.rows.setPid(rowId, process.pid);
    let todo: Todo;
    try {
      todo = this.todos.get(row.todoId);
    } catch {
      if (this.rows.claim(rowId, "running", "finishing")) this.rows.finish(rowId, { status: "failed", outcome: "failed", error: "task was deleted" });
      return;
    }
    let record: Delegation | null = null;
    let refused = "";
    try {
      const r = await this.sb.delegateSend(
        {
          to: row.harness,
          from: DISPATCH_AUTHOR,
          task: dispatchPrompt(todo, row.harness),
          contextQuery: todo.title.slice(0, 200),
          workdir: row.workdir || undefined,
          timeoutMs: row.timeoutMs,
        },
        { onStart: (d) => this.rows.setDelegation(rowId, d.id) },
      );
      record = r.record;
    } catch (e) {
      refused = (e as Error).message;
    }
    await this.finalize(rowId, record, refused ? { outcome: "refused", error: refused } : undefined);
    await this.pump();
  }

  /**
   * Report one finished attempt back to its task. Idempotent across processes: only the caller
   * that wins the running -> finishing claim writes anything.
   */
  async finalize(rowId: string, record: Delegation | null, forced?: { outcome: DispatchOutcome; error: string }): Promise<boolean> {
    if (!this.rows.claim(rowId, "running", "finishing")) return false;
    const row = this.rows.get(rowId);
    const sc = await this.sb.scrubber();
    const result = sc.scrub(record?.result ?? "").text.trim();
    let error = clip(sc.scrub(forced?.error ?? record?.error ?? "").text, DISPATCH_LIMITS.error);
    let outcome: DispatchOutcome;
    if (forced) outcome = forced.outcome;
    else if (!record) outcome = "failed";
    else if (record.status === "completed") {
      if (result.length < 600 && USAGE_LIMIT_RE.test(result)) {
        outcome = "usage_limit";
        error = error || clip(result, DISPATCH_LIMITS.error);
      } else outcome = /^\s*BLOCKED:/i.test(result) ? "needs_tyler" : "completed";
    } else if (record.status === "timed_out") outcome = "timed_out";
    else outcome = USAGE_LIMIT_RE.test(`${record.error}\n${record.result.slice(0, 2_000)}`) ? "usage_limit" : "failed";
    const summary = clip(result, DISPATCH_LIMITS.summary);
    const dl = record ? ` (${record.id})` : "";

    let todo: Todo;
    try {
      todo = this.todos.get(row.todoId);
    } catch {
      this.rows.finish(rowId, { status: outcome === "completed" ? "done" : "failed", outcome, summary, error: error || "task was deleted" });
      return true;
    }

    if (outcome === "completed") {
      this.rows.finish(rowId, { status: "done", outcome, summary, error });
      await this.note(todo.id, `${row.harness} finished${dl}.\n\n${summary || "(no output)"}`, `${row.harness} finished${dl}. Its reply could not be stored here; read it with \`switchboard delegate result ${record?.id ?? ""}\`.`);
      if (this.todos.get(todo.id).status !== "done") await this.todos.complete(todo.id);
      return true;
    }

    this.rows.finish(rowId, { status: "failed", outcome, summary, error });
    const what = `${row.harness} ${OUTCOME_LABEL[outcome]}${dl}${error ? `: ${error.replace(/[.\s]+$/, "")}` : ""}`;
    if (todo.status === "done") {
      await this.note(todo.id, `${what}. The task was already closed, so nothing else was done.`);
      return true;
    }
    const retryable = outcome === "failed" || outcome === "timed_out" || outcome === "usage_limit" || outcome === "runner_lost";
    const next = retryable ? this.nextHarness(row, todo) : null;
    if (next) {
      const reason = `fallback after ${row.harness} ${OUTCOME_LABEL[outcome]}`;
      this.rows.create({ todoId: todo.id, attempt: row.attempt + 1, harness: next, reason, pinned: false, workdir: row.workdir, timeoutMs: row.timeoutMs });
      await this.todos.update(todo.id, { status: "in_progress", assignee: next });
      await this.note(todo.id, `${what}. Retrying once on ${next}.`);
      return true;
    }
    await this.todos.update(todo.id, { status: "blocked" });
    const card = await this.openCard(todo, row, outcome, error, summary).catch((e: Error) => e);
    if (card instanceof Error) {
      await this.note(todo.id, `${what}. Blocked; the Inbox card could not be opened (${clip(card.message, 200)}).`);
    } else {
      this.rows.setCard(rowId, card.id);
      await this.note(todo.id, `${what}.${outcome === "needs_tyler" && summary ? `\n\n${summary}\n\n` : " "}Blocked: decide in the Inbox (card ${card.id}).`);
    }
    return true;
  }

  /** The one automatic retry: the next harness in the task's preference list, never for pins. */
  private nextHarness(row: DispatchRow, todo: Todo): Harness | null {
    if (row.pinned || row.attempt >= 2) return null;
    const tried = new Set(this.rows.forTodo(todo.id).map((r) => r.harness));
    const avail = harnessAvailability(this.env);
    const kind = classifyWork(`${todo.title}\n${todo.description}`).kind;
    const load = this.busy();
    return preferenceFor(kind, load).find((h) => !tried.has(h) && avail[h].available) ?? null;
  }

  private async openCard(todo: Todo, row: DispatchRow, outcome: DispatchOutcome, error: string, summary: string) {
    const avail = harnessAvailability(this.env);
    const kind = classifyWork(`${todo.title}\n${todo.description}`).kind;
    const tried = new Set(this.rows.forTodo(todo.id).map((r) => r.harness));
    const order = [...preferenceFor(kind, this.busy()), ...HARNESSES].filter((h, i, all) => all.indexOf(h) === i && h !== row.harness && avail[h].available);
    const others = [...order.filter((h) => !tried.has(h)), ...order.filter((h) => tried.has(h))].slice(0, 2);
    const retry = others.length ? others : [row.harness];
    const attempts = this.rows
      .forTodo(todo.id)
      .filter((r) => r.status === "failed")
      .map((r) => `${r.harness} ${OUTCOME_LABEL[r.outcome]}${r.error ? `: ${clip(r.error, 160)}` : ""}`);
    const detail = outcome === "needs_tyler" && summary ? `${row.harness} says: ${clip(summary, 300)}` : attempts.join(". ") || `${row.harness} ${OUTCOME_LABEL[outcome]}${error ? `: ${error}` : ""}`;
    return this.sb.inboxSubmit({
      title: clip(`Blocked to-do: ${todo.title}`, 100),
      summary: clip(`${detail}. Task ${todo.id}${todo.project !== DEFAULT_PROJECT ? ` (${todo.project})` : ""}.`, 600),
      options: [...retry.map((h) => `Retry on ${h}`), "I'll do it", "Drop it"],
      harness: DISPATCH_AUTHOR,
      agent: row.harness,
      project: todo.project,
      priority: todo.priority,
      blockingCount: 1,
    });
  }

  /** Comment as Switchboard; if the text is refused (credential pattern), store the fallback instead. */
  private async note(todoId: string, body: string, fallback?: string): Promise<void> {
    try {
      await this.todos.comment(todoId, { author: DISPATCH_AUTHOR, body: clip(body, TODO_LIMITS.body) });
    } catch (e) {
      if (!(e instanceof TodoError)) throw e;
      await this.todos.comment(todoId, {
        author: DISPATCH_AUTHOR,
        body: fallback ?? "A dispatch update was withheld because it matched a credential pattern; see `switchboard delegate list`.",
      });
    }
  }

  /** Apply resolved Inbox cards for blocked tasks. */
  private async applyDecisions(): Promise<number> {
    let n = 0;
    for (const row of this.rows.openCards()) {
      let card;
      try {
        card = this.sb.inbox.get(row.cardId!);
      } catch {
        this.rows.markCardApplied(row.id);
        continue;
      }
      if (card.status !== "resolved") continue;
      if (!this.rows.markCardApplied(row.id)) continue;
      n++;
      let todo: Todo;
      try {
        todo = this.todos.get(row.todoId);
      } catch {
        continue;
      }
      const label = String(card.decisionLabel ?? card.decision ?? "").trim();
      const fb = card.feedback ? ` Feedback: ${card.feedback}` : "";
      const retry = /^Retry on ([a-z-]+)$/.exec(label);
      if (retry && isHarness(retry[1])) {
        const h = retry[1];
        this.rows.create({ todoId: todo.id, attempt: row.attempt + 1, harness: h, reason: "Tyler chose a retry in the Inbox", pinned: true, workdir: row.workdir, timeoutMs: row.timeoutMs });
        await this.todos.update(todo.id, { status: "in_progress", assignee: h });
        await this.note(todo.id, `Tyler chose "Retry on ${h}" in the Inbox. Queued.${fb}`);
      } else if (label === "I'll do it") {
        await this.todos.update(todo.id, { ownerType: "personal", assignee: "tyler", status: "todo" });
        await this.note(todo.id, `Tyler took this task back (Inbox).${fb}`);
      } else if (label === "Drop it") {
        await this.note(todo.id, `Dropped from the Inbox.${fb}`);
        if (this.todos.get(todo.id).status !== "done") await this.todos.complete(todo.id);
      } else {
        await this.note(todo.id, `Tyler replied in the Inbox: ${label}${fb}`);
      }
    }
    return n;
  }

  /** Start queued attempts while their harness has a free slot. */
  async pump(): Promise<number> {
    const busy = this.busy();
    let n = 0;
    for (const row of this.rows.byStatus("queued")) {
      if (busy[row.harness] >= this.cap) continue;
      if (await this.start(row.id)) {
        busy[row.harness]++;
        n++;
      }
    }
    return n;
  }

  /** Finish what has finished, recover lost runners, apply Inbox decisions, drain the queue. */
  async reconcile(): Promise<ReconcileReport> {
    const rep: ReconcileReport = { finished: 0, lost: 0, decisions: 0, started: 0 };
    const now = Date.now();
    for (const row of this.rows.byStatus("finishing")) {
      if (now - Date.parse(row.updatedAt) > DISPATCH_LIMITS.finishingStaleMs) this.rows.claim(row.id, "finishing", "running");
    }
    for (const row of this.rows.byStatus("running")) {
      const alive = pidAlive(row.runnerPid);
      if (!row.delegationId) {
        if (!alive && now - Date.parse(row.startedAt ?? row.createdAt) > DISPATCH_LIMITS.startGraceMs) {
          if (await this.finalize(row.id, null, { outcome: "runner_lost", error: "the background runner exited before the harness started" })) rep.lost++;
        }
        continue;
      }
      let d: Delegation;
      try {
        d = this.sb.delegations.get(row.delegationId);
      } catch {
        if (await this.finalize(row.id, null, { outcome: "runner_lost", error: "its delegation record is missing" })) rep.lost++;
        continue;
      }
      if (d.status !== "running" && d.status !== "queued") {
        if (await this.finalize(row.id, d)) rep.finished++;
      } else if (!alive) {
        const lost = this.sb.delegations.finish(d.id, { status: "failed", result: d.result, error: "the dispatch runner exited before the harness finished" });
        if (await this.finalize(row.id, lost, { outcome: "runner_lost", error: lost.error })) rep.lost++;
      }
    }
    rep.decisions = await this.applyDecisions();
    rep.started = await this.pump();
    return rep;
  }
}

/** One reconcile pass for autopilot and `todo list/show`; never throws. */
export async function reconcileQuietly(root: string, opts: { store?: SecretStore; env?: NodeJS.ProcessEnv } = {}): Promise<ReconcileReport | null> {
  if (!existsSync(homePaths(root).todosDb)) return null;
  let d: Dispatcher | null = null;
  try {
    d = new Dispatcher({ root, ...opts });
    if (!d.rows.byStatus("queued", "running", "finishing").length && !d.rows.openCards().length) return null;
    return await d.reconcile();
  } catch {
    return null;
  } finally {
    d?.close();
  }
}

// ---------------------------------------------------------------------------
// Read side for `todo list` / `todo show`
// ---------------------------------------------------------------------------

export function dispatchesFor(root: string, ids: string[]): Record<string, DispatchRow[]> {
  const out: Record<string, DispatchRow[]> = {};
  if (!ids.length || !existsSync(homePaths(root).todosDb)) return out;
  const s = new DispatchStore(root);
  try {
    for (const id of ids) {
      const rows = s.forTodo(id);
      if (rows.length) out[id] = rows;
    }
  } finally {
    s.close();
  }
  return out;
}

/** Short `[codex: done]` style tag for a list line. */
export function dispatchTag(rows: DispatchRow[] | undefined): string {
  if (!rows?.length) return "";
  const r = rows[rows.length - 1];
  const state = r.status === "done" ? "done" : r.status === "failed" ? OUTCOME_LABEL[r.outcome] : r.status === "finishing" ? "running" : r.status;
  return `  [${r.harness}: ${state}${r.cardId && !r.cardApplied ? `, Inbox ${r.cardId}` : ""}]`;
}

export function dispatchDetail(rows: DispatchRow[] | undefined): string {
  if (!rows?.length) return "";
  const lines = ["", "dispatch:"];
  for (const r of rows) {
    const state = r.status === "done" || r.status === "failed" ? OUTCOME_LABEL[r.outcome] : r.status;
    lines.push(`  attempt ${r.attempt}  ${r.harness}  ${state}${r.delegationId ? `  ${r.delegationId}` : ""}${r.cardId ? `  card ${r.cardId}` : ""}`);
    lines.push(`    why: ${r.reason}`);
    if (r.error) lines.push(`    error: ${r.error}`);
  }
  const last = rows[rows.length - 1];
  if (last.summary) lines.push("", "result:", ...last.summary.split("\n").map((l) => `  ${l}`));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// CLI: `switchboard todo import | dispatch | _run-dispatch`
// ---------------------------------------------------------------------------

export const DISPATCH_USAGE = `switchboard todo import [--file F] [--section Today] [--project P] [--dispatch] [--json]
      one task per line from stdin or --file; strips "- ", "* ", "[ ]", "1."; skips "[x]" and headings
      @codex @claude @hermes @grokbot pin a harness, @me keeps it personal, !p0..!p3 sets priority
switchboard todo dispatch [--dry-run] [--section S|all] [--limit N] [--timeout S] [--max N] [--json]
      route open agent tasks (assignee auto or a harness, not started) and run them in the background
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new TodoUsageError(`${name} needs a value`);
  args.splice(i, 2);
  return v;
}

function bool(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
}

function intFlag(args: string[], name: string, min: number, max: number): number | undefined {
  const v = flag(args, name);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new TodoUsageError(`${name} must be an integer ${min}-${max}`);
  return n;
}

function reportLines(r: DispatchReport): string {
  const lines = r.items.map((i) => {
    const head = i.harness ? `${i.action === "queue" ? "queued " : "-> "}${i.harness}` : "skipped";
    return `${i.todoId}  ${head.padEnd(18)}  ${i.title}\n    ${i.reason}${i.workdir ? `\n    workdir: ${i.workdir}` : ""}`;
  });
  if (!lines.length) lines.push(`no open agent tasks to dispatch${r.section ? ` in ${r.section}` : ""}`);
  lines.push(
    `${r.dryRun ? "dry run (nothing changed): would start" : "started"} ${r.started}, ${r.dryRun ? "would queue" : "queued"} ${r.queued}, skipped ${r.skipped}` +
      ` (max ${r.maxPerHarness} running per harness)`,
  );
  if (!r.dryRun && r.started + r.queued) lines.push("check back with: switchboard todo list --section Today");
  return lines.join("\n");
}

export async function dispatchCli(root: string, sub: string, args: string[], json: boolean): Promise<number> {
  const out = (data: unknown, human: string) => console.log(json ? JSON.stringify(data, null, 2) : human);
  try {
    if (sub === "_run-dispatch") {
      const id = args.shift() ?? "";
      const d = new Dispatcher({ root });
      try {
        await d.runRow(id);
      } finally {
        d.close();
      }
      return 0;
    }
    if (sub === "import") {
      const file = flag(args, "--file");
      const section = flag(args, "--section");
      const project = flag(args, "--project");
      const andDispatch = bool(args, "--dispatch");
      if (args.length) throw new TodoUsageError(`todo import: unknown argument ${args[0]}`);
      if (!file && process.stdin.isTTY) throw new TodoUsageError("pipe a list on stdin or pass --file");
      const text = readFileSync(file ?? 0, "utf8");
      const d = new Dispatcher({ root });
      try {
        const created = await d.import(text, { section, project });
        const report = andDispatch ? await d.dispatch({ section: section ?? DEFAULT_SECTION }) : null;
        const human = [
          `imported ${created.length} task(s) into ${section ?? DEFAULT_SECTION}`,
          ...created.map((t) => `  ${t.id}  ${t.priority}  ${t.ownerType}:${t.assignee}  ${t.title}`),
          ...(report ? ["", reportLines(report)] : created.some((t) => t.ownerType === "agent") ? ["next: switchboard todo dispatch --dry-run"] : []),
        ].join("\n");
        out({ created, dispatch: report }, human);
        return 0;
      } finally {
        d.close();
      }
    }
    if (sub === "dispatch") {
      const dryRun = bool(args, "--dry-run");
      const sectionArg = flag(args, "--section");
      const limit = intFlag(args, "--limit", 1, TODO_LIMITS.maxList);
      const timeout = intFlag(args, "--timeout", 1, 3600);
      const max = intFlag(args, "--max", 1, 10);
      if (args.length) throw new TodoUsageError(`todo dispatch: unknown argument ${args[0]}`);
      const d = new Dispatcher({ root, maxPerHarness: max });
      try {
        const r = await d.dispatch({
          dryRun,
          section: sectionArg === "all" ? null : sectionArg,
          limit,
          timeoutMs: timeout === undefined ? undefined : timeout * 1000,
        });
        out(r, reportLines(r));
        return 0;
      } finally {
        d.close();
      }
    }
    return 2;
  } catch (e) {
    if (e instanceof TodoUsageError) {
      console.error(`switchboard todo: ${e.message}\n\n${DISPATCH_USAGE}`);
      return 2;
    }
    throw e;
  }
}
