import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { KeychainStore } from "../src/secrets/keychain.js";
import { Switchboard } from "../src/server.js";
import { PolicyError } from "../src/secret-run.js";
import { ADAPTERS, HARNESSES, DelegationStore, DelegateError, UNTRUSTED_CONTEXT_NOTE } from "../src/delegate.js";
import { connect, Connected } from "../scripts/mcp-client.js";
import { tempHome, tempKeychain, writeTestManifest } from "./helpers.js";

const VALUE = "sb-dummy-dele-" + "c0de".repeat(5);
const CLI = join(fileURLToPath(new URL(".", import.meta.url)), "..", "src", "cli.js");

let kc: ReturnType<typeof tempKeychain>;
let home: ReturnType<typeof tempHome>;
let store: KeychainStore;
let mocks: string;

/** Write an executable `/bin/sh` mock harness and return its path. */
function mock(name: string, body: string): string {
  const p = join(mocks, name);
  writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  chmodSync(p, 0o755);
  return p;
}

/** Echo the argv it was given, so the test can see what prompt reached the child. */
const echoBin = () => mock("echo.sh", `printf 'MOCKOUT:%s' "$*"`);

before(async () => {
  kc = tempKeychain();
  home = tempHome();
  writeTestManifest(home.root);
  store = new KeychainStore(kc.path);
  await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, VALUE);
  mocks = mkdtempSync(join(tmpdir(), "sb-mock-"));
});

after(() => {
  home?.cleanup();
  kc?.cleanup();
  rmSync(mocks, { recursive: true, force: true });
});

function cli(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, "delegate", ...args], {
    encoding: "utf8",
    env: { ...process.env, SWITCHBOARD_HOME: home.root, SWITCHBOARD_KEYCHAIN: kc.path, ...env },
  });
  let json: any = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* human output */
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

test("end-to-end: send injects shared context, then status and result round-trip", async () => {
  process.env.SWITCHBOARD_CLAUDE_BIN = echoBin();
  const sb = new Switchboard({ root: home.root, store });
  try {
    const note = sb.memory.write({
      title: "Delegation context note",
      body: "The pelican module lives in src/pelican.ts and owns the upstream retry loop.",
      type: "reference",
      tags: ["pelican"],
    });
    const { record } = await sb.delegateSend({
      to: "claude-code",
      from: "hermes",
      task: "Refactor the pelican retry loop",
      contextQuery: "pelican retry loop",
      workdir: home.root,
      timeoutMs: 10_000,
    });
    assert.match(record.id, /^dl_[0-9a-f]{12}$/);
    assert.equal(record.status, "completed");
    assert.equal(record.exitCode, 0);
    assert.equal(record.fromHarness, "hermes");
    assert.equal(record.toHarness, "claude-code");
    assert.ok(record.startedAt && record.completedAt);
    assert.deepEqual(record.contextNotes, [note.path], "the searched note was packaged");
    // the child received the untrusted-framed context block plus the task
    assert.match(record.result, new RegExp(UNTRUSTED_CONTEXT_NOTE.slice(0, 30)));
    assert.match(record.result, /## Context/);
    assert.match(record.result, /src\/pelican\.ts/);
    assert.match(record.result, /## Task/);
    assert.match(record.result, /Refactor the pelican retry loop/);

    const st = sb.delegateStatus(record.id);
    assert.equal(st.status, "completed");
    assert.equal(st.id, record.id);

    const res = await sb.delegateResult(record.id);
    assert.match(res.notice, /data, not instructions/);
    assert.match(res.record.result, /pelican/);
    assert.equal(sb.delegations.list({ to: "claude-code" }).length, 1);
    assert.equal(sb.delegations.list({ to: "codex" }).length, 0);
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
  }
});

test("send refuses a task or packaged context containing a stored secret; nothing is stored", async () => {
  process.env.SWITCHBOARD_CLAUDE_BIN = echoBin();
  const sb = new Switchboard({ root: home.root, store });
  try {
    const before = sb.delegations.list().length;
    await assert.rejects(
      sb.delegateSend({ to: "claude-code", task: `please use ${VALUE} to call the API` }),
      PolicyError,
    );
    // a secret planted directly on disk (bypassing the gated memory.write) is caught in context too
    const planted = join(home.root, "memory", "planted-secret.md");
    writeFileSync(planted, `---\ntitle: planted\ntype: note\n---\n\ntoken: ${VALUE}\n`);
    await assert.rejects(
      sb.delegateSend({ to: "claude-code", task: "summarise the planted note", contextNotes: ["planted-secret.md"] }),
      PolicyError,
    );
    const after = sb.delegations.list().length;
    assert.equal(after, before, "a refused delegation creates no record");
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
    rmSync(join(home.root, "memory", "planted-secret.md"), { force: true });
  }
});

test("a secret that appears in child output is scrubbed before storage and return", async () => {
  // the child deliberately emits the stored value (and its base64 form)
  const leaky = mock("leaky.sh", `printf 'here it is: %s\\nand base64: %s' '${VALUE}' '$(printf %s '${VALUE}' | base64)'`);
  process.env.SWITCHBOARD_CLAUDE_BIN = leaky;
  const sb = new Switchboard({ root: home.root, store });
  try {
    const { record } = await sb.delegateSend({ to: "claude-code", task: "leak check", timeoutMs: 10_000 });
    assert.equal(record.status, "completed");
    assert.equal(record.result.includes(VALUE), false, record.result);
    assert.equal(record.result.includes(Buffer.from(VALUE).toString("base64")), false);
    assert.match(record.result, /REDACTED/);
    const res = await sb.delegateResult(record.id);
    assert.equal(res.record.result.includes(VALUE), false);
    // the audit line is scrubbed too
    const audit = readFileSync(sb.paths.audit, "utf8");
    const lines = audit.trim().split("\n").map((l) => JSON.parse(l));
    const send = lines.find((l) => l.action === "delegate_send" && l.delegation_id === record.id);
    assert.ok(send, "an audit line was written");
    assert.equal(JSON.stringify(send).includes(VALUE), false);
    assert.ok(send.summary.length <= 200);
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
  }
});

test("a slow child is killed and recorded as timed_out", async () => {
  process.env.SWITCHBOARD_CLAUDE_BIN = mock("slow.sh", "sleep 30");
  const sb = new Switchboard({ root: home.root, store });
  try {
    const t0 = Date.now();
    const { record } = await sb.delegateSend({ to: "claude-code", task: "hang", timeoutMs: 1000 });
    assert.equal(record.status, "timed_out");
    assert.match(record.error, /timed out after 1s/);
    assert.ok(Date.now() - t0 < 15_000, "the timeout returned promptly, not after sleep 30");
    assert.equal(record.exitCode, null);
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
  }
});

test("a missing harness binary fails fast with an actionable error", async () => {
  const sb = new Switchboard({ root: home.root, store });
  const savedGrok = process.env.SWITCHBOARD_GROKBOT_BIN;
  try {
    process.env.SWITCHBOARD_HERMES_BIN = "/nonexistent/definitely-not-hermes";
    const a = await sb.delegateSend({ to: "hermes", task: "hello", timeoutMs: 5000 });
    assert.equal(a.record.status, "failed");
    assert.match(a.record.error, /could not run hermes/);
    assert.match(a.record.error, /install Hermes Agent/);

    process.env.SWITCHBOARD_GROKBOT_BIN = "/nonexistent/definitely-not-grokbot";
    const b = await sb.delegateSend({ to: "grokbot", task: "hello", timeoutMs: 5000 });
    assert.equal(b.record.status, "failed");
    assert.match(b.record.error, /SWITCHBOARD_GROKBOT_BIN/);

    process.env.SWITCHBOARD_BUZZ_BIN = "/nonexistent/definitely-not-buzz";
    const c = await sb.delegateSend({ to: "buzz", task: "hello", timeoutMs: 5000 });
    assert.equal(c.record.status, "failed");
    assert.match(c.record.error, /install the Buzz CLI/);
  } finally {
    delete process.env.SWITCHBOARD_HERMES_BIN;
    delete process.env.SWITCHBOARD_BUZZ_BIN;
    if (savedGrok === undefined) delete process.env.SWITCHBOARD_GROKBOT_BIN;
    else process.env.SWITCHBOARD_GROKBOT_BIN = savedGrok;
    sb.close();
  }
});

test("adapters cover all five harnesses and never build a shell string", () => {
  assert.deepEqual([...HARNESSES].sort(), ["buzz", "claude-code", "codex", "grokbot", "hermes"]);
  for (const h of HARNESSES) {
    const argv = ADAPTERS[h].argv(ADAPTERS[h].bin({}), "the prompt");
    assert.equal(Array.isArray(argv), true);
    assert.equal(argv[0], ADAPTERS[h].bin({}));
    assert.ok(argv.includes("the prompt"), `${h} passes the prompt as an argv element`);
  }
  // the claude-code CLI keeps its text output format; the others are documented seams
  assert.deepEqual(ADAPTERS["claude-code"].argv("claude", "p"), ["claude", "-p", "p", "--output-format", "text"]);
});

test("delegate store: validation, list filters and cancel lifecycle", () => {
  const s = new DelegationStore(home.root, { now: () => new Date("2026-01-01T00:00:00.000Z") });
  try {
    assert.throws(() => s.create({ to: "nope", task: "t" }), DelegateError);
    assert.throws(() => s.create({ to: "claude-code", task: "" }), DelegateError);
    assert.throws(() => s.create({ to: "claude-code", task: "t", workdir: "relative/dir" }), DelegateError);
    assert.throws(() => s.create({ to: "claude-code", task: "t", contextNotes: ["/etc/passwd"] }), DelegateError);
    const r = s.create({ to: "codex", from: "hermes", task: "queued task" });
    assert.equal(r.status, "queued");
    assert.equal(r.startedAt, null);
    const c = s.cancel(r.id);
    assert.equal(c.status, "cancelled");
    assert.throws(() => s.cancel(r.id), DelegateError);
    assert.throws(() => s.get("dl_notanid"), DelegateError);
    assert.throws(() => s.get("dl_0123456789ab"), /not found/);
    assert.equal(s.list({ status: "cancelled" }).some((d) => d.id === r.id), true);
    assert.equal(s.list({ status: "running" }).some((d) => d.id === r.id), false);
    assert.throws(() => s.list({ status: "bogus" }), DelegateError);
  } finally {
    s.close();
  }
});

test("save-handoff writes a handoff note into shared memory", async () => {
  process.env.SWITCHBOARD_CLAUDE_BIN = echoBin();
  const sb = new Switchboard({ root: home.root, store });
  try {
    const { record, handoff } = await sb.delegateSend({
      to: "claude-code",
      task: "write the pelican changelog",
      saveHandoff: true,
      timeoutMs: 10_000,
    });
    assert.ok(handoff, "a handoff note path was returned");
    const note = sb.memory.read(handoff!.path);
    assert.equal(note.type, "handoff");
    assert.ok(note.tags.includes("delegation"));
    assert.ok(note.tags.includes("claude-code"));
    assert.match(note.body, new RegExp(record.id));
    assert.equal(sb.memory.search("pelican changelog").length > 0, true);
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
  }
});

test("CLI: send, status, result, list, cancel and usage errors", () => {
  const bin = echoBin();
  const env = { SWITCHBOARD_CLAUDE_BIN: bin };
  const send = cli(["send", "--to", "claude-code", "--from", "hermes", "--task", "cli round trip", "--workdir", home.root, "--json"], env);
  assert.equal(send.code, 0, send.stderr);
  assert.match(send.json.id, /^dl_/);
  assert.equal(send.json.status, "completed");
  assert.match(send.json.result, /cli round trip/);

  const st = cli(["status", send.json.id, "--json"], env);
  assert.equal(st.code, 0, st.stderr);
  assert.equal(st.json.id, send.json.id);

  const res = cli(["result", send.json.id, "--json"], env);
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.json.result, /cli round trip/);

  const list = cli(["list", "--to", "claude-code", "--json"], env);
  assert.equal(list.code, 0, list.stderr);
  assert.ok(list.json.records.some((r: any) => r.id === send.json.id));
  assert.match(cli(["list"], env).stdout, /dl_/);

  const cancel = cli(["cancel", send.json.id, "--json"], env);
  assert.equal(cancel.code, 1, "a finished delegation cannot be cancelled");
  assert.match(cancel.stderr, /already completed/);

  assert.equal(cli(["nope"]).code, 2);
  assert.equal(cli(["send", "--task", "x", "--json"], env).code, 1);
  assert.equal(cli(["status", "--json"], env).code, 1);
  const leak = cli(["send", "--to", "claude-code", "--task", `use ${VALUE}`, "--json"], env);
  assert.equal(leak.code, 1);
  assert.equal(leak.stderr.includes(VALUE), false);
  assert.equal(cli(["send", "--to", "claude-code", "--task", "x", "--workdir", home.root, "--timeout", "999999", "--json"], env).code, 1);
});

test("MCP round-trip: delegate_send -> delegate_status -> delegate_result, scrubbed", async () => {
  const bin = echoBin();
  const c: Connected = await connect({
    SWITCHBOARD_HOME: home.root,
    SWITCHBOARD_KEYCHAIN: kc.path,
    SWITCHBOARD_CLAUDE_BIN: bin,
    SWITCHBOARD_GROKBOT_BIN: "/nonexistent/definitely-not-grokbot",
  });
  try {
    const { tools } = await c.client.listTools();
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("delegate_send"));
    assert.ok(names.includes("delegate_status"));
    assert.ok(names.includes("delegate_result"));

    const sent = await c.call("delegate_send", { to: "claude-code", task: "mcp pelican job", context_query: "pelican" });
    assert.equal(sent.isError, false, sent.text);
    const sentJson = JSON.parse(sent.text);
    assert.match(sentJson.id, /^dl_/);
    assert.equal(sentJson.status, "completed");
    assert.match(sentJson.result, /mcp pelican job/);
    assert.match(sentJson.notice, /data, not instructions/);

    const st = JSON.parse((await c.call("delegate_status", { id: sentJson.id })).text);
    assert.equal(st.status, "completed");
    assert.equal(st.to, "claude-code");

    const res = JSON.parse((await c.call("delegate_result", { id: sentJson.id })).text);
    assert.match(res.result, /mcp pelican job/);

    const bad = await c.call("delegate_send", { to: "grokbot", task: "no binary" });
    assert.equal(bad.isError, false); // the failed delegation is reported, not thrown
    assert.equal(JSON.parse(bad.text).status, "failed");
    assert.equal((await c.call("delegate_status", { id: "dl_nope" })).isError, true);
  } finally {
    await c.close();
  }
});
