import { join, dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { existsSync, lstatSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { Plan, LinkChange, SetupOptions, readOrNull, serverCommand, upsertBlock, startHereRule } from "./common.js";

/**
 * Hermes Agent (tested against a temp HERMES_HOME).
 * - config.yaml: mcp_servers.switchboard (stdio) + skills.external_dirs += Home/skills
 *   (external_dirs is read live, so new Home skills show up without re-running setup).
 * - SOUL.md: managed "start here" block. Hermes loads AGENTS.md only from the cwd, while SOUL.md
 *   in HERMES_HOME is loaded in every session, so that is where the global rule goes.
 */
export function planHermes(opts: SetupOptions): Plan {
  const dir = opts.configDir ?? process.env.HERMES_HOME ?? join(homedir(), ".hermes");
  const cfgPath = join(dir, "config.yaml");
  const soulPath = join(dir, "SOUL.md");
  const before = readOrNull(cfgPath);
  const doc = before ? YAML.parseDocument(before) : new YAML.Document({});
  if (doc.errors.length) throw new Error(`cannot parse ${cfgPath}: ${doc.errors[0].message}`);
  if (!doc.contents || !YAML.isMap(doc.contents)) doc.contents = doc.createNode({}) as any;
  const { command, args } = serverCommand();
  const want = { command, args, env: { SWITCHBOARD_HOME: opts.root }, timeout: 60 };
  const cur = doc.getIn(["mcp_servers", "switchboard"]);
  const curJs = cur && YAML.isNode(cur) ? (cur as any).toJSON() : cur;
  if (JSON.stringify(curJs) !== JSON.stringify(want)) doc.setIn(["mcp_servers", "switchboard"], doc.createNode(want));
  const skillsDir = join(opts.root, "skills");
  const ext = doc.getIn(["skills", "external_dirs"]);
  const list: string[] = ext && YAML.isSeq(ext) ? (ext as any).toJSON() : [];
  if (!list.includes(skillsDir)) {
    if (ext && YAML.isSeq(ext)) (ext as YAML.YAMLSeq).add(skillsDir);
    else doc.setIn(["skills", "external_dirs"], doc.createNode([skillsDir]));
  }
  const enabled = doc.getIn(["plugins", "enabled"]);
  const enabledList: string[] = enabled && YAML.isSeq(enabled) ? (enabled as any).toJSON() : [];
  if (!enabledList.includes(HERMES_CONTEXT_PLUGIN_ID)) {
    if (enabled && YAML.isSeq(enabled)) (enabled as YAML.YAMLSeq).add(HERMES_CONTEXT_PLUGIN_ID);
    else doc.setIn(["plugins", "enabled"], doc.createNode([HERMES_CONTEXT_PLUGIN_ID]));
  }
  let after = String(doc);
  if (before !== null && after === before) after = before;
  const soulBefore = readOrNull(soulPath);
  const notes = [`config dir: ${dir}`, "context plugin: injects shared memory each turn and captures the session; restart Hermes to load it"];
  const links: LinkChange[] = [];
  const source = join(repoRoot(), "plugins", "hermes-switchboard-context");
  const dest = join(dir, "plugins", HERMES_CONTEXT_PLUGIN_ID);
  let st;
  try {
    st = lstatSync(dest);
  } catch {
    st = null;
  }
  if (!st) links.push({ link: dest, target: source });
  else if (!(st.isSymbolicLink() && resolve(dirname(dest), readlinkSync(dest)) === source)) {
    notes.push(`${dest} already exists and is not Switchboard's link; left alone`);
  }
  return {
    harness: "hermes",
    status: "tested",
    files: [
      { path: cfgPath, before, after },
      { path: soulPath, before: soulBefore, after: upsertBlock(soulBefore, startHereRule(opts.root)) },
    ],
    links,
    notes,
  };
}

/** The Hermes agent plugin (Python) that runs `switchboard hook hermes`. */
export const HERMES_CONTEXT_PLUGIN_ID = "switchboard-context";

/** The desktop plugin id. The installed folder name must equal it. */
export const HERMES_PLUGIN_ID = "switchboard-inbox";

/** Repo root: dist/src/installers/hermes.js -> ../../.. ; src/installers/hermes.ts -> ../.. */
function repoRoot(): string {
  let d = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    if (existsSync(join(d, "package.json")) && existsSync(join(d, "plugins"))) return d;
    d = dirname(d);
  }
  throw new Error("cannot locate the plugins/ directory next to package.json");
}

/** Source plugin dir in this checkout (`plugins/hermes-switchboard-inbox`). */
export function hermesPluginSource(): string {
  return join(repoRoot(), "plugins", "hermes-switchboard-inbox");
}

/** Where the plugin is installed for a Hermes config dir (`<config-dir>/desktop-plugins/<id>`). */
export function hermesPluginTarget(configDir: string): string {
  return join(configDir, "desktop-plugins", HERMES_PLUGIN_ID);
}

/**
 * `switchboard setup hermes-plugin [--dry-run] [--config-dir <dir>]`
 *
 * Symlinks this checkout's `plugins/hermes-switchboard-inbox` into
 * `<config-dir>/desktop-plugins/switchboard-inbox` so the Hermes Desktop app loads it and hot-reloads
 * every save. Idempotent: a link already pointing at the source is a no-op; a real dir/file is left
 * alone with a note (never clobbered). Dry run prints the same plan without touching the filesystem.
 */
export function runHermesPluginSetup(opts: SetupOptions): number {
  const { log } = opts;
  const dir = opts.configDir ?? process.env.HERMES_HOME ?? join(homedir(), ".hermes");
  const source = hermesPluginSource();
  const dest = hermesPluginTarget(dir);
  log(`switchboard setup hermes-plugin${opts.dryRun ? " (dry run)" : ""}  [tested]`);
  log(`note: config dir: ${dir}`);
  log(`note: plugin source: ${source}`);
  if (!existsSync(join(source, "plugin.js")) || !existsSync(join(source, "manifest.json"))) {
    throw new Error(`plugin source missing (needs plugin.js and manifest.json) at ${source}`);
  }
  let current: "absent" | "linked" | "other-link" | "conflict" = "absent";
  try {
    const st = lstatSync(dest);
    if (st.isSymbolicLink()) current = resolve(dirname(dest), readlinkSync(dest)) === source ? "linked" : "other-link";
    else current = "conflict";
  } catch {
    current = "absent";
  }
  if (current === "linked") {
    log("no changes: already set up");
    return 0;
  }
  if (current === "conflict") {
    log(`note: ${dest} already exists and is not a Switchboard link; left alone (remove it to install here)`);
    return 0;
  }
  if (current === "other-link") log(`- symlink ${dest} -> (other target)`);
  log(`+ symlink ${dest} -> ${source}`);
  if (opts.dryRun) {
    log("dry run: 1 link(s) would change");
    return 0;
  }
  mkdirSync(dirname(dest), { recursive: true });
  if (current === "other-link") rmSync(dest, { force: true });
  symlinkSync(source, dest);
  log(`linked: ${dest}`);
  return 0;
}
