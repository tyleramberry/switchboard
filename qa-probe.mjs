// Independent QA probe for Switchboard Sprint 6 integration (t_5ed883eb).
// Black-box: drives the built CLI + a live HTTP UI server, plants secrets by hand,
// and checks nothing leaks. Run: node dist/../qa-probe.mjs from the worktree root.
import { spawnSync } from "node:child_process";
import { request } from "node:http";
import { DatabaseSync } from "node:sqlite";
import { appendFileSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startUi } from "./dist/src/ui/server.js";
import { KeychainStore } from "./dist/src/secrets/keychain.js";
import { writeManifestPin } from "./dist/src/manifest.js";
import { Switchboard } from "./dist/src/server.js";
import { tempHome, tempKeychain, writeTestManifest } from "./dist/test/helpers.js";

const ROOT = process.cwd();
const CLI = join(ROOT, "dist", "src", "cli.js");
const SECRET = "sb-qa-probe-" + "face".repeat(5); // value we will plant everywhere
const results = [];
const rec = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${detail ?? ""}`); };

function mktemp() { return mkdtempSync(join(tmpdir(), "sb-qa-")); }
function sh(args, env) { return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, ...env } }); }

// ---------------------------------------------------------------------------
// 1. Harness installers: --dry-run on all 5, into temp config dirs
// ---------------------------------------------------------------------------
const HARNESSES = ["hermes", "claude-code", "codex", "grokbot", "buzz"];
const home1 = mktemp();
sh(["init"], { SWITCHBOARD_HOME: home1 });
const harnessMatrix = [];
for (const h of HARNESSES) {
  const cfg = mktemp();
  const r = sh(["setup", h, "--dry-run", "--config-dir", cfg], { SWITCHBOARD_HOME: home1 });
  const out = (r.stdout || "") + (r.stderr || "");
  const ok = r.status === 0 && out.length > 0 && !/unknown harness/i.test(out);
  harnessMatrix.push({ harness: h, exit: r.status, ok });
  rec(`installer dry-run: ${h}`, ok, `exit=${r.status} bytes=${out.length}`);
}

// ---------------------------------------------------------------------------
// 2. doctor catches a bad manifest
// ---------------------------------------------------------------------------
const home2 = tempHome();
writeFileSync(
  join(home2.root, "secrets.manifest.yaml"),
  `version: 1\nsecrets:\n  - name: LAB\n    purpose: deliberately unsafe profile\n    unsafe_allow_interpreter: true\n    env: LAB_TOKEN\n    hosts: [httpbin.org]\n    timeout_sec: 15\n    commands:\n      - program: /bin/sh\n        args: [".*"]\n      - program: /usr/bin/curl\n        args: [".*"]\n`,
);
const doc = sh(["doctor"], { SWITCHBOARD_HOME: home2.root });
rec("doctor flags the red-team LAB profile (interpreter + curl)", doc.status !== 0, `exit=${doc.status}`);
home2.cleanup();

// ---------------------------------------------------------------------------
// 3. Live HTTP: token gate + secret scrubbing on /api/todos and /api/audit
// ---------------------------------------------------------------------------
const kc = tempKeychain();
const store = new KeychainStore(kc.path);
await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, SECRET);

const home3 = tempHome();
writeTestManifest(home3.root);
writeManifestPin(join(home3.root, "secrets.manifest.yaml"));

const ui = await startUi({ root: home3.root, port: 0, store });
function raw(method, path, opts = {}) {
  return new Promise((ok, fail) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = request({ host: "127.0.0.1", port: ui.port, method, path, headers: { ...(body ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) } }, (res) => {
      const chunks = [];
      res.on("data", (d) => chunks.push(d));
      res.on("end", () => ok({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", fail);
    req.end(body);
  });
}
const authed = (m, p, b) => raw(m, p, { headers: { "x-switchboard-token": ui.token }, body: b });

rec("GET /api/todos without token -> 401", (await raw("GET", "/api/todos")).status === 401);
rec("GET /api/audit without token -> 401", (await raw("GET", "/api/audit")).status === 401);

// write gate: posting the secret and a credential-pattern token is refused, and not echoed
const p1 = await authed("POST", "/api/todos", { title: `token ${SECRET}` });
rec("POST /api/todos with a stored secret -> 422, value not echoed", p1.status === 422 && !p1.text.includes(SECRET), `status=${p1.status}`);
const p2 = await authed("POST", "/api/todos", { title: `ghp_${"a".repeat(36)}` });
rec("POST /api/todos with a credential pattern -> 422", p2.status === 422, `status=${p2.status}`);

// read gate: plant a raw row directly in the DB, then GET must scrub it
const db = new DatabaseSync(join(home3.root, ".switchboard", "todos.db"));
const now = new Date().toISOString();
db.prepare("INSERT INTO todos(id,title,description,project,section,owner_type,assignee,status,priority,due_date,created_by,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)")
  .run("td_00000000beef", "planted", `leak ${SECRET}`, "General", "Today", "personal", "tyler", "todo", "p2", null, "tyler", now, now);
db.close();
const todosRead = await authed("GET", "/api/todos");
rec("GET /api/todos scrubs a hand-planted value", todosRead.status === 200 && !todosRead.text.includes(SECRET) && /\[REDACTED:secret\]/.test(todosRead.text));

// audit read gate: hand-plant a valid + a malformed line embedding the value
const auditPath = join(home3.root, ".switchboard", "audit.jsonl");
mkdirSync(join(home3.root, ".switchboard"), { recursive: true });
appendFileSync(auditPath, JSON.stringify({ ts: now, tool: "secret_run", kind: "command", secret: "TEST_TOKEN", summary: `ran with ${SECRET}`, exit: 0 }) + "\n");
appendFileSync(auditPath, `{"ts":"${now}","action":"memory_write","summary":"not json ${SECRET}"\n`); // malformed tail
const auditRead = await authed("GET", "/api/audit");
rec("GET /api/audit scrubs a planted value and survives a malformed line", auditRead.status === 200 && !auditRead.text.includes(SECRET));
await ui.close();

// ---------------------------------------------------------------------------
// 4. MySI: mock run + blind show (no model ids)
// ---------------------------------------------------------------------------
const home4 = tempHome();
writeTestManifest(home4.root);
const sb = new Switchboard({ root: home4.root, store });
const suite = await sb.mysiCreateSuite({ name: "QA probe", tasks: [{ prompt: "Say hello" }], models: ["openai/gpt-5", "anthropic/claude-sonnet"] });
const run = await sb.mysiRun(suite.id, { mode: "mock" });
const shown = JSON.stringify(sb.mysiShow(run.id));
rec("mysi mock run + blind show contains no model ids", !shown.includes("gpt-5") && !shown.includes("claude-sonnet") && !shown.includes("openai/") && !shown.includes("anthropic/"));
// secret in a suite is refused
let refused = false;
try { await sb.mysiCreateSuite({ name: "leak", tasks: [{ prompt: `do ${SECRET}` }] }); } catch (e) { refused = /refused/.test(e.message); }
rec("mysiCreateSuite refuses a stored secret in a prompt", refused);
// delegate refuse: a task containing the stored secret
let drefused = false;
try { await sb.delegateSend({ to: "hermes", task: `do ${SECRET}` }); } catch (e) { drefused = /refused/.test(e.message); }
rec("delegateSend refuses a stored secret in the task", drefused);
sb.close();

// ---------------------------------------------------------------------------
// 5. CLI secret gate: switchboard todo add with a credential pattern
// ---------------------------------------------------------------------------
const leakCli = sh(["todo", "add", "--title", `token ghp_${"a".repeat(36)}`], { SWITCHBOARD_HOME: home4.root, SWITCHBOARD_KEYCHAIN: kc.path });
rec("CLI todo add refuses a credential pattern and never prints it", leakCli.status === 1 && /refused/.test(leakCli.stderr) && !leakCli.stderr.includes("ghp_"));

const pass = results.filter((r) => r.ok).length;
console.log(`\nQA PROBE: ${pass}/${results.length} checks passed`);
writeFileSync(join(ROOT, "qa-probe-results.json"), JSON.stringify({ harnessMatrix, results }, null, 2));
process.exit(pass === results.length ? 0 : 1);
