#!/usr/bin/env bash
# Install Typerium into /Applications.
#
#   ./scripts/install.sh            download the latest release build (needs the GitHub CLI, signed in)
#   ./scripts/install.sh --source   build from this checkout (needs Node.js 20+ and Rust)
set -euo pipefail

REPO="cinkostef/typerium"
APP="/Applications/Typerium.app"
cd "$(dirname "$0")/.."

quit_running() {
  if pgrep -xq typerium; then
    echo "Quitting the running Typerium…"
    osascript -e 'tell application id "se.local.typerium" to quit' || true
    for _ in $(seq 1 20); do pgrep -xq typerium || break; sleep 0.5; done
  fi
}

install_app() {
  local src="$1"
  quit_running
  rm -rf "$APP"
  ditto "$src" "$APP"
  # Built by you, not downloaded through a browser: clear Gatekeeper's quarantine flag.
  xattr -dr com.apple.quarantine "$APP" 2>/dev/null || true
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"
  echo "Installed $APP"
  echo "Tip: open Typerium and choose Typerium › Make Default Markdown App to open .md files with it."
}

if [[ "${1:-}" == "--source" ]]; then
  command -v npm >/dev/null || { echo "Node.js is required (https://nodejs.org)"; exit 1; }
  command -v cargo >/dev/null || { echo "Rust is required (https://rustup.rs)"; exit 1; }
  npm ci
  npm run tauri build -- --bundles app
  install_app "src-tauri/target/release/bundle/macos/Typerium.app"
else
  command -v gh >/dev/null || { echo "The GitHub CLI is required: brew install gh && gh auth login"; exit 1; }
  [[ "$(uname -m)" == "arm64" ]] || { echo "The release build is for Apple Silicon. Use --source on Intel Macs."; exit 1; }
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  gh release download --repo "$REPO" --pattern "Typerium-macos-arm64.zip" --dir "$tmp"
  ditto -x -k "$tmp/Typerium-macos-arm64.zip" "$tmp"
  install_app "$tmp/Typerium.app"
fi
