#!/usr/bin/env bash
# Builds Switchboard.app from the Swift package: release build, app bundle
# with Info.plist and icon, ad-hoc code signature.
# Output: desktop/build/Switchboard.app
#
#   ./scripts/build-app.sh             # build
#   ./scripts/build-app.sh --open      # build and launch
#   ./scripts/build-app.sh --install   # build and copy to /Applications
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
APP="$ROOT/build/Switchboard.app"

swift build -c release --product Switchboard
BIN_DIR="$(swift build -c release --product Switchboard --show-bin-path)"
BIN="$BIN_DIR/Switchboard"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Switchboard"
cp "$ROOT/Resources/Info.plist" "$APP/Contents/Info.plist"

if [[ -d "$BIN_DIR/Switchboard_Switchboard.bundle" ]]; then
  cp -R "$BIN_DIR/Switchboard_Switchboard.bundle" "$APP/Contents/Resources/"
fi
if [[ -d "$ROOT/Sources/Switchboard/Resources/Fonts" ]]; then
  cp -R "$ROOT/Sources/Switchboard/Resources/Fonts" "$APP/Contents/Resources/Fonts"
fi

if [[ -f "$ROOT/Resources/AppIcon.icns" ]]; then
  cp "$ROOT/Resources/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
  /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string AppIcon" "$APP/Contents/Info.plist" >/dev/null
fi

# Ad-hoc signature so Gatekeeper treats it as one app. For distribution,
# re-sign with a Developer ID and notarize.
codesign --force --sign "${SWITCHBOARD_SIGN_IDENTITY:--}" --options runtime "$APP"

echo "Built $APP"
case "${1:-}" in
  --open) open "$APP" ;;
  --install)
    rm -rf /Applications/Switchboard.app
    cp -R "$APP" /Applications/Switchboard.app
    echo "Installed /Applications/Switchboard.app"
    ;;
esac
