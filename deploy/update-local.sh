#!/usr/bin/env bash
# Rebuild and restart the Nowspace running on THIS Mac, now.
#
# Not to be confused with update-nowspace.sh, the mini's hourly job. That one
# does `git reset --hard origin/main`, which is right for a clone that exists
# only to be deployed and wrong for this one — here the clone the launchd
# agent serves from is also the development tree, and a hard reset would
# throw work away. This script never resets and never fetches unless asked.
#
#   deploy/update-local.sh             build what is checked out, restart
#   deploy/update-local.sh --pull      fast-forward this branch first
#   deploy/update-local.sh --main      switch to main and fast-forward first
#   deploy/update-local.sh --no-addons build the baseline, no extensions
#
# The git flags refuse on a dirty tree rather than make a decision for you.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

AGENT="com.nowspace.server"
PORT="${NOWSPACE_PORT:-8000}"

served() { curl -s --max-time 5 "http://127.0.0.1:$PORT/version.json" || echo '(not responding)'; }
refuse_if_dirty() {
  [ -z "$(git status --porcelain)" ] && return 0
  echo "working tree is dirty — commit or stash first, or run with no flag to" >&2
  echo "build exactly what is on disk." >&2
  exit 1
}

echo "before:  $(served)"

PULLED=0
WANT_ADDONS=1
GIT_ACTION=""
for arg in "$@"; do
  case "$arg" in
    --pull|--main) GIT_ACTION="$arg" ;;
    --no-addons)   WANT_ADDONS=0 ;;
    *) echo "unknown option: $arg (try --pull, --main or --no-addons)" >&2; exit 2 ;;
  esac
done
case "$GIT_ACTION" in
  --pull) refuse_if_dirty; git pull --ff-only; PULLED=1 ;;
  --main) refuse_if_dirty; git checkout main; git pull --ff-only; PULLED=1 ;;
esac

echo "building: $(git rev-parse --short HEAD) on $(git rev-parse --abbrev-ref HEAD)"

# nvm's node is not on a plain PATH
export NVM_DIR="$HOME/.nvm"
# shellcheck source=/dev/null
[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"

cd frontend
[ -d node_modules ] || npm ci --no-audit --no-fund

# Extensions are a BUILD input, not a runtime switch. With NOWSPACE_ADDONS_UI
# unset, scripts/generate-addons.mjs writes the empty stub and the bundle
# comes out with no Relay tab — however cheerfully the backend goes on
# mounting its own half, which is why the loss shows up in the UI and in no
# log at all. See docs/EXTENSIONS.md.
#
# So this machine declares what it must have, and a build that cannot deliver
# it stops rather than quietly handing back a baseline bundle. Override by
# exporting NOWSPACE_ADDONS_UI, or pass --no-addons to mean it.
: "${NOWSPACE_ADDONS_UI:=$HOME/projects/nowspace-relay}"
[ "$WANT_ADDONS" = "1" ] || NOWSPACE_ADDONS_UI=""
export NOWSPACE_ADDONS_UI

if [ -n "$NOWSPACE_ADDONS_UI" ]; then
  echo "extensions: $NOWSPACE_ADDONS_UI"
  for spec in $(echo "$NOWSPACE_ADDONS_UI" | tr ',' ' '); do
    # A path specifier that has gone missing is the silent case: npm would
    # not install it, generate-addons would write nothing for it, and the
    # bundle would come out looking fine.
    case "$spec" in
      /*|./*|../*)
        [ -d "$spec" ] || { echo "extension not found: $spec" >&2
          echo "       point NOWSPACE_ADDONS_UI somewhere real, or pass --no-addons." >&2
          exit 1; } ;;
    esac
  done
  # --no-save: package.json and the lockfile stay as committed, so the next
  # pull still fast-forwards cleanly.
  # shellcheck disable=SC2046
  npm install --no-save --no-audit --no-fund $(echo "$NOWSPACE_ADDONS_UI" | tr ',' ' ')
else
  echo "extensions: none (baseline build)"
fi

npm run build

# Belt and braces: assert the generated file actually imported each one, so a
# bundle missing the Relay tab can never reach the server quietly.
if [ -n "$NOWSPACE_ADDONS_UI" ]; then
  for spec in $(echo "$NOWSPACE_ADDONS_UI" | tr ',' ' '); do
    grep -q "$spec" src/addons.generated.ts || {
      echo "build did not include $spec — refusing to deploy a bundle without it" >&2
      exit 1; }
  done
  echo "extensions: in the bundle ✓"
fi

cd "$REPO"

# The build rewrites this tracked file from NOWSPACE_ADDONS_UI. Put it back,
# so `git status` stays honest and --pull still fast-forwards next time. The
# bundle is already built; the source file does not matter until the next one.
git checkout -- frontend/src/addons.generated.ts 2>/dev/null || true

# Backend dependencies only move when the code does.
if [ "$PULLED" = "1" ] && [ -d .venv ]; then
  .venv/bin/pip install -q -r requirements.txt
fi

launchctl kickstart -k "gui/$(id -u)/$AGENT"

# Be patient. A cold start imports the whole backend and reads the vault, and
# on a laptop that is comfortably more than the few seconds it takes warm —
# giving up early and printing "(not responding)" for a server that is merely
# slow sends you to the logs for nothing.
UP=0
for _ in $(seq 1 120); do
  if curl -s --max-time 2 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then UP=1; break; fi
  sleep 0.5
done

if [ "$UP" = "1" ]; then
  echo "after:   $(served)"
  echo
  echo "Reload the Nowspace window. Settings → About should show the build above."
else
  echo "after:   still not answering on :$PORT after 60s" >&2
  echo "         tail -f ~/Library/Logs/nowspace-server.log" >&2
  exit 1
fi
