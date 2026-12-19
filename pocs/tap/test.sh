#!/usr/bin/env bash
# One command for every Tap test.
#
#   ./test.sh          fast: format, vet, Go tests (memory), phone-side tests (~20 s)
#   ./test.sh pg       also the Go tests on Postgres        (needs TAP_TEST_PG)
#   ./test.sh all      everything, including the browser suite (needs TAP_TEST_PG
#                      and TAP_E2E_PG; about five minutes)
#
#   TAP_TEST_PG='postgres://postgres@localhost:5432/tap_test?sslmode=disable'
#   TAP_E2E_PG='postgres://postgres@localhost:5432/tap_e2e?sslmode=disable'
set -euo pipefail
cd "$(dirname "$0")"
mode="${1:-fast}"
step() { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }

step "gofmt";  test -z "$(gofmt -l .)" || { gofmt -l .; echo "run gofmt -w ."; exit 1; }
step "go vet"; go vet ./...
step "Go tests, in-memory store (race detector on)"
env -u TAP_TEST_PG go test -race -count=1 ./...
step "phone-side tests: keys, sealing, geohash, Outbreak"
node --test web/*.test.mjs

if [ "$mode" = pg ] || [ "$mode" = all ]; then
  : "${TAP_TEST_PG:?set TAP_TEST_PG to run the Postgres tests}"
  step "Go tests on Postgres (store contract, switchboard, concurrent migrations)"
  go test -race -count=1 ./...
fi
if [ "$mode" = all ]; then
  : "${TAP_E2E_PG:?set TAP_E2E_PG (a database whose name ends in _e2e) to run the browser suite}"
  step "browser suite: real browsers, two servers, one Postgres"
  e2e/run.sh
fi
printf '\n\033[1;32m✓ all %s tests passed\033[0m\n' "$mode"
