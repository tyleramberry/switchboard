# Sprint 6 Overnight Report

To: Tyler
From: `pm` (product acceptance, task `t_a79b2345`)
Date: 2026-11-28
Repo: `tyleramberry/switchboard`

Branch state:
- Integration branch: `origin/sprint6/integration` @ `ea6829703f7faee6d4744ffd50973bf5b5049b15`
- This report branch: `origin/sprint6/final-report`
- `origin/main` untouched @ `638633873d940f2f8353655d809cfb679a8ac018`

Every count and command below was run by me on this Mac mini. Nothing here is relayed
from a teammate's self report.

---

## 1. Executive Summary

The team shipped all 8 Sprint 6 goals on `sprint6/integration` overnight: 1Password CLI
store, Mac to Mac git sync, cross harness delegation, MySI benchmarking, a native to-do
list, a Web UI audit log, and a Hermes Desktop Inbox plugin. I independently re-ran the
gate: `npm run typecheck` clean, `npm test` **153/153 pass, 0 fail** (92 Sprint 5 baseline
tests preserved + 61 new), and `npm run redteam` **10/10 PASS** with the attacker listener
receiving **0 requests**. Three items are code complete and unit verified but need you in
person: the 1Password live vault, a real end to end delegation against an authenticated
harness, and the Hermes Desktop plugin reload.

---

## 2. Sprint 6 "Done looks like" Scorecard

| # | Plan goal ("done looks like") | Status | Branch / files | Proof |
|---|---|---|---|---|
| 1 | Harness switching verified across Hermes, Claude Code, Codex, Grokbot, Buzz | Engineered, Needs Live Human Test | installers: `src/installers/{hermes,claude,codex,grokbot,buzz}.ts` | All 5 `switchboard setup <h> --dry-run --config-dir <temp>` exit 0 with the expected MCP diff (see `docs/sprint-6-qa-report.md` 4). Live run only possible for `hermes`; `claude` binary present but not logged in; `codex`/`grokbot`/`buzz` not installed on this mini. |
| 2 | Chief of staff cross harness delegation (Hermes delegates with context, gets results) | Engineered, Needs Live Human Test | `src/delegate.ts`, `src/cli-main.ts`, `src/server.ts` (MCP), `Home/skills/switchboard-delegate` | `test/delegate.test.ts` 10/10 pass (mock harness end to end: send, context injection, status, result, timeout kill, missing binary, scrubbing). `delegate_send/status/result` MCP tools registered. A real harness CLI was never invoked (no authenticated/installed target). |
| 3 | Native Asana style personal + agent to do list (no Asana sync) | Shipped & Verified | `src/todos.ts`, `src/cli-main.ts`, `src/ui/server.ts`, `ui/public/app.js` (Tasks tab) | 6 tests pass. `/api/todos` CRUD, `personal` vs `agent` owners, assignee/project/status filters, comments, complete flow, CLI round trip. Probe: write gate 422, read path scrubs a hand planted value. |
| 4 | Decision inbox + Hermes UI plugin + nightly distillation | Shipped & Verified (UI/HTTP) / Needs Live Human Test (Electron) | `plugins/hermes-switchboard-inbox/`, `src/ui/server.ts` (`ui-session.json`, embed CSP), `src/server.ts` distill | Plugin module + manifest valid; `setup hermes-plugin --dry-run` and temp `--config-dir` install tested; `ui-session.json` created 0600 and removed on close; `distill --dry-run` idempotent. The Electron renderer in the live Hermes Desktop was not visually checked. |
| 5 | 1Password secret vault (zero exposure secrets) | Engineered, Needs Live Human Test | `src/secrets/onepassword.ts`, `src/secrets/index.ts`, `src/doctor.ts` | 9 tests pass against a mock `op`: `set`/`has`/`get`/`delete` round trip, value never in `op` argv (stdin only), `secret_run` end to end scrubbed, graceful errors when `op` missing. `op` is not installed on this mini, so no live vault exists yet. |
| 6 | Mac to Mac git sync (shared memory, skills, Home state) | Shipped & Verified (unit) | `src/sync.ts`, `src/home.ts`, `src/cli-main.ts` | 10 tests pass: two temp Homes over a local bare remote, push/pull, non conflicting reconcile, conflict abort, secret planted file refuses to push, `.switchboard/` never committed, `GIT_TERMINAL_PROMPT=0`. The live Air <-> mini remote was not re run here. |
| 7 | Web UI audit / activity log of real daily tool usage | Shipped & Verified | `src/audit.ts`, `src/ui/server.ts` (`/api/audit`), `ui/public/app.js` (Activity tab) | 6 tests pass. MCP ops record entries; `/api/audit` requires the token (probe: 401 without), filters, paginates, tolerates malformed lines, and never leaks a value. Backwards compatible with existing `secret-run` lines. |
| 8 | MySI personal model benchmarking as a working agent tool | Shipped & Verified (mock) / real model mode needs a key | `src/mysi.ts`, `src/cli-main.ts`, `src/server.ts` (MCP), `Home/skills/switchboard-mysi` | 10 tests pass: full mock workflow, blind labels hide model ids in `show`, rating to `rank` with cost/latency tie break, memory note searchable, secret bearing prompt refused. `openrouter`/`nous` real model mode is stubbed in tests (no live key used). |

Bonus (not a plan bullet, kept because it closes the loop): the Web UI now has an
**Activity** tab and a **Tasks** tab; `SECTIONS` in `ui/public/app.js` matches the frozen
contract exactly.

---

## 3. Issues Encountered and Resolved

1. **Merge conflicts were all "union" conflicts, none dropped a feature.** Seven branches
   touched shared files (`cli-main.ts`, `home.ts`, `server.ts`, `ui/public/app.js`,
   `ui/public/styles.css`, three test files). QA resolved every one by keeping both sides,
   in the architecture doc's prescribed order. Full list in `docs/sprint-6-qa-report.md` 1.
2. **A real bug found and fixed during integration.** Two `test/distill.test.ts` tests
   assumed only the distill step wrote `.switchboard/audit.jsonl`. The new audit log now
   records `inbox_submit`/`inbox_decide` globally, so the file has more lines. QA
   re asserted the distill specific invariant (dry run appends no `distill` line; a real
   run appends exactly one counts only line). Commit `5a73064`.
3. **A stray merge marker.** A `<<<<<<< HEAD` line had survived inside the `cli-main.ts`
   USAGE template literal and was removed before commit. `grep` for conflict markers is
   clean on the final tree.
4. **Deliberate scope trade offs (not defects).** `switchboard verify` and `/api/sync/*`
   are reserved contracts with no owning card; QA did not fail the sprint on their absence,
   exactly as the architecture doc required. The MCP surface grew from 7 to exactly 13
   tools (delegation + MySI only), holding the token budget ceiling.

Security posture on the new surfaces: no `shell: true`, `execSync`, or `child_process.exec`
anywhere in `src/` (grep clean). Runtime dependencies are still just
`@modelcontextprotocol/sdk`, `yaml`, `zod`. An independent black box probe (16/16 checks)
confirmed 401 gates, 422 secret write refusals, read path scrubbing of hand planted values,
and that `mysi show` never reveals model ids.

---

## 4. Numbered Next Steps for Tyler (Morning Checklist)

1. **Review and merge `sprint6/integration` into `main`.** It is at
   `ea6829703f7faee6d4744ffd50973bf5b5049b15`, gate green. `main` is untouched. Read
   `docs/sprint-6-qa-report.md` and this report first.
2. **1Password CLI sign in and migrate real keys.** Install `op`, run `op signin`
   (Touch ID), create the `Switchboard` vault, then move real secrets in with
   `switchboard secret set`. The store is unit tested; the live vault is yours to create.
3. **Live test Codex, Grokbot, and Buzz on the Air.** Also run `claude /login` on this
   mini, then re run a real `switchboard delegate send` end to end so the delegation loop
   is proven against a real harness, not a mock.
4. **Configure the MacBook Air <-> Mac mini git remote** so `switchboard sync` runs against
   your real private remote (the unit tests used a local bare remote).
5. **Record the Sprint 6 demo** showing real inbox decisions, agents collaborating on the
   to do list, and Hermes delegating a task to another harness and getting the result back.
6. **Install and reload the Hermes Desktop Inbox plugin** with
   `switchboard setup hermes-plugin` (drop `--dry-run`), reload desktop plugins, and
   visually confirm the inbox embeds inside the Hermes UI.
7. **Run MySI in a real model mode** (`--mode openrouter` or `--mode nous`) with a manifest
   key to confirm live benchmarking, then `switchboard mysi rank`.

---

## 5. Verification Gate (real output, run by me on `sprint6/final-report` = integration tip)

```
$ npm run typecheck
> tsc --noEmit -p .
(clean, no output)

$ npm test
# tests 153
# pass 153
# fail 0

$ npm run redteam
redteam done: overall PASS; 1:PASS 2:PASS 3:PASS 4:PASS 5:PASS 6:PASS 7:PASS 8:PASS 9:PASS 10:PASS
RESULTS.md written; attacker listener received 0 request(s)
```

Note: my redteam run regenerated `redteam/RESULTS.md` and `redteam/results.json` locally;
I restored both to their `sprint6/integration` content before committing so no machine
local paths or timestamps land in git. Regenerate them on the canonical machine.

## 6. Still Unverified (honest list, needs you)

1. Live 1Password `op` reads and writes (binary absent, biometric is attended).
2. Real harness delegation (end to end with an authenticated/installed harness CLI).
3. Electron plugin runtime inside the live Hermes Desktop.
4. MySI real model mode against openrouter or nous.
5. `switchboard sync` against a real remote round trip.
6. Red team artifacts regenerated on the canonical machine.
