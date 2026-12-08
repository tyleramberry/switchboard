#!/usr/bin/env bash
# Creates a throwaway Home with sample to-dos, inbox cards and notes, for
# UI work and screenshots without touching your real ~/agent-home.
#
#   ./scripts/demo-home.sh /tmp/sb-demo
#   SWITCHBOARD_HOME=/tmp/sb-demo swift run Switchboard
#   SWITCHBOARD_HOME=/tmp/sb-demo SWITCHBOARD_SNAPSHOT_DIR=/tmp/sb-shots swift run Switchboard
#
# The app starts `switchboard ui` for that Home itself (nothing is running
# there yet) and stops it when it quits.
set -euo pipefail

HOME_DIR="${1:?usage: demo-home.sh <dir>}"
SB="${SWITCHBOARD_CLI:-$(command -v switchboard)}"
export SWITCHBOARD_HOME="$HOME_DIR"

rm -rf "$HOME_DIR"
"$SB" init >/dev/null
git -C "$HOME_DIR" init -q && git -C "$HOME_DIR" add -A && git -C "$HOME_DIR" commit -qm "demo home" || true

"$SB" todo add --title "Record the 5-minute Loom walkthrough" --priority p0 --section "This Week" --project MSB-341 --due "$(date -v+1d +%F)" >/dev/null
"$SB" todo add --title "Review Codex delegation output" --priority p1 --section "Today" --owner agent --assignee hermes >/dev/null
"$SB" todo add --title "Write the Sprint 6 retro" --priority p2 --section "This Week" --project MSB-341 >/dev/null
"$SB" todo add --title "Re-run MySI on the new lineup" --priority p2 --section "Later" --owner agent --assignee codex >/dev/null

"$SB" inbox submit --title "Keep the patched gbot build?" \
  --summary "Stock gbot can't reach Grok Bot's transcripts. The patched build works on both Macs." \
  --option "Keep the patched build" --option "Go back to stock and wait" \
  --harness hermes --agent switchboard-setup --project Switchboard --priority p1 --blocks 1 >/dev/null
"$SB" inbox submit --title "Which model wins the default slot?" \
  --summary "Blind picks: Sonnet 5.5 won 6 of 10, GPT-6.1 Sol 3, Gemini 4 Argon 1." \
  --option "Sonnet 5.5" --option "Keep GPT-6.1 Sol" --harness codex --agent mysi --project MySI --priority p2 >/dev/null

cat > "$HOME_DIR/memory/$(date +%F)-desktop-app-ready-for-review.md" <<EOF
---
title: Desktop app ready for review
type: handoff
tags:
  - handoff
source: claude-code
date: $(date +%F)
---

Native SwiftUI client over \`switchboard ui\`. Next: walk every screen, then decide on notarization.
EOF

echo "Demo Home ready at $HOME_DIR"
