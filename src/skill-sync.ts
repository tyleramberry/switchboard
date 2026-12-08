import {
  closeSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import YAML from "yaml";
import { homePaths } from "./home.js";
import { SKILL_NAME } from "./skills.js";
import { splitFrontmatter } from "./memory.js";
import { loadManifest } from "./manifest.js";
import { createStore } from "./secrets/index.js";
import { Scrubber, TOKEN_PATTERNS } from "./scrub.js";
import { healSkillLinks, linkedSkillDirs } from "./context.js";
import type { Switchboard } from "./server.js";
import type { SubmitInput } from "./inbox.js";
import type { AuditEvent } from "./audit.js";

/**
 * Two-way skill sync between Home/skills and each harness's own skills folder.
 *
 * A real skill folder in a harness dir is imported into Home and replaced by a symlink to it
 * (the original is moved to .switchboard/skill-backups/). Per (harness, skill) the content hash
 * both sides agreed on at the last sync tells who changed since: only the harness -> import,
 * only Home -> link, both -> the newer copy wins, the loser is backed up and one Inbox card asks
 * which to keep (the answer is applied on the next sync).
 *
 * Folders that hold local data (dot entries like `.runs/`, or extra files Home never had on first
 * contact, e.g. `people.md`) and folders inside a git repo stay real folders and are synced file
 * by file ("mirror"), so personal data never enters Home and a git-tracked tree is not rewritten.
 */

export type SkillLayout = "flat" | "nested";

export interface SkillLocation {
  harness: string;
  dir: string;
  /** flat: <dir>/<skill>/SKILL.md; nested: <dir>/<category>/<skill>/SKILL.md (Hermes). */
  layout: SkillLayout;
}

/** Harness skill dirs with a category level. Flat dirs come from `linkedSkillDirs()`. */
export const NESTED_SKILL_DIRS: Record<string, (env: NodeJS.ProcessEnv) => string> = {
  hermes: (env) => join(env.HERMES_HOME || join(homedir(), ".hermes"), "skills"),
};

export function skillSyncLocations(env: NodeJS.ProcessEnv = process.env): SkillLocation[] {
  return [
    ...Object.entries(linkedSkillDirs(env)).map(([harness, dir]) => ({ harness, dir, layout: "flat" as const })),
    ...Object.entries(NESTED_SKILL_DIRS).map(([harness, f]) => ({ harness, dir: f(env), layout: "nested" as const })),
  ];
}

type Side = "harness" | "home";
type Mode = "link" | "mirror";

export type SkillActionKind = "import" | "link" | "mirror" | "conflict" | "refuse" | "keep" | "decision";

export interface SkillAction {
  kind: SkillActionKind;
  harness: string;
  name: string;
  /** The skill folder inside the harness dir. */
  path: string;
  mode: Mode;
  reason: string;
  /** conflict: which copy won; decision: which copy the card chose. */
  winner?: Side;
  /** Top-level entries of the harness folder that stay out of Home. */
  local?: string[];
  card?: string;
  /** decision: backup folder whose skill files go back into Home. */
  restore?: string;
  /** Hash both sides agree on once the action is applied. */
  base?: string;
  error?: string;
}

export interface SkippedSkill {
  harness: string;
  name: string;
  path: string;
  reason: string;
}

export interface LocationInfo {
  harness: string;
  dir: string;
  wired: boolean;
  /** Git work tree that contains the dir (folders there are mirrored, never linked). */
  gitRepo?: string;
  linked: number;
  inSync: number;
}

export interface SkillSyncReport {
  dryRun: boolean;
  busy: boolean;
  truncated: boolean;
  locations: LocationInfo[];
  actions: SkillAction[];
  skipped: SkippedSkill[];
  pending: Pending[];
  healed: Record<string, string[]>;
  backups: string | null;
  errors: string[];
}

interface Pending {
  card: string;
  harness: string;
  name: string;
  winner: Side;
  options: Record<string, Side | "merge">;
  /** Backup of the losing copy. */
  backup: string;
  at: string;
}

interface SyncState {
  version: 1;
  base: Record<string, Record<string, string>>;
  local: Record<string, Record<string, string[]>>;
  pending: Pending[];
}

export interface SyncDeps {
  root: string;
  leakReason(text: string): Promise<string | null>;
  cardStatus(id: string): { status: "open" | "resolved" | "missing"; decision?: string | null };
  submitCard?(input: SubmitInput): Promise<{ id: string }>;
  audit?(ev: AuditEvent): Promise<void>;
}

export interface SyncOptions {
  dryRun?: boolean;
  env?: NodeJS.ProcessEnv;
  locations?: SkillLocation[];
  /** Stop planning new skills after this long (the SessionStart hook passes a small budget). */
  budgetMs?: number;
  now?: number;
}

const MAX_SCAN_BYTES = 1024 * 1024;
const LOCK_STALE_MS = 120_000;

function statePath(root: string): string {
  return join(homePaths(root).state, "skill-sync.json");
}

function loadState(root: string): SyncState {
  try {
    const s = JSON.parse(readFileSync(statePath(root), "utf8"));
    if (s && s.version === 1) return { version: 1, base: s.base ?? {}, local: s.local ?? {}, pending: Array.isArray(s.pending) ? s.pending : [] };
  } catch {
    /* first run */
  }
  return { version: 1, base: {}, local: {}, pending: [] };
}

function saveState(root: string, s: SyncState): void {
  mkdirSync(homePaths(root).state, { recursive: true });
  const p = statePath(root);
  const tmp = `${p}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  renameSync(tmp, p);
}

function lstatOrNull(p: string) {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
}

function readOrNull(p: string): string | null {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function linksIntoHome(link: string, home: string): boolean {
  try {
    return dirname(resolve(dirname(link), readlinkSync(link))) === home;
  } catch {
    return false;
  }
}

function tilde(p: string): string {
  const h = homedir();
  return p.startsWith(h + "/") ? `~${p.slice(h.length)}` : p;
}

/** Only touch a harness dir that `switchboard setup` already pointed at this Home. */
function isWired(root: string, loc: SkillLocation): boolean {
  if (!existsSync(loc.dir)) return false;
  const home = resolve(root, "skills");
  if (loc.layout === "nested") {
    try {
      const dirs = YAML.parse(readOrNull(join(dirname(loc.dir), "config.yaml")) ?? "")?.skills?.external_dirs;
      return Array.isArray(dirs) && dirs.some((d) => typeof d === "string" && resolve(d.replace(/^~(?=\/)/, homedir())) === home);
    } catch {
      return false;
    }
  }
  return readdirSync(loc.dir).some((n) => lstatOrNull(join(loc.dir, n))?.isSymbolicLink() && linksIntoHome(join(loc.dir, n), home));
}

function gitRepoOf(dir: string): string | undefined {
  let d: string;
  try {
    d = realpathSync(dir);
  } catch {
    return undefined;
  }
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return undefined;
    d = up;
  }
}

/**
 * Names Hermes ships or installs from its hub, never user-created: `.bundled_manifest`
 * ("name:hash" lines), `.curator_suppressed` (pruned built-ins) and `.hub/lock.json`.
 */
export function hermesManagedNames(skillsDir: string): Set<string> {
  const out = new Set<string>();
  for (const f of [".bundled_manifest", ".curator_suppressed"]) {
    for (const line of (readOrNull(join(skillsDir, f)) ?? "").split(/\r?\n/)) {
      const n = line.split(":", 1)[0].trim();
      if (n && !n.startsWith("#")) out.add(n);
    }
  }
  try {
    const lock = JSON.parse(readFileSync(join(skillsDir, ".hub", "lock.json"), "utf8"));
    for (const [k, v] of Object.entries(lock?.installed ?? {})) {
      out.add(k);
      const p = (v as { install_path?: unknown })?.install_path;
      if (typeof p === "string" && p.trim()) out.add(basename(p));
    }
  } catch {
    /* no hub installs */
  }
  return out;
}

/**
 * Names the Hermes source checkout ships now (`skills/`, `optional-skills/`) or ever shipped (its
 * git history): built-ins Hermes later dropped stay on disk but leave `.bundled_manifest`.
 * The git walk takes seconds, so it is cached per checkout HEAD; `compute: false` returns null
 * instead of walking (the SessionStart hook leaves that to autopilot).
 */
export function hermesShippedNames(hermesHome: string, cacheFile: string, opts: { compute: boolean; write: boolean }): Set<string> | null {
  const src = join(hermesHome, "hermes-agent");
  const out = new Set<string>();
  const walk = (d: string, depth: number) => {
    for (const e of lstatOrNull(d)?.isDirectory() ? readdirSync(d, { withFileTypes: true }) : []) {
      if (!e.isDirectory() || alwaysLocal(e.name)) continue;
      if (existsSync(join(d, e.name, "SKILL.md"))) out.add(e.name);
      else if (depth < 3) walk(join(d, e.name), depth + 1);
    }
  };
  walk(join(src, "skills"), 0);
  walk(join(src, "optional-skills"), 0);
  if (!existsSync(join(src, ".git"))) return out;
  const head = spawnSync("git", ["-C", src, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 5000 }).stdout?.trim();
  let cached: { head?: string; names?: string[] } = {};
  try {
    cached = JSON.parse(readFileSync(cacheFile, "utf8"));
  } catch {
    /* no cache yet */
  }
  let names = head && cached.head === head && Array.isArray(cached.names) ? cached.names : null;
  if (!names) {
    if (!opts.compute) return null;
    const r = spawnSync("git", ["-C", src, "log", "--all", "--format=", "--name-only", "--", "skills", "optional-skills"], {
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) return out;
    names = [...new Set(r.stdout.split("\n").filter((l) => l.endsWith("/SKILL.md")).map((l) => basename(dirname(l))))].sort();
    if (opts.write && head) {
      mkdirSync(dirname(cacheFile), { recursive: true });
      writeFileSync(cacheFile, JSON.stringify({ head, names }));
    }
  }
  for (const n of names) out.add(n);
  return out;
}

function frontmatterName(skillMd: string): string | undefined {
  try {
    const n = splitFrontmatter(readFileSync(skillMd, "utf8").slice(0, 4000)).meta.name;
    return typeof n === "string" ? n : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- content

/** Runtime files that are never part of a skill's shared content. */
function alwaysLocal(name: string): boolean {
  return name.startsWith(".") || name === "__pycache__" || name === "node_modules";
}

interface Content {
  dir: string;
  files: Map<string, string>;
  hash: string;
  mtime: number;
  /** Top-level local-only entries present in the folder (excluding .DS_Store). */
  local: string[];
}

function readContent(dir: string, localTops: Set<string>): Content {
  const files = new Map<string, string>();
  const local: string[] = [];
  let mtime = 0;
  const walk = (d: string, rel: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (alwaysLocal(e.name) || (!rel && localTops.has(e.name))) {
        if (!rel && e.name !== ".DS_Store") local.push(e.name);
        continue;
      }
      const f = join(d, e.name);
      if (e.isDirectory()) walk(f, r);
      else if (e.isFile()) {
        files.set(r, createHash("sha256").update(readFileSync(f)).digest("hex"));
        mtime = Math.max(mtime, statSync(f).mtimeMs);
      }
    }
  };
  walk(dir, "");
  const h = createHash("sha256");
  for (const [r, fh] of [...files].sort(([a], [b]) => a.localeCompare(b))) h.update(`${r}\0${fh}\n`);
  return { dir, files, hash: h.digest("hex"), mtime, local };
}

async function leakOf(deps: SyncDeps, c: Content): Promise<string | null> {
  const parts: string[] = [];
  for (const rel of c.files.keys()) {
    const f = join(c.dir, rel);
    if (statSync(f).size > MAX_SCAN_BYTES) return `refused: ${rel} is too large to scan for secrets (over ${MAX_SCAN_BYTES / 1024 / 1024} MB)`;
    parts.push(readFileSync(f, "utf8"));
  }
  const reason = await deps.leakReason(parts.join("\n"));
  return reason ? `refused: ${reason}` : null;
}

/** Make `dst`'s skill files exactly `src`'s (local-only entries in `dst` are left alone). */
function writeSkillFiles(src: Content, dst: string, dstLocal: Set<string>): void {
  mkdirSync(dst, { recursive: true });
  const cur = readContent(dst, dstLocal);
  for (const rel of cur.files.keys()) if (!src.files.has(rel)) unlinkSync(join(dst, rel));
  for (const rel of src.files.keys()) {
    if (cur.files.get(rel) === src.files.get(rel)) continue;
    const to = join(dst, rel);
    mkdirSync(dirname(to), { recursive: true });
    if (lstatOrNull(to)?.isSymbolicLink()) unlinkSync(to);
    cpSync(join(src.dir, rel), to, { preserveTimestamps: true });
  }
}

function freshPath(p: string): string {
  let q = p;
  for (let i = 2; existsSync(q); i++) q = `${p}-${i}`;
  return q;
}

/** Move (or copy, across volumes) a folder into the backup tree. */
function moveToBackup(from: string, to: string, keep: boolean): void {
  mkdirSync(dirname(to), { recursive: true });
  if (!keep) {
    try {
      renameSync(from, to);
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
    }
  }
  cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  if (!keep) rmSync(from, { recursive: true, force: true });
}

// ---------------------------------------------------------------- planning

interface Entry {
  loc: SkillLocation;
  name: string;
  path: string;
}

function scanLocation(loc: SkillLocation, home: string, info: LocationInfo, skipped: SkippedSkill[], managed: Set<string>): Entry[] {
  const out: Entry[] = [];
  const skip = (name: string, path: string, reason: string) => skipped.push({ harness: loc.harness, name, path, reason });
  /** Returns true when `p` is a plain folder without SKILL.md (a Hermes category). */
  const consider = (p: string, name: string, nested: boolean): boolean => {
    const st = lstatOrNull(p);
    if (!st) return false;
    if (st.isSymbolicLink()) {
      if (linksIntoHome(p, home)) info.linked++;
      else skip(name, p, "symlink managed by something else");
      return false;
    }
    if (!st.isDirectory()) return false;
    const md = join(p, "SKILL.md");
    if (!lstatOrNull(md)?.isFile()) {
      if (nested) return true;
      skip(name, p, "not a skill (no SKILL.md)");
    } else if (managed.has(name) || managed.has(frontmatterName(md) ?? "")) skip(name, p, "bundled, hub-installed or shipped by Hermes");
    else if (!SKILL_NAME.test(name)) skip(name, p, "folder name is not a valid skill name");
    else out.push({ loc, name, path: p });
    return false;
  };
  const names = (d: string) => readdirSync(d).filter((n) => !alwaysLocal(n)).sort();
  const walk = (d: string, depth: number) => {
    for (const n of names(d)) {
      const p = join(d, n);
      if (consider(p, n, loc.layout === "nested" && depth < 3)) walk(p, depth + 1);
    }
  };
  walk(loc.dir, 0);
  return out;
}

function changes(r: SkillSyncReport): SkillAction[] {
  return r.actions.filter((a) => a.kind !== "keep");
}

async function plan(deps: SyncDeps, state: SyncState, opts: SyncOptions, r: SkillSyncReport): Promise<void> {
  const root = deps.root;
  const home = resolve(root, "skills");
  const start = Date.now();
  const virtualHome = new Map<string, Content | null | "blocked">();
  const homeContent = (name: string): Content | null | "blocked" => {
    if (virtualHome.has(name)) return virtualHome.get(name)!;
    const p = join(home, name);
    const st = lstatOrNull(p);
    let c: Content | null | "blocked" = null;
    if (st && (st.isSymbolicLink() || !st.isDirectory())) c = "blocked";
    else if (st && lstatOrNull(join(p, "SKILL.md"))?.isFile()) c = readContent(p, new Set());
    virtualHome.set(name, c);
    return c;
  };
  const base = (h: string, n: string) => state.base[h]?.[n];

  for (const p of [...state.pending]) {
    const st = deps.cardStatus(p.card);
    const a: SkillAction = { kind: "decision", harness: p.harness, name: p.name, path: "", mode: "link", card: p.card, reason: "" };
    if (st.status === "open") continue;
    if (st.status === "missing") {
      r.actions.push({ ...a, reason: `conflict card no longer exists; nothing to apply` });
      continue;
    }
    const choice = p.options[String(st.decision ?? "")] ?? "merge";
    if (choice === "merge") a.reason = "you chose to merge by hand; nothing changed";
    else if (choice === p.winner) a.reason = `you kept the ${choice === "home" ? "Home" : p.harness} version (already in place)`;
    else {
      const c = existsSync(join(p.backup, "SKILL.md")) ? readContent(p.backup, new Set(state.local[p.harness]?.[p.name] ?? [])) : null;
      if (!c) {
        r.actions.push({ ...a, reason: `backup ${tilde(p.backup)} is missing; nothing to restore` });
        continue;
      }
      const leak = await leakOf(deps, c);
      if (leak) {
        r.actions.push({ ...a, kind: "refuse", reason: leak });
        continue;
      }
      a.winner = choice;
      a.restore = p.backup;
      a.reason = `you chose the ${choice === "home" ? "Home" : p.harness} version; restoring it into Home from the backup`;
      virtualHome.set(p.name, c);
    }
    r.actions.push(a);
  }

  for (const loc of opts.locations ?? skillSyncLocations(opts.env)) {
    const info: LocationInfo = { harness: loc.harness, dir: loc.dir, wired: isWired(root, loc), linked: 0, inSync: 0 };
    r.locations.push(info);
    if (!info.wired) continue;
    info.gitRepo = gitRepoOf(loc.dir);
    let managed = new Set<string>();
    if (loc.layout === "nested") {
      const cache = join(homePaths(root).state, "hermes-shipped-skills.json");
      const shipped = hermesShippedNames(dirname(loc.dir), cache, { compute: opts.budgetMs === undefined, write: !opts.dryRun });
      if (!shipped) {
        r.truncated = true;
        continue;
      }
      managed = new Set([...hermesManagedNames(loc.dir), ...shipped]);
    }
    for (const e of scanLocation(loc, home, info, r.skipped, managed)) {
      if (opts.budgetMs !== undefined && Date.now() - start > opts.budgetMs) {
        r.truncated = true;
        return;
      }
      const h = loc.harness;
      const n = e.name;
      let localTops = new Set(state.local[h]?.[n] ?? []);
      let H = readContent(e.path, localTops);
      const M = homeContent(n);
      const B = base(h, n);
      const act = (kind: SkillActionKind, reason: string, extra: Partial<SkillAction> = {}): SkillAction => {
        const mode: Mode = H.local.length || info.gitRepo ? "mirror" : "link";
        const a: SkillAction = { kind, harness: h, name: n, path: e.path, mode, reason, ...(H.local.length ? { local: H.local } : {}), ...extra };
        r.actions.push(a);
        return a;
      };
      if (M === "blocked") {
        r.skipped.push({ harness: h, name: n, path: e.path, reason: "Home copy is not a plain folder" });
        continue;
      }
      if (M === null) {
        if (B && B === H.hash) {
          info.inSync++;
          continue;
        }
        const leak = await leakOf(deps, H);
        if (leak) act("refuse", leak);
        else {
          act("import", B ? `changed in ${h} after it was removed from Home` : `new skill in ${h}`, { base: H.hash });
          virtualHome.set(n, H);
        }
        continue;
      }
      if (H.hash === M.hash) {
        if (!H.local.length && !info.gitRepo) act("link", "identical copy", { base: H.hash });
        else if (B !== H.hash) act("keep", "in sync", { base: H.hash });
        else info.inSync++;
        continue;
      }
      if (B && B === M.hash) {
        const leak = await leakOf(deps, H);
        if (leak) act("refuse", leak);
        else {
          act("import", `edited in ${h}`, { base: H.hash });
          virtualHome.set(n, H);
        }
        continue;
      }
      if (B && B === H.hash) {
        const a = act("link", "Home has a newer edit", { base: M.hash });
        if (a.mode === "mirror") a.kind = "mirror";
        continue;
      }
      if (!B) {
        const extras = [...H.files.keys()].filter((f) => !M.files.has(f));
        const homeTops = new Set([...M.files.keys()].map((f) => f.split("/")[0]));
        const tops = [...new Set(extras.map((f) => f.split("/")[0]))];
        const sameShared = [...M.files].every(([f, fh]) => H.files.get(f) === fh);
        if (extras.length && sameShared && tops.every((t) => !homeTops.has(t))) {
          localTops = new Set([...localTops, ...tops]);
          H = readContent(e.path, localTops);
          (state.local[h] ??= {})[n] = [...localTops].sort();
          act("keep", `in sync; local-only files stay out of Home: ${tops.join(", ")}`, { base: H.hash });
          continue;
        }
      }
      const winner: Side = H.mtime > M.mtime ? "harness" : "home";
      if (winner === "harness") {
        const leak = await leakOf(deps, H);
        if (leak) {
          act("refuse", `${leak} (both copies changed; Home kept)`);
          continue;
        }
        virtualHome.set(n, H);
      }
      const why = B ? "both copies changed since the last sync" : "copies differ and were never synced";
      act("conflict", `${why}; the newer ${winner === "home" ? "Home" : h} copy wins`, { winner, base: winner === "home" ? M.hash : H.hash });
    }
  }
}

// ---------------------------------------------------------------- apply

function conflictCard(a: SkillAction, backupRel: string, when: number): { input: SubmitInput; options: Record<string, Side | "merge"> } {
  const label = (s: Side) => (s === "home" ? "Keep the Home version" : `Keep the ${a.harness} version`);
  const order: Side[] = a.winner === "home" ? ["home", "harness"] : ["harness", "home"];
  return {
    input: {
      title: `Skill conflict: ${a.name} (${a.harness} vs Home)`.slice(0, 100),
      summary:
        `Both the ${a.harness} copy and the Home copy of skill "${a.name}" changed since the last sync. ` +
        `Switchboard kept the newer ${a.winner === "home" ? "Home" : a.harness} version (edited ${new Date(when).toISOString().slice(0, 16)}Z) ` +
        `and backed up the other at ${backupRel}. Your choice is applied on the next sync.`.slice(0, 600),
      options: [label(order[0]), label(order[1]), "I'll merge them myself"],
      harness: "switchboard",
      project: "skills",
      priority: "p2",
      blockingCount: 0,
    },
    options: { "1": order[0], "2": order[1], "3": "merge" },
  };
}

function acquireLock(root: string): (() => void) | null {
  const p = join(homePaths(root).state, "skill-sync.lock");
  mkdirSync(dirname(p), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      closeSync(openSync(p, "wx"));
      return () => rmSync(p, { force: true });
    } catch {
      const st = lstatOrNull(p);
      if (st && Date.now() - st.mtimeMs > LOCK_STALE_MS) rmSync(p, { force: true });
      else return null;
    }
  }
  return null;
}

async function applyAction(deps: SyncDeps, state: SyncState, a: SkillAction, backupDir: string, r: SkillSyncReport): Promise<boolean> {
  const home = join(resolve(deps.root, "skills"), a.name);
  const localTops = new Set([...(state.local[a.harness]?.[a.name] ?? []), ...(a.local ?? [])]);
  const homeBackup = freshPath(join(backupDir, "home", a.name));
  const harnessBackup = freshPath(join(backupDir, a.harness, a.name));
  const backupHome = () => {
    if (existsSync(home)) moveToBackup(home, homeBackup, true);
  };
  const linkHarness = () => {
    moveToBackup(a.path, harnessBackup, false);
    try {
      symlinkSync(home, a.path);
    } catch (e) {
      renameSync(harnessBackup, a.path);
      throw e;
    }
  };
  const mirrorHarness = () => {
    moveToBackup(a.path, harnessBackup, true);
    writeSkillFiles(readContent(home, new Set()), a.path, localTops);
  };
  const toHome = (srcDir: string) => {
    const src = readContent(srcDir, localTops);
    backupHome();
    writeSkillFiles(src, home, new Set());
  };

  switch (a.kind) {
    case "keep":
    case "refuse":
      break;
    case "import":
      toHome(a.path);
      if (a.mode === "link") linkHarness();
      break;
    case "link":
      linkHarness();
      break;
    case "mirror":
      mirrorHarness();
      break;
    case "decision":
      if (a.restore) toHome(a.restore);
      state.pending = state.pending.filter((p) => p.card !== a.card);
      return true;
    case "conflict": {
      let loser: string;
      if (a.winner === "harness") {
        toHome(a.path);
        loser = homeBackup;
        if (a.mode === "link") linkHarness();
      } else {
        loser = harnessBackup;
        if (a.mode === "link") linkHarness();
        else mirrorHarness();
      }
      const existing = state.pending.find((p) => p.harness === a.harness && p.name === a.name);
      if (existing && deps.cardStatus(existing.card).status === "open") {
        Object.assign(existing, { winner: a.winner, backup: loser, at: new Date().toISOString() });
        a.card = existing.card;
      } else if (deps.submitCard) {
        const { input, options } = conflictCard(a, tilde(loser), readContent(home, new Set()).mtime);
        try {
          const card = await deps.submitCard(input);
          a.card = card.id;
          state.pending = state.pending.filter((p) => !(p.harness === a.harness && p.name === a.name));
          state.pending.push({ card: card.id, harness: a.harness, name: a.name, winner: a.winner!, options, backup: loser, at: new Date().toISOString() });
        } catch (e) {
          r.errors.push(`${a.harness}/${a.name}: could not open the conflict card: ${(e as Error).message}`);
        }
      }
      break;
    }
  }
  if (a.base) (state.base[a.harness] ??= {})[a.name] = a.base;
  if (a.local) (state.local[a.harness] ??= {})[a.name] = [...new Set([...(state.local[a.harness]?.[a.name] ?? []), ...a.local])].sort();
  return a.kind !== "keep" && a.kind !== "refuse";
}

/** Plan (and unless dryRun, apply) one two-way sync pass over every wired harness skills dir. */
export async function syncSkills(deps: SyncDeps, opts: SyncOptions = {}): Promise<SkillSyncReport> {
  const r: SkillSyncReport = { dryRun: !!opts.dryRun, busy: false, truncated: false, locations: [], actions: [], skipped: [], pending: [], healed: {}, backups: null, errors: [] };
  const env = opts.env ?? process.env;
  if (/^(0|off|false|no)$/i.test(env.SWITCHBOARD_SKILL_SYNC ?? "")) return r;
  const release = opts.dryRun ? () => {} : acquireLock(deps.root);
  if (!release) {
    r.busy = true;
    return r;
  }
  try {
    const planned = loadState(deps.root);
    await plan(deps, planned, { ...opts, env }, r);
    if (opts.dryRun) {
      r.pending = planned.pending;
      return r;
    }
    const state = loadState(deps.root);
    const stamp = new Date(opts.now ?? Date.now()).toISOString().replace(/[:.]/g, "-");
    const backupDir = join(homePaths(deps.root).state, "skill-backups", stamp);
    let homeChanged = false;
    for (const a of r.actions) {
      try {
        const changed = await applyAction(deps, state, a, backupDir, r);
        if (changed && (a.kind === "import" || a.kind === "decision" || (a.kind === "conflict" && a.winner === "harness"))) homeChanged = true;
        if (a.kind !== "keep") {
          await deps.audit?.({
            action: "skill_sync",
            outcome: a.kind === "refuse" ? "denied" : "ok",
            harness: a.harness,
            target: a.name,
            summary: `${a.kind}${a.mode === "mirror" ? " (mirror)" : ""}: ${a.reason}`,
          });
        }
      } catch (e) {
        a.error = (e as Error).message;
        r.errors.push(`${a.harness}/${a.name}: ${a.error}`);
      }
    }
    if (r.actions.length) saveState(deps.root, state);
    if (existsSync(backupDir)) r.backups = backupDir;
    if (homeChanged) {
      const flat = new Set((opts.locations ?? skillSyncLocations(env)).filter((l) => l.layout === "flat").map((l) => l.dir));
      for (const loc of r.locations) {
        if (!loc.wired || !flat.has(loc.dir)) continue;
        const healed = healSkillLinks(deps.root, loc.dir);
        if (healed.added.length) r.healed[loc.harness] = healed.added;
      }
    }
    r.pending = state.pending;
    return r;
  } finally {
    release();
  }
}

// ---------------------------------------------------------------- deps

function leakReasonWith(sc: Scrubber, text: string): string | null {
  if (sc.contains(text)) return "content contains a stored secret value (or an encoding of one)";
  for (const re of TOKEN_PATTERNS) if (re.test(text)) return `content matches a credential pattern (${re.source.slice(0, 24)}…)`;
  return null;
}

/** Deps backed by a live Switchboard (cards, audit). The scrubber is built once per pass. */
export function switchboardDeps(sb: Switchboard): SyncDeps {
  let sc: Scrubber | null = null;
  return {
    root: sb.opts.root,
    leakReason: async (t) => leakReasonWith((sc ??= await sb.scrubber()), t),
    cardStatus: (id) => {
      try {
        const c = sb.inbox.get(id);
        return { status: c.status, decision: c.decision };
      } catch {
        return { status: "missing" };
      }
    },
    submitCard: (input) => sb.inboxSubmit(input),
    audit: (ev) => sb.recordAudit(ev),
  };
}

/** Deps that never write to Home (dry run, status): no SQLite opened for writing, no audit. */
export async function readOnlyDeps(root: string, env: NodeJS.ProcessEnv = process.env): Promise<SyncDeps> {
  const values: string[] = [];
  try {
    for (const s of loadManifest(homePaths(root).manifest).secrets) {
      try {
        const v = await createStore(s.store, env).get({ name: s.name, service: s.service, account: s.account });
        if (v) values.push(v);
      } catch {
        /* backend unavailable: nothing to scrub for it */
      }
    }
  } catch {
    /* no manifest: credential patterns still apply */
  }
  const sc = new Scrubber(values);
  const db = homePaths(root).inboxDb;
  return {
    root,
    leakReason: async (t) => leakReasonWith(sc, t),
    cardStatus: (id) => {
      if (!existsSync(db)) return { status: "missing" };
      const d = new DatabaseSync(db, { readOnly: true });
      try {
        const row = d.prepare("SELECT status, decision FROM inbox_cards WHERE id = ?").get(id) as { status: string; decision: string | null } | undefined;
        return row ? { status: row.status === "resolved" ? "resolved" : "open", decision: row.decision } : { status: "missing" };
      } finally {
        d.close();
      }
    },
  };
}

/** SessionStart: one budgeted pass. Returns a line for the injected context ("" if nothing). Never throws. */
export async function skillSyncHook(sb: Switchboard, env: NodeJS.ProcessEnv | undefined, budgetMs: number): Promise<string> {
  try {
    const r = await syncSkills(switchboardDeps(sb), { env, budgetMs });
    const imported = r.actions.filter((a) => !a.error && (a.kind === "import" || (a.kind === "conflict" && a.winner === "harness")));
    const conflicts = r.actions.filter((a) => a.kind === "conflict" && a.card);
    const parts: string[] = [];
    if (imported.length) parts.push(`Switchboard imported ${imported.length} skill(s) edited in a harness into the shared Home: ${imported.map((a) => `${a.name} (from ${a.harness})`).join(", ")}.`);
    if (conflicts.length) parts.push(`${conflicts.length} skill conflict(s) await a decision in the Switchboard Inbox.`);
    return parts.join(" ");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- CLI

const VERB: Record<SkillActionKind, string> = {
  import: "import",
  link: "link",
  mirror: "mirror",
  conflict: "conflict",
  refuse: "refuse",
  keep: "keep",
  decision: "decision",
};

function describe(a: SkillAction): string {
  const where = a.path ? tilde(a.path) : "";
  const tail =
    a.kind === "import"
      ? a.mode === "link"
        ? "copy into Home, replace the folder with a link"
        : "copy skill files into Home, keep the folder"
      : a.kind === "link"
        ? "replace the folder with a link to Home"
        : a.kind === "mirror"
          ? "copy Home's skill files into the folder"
          : a.kind === "conflict"
            ? `${a.winner === "home" ? "Home" : a.harness} wins, loser backed up, Inbox card${a.card ? ` ${a.card}` : ""}`
            : a.kind === "decision"
              ? `card ${a.card}`
              : "";
  const local = a.local?.length ? ` [local-only: ${a.local.join(", ")}]` : "";
  return `  ${VERB[a.kind].padEnd(9)} ${a.harness.padEnd(12)} ${a.name.padEnd(28)} ${a.reason}${tail ? `; ${tail}` : ""}${local}${where ? `\n            ${where}` : ""}${a.error ? `\n            FAILED: ${a.error}` : ""}`;
}

function printReport(r: SkillSyncReport, status: boolean): void {
  for (const l of r.locations) {
    console.log(
      `${l.harness.padEnd(12)} ${tilde(l.dir)}  ${l.wired ? `${l.linked} linked, ${l.inSync} folder(s) in sync${l.gitRepo ? `, inside git repo ${tilde(l.gitRepo)} (mirrored, never linked)` : ""}` : "not wired to this Home (run switchboard setup); skipped"}`,
    );
  }
  const shown = status ? changes(r) : r.actions;
  if (shown.length) {
    console.log(`\n${r.dryRun ? "would do" : "did"}:`);
    for (const a of shown) console.log(describe(a));
  }
  const byReason = new Map<string, SkippedSkill[]>();
  for (const s of r.skipped) byReason.set(s.reason, [...(byReason.get(s.reason) ?? []), s]);
  if (byReason.size) {
    console.log("\nskipped:");
    for (const [reason, list] of byReason) {
      const names = list.map((s) => `${s.harness}:${s.name}`);
      console.log(`  ${reason} (${list.length}): ${names.length > 12 ? `${names.slice(0, 12).join(", ")}, …` : names.join(", ")}`);
    }
  }
  if (r.pending.length) {
    console.log("\nconflict cards awaiting a decision:");
    for (const p of r.pending) console.log(`  ${p.card}  ${p.harness}/${p.name}  (kept ${p.winner === "home" ? "Home" : p.harness}; other copy at ${tilde(p.backup)})`);
  }
  if (r.backups) console.log(`\nbackups: ${tilde(r.backups)}`);
  for (const e of r.errors) console.log(`error: ${e}`);
  if (r.truncated) console.log("\n(time budget reached; the rest runs on the next pass)");
  const n = changes(r).length;
  console.log(`\n${r.busy ? "another sync is running; nothing done" : n ? `${n} change(s)${r.dryRun ? " planned (dry run, nothing changed)" : ""}` : "no changes: skills are in sync"}`);
}

/** `switchboard skills sync [--dry-run] [--json]` and `switchboard skills status [--json]`. */
export async function skillsCli(root: string, args: string[], sb?: () => Switchboard): Promise<number> {
  const sub = args.shift();
  const json = args.includes("--json");
  const dryRun = sub === "status" || args.includes("--dry-run");
  if (sub !== "sync" && sub !== "status") {
    console.error("usage: switchboard skills sync [--dry-run] [--json] | switchboard skills status [--json]");
    return 2;
  }
  if (!existsSync(homePaths(root).agents)) throw new Error(`Home not initialised at ${root}; run \`switchboard init\` first`);
  let live: Switchboard | undefined;
  try {
    const deps = dryRun || !sb ? await readOnlyDeps(root) : switchboardDeps((live = sb()));
    const r = await syncSkills(deps, { dryRun });
    if (json) console.log(JSON.stringify(r, null, 2));
    else printReport(r, sub === "status");
    return r.errors.length ? 1 : 0;
  } finally {
    live?.close();
  }
}
