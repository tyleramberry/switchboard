/**
 * MySI: personal model benchmarking inside Switchboard (MSB 341 Decision 009).
 *
 * A suite is a set of real tasks (prompt + rubric) plus the model ids to compare. A run
 * executes every task on every model and stores one output per (task, model). Each task's
 * outputs get randomized blind labels ("Model A", "Model B", ...) so rating is truly blind:
 * `show()` returns prompts, responses and labels but never the model behind a label. `rank()`
 * resolves the labels, counts wins per model and breaks ties by lower cost, then faster
 * latency, then model id (Decision 009).
 *
 * Security: this module never touches a secret value directly. The runner asks the caller for
 * an API key by manifest name (Switchboard resolves it through SecretStore) and pipes every
 * response and error through a scrubber. Nothing here prints or persists a key.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { homePaths } from "./home.js";

export class MysiError extends Error {
  constructor(message: string, readonly code: "invalid" | "not_found" | "conflict" = "invalid") {
    super(message);
  }
}

/** Bad subcommand or missing required flag: the CLI maps this to exit code 2. */
export class UsageError extends Error {}

export const RUN_MODES = ["mock", "openrouter", "nous"] as const;
export type RunMode = (typeof RUN_MODES)[number];
export type RunStatus = "running" | "awaiting_rating" | "completed" | "failed";

export const MYSI_LIMITS = {
  name: 120,
  description: 1000,
  prompt: 8000,
  rubric: 8000,
  models: 12,
  tasks: 24,
  notes: 2000,
  modelId: 200,
} as const;

/** Default model pool when a suite does not name one. */
export const DEFAULT_MODELS = ["openai/gpt-6.1-sol", "anthropic/claude-sonnet-5.5", "google/gemini-4-argon"];

export interface MysiTask {
  id: string;
  prompt: string;
  rubric: string;
}

export interface MysiSuite {
  id: string;
  name: string;
  description: string;
  tasks: MysiTask[];
  models: string[];
  createdAt: string;
}

export interface MysiRun {
  id: string;
  suiteId: string;
  status: RunStatus;
  mode: RunMode;
  createdAt: string;
  completedAt: string | null;
}

export interface MysiOutput {
  id: string;
  runId: string;
  taskId: string;
  model: string;
  blindLabel: string;
  responseText: string;
  latencyMs: number;
  estimatedCostUsd: number;
  error: string | null;
}

export interface MysiRating {
  id: string;
  runId: string;
  taskId: string;
  winnerBlindLabel: string;
  notes: string;
  createdAt: string;
}

export interface ModelStat {
  model: string;
  wins: number;
  appearances: number;
  winRate: number;
  avgLatencyMs: number;
  avgCostUsd: number;
}

export type DecidedBy = "wins" | "cost" | "latency" | "model";

export interface MysiRanking {
  runId: string;
  suiteId: string;
  suiteName: string;
  mode: RunMode;
  status: RunStatus;
  taskCount: number;
  ratedTasks: number;
  ranked: ModelStat[];
  winner: string | null;
  decidedBy: DecidedBy | null;
  /** Where a `--save-memory` summary note landed, when written. */
  memoryPath?: string;
}

const SUITE_ID_RE = /^ms_[0-9a-f]{12}$/;
const RUN_ID_RE = /^mr_[0-9a-f]{12}$/;
const BLIND_LABEL_RE = /^Model [A-Z]$/;

function text(v: unknown, field: string, max: number, required = true): string {
  const s = typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim();
  if (required && !s) throw new MysiError(`${field} is required`);
  if (s.length > max) throw new MysiError(`${field} is too long (${s.length} > ${max} chars)`);
  if (s.includes("\0")) throw new MysiError(`${field} contains a NUL byte`);
  return s;
}

function labelFor(index: number): string {
  if (index < 0 || index > 25) throw new MysiError("too many models for blind labels (max 26)");
  return "Model " + String.fromCharCode(65 + index);
}

/** Default RNG: 32 bits of crypto randomness, always < 1. */
function cryptoRng(): number {
  return randomBytes(4).readUInt32BE(0) / 2 ** 32;
}

/**
 * Shuffle the model list and hand out blind labels in shuffled order, so label N maps to a
 * random model each task. Returns model -> label. Exported for tests (deterministic rng).
 */
export function assignBlindLabels(models: string[], rng: () => number = cryptoRng): Map<string, string> {
  const idx = models.map((_, i) => i);
  for (let i = idx.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.floor(rng() * (i + 1)));
    [idx[i], idx[j]] = [idx[j], idx[i]];
  }
  const out = new Map<string, string>();
  idx.forEach((m, pos) => out.set(models[m], labelFor(pos)));
  return out;
}

function hash32(s: string): number {
  return createHash("sha256").update(s).digest().readUInt32BE(0);
}

/** Deterministic mock cost per model (USD). Known ids get a fixed price; others are stable. */
export function mockCostUsd(model: string): number {
  const known: Record<string, number> = {
    "openai/gpt-6.1-sol": 0.01,
    "anthropic/claude-sonnet-5.5": 0.008,
    "google/gemini-4-argon": 0.006,
  };
  return known[model] ?? Number((0.005 + (hash32("cost|" + model) % 1000) / 100000).toFixed(6));
}

/** Deterministic mock latency per (task, model). */
export function mockLatencyMs(model: string, taskId: string): number {
  return 40 + (hash32(taskId + "|lat|" + model) % 900);
}

/**
 * Mock response text. Deliberately identical for every model on the same task so mock output
 * can never reveal which model produced it (blindness holds in mock mode too).
 */
export function mockResponseText(task: MysiTask): string {
  return `Mock response for task ${task.id}: ${task.prompt.slice(0, 120)}`;
}

/** Pure ranking: wins desc, then cost asc, then latency asc, then model id. */
export function rankModels(stats: ModelStat[]): { ranked: ModelStat[]; winner: string | null; decidedBy: DecidedBy | null } {
  const ranked = [...stats].sort(
    (a, b) =>
      b.wins - a.wins ||
      a.avgCostUsd - b.avgCostUsd ||
      a.avgLatencyMs - b.avgLatencyMs ||
      a.model.localeCompare(b.model),
  );
  const winner = ranked[0]?.model ?? null;
  let decidedBy: DecidedBy | null = null;
  if (ranked.length === 1) decidedBy = "wins";
  else if (ranked.length >= 2) {
    const [a, b] = ranked;
    decidedBy = a.wins !== b.wins ? "wins" : a.avgCostUsd !== b.avgCostUsd ? "cost" : a.avgLatencyMs !== b.avgLatencyMs ? "latency" : "model";
  }
  return { ranked, winner, decidedBy };
}

const SCHEMA = `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS suites (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    tasks_json TEXT NOT NULL,
    models_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    suite_id TEXT NOT NULL,
    status TEXT NOT NULL,
    mode TEXT NOT NULL,
    created_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS outputs (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    model TEXT NOT NULL,
    blind_label TEXT NOT NULL,
    response_text TEXT NOT NULL DEFAULT '',
    latency_ms INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS ratings (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    winner_blind_label TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE(run_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS idx_mysi_outputs_run ON outputs(run_id);
  CREATE INDEX IF NOT EXISTS idx_mysi_ratings_run ON ratings(run_id);
  CREATE TABLE IF NOT EXISTS inbox_links (
    card_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL,
    settled_at TEXT,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_mysi_links_status ON inbox_links(status, run_id);
  CREATE TABLE IF NOT EXISTS inbox_runs (
    run_id TEXT PRIMARY KEY,
    published_at TEXT NOT NULL,
    ranked_at TEXT,
    memory_path TEXT
  );
`;

/** open: waiting on Tyler; recorded: rating stored; unreadable: re-asked on a new card; missing: card gone; error: rating refused. */
export type InboxLinkStatus = "open" | "recorded" | "unreadable" | "missing" | "error";

export interface MysiInboxLink {
  cardId: string;
  runId: string;
  taskId: string;
  status: InboxLinkStatus;
  createdAt: string;
  settledAt: string | null;
  note: string | null;
}

function rowToLink(r: any): MysiInboxLink {
  return { cardId: r.card_id, runId: r.run_id, taskId: r.task_id, status: r.status, createdAt: r.created_at, settledAt: r.settled_at ?? null, note: r.note ?? null };
}

function rowToSuite(r: any): MysiSuite {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    tasks: JSON.parse(r.tasks_json),
    models: JSON.parse(r.models_json),
    createdAt: r.created_at,
  };
}

function rowToRun(r: any): MysiRun {
  return { id: r.id, suiteId: r.suite_id, status: r.status, mode: r.mode, createdAt: r.created_at, completedAt: r.completed_at ?? null };
}

function rowToOutput(r: any): MysiOutput {
  return {
    id: r.id,
    runId: r.run_id,
    taskId: r.task_id,
    model: r.model,
    blindLabel: r.blind_label,
    responseText: r.response_text,
    latencyMs: Number(r.latency_ms),
    estimatedCostUsd: Number(r.estimated_cost_usd),
    error: r.error ?? null,
  };
}

function rowToRating(r: any): MysiRating {
  return { id: r.id, runId: r.run_id, taskId: r.task_id, winnerBlindLabel: r.winner_blind_label, notes: r.notes, createdAt: r.created_at };
}

export class MysiStore {
  private db: DatabaseSync;
  private readonly now: () => Date;
  private readonly rng: () => number;

  constructor(readonly root: string, opts: { now?: () => Date; rng?: () => number } = {}) {
    const p = homePaths(root);
    this.now = opts.now ?? (() => new Date());
    this.rng = opts.rng ?? cryptoRng;
    mkdirSync(p.state, { recursive: true });
    this.db = new DatabaseSync(p.mysiDb);
    this.db.exec(SCHEMA);
  }

  close(): void {
    this.db.close();
  }

  private iso(): string {
    return this.now().toISOString();
  }

  /** Blind labels for one task's model pool, using this store's (injectable) RNG. */
  blindLabels(models: string[]): Map<string, string> {
    return assignBlindLabels(models, this.rng);
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  createSuite(input: { name: string; description?: string; tasks: { prompt: string; rubric?: string }[]; models?: string[] }): MysiSuite {
    const name = text(input?.name, "name", MYSI_LIMITS.name);
    const description = text(input?.description, "description", MYSI_LIMITS.description, false);
    const rawTasks = Array.isArray(input?.tasks) ? input.tasks : [];
    if (rawTasks.length === 0) throw new MysiError("a suite needs at least one task");
    if (rawTasks.length > MYSI_LIMITS.tasks) throw new MysiError(`a suite holds at most ${MYSI_LIMITS.tasks} tasks`);
    const tasks: MysiTask[] = rawTasks.map((t, i) => ({
      id: `mt_${randomBytes(6).toString("hex")}`,
      prompt: text(t?.prompt, `task ${i + 1} prompt`, MYSI_LIMITS.prompt),
      rubric: text(t?.rubric, `task ${i + 1} rubric`, MYSI_LIMITS.rubric, false),
    }));
    const rawsModels = Array.isArray(input?.models) && input.models.length ? input.models : DEFAULT_MODELS;
    const models = [...new Set(rawsModels.map((m, i) => text(m, `model ${i + 1}`, MYSI_LIMITS.modelId)))];
    if (models.length < 2) throw new MysiError("a suite needs at least two models to compare");
    if (models.length > MYSI_LIMITS.models) throw new MysiError(`at most ${MYSI_LIMITS.models} models per suite`);
    const id = `ms_${randomBytes(6).toString("hex")}`;
    this.db
      .prepare("INSERT INTO suites(id,name,description,tasks_json,models_json,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, name, description, JSON.stringify(tasks), JSON.stringify(models), this.iso());
    return this.getSuite(id);
  }

  listSuites(): MysiSuite[] {
    return (this.db.prepare("SELECT * FROM suites ORDER BY created_at DESC, rowid DESC").all() as any[]).map(rowToSuite);
  }

  getSuite(id: string): MysiSuite {
    if (typeof id !== "string" || !SUITE_ID_RE.test(id)) throw new MysiError("invalid suite id");
    const r = this.db.prepare("SELECT * FROM suites WHERE id = ?").get(id);
    if (!r) throw new MysiError(`suite ${id} not found`, "not_found");
    return rowToSuite(r);
  }

  createRun(suiteId: string, mode: RunMode): MysiRun {
    const suite = this.getSuite(suiteId);
    if (!(RUN_MODES as readonly string[]).includes(mode)) throw new MysiError(`mode must be one of ${RUN_MODES.join(", ")}`);
    const id = `mr_${randomBytes(6).toString("hex")}`;
    this.db.prepare("INSERT INTO runs(id,suite_id,status,mode,created_at) VALUES (?,?,'running',?,?)").run(id, suite.id, mode, this.iso());
    return this.getRun(id);
  }

  getRun(id: string): MysiRun {
    if (typeof id !== "string" || !RUN_ID_RE.test(id)) throw new MysiError("invalid run id");
    const r = this.db.prepare("SELECT * FROM runs WHERE id = ?").get(id);
    if (!r) throw new MysiError(`run ${id} not found`, "not_found");
    return rowToRun(r);
  }

  listRuns(suiteId?: string): MysiRun[] {
    const rows = suiteId
      ? this.db.prepare("SELECT * FROM runs WHERE suite_id = ? ORDER BY created_at DESC, rowid DESC").all(suiteId)
      : this.db.prepare("SELECT * FROM runs ORDER BY created_at DESC, rowid DESC").all();
    return (rows as any[]).map(rowToRun);
  }

  setRunStatus(id: string, status: RunStatus, completedAt: string | null = null): MysiRun {
    this.getRun(id);
    this.db.prepare("UPDATE runs SET status = ?, completed_at = ? WHERE id = ?").run(status, completedAt, id);
    return this.getRun(id);
  }

  addOutput(o: Omit<MysiOutput, "id">): MysiOutput {
    const id = `mo_${randomBytes(6).toString("hex")}`;
    this.db
      .prepare(
        "INSERT INTO outputs(id,run_id,task_id,model,blind_label,response_text,latency_ms,estimated_cost_usd,error,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(id, o.runId, o.taskId, o.model, o.blindLabel, o.responseText, o.latencyMs, o.estimatedCostUsd, o.error, this.iso());
    return { id, ...o };
  }

  outputsForRun(runId: string): MysiOutput[] {
    return (this.db.prepare("SELECT * FROM outputs WHERE run_id = ? ORDER BY rowid ASC").all(runId) as any[]).map(rowToOutput);
  }

  addRating(runId: string, input: { taskId: string; winnerBlindLabel: string; notes?: string }): MysiRating {
    const run = this.getRun(runId);
    if (run.status === "failed") throw new MysiError(`run ${runId} failed; nothing to rate`, "conflict");
    const suite = this.getSuite(run.suiteId);
    const taskId = text(input?.taskId, "task", 64);
    if (!suite.tasks.some((t) => t.id === taskId)) throw new MysiError(`task ${taskId} is not in this run's suite`, "not_found");
    const winnerBlindLabel = text(input?.winnerBlindLabel, "winner", 32);
    if (!BLIND_LABEL_RE.test(winnerBlindLabel)) throw new MysiError('winner must be a blind label like "Model A"');
    const notes = text(input?.notes, "notes", MYSI_LIMITS.notes, false);
    const mine = this.outputsForRun(runId).filter((o) => o.taskId === taskId);
    if (!mine.some((o) => o.blindLabel === winnerBlindLabel)) {
      throw new MysiError(`${winnerBlindLabel} is not a label in task ${taskId}`, "not_found");
    }
    const id = `mg_${randomBytes(6).toString("hex")}`;
    this.tx(() => {
      this.db.prepare("DELETE FROM ratings WHERE run_id = ? AND task_id = ?").run(runId, taskId);
      this.db
        .prepare("INSERT INTO ratings(id,run_id,task_id,winner_blind_label,notes,created_at) VALUES (?,?,?,?,?,?)")
        .run(id, runId, taskId, winnerBlindLabel, notes, this.iso());
    });
    if (run.status === "awaiting_rating" && this.ratingsForRun(runId).length >= suite.tasks.length) {
      this.setRunStatus(runId, "completed", this.iso());
    }
    return rowToRating(this.db.prepare("SELECT * FROM ratings WHERE id = ?").get(id));
  }

  ratingsForRun(runId: string): MysiRating[] {
    return (this.db.prepare("SELECT * FROM ratings WHERE run_id = ? ORDER BY rowid ASC").all(runId) as any[]).map(rowToRating);
  }

  // ----- Inbox rating cards: card id -> (run, task), so decided cards become ratings -----

  linkCard(cardId: string, runId: string, taskId: string): void {
    this.db.prepare("INSERT INTO inbox_links(card_id,run_id,task_id,status,created_at) VALUES (?,?,?,'open',?)").run(cardId, runId, taskId, this.iso());
    this.db.prepare("INSERT OR IGNORE INTO inbox_runs(run_id,published_at) VALUES (?,?)").run(runId, this.iso());
  }

  inboxLinks(filter: { status?: InboxLinkStatus; runId?: string } = {}): MysiInboxLink[] {
    const where: string[] = [];
    const args: string[] = [];
    if (filter.status) {
      where.push("status = ?");
      args.push(filter.status);
    }
    if (filter.runId) {
      where.push("run_id = ?");
      args.push(filter.runId);
    }
    const sql = `SELECT * FROM inbox_links${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at ASC, rowid ASC`;
    return (this.db.prepare(sql).all(...args) as any[]).map(rowToLink);
  }

  settleLink(cardId: string, status: Exclude<InboxLinkStatus, "open">, note: string | null = null): void {
    this.db.prepare("UPDATE inbox_links SET status = ?, settled_at = ?, note = ? WHERE card_id = ?").run(status, this.iso(), note, cardId);
  }

  /** Published runs whose final ranking has not been written yet. */
  unrankedInboxRuns(): string[] {
    return (this.db.prepare("SELECT run_id FROM inbox_runs WHERE ranked_at IS NULL ORDER BY published_at ASC").all() as any[]).map((r) => String(r.run_id));
  }

  markInboxRunRanked(runId: string, memoryPath: string | null): void {
    this.db.prepare("UPDATE inbox_runs SET ranked_at = ?, memory_path = ? WHERE run_id = ?").run(this.iso(), memoryPath, runId);
  }

  /**
   * Blind view for `show`: prompts, rubrics, responses and labels only. Model ids are never
   * included anywhere in the result (not even the suite's model pool), so rating stays blind.
   */
  show(runId: string) {
    const run = this.getRun(runId);
    const suite = this.getSuite(run.suiteId);
    const outputs = this.outputsForRun(runId);
    return {
      runId: run.id,
      suite: { id: suite.id, name: suite.name, description: suite.description },
      status: run.status,
      mode: run.mode,
      ratedTasks: this.ratingsForRun(runId).length,
      tasks: suite.tasks.map((t) => ({
        taskId: t.id,
        prompt: t.prompt,
        rubric: t.rubric,
        outputs: outputs
          .filter((o) => o.taskId === t.id)
          .map((o) => ({
            blindLabel: o.blindLabel,
            responseText: o.responseText,
            latencyMs: o.latencyMs,
            estimatedCostUsd: o.estimatedCostUsd,
            error: o.error,
          })),
      })),
    };
  }

  /** Per-model aggregates over one run's outputs and ratings. */
  computeStats(runId: string): { suite: MysiSuite; run: MysiRun; stats: ModelStat[]; ratedTasks: number } {
    const run = this.getRun(runId);
    const suite = this.getSuite(run.suiteId);
    const outputs = this.outputsForRun(runId);
    const ratings = this.ratingsForRun(runId);
    const byTaskLabel = new Map<string, MysiOutput>();
    for (const o of outputs) byTaskLabel.set(`${o.taskId}|${o.blindLabel}`, o);
    const wins = new Map<string, number>();
    for (const r of ratings) {
      const o = byTaskLabel.get(`${r.taskId}|${r.winnerBlindLabel}`);
      if (o) wins.set(o.model, (wins.get(o.model) ?? 0) + 1);
    }
    const stats: ModelStat[] = suite.models.map((model) => {
      const mine = outputs.filter((o) => o.model === model && !o.error);
      const appearances = mine.length;
      const latency = appearances ? mine.reduce((a, o) => a + o.latencyMs, 0) / appearances : 0;
      const cost = appearances ? mine.reduce((a, o) => a + o.estimatedCostUsd, 0) / appearances : 0;
      const w = wins.get(model) ?? 0;
      return {
        model,
        wins: w,
        appearances,
        winRate: appearances ? Number((w / appearances).toFixed(4)) : 0,
        avgLatencyMs: Math.round(latency),
        avgCostUsd: Number(cost.toFixed(6)),
      };
    });
    return { suite, run, stats, ratedTasks: ratings.length };
  }

  rank(runId: string): MysiRanking {
    const { suite, run, stats, ratedTasks } = this.computeStats(runId);
    const { ranked, winner, decidedBy } = rankModels(stats);
    return {
      runId: run.id,
      suiteId: suite.id,
      suiteName: suite.name,
      mode: run.mode,
      status: run.status,
      taskCount: suite.tasks.length,
      ratedTasks,
      ranked,
      winner,
      decidedBy,
    };
  }
}

/** Markdown summary note written to memory/ by `rank --save-memory`. */
export function rankNote(r: MysiRanking, date = new Date().toISOString().slice(0, 10)) {
  const rows = r.ranked.map(
    (s) => `| ${s.model} | ${s.wins} | ${(s.winRate * 100).toFixed(0)}% | ${s.avgLatencyMs} ms | $${s.avgCostUsd.toFixed(6)} |`,
  );
  const body = [
    `MySI benchmark run ${r.runId} (${r.mode}) on ${date}. Suite: ${r.suiteName} (${r.suiteId}).`,
    "",
    `${r.taskCount} task(s), ${r.ratedTasks} blind rating(s).`,
    "",
    "| Model | Wins | Win rate | Avg latency | Avg cost |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    `Winner: ${r.winner ?? "none"}${r.decidedBy ? ` (decided by ${r.decidedBy}; ties break by lower cost, then faster latency)` : ""}.`,
  ].join("\n");
  return { title: `MySI benchmark: ${r.suiteName}`.slice(0, 200), body, type: "benchmark", tags: ["mysi", "benchmark"], source: "switchboard-mysi" };
}

// ---------------------------------------------------------------------------
// Runner: executes a suite across models in mock or OpenAI-compatible HTTP mode.
// ---------------------------------------------------------------------------

const DEFAULT_KEY_SECRET: Record<"openrouter" | "nous", string> = {
  openrouter: "OPENROUTER_API_KEY",
  nous: "NOUS_API_KEY",
};

const DEFAULT_BASE_URL: Record<"openrouter" | "nous", string> = {
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  nous: "https://inference-api.nousresearch.com/v1/chat/completions",
};

export interface MysiRunnerOptions {
  /** Injected in tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
  /** Resolve a model API key by manifest secret name. Never logged. */
  keyFor?: (secretName: string) => Promise<string | null>;
  /** Applied to every stored response and error (defense in depth). */
  scrub?: (text: string) => string;
  /** Per-call timeout for a single model request. */
  timeoutMs?: number;
  /** Override the manifest secret names that hold each mode's API key. */
  keySecret?: Partial<Record<"openrouter" | "nous", string>>;
  /** Override the OpenAI-compatible endpoint per mode. */
  baseUrl?: Partial<Record<"openrouter" | "nous", string>>;
}

function estimateCost(usage: any): number {
  const p = Number(usage?.prompt_tokens ?? 0);
  const c = Number(usage?.completion_tokens ?? 0);
  const cost = typeof usage?.cost === "number" ? usage.cost : (p + c) * 0.000002;
  return Number(cost.toFixed(6));
}

export class MysiRunner {
  constructor(readonly store: MysiStore, private opts: MysiRunnerOptions = {}) {}

  private scrub(text: string): string {
    return this.opts.scrub ? this.opts.scrub(text) : text;
  }

  async run(suiteId: string, opts: { mode?: RunMode; timeoutMs?: number } = {}): Promise<MysiRun> {
    const suite = this.store.getSuite(suiteId);
    const mode: RunMode = opts.mode ?? "mock";
    if (!(RUN_MODES as readonly string[]).includes(mode)) throw new MysiError(`mode must be one of ${RUN_MODES.join(", ")}`);
    const run = this.store.createRun(suite.id, mode);
    const timeoutMs = opts.timeoutMs ?? this.opts.timeoutMs ?? 60_000;
    let ok = 0;
    try {
      for (const task of suite.tasks) {
        const labels = this.store.blindLabels(suite.models);
        const blindLabelFor = (model: string, i: number) => labels.get(model) ?? labelFor(i);
        for (let i = 0; i < suite.models.length; i++) {
          const model = suite.models[i];
          const t0 = Date.now();
          let responseText = "";
          let latencyMs = 0;
          let estimatedCostUsd = 0;
          let error: string | null = null;
          try {
            if (mode === "mock") {
              responseText = mockResponseText(task);
              latencyMs = mockLatencyMs(model, task.id);
              estimatedCostUsd = mockCostUsd(model);
            } else {
              const r = await this.callModel(mode, model, task.prompt, timeoutMs);
              responseText = r.text;
              latencyMs = Date.now() - t0;
              estimatedCostUsd = r.cost;
            }
            ok++;
          } catch (e) {
            error = this.scrub((e as Error).message).slice(0, 2000);
            latencyMs = Date.now() - t0;
          }
          this.store.addOutput({
            runId: run.id,
            taskId: task.id,
            model,
            blindLabel: blindLabelFor(model, i),
            responseText: this.scrub(responseText),
            latencyMs,
            estimatedCostUsd,
            error,
          });
        }
      }
      if (ok === 0) this.store.setRunStatus(run.id, "failed", new Date().toISOString());
      else this.store.setRunStatus(run.id, "awaiting_rating");
    } catch (e) {
      this.store.setRunStatus(run.id, "failed", new Date().toISOString());
      throw e;
    }
    return this.store.getRun(run.id);
  }

  private async callModel(mode: "openrouter" | "nous", model: string, prompt: string, timeoutMs: number): Promise<{ text: string; cost: number }> {
    const secretName = this.opts.keySecret?.[mode] ?? DEFAULT_KEY_SECRET[mode];
    const key = this.opts.keyFor ? await this.opts.keyFor(secretName) : null;
    if (!key) {
      throw new MysiError(
        `no API key available for ${mode} (add ${secretName} to the secrets manifest: \`switchboard mysi setup\`, then \`switchboard secret set ${secretName}\`)`,
      );
    }
    const url = this.opts.baseUrl?.[mode] ?? DEFAULT_BASE_URL[mode];
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: "user", content: prompt }] }),
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    const raw = await res.text();
    if (!res.ok) throw new MysiError(`model ${model} failed: HTTP ${res.status} ${raw.slice(0, 200)}`);
    let json: any;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new MysiError(`model ${model} returned non-JSON output`);
    }
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new MysiError(`model ${model} returned no message content`);
    return { text: content, cost: estimateCost(json?.usage) };
  }
}

// ---------------------------------------------------------------------------
// CLI: switchboard mysi <setup|suite-create|suite-list|run|show|rate|rank|sweep> [--json]
// ---------------------------------------------------------------------------

function cliFlag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith("--")) throw new UsageError(`${name} needs a value`);
  args.splice(i, 2);
  return v;
}

function cliMulti(args: string[], name: string): string[] {
  const out: string[] = [];
  for (let v = cliFlag(args, name); v !== undefined; v = cliFlag(args, name)) out.push(v);
  return out;
}

function cliBool(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
}

function positional(args: string[], what: string): string {
  const v = args.shift();
  if (!v || v.startsWith("--")) throw new UsageError(`mysi ${what} needs an id`);
  return v;
}

function showHuman(view: ReturnType<MysiStore["show"]>): string {
  const lines = [`${view.runId}  "${view.suite.name}"  ${view.status}  (${view.ratedTasks}/${view.tasks.length} rated)  [${view.mode}]`];
  for (const t of view.tasks) {
    lines.push(`  task ${t.taskId}: ${t.prompt}`);
    if (t.rubric) lines.push(`    rubric: ${t.rubric}`);
    for (const o of t.outputs) {
      lines.push(`    ${o.blindLabel}  ${o.latencyMs}ms  $${o.estimatedCostUsd.toFixed(6)}${o.error ? `  ERROR ${o.error}` : ""}`);
      if (!o.error) lines.push(`      ${o.responseText.split("\n")[0].slice(0, 200)}`);
    }
  }
  return lines.join("\n");
}

function rankHuman(r: MysiRanking): string {
  const lines = [
    `${r.runId}  "${r.suiteName}"  ${r.status}  (${r.ratedTasks}/${r.taskCount} rated)  [${r.mode}]`,
    "  Model | Wins | Win rate | Avg latency | Avg cost",
  ];
  for (const s of r.ranked) lines.push(`  ${s.model} | ${s.wins} | ${(s.winRate * 100).toFixed(0)}% | ${s.avgLatencyMs}ms | $${s.avgCostUsd.toFixed(6)}`);
  lines.push(`  Winner: ${r.winner ?? "none"}${r.decidedBy ? ` (decided by ${r.decidedBy})` : ""}`);
  return lines.join("\n");
}

/** `switchboard mysi ...`. Exit codes: 0 ok, 1 runtime/policy error, 2 usage error. */
export async function mysiCli(root: string, args: string[]): Promise<number> {
  const sub = args.shift();
  const json = cliBool(args, "--json");
  const out = (data: unknown, human: string) => console.log(json ? JSON.stringify(data, null, 2) : human);
  const { Switchboard } = await import("./server.js");
  const sb = new Switchboard({ root });
  try {
    switch (sub) {
      case "suite-create": {
        const taskPrompts = cliMulti(args, "--task");
        if (!taskPrompts.length) throw new UsageError("mysi suite-create needs at least one --task");
        const name = cliFlag(args, "--name");
        if (!name) throw new UsageError("mysi suite-create needs --name");
        const rubric = cliFlag(args, "--rubric") ?? "";
        const suite = await sb.mysiCreateSuite({
          name,
          description: cliFlag(args, "--description"),
          tasks: taskPrompts.map((prompt) => ({ prompt, rubric })),
          models: cliMulti(args, "--model"),
        });
        out(suite, `${suite.id}  ${suite.name}  (${suite.tasks.length} task(s), ${suite.models.length} model(s))`);
        return 0;
      }
      case "suite-list": {
        const suites = sb.mysiSuiteList();
        out({ suites }, suites.length ? suites.map((s) => `${s.id}  ${s.name}  (${s.tasks.length} task(s), ${s.models.length} model(s))`).join("\n") : "no suites");
        return 0;
      }
      case "setup": {
        const { mysiSetup, MYSI_KEY_PROVIDERS } = await import("./mysi-setup.js");
        const p = cliFlag(args, "--provider") ?? "openrouter";
        if (p !== "all" && !(p in MYSI_KEY_PROVIDERS)) throw new UsageError("--provider must be openrouter, nous or all");
        const r = mysiSetup(root, { providers: p === "all" ? ["openrouter", "nous"] : [p as "openrouter" | "nous"] });
        const m = sb.manifest();
        const unset: string[] = [];
        for (const name of [...r.added, ...r.existing]) {
          const spec = m.secrets.find((s) => s.name === name)!;
          const present = await sb.storeFor(spec).has({ name: spec.name, service: spec.service, account: spec.account }).catch(() => false);
          if (!present) unset.push(name);
        }
        const errors = r.findings.filter((f) => f.severity === "error").length;
        const warnings = r.findings.filter((f) => f.severity === "warning").length;
        const next = unset.map((n) => `switchboard secret set ${n}`);
        const lines = [
          `manifest: ${r.manifest}`,
          ...r.added.map((n) => `  added    ${n}`),
          ...r.existing.map((n) => `  exists   ${n} (left as is)`),
          `doctor: ${errors} error(s), ${warnings} warning(s)${errors ? "; run `switchboard doctor`" : ""}`,
          r.pinned ? `pinned: sha256 ${r.pinned}${r.wasUnpinned ? " (the manifest was not pinned before; review it in Home's git diff)" : ""}` : "pin: unchanged",
          next.length ? `Next step: ${next.join("  then  ")}   (reads the key from stdin)` : "Keys are set. Try: switchboard mysi run <suiteId> --mode openrouter --inbox",
        ];
        out({ ...r, next }, lines.join("\n"));
        return errors ? 1 : 0;
      }
      case "sweep": {
        const { sweepLine } = await import("./mysi-inbox.js");
        const r = await sb.mysiSweepInbox({ runId: cliFlag(args, "--run") });
        out(r, sweepLine(r));
        return 0;
      }
      case "run": {
        const suiteId = positional(args, "run");
        const mode = (cliFlag(args, "--mode") ?? "mock") as RunMode;
        const saveMemory = cliBool(args, "--save-memory");
        if (cliBool(args, "--inbox")) {
          if (saveMemory) throw new UsageError("--inbox saves the ranking note itself once every card is decided; drop --save-memory");
          const { run, inbox, errors } = await sb.mysiRunToInbox(suiteId, { mode });
          const lines = [`${run.id}  ${run.status}  (${run.mode})`, ...errors.map((e) => `    error: ${e}`)];
          for (const c of inbox?.cards ?? []) lines.push(`    card ${c.cardId}  task ${c.taskId}  (${c.labels.join(", ")})`);
          for (const s of inbox?.skipped ?? []) lines.push(`    skipped task ${s.taskId}: ${s.reason}`);
          if (inbox?.cards.length) lines.push("Rate them in the Inbox (switchboard ui). Ratings are collected automatically; the ranking lands in memory/ when all are decided.");
          out({ run, cards: inbox?.cards ?? [], skipped: inbox?.skipped ?? [], errors }, lines.join("\n"));
          return run.status === "failed" ? 1 : 0;
        }
        const run = await sb.mysiRun(suiteId, { mode });
        const extra = saveMemory ? { memoryPath: (await sb.mysiRank(run.id, { saveMemory: true })).memoryPath } : {};
        out({ run, ...extra }, `${run.id}  ${run.status}  (${run.mode})${extra.memoryPath ? `\n    note: memory/${extra.memoryPath}` : ""}`);
        return 0;
      }
      case "show": {
        const runId = positional(args, "show");
        sb.mysi.getRun(runId);
        await sb.mysiSweepInbox({ runId });
        const view = sb.mysiShow(runId);
        out(view, showHuman(view));
        return 0;
      }
      case "rate": {
        const runId = positional(args, "rate");
        const taskId = cliFlag(args, "--task");
        const winner = cliFlag(args, "--winner");
        if (!taskId) throw new UsageError("mysi rate needs --task");
        if (!winner) throw new UsageError("mysi rate needs --winner");
        const rating = await sb.mysiRate(runId, { taskId, winnerBlindLabel: winner, notes: cliFlag(args, "--notes") });
        out(rating, `${rating.id}  task ${rating.taskId} -> ${rating.winnerBlindLabel}`);
        return 0;
      }
      case "rank": {
        const runId = positional(args, "rank");
        const r = await sb.mysiRankAfterSweep(runId, { saveMemory: cliBool(args, "--save-memory") });
        out(r, `${rankHuman(r)}${r.memoryPath ? `\n    note: memory/${r.memoryPath}` : ""}`);
        return 0;
      }
      default:
        console.error(`unknown mysi command: ${sub ?? ""}`);
        return 2;
    }
  } catch (e) {
    if (e instanceof UsageError) {
      console.error(`switchboard mysi: ${e.message}`);
      return 2;
    }
    throw e;
  } finally {
    sb.close();
  }
}
