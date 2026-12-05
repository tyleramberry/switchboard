import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync, statSync, lstatSync, readlinkSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, dirname, basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startUi } from "../src/ui/server.js";
import { homePaths } from "../src/home.js";
import { runHermesPluginSetup, hermesPluginSource, hermesPluginTarget, HERMES_PLUGIN_ID } from "../src/installers/hermes.js";
import { KeychainStore } from "../src/secrets/keychain.js";
import { tempHome, tempKeychain, writeTestManifest } from "./helpers.js";

/** dist/ (tests compile to dist/test/*.js), mirroring the repo layout. */
const DIST = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const CLI = join(DIST, "src", "cli.js");

test("ui: writes .switchboard/ui-session.json 0600 on start and removes it on close", async () => {
  const kc = tempKeychain();
  const home = tempHome();
  writeTestManifest(home.root);
  const sessionPath = homePaths(home.root).uiSession;
  const ui = await startUi({ root: home.root, port: 0, store: new KeychainStore(kc.path) });
  let closed = false;
  try {
    assert.ok(existsSync(sessionPath), "session file written on start");
    assert.equal(statSync(sessionPath).mode & 0o777, 0o600, "session file is 0600");
    const j = JSON.parse(readFileSync(sessionPath, "utf8"));
    assert.equal(j.url, `http://127.0.0.1:${ui.port}`);
    assert.equal(j.port, ui.port);
    assert.equal(j.token, ui.token);
    assert.equal(j.pid, process.pid);
    await ui.close();
    closed = true;
    assert.equal(existsSync(sessionPath), false, "session file removed on close");
  } finally {
    if (!closed) await ui.close();
    kc.cleanup();
    home.cleanup();
  }
});

test("ui: close does not remove another launch's session file", async () => {
  const kc = tempKeychain();
  const home = tempHome();
  writeTestManifest(home.root);
  const sessionPath = homePaths(home.root).uiSession;
  const ui = await startUi({ root: home.root, port: 0, store: new KeychainStore(kc.path) });
  let closed = false;
  try {
    // simulate a newer launch taking over the discovery file
    const foreign = { url: "http://127.0.0.1:9999", port: 9999, token: "deadbeef".repeat(6), pid: 1 };
    writeFileSync(sessionPath, JSON.stringify(foreign));
    await ui.close();
    closed = true;
    assert.ok(existsSync(sessionPath), "a foreign launch's file is not removed");
    assert.equal(JSON.parse(readFileSync(sessionPath, "utf8")).token, foreign.token);
  } finally {
    if (!closed) await ui.close();
    kc.cleanup();
    home.cleanup();
  }
});

test("ui: /inbox?embed=1 widens framing to localhost; the default view stays strict", async () => {
  const kc = tempKeychain();
  const home = tempHome();
  writeTestManifest(home.root);
  const ui = await startUi({ root: home.root, port: 0, store: new KeychainStore(kc.path) });
  let closed = false;
  try {
    const base = ui.url.split("?token=")[0].replace(/\/$/, "");
    const embed = await fetch(`${base}/inbox?embed=1`);
    assert.equal(embed.status, 200);
    assert.match(embed.headers.get("content-security-policy") ?? "", /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/);
    assert.equal(embed.headers.get("x-frame-options"), null, "no X-Frame-Options on the embed view");
    assert.match(await embed.text(), /<!doctype html>/i, "serves the same single-page app");

    const dflt = await fetch(`${base}/`);
    assert.equal(dflt.status, 200);
    assert.match(dflt.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(dflt.headers.get("x-frame-options"), "DENY");

    // legacy ?embed=inbox is NOT a widened embed: the strict policy still applies
    const legacy = await fetch(`${base}/?embed=inbox`);
    assert.match(legacy.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    await ui.close();
    closed = true;
  } finally {
    if (!closed) await ui.close();
    kc.cleanup();
    home.cleanup();
  }
});

test("ui: the Hermes window (Origin: null) may call /api/inbox only, with CORS and the token", async () => {
  const kc = tempKeychain();
  const home = tempHome();
  writeTestManifest(home.root);
  const ui = await startUi({ root: home.root, port: 0, store: new KeychainStore(kc.path) });
  try {
    const base = `http://127.0.0.1:${ui.port}`;
    const pre = await fetch(`${base}/api/inbox`, {
      method: "OPTIONS",
      headers: { origin: "null", "access-control-request-method": "GET", "access-control-request-headers": "x-switchboard-token" },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), "null");
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /x-switchboard-token/);

    const ok = await fetch(`${base}/api/inbox?view=open`, { headers: { origin: "null", "x-switchboard-token": ui.token } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("access-control-allow-origin"), "null");
    assert.ok(Array.isArray((await ok.json()).cards));

    const noToken = await fetch(`${base}/api/inbox`, { headers: { origin: "null" } });
    assert.equal(noToken.status, 401, "the token is still required");
    assert.equal(noToken.headers.get("access-control-allow-origin"), "null", "so the plugin can read the 401");

    const todos = await fetch(`${base}/api/todos`, { headers: { origin: "null", "x-switchboard-token": ui.token } });
    assert.equal(todos.status, 403, "Origin: null reaches nothing but the inbox");
    const preTodos = await fetch(`${base}/api/todos`, { method: "OPTIONS", headers: { origin: "null" } });
    assert.equal(preTodos.status, 403);
    const evil = await fetch(`${base}/api/inbox`, { headers: { origin: "https://evil.example", "x-switchboard-token": ui.token } });
    assert.equal(evil.status, 403);

    const embed = await fetch(`${base}/inbox?embed=1`);
    assert.match(embed.headers.get("content-security-policy") ?? "", /frame-ancestors [^;]*file:/, "the file:// Hermes window may frame the embed view");
  } finally {
    await ui.close();
    kc.cleanup();
    home.cleanup();
  }
});

test("setup hermes-plugin: dry run writes nothing, real install symlinks, and is idempotent", () => {
  const base = mkdtempSync(join(tmpdir(), "sb-hp-"));
  const cfg = join(base, "hermes");
  const dest = hermesPluginTarget(cfg);
  try {
    const dry: string[] = [];
    assert.equal(runHermesPluginSetup({ root: join(base, "home"), configDir: cfg, dryRun: true, log: (s) => dry.push(s) }), 0);
    assert.match(dry.join("\n"), /setup hermes-plugin \(dry run\)/);
    assert.match(dry.join("\n"), /\+ symlink/);
    assert.equal(existsSync(cfg), false, "dry run must not create the config dir");

    const out: string[] = [];
    assert.equal(runHermesPluginSetup({ root: join(base, "home"), configDir: cfg, dryRun: false, log: (s) => out.push(s) }), 0);
    assert.equal(basename(dest), HERMES_PLUGIN_ID);
    assert.ok(lstatSync(dest).isSymbolicLink(), "installed as a symlink");
    assert.equal(resolve(dirname(dest), readlinkSync(dest)), hermesPluginSource());

    const again: string[] = [];
    runHermesPluginSetup({ root: join(base, "home"), configDir: cfg, dryRun: false, log: (s) => again.push(s) });
    assert.match(again.join("\n"), /no changes: already set up/);
    assert.ok(lstatSync(dest).isSymbolicLink(), "still the source link");

    // a real directory at the target is never clobbered
    rmSync(dest, { force: true });
    mkdirSync(dest, { recursive: true });
    const conflict: string[] = [];
    runHermesPluginSetup({ root: join(base, "home"), configDir: cfg, dryRun: false, log: (s) => conflict.push(s) });
    assert.match(conflict.join("\n"), /already exists and is not a Switchboard link/);
    assert.ok(lstatSync(dest).isDirectory() && !lstatSync(dest).isSymbolicLink());
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("CLI: switchboard setup hermes-plugin --dry-run --config-dir <tmp> changes nothing", () => {
  const base = mkdtempSync(join(tmpdir(), "sb-hp-cli-"));
  const cfg = join(base, "hermes");
  try {
    const r = spawnSync(process.execPath, [CLI, "setup", "hermes-plugin", "--dry-run", "--config-dir", cfg], {
      encoding: "utf8",
      env: { ...process.env, SWITCHBOARD_HOME: join(base, "home") },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /setup hermes-plugin \(dry run\)/);
    assert.match(r.stdout, /\+ symlink/);
    assert.equal(existsSync(cfg), false, "dry run must not create the config dir");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("plugin: manifest.json is valid and plugin.js is a loadable-shaped ESM module", () => {
  const src = hermesPluginSource();
  for (const f of ["manifest.json", "plugin.js", "index.js", "README.md"]) assert.ok(existsSync(join(src, f)), `missing ${f}`);
  const man = JSON.parse(readFileSync(join(src, "manifest.json"), "utf8"));
  assert.equal(man.id, HERMES_PLUGIN_ID, "manifest id equals the installed folder name");
  assert.equal(man.entry, "plugin.js");
  assert.equal(typeof man.name, "string");
  assert.match(man.version, /^\d+\.\d+\.\d+$/);

  const code = readFileSync(join(src, "plugin.js"), "utf8");
  assert.match(code, /export default \{/);
  assert.match(code, /id: 'switchboard-inbox'/);
  assert.match(code, /@hermes\/plugin-sdk/);
  // the disk-plugin loader only resolves these three specifiers
  const imports = [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(imports)].sort(), ["@hermes/plugin-sdk", "react", "react/jsx-runtime"]);

  // valid ESM syntax: node parses it as a module via the .mjs copy
  const dir = mkdtempSync(join(tmpdir(), "sb-plugin-"));
  const tmp = join(dir, "plugin.mjs");
  try {
    writeFileSync(tmp, code);
    const chk = spawnSync(process.execPath, ["--check", tmp], { encoding: "utf8" });
    assert.equal(chk.status, 0, chk.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
