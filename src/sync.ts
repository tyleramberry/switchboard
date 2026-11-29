import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homePaths } from "./home.js";
import { MemoryStore } from "./memory.js";
import { verifyManifestPin, pinPathFor } from "./manifest.js";
import { Switchboard } from "./server.js";

/**
 * Mac-to-Mac git sync for Switchboard Home.
 *
 * Home (`~/agent-home`) is a git repo whose markdown (memory/, skills/, AGENTS.md,
 * the manifest) is the source of truth. `.switchboard/` holds ephemeral SQLite state
 * and must never be committed. This module makes syncing two Macs safe: every push
 * scans what it is about to commit for stored secrets and credential patterns and
 * REFUSES on a hit, and every pull aborts a conflicted rebase cleanly instead of
 * leaving Home half-merged.
 *
 * Security invariants enforced here:
 * - all child processes are `spawnSync` with `shell: false` and an argv array;
 * - `GIT_TERMINAL_PROMPT=0` + a non-interactive askpass so git can never block on a prompt;
 * - never `--force`, never a shell string;
 * - credential-bearing remote URLs are redacted before they are returned or printed.
 */

/** Files larger than this are not read for the leak scan (Home notes are tiny). */
const MAX_SCAN_BYTES = 20 * 1024 * 1024;

/** Patterns `.gitignore` must contain for a safe Home repo. */
export const REQUIRED_IGNORES = [".switchboard/", "*.db*", ".env", "*.keychain*"];

/** Fixed identity so a commit never fails on a machine with no global git identity. */
const IDENT = ["-c", "user.name=Switchboard Sync", "-c", "user.email=switchboard@localhost", "-c", "commit.gpgsign=false"];

export interface GitRun {
  ok: boolean;
  status: number;
  stdout: string;
  stderr: string;
  error?: string;
}

function runGit(root: string, args: string[]): GitRun {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    shell: false,
    maxBuffer: 64 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_ASKPASS: "echo",
      GIT_PAGER: "cat",
      GIT_EDITOR: "true",
    },
  });
  const err = r.error as (NodeJS.ErrnoException | undefined);
  return {
    ok: !err && r.status === 0,
    status: r.status ?? 1,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? "",
    ...(err ? { error: err.message } : {}),
  };
}

/** Mask userinfo (which may be a token) in a remote URL before it is ever returned. */
export function redactUrl(url: string): string {
  return url.replace(/(\/\/)[^/@\s]+@/, "$1[REDACTED:credentials]@");
}

export function gitAvailable(): boolean {
  const r = spawnSync("git", ["--version"], { encoding: "utf8", shell: false });
  return !r.error && r.status === 0;
}

export function isGitRepo(root: string): boolean {
  if (!existsSync(root)) return false;
  const r = runGit(root, ["rev-parse", "--is-inside-work-tree"]);
  return r.ok && r.stdout.trim() === "true";
}

function headSha(root: string): string | null {
  const r = runGit(root, ["rev-parse", "HEAD"]);
  return r.ok ? r.stdout.trim() : null;
}

function currentBranch(root: string): string | null {
  const r = runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
  return r.ok && r.stdout.trim() ? r.stdout.trim() : null;
}

/** True when the current branch has no commits yet (freshly `git init`ed Home). */
function isUnborn(root: string): boolean {
  return !runGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).ok;
}

/**
 * Safety check for adopting a remote branch on an unborn (commitless) local branch:
 * the local untracked/modified files must be byte-identical to the remote's versions,
 * so that adopting cannot lose any local work.
 */
function localChangesMatchRemote(root: string, branch: string): boolean {
  const files = changedFiles(root);
  if (files.length === 0) return true;
  const target = `origin/${branch}`;
  for (const f of files) {
    const abs = join(root, f);
    if (!existsSync(abs)) return false;
    let local: string;
    try {
      local = readFileSync(abs, "utf8");
    } catch {
      return false;
    }
    const r = runGit(root, ["show", `${target}:${f}`]);
    if (!r.ok) return false;
    if (r.stdout !== local) return false;
  }
  return true;
}

/** Changed (tracked) + untracked path names, relative to root, deduped. */
export function changedFiles(root: string): string[] {
  // -uall expands untracked directories to individual files so every file is scanned.
  const r = runGit(root, ["-c", "core.quotepath=false", "status", "--porcelain", "-uall"]);
  if (!r.ok) return [];
  const out: string[] = [];
  for (const raw of r.stdout.split("\n")) {
    if (!raw) continue;
    const xy = raw.slice(0, 2);
    let p = raw.slice(3);
    if (xy[0] === "R" || xy[1] === "R" || xy[0] === "C" || xy[1] === "C") {
      const arrow = p.indexOf(" -> ");
      if (arrow >= 0) p = p.slice(arrow + 4);
    }
    p = p.replace(/^"(.*)"$/, "$1");
    if (p) out.push(p);
  }
  return [...new Set(out)];
}

function isIgnored(root: string, rel: string): boolean {
  return runGit(root, ["check-ignore", "-q", "--", rel]).ok;
}

function ensureGitignore(root: string): string[] {
  const p = join(root, ".gitignore");
  const existed = existsSync(p);
  const text = existed ? readFileSync(p, "utf8") : "";
  const lines = new Set(text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const added: string[] = [];
  for (const pat of REQUIRED_IGNORES) {
    if (!lines.has(pat)) {
      added.push(pat);
      lines.add(pat);
    }
  }
  if (added.length || !existed) {
    let out = text;
    if (out && !out.endsWith("\n")) out += "\n";
    if (added.length) out += added.join("\n") + "\n";
    writeFileSync(p, out, { mode: 0o644 });
  }
  return added;
}

// ---------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------

export interface SyncStatus {
  root: string;
  gitAvailable: boolean;
  isRepo: boolean;
  remoteUrl: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: string[];
  clean: boolean;
  switchboardIgnored: boolean;
  dbIgnored: boolean;
  manifestPin: { pinned: boolean; ok: boolean; warning?: string };
}

function countAheadBehind(root: string, upstream: string | null): { ahead: number; behind: number } {
  if (!upstream) return { ahead: 0, behind: 0 };
  const r = runGit(root, ["rev-list", "--left-right", "--count", `HEAD...${upstream}`]);
  if (!r.ok) return { ahead: 0, behind: 0 };
  const [a, b] = r.stdout.trim().split(/\s+/);
  return { ahead: Number(a) || 0, behind: Number(b) || 0 };
}

export function syncStatus(root: string): SyncStatus {
  const gitOk = gitAvailable();
  const repo = gitOk && isGitRepo(root);
  const manifestPath = homePaths(root).manifest;

  const manifestPin: SyncStatus["manifestPin"] = { pinned: false, ok: true };
  if (existsSync(manifestPath)) {
    manifestPin.pinned = existsSync(pinPathFor(manifestPath));
    try {
      const w = verifyManifestPin(manifestPath);
      if (w) manifestPin.warning = w;
    } catch (e) {
      manifestPin.ok = false;
      manifestPin.warning = (e as Error).message;
    }
  }

  if (!repo) {
    return {
      root,
      gitAvailable: gitOk,
      isRepo: false,
      remoteUrl: null,
      branch: null,
      upstream: null,
      ahead: 0,
      behind: 0,
      dirty: [],
      clean: true,
      switchboardIgnored: false,
      dbIgnored: false,
      manifestPin,
    };
  }

  const branch = currentBranch(root);
  const remote = runGit(root, ["remote", "get-url", "origin"]);
  const remoteUrl = remote.ok && remote.stdout.trim() ? redactUrl(remote.stdout.trim()) : null;

  let upstream: string | null = null;
  const sym = runGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (sym.ok && sym.stdout.trim()) upstream = sym.stdout.trim();
  else if (branch && runGit(root, ["rev-parse", "--verify", "--quiet", `origin/${branch}`]).ok) upstream = `origin/${branch}`;

  const dirty = changedFiles(root);
  const { ahead, behind } = countAheadBehind(root, upstream);

  return {
    root,
    gitAvailable: gitOk,
    isRepo: true,
    remoteUrl,
    branch,
    upstream,
    ahead,
    behind,
    dirty,
    clean: dirty.length === 0,
    switchboardIgnored: isIgnored(root, ".switchboard/index.db"),
    dbIgnored: isIgnored(root, ".switchboard/index.db-wal"),
    manifestPin,
  };
}

// ---------------------------------------------------------------------------
// init-remote
// ---------------------------------------------------------------------------

export interface InitRemoteResult {
  ok: boolean;
  root: string;
  initialized: boolean;
  remoteUrl: string;
  gitignoreAdded: string[];
}

export function syncInitRemote(root: string, remoteUrl: string): InitRemoteResult {
  if (typeof remoteUrl !== "string" || !remoteUrl.trim()) throw new Error("init-remote needs a remote URL");
  const url = remoteUrl.trim();
  if (url.startsWith("-")) throw new Error("remote URL must not start with '-'");
  if (!gitAvailable()) throw new Error("git is not installed or not on PATH");

  mkdirSync(root, { recursive: true });
  let initialized = false;
  if (!isGitRepo(root)) {
    let r = runGit(root, ["init", "-b", "main"]);
    if (!r.ok) {
      r = runGit(root, ["init"]);
      if (r.ok) runGit(root, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    }
    if (!r.ok) throw new Error(`git init failed: ${r.error ?? r.stderr.trim()}`);
    initialized = true;
  }

  const gitignoreAdded = ensureGitignore(root);

  const existing = runGit(root, ["remote", "get-url", "origin"]);
  if (existing.ok) {
    const set = runGit(root, ["remote", "set-url", "origin", url]);
    if (!set.ok) throw new Error(`git remote set-url failed: ${set.stderr.trim()}`);
  } else {
    const add = runGit(root, ["remote", "add", "origin", url]);
    if (!add.ok) throw new Error(`git remote add failed: ${add.stderr.trim()}`);
  }

  return { ok: true, root, initialized, remoteUrl: redactUrl(url), gitignoreAdded };
}

// ---------------------------------------------------------------------------
// secret / ephemeral-state gate
// ---------------------------------------------------------------------------

export interface ScanLeak {
  file: string;
  reason: string;
}

async function withSb<T>(root: string, sb: Switchboard | undefined, fn: (sb: Switchboard) => Promise<T>): Promise<T> {
  if (sb) return fn(sb);
  const own = new Switchboard({ root });
  try {
    return await fn(own);
  } finally {
    own.close();
  }
}

/**
 * Scan every changed/untracked file with `Switchboard.memoryLeakReason` (stored secret
 * values, all their encodings, and `TOKEN_PATTERNS`). Also refuses any `.switchboard/`
 * path outright: ephemeral SQLite state must never enter git.
 */
export async function scanForLeaks(root: string, files: string[], sb: Switchboard): Promise<ScanLeak[]> {
  const leaks: ScanLeak[] = [];
  for (const f of files) {
    const norm = f.replace(/\\/g, "/");
    if (norm === ".switchboard" || norm.startsWith(".switchboard/")) {
      leaks.push({ file: f, reason: "ephemeral .switchboard/ state must never be committed" });
      continue;
    }
    const abs = join(root, f);
    if (!existsSync(abs)) continue; // deletion: nothing to leak
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (st.size > MAX_SCAN_BYTES) continue;
    let text: string;
    try {
      text = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const reason = await sb.memoryLeakReason(text);
    if (reason) leaks.push({ file: f, reason });
  }
  return leaks;
}

// ---------------------------------------------------------------------------
// stage + commit (the gate), then push
// ---------------------------------------------------------------------------

export interface SyncOpts {
  message?: string;
  /** Borrowed Switchboard (for the leak scan). One is created and closed if omitted. */
  sb?: Switchboard;
}

export interface StageResult {
  ok: boolean;
  refused: boolean;
  leaks: ScanLeak[];
  committed: boolean;
  nothingToCommit: boolean;
  commit: string | null;
  files: string[];
  detail?: string;
}

/** Scan, stage and commit local Home changes. Never pushes; never force. */
export async function stageAndCommit(root: string, opts: SyncOpts = {}): Promise<StageResult> {
  if (!gitAvailable()) {
    return { ok: false, refused: false, leaks: [], committed: false, nothingToCommit: false, commit: null, files: [], detail: "git is not installed or not on PATH" };
  }
  if (!isGitRepo(root)) {
    return { ok: false, refused: false, leaks: [], committed: false, nothingToCommit: false, commit: null, files: [], detail: `not a git repository: ${root} (run \`switchboard sync init-remote <url>\`)` };
  }
  const files = changedFiles(root);
  if (files.length === 0) {
    return { ok: true, refused: false, leaks: [], committed: false, nothingToCommit: true, commit: null, files: [] };
  }
  return withSb(root, opts.sb, async (sb) => {
    const leaks = await scanForLeaks(root, files, sb);
    if (leaks.length) {
      return {
        ok: false,
        refused: true,
        leaks,
        committed: false,
        nothingToCommit: false,
        commit: null,
        files,
        detail: `refused: ${leaks.length} changed file(s) would leak a secret or ephemeral state`,
      };
    }
    const add = runGit(root, ["add", "-A", "--", ...files]);
    if (!add.ok) {
      return { ok: false, refused: false, leaks: [], committed: false, nothingToCommit: false, commit: null, files, detail: `git add failed: ${add.stderr.trim()}` };
    }
    const staged = runGit(root, ["diff", "--cached", "--name-only"]).stdout.split("\n").filter(Boolean);
    if (staged.length === 0) {
      return { ok: true, refused: false, leaks: [], committed: false, nothingToCommit: true, commit: null, files: [] };
    }
    const message = opts.message?.trim() || `switchboard sync ${new Date().toISOString()}`;
    const commit = runGit(root, [...IDENT, "commit", "-m", message]);
    if (!commit.ok) {
      return { ok: false, refused: false, leaks: [], committed: false, nothingToCommit: false, commit: null, files: staged, detail: `git commit failed: ${commit.stderr.trim()}` };
    }
    return { ok: true, refused: false, leaks: [], committed: true, nothingToCommit: false, commit: headSha(root), files: staged };
  });
}

export interface PushUpstreamResult {
  ok: boolean;
  pushed: boolean;
  branch: string | null;
  detail?: string;
}

/** Push the current branch to origin. NEVER `--force`. */
export function pushUpstream(root: string): PushUpstreamResult {
  const branch = currentBranch(root);
  if (!branch) return { ok: false, pushed: false, branch: null, detail: "no branch checked out (detached HEAD)" };
  const r = runGit(root, ["push", "--set-upstream", "origin", branch]);
  const detail = (r.stderr || r.stdout).trim();
  if (!r.ok) return { ok: false, pushed: false, branch, detail };
  return { ok: true, pushed: true, branch, detail };
}

export interface PushResult extends StageResult {
  pushed: boolean;
  branch: string | null;
}

export async function syncPush(root: string, opts: SyncOpts = {}): Promise<PushResult> {
  const staged = await stageAndCommit(root, opts);
  if (!staged.ok) return { ...staged, pushed: false, branch: currentBranch(root) };
  const push = pushUpstream(root);
  return { ...staged, pushed: push.pushed, branch: push.branch, detail: push.ok ? staged.detail : push.detail };
}

// ---------------------------------------------------------------------------
// pull
// ---------------------------------------------------------------------------

export interface PullResult {
  ok: boolean;
  conflict: boolean;
  conflictFiles: string[];
  updated: boolean;
  branch: string | null;
  before: string | null;
  after: string | null;
  memoryIndex: { added: number; updated: number; removed: number } | null;
  manifestPin: string | null;
  detail?: string;
}

function unmergedFiles(root: string): string[] {
  const r = runGit(root, ["diff", "--name-only", "--diff-filter=U"]);
  return r.ok ? r.stdout.split("\n").map((s) => s.trim()).filter(Boolean) : [];
}

/**
 * Fetch and fast-forward or rebase-pull. On conflict, abort the rebase cleanly and
 * return structured conflict info; Home's committed files are never left half-merged.
 * After a successful pull, re-sync the FTS5 index and verify the manifest pin.
 */
export async function syncPull(root: string): Promise<PullResult> {
  const empty: PullResult = { ok: false, conflict: false, conflictFiles: [], updated: false, branch: null, before: null, after: null, memoryIndex: null, manifestPin: null };
  if (!gitAvailable()) return { ...empty, detail: "git is not installed or not on PATH" };
  if (!isGitRepo(root)) return { ...empty, detail: `not a git repository: ${root}` };

  const branch = currentBranch(root);
  if (!branch) return { ...empty, branch: null, detail: "no branch checked out (detached HEAD)" };
  const before = headSha(root);

  const fetch = runGit(root, ["fetch", "--prune", "origin"]);
  if (!fetch.ok) return { ...empty, branch, before, after: before, detail: `git fetch failed: ${fetch.stderr.trim()}` };

  const target = `origin/${branch}`;
  const hasTarget = runGit(root, ["rev-parse", "--verify", "--quiet", target]).ok;
  const unborn = isUnborn(root);

  let ok = true;
  let conflict = false;
  let conflictFiles: string[] = [];
  let detail: string | undefined;

  if (!hasTarget) {
    detail = `no ${target} yet (nothing pushed upstream)`;
  } else if (unborn) {
    // Fresh Home: there is nothing to merge yet. Adopt the remote branch, but only when
    // doing so cannot lose local work (all local files identical to the remote's).
    if (localChangesMatchRemote(root, branch)) {
      const r = runGit(root, ["reset", "--hard", target]);
      if (!r.ok) {
        ok = false;
        detail = r.stderr.trim() || r.stdout.trim();
      }
    } else {
      ok = false;
      detail =
        `local ${branch} has no commits and local files differ from ${target}; ` +
        `refusing to overwrite them. Commit or move them aside first (or run \`switchboard sync push\`).`;
    }
  } else if (runGit(root, ["merge-base", "--is-ancestor", "HEAD", target]).ok) {
    const m = runGit(root, ["merge", "--ff-only", target]);
    if (!m.ok) {
      ok = false;
      detail = m.stderr.trim() || m.stdout.trim();
    }
  } else {
    const p = runGit(root, ["pull", "--rebase", "--autostash", "origin", branch]);
    if (!p.ok) {
      conflictFiles = unmergedFiles(root);
      runGit(root, ["rebase", "--abort"]);
      ok = false;
      conflict = true;
      detail = (p.stderr || p.stdout).trim() || "rebase conflict";
    }
  }

  const after = headSha(root);
  const updated = before !== after;

  let memoryIndex: PullResult["memoryIndex"] = null;
  let manifestPin: string | null = null;
  if (ok && updated) {
    try {
      const ms = new MemoryStore(root);
      memoryIndex = ms.sync();
      ms.close();
    } catch (e) {
      manifestPin = `memory re-index failed: ${(e as Error).message}`;
    }
    try {
      manifestPin = verifyManifestPin(homePaths(root).manifest) ?? null;
    } catch (e) {
      manifestPin = (e as Error).message;
    }
  }

  return { ok, conflict, conflictFiles, updated, branch, before, after, memoryIndex, manifestPin, ...(detail ? { detail } : {}) };
}

// ---------------------------------------------------------------------------
// run (full cycle)
// ---------------------------------------------------------------------------

export interface RunResult {
  ok: boolean;
  refused: boolean;
  leaks: ScanLeak[];
  committed: boolean;
  commit: string | null;
  pull: PullResult | null;
  pushed: boolean;
  branch: string | null;
  detail?: string;
}

/**
 * Full cycle: pre-flight secret scan -> stage/commit local changes -> pull --rebase ->
 * re-index + verify pin -> push (never force).
 */
export async function syncRun(root: string, opts: SyncOpts = {}): Promise<RunResult> {
  const branch0 = currentBranch(root);
  // Joining a fresh Home to an existing remote: adopt the remote state BEFORE making any
  // local commit, otherwise the two Homes' identical scaffold commits would diverge.
  if (branch0 && isUnborn(root) && runGit(root, ["rev-parse", "--verify", "--quiet", `origin/${branch0}`]).ok) {
    const adopted = await syncPull(root);
    if (!adopted.ok) {
      return { ok: false, refused: false, leaks: [], committed: false, commit: null, pull: adopted, pushed: false, branch: branch0, detail: adopted.detail };
    }
  }
  const staged = await stageAndCommit(root, opts);
  const branch = currentBranch(root);
  if (!staged.ok) {
    return { ok: false, refused: staged.refused, leaks: staged.leaks, committed: false, commit: null, pull: null, pushed: false, branch, detail: staged.detail };
  }
  const pull = await syncPull(root);
  if (!pull.ok) {
    return { ok: false, refused: false, leaks: [], committed: staged.committed, commit: staged.commit, pull, pushed: false, branch: pull.branch ?? branch, detail: pull.conflict ? `conflict: ${pull.conflictFiles.join(", ")}` : pull.detail };
  }
  const push = pushUpstream(root);
  return {
    ok: push.ok,
    refused: false,
    leaks: [],
    committed: staged.committed,
    commit: staged.commit,
    pull,
    pushed: push.pushed,
    branch: push.branch ?? branch,
    ...(push.ok ? {} : { detail: push.detail }),
  };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return v;
}

function bool(args: string[], name: string): boolean {
  const i = args.indexOf(name);
  if (i === -1) return false;
  args.splice(i, 1);
  return true;
}

function humanStatus(s: SyncStatus): string {
  if (!s.isRepo) return s.gitAvailable ? `not a git repository: ${s.root}` : "git is not installed or not on PATH";
  const lines = [
    `Home:     ${s.root}`,
    `remote:   ${s.remoteUrl ?? "(none)"}`,
    `branch:   ${s.branch ?? "(detached)"}${s.upstream ? ` -> ${s.upstream}` : ""}`,
    `sync:     ${s.ahead} ahead, ${s.behind} behind`,
    `.switchboard/ gitignored: ${s.switchboardIgnored ? "yes" : "NO"}    *.db* gitignored: ${s.dbIgnored ? "yes" : "NO"}`,
  ];
  lines.push(s.clean ? "working tree: clean" : `dirty (${s.dirty.length}):\n  ${s.dirty.join("\n  ")}`);
  if (s.manifestPin.warning) lines.push(`manifest pin: ${s.manifestPin.pinned ? (s.manifestPin.ok ? "ok" : "MISMATCH") : "not pinned"} — ${s.manifestPin.warning}`);
  return lines.join("\n");
}

export async function syncCli(root: string, args: string[]): Promise<number> {
  const json = bool(args, "--json");
  const first = args[0];
  const sub = first && !first.startsWith("--") ? args.shift()! : "run";
  const message = sub === "push" || sub === "run" ? flag(args, "--message") : undefined;
  const emit = (data: unknown, human: string) => console.log(json ? JSON.stringify(data, null, 2) : human);

  switch (sub) {
    case "status": {
      const s = syncStatus(root);
      emit(s, humanStatus(s));
      return 0;
    }
    case "init-remote": {
      const url = args.shift();
      if (!url || url.startsWith("--")) {
        console.error("sync init-remote needs a remote URL");
        return 2;
      }
      const r = syncInitRemote(root, url);
      emit(r, `remote set: ${r.remoteUrl}${r.initialized ? " (git repo initialized)" : ""}${r.gitignoreAdded.length ? `\ngitignore added: ${r.gitignoreAdded.join(", ")}` : ""}`);
      return 0;
    }
    case "pull": {
      const r = await syncPull(root);
      const human = r.ok
        ? `pulled ${r.branch}${r.updated ? ` (${r.before?.slice(0, 8) ?? ""} -> ${r.after?.slice(0, 8) ?? ""})` : " (already up to date)"}${r.memoryIndex ? `\nmemory index: +${r.memoryIndex.added} ~${r.memoryIndex.updated} -${r.memoryIndex.removed}` : ""}${r.manifestPin ? `\nmanifest pin: ${r.manifestPin}` : ""}`
        : r.conflict
          ? `conflict pulling ${r.branch}; aborted cleanly. Conflicting files:\n  ${r.conflictFiles.join("\n  ") || "(unknown)"}`
          : `pull failed: ${r.detail ?? "unknown error"}`;
      emit(r, human);
      return r.ok ? 0 : 1;
    }
    case "push": {
      const r = await syncPush(root, { message });
      const human = r.refused
        ? `refused: refusing to push — would leak a secret or ephemeral state:\n  ${r.leaks.map((l) => `${l.file}: ${l.reason}`).join("\n  ")}`
        : !r.ok
          ? `push failed: ${r.detail ?? "unknown error"}`
          : `${r.committed ? `committed ${r.commit?.slice(0, 8)} ` : "nothing to commit "}-> ${r.pushed ? `pushed ${r.branch}` : "not pushed"}`;
      emit(r, human);
      return r.ok ? 0 : 1;
    }
    case "run": {
      const r = await syncRun(root, { message });
      const human = r.refused
        ? `refused: refusing to sync — would leak a secret or ephemeral state:\n  ${r.leaks.map((l) => `${l.file}: ${l.reason}`).join("\n  ")}`
        : !r.ok
          ? `sync failed: ${r.detail ?? r.pull?.detail ?? "unknown error"}`
          : `${r.committed ? `committed ${r.commit?.slice(0, 8)} ` : "nothing to commit "}· pull ${r.pull?.updated ? "updated" : "up to date"} · ${r.pushed ? `pushed ${r.branch}` : "not pushed"}`;
      emit(r, human);
      return r.ok ? 0 : 1;
    }
    default:
      console.error(`unknown sync command: ${sub}`);
      return 2;
  }
}
