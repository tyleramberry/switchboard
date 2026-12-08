# Switchboard

One agent setup (memory, skills, secrets) for every harness.

Switchboard keeps your agent context in one local directory ("Home") and gives every
agent harness (Hermes, Claude Code, Codex, Grokbot) the same door into it: a
local stdio MCP server. Secrets live in the macOS Keychain and are *used* through
`secret_run`; no tool ever returns a secret value.

Status: Sprint 5 build, macOS only, local only. See `docs/overnight-report.md` for
what is verified and what is not.

## Quick start

```sh
npm install && npm run build
export SWITCHBOARD_HOME=~/agent-home        # default if unset
node dist/src/cli.js init                    # create Home
node dist/src/cli.js setup hermes --dry-run  # show the diff, change nothing
node dist/src/cli.js setup hermes            # apply (backs up what it edits)
node dist/src/cli.js pin                     # pin the secrets manifest (tamper-proofing)
node dist/src/cli.js doctor                 # lint the manifest (errors on interpreter + catch-all allowlists)
node dist/src/cli.js mcp                     # the MCP server (harnesses run this)
node dist/src/cli.js ui                      # local web UI (opens http://127.0.0.1:7337/?token=...)
```

## Web UI

`switchboard ui [--port N] [--no-open]` starts a local control panel over the same modules the
MCP server uses: dashboard (doctor, pin state, Home git status, needs-attention list), memory
browser and editor, handoffs, skills library, secrets manager and harness setup.

- Bound to 127.0.0.1 only. Each launch prints a URL with a random token; the page keeps it and
  sends it as a header on every API call. Requests with another Host or a cross-origin Origin
  are refused.
- No screen and no endpoint returns a secret value. Values are write-only (set or rotate);
  every API response passes through the same scrubber as the MCP tools.
- Manifest edits are validated by the parser and doctor (errors reject the save), then the
  manifest is re-pinned. Memory and skill writes go through the memory_write secret scan.
- Nothing is committed to Home's git repo unless you press Commit changes.
- Plain HTML, CSS and vanilla JS in `ui/public/`; no framework, no bundler, no new
  dependencies. Cmd+K opens a palette to jump to sections, notes and skills.

## Mac app

`desktop/` is a native SwiftUI app over the same API: every Web UI section as a native screen,
plus a menu bar badge for open Inbox decisions. It attaches to a running `switchboard ui`
through `.switchboard/ui-session.json`, or starts one for Home and stops it on quit. Build with
`cd desktop && ./scripts/build-app.sh --open`; see `desktop/README.md`.

## Automatic memory (no agent has to remember)

`switchboard setup <harness>` also installs hooks, so shared memory works whether or not the
agent decides to use it:

- **Session start** (Claude Code, Codex, Hermes): recent handoff notes, recent sessions from
  every harness (this folder first) and notes about this project are injected as context.
- **Every message**: memory is searched with the message's keywords; notes that clearly
  match are injected (each note once per session).
- **Session end** (and after every Hermes turn): the session is captured into
  `memory/sessions/` as a note: what was asked, files changed, where it ended. No model call;
  scrubbed like every other write. Scheduled runs and `claude -p` / `codex exec` one-shots are
  skipped. Folders listed in `Home/capture.ignore` are never captured.
- **Skills**: missing skill links are re-created at session start.
- **Autopilot** (`switchboard setup autopilot`): a launchd job runs `switchboard auto` every
  10 minutes: capture idle sessions, re-link skills, and `switchboard sync run` when Home has
  a git remote.
- Harnesses without hooks (Grokbot) get the same start context through the MCP
  server's `instructions`.

Codex skips new hooks until you trust them once (`codex`, then `/hooks`). Hermes loads the
`switchboard-context` plugin after a restart (`hermes gateway restart`). Check what a hook
would inject with `switchboard context --cwd <dir> --prompt "..."`.

## Layout of Home

```
$SWITCHBOARD_HOME/
  AGENTS.md               who you are and how you work; every harness reads this first
  memory/                 markdown notes with frontmatter (type, tags, date)
  memory/sessions/        session notes captured automatically from every harness
  capture.ignore          optional: folders whose sessions are never captured (one per line)
  skills/<name>/SKILL.md  standard skill folders shared by all harnesses
  secrets.manifest.yaml   secret NAMES, purposes and allowlists. Never values.
  secrets.manifest.sha256 optional pin (`switchboard pin`): tampering then fails closed
  .switchboard/           derived state (SQLite FTS index); safe to delete
```

## Docs

- `docs/design.md` - architecture, threat model, dependencies
- `docs/decisions.md` - decisions made during the build
- `docs/harnesses.md` - per-harness setup, tested vs untested
- `redteam/RESULTS.md` - the 10 attacks and their real output
- `WRITEUP.md` - sprint write-up (draft)
