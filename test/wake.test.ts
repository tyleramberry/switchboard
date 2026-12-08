import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { KeychainStore } from "../src/secrets/keychain.js";
import { Switchboard } from "../src/server.js";
import { InboxCard, InboxStore } from "../src/inbox.js";
import { normaliseEvent, runHook } from "../src/context.js";
import { CaptureSources } from "../src/capture.js";
import { homePaths } from "../src/home.js";
import { detectAsk, loadPrefs, reapStaleWakes, resolveSession, savePrefs, wakePrompt } from "../src/wake.js";
import { tempHome, tempKeychain, writeTestManifest } from "./helpers.js";

const VALUE = "sb-dummy-wake-" + "beef".repeat(5);
const CLI = join(fileURLToPath(new URL(".", import.meta.url)), "..", "src", "cli.js");
const BIN_VARS = ["SWITCHBOARD_CLAUDE_BIN", "SWITCHBOARD_CODEX_BIN", "SWITCHBOARD_HERMES_BIN"];

let kc: ReturnType<typeof tempKeychain>;
let store: KeychainStore;
let scratch: string;
let sources: CaptureSources;

before(async () => {
  kc = tempKeychain();
  store = new KeychainStore(kc.path);
  await store.set({ name: "TEST_TOKEN", service: "switchboard-test", account: "TEST_TOKEN" }, VALUE);
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "sb-wake-")));
  sources = { claudeDir: join(scratch, "claude"), codexDir: join(scratch, "codex"), hermesDir: join(scratch, "hermes") };
  process.env.SWITCHBOARD_KEYCHAIN = kc.path;
  process.env.SWITCHBOARD_WAKE_POLL_MS = "50";
});

after(() => {
  for (const k of BIN_VARS) delete process.env[k];
  delete process.env.SWITCHBOARD_KEYCHAIN;
  delete process.env.SWITCHBOARD_WAKE_POLL_MS;
  kc?.cleanup();
  rmSync(scratch, { recursive: true, force: true });
});

function home() {
  const h = tempHome();
  writeTestManifest(h.root);
  return h;
}

function dir(name: string): string {
  const d = join(scratch, name);
  mkdirSync(d, { recursive: true });
  return d;
}

/** A fake harness CLI: records its cwd and argv (one per line), prints `reply`, exits with `code`. */
function fakeBin(name: string, reply: string, code = 0, stderr = ""): { bin: string; log: string } {
  const log = join(scratch, `${name}.log`);
  const bin = join(scratch, `${name}.sh`);
  writeFileSync(
    bin,
    `#!/bin/sh\npwd > '${log}'\nprintf '%s' "$CODEX_HOME" > '${log}.codex-home'\nfor a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\nprintf '%s' '${reply}'\n${stderr ? `printf '%s' '${stderr}' >&2\n` : ""}exit ${code}\n`,
    { mode: 0o755 },
  );
  chmodSync(bin, 0o755);
  return { bin, log };
}

function cli(root: string, args: string[], env: Record<string, string> = {}, cwd = scratch) {
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(CLAUDE_CODE_|CODEX_|HERMES_)/.test(k)) clean[k] = v;
  const r = spawnSync(process.execPath, [CLI, "inbox", ...args], { encoding: "utf8", cwd, env: { ...clean, SWITCHBOARD_HOME: root, ...env } });
  let json: any = null;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    /* human output */
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json };
}

async function settled(sb: Switchboard, id: string, ms = 15_000): Promise<InboxCard> {
  const end = Date.now() + ms;
  for (;;) {
    const c = sb.inbox.get(id);
    if (c.wake && c.wake.status !== "waking") return c;
    if (Date.now() > end) throw new Error(`wake for ${id} did not settle: ${JSON.stringify(c.wake)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

const card = (harness: string, sessionId: string, cwd: string) => ({
  title: "Pick a font",
  summary: "Header font for the portfolio.",
  options: ["Geist (Recommended)", "Inter"],
  harness,
  sessionId,
  cwd,
});

test("hooks record the active session; Stop is its own event, not SessionEnd", async () => {
  const h = home();
  try {
    assert.equal(normaliseEvent("stop"), "Stop");
    assert.equal(normaliseEvent("Stop"), "Stop");
    assert.equal(normaliseEvent("SessionEnd"), "SessionEnd");
    const proj = dir("proj-a");
    await runHook(h.root, "claude-code", { hook_event_name: "SessionStart", session_id: "cc-111", cwd: proj }, { sources });
    await runHook(h.root, "claude-code", { hook_event_name: "UserPromptSubmit", session_id: "cc-111", cwd: join(proj, "src"), prompt: "hi there friend" }, { sources });
    assert.deepEqual(resolveSession(h.root, "claude-code", { cwd: join(proj, "src", "deep"), env: {} }), { id: "cc-111", cwd: proj }, "start folder wins; subfolders match");
    assert.equal(resolveSession(h.root, "codex", { cwd: proj, env: {} }), null, "other harnesses do not match");
    assert.equal(resolveSession(h.root, "claude-code", { cwd: dir("elsewhere"), env: {} }), null, "other folders do not match");
    assert.deepEqual(resolveSession(h.root, "claude", { cwd: "/nowhere", env: { CLAUDE_CODE_SESSION_ID: "cc-111" } }), { id: "cc-111", cwd: proj }, "env var wins and keeps the start folder");
    assert.deepEqual(resolveSession(h.root, "codex", { cwd: proj, env: { CLAUDE_CODE_SESSION_ID: "cc-111", CODEX_THREAD_ID: "cx-9" } }), { id: "cx-9", cwd: proj });
    assert.deepEqual(resolveSession(h.root, "hermes", { cwd: proj, env: { HERMES_SESSION_ID: "local-abc" } }), { id: "local-abc", cwd: proj });
    const link = join(scratch, "proj-link");
    symlinkSync(dir("proj-real"), link);
    await runHook(h.root, "codex", { hook_event_name: "SessionStart", session_id: "cx-link", cwd: link }, { sources });
    assert.deepEqual(resolveSession(h.root, "codex", { cwd: join(scratch, "proj-real"), env: {} }), { id: "cx-link", cwd: link }, "a symlinked start folder matches its resolved path");
  } finally {
    h.cleanup();
  }
});

test("inbox submit tags the card with the calling session (env var, recorded folder, override, opt-out)", async () => {
  const h = home();
  try {
    const proj = dir("proj-b");
    await runHook(h.root, "codex", { hook_event_name: "SessionStart", session_id: "cx-222", cwd: proj }, { sources });
    const base = ["submit", "--title", "T", "--summary", "S", "--option", "A", "--option", "B", "--json"];
    const byFolder = cli(h.root, [...base, "--harness", "codex"], {}, proj);
    assert.equal(byFolder.code, 0, byFolder.stderr);
    assert.deepEqual(byFolder.json.session, { id: "cx-222", cwd: proj });
    const byEnv = cli(h.root, [...base, "--harness", "claude-code"], { CLAUDE_CODE_SESSION_ID: "cc-333" }, proj);
    assert.deepEqual(byEnv.json.session, { id: "cc-333", cwd: proj });
    const override = cli(h.root, [...base, "--harness", "codex", "--session", "cx-444", "--cwd", "/tmp"], {}, proj);
    assert.deepEqual(override.json.session, { id: "cx-444", cwd: "/tmp" });
    const none = cli(h.root, [...base, "--harness", "codex", "--no-session"], {}, proj);
    assert.equal(none.json.session, null);
    const nobody = cli(h.root, [...base, "--harness", "codex"], {}, dir("unrelated"));
    assert.equal(nobody.json.session, null, "no session in an unrelated folder");
    const bad = cli(h.root, [...base, "--harness", "codex", "--session", "-rf"], {}, proj);
    assert.notEqual(bad.code, 0, "a session id cannot look like a flag");
  } finally {
    h.cleanup();
  }
});

test("deciding resumes Claude Code in the session's folder with the decision; reply stored scrubbed", async () => {
  const h = home();
  const proj = dir("proj-claude");
  const f = fakeBin("claude", `Switched to Geist. token=${VALUE}`);
  process.env.SWITCHBOARD_CLAUDE_BIN = f.bin;
  const sb = new Switchboard({ root: h.root, store });
  try {
    const c = await sb.inboxSubmit(card("claude-code", "cc-555", proj));
    const r = await sb.inboxDecide(c.id, { decision: "1", feedback: "keep the weights light", source: "test" });
    assert.equal(r.card.wake?.status, "waking", "decide returns at once with the resume in flight");
    const done = await settled(sb, c.id);
    assert.equal(done.wake?.status, "woken", JSON.stringify(done.wake));
    const [cwd, ...argv] = readFileSync(f.log, "utf8").trimEnd().split("\n");
    assert.equal(cwd, proj);
    assert.equal(argv[0], "-p");
    assert.deepEqual(argv.slice(-4), ["--resume", "cc-555", "--output-format", "text"]);
    const prompt = argv.slice(1, -4).join("\n");
    assert.match(prompt, /Pick a font/);
    assert.match(prompt, /Decision: Geist \(Recommended\)/);
    assert.match(prompt, /Feedback: keep the weights light/);
    assert.ok(!done.wake!.reply.includes(VALUE), "reply is scrubbed");
    assert.match(done.wake!.reply, /Switched to Geist/);
    assert.ok(done.wake!.finishedAt && done.pickedUpAt, "woken cards count as picked up");
    assert.equal(sb.inbox.poll({ harness: "claude-code" }).length, 0, "poll does not hand it out again");
    const st = cli(h.root, ["status", c.id]);
    assert.match(st.stdout, /resume woken/);
    assert.match(st.stdout, /reply: Switched to Geist/);
    assert.ok(!st.stdout.includes(VALUE));
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
    h.cleanup();
  }
});

test("Codex and Hermes resume argv; Hermes session lines are dropped from the reply; free text decisions", async () => {
  const h = home();
  const proj = dir("proj-multi");
  const cx = fakeBin("codex", "Codex continued.");
  const hm = fakeBin("hermes", "Session: local-777\nHermes continued.\n\nsession_id: local-777\n");
  process.env.SWITCHBOARD_CODEX_BIN = cx.bin;
  process.env.SWITCHBOARD_HERMES_BIN = hm.bin;
  const prevCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = sources.codexDir;
  const sb = new Switchboard({ root: h.root, store });
  try {
    const a = await sb.inboxSubmit(card("codex", "01a2537e-d30e-7102-9ae4-de0e1ecf0d69", proj));
    await sb.inboxDecide(a.id, { decision: "use Inter, but bolder" });
    const ad = await settled(sb, a.id);
    assert.equal(ad.wake?.status, "woken", JSON.stringify(ad.wake));
    const [cwdA, ...argvA] = readFileSync(cx.log, "utf8").trimEnd().split("\n");
    assert.equal(cwdA, proj);
    assert.deepEqual(argvA.slice(0, 6), ["exec", "resume", "--skip-git-repo-check", "-c", 'sandbox_mode="workspace-write"', "01a2537e-d30e-7102-9ae4-de0e1ecf0d69"]);
    assert.match(argvA.slice(6).join("\n"), /Decision \(his own words\): use Inter, but bolder/);
    assert.equal(readFileSync(`${cx.log}.codex-home`, "utf8"), sources.codexDir, "the resume sees the same CODEX_HOME the session lives in");
    assert.equal(ad.wake?.reply, "Codex continued.");

    const b = await sb.inboxSubmit(card("hermes", "local-777", proj));
    await sb.inboxDecide(b.id, { decision: "2" });
    const bd = await settled(sb, b.id);
    const [, ...argvB] = readFileSync(hm.log, "utf8").trimEnd().split("\n");
    assert.deepEqual(argvB.slice(0, 5), ["chat", "-Q", "--resume", "local-777", "-q"]);
    assert.equal(bd.wake?.reply, "Hermes continued.");
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CODEX_BIN;
    delete process.env.SWITCHBOARD_HERMES_BIN;
    if (prevCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = prevCodexHome;
    h.cleanup();
  }
});

test("wake failures are recorded on the card, never silent", async () => {
  const h = home();
  const proj = dir("proj-fail");
  const bad = fakeBin("claude-bad", "", 3, `boom ${VALUE}`);
  const sb = new Switchboard({ root: h.root, store });
  try {
    process.env.SWITCHBOARD_CLAUDE_BIN = bad.bin;
    const a = await sb.inboxSubmit(card("claude-code", "cc-fail", proj));
    await sb.inboxDecide(a.id, { decision: "1" });
    const ad = await settled(sb, a.id);
    assert.equal(ad.wake?.status, "failed");
    assert.match(ad.wake!.error, /exited with code 3: boom/);
    assert.ok(!ad.wake!.error.includes(VALUE), "errors are scrubbed too");
    assert.equal(ad.pickedUpAt, null, "a failed wake leaves the card for the agent's next poll");

    process.env.SWITCHBOARD_CLAUDE_BIN = join(scratch, "no-such-claude");
    const b = await sb.inboxSubmit(card("claude-code", "cc-missing", proj));
    await sb.inboxDecide(b.id, { decision: "1" });
    assert.match((await settled(sb, b.id)).wake!.error, /could not run claude-code/);

    const c = await sb.inboxSubmit(card("claude-code", "cc-gone", join(scratch, "deleted-folder")));
    await sb.inboxDecide(c.id, { decision: "1" });
    assert.match((await settled(sb, c.id)).wake!.error, /folder is gone/);

    const d = await sb.inboxSubmit(card("grokbot", "gb-1", proj));
    const dd = await sb.inboxDecide(d.id, { decision: "1" });
    assert.equal(dd.card.wake?.status, "failed");
    assert.match(dd.card.wake!.error, /cannot resume grokbot/);

    const list = cli(h.root, ["list", "--view", "resolved"]);
    assert.match(list.stdout, /resume failed/);

    const e = await sb.inboxSubmit({ ...card("claude-code", "cc-stale", proj) });
    sb.inbox.decide(e.id, { decision: "1" });
    sb.inbox.setWake(e.id, { status: "waking", start: true });
    const db = new DatabaseSync(homePaths(h.root).inboxDb);
    db.prepare("UPDATE inbox_cards SET wake_started_at = ? WHERE id = ?").run(new Date(Date.now() - 3 * 3_600_000).toISOString(), e.id);
    db.close();
    assert.equal(reapStaleWakes(sb), 1);
    assert.match(sb.inbox.get(e.id).wake!.error, /stopped without reporting back/);
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
    h.cleanup();
  }
});

test("a resumed turn that ends with a question opens the next card for the same session", async () => {
  const h = home();
  const proj = dir("proj-chain");
  const f = fakeBin("claude-chain", "Saved README.md.\n\nShould I commit it?");
  process.env.SWITCHBOARD_CLAUDE_BIN = f.bin;
  const sb = new Switchboard({ root: h.root, store });
  try {
    const a = await sb.inboxSubmit(card("claude-code", "cc-chain", proj));
    await sb.inboxDecide(a.id, { decision: "1" });
    assert.equal((await settled(sb, a.id)).wake?.status, "woken");
    const next = sb.inbox.openForSession("claude-code", "cc-chain");
    assert.equal(next.length, 1);
    assert.equal(next[0].title, "Should I commit it?");
    assert.equal(next[0].origin, "auto");
    assert.deepEqual(next[0].session, { id: "cc-chain", cwd: proj });
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
    h.cleanup();
  }
});

test("cards without a session, or with wake off, are not resumed", async () => {
  const h = home();
  const f = fakeBin("claude-off", "should not run");
  process.env.SWITCHBOARD_CLAUDE_BIN = f.bin;
  const sb = new Switchboard({ root: h.root, store });
  try {
    const a = await sb.inboxSubmit({ title: "T", summary: "S", options: ["A", "B"], harness: "claude-code" });
    assert.equal((await sb.inboxDecide(a.id, { decision: "1" })).card.wake, null);
    savePrefs(h.root, { wake: false });
    assert.equal(loadPrefs(h.root).wake, false);
    const b = await sb.inboxSubmit(card("claude-code", "cc-off", dir("proj-off")));
    assert.equal((await sb.inboxDecide(b.id, { decision: "1" })).card.wake, null);
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(!existsSync(f.log), "no harness was started");
  } finally {
    sb.close();
    delete process.env.SWITCHBOARD_CLAUDE_BIN;
    h.cleanup();
  }
});

test("detectAsk: closing questions with choices, yes/no confirmations, and what it ignores", () => {
  const numbered = detectAsk("I looked at both libraries.\n\nWhich one should I use?\n1. **Geist** - clean, modern\n2. Inter: very common\n3. `System UI`");
  assert.deepEqual(numbered?.options, ["Geist", "Inter", "System UI"]);
  assert.equal(numbered?.question, "Which one should I use?");
  assert.match(numbered!.summary, /looked at both libraries/);

  const before = detectAsk("Two ways to fix it:\n- Patch the parser\n- Rewrite the tokenizer\n\nWhich do you prefer?");
  assert.deepEqual(before?.options, ["Patch the parser", "Rewrite the tokenizer"]);

  const yes = detectAsk("Tests pass and the branch is ready.\nShould I push it to main?");
  assert.deepEqual(yes?.options, ["Yes", "No"]);
  assert.equal(yes?.question, "Should I push it to main?");

  const tail = detectAsk("Want me to open the PR?\nI'll wait for your call.");
  assert.deepEqual(tail?.options, ["Yes", "No"]);

  const dotted = detectAsk("Which color should I write to `choice.txt`? I haven't created any files yet.\n\n1. Red\n2. Blue");
  assert.equal(dotted?.question, "Which color should I write to choice.txt?");
  assert.deepEqual(dotted?.options, ["Red", "Blue"]);

  const many = detectAsk("Which option?\n1. a1\n2. b2\n3. c3\n4. d4\n5. e5\n6. f6");
  assert.equal(many?.options.length, 4);
  assert.match(many!.options[3], /Something else/);

  const steps = detectAsk("Done:\n1. Added tests\n2. Fixed the bug\n\nShould I commit these?");
  assert.deepEqual(steps?.options, ["Yes", "No"], "a list of done steps is not a set of choices");

  for (const no of [
    "All done. The tests pass.",
    "Let me know if you have any questions.",
    "Done. Anything else I can help with?",
    "Would you like me to explain how it works?",
    "Why does this fail? Because the cache was stale. Fixed it in src/cache.ts.",
    "Should I push it?\n\nActually, I went ahead and pushed it. CI is green and the deploy finished without errors, nothing left to do here.",
    "Here is the snippet:\n```js\nconst ok = confirm('Should I proceed?');\n```",
    "What does this function return? It returns the parsed config.",
    "",
  ]) {
    assert.equal(detectAsk(no), null, `no card for: ${JSON.stringify(no)}`);
  }
});

test("Stop hook turns a closing question into one card per session, scrubbed, and respects the opt-out", async () => {
  const h = home();
  const proj = dir("proj-stop");
  try {
    await runHook(h.root, "claude-code", { hook_event_name: "SessionStart", session_id: "cc-stop", cwd: proj }, { sources });
    const ask = `Both builds work. Key was ${VALUE}.\n\nWhich should I ship?\n1. The fast build\n2. The small build`;
    const out = await runHook(h.root, "claude-code", { hook_event_name: "Stop", session_id: "cc-stop", cwd: join(proj, "sub"), last_assistant_message: ask }, { sources });
    assert.equal(out, "", "Stop never injects or blocks");
    const inbox = new InboxStore(h.root);
    try {
      let cards = inbox.list("open");
      assert.equal(cards.length, 1);
      const c = cards[0];
      assert.equal(c.origin, "auto");
      assert.deepEqual(c.session, { id: "cc-stop", cwd: proj });
      assert.deepEqual(c.options.map((o) => o.label), ["The fast build", "The small build"]);
      assert.equal(c.title, "Which should I ship?");
      assert.ok(!c.summary.includes(VALUE), "summary is scrubbed");
      assert.equal(c.project, "proj-stop");

      await runHook(h.root, "claude-code", { hook_event_name: "Stop", session_id: "cc-stop", cwd: proj, last_assistant_message: "Should I also bump the version?" }, { sources });
      assert.equal(inbox.list("open").length, 1, "at most one open card per session");

      await runHook(h.root, "claude-code", { hook_event_name: "Stop", session_id: "cc-other", cwd: proj, last_assistant_message: "All done, tests pass." }, { sources });
      await runHook(h.root, "claude-code", { hook_event_name: "Stop", session_id: "cc-loop", cwd: proj, stop_hook_active: true, last_assistant_message: "Should I push?" }, { sources });
      await runHook(h.root, "grokbot", { hook_event_name: "Stop", session_id: "gb-1", cwd: proj, last_assistant_message: "Should I push?" }, { sources });
      await runHook(h.root, "claude-code", { hook_event_name: "Stop", session_id: "cc-deleg", cwd: proj, last_assistant_message: "Want me to add tests too?" }, { sources, env: { SWITCHBOARD_DELEGATED: "1" } });
      assert.equal(inbox.list("open").length, 1, "no card for statements, re-entrant stops, delegated runs, or harnesses that cannot be resumed");

      savePrefs(h.root, { autoAsk: false });
      await runHook(h.root, "codex", { hook_event_name: "stop", session_id: "cx-stop", cwd: proj, last_assistant_message: "Should I push?" }, { sources });
      assert.equal(inbox.list("open").length, 1, "opt-out honoured");
      savePrefs(h.root, { autoAsk: true });
      await runHook(h.root, "codex", { hook_event_name: "stop", session_id: "cx-stop", cwd: proj, last_assistant_message: "Should I push?" }, { sources });
      cards = inbox.list("open");
      assert.equal(cards.length, 2);
      assert.equal(cards[1].harness, "codex");
      assert.deepEqual(cards[1].options.map((o) => o.label), ["Yes", "No"]);
    } finally {
      inbox.close();
    }
    const cfg = JSON.parse(readFileSync(join(h.root, "switchboard.json"), "utf8"));
    assert.equal(cfg.inbox.autoAsk, true);
    const shown = cli(h.root, ["config", "--json"]);
    assert.equal(shown.json.autoAsk, true);
    const off = cli(h.root, ["config", "--auto-ask", "off", "--json"]);
    assert.equal(off.json.autoAsk, false);
    assert.equal(off.json.wake, true);
  } finally {
    h.cleanup();
  }
});

test("switchboard hook Stop prints nothing and exits 0 (a Claude/Codex Stop hook must never block)", () => {
  const h = home();
  try {
    const r = spawnSync(process.execPath, [CLI, "hook", "claude-code"], {
      input: JSON.stringify({ hook_event_name: "Stop", session_id: "cc-cli", cwd: scratch, last_assistant_message: "Should I deploy now?" }),
      env: { ...process.env, SWITCHBOARD_HOME: h.root, CLAUDE_CONFIG_DIR: sources.claudeDir, CODEX_HOME: sources.codexDir, HERMES_HOME: sources.hermesDir },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, "");
    const inbox = new InboxStore(h.root);
    assert.equal(inbox.list("open")[0]?.session?.id, "cc-cli");
    inbox.close();
  } finally {
    h.cleanup();
  }
});

test("wake prompt names the card and the decision, and old inbox databases gain the new columns", () => {
  const h = home();
  try {
    const p = homePaths(h.root);
    rmSync(p.inboxDb, { force: true });
    const db = new DatabaseSync(p.inboxDb);
    db.exec(`CREATE TABLE inbox_cards (id TEXT PRIMARY KEY, title TEXT NOT NULL, summary TEXT NOT NULL, harness TEXT NOT NULL,
      agent TEXT NOT NULL DEFAULT '', project TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'p2', blocking_count INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'open', options_json TEXT NOT NULL, artifacts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL,
      snoozed_until TEXT, decision TEXT, feedback TEXT, decided_at TEXT, picked_up_at TEXT, distilled_at TEXT, saved_as_rule INTEGER NOT NULL DEFAULT 0)`);
    db.prepare("INSERT INTO inbox_cards(id,title,summary,harness,options_json,created_at) VALUES ('ib_0123456789ab','Old','Old card','codex','[{\"key\":\"1\",\"label\":\"A\"},{\"key\":\"2\",\"label\":\"B\"}]','2026-12-01T00:00:00Z')").run();
    db.close();
    const inbox = new InboxStore(h.root);
    const old = inbox.get("ib_0123456789ab");
    assert.equal(old.session, null);
    assert.equal(old.wake, null);
    assert.equal(old.origin, "agent");
    const decided = inbox.decide(old.id, { decision: "2", feedback: "ok" });
    inbox.close();
    const prompt = wakePrompt(decided);
    assert.match(prompt, /"Old" \(ib_0123456789ab\)/);
    assert.match(prompt, /Decision: B\nFeedback: ok/);
  } finally {
    h.cleanup();
  }
});
