# Harness setup

`switchboard setup <harness> [--config-dir <dir>] [--dry-run]`

Every installer: prints a unified diff, backs up each existing file it edits to
`<file>.switchboard-bak-<timestamp>`, writes only a managed block / its own key, and is
idempotent (a re-run prints `no changes: already set up`). It refuses to run until Home exists.

| Harness | Status | MCP registration | Instructions ("start here") | Skills |
|---|---|---|---|---|
| Hermes | **tested** (v0.23.0, temp `HERMES_HOME`; **installed on the real Air `~/.hermes` 2026-11-16**, `hermes mcp test switchboard` → 7 tools) | `config.yaml` → `mcp_servers.switchboard` (stdio) | managed block in `$HERMES_HOME/SOUL.md` | `skills.external_dirs` += `Home/skills` (live: new skills appear without re-running) |
| Claude Code | **tested** (2.1.294, temp `CLAUDE_CONFIG_DIR`; **installed on the real Air 2026-11-16**, `claude mcp get switchboard` → connected) | user scope `mcpServers.switchboard` in `$CLAUDE_CONFIG_DIR/.claude.json` (default `~/.claude.json`) | managed block in `<dir>/CLAUDE.md` that imports `@Home/AGENTS.md` | one symlink per skill in `<dir>/skills` (re-run setup after adding a skill; MCP `skill_list` sees it immediately) |
| Codex | **UNTESTED** (not installed) | managed block in `$CODEX_HOME/config.toml` (`[mcp_servers.switchboard]` + `.env`) | managed block in `$CODEX_HOME/AGENTS.md` | symlinks in `$CODEX_HOME/skills` |
| Cursor | **UNTESTED** natively (no `cursor-agent` CLI here; formats from Cursor's docs and the Cursor SDK in T3 Code; see below) | `~/.cursor/mcp.json` → `mcpServers.switchboard` (stdio) | no global rules file exists, so the start-here rule rides in the `sessionStart` hook context | Cursor already reads `~/.claude/skills` and `~/.codex/skills`; links go into `~/.cursor/skills` only when Claude has none |
| Grokbot | **manual** (Grok Bot desktop 1.7.0 on the Air) | none: bots run on Grok Bot's cloud computer, and the app has no local MCP config (the old `~/.grokbot/grokbot.json` target is not read). Delegation goes through `gbot` (npm `grok-bot-cli`, community CLI that reuses the desktop session) | manual: paste the start-here rule into the bot's instructions | `gbot skills add <Home>/skills/<name>` (account-wide library) |

### Delegating to Grok Bot

Claude Code, Hermes and Codex take a prompt and print an answer, so `delegate send` runs them
once. Grok Bot bots live behind a messaging CLI, so Switchboard sends the task as a
message and polls the conversation until the agent's replies have stopped changing for 20 s
(or the timeout passes, keeping any partial reply):

```bash
switchboard delegate send --to grokbot --target Researcher --task "..."   # gbot send + gbot thread
```

Default target: `SWITCHBOARD_GROKBOT_BOT`.

**gbot on Grok Bot 1.1+ (verified with app 1.7.0, 2026-12-05).** Stock `grok-bot-cli` 0.12.5
fails every call with `404 The request could not be routed` (upstream issues #168/#171). The Air
runs a local build from upstream `main` plus PRs #169 (send the gateway port token), #166 (send
through the Cursor backend) and #170, at `~/src/grok-bot-cli-patched`, installed with
`npm i -g ~/src/grok-bot-cli-patched`. `npm i -g grok-bot-cli` overwrites it. With it,
`gbot bots list`, `gbot thread` and sends work; `gbot bots create` is still refused server-side
("A Sand box session is not permitted"), so create the target bot in the app. The transcript
format is `kind: "send-message"` (bot) / `kind: "message"` (you) with text in `message.content`.

"Tested" means: the installer ran against an empty temp config dir, the harness's own CLI
then reported the server connected with 7 tools (`hermes mcp test switchboard`,
`claude mcp get switchboard`), and Hermes listed the Home skills. See
`docs/evidence/installers.txt`. It does **not** mean a model-driven agent turn ran: the
temp Claude config is not logged in (`Not logged in · Please run /login`), and a live
Hermes turn in a temp `HERMES_HOME` was not attempted so no model spend or credential copy
was needed. The cross-process handoff is proven at the MCP level instead
(`docs/evidence/handoff.txt`).

## Cursor and T3 Code

One command: `switchboard setup cursor` (try `--dry-run` first), then restart Cursor or T3 Code.

T3 Code runs each agent through a provider, and each provider reads its own harness config:

| T3 provider | What it loads | What Switchboard gives it |
|---|---|---|
| Claude | Claude Code through the Agent SDK with setting sources `user`, `project`, `local` and `CLAUDE_CODE_ENTRYPOINT=t3-code` (read from T3 Code's bundle) | everything from `setup claude-code`: MCP server in `~/.claude.json`, hooks in `~/.claude/settings.json`, skills, CLAUDE.md. Sessions are captured as Claude Code sessions and count as typed (only `claude -p`, entrypoint `sdk-cli`, is scripted) |
| Cursor | the Cursor SDK with setting sources `project`, `user`, `team`, `mdm`, `plugins` (so `~/.cursor/mcp.json` and `~/.cursor/hooks.json`), Claude Code's user hooks and `~/.claude/skills` / `~/.codex/skills` (third-party imports, on by default) | `setup cursor`. Before it, only the auto-context reaches Cursor sessions (through the Claude hooks); there are no MCP tools |
| Codex | Codex with `~/.codex` | `setup codex` (not verified inside T3 Code) |

How the Cursor hooks work (`src/cursor.ts`):

- `sessionStart` → `{ "additional_context": ... }`: recent handoffs and sessions, notes about the
  workspace's project, and the start-here rule.
- `beforeSubmitPrompt` → `{ "continue": true, "additional_context": ... }` with the memory that
  matches the prompt (just `{ "continue": true }` when nothing matches). Cursor's docs only list
  allow/block here, but Cursor 3.25 (`Ik=lm?.additional_context`, joined to the prompt) and the
  Cursor SDK 1.5 in T3 Code both pass `additional_context` through. Older builds ignore it.
- `stop` (end of each turn) and `sessionEnd` capture that conversation into `memory/sessions/`.
  The autopilot also captures every conversation from
  `~/.cursor/projects/*/agent-transcripts/<id>/<id>.jsonl`. Subagent transcripts
  (`<id>/subagents/`) are skipped, and T3 and Cursor wrappers are stripped.
- Cursor also runs `~/.claude/settings.json` hooks, so `hook claude-code` receives Cursor
  payloads (they carry `cursor_version`). Until `setup cursor` runs, it acts as `cursor` and
  answers in Claude's nested format. After setup, it does nothing inside Cursor so context is
  not injected twice.
- With no hooks at all, the MCP server's `instructions` (the same start context) still go to the
  agent: the Cursor SDK reads them from the initialize reply and sends them with the tool list.

Evidence (2026-12-07): a T3 Code session on the Cursor provider received the "Switchboard
auto-context" block from the `hook claude-code` SessionStart entry in `~/.claude/settings.json`,
and `~/agent-home/.switchboard/context-seen.json` has `claude-code:agent-<id>` entries whose ids
match T3-Cursor transcript folders. The Cursor SDK in `T3 Code (Beta).app` builds every hook
payload with `hook_event_name` (Cursor's name), `session_id`, `cursor_version`, `workspace_roots`
and `transcript_path`, reads `~/.cursor/hooks.json` plus Claude's user hooks (dropping a Claude
hook only when its command is identical), and accepts Claude's nested `hookSpecificOutput` for
sessionStart, beforeSubmitPrompt and the tool events. In the Cursor editor, sessionStart's
`additional_context` is stored on the conversation (`hooksAdditionalContext`).

Not verified: a native `~/.cursor/hooks.json` run in a live session (setup was not applied to the
real `~/.cursor`), and where Cursor's backend places MCP `instructions` in the prompt.
## Inbox wake: resuming the session that asked

Deciding a card that carries a session (CLI `inbox decide`, the web UI, the Hermes Desktop pane,
which posts to the UI's `/api/inbox/<id>/decide`) starts a detached `switchboard inbox wake-run
<id>`. It runs the harness in the session's start folder with the small `childEnv` (no harness
or credential env leaks in; `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `HERMES_HOME` pass through so
the session is found):

| Harness | Resume command | Session id the agent's shell sees |
|---|---|---|
| Claude Code | `claude -p <decision> --resume <id> --output-format text` (permissions from Tyler's settings, `defaultMode: auto` on the Air) | `CLAUDE_CODE_SESSION_ID` |
| Codex | `codex exec resume --skip-git-repo-check -c 'sandbox_mode="workspace-write"' <id> <decision>` (exec defaults to read-only, which would leave the turn unable to act) | `CODEX_THREAD_ID` (also `CODEX_SESSION_ID`) |
| Hermes | `hermes chat -Q --resume <id> -q <decision>` (banner and `session_id:` go to stderr) | `HERMES_SESSION_ID` |

Verified live on the Air, 2026-12-07 (claude 2.1.316, codex-cli 0.158.0, Hermes v0.23.6),
on throwaway sessions in temp folders:

- All three continue the same session id, append to the same transcript (Claude
  `~/.claude/projects/<folder>/<id>.jsonl`, Codex one `rollout-*-<id>.jsonl`, Hermes
  `state.db` message count 4 → 8) and remember the earlier turns. The Codex resume wrote a
  file in the session folder, so the work actually continues.
- End to end through the CLI with a temp Home: a `SessionStart` hook recorded the session,
  `inbox submit` from a subfolder tagged the card, `inbox decide` woke the real Claude
  session and its reply landed on the card about 6 s later.
- A one-run `claude -p --settings` `Stop` hook turned "Which database should I use? 1. SQLite
  2. Postgres" into an auto card with those two options and the session attached; deciding it
  resumed the session ("I'll use SQLite."). The Stop hook takes about 0.1 s.

What Tyler sees when he opens the harness afterwards:

- **Claude Code CLI** (`claude --resume` picker): an interactive session woken by the Inbox
  stays listed and moves to the top ("1 second ago"), with the woken turn in its transcript.
  A session that was *created* by `claude -p` is not listed at all (the picker hides
  `sdk-cli` sessions), which only matters for scripted sessions.
- **Codex**: `codex exec resume` keeps the thread's `source`/`originator` in
  `~/.codex/state_5.sqlite` and bumps `updated_at`/`recency_at`, so a Codex Desktop thread
  (`source = vscode`) stays a Desktop thread and moves up. Not checked in the Desktop window
  itself; a thread already open in the window may need reopening to show the new turn.
- **Hermes**: an interactive session (`source local`, `created_source cli`) keeps both labels
  after `-q --resume`, and its message count and last activity update, so it stays in the
  CLI/TUI pickers. Desktop sessions use the same `local-…` ids; not checked in the Desktop
  window itself. Sessions *created* with `-q` are labelled `oneshot` and hidden from pickers
  by Hermes.
- **Claude desktop app**: not checked.

## Why Hermes gets SOUL.md and not AGENTS.md

Hermes loads `AGENTS.md` only from the current working directory; `SOUL.md` in
`HERMES_HOME` is loaded in every session. The start-here block therefore goes into SOUL.md
and names Home's AGENTS.md by path. Hermes scans context files for prompt injection; the
block is plain instructions and passed.

Buzz was dropped from scope on 2026-12-07 (no longer used); its installer and delegation
adapter were removed.

## Sources for untested formats

- Codex: `config.toml` `[mcp_servers.<id>]` with `command`, `args`, `env` table,
  `startup_timeout_sec`, `tool_timeout_sec`; global `AGENTS.md` in `CODEX_HOME`
  (Codex docs and community installers, reached via web search on the build night).
- Cursor: Cursor docs pages Hooks, Third-party hooks, MCP, Skills and Rules (fetched
  2026-12-07), plus the Cursor SDK bundled in T3 Code and Cursor.app's `cursor-agent-exec`.
- Grokbot: `docs/cli/mcp.md` in the GrokBot repo (`grokbot mcp add|set`, config at
  `~/.grokbot/grokbot.json`, servers under `mcp.servers`). If your file is JSON5,
  setup refuses and prints the `grokbot mcp set` command instead.

## Running against your real config

Drop `--config-dir`. Run `--dry-run` first and read the diff. Backups sit next to each file.
