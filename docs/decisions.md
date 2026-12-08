# Decisions log

Decisions made during the unattended overnight build. Each is the simplest option
that unblocked work; all are reversible.

1. **Language: TypeScript, ESM, `tsc` only.** No bundler, no ts-node. `npm test` compiles
   then runs `node --test` on the compiled output.
2. **SQLite: built-in `node:sqlite`, not better-sqlite3.** Node 22.23 on the mini ships it with
   FTS5 (verified with a probe). It prints an ExperimentalWarning; the CLI suppresses that
   one warning so it does not pollute MCP stderr. No native dependency to compile.
3. **Keychain writes go through `security -i` on stdin**, so the value never appears in
   any process's argv (`security add-generic-password -w <value>` would put it in `ps`).
4. **Tests and red team use a throwaway keychain file**, not login.keychain. Reason: in the
   unattended session `security add-generic-password` against the default (login) keychain
   fails with `User interaction is not allowed` (exit 36). The brief asked for a
   `switchboard-test` item; it is created with service `switchboard-test` inside a temp
   keychain (`security create-keychain`) and the whole keychain is deleted afterwards.
   `SWITCHBOARD_KEYCHAIN` selects the keychain file.

## 2026-11-16 (attended Air session)

5. **Manifest pinning (F3 fix): sha256 pin beside the manifest, not a signature.** The pin
   file lives in Home (git-tracked), so editing or deleting it shows in the diff — the
   same trust root as the manifest itself. `switchboard pin` is the only writer; unpinned
   Homes load with a warning instead of failing (backwards compatible, and pinning is a
   habit, not a gate). A signature would add key management for no extra security here.
6. **rot13 added to the scrubber (F1 fix): enumerated transform, not general detection.**
   rot13 is the canonical `tr` dodge and is cheap to enumerate (plus rot13-of-reversed).
   Arbitrary-transform detection is not attempted — the interpreter refusal is the control;
   the scrubber remains a seatbelt with a longer list.
7. **Real Home on the Air is `~/agent-home`, a local git repo.** Seeded with AGENTS.md
   (who Tyler is), obsidian + github skills, and the handoff evidence note. Not pushed
   anywhere yet; remote/sync story is Sprint 6.

## 2026-11-16 (F2 fix session)

8. **Keychain reads go through a compiled ad-hoc-signed helper (F2 fix).** Items created
   by `security` default to an ACL trusting `/usr/bin/security` itself, which any
   same-user process can exec. Reads/deletes now go through `switchboard-keychain-read`
   (embedded C source, compiled with clang at first use, ad-hoc signed), and items are
   created with `-T` trusting only that helper. Ad-hoc signing matters: the ACL binds to
   the code's cdhash, so overwriting the helper at its path breaks trust. A failed exec
   also poisons macOS's trust cache for the helper path (observed), so the red-team
   overwrite probe runs on an isolated throwaway keychain. Known residual, kept honest:
   the ACL follows the code identity, not the path, so an INTACT copy of the helper exec'd
   by a same-user process still returns the value — same-user arbitrary code stays out of
   scope until the 1Password backend.

## 2026-11-19 (UI v1, unattended mini session)

9. **Web UI is a localhost node:http server with vanilla JS, no new dependencies.** It reuses
   the Switchboard class, memory, skills, manifest, doctor and installers, so the UI and MCP
   cannot drift. Guards: bind 127.0.0.1, random per-launch token in a header (not a cookie, so
   CSRF needs the token), Host allowlist against DNS rebinding, cross-origin Origin refused,
   strict CSP with `script-src 'self'`. Every JSON response is scrubbed; if a scrubber cannot be
   built the response fails closed. Values are write-only, there is no reveal path.
   Manifest saves from the UI are re-pinned (the owner is the one clicking), but the UI
   refuses to edit a manifest whose pin no longer matches: re-pinning would silently bless an
   out-of-band edit. The form cannot turn on `unsafe_allow_interpreter`. Home git commits only
   happen through the explicit Commit changes button. The activity log (plan section 7) is
   deferred.

## 2026-12-05 (automatic memory)

10. **Handoff and context are mechanisms, not instructions.** Sprint 5 relied on a "start
    here" rule asking each agent to call `memory_search` and to write handoffs; nothing
    happened when a model skipped it. Now `switchboard setup` installs harness hooks
    (Claude Code `settings.json`, Codex `hooks.json`, a Hermes `pre_llm_call` /
    `on_session_end` plugin) that run `switchboard hook <harness>`: session start injects
    recent handoffs and sessions, every message auto-searches memory, and session end
    captures the session into `memory/sessions/`. A launchd job (`switchboard setup
    autopilot`) captures idle sessions, re-links skills and syncs every 10 minutes.
    Session notes are built deterministically from the transcript (what was asked, files
    changed, last reply). Rejected: summarising with a model (costs money on every
    session, adds a network dependency to a hook, and can invent things), and capturing
    only on session end (Claude Desktop and Hermes sessions rarely end, so the next
    harness's start hook also captures every other session that changed). Rejected
    injecting whole notes: start context is capped at about 3.5k characters, per-message
    matches at 1.8k and need at least two keyword hits, so a hook never floods the prompt.
    Transcript formats are not stable interfaces; every reader is defensive and an
    unreadable session is skipped, never fatal.

## 2026-12-07 (native Mac app)

11. **The Mac app is a SwiftUI client of `switchboard ui`, not a second backend.** Same
    shape as the Sundae desktop app: a SwiftPM package in `desktop/` (no Xcode project), a
    unit-tested core library and a thin SwiftUI target. It talks only to the existing UI
    API, finding it through the 0600 `.switchboard/ui-session.json` discovery file, or
    starting `switchboard ui --port 0` for Home and stopping it on quit. So the token,
    Host/Origin guards, scrubbing and write-only secret values apply to it unchanged, and
    no server code changed. Rejected: reading Home's SQLite and markdown directly from
    Swift (a second implementation of every rule, starting with the secret scan on
    writes), a WKWebView wrapper around the Web UI (no native feel, and it would still
    need the token plumbing), and bundling Node inside the app (large, and it would drift
    from the CLI the harnesses run). Manifest entry editing stays in the Web UI, which
    already runs the doctor live; the app links to it.
