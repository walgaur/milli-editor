#!/usr/bin/env bash
# Runs the Go server for `make dev` and rebuilds + restarts it whenever a .go file changes,
# so the backend never lags behind the (hot-reloaded) frontend. Polls once a second; no
# extra tools needed. A failed build keeps the previous server running.
#
# Its config, state, data, cache and temp folders are in .dev/ (gitignored), not your real
# ones: work in progress can't rewrite your settings.toml, and an installed Milli can keep
# running (its lock, port and running programs are its own). The first run sets it up (no
# password: this machine only).
set -u
PORT="${1:-7071}"
BIN="bin/milli-dev"
STAMP="bin/.dev-build-stamp"
mkdir -p bin

DEV="$PWD/.dev"
export XDG_CONFIG_HOME="$DEV/config" XDG_STATE_HOME="$DEV/state" XDG_DATA_HOME="$DEV/data" XDG_CACHE_HOME="$DEV/cache" TMPDIR="$DEV/tmp"
mkdir -p "$XDG_CONFIG_HOME" "$XDG_STATE_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$TMPDIR"

changed() {
  find cmd internal web/embed.go go.mod -name '*.go' -newer "$STAMP" -print -quit 2>/dev/null
  find go.mod go.sum -newer "$STAMP" -print -quit 2>/dev/null
}

build() {
  touch "$STAMP" # stamp first: edits made during the build trigger another rebuild
  go build -o "$BIN" ./cmd/milli
}

pid=""
start() {
  "$BIN" serve --port "$PORT" &
  pid=$!
}
stop() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null
    wait "$pid" 2>/dev/null
    pid=""
  fi
}
trap 'stop; exit 0' INT TERM

build || exit 1
if [ ! -f "$XDG_CONFIG_HOME/milli/login.toml" ]; then
  echo "dev: first run: setting up .dev/ (no password, this machine only)"
  "$BIN" setup --defaults >/dev/null || exit 1
fi
start
while sleep 1; do
  if [ -n "$(changed)" ]; then
    echo "dev: Go sources changed, rebuilding…"
    if build; then
      stop
      start
      echo "dev: server restarted"
    else
      echo "dev: build failed; the previous server keeps running"
    fi
  fi
done
