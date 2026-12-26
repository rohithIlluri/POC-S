# End-to-end tests

`run.sh` plays every scenario in real browsers against two server instances
that share one Postgres (the way Vercel runs Tap), and checks the database
after each step.

- sign-up stores nothing on the server
- radar: who sees whom, "here" vs "nearby", across instances
- connect requests: decline, ask again, both ask at once, taking one back;
  nobody can message before accepting
- chat, links as plain text, 500-character limit, HTML/script in
  names and messages
- People, Outbreak rules (bite, cure, immunity, weekly reset), secret roles,
  ranks, dares and badges
- voice messages: record, cancel, deliver, play to the end; profile photos:
  strangers never see them, connections do, removal reaches them
- the radar lists the nearest 30 in a crowd (server tests)
- the Arena alone, and duels: two phones play the same round and agree who won
- repeated requests after a decline, a yes that came too late, reporting a stranger
- leaving, reporting, blocking, three-strikes
- offline phones, sleeping phones, resends, receipts
- a message received just before the page dies
- the same person in two tabs
- download and delete everything
- headers, unsigned and oversized requests, no extra endpoints
- message text never appears in the database, the logs, or the network in
  plain text
- once rows have expired, any request leaves the database empty

```sh
TAP_E2E_PG='postgres://postgres@localhost:5432/tap_e2e?sslmode=disable' e2e/run.sh
```

It needs Go, `psql`, Node with `playwright` (and Chromium installed), and an
empty database whose name ends in `_e2e` — its public schema is wiped.
To rerun one scenario, set `TAP_E2E_ONLY` to the start of its name, e.g. `TAP_E2E_ONLY=17.`,
or several: `TAP_E2E_ONLY=8.,17.`. To run parts side by side, give each its own
database, `TAP_E2E_OUT` and `TAP_E2E_PORT` (it uses that port and the next).

Screenshots of failures and `results.json` land in `$TAP_E2E_OUT`
(default `$TMPDIR/tap-e2e`). It takes about five minutes, because some checks
wait for real expiry times.
