import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initHome } from "../src/home.js";
import { captureSessions, CaptureSources, listDigests } from "../src/capture.js";
import { cursorProjectDir, cursorStamp } from "../src/capture-cursor.js";
import { runSetup } from "../src/installers/index.js";

function sandbox() {
  const base = mkdtempSync(join(tmpdir(), "sb-cursor-"));
  const root = join(base, "home");
  initHome(root);
  const sources: CaptureSources = {
    claudeDir: join(base, "claude"), codexDir: join(base, "codex"), hermesDir: join(base, "hermes"), cursorDir: join(base, "cursor"),
  };
  return { base, root, sources, cleanup: () => rmSync(base, { recursive: true, force: true }) };
}

const OLD = Date.now() - 10 * 60_000;

async function setup(root: string, dir: string, dryRun = false) {
  const lines: string[] = [];
  await runSetup("cursor", { root, configDir: dir, dryRun, log: (s) => lines.push(s) });
  return lines.join("\n");
}

const T3_WRAP = (said: string, when = "Monday, Dec 7, 2026, 7:23 PM (UTC-7)") =>
  `<timestamp>${when}</timestamp>\n<user_query>\n<t3_code_orchestration_instructions>## T3 Code orchestration\nUse delegate_task.</t3_code_orchestration_instructions>\n\n` +
  `<user_request>\n${said}\n</user_request>\n\n<runtime_info>you are running in T3 Code through the Cursor harness</runtime_info>\n` +
  `<pull_request_linking>Link each PR</pull_request_linking>\n</user_query>`;

function cursorTranscript(dir: string, slug: string, id: string, rows: unknown[], sub?: unknown[]) {
  const d = join(dir, "projects", slug, "agent-transcripts", id);
  mkdirSync(d, { recursive: true });
  const file = join(d, `${id}.jsonl`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  utimesSync(file, OLD / 1000, OLD / 1000);
  if (sub) {
    mkdirSync(join(d, "subagents"), { recursive: true });
    writeFileSync(join(d, "subagents", "child-1.jsonl"), sub.map((r) => JSON.stringify(r)).join("\n") + "\n");
  }
  return file;
}

const user = (text: string) => ({ role: "user", message: { content: [{ type: "text", text }] } });
const assistant = (text: string, tool?: { name: string; input: unknown }) => ({
  role: "assistant",
  message: { content: [...(text ? [{ type: "text", text }] : []), ...(tool ? [{ type: "tool_use", ...tool }] : [])] },
});

// ---------------------------------------------------------------- installer

test("cursor setup: dry run writes nothing; mcp.json + hooks.json + skill links; idempotent", async () => {
  const s = sandbox();
  const dir = join(s.base, "cursor-cfg");
  try {
    const dry = await setup(s.root, dir, true);
    assert.match(dry, /dry run/);
    assert.match(dry, /\+\+\+ b.*mcp\.json/);
    assert.equal(existsSync(dir), false, "dry run must not create the config dir");

    await setup(s.root, dir);
    const mcp = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8"));
    assert.equal(mcp.mcpServers.switchboard.type, "stdio");
    assert.deepEqual(mcp.mcpServers.switchboard.env, { SWITCHBOARD_HOME: s.root });
    assert.match(mcp.mcpServers.switchboard.args.join(" "), /cli\.js mcp$/);
    const hooks = JSON.parse(readFileSync(join(dir, "hooks.json"), "utf8"));
    assert.equal(hooks.version, 1);
    assert.deepEqual(Object.keys(hooks.hooks).sort(), ["beforeSubmitPrompt", "sessionEnd", "sessionStart", "stop"]);
    for (const list of Object.values<any[]>(hooks.hooks)) {
      assert.equal(list.length, 1);
      assert.match(list[0].command, /SWITCHBOARD_HOME='.*' '.*node.*' '.*cli\.js' hook cursor$/);
      assert.equal(typeof list[0].timeout, "number");
    }
    const skills = readdirSync(join(dir, "skills"));
    assert.ok(skills.length > 0 && skills.every((n) => lstatSync(join(dir, "skills", n)).isSymbolicLink()));

    assert.match(await setup(s.root, dir), /no changes: already set up/);
  } finally {
    s.cleanup();
  }
});

test("cursor setup: keeps other MCP servers and hooks, replaces an old Switchboard hook, backs up", async () => {
  const s = sandbox();
  const dir = join(s.base, "cursor-cfg");
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "mcp.json"), JSON.stringify({ mcpServers: { linear: { url: "https://mcp.linear.app/sse" } } }));
    const theirs = { command: "./hooks/audit.sh" };
    const stale = { command: "SWITCHBOARD_HOME='/old' '/usr/bin/node' '/old/dist/src/cli.js' hook cursor", timeout: 99 };
    writeFileSync(join(dir, "hooks.json"), JSON.stringify({ version: 1, hooks: { stop: [theirs, stale], afterFileEdit: [theirs] } }));
    await setup(s.root, dir);
    const mcp = JSON.parse(readFileSync(join(dir, "mcp.json"), "utf8"));
    assert.deepEqual(Object.keys(mcp.mcpServers).sort(), ["linear", "switchboard"]);
    assert.equal(mcp.mcpServers.linear.url, "https://mcp.linear.app/sse");
    const hooks = JSON.parse(readFileSync(join(dir, "hooks.json"), "utf8"));
    assert.deepEqual(hooks.hooks.afterFileEdit, [theirs]);
    assert.equal(hooks.hooks.stop.length, 2);
    assert.deepEqual(hooks.hooks.stop[0], theirs);
    assert.match(hooks.hooks.stop[1].command, new RegExp(`SWITCHBOARD_HOME='${s.root}'`));
    assert.ok(readdirSync(dir).some((f) => f.startsWith("mcp.json.switchboard-bak-")));
    assert.ok(readdirSync(dir).some((f) => f.startsWith("hooks.json.switchboard-bak-")));
  } finally {
    s.cleanup();
  }
});

// ---------------------------------------------------------------- capture

test("cursorStamp and cursorProjectDir read what Cursor writes", () => {
  assert.equal(cursorStamp("<timestamp>Monday, Dec 7, 2026, 7:23 PM (UTC-7)</timestamp>"), "2026-12-08T02:23:00.000Z");
  assert.equal(cursorStamp("<timestamp>Tuesday, Dec 8, 2026, 2:29 AM (UTC)</timestamp>"), "2026-12-08T02:29:00.000Z");
  assert.equal(cursorStamp("<timestamp>Monday, Dec 7, 2026, 12:05 AM (UTC+5:30)</timestamp>"), "2026-12-06T18:35:00.000Z");
  assert.equal(cursorStamp("no stamp"), "");
  const base = mkdtempSync(join(tmpdir(), "sb-slug-"));
  try {
    mkdirSync(join(base, "Users", "me", "my_app.v2", "web"), { recursive: true });
    mkdirSync(join(base, "Users", "me", "my"), { recursive: true });
    assert.equal(cursorProjectDir("Users-me-my-app-v2-web", base), join(base, "Users", "me", "my_app.v2", "web"));
    assert.equal(cursorProjectDir("Users-me-gone", base), "");
    assert.equal(cursorProjectDir("empty-window", base), "");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("capture: Cursor transcripts keep only the person's words, skip subagents, one note per conversation", () => {
  const s = sandbox();
  try {
    const id = "agent-6958d606-77a5-4e15-9011-a28268056250";
    cursorTranscript(
      s.sources.cursorDir!,
      "Users-me-nowhere-proj",
      id,
      [
        user(T3_WRAP("Fix the Sundae login redirect")),
        assistant("I'll look at the auth route.", { name: "Read", input: { path: "/Users/me/proj/auth.ts" } }),
        assistant("", { name: "StrReplace", input: { path: "/Users/me/proj/auth.ts", old_string: "a", new_string: "b" } }),
        assistant("", { name: "Write", input: { path: "/Users/me/proj/auth.test.ts", contents: "x" } }),
        user("<timestamp>Monday, Dec 7, 2026, 7:40 PM (UTC-7)</timestamp>\n<user_query>\nnow ship it\n</user_query>"),
        assistant("Shipped: the redirect now goes to /home."),
      ],
      [user("<user_query>SUBAGENT PROMPT</user_query>"), assistant("SUBAGENT REPLY")],
    );
    cursorTranscript(s.sources.cursorDir!, "Users-me-other", id, [user("<user_query>older copy</user_query>")]);
    utimesSync(join(s.sources.cursorDir!, "projects", "Users-me-other", "agent-transcripts", id, `${id}.jsonl`), OLD / 1000 - 60, OLD / 1000 - 60);
    cursorTranscript(s.sources.cursorDir!, "Users-me-proj", "agent-empty", [user("<timestamp>x</timestamp>\n<user_query>\n</user_query>")]);

    const r = captureSessions(s.root, { sources: s.sources });
    assert.equal(r.written.length, 1, r.written.join(", "));
    const [d] = listDigests(s.root);
    assert.equal(d.harness, "cursor");
    assert.equal(d.sessionId, id);
    const note = readFileSync(join(s.root, "memory", r.written[0]), "utf8");
    assert.match(note, /title: "Cursor: Fix the Sundae login redirect"/);
    assert.match(note, /date: 2026-12-08/);
    assert.match(note, /1\. Fix the Sundae login redirect\n2\. now ship it\n/);
    assert.match(note, /`\/Users\/me\/proj\/auth\.ts`/);
    assert.match(note, /`\/Users\/me\/proj\/auth\.test\.ts`/);
    assert.match(note, /## Where it ended\n\n> Shipped: the redirect now goes to \/home\./);
    for (const leak of [/orchestration/, /delegate_task/, /runtime_info|T3 Code through/, /Link each PR/, /<timestamp>|Monday, Dec/, /SUBAGENT/, /older copy/]) {
      assert.doesNotMatch(note, leak);
    }
    assert.equal(captureSessions(s.root, { sources: s.sources }).written.length, 0, "unchanged transcripts are not rewritten");
  } finally {
    s.cleanup();
  }
});

function claudeSession(dir: string, id: string, prompts: string[], entrypoint: string) {
  const pdir = join(dir, "projects", "-Users-me-proj");
  mkdirSync(pdir, { recursive: true });
  const ts = new Date(OLD).toISOString();
  const rows = prompts.flatMap((p) => [
    { type: "user", cwd: "/Users/me/proj", entrypoint, timestamp: ts, sessionId: id, message: { role: "user", content: p } },
    { type: "assistant", cwd: "/Users/me/proj", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text: `ok: ${p}` }] } },
  ]);
  const file = join(pdir, `${id}.jsonl`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  utimesSync(file, OLD / 1000, OLD / 1000);
}

test("capture: T3 Code and other Agent SDK Claude sessions count as typed; only `claude -p` one-shots are scripted", () => {
  const s = sandbox();
  try {
    claudeSession(s.sources.claudeDir, "11111111-aaaa-bbbb-cccc-000000000001", ["Plan the T3 Code launch"], "t3-code");
    claudeSession(s.sources.claudeDir, "11111111-aaaa-bbbb-cccc-000000000002", ["Plan the SDK launch"], "sdk-ts");
    claudeSession(s.sources.claudeDir, "11111111-aaaa-bbbb-cccc-000000000003", ["Reply with PONG"], "sdk-cli");
    const r = captureSessions(s.root, { sources: s.sources });
    assert.deepEqual(listDigests(s.root).map((d) => d.sessionId.slice(-1)).sort(), ["1", "2"]);
    assert.equal(r.skipped, 1);
  } finally {
    s.cleanup();
  }
});

// ---------------------------------------------------------------- hooks

function hook(s: ReturnType<typeof sandbox>, harness: string, payload: Record<string, unknown>, cursorCfg = join(s.base, "cursor-cfg")) {
  const cli = join(process.cwd(), "dist", "src", "cli.js");
  const r = spawnSync(process.execPath, [cli, "hook", harness], {
    input: JSON.stringify(payload),
    env: {
      ...process.env, SWITCHBOARD_HOME: s.root, CLAUDE_CONFIG_DIR: s.sources.claudeDir, CODEX_HOME: s.sources.codexDir,
      HERMES_HOME: s.sources.hermesDir, CURSOR_CONFIG_DIR: cursorCfg,
    },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

const cursorBase = (event: string, sid: string) => ({
  hook_event_name: event, conversation_id: sid, session_id: sid, generation_id: "g1", cursor_version: "3.1.0",
  workspace_roots: ["/Users/me/proj"], transcript_path: null,
});

test("hook cursor: sessionStart context + start-here rule; prompt memory at beforeSubmitPrompt; stop captures", () => {
  const s = sandbox();
  try {
    writeFileSync(
      join(s.root, "memory", "2026-12-01-sundae.md"),
      "---\ntitle: Sundae Planner launch\ntype: note\ndate: 2026-12-01\n---\n\nSundae Planner launches January 15.\n",
    );
    writeFileSync(
      join(s.root, "memory", "2026-12-05-handoff.md"),
      `---\ntitle: Handoff from Codex\ntype: handoff\ntags: [handoff]\ndate: ${new Date().toISOString().slice(0, 10)}\nsource: codex\n---\n\nAPI is half done.\n`,
    );
    const sid = "agent-0370fc94-e6f1-4199-af4b-4d0d03696226";

    const start = hook(s, "cursor", { ...cursorBase("sessionStart", sid), is_background_agent: false, composer_mode: "agent" });
    assert.deepEqual(Object.keys(start), ["additional_context"]);
    assert.match(start.additional_context, /Switchboard auto-context/);
    assert.match(start.additional_context, /Handoff from Codex/);
    assert.match(start.additional_context, /## Switchboard \(start here\)/);

    const submit = hook(s, "cursor", { ...cursorBase("beforeSubmitPrompt", sid), prompt: "When does Sundae Planner launch?", attachments: [] });
    assert.deepEqual(Object.keys(submit), ["continue", "additional_context"]);
    assert.equal(submit.continue, true);
    assert.match(submit.additional_context, /launches January 15/);
    assert.deepEqual(hook(s, "cursor", { ...cursorBase("beforeSubmitPrompt", sid), prompt: "Write a haiku about pancakes" }), { continue: true });
    assert.equal(hook(s, "cursor", { ...cursorBase("postToolUse", sid), tool_name: "Read" }), null, "other events are ignored");

    const file = cursorTranscript(s.sources.cursorDir!, "Users-me-proj", sid, [user(T3_WRAP("When does Sundae Planner launch?")), assistant("January 15.")]);
    const stop = { ...cursorBase("stop", "6f0c1d2e-not-the-file-name"), transcript_path: file, status: "completed", loop_count: 0 };
    assert.equal(hook(s, "cursor", stop, s.sources.cursorDir), null);
    const d = listDigests(s.root).find((x) => x.sessionId === sid);
    assert.ok(d, "stop captured this session, found by its transcript file");
    assert.equal(d!.harness, "cursor");
    assert.equal(d!.cwd, "");
  } finally {
    s.cleanup();
  }
});

test("hook claude-code inside Cursor: acts as cursor in Claude's format until Cursor's own hooks exist, then steps aside", async () => {
  const s = sandbox();
  try {
    const sid = "agent-a644f79c-853a-41cb-ab42-cc2319dd17c8";
    const compat = hook(s, "claude-code", cursorBase("sessionStart", sid));
    assert.equal(compat.hookSpecificOutput.hookEventName, "SessionStart");
    assert.match(compat.hookSpecificOutput.additionalContext, /Switchboard \(start here\)/);
    assert.equal(hook(s, "claude-code", { ...cursorBase("beforeSubmitPrompt", sid), prompt: "hello there friend" }), null);
    writeFileSync(
      join(s.root, "memory", "2026-12-01-sundae.md"),
      "---\ntitle: Sundae Planner launch\ntype: note\ndate: 2026-12-01\n---\n\nSundae Planner launches January 15.\n",
    );
    const prompt = hook(s, "claude-code", { ...cursorBase("beforeSubmitPrompt", sid), prompt: "When does Sundae Planner launch?" });
    assert.equal(prompt.hookSpecificOutput.hookEventName, "UserPromptSubmit");
    assert.match(prompt.hookSpecificOutput.additionalContext, /launches January 15/);

    const cfg = join(s.base, "cursor-cfg");
    await setup(s.root, cfg);
    assert.equal(hook(s, "claude-code", cursorBase("sessionStart", sid), cfg), null, "Cursor's own hook answers instead");
    assert.match(hook(s, "cursor", cursorBase("sessionStart", sid), cfg).additional_context, /start here/);

    const claudeOwn = hook(s, "claude-code", { hook_event_name: "SessionStart", session_id: "c1", cwd: "/Users/me/proj", source: "startup" }, cfg);
    assert.ok(claudeOwn === null || claudeOwn.hookSpecificOutput, "real Claude Code payloads are untouched");
  } finally {
    s.cleanup();
  }
});
