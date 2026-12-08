# Switchboard Inbox (Hermes Desktop UI plugin)

View and act on **Switchboard Decision Inbox** cards inside the Hermes Desktop app, without
copy-pasting a token or switching windows.

## What it adds

- **Status-bar chip** with the open-decision count (`inbox N`), click to open the page.
- **Dockable pane** (right) and a **full page** at `/switchboard-inbox` with a single-card focus
  view: title, summary, collapsible details (long text such as MySI's blind answers, shown as
  plain text), option buttons, a custom-feedback field, a **Save as rule** toggle, and
  snooze.
- **Keyboard shortcuts** while the view is focused and you are not typing in a field:
  `1`-`4` pick an option, `s` snooze 2h, `r` refresh.
- **Optional embed** of Switchboard's own `/inbox?embed=1` view (the `focus` / `embed` toggle in
  the pane header).

## Install

```sh
switchboard setup hermes-plugin --dry-run     # preview the link
switchboard setup hermes-plugin               # symlink into ~/.hermes/desktop-plugins/switchboard-inbox
```

Then, in the desktop app, run ⌘K -> **Reload desktop plugins** if it does not appear within a few
seconds. The install is a symlink back into this checkout, so edits hot-reload in place.

## Connection (auto-discovery, no token copy-paste)

The plugin resolves the running UI's `{ url, token }` in this order:

1. `ctx.storage` value `uiSession` (`{ url, token }`) if you configured one.
2. `.switchboard/ui-session.json` (mode `0600`, written by `switchboard ui` on start and removed on
   close) read through a folder you grant this plugin. Hermes only grants a folder through its own
   picker, so click **Connect Switchboard Home** in the pane (or run ⌘K -> **Connect Switchboard Home
   folder**) and choose `~/agent-home`. Capabilities -> Plugins lists and revokes the grant afterwards.
3. A bare `http://127.0.0.1:7337` with no token, which then shows the auth hint in the pane.

Start the server with `switchboard ui` (default port `7337`; override with `--port`).

If a request fails (UI not running yet, restarted with a new token, folder granted later), the
plugin re-reads the session and retries on its next 5 s poll, so no plugin reload is needed. The
pane says what to do: start `switchboard ui --no-open`, or grant `~/agent-home`.

Hermes Desktop loads its window from `file://`, so the plugin's requests carry `Origin: null`.
The UI server allows that origin for `/api/inbox` only (with CORS headers; the token is still
required) and lets `file:` pages frame `/inbox?embed=1`. Every other API path still refuses it.

## Files

| File | Purpose |
|------|---------|
| `plugin.js` | The loadable ESM module (the app loads this; `manifest.json` `entry`). |
| `manifest.json` | Metadata: id, name, version, entry, areas, defaults. |
| `index.js` | Thin re-export of `plugin.js` for callers expecting `index.js`. |

## Notes

- Imports only `@hermes/plugin-sdk`, `react`, and `react/jsx-runtime`, as the uncompiled disk-plugin
  loader requires. No JSX syntax.
- The embed mode uses a plain `<iframe sandbox="allow-scripts allow-same-origin allow-forms">`
  because the embedded page must keep its own `127.0.0.1:7337` origin to call the Switchboard API.
  The server permits framing only for `?embed=1` (CSP `frame-ancestors` widened to localhost;
  everything else stays `frame-ancestors 'none'` + `X-Frame-Options: DENY`).
- The plugin never reads, stores, or logs a secret value; it only carries the per-launch UI token
  that `switchboard ui` already prints, over loopback.
