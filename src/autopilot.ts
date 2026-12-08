import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homePaths } from "./home.js";
import { Switchboard } from "./server.js";
import { captureSessions, defaultSources } from "./capture.js";
import { healSkillLinks, linkedSkillDirs } from "./context.js";
import { isGitRepo, syncRun, syncStatus } from "./sync.js";
import { switchboardDeps, syncSkills } from "./skill-sync.js";
import { unifiedDiff, readOrNull } from "./installers/common.js";
import { reconcileQuietly, ReconcileReport } from "./dispatch.js";

/**
 * Autopilot: the background pass that keeps Home current without anyone asking.
 * Every run captures idle sessions from every harness, re-links new shared skills, records
 * decided MySI rating cards from the Inbox, and syncs
 * Home with its git remote (when one is configured). launchd runs it every 10 minutes.
 */

export const AUTOPILOT_LABEL = "com.switchboard.autopilot";
/** A session counts as idle (safe to capture as a whole) after this long without activity. */
export const AUTOPILOT_IDLE_MS = 2 * 60_000;

export interface AutopilotResult {
  captured: string[];
  removed: string[];
  skills: Record<string, string[]>;
  /** Two-way skill sync: `<kind> <harness>/<skill>` per change, plus errors. */
  skillSync: { changes: string[]; errors: string[] };
  sync: { ran: boolean; ok: boolean; pushed: boolean; detail?: string };
  /** MySI Inbox cards turned into ratings, and runs ranked into memory/ this pass. */
  mysi: { recorded: number; ranked: string[]; error?: string };
  /** Background to-do dispatches reported back this pass (null when none were open). */
  dispatch?: ReconcileReport | null;
}

export async function autopilotRun(root: string, opts: { sync?: boolean; env?: NodeJS.ProcessEnv } = {}): Promise<AutopilotResult> {
  const sb = new Switchboard({ root });
  const res: AutopilotResult = { captured: [], removed: [], skills: {}, skillSync: { changes: [], errors: [] }, sync: { ran: false, ok: true, pushed: false }, mysi: { recorded: 0, ranked: [] } };
  try {
    const cap = captureSessions(root, { sources: defaultSources(opts.env), scrubber: await sb.scrubber(), minIdleMs: AUTOPILOT_IDLE_MS });
    res.captured = cap.written;
    res.removed = cap.removed;
    try {
      const ss = await syncSkills(switchboardDeps(sb), { env: opts.env });
      res.skillSync = { changes: ss.actions.filter((a) => a.kind !== "keep" && !a.error).map((a) => `${a.kind} ${a.harness}/${a.name}`), errors: ss.errors };
    } catch (e) {
      res.skillSync.errors.push((e as Error).message);
    }
    for (const [h, dir] of Object.entries(linkedSkillDirs(opts.env))) {
      const healed = healSkillLinks(root, dir);
      if (healed.added.length || healed.removed.length) res.skills[h] = [...healed.added.map((s) => `+${s}`), ...healed.removed.map((s) => `-${s}`)];
    }
    if (cap.written.length) {
      await sb.recordAudit({ action: "session_capture", outcome: "ok", harness: "autopilot", summary: `${cap.written.length} session note(s) captured` });
    }
    try {
      const swept = await sb.mysiSweepInbox();
      res.mysi = { recorded: swept.recorded.length, ranked: swept.ranked.map((r) => r.memoryPath ?? r.runId) };
    } catch (e) {
      res.mysi.error = (e as Error).message.slice(0, 300);
    }
  } finally {
    sb.close();
  }
  res.dispatch = await reconcileQuietly(root);
  if (opts.sync !== false && isGitRepo(root) && syncStatus(root).remoteUrl) {
    const r = await syncRun(root, { message: "switchboard autopilot: sync Home" });
    res.sync = { ran: true, ok: r.ok, pushed: r.pushed, ...(r.detail ? { detail: r.detail } : {}) };
  }
  return res;
}

function logLine(root: string, r: AutopilotResult): void {
  const p = join(homePaths(root).state, "autopilot.log");
  mkdirSync(dirname(p), { recursive: true });
  const skills = Object.entries(r.skills).map(([h, s]) => `${h}:${s.join(",")}`).join(" ");
  const sync = r.sync.ran ? `sync ${r.sync.ok ? "ok" : `FAILED (${r.sync.detail ?? "see switchboard sync status"})`}${r.sync.pushed ? " pushed" : ""}` : "sync off";
  const ss = r.skillSync.changes.length || r.skillSync.errors.length ? `, skill sync ${r.skillSync.changes.join(",") || "-"}${r.skillSync.errors.length ? ` (${r.skillSync.errors.length} error(s))` : ""}` : "";
  const mysi = r.mysi.error ? `, mysi FAILED (${r.mysi.error})` : r.mysi.recorded || r.mysi.ranked.length ? `, mysi ${r.mysi.recorded} rated${r.mysi.ranked.length ? ` ranked ${r.mysi.ranked.join(",")}` : ""}` : "";
  const d = r.dispatch;
  const dispatch = d ? `, dispatch finished ${d.finished} lost ${d.lost} decisions ${d.decisions} started ${d.started}` : "";
  appendFileSync(p, `${new Date().toISOString()} captured ${r.captured.length}, removed ${r.removed.length}${skills ? `, skills ${skills}` : ""}${ss}${mysi}${dispatch}, ${sync}\n`);
}

// ---------------------------------------------------------------- launchd

function cliPath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "cli.js");
}

export function plistPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${AUTOPILOT_LABEL}.plist`);
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderPlist(root: string, intervalSec: number): string {
  const log = join(homePaths(root).state, "autopilot.stderr.log");
  const args = [process.execPath, cliPath(), "auto"].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${AUTOPILOT_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>SWITCHBOARD_HOME</key>
    <string>${xml(root)}</string>
    <key>PATH</key>
    <string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string>
  </dict>
  <key>StartInterval</key>
  <integer>${intervalSec}</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardOutPath</key>
  <string>${xml(log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(log)}</string>
</dict>
</plist>
`;
}

/** `switchboard setup autopilot [--dry-run] [--interval S] [--uninstall]` */
export function runAutopilotSetup(opts: { root: string; dryRun: boolean; intervalSec?: number; uninstall?: boolean; log: (s: string) => void }): number {
  const { log } = opts;
  const p = plistPath();
  const domain = `gui/${userInfo().uid}`;
  log(`switchboard setup autopilot${opts.dryRun ? " (dry run)" : ""}  [tested]`);
  if (opts.uninstall) {
    log(`- launchd job ${AUTOPILOT_LABEL} (${p})`);
    if (opts.dryRun) return 0;
    spawnSync("/bin/launchctl", ["bootout", `${domain}/${AUTOPILOT_LABEL}`], { stdio: "ignore" });
    if (existsSync(p)) unlinkSync(p);
    log("removed");
    return 0;
  }
  const interval = opts.intervalSec ?? 600;
  if (!Number.isInteger(interval) || interval < 60) throw new Error("--interval must be an integer of at least 60 seconds");
  const before = readOrNull(p);
  const after = renderPlist(opts.root, interval);
  log(`note: every ${interval}s: capture idle sessions, re-link new skills, sync Home (if it has a git remote)`);
  log(`note: log: ${join(homePaths(opts.root).state, "autopilot.log")}`);
  if (before === after) log("plist unchanged");
  else log(unifiedDiff(p, before, after).trimEnd());
  if (opts.dryRun) return 0;
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, after);
  spawnSync("/bin/launchctl", ["bootout", `${domain}/${AUTOPILOT_LABEL}`], { stdio: "ignore" });
  const r = spawnSync("/bin/launchctl", ["bootstrap", domain, p], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`launchctl bootstrap failed: ${(r.stderr || r.stdout).trim()}`);
  log(`loaded: ${AUTOPILOT_LABEL} (runs now, then every ${interval}s)`);
  return 0;
}

/** `switchboard auto [--no-sync] [--json]`: one autopilot pass. */
export async function autoCli(root: string, args: string[]): Promise<number> {
  if (!existsSync(homePaths(root).agents)) throw new Error(`Home not initialised at ${root}; run \`switchboard init\` first`);
  const r = await autopilotRun(root, { sync: !args.includes("--no-sync") });
  logLine(root, r);
  if (args.includes("--json")) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(`captured ${r.captured.length} session note(s)${r.captured.length ? `:\n  ${r.captured.join("\n  ")}` : ""}`);
    for (const [h, s] of Object.entries(r.skills)) console.log(`skills ${h}: ${s.join(", ")}`);
    if (r.mysi.recorded || r.mysi.ranked.length || r.mysi.error) {
      console.log(r.mysi.error ? `mysi: failed: ${r.mysi.error}` : `mysi: ${r.mysi.recorded} rating(s) recorded${r.mysi.ranked.length ? `, ranked: ${r.mysi.ranked.join(", ")}` : ""}`);
    }
    for (const c of r.skillSync.changes) console.log(`skill sync: ${c}`);
    for (const e of r.skillSync.errors) console.log(`skill sync error: ${e}`);
    console.log(r.sync.ran ? `sync: ${r.sync.ok ? "ok" : `failed: ${r.sync.detail ?? ""}`}${r.sync.pushed ? " (pushed)" : ""}` : "sync: not run (no git remote, or --no-sync)");
  }
  return r.sync.ran && !r.sync.ok ? 1 : 0;
}

/** Whether the autopilot job is installed (for doctor/UI-style status lines). */
export function autopilotInstalled(): boolean {
  return existsSync(plistPath()) && readFileSync(plistPath(), "utf8").includes(AUTOPILOT_LABEL);
}
