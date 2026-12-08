/**
 * The Inbox that wakes agents.
 *
 * - Hooks record the most recent session per harness (and its starting folder) in
 *   .switchboard/harness-sessions.json, so `inbox submit` can tag a card with the session that asked.
 * - Deciding a card with a session resumes that session headlessly, in a detached
 *   `switchboard inbox wake-run <id>` process, with the decision as the next user message. The
 *   resumed turn's reply (scrubbed, truncated) and any failure land on the card.
 * - A Stop hook turns a final reply that ends by asking Tyler to choose or confirm into a card.
 *
 * Preferences live in Home's `switchboard.json` (synced with Home): `{"inbox": {"autoAsk": true,
 * "wake": true, "wakeTimeoutSec": 1200}}`.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { homePaths } from "./home.js";
import { InboxCard, LIMITS, SESSION_ID_RE } from "./inbox.js";
import { childEnv, runChild } from "./delegate.js";
import { REDACTED, TOKEN_PATTERNS } from "./scrub.js";
import { projectOf } from "./capture.js";
import type { Switchboard } from "./server.js";

// ---------------------------------------------------------------- preferences

export interface InboxPrefs {
  /** Stop hooks turn a closing question into a card. */
  autoAsk: boolean;
  /** Deciding a card resumes the session that asked. */
  wake: boolean;
  wakeTimeoutSec: number;
}

export const DEFAULT_PREFS: InboxPrefs = { autoAsk: true, wake: true, wakeTimeoutSec: 1200 };

export function prefsPath(root: string): string {
  return join(root, "switchboard.json");
}

function readConfig(root: string): any {
  try {
    const j = JSON.parse(readFileSync(prefsPath(root), "utf8"));
    return j && typeof j === "object" && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

export function loadPrefs(root: string): InboxPrefs {
  const i = readConfig(root).inbox ?? {};
  const t = Number(i.wakeTimeoutSec);
  return {
    autoAsk: i.autoAsk !== false,
    wake: i.wake !== false,
    wakeTimeoutSec: Number.isFinite(t) && t >= 10 && t <= 3600 ? Math.floor(t) : DEFAULT_PREFS.wakeTimeoutSec,
  };
}

export function savePrefs(root: string, patch: Partial<InboxPrefs>): InboxPrefs {
  const cfg = readConfig(root);
  cfg.inbox = { ...loadPrefs(root), ...(cfg.inbox ?? {}), ...patch };
  writeFileSync(prefsPath(root), JSON.stringify(cfg, null, 2) + "\n", { mode: 0o644 });
  return loadPrefs(root);
}

// ---------------------------------------------------------------- session registry

/** Harness names the resume adapters know, keyed by what agents tend to pass as `--harness`. */
export function harnessKey(h: string): string {
  const n = String(h ?? "").toLowerCase();
  return n === "claude" || n === "claudecode" ? "claude-code" : n;
}

/** Env vars each harness sets for the commands its agent runs (checked live, Dec 2026). */
export const SESSION_ENV: Record<string, string[]> = {
  "claude-code": ["CLAUDE_CODE_SESSION_ID"],
  codex: ["CODEX_THREAD_ID", "CODEX_SESSION_ID"],
  hermes: ["HERMES_SESSION_ID"],
};

export interface SessionEntry {
  harness: string;
  id: string;
  /** Folder the session started in (first one seen wins: resume must run there). */
  cwd: string;
  at: number;
}

const SESSION_KEEP_MS = 7 * 86_400_000;
const SESSION_MATCH_MS = 24 * 3_600_000;

function sessionsPath(root: string): string {
  return join(homePaths(root).state, "harness-sessions.json");
}

export function loadSessions(root: string): SessionEntry[] {
  try {
    const j = JSON.parse(readFileSync(sessionsPath(root), "utf8"));
    return Array.isArray(j?.sessions) ? j.sessions.filter((s: any) => s && typeof s.id === "string" && typeof s.harness === "string") : [];
  } catch {
    return [];
  }
}

/** Note that a harness session is active. Best effort; never throws. */
export function recordSession(root: string, harness: string, id: string, cwd: string, now = Date.now()): void {
  if (!SESSION_ID_RE.test(id)) return;
  try {
    const all = loadSessions(root).filter((s) => now - s.at <= SESSION_KEEP_MS);
    const cur = all.find((s) => s.harness === harness && s.id === id);
    if (cur) {
      cur.at = now;
      if (!cur.cwd && cwd) cur.cwd = cwd;
    } else all.push({ harness, id, cwd: cwd || "", at: now });
    all.sort((a, b) => b.at - a.at);
    mkdirSync(homePaths(root).state, { recursive: true });
    const p = sessionsPath(root);
    const tmp = `${p}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ sessions: all.slice(0, 200) }), { mode: 0o600 });
    renameSync(tmp, p);
  } catch {
    /* a lost update only costs auto-tagging one card */
  }
}

/** Harnesses report a folder as given (/tmp/x) while process.cwd() is resolved (/private/tmp/x). */
function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Folder a recorded session started in, or "". */
export function sessionCwd(root: string, harness: string, id: string): string {
  const key = harnessKey(harness);
  return loadSessions(root).find((s) => harnessKey(s.harness) === key && s.id === id)?.cwd ?? "";
}

/**
 * The session a shell command inside a harness belongs to: the harness's own session env var
 * first, else the most recent session of that harness in this folder (or a parent folder).
 */
export function resolveSession(
  root: string,
  harness: string,
  opts: { cwd: string; env?: NodeJS.ProcessEnv; now?: number },
): { id: string; cwd: string } | null {
  const key = harnessKey(harness);
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const all = loadSessions(root).filter((s) => harnessKey(s.harness) === key);
  for (const name of SESSION_ENV[key] ?? []) {
    const id = String(env[name] ?? "").trim();
    if (!SESSION_ID_RE.test(id)) continue;
    return { id, cwd: sessionCwd(root, key, id) || opts.cwd };
  }
  const cwd = real(opts.cwd);
  const here = all
    .filter((s) => {
      if (!s.cwd) return false;
      const sc = real(s.cwd);
      return cwd === sc || cwd.startsWith(sc.endsWith("/") ? sc : `${sc}/`);
    })
    .filter((s) => now - s.at <= SESSION_MATCH_MS)
    .sort((a, b) => b.at - a.at || b.cwd.length - a.cwd.length);
  return here.length ? { id: here[0].id, cwd: here[0].cwd } : null;
}

// ---------------------------------------------------------------- resume adapters

export interface Resumer {
  bin: (env: NodeJS.ProcessEnv) => string;
  argv: (bin: string, sessionId: string, prompt: string) => string[];
  /** The resumed turn's final reply from stdout. */
  reply: (stdout: string) => string;
}

/**
 * Headless resume per harness (checked live against claude 2.1.316, codex-cli 0.158.0, Hermes
 * v0.23.6). Each keeps the same session id and appends to the same transcript. Claude and Hermes
 * get no permission flags: the harness's own settings decide, as for `delegate send`. `codex exec`
 * defaults to a read-only sandbox, which would leave the resumed turn unable to do the work, so
 * Codex gets workspace-write (writes only inside the session's folder and temp dirs, no network).
 */
export const RESUMERS: Record<string, Resumer> = {
  "claude-code": {
    bin: (e) => e.SWITCHBOARD_CLAUDE_BIN || "claude",
    argv: (bin, id, prompt) => [bin, "-p", prompt, "--resume", id, "--output-format", "text"],
    reply: (out) => out.trim(),
  },
  codex: {
    bin: (e) => e.SWITCHBOARD_CODEX_BIN || "codex",
    argv: (bin, id, prompt) => [bin, "exec", "resume", "--skip-git-repo-check", "-c", 'sandbox_mode="workspace-write"', id, prompt],
    reply: (out) => out.trim(),
  },
  hermes: {
    bin: (e) => e.SWITCHBOARD_HERMES_BIN || "hermes",
    argv: (bin, id, prompt) => [bin, "chat", "-Q", "--resume", id, "-q", prompt],
    reply: (out) =>
      out
        .split("\n")
        .filter((l) => !/^\s*(Session|session_id):\s*\S+\s*$/.test(l))
        .join("\n")
        .trim(),
  },
};

export function canWake(harness: string): boolean {
  return !!RESUMERS[harnessKey(harness)];
}

/** The resumed session lives under the harness's config dir, so the child must see the same one. */
const CONFIG_DIR_VARS = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "HERMES_HOME"];

export const WAKE_LIMITS = { reply: 4_000, error: 1_000 } as const;

/** The next user message the resumed session receives. */
export function wakePrompt(card: InboxCard): string {
  const picked = card.options.some((o) => o.key === card.decision);
  const lines = [
    `Tyler answered your Switchboard Inbox card "${card.title}" (${card.id}).`,
    picked ? `Decision: ${card.decisionLabel}` : `Decision (his own words): ${card.decisionLabel}`,
  ];
  if (card.feedback) lines.push(`Feedback: ${card.feedback}`);
  lines.push(
    "",
    "Continue the work with this decision. He is not watching this session live: if you need another decision, " +
      "end your reply with one short question and its options, and it will reach his Inbox.",
  );
  return lines.join("\n");
}

function clip(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function redact(sb: { scrub(t: string): { text: string } }, t: string): string {
  let out = sb.scrub(t).text;
  for (const re of TOKEN_PATTERNS) out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), REDACTED);
  return out;
}

function cliPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "cli.js");
}

/**
 * Mark a decided card as waking and start the detached resume. Never throws: a launch failure
 * is recorded on the card.
 */
export function launchWake(sb: Switchboard, card: InboxCard, env: NodeJS.ProcessEnv = process.env): InboxCard {
  if (!card.session || card.status !== "resolved") return card;
  const store = sb.inbox;
  try {
    store.setWake(card.id, { status: "waking", start: true });
    if (!canWake(card.harness)) {
      return store.setWake(card.id, { status: "failed", error: `Switchboard cannot resume ${card.harness} sessions; the agent sees the decision on its next inbox poll` });
    }
    const child = spawn(process.execPath, [cliPath(), "inbox", "wake-run", card.id], {
      cwd: sb.opts.root,
      detached: true,
      stdio: "ignore",
      env: { ...env, SWITCHBOARD_HOME: sb.opts.root },
    });
    child.on("error", () => {
      /* the runner records its own failures; a spawn error is caught below or by reapStaleWakes */
    });
    child.unref();
    return store.get(card.id);
  } catch (e) {
    try {
      return store.setWake(card.id, { status: "failed", error: `could not start the resume: ${(e as Error).message}`.slice(0, WAKE_LIMITS.error) });
    } catch {
      return card;
    }
  }
}

/** Cards stuck in "waking" past the timeout (runner killed, Mac slept through it) become failed. */
export function reapStaleWakes(sb: Switchboard, now = Date.now()): number {
  const limitMs = (loadPrefs(sb.opts.root).wakeTimeoutSec + 300) * 1000;
  let n = 0;
  for (const c of sb.inbox.list("resolved")) {
    if (c.wake?.status !== "waking" || !c.wake.startedAt) continue;
    if (now - Date.parse(c.wake.startedAt) <= limitMs) continue;
    sb.inbox.setWake(c.id, { status: "failed", error: "the background resume stopped without reporting back" });
    n++;
  }
  return n;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Body of `switchboard inbox wake-run <id>`: resume the session and record the outcome. */
export async function runWake(sb: Switchboard, id: string, env: NodeJS.ProcessEnv = process.env): Promise<InboxCard> {
  const root = sb.opts.root;
  let card = sb.inbox.get(id);
  if (!card.session || card.wake?.status !== "waking") return card;
  const harness = harnessKey(card.harness);
  const r = RESUMERS[harness];
  const fail = async (error: string, reply = "") => {
    const c = sb.inbox.setWake(id, { status: "failed", error: clip(error, WAKE_LIMITS.error), reply });
    await sb.recordAudit({ action: "inbox_wake", outcome: "error", harness: card.harness, target: id, error });
    return c;
  };
  if (!r) return fail(`Switchboard cannot resume ${card.harness} sessions`);
  const timeoutMs = loadPrefs(root).wakeTimeoutSec * 1000;
  const deadline = Date.now() + timeoutMs;
  while (sb.inbox.earlierWakes(id).length && Date.now() < deadline) await sleep(envMs(env, 2_000));
  const cwd = card.session.cwd;
  if (!cwd || !existsSync(cwd) || !statSync(cwd).isDirectory()) return fail(`the session's folder is gone: ${cwd || "(none recorded)"}`);
  const sc = await sb.scrubber();
  const prompt = sc.scrub(wakePrompt(card)).text;
  const bin = r.bin(env);
  const argv = r.argv(bin, card.session.id, prompt);
  const dirs: Record<string, string> = {};
  for (const k of CONFIG_DIR_VARS) if (env[k]) dirs[k] = String(env[k]);
  const res = await runChild({ bin: argv[0], args: argv.slice(1) }, { cwd, env: childEnv(env, root, dirs), timeoutMs: Math.max(1_000, deadline - Date.now()) });
  const reply = clip(redact(sc, r.reply(res.out)), WAKE_LIMITS.reply);
  if (res.spawnError) return fail(`could not run ${harness} (${bin}): ${res.spawnError}`);
  if (res.timedOut) return fail(`the resumed turn timed out after ${Math.round(timeoutMs / 1000)}s`, reply);
  if (res.code !== 0) {
    const err = redact(sc, res.err.trim() || res.out.trim()).slice(-WAKE_LIMITS.error);
    return fail(`${harness} exited with code ${res.code}${err ? `: ${err}` : ""}`, reply);
  }
  // The resumed turn's own Stop hook usually opens the follow-up card; this covers harnesses whose hooks are off.
  await autoAskFromStop(sb, harness, { session_id: card.session.id, cwd, last_assistant_message: r.reply(res.out) }).catch(() => null);
  card = sb.inbox.setWake(id, { status: "woken", reply });
  await sb.recordAudit({ action: "inbox_wake", outcome: "ok", harness: card.harness, target: id, summary: `resumed ${harness} session for ${id}` });
  return card;
}

function envMs(env: NodeJS.ProcessEnv, fallback: number): number {
  const n = Number(env.SWITCHBOARD_WAKE_POLL_MS);
  return Number.isFinite(n) && n >= 10 && n <= 60_000 ? n : fallback;
}

// ---------------------------------------------------------------- closing-question detection

export interface DetectedAsk {
  question: string;
  summary: string;
  options: string[];
}

const ITEM_RE = /^(?:\*\*)?(?:\d{1,2}[.)]|\(\d{1,2}\)|[A-Da-d][.)]|[-*•]|Option\s+[A-D1-4]\s*[:.)])(?:\*\*)?\s+(\S.*)$/i;
const ASK_RE =
  /\b(should i|shall i|should we|shall we|do you want|would you like|want me to|like me to|do you prefer|would you prefer|which (?:one|option|approach|way|do you|would you|should)|prefer|ok(?:ay)? (?:to|with|if)|is (?:that|this|it) ok(?:ay)?|sounds? good|good to go|go ahead|proceed|confirm|approve|can i|may i|ready (?:for me )?to|your call|which of these|pick one)\b/i;
const WHICH_RE = /\b(which|what)\b/i;
const CHOICE_RE = /\b(which|prefer|option|choose|pick|one of|or)\b/i;
const NOT_ASK_RE =
  /\b(anything else|any (?:other |more |further )?questions|need anything|help with anything|further (?:help|assistance)|explain|elaborate|more details?|walk you through|clarify|make sense)\b/i;

function plain(s: string): string {
  return s.replace(/^#+\s*/, "").replace(/^>\s*/, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();
}

function itemOf(raw: string): { text: string; sub: boolean } | null {
  const m = ITEM_RE.exec(raw.trim());
  return m ? { text: m[1], sub: /^(?: {2,}|\t)/.test(raw) } : null;
}

/** The line's last question, and whether more sentences follow it on the same line. */
function lastQuestion(line: string): { q: string; trailing: boolean } {
  const t = plain(line);
  const k = t.lastIndexOf("?");
  const rest = k === -1 ? "" : t.slice(k + 1).trim();
  if (k === -1 || rest.length > 160) return { q: "", trailing: false };
  const q = (t.slice(0, k + 1).split(/(?<=[.!?])\s+/).pop() ?? "").trim();
  return { q: /\p{L}/u.test(q) ? q : "", trailing: rest.length > 15 || /[.!?]/.test(rest) };
}

function optionLabel(s: string): string {
  let t = s.trim();
  const bold = /^\*\*(.+?)\*\*/.exec(t);
  if (bold) t = bold[1];
  else {
    const m = /^(.{2,60}?)\s+[—–-]\s+\S/.exec(t) ?? /^([^:]{2,60}):\s+\S/.exec(t);
    if (m) t = m[1];
  }
  return clip(plain(t).replace(/[.;:,]+$/, ""), LIMITS.option);
}

function toOptions(items: string[]): string[] {
  const labels = [...new Set(items.map(optionLabel).filter(Boolean))];
  if (labels.length < 2) return [];
  return labels.length > LIMITS.maxOptions ? [...labels.slice(0, LIMITS.maxOptions - 1), "Something else (say which in feedback)"] : labels;
}

/**
 * A final reply that ends by asking the user to choose or confirm, or null. Conservative: the
 * question must be one of the last lines (only a choice list or one short line may follow), and
 * must read as a decision for the user, not a generic offer of more help.
 */
export function detectAsk(message: string): DetectedAsk | null {
  if (typeof message !== "string") return null;
  const lines = message
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/\r/g, "")
    .split("\n")
    .filter((l) => l.trim())
    .slice(-40);
  let i = lines.length - 1;
  const after: string[] = [];
  let tail = 0;
  while (i >= 0) {
    const it = itemOf(lines[i]);
    if (it) {
      if (!it.sub) after.unshift(it.text);
      i--;
      continue;
    }
    if (lines[i].includes("?")) break;
    if (!after.length && !tail && lines[i].trim().length <= 60) {
      tail++;
      i--;
      continue;
    }
    return null;
  }
  if (i < 0) return null;
  const { q: question, trailing } = lastQuestion(lines[i]);
  if (!question || NOT_ASK_RE.test(question) || (trailing && after.length < 2)) return null;

  let options: string[] = [];
  let contextEnd = i;
  if (after.length >= 2) {
    if (!ASK_RE.test(question) && !WHICH_RE.test(question)) return null;
    options = toOptions(after);
  } else {
    let j = i - 1;
    const before: string[] = [];
    while (j >= 0) {
      const it = itemOf(lines[j]);
      if (!it) break;
      if (!it.sub) before.unshift(it.text);
      j--;
    }
    if (before.length >= 2 && CHOICE_RE.test(question) && (ASK_RE.test(question) || WHICH_RE.test(question))) {
      options = toOptions(before);
      contextEnd = j + 1;
    }
  }
  if (!options.length) {
    if (!ASK_RE.test(question)) return null;
    options = ["Yes", "No"];
  }
  const context: string[] = [];
  for (let k = contextEnd - 1; k >= 0 && context.length < 3; k--) {
    if (itemOf(lines[k])) break;
    context.unshift(plain(lines[k]));
  }
  const summary = clip([...context, plain(lines[i])].join(" ").trim(), LIMITS.summary);
  return { question: clip(question, LIMITS.title), summary: summary || question, options };
}

export interface StopInput {
  session_id?: string;
  cwd?: string;
  last_assistant_message?: string;
  stop_hook_active?: boolean;
}

/**
 * Stop hook: turn a closing question into a card for this session (at most one open card per
 * session). Returns the card, or null when nothing was asked or auto-asking is off.
 */
export async function autoAskFromStop(sb: Switchboard, harness: string, input: StopInput, env: NodeJS.ProcessEnv = process.env): Promise<InboxCard | null> {
  const root = sb.opts.root;
  const sid = typeof input.session_id === "string" ? input.session_id : "";
  if (!sid || !SESSION_ID_RE.test(sid) || input.stop_hook_active || !canWake(harness)) return null;
  if (env.SWITCHBOARD_DELEGATED === "1") return null;
  if (!loadPrefs(root).autoAsk) return null;
  const ask = detectAsk(String(input.last_assistant_message ?? ""));
  if (!ask) return null;
  if (sb.inbox.openForSession(harness, sid).length) return null;
  const cwd = sessionCwd(root, harness, sid) || input.cwd || "";
  const sc = await sb.scrubber();
  const project = projectOf(cwd);
  try {
    return await sb.inboxSubmit({
      title: clip(redact(sc, ask.question), LIMITS.title),
      summary: clip(redact(sc, ask.summary), LIMITS.summary),
      options: ask.options.map((o) => clip(redact(sc, o), LIMITS.option)),
      harness,
      project: /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(project) ? project : undefined,
      sessionId: sid,
      cwd: cwd.startsWith("/") ? cwd : undefined,
      origin: "auto",
    });
  } catch {
    return null;
  }
}
