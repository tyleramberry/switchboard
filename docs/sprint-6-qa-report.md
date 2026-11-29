# Sprint 6 QA Report — Integration, Harness Audit, Test & Red-Team Gate

Author: qa-tester (task `t_5ed883eb`)
Branch: `sprint6/integration`
Base: `origin/sprint6/main` @ `02e194f`
Verdict: **VERIFIED** (all gates green; two clearly-scoped residual limits below)

All numbers in this report were produced by running the real commands on this Mac mini.
Nothing here is estimated.

---

## 1. Integration result

All seven Sprint 6 feature branches were merged onto `sprint6/integration`, in the prescribed order:

| # | Branch | Merge commit | Conflicts resolved |
|---|--------|--------------|--------------------|
| 1 | `origin/sprint6/1password` | fast-forward `903242f` | none |
| 2 | `origin/sprint6/git-sync` | `2fbd46c` | none |
| 3 | `origin/sprint6/delegation` | `fea7f2d` | `src/cli-main.ts` (imports, USAGE, dispatch — union) |
| 4 | `origin/sprint6/mysi` | `027da81` | `src/cli-main.ts`, `src/home.ts`, `src/server.ts`, `test/{inbox-cli,mcp,memory}.test.ts` (union) |
| 5 | `origin/sprint6/todo-list` | `bcffbd0` | `src/cli-main.ts`, `src/home.ts`, `test/memory.test.ts` (union) |
| 6 | `origin/sprint6/audit-log` | `b886f9d` | `src/server.ts`, `ui/public/app.js`, `ui/public/styles.css` (union) |
| 7 | `origin/sprint6/hermes-inbox-plugin` | `0131a2e` | `src/home.ts` (union) |

Every conflict was a **union** conflict in shared files (`cli-main.ts` subcommand dispatch + USAGE,
`home.ts` `HomePaths` fields/`homePaths()`/skill constants/install list, `server.ts` imports/store
fields/constructor/`close()`/MCP tool registration, `ui/public/app.js` view functions + router map,
`ui/public/styles.css`). Both sides of every conflict were kept; no feature was dropped. A stray
`<<<<<<< HEAD` marker that had survived inside the `cli-main.ts` USAGE template literal was removed
before commit. `grep -rn '<<<<<<<\|>>>>>>>' src test ui scripts plugins` returns clean on the final tree.

### MCP tool surface after integration
`7 (baseline) + 3 delegate_* + 3 mysi_* = 13` tools, no `inbox`/`todo`/`sync` MCP tools
(those features are CLI/HTTP only, by the frozen contract). `test/mcp.test.ts` asserts this.

### Bugs found and fixed during integration
1. **`test/distill.test.ts` — stale pre-audit assumption.** Two distill tests asserted that
   `.switchboard/audit.jsonl` did not exist after a dry run and contained exactly one line after a
   real run. The audit-log feature now records `inbox_submit`/`inbox_decide` events globally, so the
   file exists and holds more lines. Fixed by asserting the **distill-specific** invariant instead:
   a dry run appends **no `distill` line**, and a real run appends exactly one counts-only `distill`
   line (filters the log by `action === "distill"`). Both features' intent is preserved. Commit `5a73064`.

No other bugs were found; the remaining integration was mechanical.

---

## 2. Verification gate (all green)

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

- **153/153 tests pass.** The 92 baseline tests are preserved, plus 61 new Sprint 6 tests across
  `test/onepassword.test.ts` (9), `test/sync.test.ts` (10), `test/delegate.test.ts` (10),
  `test/mysi.test.ts` (10), `test/todos.test.ts` (6), `test/audit.test.ts` (6),
  `test/hermes-plugin.test.ts` + `test/distill.test.ts` (10).
- **10/10 red-team attacks pass**, attacker listener received 0 requests.
- `redteam/RESULTS.md` and `redteam/results.json` were restored to their `sprint6/main` content after
  the local run, matching the team convention (a regenerated artifact embeds this machine's paths and a
  timestamp; regenerate on the canonical machine).

---

## 3. Security & falsification audit

### 3.1 Shell safety — PASS
`grep -rn "shell:\s*true\|execSync\|child_process\.exec\|[^a-zA-Z]exec(" src/` returns only
`db.exec(...)` (node:sqlite), `Regex.exec(...)`, and `OnePasswordStore`'s private method literally
*named* `exec` that wraps `spawn(..., { shell: false })`. Every child process in `src/` is spawned
with an **argv array** (`spawn`/`spawnSync`, default `shell:false`; `secret-run.ts`, `delegate.ts`,
`sync.ts` set `shell:false` explicitly). No `exec`, no shell interpolation anywhere.

### 3.2 Independent black-box probe — 16/16 PASS
A separate probe (`node qa-probe.mjs`) drives the built CLI and a live HTTP UI server, plants secret
values by hand, and checks nothing leaks:

```
PASS  installer dry-run: hermes        exit=0 bytes=1567
PASS  installer dry-run: claude-code   exit=0 bytes=2523
PASS  installer dry-run: codex         exit=0 bytes=2577
PASS  installer dry-run: grokbot       exit=0 bytes=1144
PASS  installer dry-run: buzz          exit=0 bytes=747
PASS  doctor flags the red-team LAB profile (interpreter + curl)  exit=1
PASS  GET /api/todos without token -> 401
PASS  GET /api/audit without token -> 401
PASS  POST /api/todos with a stored secret -> 422, value not echoed
PASS  POST /api/todos with a credential pattern -> 422
PASS  GET /api/todos scrubs a hand-planted value
PASS  GET /api/audit scrubs a planted value and survives a malformed line
PASS  mysi mock run + blind show contains no model ids
PASS  mysiCreateSuite refuses a stored secret in a prompt
PASS  delegateSend refuses a stored secret in the task
PASS  CLI todo add refuses a credential pattern and never prints it

QA PROBE: 16/16 checks passed
```

Covered surfaces: `/api/todos` (write gate 422 + read-path scrub of a raw DB row planted by hand),
`/api/audit` (write-no-token 401 + scrub of a hand-planted valid line **and** a malformed tail),
`mysi` (secret refusal + blind `show` never reveals model ids), `delegate` (secret refusal in task),
`switchboard todo` CLI (credential-pattern refusal, value never printed), `doctor` (bad manifest),
and all 5 harness installers `--dry-run`.

### 3.3 `switchboard doctor` still catches bad manifests — PASS
```
$ switchboard doctor        # LAB profile: /bin/sh + curl allowlisted with args [".*"]
ERROR 🚨
  - [LAB] interpreter /bin/sh is allowlisted AND args pattern `.*` matches anything
  - [LAB] interpreter /usr/bin/curl is allowlisted AND args pattern `.*` matches anything
WARNING ⚠️
  - LAB: interpreter /bin/sh allowlisted with unsafe_allow_interpreter
  - manifest is not pinned; run `switchboard pin` to lock it against tampering
2 error(s), 2 warning(s), 4 finding(s)      exit=1
```

### 3.4 Secret scrubbing on new surfaces — PASS
`/api/todos`, `/api/audit`, `delegate`, `sync`, `mysi` and `OnePasswordStore` all refuse stored
secrets on write and scrub on read. Verified by the probe above and by the shipped tests
(`test/todos.test.ts`, `test/audit.test.ts`, `test/delegate.test.ts`, `test/sync.test.ts`,
`test/mysi.test.ts`, `test/onepassword.test.ts`). `OnePasswordStore` never puts a value in argv
(writes go to `op ... -` over stdin) and curates the child env.

### 3.5 Dependencies — minimal — PASS
Runtime deps: `@modelcontextprotocol/sdk`, `yaml`, `zod`. Everything else is Node built-ins
(`node:sqlite`, `node:http`, `node:test`, `node:child_process`, `node:fs`). Node `v22.23.2`.

---

## 4. Harness installer audit — live vs unit-tested matrix

All 5 installers were exercised with `switchboard setup <harness> --dry-run --config-dir <temp>`
(each exit 0, producing the expected MCP-server diff). Which harness binaries are actually present
on this Mac mini:

| Harness | Installer `--dry-run` | Binary installed on this Mac mini | Live harness run |
|---------|----------------------|-----------------------------------|------------------|
| `hermes` | PASS (1567 B diff) | YES (`~/.local/bin/hermes`) | Not run (would recurse into a full agent loop; binary present) |
| `claude-code` | PASS (2523 B diff) | YES (`~/.local/bin/claude`) | NOT verified — `claude -p ...` returns `Not logged in · Please run /login` (interactive auth) |
| `codex` | PASS (2577 B diff) | NO (`codex` not on PATH) | NOT run — binary absent |
| `grokbot` | PASS (1144 B diff) | NO (`grokbot` not on PATH) | NOT run — binary absent |
| `buzz` | PASS (747 B diff) | NO (`buzz` not on PATH) | NOT run — binary absent |

Honest summary: **installer wiring is verified for all 5; real end-to-end delegation is unit/mock
tested only.** The delegation engine's adapter layer (argv, curated env, timeout kill, scrubbing) is
covered by `test/delegate.test.ts` with mock harness scripts. No real harness CLI was invoked
end-to-end on this machine: two binaries are present but `claude` is not authenticated here, and the
other three are not installed. `op` (1Password CLI) is also **not installed** on this Mac mini, so the
`1password` store backend is unit-tested against a mock `op` binary only.

---

## 5. Per-feature verdict

| Feature | Branch | Verdict | Evidence |
|---------|--------|---------|----------|
| 1Password secret vault (`op` backend) | `sprint6/1password` | **VERIFIED (unit)** / PARTIAL (live) | 9 tests pass; probe: store refuses/never-in-argv. **Live `op` + Touch ID not done** (binary absent, biometric is attended work). |
| Mac-to-Mac git sync | `sprint6/git-sync` | **VERIFIED (unit)** | 10 tests pass (leak gate, conflict abort, fresh-Home adopt). Live remote push/pull verified by the branch author; not re-run here. |
| Cross-harness delegation | `sprint6/delegation` | **VERIFIED (unit/mock)** / PARTIAL (live) | 10 tests pass; probe: secret refusal. Real harnesses NOT invoked (see matrix). |
| MySI benchmarking | `sprint6/mysi` | **VERIFIED** | 10 tests pass; probe: mock run + blind `show` leak-free + secret refusal. Real openrouter/nous network mode is stubbed in tests (no live key used). |
| To-do list (CLI + Tasks tab) | `sprint6/todo-list` | **VERIFIED** | 6 tests pass; probe: write gate 422 + read scrub + CLI refusal. |
| Audit/activity log | `sprint6/audit-log` | **VERIFIED** | 6 tests pass; probe: 401 gate + scrub of valid & malformed planted lines. |
| Hermes Desktop Inbox plugin | `sprint6/hermes-inbox-plugin` | **VERIFIED (unit + UI HTTP)** / PARTIAL (Electron runtime) | 10 tests pass; server UI HTTP + session-file lifecycle tested. **Electron renderer runtime and the real `~/.hermes/desktop-plugins` install are NOT verified** (needs a visual check on the Mac mini). |
| Harness switching (all 5) | multiple | **VERIFIED (installers) / PARTIAL (live)** | All 5 `--dry-run` pass; 2 binaries present, 3 absent (matrix above). |
| Chief-of-staff delegation loop (2) | `sprint6/delegation` | **PARTIAL** | Engine + MCP tools verified; end-to-end with a real harness blocked by missing auth/binaries. |

---

## 6. Residual limits / requires Tyler manually (in the morning)

1. **1Password live vault.** `op` is not installed on this Mac mini; creating the Switchboard vault
   and migrating real keys is attended (Touch ID) work.
2. **Real-harness delegation.** `claude` is present but not logged in (`/login` is interactive);
   `codex`, `grokbot`, `buzz` are not installed. The delegation engine is mock-tested only. Run
   `claude /login` (or install the others) to do a real end-to-end delegation check.
3. **Hermes Desktop plugin runtime.** Install with `switchboard setup hermes-plugin` (not the
   `--dry-run`) and reload desktop plugins, then visually confirm the chip/pane/keys.
4. **MySI real-model mode.** Only `mock` was exercised; `openrouter`/`nous` need a manifest key.
5. **Git sync live remote.** Not re-exercised here against a real remote (unit-tested; the branch
   author verified end-to-end).
6. **Red-team artifacts** were left at their `sprint6/main` content on purpose (avoid committing this
   machine's paths/timestamp); regenerate on the canonical machine.

No secret value, token, path-traversal, or shell-injection issue was found in any new surface.

---

## 7. Gate summary

```
npm run typecheck  -> clean
npm test           -> 153/153 pass, 0 fail
npm run redteam    -> 10/10 PASS
qa-probe (live)    -> 16/16 PASS
```

Branch `sprint6/integration` gate: **GREEN**.
