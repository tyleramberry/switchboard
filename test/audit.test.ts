import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Switchboard } from "../src/server.js";
import { appendAudit, readAudit } from "../src/audit.js";
import { startUi, UiHandle } from "../src/ui/server.js";
import { SecretStore } from "../src/secrets/store.js";
import { tempHome } from "./helpers.js";

const VALUE = "sb-audit-secret-" + "ab12".repeat(4);

/** An in-memory SecretStore whose only value is known, so the scrubber is deterministic. */
function fakeStore(value: string): SecretStore {
  return {
    kind: "keychain",
    get: async () => value,
    has: async () => true,
    set: async () => {},
    delete: async () => false,
  };
}

let home: ReturnType<typeof tempHome>;
let sb: Switchboard;
let ui: UiHandle;

before(async () => {
  home = tempHome();
  sb = new Switchboard({ root: home.root, store: fakeStore(VALUE) });
  ui = await startUi({ root: home.root, port: 0, store: fakeStore(VALUE) });
});

after(async () => {
  await ui?.close();
  sb?.close();
  home?.cleanup();
});

// ---------------------------------------------------------------- module tests

test("appendAudit / readAudit: normalise, newest-first, filter, paginate, tolerate junk", () => {
  const dir = mkdtempSync(join(tmpdir(), "sb-audit-log-"));
  const p = join(dir, "audit.jsonl");
  appendAudit(p, { ts: "2024-01-01T00:00:01.000Z", action: "memory_write", harness: "hermes", target: "2024-note.md", outcome: "ok", summary: "wrote 2024-note.md" });
  appendAudit(p, { ts: "2024-01-01T00:00:02.000Z", action: "secret_run", harness: "claude-code", target: "DEMO_API_TOKEN", outcome: "ok", summary: "command /bin/echo" });
  // legacy secret-run line: no action/outcome/harness, uses tool/secret/exit instead
  appendFileSync(p, JSON.stringify({ ts: "2024-01-01T00:00:03.000Z", tool: "secret_run", kind: "command", secret: "DEMO_API_TOKEN", program: "/usr/bin/printenv", exit: 0, redactions: 1 }) + "\n");
  appendAudit(p, { ts: "2024-01-01T00:00:04.000Z", action: "inbox_decide", harness: "hermes", target: "ib_123", outcome: "denied", summary: "refused: stored secret" });
  appendFileSync(p, "this line is not json at all\n\n");

  const all = readAudit(p);
  assert.equal(all.total, 4, "malformed and blank lines are skipped");
  assert.deepEqual(all.entries.map((e) => e.action), ["inbox_decide", "secret_run", "secret_run", "memory_write"], "newest first");
  assert.deepEqual(all.summary.byAction, { inbox_decide: 1, secret_run: 2, memory_write: 1 });
  assert.deepEqual(all.summary.byOutcome, { ok: 3, denied: 1 });

  // backwards compatibility: the legacy line is normalised into the standard shape
  const legacy = all.entries.find((e) => e.detail.program === "/usr/bin/printenv")!;
  assert.equal(legacy.action, "secret_run");
  assert.equal(legacy.target, "DEMO_API_TOKEN");
  assert.equal(legacy.outcome, "ok");
  assert.equal(legacy.summary, "command /usr/bin/printenv");
  assert.equal(legacy.detail.exit, 0);

  assert.equal(readAudit(p, { action: "secret_run" }).total, 2);
  assert.equal(readAudit(p, { harness: "hermes" }).total, 2);
  assert.equal(readAudit(p, { outcome: "denied" }).total, 1);
  assert.equal(readAudit(p, { q: "DEMO_API" }).total, 2, "q is case-insensitive over target");
  assert.equal(readAudit(p, { q: "refused" }).total, 1);

  const page1 = readAudit(p, { limit: 2, offset: 0 });
  assert.equal(page1.total, 4, "total is the whole filtered set");
  assert.equal(page1.entries.length, 2);
  assert.equal(page1.entries[0].action, "inbox_decide");
  const page2 = readAudit(p, { limit: 2, offset: 2 });
  assert.equal(page2.entries.length, 2);
  assert.equal(page2.entries[0].action, "secret_run");

  // a missing file is empty, never an error
  assert.deepEqual(readAudit(join(dir, "nope.jsonl")), { entries: [], total: 0, summary: { byAction: {}, byOutcome: {} } });

  rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- wiring tests

test("secret_run records ok and denied entries, never the value", async () => {
  const h = tempHome();
  writeFileSync(
    join(h.root, "secrets.manifest.yaml"),
    `version: 1
secrets:
  - name: DEMO_API_TOKEN
    store: keychain
    service: switchboard
    account: DEMO_API_TOKEN
    env: DEMO_API_TOKEN
    hosts: [httpbin.org]
    commands:
      - program: /bin/echo
        args: [".*"]
`,
  );
  const s = new Switchboard({ root: h.root, store: fakeStore(VALUE) });
  try {
    const ok = await s.secretRun({ name: "DEMO_API_TOKEN", argv: ["/bin/echo", "hi"], harness: "codex" });
    assert.equal(ok.exit_code, 0);
    await assert.rejects(s.secretRun({ name: "DEMO_API_TOKEN", argv: ["/bin/cat", "/etc/hosts"] }), /not allowlisted/);

    const log = readAudit(s.paths.audit);
    const okE = log.entries.find((e) => e.action === "secret_run" && e.outcome === "ok")!;
    assert.equal(okE.harness, "codex");
    assert.equal(okE.target, "DEMO_API_TOKEN");
    assert.match(String(okE.summary), /command \/bin\/echo/);
    const deniedE = log.entries.find((e) => e.action === "secret_run" && e.outcome === "denied");
    assert.ok(deniedE, "the refused command is logged as denied");
    assert.equal(readFileSync(s.paths.audit, "utf8").includes(VALUE), false, "the value never reaches the log");
  } finally {
    s.close();
    h.cleanup();
  }
});

test("memory, skill, secret and inbox operations are recorded", async () => {
  const h = tempHome();
  const s = new Switchboard({ root: h.root, store: fakeStore(VALUE) });
  try {
    const w = await s.memoryWrite({ title: "hello note", body: "world", tags: ["t"], source: "hermes" });
    await s.memorySearch({ query: "world" });
    await s.memoryRead(w.path);
    await s.skillList();
    await s.skillGet("switchboard-handoff");
    await s.secretList();
    const card = await s.inboxSubmit({ title: "Decide something", summary: "which one?", options: ["A", "B"], harness: "hermes" });
    await s.inboxDecide(card.id, { decision: "1" });

    // denied: a memory write whose body contains a stored secret
    await assert.rejects(s.memoryWrite({ title: "leak", body: `token ${VALUE}`, source: "hermes" }), /refused/);
    // denied: an inbox decision whose feedback contains a stored secret
    const card2 = await s.inboxSubmit({ title: "Again", summary: "which one?", options: ["A", "B"], harness: "claude-code" });
    await assert.rejects(s.inboxDecide(card2.id, { decision: "1", feedback: `use ${VALUE}` }), /refused/);

    const log = readAudit(s.paths.audit);
    assert.deepEqual(log.summary.byAction, {
      memory_write: 2, memory_search: 1, memory_read: 1, skill_list: 1, skill_get: 1,
      secret_list: 1, inbox_submit: 2, inbox_decide: 2,
    });
    assert.equal(log.summary.byOutcome.denied, 2);

    const mw = log.entries.find((e) => e.action === "memory_write" && e.outcome === "ok")!;
    assert.equal(mw.harness, "hermes");
    assert.equal(mw.target, w.path);
    const mwDenied = log.entries.find((e) => e.action === "memory_write" && e.outcome === "denied")!;
    assert.equal(mwDenied.target, undefined);
    assert.equal(log.entries.find((e) => e.action === "skill_get")!.target, "switchboard-handoff");
    const dec = log.entries.find((e) => e.action === "inbox_decide" && e.outcome === "ok")!;
    assert.equal(dec.harness, "hermes");
    assert.equal(dec.target, card.id);

    assert.equal(readFileSync(s.paths.audit, "utf8").includes(VALUE), false, "no denied request leaks the value to the log");
  } finally {
    s.close();
    h.cleanup();
  }
});

// ---------------------------------------------------------------- API tests

function raw(method: string, path: string, opts: { headers?: Record<string, string>; body?: unknown; host?: string } = {}) {
  return new Promise<{ status: number; text: string; json: any }>((ok, fail) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const req = request(
      {
        host: "127.0.0.1",
        port: ui.port,
        method,
        path,
        headers: { host: opts.host ?? `127.0.0.1:${ui.port}`, ...(body ? { "content-type": "application/json" } : {}), ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json: any = null;
          try { json = JSON.parse(text); } catch { /* not json */ }
          ok({ status: res.statusCode ?? 0, text, json });
        });
      },
    );
    req.on("error", fail);
    req.end(body);
  });
}
const call = (method: string, path: string, body?: unknown) => raw(method, path, { headers: { "x-switchboard-token": ui.token }, body });

test("GET /api/audit requires the token and rejects a bad Host/Origin", async () => {
  assert.equal((await raw("GET", "/api/audit")).status, 401);
  assert.equal((await raw("GET", "/api/audit", { headers: { "x-switchboard-token": "nope" } })).status, 401);
  assert.equal((await raw("GET", "/api/audit", { headers: { "x-switchboard-token": ui.token }, host: "evil.example.com" })).status, 421);
  assert.equal((await raw("GET", "/api/audit", { headers: { "x-switchboard-token": ui.token, origin: "https://evil.example.com" } })).status, 403);
  assert.equal((await call("GET", "/api/audit")).status, 200);
});

test("GET /api/audit returns newest-first entries with summary and filters", async () => {
  await sb.memoryWrite({ title: "api audit note", body: "x", source: "hermes" });
  await sb.skillGet("switchboard-handoff");
  const card = await sb.inboxSubmit({ title: "api card", summary: "s", options: ["A", "B"], harness: "hermes" });
  await sb.inboxDecide(card.id, { decision: "1" });

  const all = await call("GET", "/api/audit?limit=500");
  assert.equal(all.status, 200);
  assert.ok(all.json.total >= 4);
  assert.ok(all.json.summary.byAction.memory_write >= 1);
  assert.ok(typeof all.json.summary.byOutcome.ok === "number");
  // newest first: freshly written inbox_decide is at the top
  assert.equal(all.json.entries[0].action, "inbox_decide");
  assert.equal(all.json.entries[0].outcome, "ok");
  assert.equal(all.json.entries[0].target, card.id);

  const byAction = await call("GET", "/api/audit?action=memory_write");
  assert.ok(byAction.json.entries.length >= 1);
  assert.ok(byAction.json.entries.every((e: any) => e.action === "memory_write"));

  const byHarness = await call("GET", "/api/audit?harness=hermes");
  assert.ok(byHarness.json.entries.every((e: any) => e.harness === "hermes"));

  const paged = await call("GET", "/api/audit?limit=1&offset=0");
  assert.equal(paged.json.entries.length, 1);
  assert.equal(paged.json.total, all.json.total);
});

test("GET /api/audit never leaks a stored secret value (denied request or malformed line)", async () => {
  // a denied request that carried the value in its payload
  const card = await sb.inboxSubmit({ title: "leak attempt", summary: "s", options: ["A", "B"], harness: "hermes" });
  await assert.rejects(sb.inboxDecide(card.id, { decision: "1", feedback: `the token is ${VALUE}` }), /refused/);
  const denied = readAudit(sb.paths.audit).entries.find((e) => e.action === "inbox_decide" && e.outcome === "denied")!;
  assert.ok(denied, "the refused decision is logged");
  assert.equal(readFileSync(sb.paths.audit, "utf8").includes(VALUE), false, "the scrubber keeps the value out of the log on disk");

  // now plant a hand-written line (valid JSON) and a malformed line that both embed the value
  appendFileSync(sb.paths.audit, JSON.stringify({ ts: new Date().toISOString(), tool: "secret_run", kind: "command", secret: "DEMO_API_TOKEN", summary: `ran with ${VALUE}`, exit: 0 }) + "\n");
  appendFileSync(sb.paths.audit, `{ malformed and contains ${VALUE} }\n`);

  const r = await call("GET", "/api/audit?limit=500");
  assert.equal(r.status, 200);
  assert.equal(r.text.includes(VALUE), false, "the API must scrub the value even from a hand-planted line");
  assert.ok(JSON.stringify(r.json).includes("[REDACTED:secret]"), "the planted value came back redacted, not raw");
});
