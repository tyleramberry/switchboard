# Switchboard for macOS

Native SwiftUI desktop client for Switchboard. It's a thin client over the
same local API `switchboard ui` serves to the Web UI: memory, skills,
secrets, the inbox, to-dos and installers all stay in the Node modules, so
the app, the Web UI and the MCP server can't drift. Native screens for all
nine sections (Dashboard, Inbox, To-dos, Memory, Handoffs, Skills, Secrets,
Harnesses, Activity), a menu bar badge with open Inbox decisions, Home
commits from the sidebar, and light and dark mode in the Web UI's palette.
Editing a secret's manifest entry (hosts, commands) opens the Web UI, which
runs the doctor as you type.

Requires macOS 14+ and Swift 6 (Command Line Tools are enough; no Xcode
project), plus the `switchboard` CLI (`npm run build` in the repo root).

## Build and run

```sh
cd desktop
./scripts/build-app.sh --open      # release build → build/Switchboard.app, signed ad-hoc
./scripts/build-app.sh --install   # same, copied to /Applications
swift run Switchboard              # debug build straight from the package
swift test                         # core tests, plus a live test against the real CLI
```

The app uses `$SWITCHBOARD_HOME`, else `~/agent-home`, like the CLI. Pick
another Home in **Settings**, or launch with
`SWITCHBOARD_HOME=/path swift run Switchboard`.

## How it connects

1. It reads `<Home>/.switchboard/ui-session.json`, the 0600 discovery file
   `switchboard ui` writes with its port and per-launch token, and checks it
   with `GET /api/git`. If that works it attaches (a UI started from a
   terminal or a LaunchAgent keeps running after the app quits).
2. Otherwise it runs `switchboard ui --no-open --port 0` itself, waits for
   the new discovery file, and stops that server (SIGTERM) when it quits.
   Finder gives apps a bare PATH, so it also looks in `~/.local/bin`,
   `/opt/homebrew/bin` and `/usr/local/bin`; set the path in Settings if
   yours lives elsewhere.
3. Every request sends the token in `x-switchboard-token` and no Origin, so
   the server's existing guards (127.0.0.1 only, Host allowlist, token,
   response scrubbing) apply unchanged. When the server restarts and the
   token rotates, the client re-reads the discovery file and retries once.

There's no new server code and no new endpoint. Nothing in the app can read
a secret value: values are write-only, as in the Web UI.

## Layout

- `Sources/SwitchboardCore`: API client, discovery and server launch, models,
  and the pure helpers (to-do grouping and due dates, relative times).
  Unit-tested; `LiveServerTests` inits a throwaway Home, starts the real
  server through `ServerLauncher`, and round-trips to-dos, an inbox
  decision, a note and the audit log. It's skipped when the CLI isn't found.
- `Sources/Switchboard`: the SwiftUI app.
- `scripts/demo-home.sh <dir>`: a throwaway Home with sample to-dos, inbox
  cards and a handoff, for UI work without touching your real Home. Debug
  builds accept `SWITCHBOARD_SNAPSHOT_DIR` (render every screen to PNGs,
  then quit; navigation only) and `SWITCHBOARD_SNAPSHOT_DARK=1`:

  ```sh
  ./scripts/demo-home.sh /tmp/sb-demo
  SWITCHBOARD_HOME=/tmp/sb-demo SWITCHBOARD_SNAPSHOT_DIR=/tmp/sb-shots swift run Switchboard
  ```
- `scripts/make-icon.swift`: renders `Resources/AppIcon.icns`.

To distribute, sign with a Developer ID
(`SWITCHBOARD_SIGN_IDENTITY="Developer ID Application: …" ./scripts/build-app.sh`)
and notarize.
