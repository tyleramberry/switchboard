/**
 * Native Asana-style personal + agent to-do list in `.switchboard/todos.db`.
 *
 * Two kinds of task share one store:
 * - `personal` tasks belong to Tyler (`assignee: "tyler"`) and stay with him.
 * - `agent` tasks are assigned to a teammate agent/harness slug (`hermes`, `claude-code`,
 *   `backend-dev`, ...) which claims them, comments, and checks them off.
 *
 * There is no two-way Asana sync; this is Switchboard's own store. Like the decision inbox,
 * the to-do list is deliberately CLI + Web UI only (zero MCP schema tokens).
 *
 * Secret gate: this module never scans on its own. Every write path (create/update/comment)
 * awaits an injected `leakCheck` (Switchboard.memoryLeakReason) and refuses on a match, so no
 * secret value or encoding of one can ever reach todos.db. Read paths are scrubbed by the UI
 * response layer.
 */
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homePaths } from "./home.js";

/** Bad input (caps, unknown id, wrong state). The UI maps it to 400/404/409. */
export class TodoError extends Error {
  constructor(message: string, readonly code: "invalid" | "not_found" | "conflict" = "invalid") {
    super(message);
  }
}

/** Thrown for CLI usage errors (unknown subcommand, missing required flag) -> exit code 2. */
export class TodoUsageError extends Error {}

export const TODO_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;
export type TodoStatus = (typeof TODO_STATUSES)[number];
export const OWNER_TYPES = ["personal", "agent"] as const;
export type OwnerType = (typeof OWNER_TYPES)[number];
export const PRIORITIES = ["p0", "p1", "p2", "p3"] as const;
export type Priority = (typeof PRIORITIES)[number];

export const DEFAULT_PROJECT = "General";
export const DEFAULT_SECTION = "Today";
export const DEFAULT_ASSIGNEE = "tyler";

export const TODO_LIMITS = {
  title: 200,
  description: 4000,
  section: 60,
  name: 64,
  author: 64,
  body: 4000,
  maxList: 500,
} as const;

export interface Todo {
  id: string;
  title: string;
  description: string;
  project: string;
  section: string;
  ownerType: OwnerType;
  assignee: string;
  status: TodoStatus;
  priority: Priority;
  dueDate: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TodoComment {
  id: string;
  todoId: string;
  author: string;
  body: string;
  createdAt: string;
}

export interface TodoInput {
  title: string;
  description?: string;
  project?: string;
  section?: string;
  ownerType?: string;
  assignee?: string;
  priority?: string;
  dueDate?: string;
  createdBy?: string;
}

export interface TodoPatch {
  title?: string;
  description?: string;
  project?: string;
  section?: string;
  ownerType?: string;
  assignee?: string;
  status?: string;
  priority?: string;
  dueDate?: string | null;
}

export interface TodoFilters {
  owner?: string;
  assignee?: string;
  project?: string;
  status?: string;
  section?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface TodoListResult {
  todos: Todo[];
  total: number;
  summary: { byOwner: Record<string, number>; byStatus: Record<string, number> };
}

/** A function that returns a refusal reason for text containing a secret, or null. */
export type LeakCheck = (text: string) => Promise<string | null>;

const ID_RE = /^td_[0-9a-f]{12}$/;
const COMMENT_ID_RE = /^tc_[0-9a-f]{12}$/;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DUE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function assertTodoId(id: string): void {
  if (typeof id !== "string" || !ID_RE.test(id)) throw new TodoError("invalid todo id");
}

function newId(prefix: "td" | "tc"): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

function text(v: unknown, field: string, max: number, required = true): string {
  const s = typeof v === "string" ? v.trim() : v === undefined || v === null ? "" : String(v).trim();
  if (required && !s) throw new TodoError(`${field} is required`);
  if (s.length > max) throw new TodoError(`${field} is too long (${s.length} > ${max} chars)`);
  if (s.includes("\0")) throw new TodoError(`${field} contains a NUL byte`);
  return s;
}

function name(v: unknown, field: string, required: boolean, fallback = ""): string {
  const s = text(v, field, TODO_LIMITS.name, required);
  if (!s) return fallback;
  if (!NAME_RE.test(s)) throw new TodoError(`${field} must be letters, digits, . _ - (max 64)`);
  return s;
}

function sectionName(v: unknown, required = true): string {
  const s = text(v, "section", TODO_LIMITS.section, required);
  if (s && s.includes("\n")) throw new TodoError("section must be a single line");
  return s;
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string, def: T): T {
  const s = String(v ?? def).trim().toLowerCase();
  if (!(allowed as readonly string[]).includes(s)) throw new TodoError(`${field} must be one of ${allowed.join(", ")}`);
  return s as T;
}

function dueDate(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  if (!s) return null;
  if (!DUE_RE.test(s) || Number.isNaN(Date.parse(s))) throw new TodoError("due date must be YYYY-MM-DD");
  return s;
}

export function isClosed(status: TodoStatus): boolean {
  return status === "done";
}

function rowToTodo(r: any): Todo {
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    project: r.project,
    section: r.section,
    ownerType: r.owner_type,
    assignee: r.assignee,
    status: r.status,
    priority: r.priority,
    dueDate: r.due_date ?? null,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    completedAt: r.completed_at ?? null,
  };
}

function rowToComment(r: any): TodoComment {
  return { id: r.id, todoId: r.todo_id, author: r.author, body: r.body, createdAt: r.created_at };
}

const SCHEMA = `
  PRAGMA journal_mode=WAL;
  PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS todos (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    project TEXT NOT NULL DEFAULT 'General',
    section TEXT NOT NULL DEFAULT 'Today',
    owner_type TEXT NOT NULL DEFAULT 'personal',
    assignee TEXT NOT NULL DEFAULT 'tyler',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'p2',
    due_date TEXT,
    created_by TEXT NOT NULL DEFAULT 'tyler',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS todo_comments (
    id TEXT PRIMARY KEY,
    todo_id TEXT NOT NULL,
    author TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_todos_status ON todos(status, owner_type, priority, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_todos_assignee ON todos(assignee, status, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_todos_project ON todos(project, section, status);
  CREATE INDEX IF NOT EXISTS idx_todo_comments ON todo_comments(todo_id, created_at ASC);
`;

export interface TodoStoreOptions {
  now?: () => Date;
  leakCheck?: LeakCheck;
}

export class TodoStore {
  private db: DatabaseSync;
  private readonly now: () => Date;
  private readonly leakCheck?: LeakCheck;

  constructor(readonly root: string, opts: TodoStoreOptions = {}) {
    const p = homePaths(root);
    this.now = opts.now ?? (() => new Date());
    this.leakCheck = opts.leakCheck;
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

  /** Refuse any text that contains a stored secret value or credential pattern. */
  private async guard(...parts: string[]): Promise<void> {
    if (!this.leakCheck) return;
    const reason = await this.leakCheck(parts.filter(Boolean).join("\n"));
    if (reason) throw new TodoError(`refused: ${reason}`);
  }

  private validateCreate(input: TodoInput) {
    const title = text(input?.title, "title", TODO_LIMITS.title);
    const description = text(input?.description, "description", TODO_LIMITS.description, false);
    const project = name(input?.project, "project", false, DEFAULT_PROJECT);
    const section = sectionName(input?.section ?? DEFAULT_SECTION);
    const ownerType = oneOf(input?.ownerType, OWNER_TYPES, "owner", "personal");
    const createdBy = name(input?.createdBy, "createdBy", false, DEFAULT_ASSIGNEE) || DEFAULT_ASSIGNEE;
    let assignee = name(input?.assignee, "assignee", false, "");
    if (ownerType === "personal" && !assignee) assignee = DEFAULT_ASSIGNEE;
    if (ownerType === "agent" && !assignee) throw new TodoError("agent tasks need an assignee (e.g. hermes, claude-code)");
    const priority = oneOf(input?.priority, PRIORITIES, "priority", "p2");
    const due = dueDate(input?.dueDate);
    return { title, description, project, section, ownerType, assignee, priority, due, createdBy };
  }

  async create(input: TodoInput): Promise<Todo> {
    const v = this.validateCreate(input);
    await this.guard(v.title, v.description, v.project, v.section, v.assignee, v.createdBy);
    const id = newId("td");
    const ts = this.iso();
    this.db
      .prepare(
        `INSERT INTO todos(id,title,description,project,section,owner_type,assignee,status,priority,due_date,created_by,created_at,updated_at,completed_at)
         VALUES (?,?,?,?,?,?,?,'todo',?,?,?,?,?,NULL)`,
      )
      .run(id, v.title, v.description, v.project, v.section, v.ownerType, v.assignee, v.priority, v.due, v.createdBy, ts, ts);
    return this.get(id);
  }

  get(id: string): Todo {
    assertTodoId(id);
    const r = this.db.prepare("SELECT * FROM todos WHERE id = ?").get(id);
    if (!r) throw new TodoError(`todo ${id} not found`, "not_found");
    return rowToTodo(r);
  }

  private where(f: TodoFilters): { sql: string; args: (string | number)[] } {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (f.owner) {
      where.push("owner_type = ?");
      args.push(oneOf(f.owner, OWNER_TYPES, "owner", "personal"));
    }
    if (f.assignee) {
      where.push("assignee = ?");
      args.push(name(f.assignee, "assignee", true));
    }
    if (f.project) {
      where.push("project = ?");
      args.push(name(f.project, "project", true));
    }
    if (f.status) {
      where.push("status = ?");
      args.push(oneOf(f.status, TODO_STATUSES, "status", "todo"));
    }
    if (f.section) {
      where.push("section = ?");
      args.push(sectionName(f.section));
    }
    if (f.q && f.q.trim()) {
      where.push("(title LIKE ? OR description LIKE ?)");
      const like = `%${f.q.trim()}%`;
      args.push(like, like);
    }
    return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", args };
  }

  list(f: TodoFilters = {}): TodoListResult {
    const { sql: whereSql, args } = this.where(f);
    const limit = Math.min(Math.max(1, Math.trunc(f.limit ?? 200)), TODO_LIMITS.maxList);
    const offset = Math.max(0, Math.trunc(f.offset ?? 0));
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS n FROM todos ${whereSql}`).get(...args) as any)?.n ?? 0);
    const todos = this.db
      .prepare(
        `SELECT * FROM todos ${whereSql}
         ORDER BY (status = 'done') ASC, priority ASC, (due_date IS NULL) ASC, due_date ASC, created_at DESC, rowid ASC
         LIMIT ? OFFSET ?`,
      )
      .all(...args, limit, offset)
      .map(rowToTodo);
    return { todos, total, summary: this.summary() };
  }

  summary(): { byOwner: Record<string, number>; byStatus: Record<string, number> } {
    const byOwner: Record<string, number> = { personal: 0, agent: 0 };
    const byStatus: Record<string, number> = { todo: 0, in_progress: 0, blocked: 0, done: 0 };
    for (const r of this.db.prepare("SELECT owner_type, COUNT(*) AS n FROM todos GROUP BY owner_type").all() as any[]) {
      byOwner[r.owner_type] = Number(r.n);
    }
    for (const r of this.db.prepare("SELECT status, COUNT(*) AS n FROM todos GROUP BY status").all() as any[]) {
      byStatus[r.status] = Number(r.n);
    }
    return { byOwner, byStatus };
  }

  /** Apply a partial patch. `status` changes drive the complete/unblock flow and completedAt. */
  async update(id: string, patch: TodoPatch): Promise<Todo> {
    const current = this.get(id);
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    const touched: string[] = [];

    if (patch.title !== undefined) {
      const title = text(patch.title, "title", TODO_LIMITS.title);
      touched.push(title);
      sets.push("title = ?");
      args.push(title);
    }
    if (patch.description !== undefined) {
      const description = text(patch.description, "description", TODO_LIMITS.description, false);
      touched.push(description);
      sets.push("description = ?");
      args.push(description);
    }
    if (patch.project !== undefined) {
      const project = name(patch.project, "project", true);
      touched.push(project);
      sets.push("project = ?");
      args.push(project);
    }
    if (patch.section !== undefined) {
      const section = sectionName(patch.section);
      touched.push(section);
      sets.push("section = ?");
      args.push(section);
    }
    if (patch.ownerType !== undefined) {
      const ownerType = oneOf(patch.ownerType, OWNER_TYPES, "owner", "personal");
      touched.push(ownerType);
      sets.push("owner_type = ?");
      args.push(ownerType);
    }
    if (patch.assignee !== undefined) {
      const assignee = name(patch.assignee, "assignee", true);
      touched.push(assignee);
      sets.push("assignee = ?");
      args.push(assignee);
    }
    if (patch.priority !== undefined) {
      const priority = oneOf(patch.priority, PRIORITIES, "priority", "p2");
      touched.push(priority);
      sets.push("priority = ?");
      args.push(priority);
    }
    if (patch.dueDate !== undefined) {
      const due = dueDate(patch.dueDate);
      sets.push("due_date = ?");
      args.push(due);
    }
    if (patch.status !== undefined) {
      const status = oneOf(patch.status, TODO_STATUSES, "status", "todo");
      // Entering done stamps completedAt; moving back out clears it. Already-done keeps its stamp.
      if (status === "done") {
        if (current.status !== "done") {
          sets.push("completed_at = ?");
          args.push(this.iso());
        }
      } else {
        sets.push("completed_at = NULL");
      }
      touched.push(status);
      sets.push("status = ?");
      args.push(status);
    }
    if (!sets.length) throw new TodoError("nothing to update");

    // Agent tasks need an assignee even after a partial patch.
    const nextOwner = patch.ownerType ? oneOf(patch.ownerType, OWNER_TYPES, "owner", "personal") : current.ownerType;
    const nextAssignee = patch.assignee !== undefined ? name(patch.assignee, "assignee", true) : current.assignee;
    if (nextOwner === "agent" && !nextAssignee) throw new TodoError("agent tasks need an assignee");

    await this.guard(...touched);
    sets.push("updated_at = ?");
    args.push(this.iso());
    this.db.prepare(`UPDATE todos SET ${sets.join(", ")} WHERE id = ?`).run(...(args as any[]), id);
    return this.get(id);
  }

  /** Mark done and stamp completedAt. Optionally record a closing note as a comment. */
  async complete(id: string, opts: { note?: string; author?: string } = {}): Promise<{ todo: Todo; comment: TodoComment | null }> {
    const current = this.get(id);
    if (current.status === "done") throw new TodoError(`todo ${id} is already done`, "conflict");
    await this.guard(opts.note ?? "");
    const todo = this.tx(() => {
      this.db.prepare("UPDATE todos SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ?").run(this.iso(), this.iso(), id);
      return this.get(id);
    });
    let comment: TodoComment | null = null;
    if (opts.note && opts.note.trim()) comment = await this.comment(id, { author: opts.author ?? DEFAULT_ASSIGNEE, body: opts.note });
    return { todo, comment };
  }

  comments(todoId: string): TodoComment[] {
    this.get(todoId);
    return this.db.prepare("SELECT * FROM todo_comments WHERE todo_id = ? ORDER BY created_at ASC, rowid ASC").all(todoId).map(rowToComment);
  }

  async comment(todoId: string, input: { author: string; body: string }): Promise<TodoComment> {
    const todo = this.get(todoId);
    const author = name(input?.author, "author", false, DEFAULT_ASSIGNEE) || DEFAULT_ASSIGNEE;
    const body = text(input?.body, "body", TODO_LIMITS.body);
    await this.guard(author, body);
    const id = newId("tc");
    const ts = this.iso();
    this.db.prepare("INSERT INTO todo_comments(id,todo_id,author,body,created_at) VALUES (?,?,?,?,?)").run(id, todo.id, author, body, ts);
    this.db.prepare("UPDATE todos SET updated_at = ? WHERE id = ?").run(ts, todo.id);
    return { id, todoId: todo.id, author, body, createdAt: ts };
  }

  delete(id: string): { ok: true; id: string } {
    this.get(id);
    this.tx(() => {
      this.db.prepare("DELETE FROM todo_comments WHERE todo_id = ?").run(id);
      this.db.prepare("DELETE FROM todos WHERE id = ?").run(id);
    });
    return { ok: true, id };
  }
}

// ---------------------------------------------------------------------------
// CLI: `switchboard todo <add|list|show|update|complete|comment|delete>`
// Zero MCP tools; agents act on tasks from the shell (see the switchboard-todo skill).
// ---------------------------------------------------------------------------

const USAGE = `switchboard todo <command> [--json]

  add --title T [--desc D] [--project P] [--section S] [--owner personal|agent]
      [--assignee A] [--priority p0|p1|p2|p3] [--due YYYY-MM-DD] [--by ME]
  list [--owner ...] [--assignee ...] [--project ...] [--status ...] [--section ...] [--q ...]
       [--limit N] [--offset N]
  show <id>
  update <id> [--status ...] [--assignee ...] [--priority ...] [--section ...] [--title ...] [--desc ...]
  complete <id> [--note "..."] [--by ME]
  comment <id> --author A --body B
  delete <id>
  import [--file F] [--section Today] [--project P] [--dispatch]
  dispatch [--dry-run] [--section S|all] [--limit N] [--timeout S] [--max N]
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

function takeId(args: string[], sub: string): string {
  const v = args.shift();
  if (!v || v.startsWith("--")) throw new TodoUsageError(`todo ${sub} needs a todo id`);
  return v;
}

function todoLine(t: Todo): string {
  const box = t.status === "done" ? "[x]" : t.status === "blocked" ? "[!]" : t.status === "in_progress" ? "[~]" : "[ ]";
  const bits = [`${box} ${t.id}`, t.priority, `${t.ownerType}:${t.assignee}`, t.project, `#${t.section}`];
  return `${bits.join("  ")}  ${t.title}${t.dueDate ? `  (due ${t.dueDate})` : ""}`;
}

export async function todoCli(root: string, argv: string[]): Promise<number> {
  const args = [...argv];
  const sub = args.shift();
  const json = bool(args, "--json");
  const out = (data: unknown, human: string) => console.log(json ? JSON.stringify(data, null, 2) : human);

  if (sub === "import" || sub === "dispatch" || sub === "_run-dispatch") {
    const { dispatchCli } = await import("./dispatch.js");
    return dispatchCli(root, sub, args, json);
  }
  if (!sub || !["add", "list", "show", "update", "complete", "comment", "delete"].includes(sub)) {
    console.error(`switchboard todo: unknown command ${sub ?? ""}\n\n${USAGE}`);
    return 2;
  }

  // Reading the list is also a report-back point for background dispatches.
  const dispatch = sub === "list" || sub === "show" ? await import("./dispatch.js") : null;
  if (dispatch) await dispatch.reconcileQuietly(root);

  // Lazy import keeps the module graph acyclic (server.ts does not import todos.ts).
  const { Switchboard } = await import("./server.js");
  const sb = new Switchboard({ root });
  const store = new TodoStore(root, { leakCheck: (t) => sb.memoryLeakReason(t) });
  try {
    switch (sub) {
      case "add": {
        const title = flag(args, "--title");
        if (!title) throw new TodoUsageError("todo add needs --title");
        const todo = await store.create({
          title,
          description: flag(args, "--desc"),
          project: flag(args, "--project"),
          section: flag(args, "--section"),
          ownerType: flag(args, "--owner"),
          assignee: flag(args, "--assignee"),
          priority: flag(args, "--priority"),
          dueDate: flag(args, "--due"),
          createdBy: flag(args, "--by"),
        });
        out({ todo }, `${todoLine(todo)}`);
        return 0;
      }
      case "list": {
        const limit = flag(args, "--limit");
        const offset = flag(args, "--offset");
        const r = store.list({
          owner: flag(args, "--owner"),
          assignee: flag(args, "--assignee"),
          project: flag(args, "--project"),
          status: flag(args, "--status"),
          section: flag(args, "--section"),
          q: flag(args, "--q"),
          limit: limit === undefined ? undefined : Number(limit),
          offset: offset === undefined ? undefined : Number(offset),
        });
        const d = dispatch!.dispatchesFor(root, r.todos.map((t) => t.id));
        out({ ...r, dispatch: d }, r.todos.length ? r.todos.map((t) => todoLine(t) + dispatch!.dispatchTag(d[t.id])).join("\n") : "no matching todos");
        return 0;
      }
      case "show": {
        const id = takeId(args, sub);
        const todo = store.get(id);
        const comments = store.comments(id);
        const d = dispatch!.dispatchesFor(root, [id])[id] ?? [];
        out(
          { todo, comments, dispatch: d },
          `${todoLine(todo)}\n${todo.description}${comments.length ? "\n\ncomments:\n" + comments.map((c) => `  ${c.author}: ${c.body}`).join("\n") : ""}${dispatch!.dispatchDetail(d)}`,
        );
        return 0;
      }
      case "update": {
        const id = takeId(args, sub);
        const todo = await store.update(id, {
          title: flag(args, "--title"),
          description: flag(args, "--desc"),
          project: flag(args, "--project"),
          section: flag(args, "--section"),
          ownerType: flag(args, "--owner"),
          assignee: flag(args, "--assignee"),
          status: flag(args, "--status"),
          priority: flag(args, "--priority"),
          dueDate: flag(args, "--due"),
        });
        out({ todo }, todoLine(todo));
        return 0;
      }
      case "complete": {
        const id = takeId(args, sub);
        const r = await store.complete(id, { note: flag(args, "--note"), author: flag(args, "--by") });
        out({ todo: r.todo, comment: r.comment }, `done: ${r.todo.title}`);
        return 0;
      }
      case "comment": {
        const id = takeId(args, sub);
        const author = flag(args, "--author");
        const body = flag(args, "--body");
        if (!author) throw new TodoUsageError("todo comment needs --author");
        if (!body) throw new TodoUsageError("todo comment needs --body");
        const comment = await store.comment(id, { author, body });
        out({ comment }, `${comment.author}: ${comment.body}`);
        return 0;
      }
      case "delete": {
        const id = takeId(args, sub);
        const r = store.delete(id);
        out(r, `deleted ${id}`);
        return 0;
      }
    }
    return 2;
  } catch (e) {
    if (e instanceof TodoUsageError) {
      console.error(`switchboard todo: ${e.message}\n\n${USAGE}`);
      return 2;
    }
    throw e;
  } finally {
    store.close();
    sb.close();
  }
}
