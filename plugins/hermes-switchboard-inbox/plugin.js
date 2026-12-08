/**
 * Hermes Desktop UI plugin: Switchboard Decision Inbox.
 *
 * A self-contained, uncompiled ESM plugin loaded from
 * `$HERMES_HOME/desktop-plugins/switchboard-inbox/plugin.js`. It talks to the local Switchboard
 * UI server (`switchboard ui`, default http://127.0.0.1:7337) and lets Tyler read and act on
 * Decision Inbox cards without leaving the desktop app:
 *
 *   - a status-bar chip with the open-decision count,
 *   - a dockable pane (right) and a full page (/switchboard-inbox) with a single-card focus
 *     view: title, summary, collapsible details (plain text), option buttons, custom feedback,
 *     "Save as rule", snooze,
 *   - keyboard shortcuts 1-4 (pick option), s (snooze 2h), r (refresh),
 *   - an optional embed of the Switchboard UI's own `/inbox?embed=1` view (toggle in the pane).
 *
 * Connection discovery: the plugin resolves { url, token } from, in order,
 *   1. `ctx.storage.get('uiSession')` (configure and paste a token once), or
 *   2. the running UI's `.switchboard/ui-session.json` (mode 0600) read through a folder the user
 *      has granted this plugin (Capabilities -> Plugins -> Folder access), or
 *   3. a bare http://127.0.0.1:7337 with no token (the pane then shows the auth hint).
 *
 * Only `@hermes/plugin-sdk`, `react` and `react/jsx-runtime` are imported. No JSX syntax.
 */
import * as sdk from '@hermes/plugin-sdk'
import { useState, useEffect } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const DEFAULT_URL = 'http://127.0.0.1:7337'
const SESSION_PATHS = ['.switchboard/ui-session.json', 'agent-home/.switchboard/ui-session.json']

// ----- plugin-local reactive state (shared by the pane, the page and the status-bar chip) -----
const sessionAtom = sdk.atom(null) // { url, token } | null
const cardsAtom = sdk.atom([]) // open InboxCard[]
const statusAtom = sdk.atom({ ready: false, error: null, lastSync: 0 })

function base(url) {
  return String(url || DEFAULT_URL).replace(/\/+$/, '')
}

async function api(session, path, init) {
  const body = init && init.body ? JSON.stringify(init.body) : undefined
  const res = await fetch(base(session.url) + path, {
    method: (init && init.method) || 'GET',
    headers: {
      'x-switchboard-token': session.token || '',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body,
  })
  if (!res.ok) {
    let detail = ''
    try {
      detail = (await res.json()).error || ''
    } catch {
      /* not json */
    }
    throw new Error(`${res.status}${detail ? ': ' + detail : ''}`)
  }
  return res.json()
}

/**
 * Resolve the running UI's { url, token } without copy-pasting, when the folder is granted.
 * `skipSaved` ignores a stored session that just failed (its token belongs to an old launch).
 */
async function discoverSession(ctx, skipSaved) {
  const saved = ctx.storage.get('uiSession')
  if (!skipSaved && saved && saved.url && saved.token) return { url: saved.url, token: saved.token, source: 'storage', folders: 0 }
  let folders = []
  try {
    folders = typeof ctx.files?.folders === 'function' ? await ctx.files.folders() : []
    for (const f of folders) {
      for (const rel of SESSION_PATHS) {
        const r = await ctx.files.readText(f.id, rel)
        if (r && r.ok && r.text) {
          const parsed = JSON.parse(r.text)
          if (parsed && parsed.url && parsed.token) return { url: parsed.url, token: parsed.token, source: 'file', folders: folders.length }
        }
      }
    }
  } catch {
    /* discovery is best effort; fall through to the bare URL */
  }
  return { url: DEFAULT_URL, token: '', source: 'none', folders: folders.length }
}

/** Turn a failed request into the one thing Tyler should do about it. */
function explain(e, session) {
  const msg = e && e.message ? e.message : String(e)
  if (e instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(msg)) {
    return `Switchboard UI is not running at ${base(session.url)}. Start it: switchboard ui --no-open`
  }
  if (msg.startsWith('401')) {
    if (session.source === 'none' && !session.folders) {
      return 'Not connected to Switchboard yet. Click "Connect Switchboard Home" and choose your agent-home folder.'
    }
    if (session.source === 'none') return 'Switchboard UI is not running (no ui-session.json in the granted folder). Start it: switchboard ui --no-open'
    return 'The UI token is from an old launch. Restart switchboard ui; the plugin reconnects on its own.'
  }
  if (msg.startsWith('403')) return 'Switchboard refused the Hermes window. Update Switchboard (it must allow Origin: null for /api/inbox).'
  return msg
}

let lastDiscovery = 0

/**
 * Hermes grants a plugin a folder only through its own picker, opened by the plugin; Settings can
 * list and revoke grants but not add one. Pick the Switchboard Home (~/agent-home).
 */
async function connectHome(ctx) {
  if (typeof ctx.files?.requestFolder !== 'function') {
    sdk.host.notify({ kind: 'error', message: 'Inbox: this Hermes build has no plugin folder access.' })
    return
  }
  const r = await ctx.files.requestFolder()
  if (!r || !r.ok) {
    if (r && r.error && r.error !== 'cancelled') sdk.host.notify({ kind: 'error', message: `Inbox: ${r.message || r.error}` })
    return
  }
  lastDiscovery = Date.now()
  sessionAtom.set(await discoverSession(ctx, true))
  await refresh(ctx)
}

async function refresh(ctx) {
  let session = sessionAtom.get()
  if (!session) return
  try {
    const data = await api(session, '/api/inbox?view=open')
    cardsAtom.set(Array.isArray(data.cards) ? data.cards : [])
    statusAtom.set({ ready: true, error: null, lastSync: Date.now() })
  } catch (e) {
    // `switchboard ui` mints a new token (and maybe port) every launch, so re-discover and retry once.
    if (Date.now() - lastDiscovery > 4000) {
      lastDiscovery = Date.now()
      const next = await discoverSession(ctx, session.source === 'storage')
      if (next.url !== session.url || next.token !== session.token) {
        sessionAtom.set(next)
        return refresh(ctx)
      }
      session = next
    }
    statusAtom.set({ ready: false, error: explain(e, session), lastSync: Date.now() })
  }
}

async function decide(ctx, card, decision, extra) {
  const session = sessionAtom.get()
  if (!session || !card) return
  try {
    await api(session, `/api/inbox/${card.id}/decide`, { method: 'POST', body: { decision, ...(extra || {}) } })
    await refresh(ctx)
  } catch (e) {
    sdk.host.notify({ kind: 'error', message: `Inbox: ${e.message}` })
  }
}

async function snooze(ctx, card, until) {
  const session = sessionAtom.get()
  if (!session || !card) return
  try {
    await api(session, `/api/inbox/${card.id}/snooze`, { method: 'POST', body: { until } })
    await refresh(ctx)
  } catch (e) {
    sdk.host.notify({ kind: 'error', message: `Inbox: ${e.message}` })
  }
}

// ----- UI ------------------------------------------------------------------------------------

const S = {
  root: { display: 'flex', flexDirection: 'column', gap: '8px', height: '100%', padding: '10px', fontSize: '13px' },
  row: { display: 'flex', alignItems: 'center', gap: '8px' },
  title: { fontWeight: 600, lineHeight: 1.25 },
  meta: { color: 'var(--ui-text-tertiary)', fontSize: '11px' },
  summary: { color: 'var(--ui-text-secondary)', whiteSpace: 'pre-wrap' },
  details: { border: '1px solid var(--ui-stroke-secondary)', borderRadius: '6px', padding: '4px 8px' },
  detailsBody: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '50vh', overflow: 'auto', fontSize: '12px', marginTop: '4px' },
  btn: {
    textAlign: 'left',
    border: '1px solid var(--ui-stroke-secondary)',
    borderRadius: '6px',
    padding: '6px 8px',
    background: 'transparent',
    color: 'var(--ui-text-primary)',
    cursor: 'pointer',
  },
  input: {
    border: '1px solid var(--ui-stroke-secondary)',
    borderRadius: '6px',
    padding: '5px 7px',
    background: 'transparent',
    color: 'var(--ui-text-primary)',
    width: '100%',
    fontSize: '12px',
  },
  link: { background: 'transparent', border: 'none', color: 'var(--ui-accent)', cursor: 'pointer', padding: 0, fontSize: '12px' },
}

function button(label, onClick, style) {
  return jsx('button', { type: 'button', style: { ...S.btn, ...(style || {}) }, onClick, children: label })
}

function FocusView({ ctx }) {
  const session = sdk.useValue(sessionAtom)
  const cards = sdk.useValue(cardsAtom)
  const status = sdk.useValue(statusAtom)
  const [i, setI] = useState(0)
  const [feedback, setFeedback] = useState('')
  const [saveRule, setSaveRule] = useState(false)
  const [embed, setEmbed] = useState(() => !!ctx.storage.get('embed'))

  useEffect(() => {
    if (i >= cards.length) setI(0)
  }, [cards.length, i])

  const card = cards[Math.min(i, Math.max(0, cards.length - 1))] || null

  useEffect(() => {
    if (!card || embed) return undefined
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const t = e.target
      if (t && typeof t.closest === 'function' && t.closest('input, textarea, [contenteditable="true"], [contenteditable=""]')) return
      if (e.key >= '1' && e.key <= '4') {
        const opt = card.options[Number(e.key) - 1]
        if (opt) void decide(ctx, card, String(opt.key ?? e.key), { feedback: feedback.trim() || undefined, save_rule: saveRule })
      } else if (e.key === 's') {
        void snooze(ctx, card, '2h')
      } else if (e.key === 'r') {
        void refresh(ctx)
      }
    }
    return ctx.addEventListener(window, 'keydown', onKey)
  }, [card, feedback, saveRule, embed, ctx])

  const toggleEmbed = () => {
    const next = !embed
    setEmbed(next)
    ctx.storage.set('embed', next)
  }

  const header = jsxs('div', {
    style: S.row,
    children: [
      jsx('span', { style: { fontWeight: 600 }, children: 'Decision Inbox' }),
      jsx('span', { style: S.meta, children: cards.length ? `${Math.min(i + 1, cards.length)} / ${cards.length}` : '' }),
      jsx('span', { style: { flex: 1 } }),
      jsx('button', { type: 'button', style: S.link, onClick: toggleEmbed, children: embed ? 'focus' : 'embed' }),
      jsx('button', { type: 'button', style: S.link, onClick: () => void refresh(ctx), children: 'refresh' }),
    ],
  })

  if (embed) {
    const src = session ? `${base(session.url)}/inbox?embed=1&token=${encodeURIComponent(session.token)}` : ''
    return jsxs('div', {
      style: S.root,
      children: [header, jsx('iframe', { src, title: 'Switchboard Inbox', style: { flex: 1, border: 'none', width: '100%' }, sandbox: 'allow-scripts allow-same-origin allow-forms' })],
    })
  }

  let body
  if (!session) {
    body = jsx('div', { style: S.meta, children: 'Connecting...' })
  } else if (status.error) {
    body = jsxs('div', {
      style: S.meta,
      children: [
        jsx('div', { children: `Not connected: ${status.error}` }),
        session.source !== 'storage' ? button('Connect Switchboard Home', () => void connectHome(ctx), { textAlign: 'center' }) : null,
        jsx('div', { children: 'Retrying every 5s.' }),
      ],
    })
  } else if (!card) {
    body = jsx('div', { style: S.meta, children: 'No open decisions.' })
  } else {
    body = jsxs('div', {
      style: { display: 'flex', flexDirection: 'column', gap: '8px', overflow: 'auto' },
      children: [
        jsx('div', { style: S.title, children: card.title }),
        jsx('div', { style: S.meta, children: `${card.priority} · blocks ${card.blockingCount} · ${card.harness}${card.agent ? '/' + card.agent : ''}${card.project ? ' · ' + card.project : ''}` }),
        jsx('div', { style: S.summary, children: card.summary }),
        card.details
          ? jsxs('details', {
              style: S.details,
              open: card.harness === 'mysi',
              children: [jsx('summary', { style: { cursor: 'pointer' }, children: 'Details' }), jsx('div', { style: S.detailsBody, children: card.details })],
            })
          : null,
        jsxs('div', {
          style: { display: 'flex', flexDirection: 'column', gap: '6px' },
          children: card.options.map((opt, n) =>
            button(`${n + 1}. ${opt.label}`, () => void decide(ctx, card, String(opt.key ?? n + 1), { feedback: feedback.trim() || undefined, save_rule: saveRule })),
          ),
        }),
        jsx('input', { style: S.input, placeholder: 'Custom decision or feedback', value: feedback, onChange: (e) => setFeedback(e.target.value) }),
        jsxs('label', {
          style: { ...S.meta, display: 'flex', alignItems: 'center', gap: '6px' },
          children: [
            jsx('input', { type: 'checkbox', checked: saveRule, onChange: (e) => setSaveRule(e.target.checked) }),
            'Save as rule',
          ],
        }),
        jsxs('div', {
          style: S.row,
          children: [
            feedback.trim()
              ? button('Decide with feedback', () => void decide(ctx, card, feedback.trim(), { save_rule: saveRule }))
              : null,
            button('Snooze 2h', () => void snooze(ctx, card, '2h')),
            button('Snooze until tomorrow', () => void snooze(ctx, card, 'tomorrow')),
            jsxs('span', {
              style: S.row,
              children: [
                jsx('button', { type: 'button', style: S.link, disabled: i <= 0, onClick: () => setI(Math.max(0, i - 1)), children: '<' }),
                jsx('button', { type: 'button', style: S.link, disabled: i >= cards.length - 1, onClick: () => setI(Math.min(cards.length - 1, i + 1)), children: '>' }),
              ],
            }),
          ],
        }),
      ],
    })
  }

  return jsxs('div', { style: S.root, children: [header, body] })
}

function CountChip() {
  const cards = sdk.useValue(cardsAtom)
  const status = sdk.useValue(statusAtom)
  const n = cards.length
  return jsx('button', {
    type: 'button',
    style: { ...S.meta, padding: '0 6px', background: 'transparent', border: 'none', cursor: 'pointer', color: status.error ? 'var(--ui-text-quaternary)' : 'var(--ui-accent)' },
    title: status.error ? `Switchboard Inbox: ${status.error}` : `${n} open decision(s)`,
    onClick: () => sdk.host.navigate('/switchboard-inbox'),
    children: `inbox ${n}`,
  })
}

export default {
  id: 'switchboard-inbox',
  name: 'Switchboard Inbox',
  register(ctx) {
    // Resolve the connection once at load, then poll gently (5s). onDispose clears the interval.
    void discoverSession(ctx, false).then((s) => {
      lastDiscovery = Date.now()
      sessionAtom.set(s)
      void refresh(ctx)
    })
    ctx.setInterval(() => void refresh(ctx), 5000)

    const view = () => jsx(FocusView, { ctx })

    ctx.register({ id: 'pane', area: 'panes', title: 'inbox', data: { placement: 'right', width: '340px' }, render: view })
    ctx.register({ id: 'page', area: sdk.ROUTES_AREA, data: { path: '/switchboard-inbox' }, render: view })
    ctx.register({ id: 'nav', area: sdk.SIDEBAR_NAV_AREA, data: { path: '/switchboard-inbox', label: 'Inbox', codicon: 'inbox' } })
    ctx.register({
      id: 'open',
      area: sdk.PALETTE_AREA,
      data: { id: 'switchboard-inbox.open', label: 'Open Switchboard Inbox', keywords: ['inbox', 'switchboard', 'decisions'], run: () => sdk.host.navigate('/switchboard-inbox') },
    })
    ctx.register({
      id: 'connect',
      area: sdk.PALETTE_AREA,
      data: { id: 'switchboard-inbox.connect', label: 'Connect Switchboard Home folder', keywords: ['inbox', 'switchboard', 'folder', 'connect'], run: () => void connectHome(ctx) },
    })
    ctx.register({ id: 'refresh', area: sdk.KEYBINDS_AREA, data: { id: 'switchboard-inbox.refresh', label: 'Refresh Switchboard Inbox', category: 'Switchboard', defaults: ['mod+alt+r'], run: () => void refresh(ctx) } })
    ctx.register({ id: 'chip', area: sdk.STATUSBAR_AREAS.right, order: 140, render: () => jsx(CountChip, {}) })
  },
}
