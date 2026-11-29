# Sprint 6 Architecture and Shared Team Contracts

Owner: `pm`. Status: **frozen contract** for Sprint 6. Every feature branch below was
written against this document. If code and this document disagree, this document wins for
naming/paths/routes; the code wins for behavior once QA has verified it.

Base branch: `sprint6/main`. Integration branch: `sprint6/integration` (QA only).
Never merge to `main`, never push to `main`, never force-push.

---

## 0. Feature branches and merge order

| Branch | Owner | Deliverable | Touches shared files |
|---|---|---|---|
| `sprint6/1password` | backend-dev | `src/secrets/onepassword.ts`, `src/secrets/index.ts`, `src/doctor.ts` | `src/cli-main.ts` (USAGE) |
| `sprint6/git-sync` | backend-dev | `src/sync.ts` | `src/home.ts`, `src/cli-main.ts` |
| `sprint6/delegation` | backend-dev | `src/delegate.ts` | `src/home.ts`, `src/cli-main.ts`, `src/server.ts` |
| `sprint6/mysi` | backend-dev | `src/mysi.ts` | `src/home.ts`, `src/cli-main.ts`, `src/server.ts` |
| `sprint6/todo-list` | frontend-dev | `src/todos.ts` | `src/home.ts`, `src/cli-main.ts`, `src/ui/server.ts`, `ui/public/*` |
| `sprint6/audit-log` | frontend-dev | `src/audit.ts` | `src/server.ts`, `src/ui/server.ts`, `ui/public/*` |
| `sprint6/hermes-inbox-plugin` | frontend-dev | `plugins/hermes-switchboard-inbox/` | `src/home.ts`, `src/cli-main.ts`, `src/ui/server.ts` |

QA merges in exactly this order onto `sprint6/integration`:
`1password`, `git-sync`, `delegation`, `mysi`, `todo-list`, `audit-log`,
`hermes-inbox-plugin`.

**Collision map (read this before editing a shared file).** Five files are edited by three
or more branches. Section 7 gives the exact insertion anchor for each so every merge is
mechanical, not a judgment call.

---

## 1. `HomePaths` additions (`src/home.ts`)

Everything ephemeral lives under `.switchboard/` (already gitignored by `initHome`). Add
the new fields **after** `inboxArtifacts` in both the `HomePaths` interface and the
`homePaths()` return, in this exact order:

```ts
export interface HomePaths {
  root: string;
  agents: string;
  memory: string;
  skills: string;
  manifest: string;
  state: string;
  index: string;
  audit: string;
  inboxDb: string;
  inboxArtifacts: string;
  // ---- Sprint 6 additions (append here, keep this order) ----
  /** SQLite personal + agent to-do list. */
  todosDb: string;
  /** SQLite cross-harness delegation queue. */
  delegationsDb: string;
  /** SQLite MySI benchmark suites, runs, outputs, ratings. */
  mysiDb: string;
  /** Live local Web UI session descriptor for the Hermes plugin (mode 0600). */
  uiSession: string;
}
```

```ts
    audit: join(root, ".switchboard", "audit.jsonl"),
    inboxDb: join(root, ".switchboard", "inbox.db"),
    inboxArtifacts: join(root, ".switchboard", "inbox-artifacts"),
    todosDb: join(root, ".switchboard", "todos.db"),
    delegationsDb: join(root, ".switchboard", "delegations.db"),
    mysiDb: join(root, ".switchboard", "mysi.db"),
    uiSession: join(root, ".switchboard", "ui-session.json"),
```

Fixed path contract:

| Field | Path | Notes |
|---|---|---|
| `audit` | `.switchboard/audit.jsonl` | JSONL, append-only, mode 0600. Already exists. |
| `inboxDb` | `.switchboard/inbox.db` | Already exists. |
| `inboxArtifacts` | `.switchboard/inbox-artifacts/<cardId>/` | Already exists. |
| `todosDb` | `.switchboard/todos.db` | New. WAL. |
| `delegationsDb` | `.switchboard/delegations.db` | New. WAL. |
| `mysiDb` | `.switchboard/mysi.db` | New. WAL. |
| `uiSession` | `.switchboard/ui-session.json` | New. Written on `switchboard ui` start, removed on close. |

**Skill templates.** `home.ts` also grows three skill constants, appended after
`INBOX_SKILL`, and `initHome()` writes them in the same order after the `switchboard-inbox`
block:

```ts
export const TODO_SKILL = `...`;      // name: switchboard-todo
export const DELEGATE_SKILL = `...`;  // name: switchboard-delegate
export const MYSI_SKILL = `...`;      // name: switchboard-mysi
```

`initHome` addition (alphabetical is NOT the rule; this exact order is):

```ts
  dir(join(p.skills, "switchboard-todo"));
  file(join(p.skills, "switchboard-todo", "SKILL.md"), TODO_SKILL);
  dir(join(p.skills, "switchboard-delegate"));
  file(join(p.skills, "switchboard-delegate", "SKILL.md"), DELEGATE_SKILL);
  dir(join(p.skills, "switchboard-mysi"));
  file(join(p.skills, "switchboard-mysi", "SKILL.md"), MYSI_SKILL);
```

`initHome` must stay idempotent: redirect to `existing[]`, never overwrite.

### Shared conventions (do not deviate)

- **IDs:** `<prefix>_<12 lowercase hex>` (like `ib_`). Prefixes: `td_` (todo), `dl_`
  (delegation), `ms_` (mysi suite), `mr_` (mysi run), `mo_` (mysi output).
- **Timestamps:** ISO 8601 UTC strings (`new Date().toISOString()`), stored as TEXT.
- **Priority:** shared `"p0" | "p1" | "p2" | "p3"` (same vocabulary as `src/inbox.ts`).
- **Names:** `harness`, `assignee`, `agent`, `project`, `createdBy` match the existing
  `NAME_RE` in `src/inbox.ts`: `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (lowercase preferred).
- **Status enums** are per-store, listed in section 3.
- **SQLite:** `node:sqlite` `DatabaseSync` only, WAL + `busy_timeout=5000`, `BEGIN
  IMMEDIATE` transactions. No new dependencies.
- **Secret gate:** every store write path (`todos`, `delegations`, `mysi` run inputs and
  results, `audit` summaries, `sync` commit staging) calls
  `Switchboard.memoryLeakReason(text)` and refuses on a match. Read paths scrub with
  `Scrubber` before returning.

---

## 2. CLI subcommand map (`src/cli-main.ts`)

Add these cases to the `main()` switch (append before the `case "-h"`/help cases). Each
delegates to a module function with the signature `(root: string, args: string[]) =>
Promise<number>` (or `number`), returning the process exit code.

| Command | Syntax | Module |
|---|---|---|
| Sync | `switchboard sync [status\|pull\|push\|run\|init-remote <url>] [--message M] [--json]` | `src/sync.ts` → `syncCli(root, args)` |
| Delegate | `switchboard delegate <send\|list\|status\|result\|cancel> [--to H] [--from H] [--task T] [--context-query Q] [--workdir D] [--timeout S] [--save-handoff] [--json]` | `src/delegate.ts` → `delegateCli(root, args)` |
| MySI | `switchboard mysi <suite-create\|suite-list\|run\|show\|rate\|rank> [--json]` | `src/mysi.ts` → `mysiCli(root, args)` |
| Todo | `switchboard todo <add\|list\|show\|update\|complete\|comment\|delete> [...]` | `src/todos.ts` → `todoCli(root, args)` |
| Verify | `switchboard verify [<harness>\|--all] [--config-dir <dir>] [--json]` | `src/installers/index.ts` → `verifyCli(root, args)` |
| Plugin setup | `switchboard setup hermes-plugin [--dry-run] [--config-dir <dir>]` | `src/installers/hermes.ts` → `runHermesPluginSetup(opts)` |

Full flag contracts (exact spellings; `--json` always supported, always the machine form):

```
switchboard sync                # = sync run
switchboard sync status         # git state, remote, branch, ahead/behind, dirty, switchboard-ignored?
switchboard sync pull           # fetch + rebase/ff, re-index memory, verify manifest pin
switchboard sync push           # secret-scan first, then commit + push (never --force)
switchboard sync run            # full cycle
switchboard sync init-remote <url>

switchboard delegate send --to <harness> --task <text>
    [--from <harness>] [--context-query <q>] [--workdir <dir>]
    [--timeout <seconds>] [--save-handoff]
switchboard delegate list
switchboard delegate status <id>
switchboard delegate result <id>
switchboard delegate cancel <id>

switchboard mysi suite-create --name <n> --task <prompt> [--task <prompt> ...]
    [--model <id> ...] [--description <d>] [--rubric <r>]
switchboard mysi suite-list
switchboard mysi run <suiteId> [--mode mock|openrouter|nous] [--save-memory]
switchboard mysi show <runId>            # blind labels only, model ids hidden
switchboard mysi rate <runId> --task <taskId> --winner <blindLabel> [--notes <n>]
switchboard mysi rank <runId> [--save-memory]

switchboard todo add --title T [--desc D] [--project P] [--section S]
    [--owner personal|agent] [--assignee A] [--priority p0|p1|p2|p3] [--due YYYY-MM-DD]
switchboard todo list [--owner ...] [--assignee ...] [--project ...] [--status ...]
    [--section ...] [--q ...]
switchboard todo show <id>
switchboard todo update <id> [--status ...] [--assignee ...] [--priority ...] [--section ...]
    [--title ...] [--desc ...]
switchboard todo complete <id> [--note "..."]
switchboard todo comment <id> --author A --body B
switchboard todo delete <id>
```

Rules:

- **Exit codes:** `0` success, `1` runtime/policy error (message on stderr), `2` usage
  error (unknown subcommand / missing required flag). Reuse the existing `flag()` / `bool()`
  / `multi()` helpers; do not add a flag-parsing dependency.
- **`switchboard sync` with no subcommand defaults to `run`.**
- **`setup hermes-plugin` is not a harness.** `runSetup()` keeps its
  `HARNESSES` map (`hermes`, `claude-code`, `codex`, `grokbot`, `buzz`); the `case "setup"`
  handler in `cli-main.ts` special-cases `hermes-plugin` *before* calling `runSetup`.
- **USAGE:** append one block per command to the `USAGE` template in this order: `sync`,
  `delegate`, `mysi`, `todo`, `verify`, then `setup hermes-plugin` listed under `setup`.
- **`verify` is reserved, not owned by a Sprint 6 card.** No feature branch builds it. The
  binding evidence for plan item 1 (harness switching verified across all five harnesses) is
  `qa-tester`'s installer audit in `t_5ed883eb`, which runs each installer's
  `--dry-run`/temp-dir check plus a live binary probe and records an honest
  live-vs-unit-tested matrix in `docs/sprint-6-qa-report.md`. If time allows, `verify` may be
  implemented with this exact syntax (it would print that same matrix), but **its absence
  must not fail the sprint**. Anyone building it adds it as a new card, not by expanding an
  existing branch.

---

## 3. MCP tools vs zero-MCP CLI+skill boundary

**Principle:** an MCP tool's JSON schema is paid in tokens on *every* agent turn. Add an
MCP tool only when an agent must call the feature *mid-reasoning* without a shell. Everything
else is CLI + a skill in `Home/skills`, which costs zero prompt tokens until read.

Existing MCP tools (7): `memory_search`, `memory_read`, `memory_write`, `skill_list`,
`skill_get`, `secret_list`, `secret_run`.

| Feature | MCP tools | CLI + skill | Why |
|---|---|---|---|
| Inbox (Sprint 5) | none | `switchboard inbox`, `switchboard-inbox` | Zero-MCP by design; keep it that way. |
| Todo list | **none** | `switchboard todo`, `switchboard-todo` | Agents act on tasks from the shell; no mid-turn schema needed. |
| Git sync | **none** | `switchboard sync` | Operator/human-triggered; leaking it into every prompt is pure cost. |
| Verify (reserved, optional) | **none** | `switchboard verify` | Setup-time check, not a turn-time tool. No card owns it; QA's installer audit is the binding evidence. |
| Plugin setup | **none** | `switchboard setup hermes-plugin` | Install-time only. |
| Audit log | **none** | Web UI + `GET /api/audit` | Human-facing observability. |
| Delegation | `delegate_send`, `delegate_status`, `delegate_result` | `switchboard delegate`, `switchboard-delegate` | Hermes must delegate *mid-task*; this is the whole point of cross-harness. |
| MySI | `mysi_suite_list`, `mysi_run`, `mysi_rank` | `switchboard mysi`, `switchboard-mysi` | Agent should be able to launch/rank a benchmark mid-turn. |

**Result: 7 → 13 MCP tools (6 added).** This is the budgeted ceiling. Do not add MCP tools
for todo, sync, verify, plugin setup, or audit. Every new MCP tool returns scrubbed output
(`Scrubber`) and wraps long text in the existing `UNTRUSTED_NOTE` framing where it contains
externally-sourced text (delegation results, benchmark responses).

MCP tool schemas must stay terse: short descriptions, no nested objects beyond one level,
no `examples` arrays.

---

## 4. Web UI tabs and API routes (`src/ui/server.ts` + `ui/public/`)

### 4.1 Tab IDs and the exact `SECTIONS` array

`ui/public/app.js` `SECTIONS` must end up exactly (this order, these ids):

```js
var SECTIONS = [
  { id: "inbox",      label: "Inbox",      icon: "inbox" },
  { id: "todos",      label: "Tasks",      icon: "check" },
  { id: "dashboard",  label: "Dashboard",  icon: "dashboard" },
  { id: "memory",     label: "Memory",     icon: "memory" },
  { id: "handoffs",   label: "Handoffs",   icon: "handoff" },
  { id: "skills",     label: "Skills",     icon: "skills" },
  { id: "secrets",    label: "Secrets",    icon: "secrets" },
  { id: "harnesses",  label: "Harnesses",  icon: "harness" },
  { id: "activity",   label: "Activity",   icon: "activity" },
];
```

- Two new tab ids only: **`todos`** (label **Tasks**) and **`activity`** (label
  **Activity**). Routes are hash-based: `#/todos`, `#/activity`.
- Each tab's render function lives in its own uniquely-named function (`renderTodos`,
  `renderActivity`) to avoid clashing with the existing single-file `app.js`. Add any new
  icon to the existing `icon()` map with new keys `check` and `activity`; do not rename
  existing keys.
- Vanilla HTML/CSS/JS only. No new runtime dependencies, no bundler, no frameworks. Dark
  mode must work (use existing CSS variables in `styles.css`).
- CSP is unchanged for normal views (section 4.4).

### 4.2 API routes

All routes below live under the existing `/api/` guard: **`x-switchboard-token` header
required** (constant-time compare), **Host allowlist** (`127.0.0.1:<port>`,
`localhost:<port>`), **Origin check** when present, and **every response (including errors)
passed through the `Scrubber`**. Errors map through the existing status table
(`HttpError` / `PathError` 400 / `InboxError` codes / `PolicyError` 422 / `ManifestError`
422 / else 500). New store errors should reuse the same shape: a class with a
`code: "invalid" | "not_found" | "conflict"` mapping to 400/404/409.

**Todos** (owner: `sprint6/todo-list`)

| Method | Route | Query / body | Returns |
|---|---|---|---|
| GET | `/api/todos` | `owner`, `assignee`, `project`, `status`, `section`, `q`, `limit`, `offset` | `{ todos: Todo[], total: number, summary: { byOwner, byStatus } }` |
| POST | `/api/todos` | `TodoInput` JSON | `201 { todo: Todo }` |
| GET | `/api/todos/:id` | | `{ todo: Todo, comments: TodoComment[] }` |
| PATCH | `/api/todos/:id` | `Partial<TodoInput>` JSON | `{ todo: Todo }` |
| DELETE | `/api/todos/:id` | | `{ ok: true }` |
| GET | `/api/todos/:id/comments` | | `{ comments: TodoComment[] }` |
| POST | `/api/todos/:id/comments` | `{ author, body }` | `201 { comment: TodoComment }` |

`Todo` (camelCase in JSON; snake_case columns only inside `todos.db`):

```
{ id, title, description, project, section, ownerType, assignee,
  status, priority, dueDate, createdBy, createdAt, updatedAt, completedAt }
```

`TodoComment`: `{ id, todoId, author, body, createdAt }`.
Enums: `ownerType` `"personal" | "agent"`; `status` `"todo" | "in_progress" | "blocked" |
"done"`; `priority` `"p0" | "p1" | "p2" | "p3"`; `project` default `"General"`; `section`
free text (UI convention: `Today`, `This Week`, `Backlog`). `assignee` for personal tasks is
`"tyler"`; for agent tasks it is the harness/agent slug (`hermes`, `claude-code`, ...).

**Audit** (owner: `sprint6/audit-log`)

| Method | Route | Query | Returns |
|---|---|---|---|
| GET | `/api/audit` | `action`, `outcome`, `harness`, `q`, `limit` (default 100), `offset` (default 0) | `{ entries, total, summary: { byAction, byOutcome } }` newest-first |

`AuditEntry` (JSONL line shape, backwards-compatible with existing `secret-run.ts` lines):
`{ ts, action, harness, target, outcome, summary, ...extra }`. Standard `action` values:
`secret_run`, `memory_write`, `memory_read`, `memory_search`, `skill_get`, `inbox_submit`,
`inbox_decide`, `delegate_send`, `delegate_result`, `todo_create`, `todo_complete`,
`sync_run`, `mysi_run`, `distill`. `outcome`: `"ok" | "denied" | "error"`. `summary` is
strictly scrubbed and short (<= 200 chars). Readers must tolerate unknown/extra fields and
malformed lines (skip, never throw).

**Sync** (reserved, see 4.3)

| Method | Route | Body | Returns |
|---|---|---|---|
| POST | `/api/sync` | `{ op: "status"\|"pull"\|"push"\|"run", message?, confirm?: true }` | `{ ok, op, ...SyncResult }` |

**Shared route extension point.** All new handlers are added inside the `route()` function in
`src/ui/server.ts`, immediately **before** the final `throw new HttpError(404, "not found")`.
Append in this order: audited-static routes as they exist, then `/api/todos/*`, then
`/api/audit`, then `/api/sync`. Use segment-style matching like the existing
`seg[1] === "inbox"` code, not regex, so parallel diffs sit in distinct lines.

### 4.3 Reserved, not owned by a card

`/api/sync/*` (section 4.2) is a **reserved contract**. `src/sync.ts` and `switchboard sync`
are owned by `sprint6/git-sync`; no Sprint 6 card owns wiring a Sync tab or these routes into
the Web UI. `POST /api/sync` with `op:"push"|"run"` is only honored when the body carries
`confirm: true` (a push must never be a one-click accident), and it must reject
`op:"push"|"run"` without that flag with 400. **QA must not fail the sprint if these routes
are absent**; if they are present, they must satisfy the security criteria in section 5.

### 4.4 Hermes plugin embed mode (owner: `sprint6/hermes-inbox-plugin`)

- `GET /inbox?embed=1` is served by the same `index.html`/`app.js` (no separate file, keep
  the existing `EMBED` handling in `app.js`).
- CSP for **non-embed** views is unchanged: `frame-ancestors 'none'` (plus the current
  `x-frame-options: DENY`).
- CSP for **embed** views (`?embed=1`, `GET` only) widens only the frame-ancestors
  directive to: `frame-ancestors 'self' http://127.0.0.1:* http://localhost:*`. Nothing else
  in the CSP changes. `x-frame-options` must be omitted (or `SAMEORIGIN`) on the embed
  response only.
- `switchboard ui` writes `.switchboard/ui-session.json` on start and removes it on close:

```json
{ "url": "http://127.0.0.1:7337", "port": 7337, "token": "<per-launch token>", "pid": 12345 }
```

Mode `0600`, written after the port is bound. Removed on `SIGINT`/`SIGTERM` and on normal
close. The token in this file is the same apply-to-`/api/` token; it never appears in
logs, stdout, or the audit log. The plugin reads it, or falls back to a configured header.
- Plugin lives at `plugins/hermes-switchboard-inbox/` with `manifest.json`, `index.js`,
  `README.md`. Installed idempotently by `switchboard setup hermes-plugin` into
  `~/.hermes/desktop-plugins/switchboard-inbox` (symlink; `--config-dir` overrides for
  tests, `--dry-run` prints the diff and changes nothing).

---

## 5. Security and testing acceptance criteria (every feature)

These are non-negotiable and are checked by `qa-tester` on `sprint6/integration`.

**S1. No shell, ever.** Zero occurrences of `shell: true`, `exec(`, `execSync`,
`child_process.exec`, or string-interpolated command lines in `src/`. All child processes use
`spawn`/`spawnSync` with `shell: false` and an argv array. Sync sets
`GIT_TERMINAL_PROMPT=0`; delegation runs harness CLIs with `shell: false` and a cleaned env.

**S2. Zero secret exposure.** No CLI, MCP, or HTTP response ever contains a stored secret
value. Every response (including error bodies) passes through `Scrubber`. Additionally:
- `OnePasswordStore` never places a value in `argv` (stdin or `op read` refs only).
- `delegate` scrubs child stdout/stderr *and* refuses a task/context containing a stored
  value (`memoryLeakReason` before dispatch).
- `sync` scans every changed/untracked file with `memoryLeakReason` + `TOKEN_PATTERNS`
  before staging and refuses to commit/push on a hit; `.switchboard/` (and `*.db*`) never
  get committed.
- `mysi` refuses prompts containing stored secrets and scrubs run outputs; model API keys
  are fetched via `SecretStore` and never printed or persisted.
- `todos` refuses create/update/comment bodies containing stored secrets; `/api/todos`
  responses are scrubbed.
- `audit` writes only scrubbed `summary` text and never logs raw payloads or values.

**S3. Guarded API surface.** Every new `/api/` route requires the token, Host allowlist,
Origin check; embed mode only widens `frame-ancestors` as in 4.4.

**S4. Gate preservation.** `npm run typecheck` clean; **all pre-existing 92 tests still
pass**; **`npm run redteam` stays 10/10**. Each feature adds its own test file
(`test/onepassword.test.ts`, `test/sync.test.ts`, `test/delegate.test.ts`,
`test/mysi.test.ts`, `test/todos.test.ts`, `test/audit.test.ts`, `test/hermes-plugin.test.ts`,
plus `test/distill.test.ts` additions). Final `npm test` count is 92 + new; QA records the
exact number.

**S5. Dependencies.** No new runtime dependencies. `node:sqlite`, `node:http`,
`node:test`, `node:child_process`, `node:crypto` only. `package.json` `dependencies` stays
`@modelcontextprotocol/sdk`, `yaml`, `zod`.

**S6. Local-only binds.** Web UI stays bound to `127.0.0.1`. Delegation/sync never open
network listeners.

Per-feature acceptance (abbreviated; full criteria live in each card):

| Feature | Must demonstrate |
|---|---|
| 1Password | `set`→`has`→`get`→`delete` round-trip vs a mock `op`; value never in `op` argv; `secret_run` end-to-end scrubbed; graceful errors when `op` missing/not signed in; `doctor` checks `store: 1password` without reading values. |
| Git sync | Two temp Homes through a local bare remote: note written on A → push → pull on B → `memory_search` finds it; non-conflicting bidirectional reconcile; conflict aborts cleanly; secret-planted file refuses to push; `.switchboard/` never committed. |
| Delegation | Mock harness binary end-to-end `send`→context injection→`status`→`result`; refuses secret-bearing prompt; scrubs secret in child output; `timed_out` and missing-binary `failed`; MCP round-trip. |
| MySI | Mock-mode full workflow; blind labels hide model ids in `show`; rating → `rank` with cost/latency tie-break; memory note written and searchable; secret-bearing prompt refused. |
| Todo | Store CRUD + filters (`personal` vs `agent`, assignee, project, status); comments; complete flow; CLI round-trip; `/api/todos` auth required, CRUD round-trip, secret leak refused and scrubbed. |
| Audit | `appendAudit`/`readAudit` filter + pagination + backwards compatibility with `secret-run` lines; MCP ops record entries; `/api/audit` requires token, filters, and never leaks a value from a denied request or malformed line. |
| Hermes plugin | `ui-session.json` created `0600` and removed on close; `setup hermes-plugin --dry-run` and real install into temp `--config-dir`; plugin manifest/module valid; `distill-inbox --dry-run` + idempotency + audit entry. |

---

## 6. Human-only morning steps (out of scope for overnight bots)

These cannot be completed by any Sprint 6 bot and are flagged here so nobody claims them:

1. **1Password Touch ID sign-in and real key migration.** `op signin` needs Tyler's
   biometric approval; creating the `Switchboard` vault and moving real secrets from the
   Keychain into 1Password is attended work. Bots only build and unit-test the store seam.
2. **Live Codex / Grokbot / Buzz installs on the MacBook Air.** The installers are written
   and unit-tested against temp configs; installing the real CLIs, logging in, and
   confirming a model-driven turn on the Air is manual.
3. **Loom demo recording.** The sprint demo video is recorded by Tyler.
4. **Real cross-Mac Home sync.** Pointing the real `~/agent-home` at a private GitHub
   remote and syncing the Air ↔ mini for real is manual (bots test against a local bare
   remote only).
5. **Installing and loading the Hermes Desktop plugin in the real Hermes Desktop UI.**
   Bots test the manifest module and the installer into a temp dir; loading it in the live
   desktop app and confirming the Inbox embeds is manual.
6. **Scheduling the nightly `distill` cron on the Air and the 1Password-gated secret
   profile.** Enabling biometric-gated unattended reads is a deliberate human decision.

Everything else in Sprint 6 is designed to be built, tested, and merged by the bot team.

---

## 7. Shared-file insertion anchors (collision resolution)

Edit exactly at these anchors so five branches merge mechanically on
`sprint6/integration`:

| File | Anchor | Who adds what |
|---|---|---|
| `src/home.ts` | after `inboxArtifacts: string;` in the interface, and after the `inboxArtifacts:` line in `homePaths()` | todosDb, delegationsDb, mysiDb, uiSession (in that order) |
| `src/home.ts` | after `export const INBOX_SKILL` block; consts appended in order TODO, DELEGATE, MYSI | three skill constants |
| `src/home.ts` | after the `switchboard-inbox` dir/file block in `initHome()` | todo, delegate, mysi skill dirs/files |
| `src/cli-main.ts` | append to the `USAGE` template after the `inbox` block | sync/delegate/mysi/todo/verify blocks, plugin setup line |
| `src/cli-main.ts` | new `case` entries in `main()`'s switch, before `case "-h"` | sync, delegate, mysi, todo, verify |
| `src/cli-main.ts` | inside `case "setup":` before `runSetup(...)` | `if (harness === "hermes-plugin") return runHermesPluginSetup(...)` |
| `src/server.ts` | new methods on the `Switchboard` class, before `close()` | delegation + mysi methods, audit `appendAudit` wiring |
| `src/server.ts` | new `tool(...)` registrations in `buildServer()`, after `secret_run` | delegate_*, mysi_* (6 tools) |
| `src/ui/server.ts` | new route handlers in `route()`, before the final `throw new HttpError(404...)` | `/api/todos/*`, `/api/audit`, `/api/sync` |
| `ui/public/app.js` | the `SECTIONS` array (replace with the exact array in 4.1) | todos + activity tabs, `renderTodos` / `renderActivity`, new `icon()` keys |
| `ui/public/styles.css` | append new rule blocks at end of file | tasks + activity styles |
| `ui/public/index.html` | `<nav id="nav">` is built in `app.js`; do not add static nav markup | (no edit needed unless a new topbar action) |

Merge discipline: if a shared file conflicts, **union the edits** (keep both features'
fields, cases, routes, tabs). Never resolve a shared-file conflict by dropping a sibling
feature. If a union is not obviously correct, stop and comment on `t_bb770572` rather than
guessing.

---

## 8. Definition of done for Sprint 6

- All seven feature branches pushed to `origin` with their own green gates.
- `sprint6/integration` passes `npm run typecheck && npm test && npm run redteam` with
  every feature present and prior counts preserved (92 baseline tests + red team 10/10).
- `docs/sprint-6-qa-report.md` carries per-feature `VERIFIED` / `PARTIAL` / `BLOCKED`
  verdicts with pasted real output and an honest live-vs-unit-tested harness matrix.
- The human-only steps in section 6 are listed in the overnight report for Tyler.
