# UI Polish Wave 1 verification report

Date: 2026-12-09 (MST). Integrated and verified by the QA & Security Tester role.

## What changed

Three Wave 1 branches were merged into `ui-polish/integration` and then into `main`:

- `ui-polish/web-ui` (9d2b83a): Web UI fixes. Activity "All logged" sums parenthesized; narrow-nav slide-over drawer with backdrop at <=900px; `/api/dashboard` returns `todosOpen` and `counts.todos` with an "Open tasks" stats tile and Tasks badge sync; Inbox free-text "write your own answer" input posting custom decisions to `/api/inbox/:id/decide` with `decisionLabel` mirroring the text, plus 5s visibility-gated polling for Inbox and Tasks.
- `ui-polish/desktop-inbox-todos` (b3c3c78): Mac App Inbox/To-dos parity. InboxCard details/origin/session/wake, dispatch plan/report/attempt models plus `TodoDetail.dispatch`, inbox details/session/wake rendering with keyboard shortcuts and menu-bar target selection, To-dos Import/Dispatch sheets plus dispatch history and Personal-vs-Agent quick-add, and the dark mode toast contrast fix.
- `ui-polish/desktop-secrets-palette` (369e8e2): Mac App native Secrets manifest editor (Add/Edit sheets submitting to `/api/secrets/entry` and `/api/secrets/validate`, doctor errors inline, secret values stay write-only) and the Cmd+K CommandPaletteView (sections, memory notes/handoffs/skills, Up/Down/Return/Escape navigation).

All three branches shared the same base (`f1a594e`), so the merges were clean with no conflicts.

## Commands run and results

Node suite (from repo root, PATH set to `$HOME/.hermes/node/bin:$HOME/.local/bin:/opt/homebrew/bin`):

| Command | Result |
| --- | --- |
| `npm run typecheck` | PASS (tsc --noEmit, exit 0) |
| `npm run build` | PASS (tsc -p ., exit 0) |
| `npm test` | PASS: 232 tests, 0 fail, 0 skipped |
| `npm run redteam` | PASS: overall PASS, attacks 1-10 all PASS, attacker listener received 0 requests |

Swift Mac App (from `desktop/`, with the CLT rpath workaround documented by the PM):

| Command | Result |
| --- | --- |
| `swift test -Xswiftc -F -Xswiftc "$F" -Xlinker -rpath -Xlinker "$F" -Xlinker -rpath -Xlinker "$L"` | PASS: 20 tests in 5 suites passed (1 test, `testLaunchesServerAndRoundTripsTodosAndInbox`, skipped because the `switchboard` CLI is not installed on this host) |
| `./scripts/build-app.sh` | PASS: built `desktop/build/Switchboard.app` (exit 0) |

The `F` and `L` paths are:

```
F=/Library/Developer/CommandLineTools/Library/Developer/Frameworks
L=/Library/Developer/CommandLineTools/Library/Developer/usr/lib
```

## Live smoke check

Against a throwaway Home at `/tmp/sb-ui-polish-smoke`:

- `SWITCHBOARD_HOME=/tmp/sb-ui-polish-smoke node dist/src/cli.js init` created the Home cleanly.
- `SWITCHBOARD_HOME=/tmp/sb-ui-polish-smoke node dist/src/cli.js ui --no-open --port 0` bound to a loopback port with a per-launch token.
- `GET /api/dashboard` returned `todosOpen` and `counts.todos` (both 0 initially, both 1 after `POST /api/todos`).
- `POST /api/inbox/:id/decide` with a free-text `decision` of "Ship it after the red team passes" resolved the card and mirrored the text in both `decision` and `decisionLabel`.
- `node --check ui/public/app.js` reported no syntax errors.
- The test server was stopped cleanly (no lingering `cli.js ui` processes) and the throwaway Home was deleted.

## Security

The red-team suite (`npm run redteam`) passed all 10 attacks with 0 requests reaching the attacker listener, covering secret exfiltration (direct, shell-transform, base64/hex/reverse/rot13), prompt injection from a fetched page, and command/allowlist boundary enforcement. A source grep of the changed server code confirmed external programs are spawned with `spawn(argv[0], argv.slice(1), ...)` with no `shell: true`, and the Web UI uses `esc()` for dynamic text and static strings for `innerHTML`, so no new secret-leak, path-traversal, or shell-injection surface was introduced.

## Verdict

All checks passed with 0 failures in `npm test`, `npm run redteam`, `swift test`, and `build-app.sh`. The only non-pass is the pre-existing skip of `LiveServerTests.testLaunchesServerAndRoundTripsTodosAndInbox` (the `switchboard` CLI is not installed on this host), which the separate live smoke check covers. `ui-polish/integration` was merged into `main` and pushed.
