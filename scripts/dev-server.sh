#!/usr/bin/env bash
# Runs the Go server for `make dev` and rebuilds + restarts it whenever a .go file changes,
# so the backend never lags behind the (hot-reloaded) frontend. Polls once a second; no
# extra tools needed. A failed build keeps the previous server running.
set -u
PORT="${1:-7070}"
BIN="bin/milli-dev"
STAMP="bin/.dev-build-stamp"
mkdir -p bin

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
