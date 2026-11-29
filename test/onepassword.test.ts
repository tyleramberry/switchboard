import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OnePasswordStore } from "../src/secrets/onepassword.js";
import { createStore } from "../src/secrets/index.js";
import { Switchboard } from "../src/server.js";
import { runDoctor } from "../src/doctor.js";
import { REDACTED } from "../src/scrub.js";
import { tempHome } from "./helpers.js";

/**
 * A stand-in for the `op` CLI. It implements just enough of the surface the store
 * uses (`op read`, `op item get/create/edit/delete`), keeps item JSON on disk, and
 * appends every invocation's argv to a log so a test can prove the secret VALUE
 * never appears on a command line. Paths are baked in, so no env is needed.
 */
function mockOpScript(stateDir: string, logFile: string): string {
  return `#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const DIR = ${JSON.stringify(stateDir)};
const LOG = ${JSON.stringify(logFile)};
const args = process.argv.slice(2);
try { fs.appendFileSync(LOG, JSON.stringify(args) + "\\n"); } catch (e) {}
function fail(msg) { process.stderr.write(msg + "\\n"); process.exit(1); }
function stdin() { try { return fs.readFileSync(0, "utf8"); } catch (e) { return ""; } }
function itemPath(item) { return path.join(DIR, "item-" + encodeURIComponent(item) + ".json"); }
function readItem(item) { try { return JSON.parse(fs.readFileSync(itemPath(item), "utf8")); } catch (e) { return null; } }
function writeItem(item, doc) { fs.mkdirSync(DIR, { recursive: true }); fs.writeFileSync(itemPath(item), JSON.stringify(doc)); }
function opt(name) { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; }

if (fs.existsSync(path.join(DIR, "signed-out"))) fail("You are not currently signed in. Run op signin.");

const cmd = args[0], sub = args[1];
if (cmd === "read") {
  const m = /^op:\\/\\/([^/]+)\\/([^/]+)(?:\\/([^/]+))?$/.exec(args[1] || "");
  if (!m) fail("invalid reference: " + (args[1] || ""));
  const item = decodeURIComponent(m[2]);
  const field = m[3] ? decodeURIComponent(m[3]) : "";
  const doc = readItem(item);
  if (!doc) fail('"' + item + '" isn\\'t an item in vault "' + m[1] + '".');
  const f = (doc.fields || []).find((x) => x && (x.id === field || x.label === field));
  if (!f) fail('"' + field + '" isn\\'t a field in item "' + item + '".');
  process.stdout.write(String(f.value) + "\\n");
  process.exit(0);
}
if (cmd === "item" && sub === "get") {
  const item = args[2];
  const doc = readItem(item);
  if (!doc) fail('"' + item + '" isn\\'t an item in vault "' + (opt("--vault") || "") + '".');
  process.stdout.write(JSON.stringify(doc) + "\\n");
  process.exit(0);
}
if (cmd === "item" && sub === "create") {
  const doc = JSON.parse(stdin() || "{}");
  const item = doc.title;
  if (!item) fail("create: template has no title");
  writeItem(item, { id: item, title: item, category: doc.category, vault: { name: opt("--vault") }, fields: doc.fields || [] });
  process.exit(0);
}
if (cmd === "item" && sub === "edit") {
  const item = args[2];
  const doc = readItem(item);
  if (!doc) fail('"' + item + '" isn\\'t an item.');
  const patch = JSON.parse(stdin() || "{}");
  const byId = new Map((doc.fields || []).map((f) => [f.id || f.label, f]));
  for (const f of patch.fields || []) byId.set(f.id || f.label, Object.assign({}, byId.get(f.id || f.label) || {}, f));
  doc.fields = Array.from(byId.values());
  writeItem(item, doc);
  process.exit(0);
}
if (cmd === "item" && sub === "delete") {
  const item = args[2];
  if (!fs.existsSync(itemPath(item))) fail('"' + item + '" isn\\'t an item.');
  fs.unlinkSync(itemPath(item));
  process.exit(0);
}
fail("mock op: unhandled command: " + args.join(" "));
`;
}

let base: string;
let stateDir: string;
let logFile: string;
let opBin: string;
const VALUE = "op-e2e-" + "c0ffee".repeat(4);
const URI_VALUE = "op-uri-" + "beef".repeat(4);

before(() => {
  base = mkdtempSync(join(tmpdir(), "sb-op-"));
  stateDir = join(base, "state");
  logFile = join(base, "argv.log");
  opBin = join(base, "mock-op.js");
  writeFileSync(opBin, mockOpScript(stateDir, logFile), { mode: 0o755 });
  chmodSync(opBin, 0o755);
  writeFileSync(logFile, "");
});

after(() => rmSync(base, { recursive: true, force: true }));

function store(env: NodeJS.ProcessEnv = { ...process.env, SWITCHBOARD_OP_BIN: opBin }): OnePasswordStore {
  return new OnePasswordStore({ env });
}

test("set -> has -> get -> delete round-trip via the op CLI", async () => {
  const s = store();
  const ref = { name: "RT", service: "Switchboard", account: "RT_ITEM" };
  assert.equal(await s.get(ref), null);
  assert.equal(await s.has(ref), false);

  await s.set(ref, VALUE);
  assert.equal(await s.has(ref), true);
  assert.equal(await s.get(ref), VALUE);

  assert.equal(await s.delete(ref), true);
  assert.equal(await s.has(ref), false);
  assert.equal(await s.get(ref), null);
  assert.equal(await s.delete(ref), false);
});

test("set updates an existing item instead of duplicating it", async () => {
  const s = store();
  const ref = { name: "UP", service: "Switchboard", account: "UP_ITEM" };
  await s.set(ref, "first-value-1234");
  await s.set(ref, "second-value-5678");
  assert.equal(await s.get(ref), "second-value-5678");
  assert.equal(await s.delete(ref), true);
});

test("an op://vault/item/field account resolves directly (field not defaulted)", async () => {
  const s = store();
  const ref = { name: "URI", service: "Switchboard", account: "op://Switchboard/URI_ITEM/password" };
  await s.set(ref, URI_VALUE);
  assert.equal(await s.get(ref), URI_VALUE);
  // The shorthand ref uses the default `credential` field, which this item does not have.
  assert.equal(await s.get({ name: "URI", service: "Switchboard", account: "URI_ITEM" }), null);
  assert.equal(await s.delete(ref), true);
});

test("a malformed op:// reference is rejected without invoking op", async () => {
  const s = store();
  await assert.rejects(s.get({ name: "BAD", service: "", account: "op://only-vault" }), /invalid 1Password reference/);
});

test("the secret VALUE never appears in any op argv", () => {
  const log = readFileSync(logFile, "utf8");
  assert.ok(log.includes("item"), "expected the log to record item operations");
  assert.equal(log.includes(VALUE), false, "value leaked into op argv");
  assert.equal(log.includes(URI_VALUE), false, "value leaked into op argv");
  // neither counterpart of the value may appear either
  assert.equal(log.includes("c0ffee"), false);
  assert.equal(log.includes("beef"), false);
});

test("op not signed in produces an actionable error, never a crash", async () => {
  writeFileSync(join(stateDir, "signed-out"), "");
  try {
    const s = store();
    await assert.rejects(s.get({ name: "SO", service: "Switchboard", account: "SO_ITEM" }), /not signed in/);
    await assert.rejects(s.set({ name: "SO", service: "Switchboard", account: "SO_ITEM" }, "value-1234"), /not signed in/);
  } finally {
    rmSync(join(stateDir, "signed-out"), { force: true });
  }
});

test("a missing op binary produces an actionable error", async () => {
  const s = new OnePasswordStore({ env: { SWITCHBOARD_OP_BIN: join(base, "no-such-op") } });
  await assert.rejects(s.get({ name: "M", service: "Switchboard", account: "M" }), /1Password CLI \(op\) not found/);
});

test("secret_run end-to-end with OnePasswordStore scrubs the value", async () => {
  const home = tempHome();
  const prev = process.env.SWITCHBOARD_OP_BIN;
  process.env.SWITCHBOARD_OP_BIN = opBin;
  try {
    writeFileSync(
      join(home.root, "secrets.manifest.yaml"),
      `version: 1\nsecrets:\n  - name: OP_TOKEN\n    purpose: e2e for the 1password backend\n    store: 1password\n    service: Switchboard\n    account: OP_TOKEN\n    env: OP_TOKEN\n    timeout_sec: 5\n    commands:\n      - program: /usr/bin/printenv\n        args: ["OP_TOKEN"]\n`,
    );
    // createStore("1password") must be wired to the op backend.
    assert.equal(createStore("1password").kind, "1password");
    await createStore("1password").set({ name: "OP_TOKEN", service: "Switchboard", account: "OP_TOKEN" }, VALUE);

    const sb = new Switchboard({ root: home.root });
    try {
      const listed = (await sb.secretList()) as Array<{ present: unknown }>;
      assert.equal(JSON.stringify(listed).includes(VALUE), false);
      assert.equal(listed[0].present, true);

      const r = await sb.secretRun({ name: "OP_TOKEN", argv: ["/usr/bin/printenv", "OP_TOKEN"] });
      assert.equal(r.ok, true);
      assert.equal(r.stdout.includes(VALUE), false, "unscrubbed value in stdout");
      assert.equal(r.stderr.includes(VALUE), false);
      assert.ok(r.redactions >= 1);
      assert.ok(r.stdout.includes(REDACTED));
    } finally {
      sb.close();
    }
  } finally {
    if (prev === undefined) delete process.env.SWITCHBOARD_OP_BIN;
    else process.env.SWITCHBOARD_OP_BIN = prev;
    home.cleanup();
  }
});

test("doctor checks store: 1password without reading a value", () => {
  const home = tempHome();
  try {
    const mp = join(home.root, "secrets.manifest.yaml");
    writeFileSync(
      mp,
      `version: 1\nsecrets:\n  - name: OP_GOOD\n    purpose: good entry\n    store: 1password\n    service: Switchboard\n    account: OP_GOOD\n    env: OP_GOOD\n  - name: OP_BADREF\n    purpose: bad reference\n    store: 1password\n    service: Switchboard\n    account: "op://just-vault"\n    env: OP_BADREF\n`,
    );
    // op present: the only finding about the reference is the malformed one.
    const ok = runDoctor(mp, { ...process.env, SWITCHBOARD_OP_BIN: opBin });
    assert.equal(ok.filter((f) => f.severity === "error").length, 0, JSON.stringify(ok));
    assert.ok(ok.some((f) => f.secret === "OP_BADREF" && /not a valid op:\/\//.test(f.message)), JSON.stringify(ok));

    // op absent: an error finding for the 1password entries, naming no value.
    const noOp = runDoctor(mp, { SWITCHBOARD_OP_BIN: join(base, "no-such-op") });
    const errs = noOp.filter((f) => f.severity === "error");
    assert.ok(errs.some((f) => /1Password CLI \(op\) not found/.test(f.message)), JSON.stringify(noOp));
    assert.equal(JSON.stringify(noOp).includes(VALUE), false);
  } finally {
    home.cleanup();
  }
});
