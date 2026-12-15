#!/usr/bin/env bash
# Put `nowspace-update` on PATH. Run once; re-running is harmless.
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN="${BIN_DIR:-$HOME/.local/bin}"

mkdir -p "$BIN"
ln -sf "$REPO/deploy/nowspace-update" "$BIN/nowspace-update"
echo "installed: $BIN/nowspace-update -> $REPO/deploy/nowspace-update"

case ":$PATH:" in
  *":$BIN:"*) echo "$BIN is on your PATH — type: nowspace-update" ;;
  *) echo
     echo "$BIN is NOT on your PATH. Add this to ~/.zshrc, then open a new shell:"
     echo "  export PATH=\"$BIN:\$PATH\"" ;;
esac
