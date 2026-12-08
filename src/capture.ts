import {
  existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import YAML from "yaml";
import { homePaths } from "./home.js";
import { splitFrontmatter } from "./memory.js";
import { Scrubber, TOKEN_PATTERNS, REDACTED } from "./scrub.js";
import { cursorCandidates } from "./capture-cursor.js";

/**
 * Session capture: turns finished (or idle) harness sessions into markdown notes under
 * memory/sessions/, so handoff happens whether or not the agent remembered to write one.
 * Deterministic (no model call): what was asked, which files changed, and where it ended.
 * The transcript formats are not stable interfaces, so every reader is defensive and a
 * session it cannot parse is simply skipped.
 */

export const CAPTURE_HARNESSES = ["claude-code", "codex", "hermes", "cursor"] as const;
export type CaptureHarness = (typeof CAPTURE_HARNESSES)[number];

export const HARNESS_LABEL: Record<string, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  hermes: "Hermes",
  cursor: "Cursor",
};

export const CAPTURE_LIMITS = {
  /** Sessions older than this (by last activity) are never scanned. */
  windowMs: 7 * 24 * 3600_000,
  promptChars: 280,
  maxPrompts: 12,
  replyChars: 1200,
  maxFiles: 25,
  maxFileBytes: 64 * 1024 * 1024,
} as const;

export interface CaptureSources {
  claudeDir: string;
  codexDir: string;
  hermesDir: string;
  /** Unset: Cursor transcripts are not read. */
  cursorDir?: string;
}

export function defaultSources(env: NodeJS.ProcessEnv = process.env): CaptureSources {
  return {
    claudeDir: env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
    codexDir: env.CODEX_HOME || join(homedir(), ".codex"),
    hermesDir: env.HERMES_HOME || join(homedir(), ".hermes"),
    cursorDir: env.CURSOR_CONFIG_DIR || join(homedir(), ".cursor"),
  };
}

export interface ParsedSession {
  harness: CaptureHarness;
  id: string;
  title: string;
  cwd: string;
  branch: string;
  startedAt: string;
  lastAt: string;
  prompts: string[];
  files: string[];
  lastReply: string;
  /** A person was typing (not `claude -p`, `codex exec`, or a delegation). */
  interactive: boolean;
}

export interface Candidate {
  harness: CaptureHarness;
  id: string;
  /** Changes whenever the session does; a capture is redone only when it changes. */
  sig: string;
  lastMs: number;
  parse: () => ParsedSession | null;
}

// ---------------------------------------------------------------- text cleanup

const WRAPPER_TAGS = new Set([
  "system-reminder", "environment_context", "user_instructions", "permissions", "instructions",
  "runtime_info", "pull_request_linking", "attached_files", "git_status", "user_info", "rules",
  "agent_skills", "agent_transcripts", "available_skills", "local-command-stdout", "local-command-stderr",
  "command-message", "command-args", "turn_aborted", "subagent_notification", "system_notification",
  "timestamp", "image", "collaboration_mode", "skill", "app-context", "task-notification", "image_files",
]);

/** Scheduled or automated runs: nobody is in the conversation, so there is nothing to hand off. */
const AUTOMATED_RE = /^(This is an automated run of a scheduled task|\[SYSTEM: |\[cron\])/;

/** The words the person actually typed, with harness-injected wrappers removed. */
export function cleanPrompt(raw: string): string {
  let s = raw.replace(/\r\n/g, "\n");
  const inner = /<user_request>([\s\S]*?)<\/user_request>/.exec(s) ?? /<user_query>([\s\S]*?)<\/user_query>/.exec(s);
  if (inner) s = inner[1];
  if (/^\s*<command-name>/.test(s)) return "";
  s = s.replace(/<([A-Za-z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, (whole, tag: string) =>
    WRAPPER_TAGS.has(tag.toLowerCase()) || /_orchestration_instructions$|^t3_/.test(tag) ? "" : whole,
  );
  s = s.replace(/<\/?[A-Za-z][\w-]*(?:\s[^>]*)?>/g, " ");
  s = s.replace(/^(\s*\[Image\])+/, "").trim();
  if (/^# AGENTS\.md instructions/.test(s) || /^Caveat: The messages below/.test(s)) return "";
  return s;
}

function oneLine(s: string, max: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function textParts(content: unknown, kinds: string[]): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const p of content) {
    if (p && typeof p === "object" && kinds.includes((p as any).type) && typeof (p as any).text === "string") out.push((p as any).text);
  }
  return out;
}

export function readJsonl(file: string): any[] {
  const st = statSync(file);
  if (st.size > CAPTURE_LIMITS.maxFileBytes) return [];
  const out: any[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      /* a half-written last line while the session is live */
    }
  }
  return out;
}

function isoOf(v: unknown): string {
  if (typeof v === "number") return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return "";
}

export function pushFile(files: string[], p: unknown): void {
  if (typeof p !== "string" || !p.trim()) return;
  const f = p.trim();
  if (!files.includes(f)) files.push(f);
}

const PATCH_FILE_RE = /\*\*\* (?:Add|Update|Delete) File: ([^\n\\"]+)/g;

// ---------------------------------------------------------------- Claude Code

export function parseClaudeTranscript(file: string, id: string): ParsedSession | null {
  const rows = readJsonl(file);
  const s: ParsedSession = { harness: "claude-code", id, title: "", cwd: "", branch: "", startedAt: "", lastAt: "", prompts: [], files: [], lastReply: "", interactive: true };
  let entry = "";
  for (const o of rows) {
    if (!o || typeof o !== "object") continue;
    if (o.type === "custom-title" && typeof o.customTitle === "string") s.title = o.customTitle;
    if (o.type === "summary" && typeof o.summary === "string" && !s.title) s.title = o.summary;
    if ((o.type !== "user" && o.type !== "assistant") || o.isSidechain) continue;
    const ts = isoOf(o.timestamp);
    if (ts) {
      if (!s.startedAt) s.startedAt = ts;
      s.lastAt = ts;
    }
    if (!s.cwd && typeof o.cwd === "string") s.cwd = o.cwd;
    if (!s.branch && typeof o.gitBranch === "string" && o.gitBranch !== "HEAD") s.branch = o.gitBranch;
    if (!entry && typeof o.entrypoint === "string") entry = o.entrypoint;
    const content = o.message?.content;
    if (o.type === "user") {
      if (o.isMeta) continue;
      const text = cleanPrompt(textParts(content, ["text"]).join("\n"));
      if (text) s.prompts.push(text);
    } else {
      const reply = textParts(content, ["text"]).join("\n").trim();
      if (reply) s.lastReply = reply;
      if (Array.isArray(content)) {
        for (const p of content) {
          if (p?.type !== "tool_use") continue;
          if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(p.name)) pushFile(s.files, p.input?.file_path ?? p.input?.notebook_path);
        }
      }
    }
  }
  // `claude -p` is sdk-cli; Agent SDK apps (T3 Code sets "t3-code", others default to "sdk-ts") are people typing.
  s.interactive = entry !== "sdk-cli";
  return s;
}

function claudeCandidates(dir: string, sinceMs: number): Candidate[] {
  const projects = join(dir, "projects");
  if (!existsSync(projects)) return [];
  const out: Candidate[] = [];
  for (const p of readdirSync(projects, { withFileTypes: true })) {
    if (!p.isDirectory()) continue;
    const pdir = join(projects, p.name);
    let ents;
    try {
      ents = readdirSync(pdir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (!e.isFile() || !e.name.endsWith(".jsonl")) continue;
      const file = join(pdir, e.name);
      const st = statSync(file);
      if (st.mtimeMs < sinceMs) continue;
      const id = e.name.slice(0, -".jsonl".length);
      out.push({ harness: "claude-code", id, sig: `${st.mtimeMs}:${st.size}`, lastMs: st.mtimeMs, parse: () => parseClaudeTranscript(file, id) });
    }
  }
  return out;
}

// ---------------------------------------------------------------- Codex

export function parseCodexRollout(file: string, id: string): ParsedSession | null {
  const rows = readJsonl(file);
  const s: ParsedSession = { harness: "codex", id, title: "", cwd: "", branch: "", startedAt: "", lastAt: "", prompts: [], files: [], lastReply: "", interactive: true };
  const eventPrompts: string[] = [];
  const itemPrompts: string[] = [];
  let eventReply = "";
  let itemReply = "";
  for (const o of rows) {
    if (!o || typeof o !== "object") continue;
    const ts = isoOf(o.timestamp);
    if (ts) {
      if (!s.startedAt) s.startedAt = ts;
      s.lastAt = ts;
    }
    const p = o.payload ?? {};
    if (o.type === "session_meta") {
      if (typeof p.cwd === "string") s.cwd = p.cwd;
      if (typeof p.git?.branch === "string") s.branch = p.git.branch;
      if (p.timestamp) s.startedAt = isoOf(p.timestamp) || s.startedAt;
      if (p.source === "exec" || /exec/.test(String(p.originator ?? ""))) s.interactive = false;
    } else if (o.type === "event_msg") {
      if (p.type === "user_message" && typeof p.message === "string") {
        const t = cleanPrompt(p.message);
        if (t) eventPrompts.push(t);
      } else if (p.type === "agent_message" && typeof p.message === "string" && p.message.trim()) {
        eventReply = p.message.trim();
      } else if (p.type === "task_complete" && typeof p.last_agent_message === "string" && p.last_agent_message.trim()) {
        eventReply = p.last_agent_message.trim();
      }
    } else if (o.type === "response_item") {
      if (p.type === "message" && p.role === "user") {
        const t = cleanPrompt(textParts(p.content, ["input_text", "text"]).join("\n"));
        if (t) itemPrompts.push(t);
      } else if (p.type === "message" && p.role === "assistant") {
        const t = textParts(p.content, ["output_text", "text"]).join("\n").trim();
        if (t) itemReply = t;
      } else if (p.type === "function_call" || p.type === "custom_tool_call") {
        const input = typeof p.input === "string" ? p.input : typeof p.arguments === "string" ? p.arguments : "";
        for (const m of input.matchAll(PATCH_FILE_RE)) pushFile(s.files, m[1]);
      }
    }
  }
  s.prompts = eventPrompts.length ? eventPrompts : itemPrompts;
  s.lastReply = eventReply || itemReply;
  return s;
}

function codexCandidates(dir: string, sinceMs: number): Candidate[] {
  const root = join(dir, "sessions");
  if (!existsSync(root)) return [];
  const out: Candidate[] = [];
  const walk = (d: string, depth: number) => {
    let ents;
    try {
      ents = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      const full = join(d, e.name);
      if (e.isDirectory() && depth < 3) walk(full, depth + 1);
      else if (e.isFile() && /^rollout-.*\.jsonl$/.test(e.name)) {
        const st = statSync(full);
        if (st.mtimeMs < sinceMs) continue;
        const id = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(e.name)?.[1] ?? e.name.slice(0, -6);
        out.push({ harness: "codex", id, sig: `${st.mtimeMs}:${st.size}`, lastMs: st.mtimeMs, parse: () => parseCodexRollout(full, id) });
      }
    }
  };
  walk(root, 0);
  return out;
}

// ---------------------------------------------------------------- Hermes

/** Interactive Hermes sources. cron, subagent and oneshot runs are not conversations. */
export const HERMES_SOURCES = ["local", "desktop", "gui", "cli", "tui", "telegram", "acp", "slack", "discord"];

function hermesContent(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const t = raw.trim();
  if (t.startsWith("[")) {
    try {
      return textParts(JSON.parse(t), ["text", "input_text"]).join("\n");
    } catch {
      /* plain text that starts with [ */
    }
  }
  return raw;
}

function hermesCandidates(dir: string, sinceMs: number): Candidate[] {
  const dbPath = join(dir, "state.db");
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return [];
  }
  let rows: any[] = [];
  try {
    db.exec("PRAGMA busy_timeout=2000");
    const marks = HERMES_SOURCES.map(() => "?").join(",");
    rows = db
      .prepare(
        `SELECT id, title, cwd, git_branch, started_at, ended_at, message_count,
                COALESCE(last_activity_at, ended_at, started_at) AS last_at
         FROM sessions WHERE source IN (${marks}) AND COALESCE(last_activity_at, ended_at, started_at) >= ?`,
      )
      .all(...HERMES_SOURCES, sinceMs / 1000) as any[];
  } catch {
    rows = [];
  } finally {
    db.close();
  }
  return rows.map((r) => ({
    harness: "hermes" as const,
    id: String(r.id),
    sig: `${r.message_count}:${r.last_at}`,
    lastMs: Number(r.last_at) * 1000,
    parse: () => parseHermesSession(dbPath, r),
  }));
}

function parseHermesSession(dbPath: string, r: any): ParsedSession | null {
  const s: ParsedSession = {
    harness: "hermes", id: String(r.id), title: typeof r.title === "string" ? r.title : "", cwd: r.cwd ?? "", branch: r.git_branch ?? "",
    startedAt: isoOf(r.started_at), lastAt: isoOf(r.last_at), prompts: [], files: [], lastReply: "", interactive: true,
  };
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=2000");
    const msgs = db.prepare("SELECT role, content, tool_calls FROM messages WHERE session_id = ? AND active = 1 ORDER BY id").all(s.id) as any[];
    for (const m of msgs) {
      if (m.role === "user") {
        const t = cleanPrompt(hermesContent(m.content));
        if (t) s.prompts.push(t);
      } else if (m.role === "assistant") {
        const t = hermesContent(m.content).trim();
        if (t) s.lastReply = t;
        if (typeof m.tool_calls === "string" && m.tool_calls) {
          try {
            for (const c of JSON.parse(m.tool_calls)) {
              const name = c?.function?.name;
              if (!["write_file", "patch", "edit_file"].includes(name)) continue;
              const args = typeof c.function.arguments === "string" ? JSON.parse(c.function.arguments) : c.function.arguments;
              pushFile(s.files, args?.path ?? args?.file_path);
              if (typeof args?.patch === "string") for (const mm of args.patch.matchAll(PATCH_FILE_RE)) pushFile(s.files, mm[1]);
            }
          } catch {
            /* unparsable tool call */
          }
        }
      }
    }
  } finally {
    db.close();
  }
  return s;
}

// ---------------------------------------------------------------- digest

/**
 * Worth keeping: anything a person typed into. Scripted runs (`claude -p`, `codex exec`,
 * delegations) only when they went back and forth or changed a file.
 */
export function isMeaningful(s: ParsedSession): boolean {
  if (!s.prompts.length || AUTOMATED_RE.test(s.prompts[0])) return false;
  if (s.interactive) return true;
  return s.prompts.length >= 2 || s.files.length >= 1;
}

const TEMP_PREFIXES = ["/private/var/folders/", "/var/folders/", "/tmp/", "/private/tmp/"];

function readIgnore(root: string): string[] {
  const p = join(root, "capture.ignore");
  if (!existsSync(p)) return [];
  return readFileSync(p, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => (l.startsWith("~/") ? join(homedir(), l.slice(2)) : l));
}

function ignored(cwd: string, ignore: string[]): boolean {
  if (!cwd) return false;
  const tmp = tmpdir();
  if (TEMP_PREFIXES.some((p) => cwd.startsWith(p)) || cwd.startsWith(tmp + "/")) return true;
  return ignore.some((p) => cwd === p || cwd.startsWith(p.endsWith("/") ? p : p + "/"));
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "session"
  );
}

function tildify(p: string): string {
  const h = homedir();
  return p === h ? "~" : p.startsWith(h + "/") ? `~${p.slice(h.length)}` : p;
}

export function projectOf(cwd: string): string {
  if (!cwd || cwd === homedir()) return "";
  const base = cwd.split("/").filter(Boolean).pop() ?? "";
  return /^(\..*|scratch-.*|tmp.*|desktop|documents|downloads|projects|code|dev|src|work|repos)$/i.test(base) ? "" : base;
}

function redactAll(text: string, sc: Scrubber): string {
  let t = sc.scrub(text).text;
  for (const re of TOKEN_PATTERNS) t = t.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), REDACTED);
  return t;
}

export function renderDigest(s: ParsedSession, sc: Scrubber): { rel: string; text: string } {
  const label = HARNESS_LABEL[s.harness] ?? s.harness;
  const first = s.prompts[0] ?? "";
  const topic = redactAll(oneLine(s.title || first, 70), sc);
  const title = `${label}: ${topic}`;
  const date = (s.startedAt || s.lastAt || new Date().toISOString()).slice(0, 10);
  const project = projectOf(s.cwd);
  const rel = `sessions/${date}-${s.harness}-${slug(topic)}-${s.id.replace(/[^A-Za-z0-9]/g, "").slice(-8)}.md`;
  const meta: Record<string, unknown> = {
    title,
    type: "session",
    tags: ["session", s.harness, ...(project ? [slug(project)] : [])],
    date,
    source: s.harness,
    session_id: s.id,
    cwd: s.cwd,
    updated: s.lastAt || s.startedAt,
  };
  const n = s.prompts.length;
  let picked: { i: number; t: string }[] = s.prompts.map((t, i) => ({ i, t }));
  if (n > CAPTURE_LIMITS.maxPrompts) picked = [...picked.slice(0, 3), ...picked.slice(n - (CAPTURE_LIMITS.maxPrompts - 3))];
  const lines: string[] = [];
  lines.push(`# ${title}`, "");
  const span = s.startedAt && s.lastAt ? `${s.startedAt.slice(0, 16).replace("T", " ")} to ${s.lastAt.slice(0, 16).replace("T", " ")} UTC` : "";
  lines.push(
    `Captured automatically by Switchboard from a ${label} session${s.cwd ? ` in \`${tildify(s.cwd)}\`` : ""}${s.branch ? ` (branch \`${s.branch}\`)` : ""}. ${span ? `${span}, ` : ""}${n} prompt(s).`,
    "",
    "## What was asked",
    "",
  );
  let prev = -1;
  for (const p of picked) {
    if (prev !== -1 && p.i !== prev + 1) lines.push(`- … ${p.i - prev - 1} more prompt(s) …`);
    lines.push(`${p.i + 1}. ${oneLine(p.t, CAPTURE_LIMITS.promptChars)}`);
    prev = p.i;
  }
  if (s.files.length) {
    lines.push("", "## Files changed", "");
    for (const f of s.files.slice(0, CAPTURE_LIMITS.maxFiles)) lines.push(`- \`${tildify(f)}\``);
    if (s.files.length > CAPTURE_LIMITS.maxFiles) lines.push(`- … and ${s.files.length - CAPTURE_LIMITS.maxFiles} more`);
  }
  if (s.lastReply) {
    const r = s.lastReply.length > CAPTURE_LIMITS.replyChars ? `${s.lastReply.slice(0, CAPTURE_LIMITS.replyChars)}…` : s.lastReply;
    lines.push("", "## Where it ended", "", ...r.trim().split("\n").map((l) => `> ${l}`));
  }
  const body = redactAll(lines.join("\n"), sc);
  return { rel, text: `---\n${YAML.stringify(meta).trimEnd()}\n---\n\n${body.trimEnd()}\n` };
}

// ---------------------------------------------------------------- state + run

/** Bump when what gets captured, or how it renders, changes: every session is re-evaluated once. */
const CAPTURE_RULES = 3;

interface StateEntry {
  sig: string;
  path: string | null;
}

interface CaptureState {
  version: 1;
  sessions: Record<string, StateEntry>;
}

function statePath(root: string): string {
  return join(homePaths(root).state, "capture-state.json");
}

function loadState(root: string): CaptureState {
  try {
    const s = JSON.parse(readFileSync(statePath(root), "utf8"));
    if (s?.version === 1 && s.sessions && typeof s.sessions === "object") return s;
  } catch {
    /* first run or corrupt: start over (captures are idempotent) */
  }
  return { version: 1, sessions: {} };
}

function saveState(root: string, s: CaptureState): void {
  const p = statePath(root);
  mkdirSync(homePaths(root).state, { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
  renameSync(tmp, p);
}

export interface CaptureOptions {
  sources?: CaptureSources;
  scrubber?: Scrubber;
  /** Only sessions whose last activity is newer than this. Default: 7 days ago. */
  sinceMs?: number;
  /** Skip sessions active more recently than this (they are still going). Default 0. */
  minIdleMs?: number;
  /** Never capture these session ids (the session asking for context). */
  excludeIds?: string[];
  /** Capture just this one session, ignoring the window and idle rules. */
  only?: { harness: string; id: string };
  /** Stop starting new parses after this many ms; the rest wait for the next run. */
  budgetMs?: number;
  harnesses?: readonly string[];
  now?: number;
}

export interface CaptureResult {
  scanned: number;
  written: string[];
  removed: string[];
  skipped: number;
  deferred: number;
}

export function captureSessions(root: string, opts: CaptureOptions = {}): CaptureResult {
  const t0 = Date.now();
  const now = opts.now ?? t0;
  const src = opts.sources ?? defaultSources();
  const sc = opts.scrubber ?? new Scrubber([]);
  const since = opts.only ? 0 : opts.sinceMs ?? now - CAPTURE_LIMITS.windowMs;
  const wanted = new Set(opts.only ? [opts.only.harness] : opts.harnesses ?? CAPTURE_HARNESSES);
  const exclude = new Set(opts.excludeIds ?? []);
  const ignore = readIgnore(root);
  const memDir = homePaths(root).memory;
  const state = loadState(root);
  const res: CaptureResult = { scanned: 0, written: [], removed: [], skipped: 0, deferred: 0 };
  const cands: Candidate[] = [];
  if (wanted.has("claude-code")) cands.push(...claudeCandidates(src.claudeDir, since));
  if (wanted.has("codex")) cands.push(...codexCandidates(src.codexDir, since));
  if (wanted.has("hermes")) cands.push(...hermesCandidates(src.hermesDir, since));
  if (wanted.has("cursor") && src.cursorDir) cands.push(...cursorCandidates(src.cursorDir, since));
  cands.sort((a, b) => b.lastMs - a.lastMs);
  let dirty = false;
  for (const c of cands) {
    if (opts.only && c.id !== opts.only.id) continue;
    if (exclude.has(c.id)) continue;
    res.scanned++;
    const key = `${c.harness}:${c.id}`;
    const prev = state.sessions[key];
    const sig = `${CAPTURE_RULES}|${c.sig}`;
    if (prev && prev.sig === sig) continue;
    if (!opts.only && opts.minIdleMs && now - c.lastMs < opts.minIdleMs) continue;
    if (opts.budgetMs !== undefined && Date.now() - t0 > opts.budgetMs) {
      res.deferred++;
      continue;
    }
    let parsed: ParsedSession | null = null;
    try {
      parsed = c.parse();
    } catch {
      parsed = null;
    }
    let path: string | null = null;
    if (parsed && isMeaningful(parsed) && !ignored(parsed.cwd, ignore)) {
      const d = renderDigest(parsed, sc);
      mkdirSync(join(memDir, "sessions"), { recursive: true });
      const full = join(memDir, d.rel);
      const cur = existsSync(full) ? readFileSync(full, "utf8") : null;
      if (cur !== d.text) {
        writeFileSync(full, d.text, { mode: 0o644 });
        res.written.push(d.rel);
      }
      path = d.rel;
    } else {
      res.skipped++;
    }
    if (prev?.path && prev.path !== path) {
      try {
        unlinkSync(join(memDir, prev.path));
        res.removed.push(prev.path);
      } catch {
        /* already gone */
      }
    }
    state.sessions[key] = { sig, path };
    dirty = true;
  }
  if (dirty) saveState(root, state);
  return res;
}

// ---------------------------------------------------------------- reading digests back

export interface DigestInfo {
  path: string;
  title: string;
  harness: string;
  sessionId: string;
  cwd: string;
  updated: string;
  ended: string;
  prompts: number;
}

/** Every session note, most recently active first. */
export function listDigests(root: string): DigestInfo[] {
  const dir = join(homePaths(root).memory, "sessions");
  if (!existsSync(dir)) return [];
  const out: DigestInfo[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".md")) continue;
    const full = join(dir, name);
    let text: string;
    try {
      text = readFileSync(full, "utf8");
    } catch {
      continue;
    }
    const { meta, body } = splitFrontmatter(text);
    if (meta.type !== "session") continue;
    const ended = /## Where it ended\n\n((?:> .*\n?)+)/.exec(body)?.[1].replace(/^> /gm, "") ?? "";
    out.push({
      path: relative(homePaths(root).memory, full),
      title: String(meta.title ?? name),
      harness: String(meta.source ?? ""),
      sessionId: String(meta.session_id ?? ""),
      cwd: String(meta.cwd ?? ""),
      updated: meta.updated instanceof Date ? meta.updated.toISOString() : String(meta.updated ?? meta.date ?? ""),
      ended: ended.trim(),
      prompts: Number(/(\d+) prompt\(s\)\./.exec(body)?.[1] ?? 0),
    });
  }
  return out.sort((a, b) => b.updated.localeCompare(a.updated));
}
