#!/usr/bin/env bash
# Runs the browser end-to-end suite the way Vercel runs Tap: two server
# instances sharing one Postgres, real browsers, and a look inside the
# database after every step.
#
# Needs: Go, psql, Node with `playwright` and its Chromium, and an empty
# Postgres database whose name ends in _e2e. Its public schema is wiped first.
#
#   TAP_E2E_PG='postgres://postgres@localhost:5432/tap_e2e?sslmode=disable' e2e/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."

: "${TAP_E2E_PG:?set TAP_E2E_PG to the URL of an empty database whose name ends in _e2e}"
case "${TAP_E2E_PG%%\?*}" in
  *_e2e) ;;
  *) echo "refusing: the database name must end in _e2e (this wipes it)" >&2; exit 1 ;;
esac

OUT="${TAP_E2E_OUT:-${TMPDIR:-/tmp}/tap-e2e}"
mkdir -p "$OUT"
export TAP_E2E_OUT="$OUT"

psql "$TAP_E2E_PG" -q -c 'DROP SCHEMA public CASCADE; CREATE SCHEMA public'
go build -o "$OUT/tapd" ./backend/cmd/tapd

# Both start at the same moment on purpose: they must take turns migrating.
PORT_A="${TAP_E2E_PORT:-8090}"; PORT_B=$((PORT_A + 1))
export TAP_E2E_PORT="$PORT_A"
export TAP_TRUST_PROXY=1 # each browser gets its own address, as real phones do
"$OUT/tapd" -addr ":$PORT_A" -db "$TAP_E2E_PG" >"$OUT/srvA.log" 2>&1 & A=$!
"$OUT/tapd" -addr ":$PORT_B" -db "$TAP_E2E_PG" >"$OUT/srvB.log" 2>&1 & B=$!
trap 'kill $A $B 2>/dev/null || true' EXIT

for port in "$PORT_A" "$PORT_B"; do
  for _ in $(seq 1 40); do curl -fs "localhost:$port/healthz" >/dev/null && break || sleep 0.25; done
  curl -fs "localhost:$port/healthz" >/dev/null || { echo "server on :$port didn't start" >&2; cat "$OUT"/srv*.log >&2; exit 1; }
done

node e2e/full.js
