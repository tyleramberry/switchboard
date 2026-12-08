import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import YAML from "yaml";
import { initHome } from "../src/home.js";
import { captureSessions, cleanPrompt, CaptureSources, listDigests } from "../src/capture.js";
import { runHook, healSkillLinks, keywords } from "../src/context.js";
import { runSetup } from "../src/installers/index.js";
import { renderPlist } from "../src/autopilot.js";

function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "sb-auto-"));
  const root = join(base, "home");
  initHome(root);
  const sources: CaptureSources = { claudeDir: join(base, "claude"), codexDir: join(base, "codex"), hermesDir: join(base, "hermes") };
  return { base, root, sources, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const OLD = Date.now() - 10 * 60_000;

function claudeSession(dir: string, id: string, opts: { cwd?: string; prompts: string[]; title?: string; edit?: string; reply?: string; entrypoint?: string }) {
  const pdir = join(dir, "projects", "-Users-me-proj");
  mkdirSync(pdir, { recursive: true });
  const ts = new Date(OLD).toISOString();
  const cwd = opts.cwd ?? "/Users/me/proj";
  const rows: unknown[] = [];
  for (const p of opts.prompts) {
    rows.push({ type: "user", cwd, gitBranch: "main", entrypoint: opts.entrypoint ?? "cli", timestamp: ts, sessionId: id, message: { role: "user", content: p } });
    rows.push({ type: "user", cwd, timestamp: ts, message: { role: "user", content: [{ type: "tool_result", content: "ok" }] } });
    const content: unknown[] = [{ type: "text", text: opts.reply ?? `Answered: ${p}` }];
    if (opts.edit) content.push({ type: "tool_use", name: "Edit", input: { file_path: opts.edit, old_string: "a", new_string: "b" } });
    rows.push({ type: "assistant", cwd, timestamp: ts, message: { role: "assistant", content } });
  }
  rows.push({ type: "user", isSidechain: true, cwd, timestamp: ts, message: { role: "user", content: "SIDECHAIN PROMPT" } });
  if (opts.title) rows.push({ type: "custom-title", customTitle: opts.title, sessionId: id });
  const file = join(pdir, `${id}.jsonl`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  utimesSync(file, OLD / 1000, OLD / 1000);
  return file;
}

function codexSession(dir: string, id: string, prompts: string[]) {
  const d = join(dir, "sessions", "2026", "12", "05");
  mkdirSync(d, { recursive: true });
  const ts = new Date(OLD).toISOString();
  const rows: unknown[] = [
    { timestamp: ts, type: "session_meta", payload: { id, cwd: "/Users/me/api", timestamp: ts, git: { branch: "dev" } } },
    { timestamp: ts, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n<cwd>/x</cwd>\n</environment_context>" }] } },
  ];
  for (const p of prompts) {
    rows.push({ timestamp: ts, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: p }] } });
    rows.push({ timestamp: ts, type: "response_item", payload: { type: "custom_tool_call", name: "apply_patch", input: "*** Begin Patch\n*** Update File: src/api.ts\n@@\n-a\n+b\n*** End Patch" } });
    rows.push({ timestamp: ts, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `Codex did: ${p}` }] } });
  }
  const file = join(d, `rollout-2026-12-05T10-00-00-${id}.jsonl`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  utimesSync(file, OLD / 1000, OLD / 1000);
}

function hermesDb(dir: string, sessions: { id: string; source: string; title: string; prompts: string[] }[]) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, "state.db"));
  db.exec(`CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, title TEXT, cwd TEXT, git_branch TEXT, started_at REAL, ended_at REAL,
            message_count INTEGER, last_activity_at REAL);
           CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT,
            timestamp REAL, active INTEGER DEFAULT 1);`);
  const t = OLD / 1000;
  for (const s of sessions) {
    db.prepare("INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)").run(s.id, s.source, s.title, "/Users/me", "", t, null, s.prompts.length * 2, t);
    for (const p of s.prompts) {
      db.prepare("INSERT INTO messages(session_id, role, content, tool_calls, timestamp) VALUES (?,?,?,?,?)").run(s.id, "user", p, null, t);
      const call = JSON.stringify([{ function: { name: "write_file", arguments: JSON.stringify({ path: "/Users/me/notes.md" }) } }]);
      db.prepare("INSERT INTO messages(session_id, role, content, tool_calls, timestamp) VALUES (?,?,?,?,?)").run(s.id, "assistant", `Hermes replied to ${p}`, call, t);
    }
  }
  db.close();
}

test("cleanPrompt keeps what the person typed and drops harness wrappers", () => {
  assert.equal(cleanPrompt("<system-reminder>be nice</system-reminder>\nFix the login bug"), "Fix the login bug");
  assert.equal(cleanPrompt("<t3_code_orchestration_instructions>x</t3_code_orchestration_instructions><user_request>Ship it</user_request>"), "Ship it");
  assert.equal(cleanPrompt("<command-name>/clear</command-name>"), "");
  assert.equal(cleanPrompt("# AGENTS.md instructions for /x\n..."), "");
  assert.deepEqual(keywords("What did we decide about the Sundae Planner launch date?"), ["decide", "sundae", "planner", "launch", "date"]);
});

test("capture: Claude, Codex and Hermes sessions become session notes; noise is skipped", () => {
  const s = sandbox();
  try {
    claudeSession(s.sources.claudeDir, "aaaaaaaa-1111-2222-3333-444444444444", {
      prompts: ["Plan the Sundae Planner landing page", "Use a teal hero and the headline Scoop smarter"],
      title: "Sundae landing page",
      edit: "/Users/me/proj/index.html",
    });
    claudeSession(s.sources.claudeDir, "bbbbbbbb-1111-2222-3333-444444444444", { prompts: ["Reply with PONG"], entrypoint: "sdk-cli" });
    claudeSession(s.sources.claudeDir, "b0b0b0b0-1111-2222-3333-444444444444", { prompts: ["Remember that Sundae launches Jan 15"] });
    claudeSession(s.sources.claudeDir, "cccccccc-1111-2222-3333-444444444444", {
      prompts: ["This is an automated run of a scheduled task. Scan Upwork.", "again"],
    });
    claudeSession(s.sources.claudeDir, "dddddddd-1111-2222-3333-444444444444", { cwd: "/private/var/folders/xy/T/tmp1", prompts: ["a test", "b test"] });
    codexSession(s.sources.codexDir, "01a1a9bd-83ce-7021-87aa-ff17eed0dc7f", ["Add the /health endpoint"]);
    hermesDb(s.sources.hermesDir, [
      { id: "local-abc123", source: "local", title: "Mac mini watchdog", prompts: ["Why is the mini offline?", "Install the Tailscale watchdog"] },
      { id: "cron_x", source: "cron", title: "nightly", prompts: ["run", "again"] },
    ]);

    const r = captureSessions(s.root, { sources: s.sources });
    assert.equal(r.written.length, 4, `wrote ${r.written.join(", ")}`);
    const digests = listDigests(s.root);
    assert.deepEqual(digests.map((d) => d.harness).sort(), ["claude-code", "claude-code", "codex", "hermes"]);
    assert.ok(r.written.some((p) => p.includes("remember-that-sundae")), "a one-message interactive session is kept");

    const claude = readFileSync(join(s.root, "memory", r.written.find((p) => p.includes("sundae-landing"))!), "utf8");
    assert.match(claude, /title: "Claude Code: Sundae landing page"/);
    assert.match(claude, /type: session/);
    assert.match(claude, /1\. Plan the Sundae Planner landing page/);
    assert.match(claude, /`\/Users\/me\/proj\/index.html`/);
    assert.match(claude, /## Where it ended\n\n> Answered: Use a teal hero/);
    assert.doesNotMatch(claude, /SIDECHAIN/);

    const codex = readFileSync(join(s.root, "memory", r.written.find((p) => p.includes("codex"))!), "utf8");
    assert.match(codex, /Add the \/health endpoint/);
    assert.match(codex, /`src\/api.ts`/);
    assert.doesNotMatch(codex, /environment_context/);

    const again = captureSessions(s.root, { sources: s.sources });
    assert.equal(again.written.length, 0, "unchanged sessions are not rewritten");
  } finally {
    s.cleanup();
  }
});

test("capture: token-shaped text and stored values are redacted; capture.ignore is honoured", () => {
  const s = sandbox();
  try {
    claudeSession(s.sources.claudeDir, "eeeeeeee-1111-2222-3333-444444444444", {
      prompts: ["my key is sk-ant-AAAAAAAAAAAAAAAAAAAAAAAAAAAA please use it", "thanks"],
    });
    claudeSession(s.sources.claudeDir, "ffffffff-1111-2222-3333-444444444444", { cwd: "/Users/me/private", prompts: ["secret plan", "more"] });
    writeFileSync(join(s.root, "capture.ignore"), "# folders never captured\n/Users/me/private\n");
    const r = captureSessions(s.root, { sources: s.sources });
    assert.equal(r.written.length, 1);
    const text = readFileSync(join(s.root, "memory", r.written[0]), "utf8");
    assert.doesNotMatch(text, /sk-ant-A/);
    assert.match(text, /\[REDACTED:secret\]/);
  } finally {
    s.cleanup();
  }
});

test("capture: a renamed session replaces its old note instead of duplicating it", () => {
  const s = sandbox();
  try {
    const id = "abababab-1111-2222-3333-444444444444";
    claudeSession(s.sources.claudeDir, id, { prompts: ["first thing", "second thing"] });
    const one = captureSessions(s.root, { sources: s.sources });
    claudeSession(s.sources.claudeDir, id, { prompts: ["first thing", "second thing", "third"], title: "Named later" });
    utimesSync(join(s.sources.claudeDir, "projects", "-Users-me-proj", `${id}.jsonl`), OLD / 1000 + 5, OLD / 1000 + 5);
    const two = captureSessions(s.root, { sources: s.sources });
    assert.deepEqual(two.removed, one.written);
    assert.equal(readdirSync(join(s.root, "memory", "sessions")).length, 1);
  } finally {
    s.cleanup();
  }
});

test("hook SessionStart injects other harnesses' sessions and handoffs, never this session", async () => {
  const s = sandbox();
  try {
    hermesDb(s.sources.hermesDir, [{ id: "local-h1", source: "local", title: "Sundae launch plan", prompts: ["Sundae Planner launches Jan 15", "Remember that"] }]);
    claudeSession(s.sources.claudeDir, "12121212-1111-2222-3333-444444444444", { prompts: ["this very session", "still this one"] });
    writeFileSync(
      join(s.root, "memory", "2026-12-05-handoff.md"),
      `---\ntitle: Handoff from Codex\ntype: handoff\ntags: [handoff]\ndate: ${new Date().toISOString().slice(0, 10)}\nsource: codex\n---\n\nAPI is half done; next step is auth.\n`,
    );
    const text = await runHook(s.root, "claude-code", { hook_event_name: "SessionStart", session_id: "12121212-1111-2222-3333-444444444444", cwd: "/Users/me/proj" }, { sources: s.sources });
    assert.match(text, /Switchboard auto-context/);
    assert.match(text, /Handoff from Codex/);
    assert.match(text, /Hermes: Sundae launch plan/);
    assert.doesNotMatch(text, /this very session/);
    assert.ok(!listDigests(s.root).some((d) => d.sessionId.startsWith("12121212")), "the asking session is not captured");
  } finally {
    s.cleanup();
  }
});

test("hook UserPromptSubmit injects a matching note once per session, and nothing for unrelated text", async () => {
  const s = sandbox();
  try {
    writeFileSync(
      join(s.root, "memory", "2026-11-18-mini.md"),
      "---\ntitle: Mac mini offline incident\ntype: note\ntags: [mac-mini]\ndate: 2026-11-18\n---\n\nThe mini dropped off Tailscale; the watchdog restarts Tailscale.\n",
    );
    const ev = (prompt: string) => runHook(s.root, "codex", { hook_event_name: "UserPromptSubmit", session_id: "sess-1", prompt }, { sources: s.sources });
    const first = await ev("Why did my mac mini go offline last month?");
    assert.match(first, /Mac mini offline incident/);
    assert.match(first, /watchdog restarts Tailscale/);
    assert.equal(await ev("Remind me why the mini went offline"), "", "already injected in this session");
    assert.equal(await ev("Write a haiku about pancakes"), "");
  } finally {
    s.cleanup();
  }
});

test("hook SessionEnd captures just that session right away", async () => {
  const s = sandbox();
  try {
    const id = "34343434-1111-2222-3333-444444444444";
    claudeSession(s.sources.claudeDir, id, { prompts: ["build the thing", "ship the thing"] });
    claudeSession(s.sources.claudeDir, "56565656-1111-2222-3333-444444444444", { prompts: ["other one", "other two"] });
    await runHook(s.root, "claude-code", { hook_event_name: "SessionEnd", session_id: id }, { sources: s.sources });
    assert.deepEqual(listDigests(s.root).map((d) => d.sessionId), [id]);
  } finally {
    s.cleanup();
  }
});

test("healSkillLinks adds new Home skills and drops links to deleted ones, only once setup ran", () => {
  const s = sandbox();
  try {
    const dir = join(s.base, "claude", "skills");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "README"), "not ours");
    assert.deepEqual(healSkillLinks(s.root, dir).added, [], "no Switchboard link yet: leave the dir alone");
    const skills = join(s.root, "skills");
    const first = readdirSync(skills)[0];
    symlinkSync(join(skills, first), join(dir, first));
    mkdirSync(join(skills, "gone"));
    writeFileSync(join(skills, "gone", "SKILL.md"), "---\nname: gone\n---\n");
    symlinkSync(join(skills, "gone"), join(dir, "gone"));
    rmSync(join(skills, "gone"), { recursive: true });
    mkdirSync(join(skills, "brand-new"));
    writeFileSync(join(skills, "brand-new", "SKILL.md"), "---\nname: brand-new\ndescription: x\n---\n");
    const r = healSkillLinks(s.root, dir);
    assert.ok(r.added.includes("brand-new"));
    assert.deepEqual(r.removed, ["gone"]);
    assert.ok(lstatSync(join(dir, "brand-new")).isSymbolicLink());
  } finally {
    s.cleanup();
  }
});

test("setup installs hooks: Claude settings.json keeps other hooks; Codex hooks.json; Hermes plugin enabled", async () => {
  const s = sandbox();
  const log = () => {};
  try {
    const cdir = join(s.base, "claude-cfg");
    mkdirSync(cdir, { recursive: true });
    const theirs = { matcher: "Write|Edit", hooks: [{ type: "command", command: "/their/hook.sh" }] };
    writeFileSync(join(cdir, "settings.json"), JSON.stringify({ model: "opus", hooks: { PostToolUse: [theirs], Stop: [{ hooks: [{ type: "command", command: "ping" }] }] } }));
    await runSetup("claude-code", { root: s.root, configDir: cdir, dryRun: false, log });
    await runSetup("claude-code", { root: s.root, configDir: cdir, dryRun: false, log });
    const st = JSON.parse(readFileSync(join(cdir, "settings.json"), "utf8"));
    assert.equal(st.model, "opus");
    assert.deepEqual(st.hooks.PostToolUse, [theirs]);
    assert.equal(st.hooks.Stop.length, 2, "their Stop hook kept, ours added once");
    assert.deepEqual(st.hooks.Stop[0], { hooks: [{ type: "command", command: "ping" }] });
    assert.match(st.hooks.Stop[1].hooks[0].command, /cli\.js' hook claude-code$/);
    for (const ev of ["SessionStart", "UserPromptSubmit", "SessionEnd"]) {
      assert.equal(st.hooks[ev].length, 1, `${ev} installed once`);
      assert.match(st.hooks[ev][0].hooks[0].command, /SWITCHBOARD_HOME='.*' '.*node.*' '.*cli\.js' hook claude-code$/);
    }

    const xdir = join(s.base, "codex-cfg");
    await runSetup("codex", { root: s.root, configDir: xdir, dryRun: false, log });
    const hj = JSON.parse(readFileSync(join(xdir, "hooks.json"), "utf8"));
    assert.equal(hj.hooks.SessionEnd[0].hooks[0].timeout, 3);
    assert.match(hj.hooks.Stop[0].hooks[0].command, /hook codex$/);
    assert.match(hj.hooks.UserPromptSubmit[0].hooks[0].command, /hook codex$/);

    const hdir = join(s.base, "hermes-cfg");
    mkdirSync(hdir, { recursive: true });
    writeFileSync(join(hdir, "config.yaml"), "plugins:\n  enabled:\n    - cost-nudge\n");
    await runSetup("hermes", { root: s.root, configDir: hdir, dryRun: false, log });
    const cfg = YAML.parse(readFileSync(join(hdir, "config.yaml"), "utf8"));
    assert.deepEqual(cfg.plugins.enabled, ["cost-nudge", "switchboard-context"]);
    assert.ok(existsSync(join(hdir, "plugins", "switchboard-context", "__init__.py")));
  } finally {
    s.cleanup();
  }
});

test("switchboard hook prints Claude/Codex hook JSON on stdout", () => {
  const s = sandbox();
  try {
    writeFileSync(
      join(s.root, "memory", "2026-12-01-sundae.md"),
      "---\ntitle: Sundae Planner launch\ntype: note\ndate: 2026-12-01\n---\n\nSundae Planner launches January 15.\n",
    );
    const cli = join(process.cwd(), "dist", "src", "cli.js");
    const r = spawnSync(process.execPath, [cli, "hook", "claude-code"], {
      input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "x1", prompt: "When does Sundae Planner launch?" }),
      env: {
        ...process.env, SWITCHBOARD_HOME: s.root, CLAUDE_CONFIG_DIR: s.sources.claudeDir, CODEX_HOME: s.sources.codexDir, HERMES_HOME: s.sources.hermesDir,
        CURSOR_CONFIG_DIR: join(s.base, "cursor"),
      },
      encoding: "utf8",
    });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.match(out.hookSpecificOutput.additionalContext, /launches January 15/);
  } finally {
    s.cleanup();
  }
});

test("autopilot plist runs `switchboard auto` with Home in the environment", () => {
  const p = renderPlist("/Users/me/agent-home", 600);
  assert.match(p, /<string>com\.switchboard\.autopilot<\/string>/);
  assert.match(p, /cli\.js<\/string>\n    <string>auto<\/string>/);
  assert.match(p, /<key>SWITCHBOARD_HOME<\/key>\n    <string>\/Users\/me\/agent-home<\/string>/);
  assert.match(p, /<integer>600<\/integer>/);
});
