# Tap — MVP

A social network where the only way to connect is to physically tap phones. This POC is the backend, the tap protocol, a phone web app and a two-phone browser demo of the MVP described in the [design doc](https://claude.ai/artifact/PUtRvRD1RmEU9RvBGcD7LF) (design tab + build plan tab).

## Run it

```bash
cd pocs/tap
go run ./backend/cmd/tapd -dev        # in-memory store: the app at http://localhost:8080, the demo at /demo.html
```

With Postgres (accounts, taps and receipts survive restarts):

```bash
DATABASE_URL='postgres://user:pass@localhost:5432/tap?sslmode=disable' go run ./backend/cmd/tapd -dev
```

Migrations in `backend/internal/store/migrations/` apply on start. The receipt-signing key is created once and stored in the database, so every instance agrees on it (or set `TAP_RECEIPT_KEY` from `tapd -gen-secrets`). On SIGTERM `tapd` finishes in-flight claims and drains the event queue before exiting.

### The app

`/` is Tap for one real phone. Sign-in is just a name: the browser makes a non-extractable device key, keeps it in IndexedDB, and that key is the account. No phone number, email or password is ever asked for or stored.

**Radar** is the home screen. Turn it on and you see people within about 100 m who have Tap open; they see you. Tap someone, and when they tap you back you're connected, exactly as if your phones had touched: the tap counts for Outbreak, events and Props.

- Fair: you're on the radar only while yours is on screen, and you see others only while you're visible. Leaving the screen takes you off at once.
- Private: presence is the centre of a geohash-8 cell (about 38 × 19 m); others see only "Right here" or "Nearby". Blocked people never see each other, and anyone can be blocked, not just connections.
- Spam-proof: a tap needs a tap back within 5 minutes, both people must still be nearby, and one person can tap at most 40 people an hour.

Browsers can't use Bluetooth to find each other, so the web radar uses location. The native apps will use Bluetooth LE for the same screens and API.

Three tabs: Radar, People and Outbreak. Settings are behind your initial in the corner. Your Outbreak side colours the whole app.

### Deploy on Vercel

1. **Add New → Project**, import this repo, set **Root Directory** to `pocs/tap`. Vercel detects Go (`go.mod` + `cmd/server/main.go`). Deploy.
2. **Storage → Create → Neon (Postgres)**, free plan, connect it to the project. That sets `DATABASE_URL`; redeploy once.
3. Optional: set `TAP_ADMIN_TOKEN` to open `/admin.html`.

Without a database the app still runs, in memory, and says that accounts reset. `cmd/server` is the Vercel entry point; it is the same server as `tapd`.

### The two-phone demo

`/demo.html` shows two phones side by side. Each one is a separate client with its own non-extractable WebCrypto device key, talking to the real API. Sign both in, press **Tap phones**, then try:

- dragging the distance to 400 cm (a relay attack) — both sides are refused with `too_far`;
- **Simulate a meetup** — five simulated attendees tap Phone 1, an event forms, and its recap card appears under Events;
- the first tap starts this week's **Outbreak**: one phone is patient zero and bites the other, and both phones turn zombie green;
- **Simulate → Meetup** — five people mingle (going immune), then each taps Phone 1, curing it, while Phone 2 stays a zombie; their people list shows who is on which side;
- **Simulate → Props week** — the attendees answer their weekly polls; Props lives under **Play**, below Outbreak;
- **⋯ → Remove / Block** in People, the Outbreak switch and Delete account under You.

The UI has four tabs (Tap, People, Play, You). Its only accent colour is your Outbreak side: white for human, green for zombie, blue for immune.

Container image: `docker build -t tapd .` (21 MB, distroless, non-root). Cloud Run + Cloud SQL staging steps, and what must be true before a public pilot, are in [`deploy/README.md`](deploy/README.md).

Pilot metrics live at **`/admin.html`**. In `-dev` mode `tapd` prints a generated admin token at start; otherwise set `TAP_ADMIN_TOKEN`. It shows the build plan's numbers for the last 7 days:
- weekly taps per active user (the north star);
- the share of users who tap again within 14 days of their first tap (the 40% pilot gate);
- tap success, with every failed claim broken down by reason and channel;
- the iPhone ↔ Android share of taps;
- Props activity.

They come from `GET /v1/admin/stats`, computed from a `tap_attempts` row recorded for every claim.

Headless end-to-end run, including a venue-peak burst:

```bash
go run ./backend/cmd/tapsim -burst 500
```

```
ok    happy path                       Alice saw Bob, Bob saw Alice, 3ms
ok    replay rejected                  spent nonce refused (nonce_used)
ok    relay across rooms rejected      4 m measurement refused (too_far)
ok    outbreak week                    Ada was patient zero; Cy went immune and cured them; the cure chained to Ben and Fay
ok    meetup forms an event            Met 5 humans at STL Go Meetup. Zero bots.
ok    burst of 500 simultaneous taps   500 taps in 644ms, p50 538ms, p99 625ms
```

## What a tap is

1. Each phone fetches a single-use nonce (valid 20 s) and makes an ephemeral X25519 key.
2. The phones swap nonces and ephemeral keys over the short-range channel and derive a shared session key.
3. Each phone signs a claim with its device key: both nonces, both ephemeral keys, measured distance, time since its nonce, geohash-7, channel.
4. `POST /v1/tap/claim` verifies the signature, nonce, distance and clock, then holds the first claim up to 10 s for its partner.
5. When the mirror claim arrives, the server checks both describe one handshake (same keys, measurements within 2 s on the server's clock, same ~1 km cell, no block), writes the tap and edge in one transaction, and returns a signed receipt to both phones.
6. After commit, an event worker (the Pub/Sub consumer of the design) assigns the tap to an event. Keeping this out of the claim transaction matters: every tap at a venue lands in the same cell, and doing it inline made a 200-tap burst on Postgres conflict until claims timed out.

A waiting claim wakes instantly when its partner lands on the same instance and otherwise finds the result in the database (`ClaimPoll`, 400 ms), so a rolling deploy with two instances up doesn't make the first phone wait out the 10 s window.

Retries are idempotent on the nonce pair, so a dropped response never makes a second edge. On Postgres every transaction is SERIALIZABLE and retried on conflict; a contract test runs 16 concurrent check-then-insert transactions and requires exactly one tap. The exact bytes are in [`protocol/`](protocol/protocol.go) and pinned by [`protocol/testdata/vectors.json`](protocol/testdata/vectors.json), which the Go and JS implementations both pass.

## API

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/accounts` | Sign up with a name and a device key; returns a session token |
| `POST /v1/devices` | Add another device key + attestation |
| `GET /v1/status` | Whether this server keeps data across restarts |
| `POST /v1/tap/nonce` | 20 s single-use nonce |
| `POST /v1/radar`, `DELETE /v1/radar` | Be on the radar (send your geohash-8, get who's nearby and new matches) / leave it |
| `POST /v1/radar/tap`, `DELETE /v1/radar/tap/{id}` | Tap someone on the radar (connects when they tap back) / withdraw or turn down |
| `POST /v1/tap/relay`, `GET /v1/tap/relay` | QR relay for claimed taps (kept for clients without a radio) |
| `POST /v1/tap/claim` | Signed claim; waits for the partner, returns `matched` + receipt or `expired` |
| `GET /v1/receipt-key` | Public key that signs receipts |
| `GET /v1/people` | Connections grouped by event or month met |
| `PUT /v1/people/{id}/note`, `PUT /v1/people/{id}/place` | Private note, hide where you met |
| `DELETE /v1/people/{id}` | Silent removal |
| `POST /v1/blocks`, `POST /v1/reports` | Safety; 3 distinct reporters freeze tapping |
| `GET /v1/events`, `PUT /v1/events/{id}` | Events (5 taps nearby within an hour), name once |
| `GET /v1/events/{id}/recap`, `…/recap.svg` | Recap headline and 1080×1920 story card |
| `GET /v1/props/round` | This week's 12 polls (unlocks at 5 connections) |
| `POST /v1/props/vote` | Pick one of a poll's options, or skip |
| `GET /v1/props/inbox` | What you were picked for: prompt, date, event hint; never the voter |
| `GET /v1/props/card`, `…/card.svg` | Weekly card ("N people I've actually met picked me") at story size |
| `GET /props` | Where a shared card's link lands: "You can't send Props online. Meet them." |
| `GET /v1/game` | This week's Outbreak: your side, bites, cures, progress to immunity, what your last tap did, your people's sides |
| `PUT /v1/game` | `{"playing": false}` sits out; `true` rejoins |
| `GET /v1/me`, `GET /v1/me/export`, `DELETE /v1/me` | Profile, data export, deletion |
| `GET /v1/admin/stats` | Pilot metrics (bearer `TAP_ADMIN_TOKEN`; 404 without it) |

## Props

tbh-style compliment polls where only people you have tapped can pick you ([design section](https://claude.ai/artifact/PUtRvRD1RmEU9RvBGcD7LF)). The safety rules are enforced in [`props.go`](backend/internal/server/props.go) and pinned by tests:

- prompts come only from a curated, positive-only list; there is no free text anywhere;
- every pick is a real vote; nothing is generated (the FTC's 2024 NGL case was about fake ones);
- only active connections appear as options or count on a card, so a removal or block drops someone out in both directions at once, and deleting an account takes its votes with it;
- Props unlocks at 5 connections, picks show a date (never a time), and an event hint ("someone from DevFest") appears only when that event holds 5+ of your connections;
- no response carries the voter — a test checks the inbox, card and card image for the voter's id and name.

## Outbreak

A weekly game of zombie tag played through taps ([`game.go`](backend/internal/server/game.go)). There's no separate game action: the tap that connects two people is also the move.

- **Zombies** tap a human to turn them.
- **Humans** tap 3 different humans to go immune.
- **Immune** tap a zombie to cure them, and the cured are immune too.

Each Monday (UTC) everyone is human again. The first tap of the week in each ~5 km cell (geohash 5) starts the outbreak there. One of the two people becomes patient zero, chosen by a hash of the week and their ids so neither phone can steer it, and bites the other on the spot. A zombie who travels to a cell with no outbreak brings it with them, and no new patient zero is picked.

Every side wants to tap someone: zombies need humans, humans need humans, and the immune need zombies. So the game drives the north-star metric instead of teaching people to avoid each other. Bites chain, and cures chain too, because everyone a cure reaches can cure the next zombie. Zombies surge early in the week, immunity catches up late, and immune is final until Monday.

Product and safety rules:
- Moves are played by the event worker, in commit order, so the claim path stays conflict-free under a venue burst. The phone shows what the tap did a moment after the match.
- Only people you've met can see your side: in your People list and as counts under Play.
- Anyone can sit out (You → Outbreak). Someone who sits out is never bitten, cured or counted, their taps do nothing to anyone, and their taps never start an outbreak.
- Deleting an account removes its game rows and clears its id from anyone it bit. Data export includes every week played.

## Real vs. stubbed

| Piece | In this POC | For the pilot |
| --- | --- | --- |
| Claim matching, receipts, replay/relay/clock/location checks, rate limits | Real | Same code |
| Device keys and signatures | Real (P-256, raw r‖s) | Secure Enclave / StrongBox keys |
| Attestation | `dev:` tokens accepted | App Attest, Key Attestation + Play Integrity |
| Storage | Postgres (SERIALIZABLE + retry) or in-memory, behind `store.Tx` | Cloud SQL Postgres, Spanner adapter later |
| Accounts | A name + the device key; no phone or email | Same |
| Receipt key | Created once in the database, or `TAP_RECEIPT_KEY` | Cloud KMS |
| Event queue | In-process worker, drained on SIGTERM | Pub/Sub with at-least-once delivery |
| Metrics | Computed from Postgres rows on request (pilot scale) | BigQuery + Looker Studio |
| Instances | Any number: relays, claims and secrets live in the database; a tap is played before its claim returns | Same |
| Sign-up abuse | Per-device rate limits on taps | Per-IP limits at the gateway, real attestation |
| Finding people | Radar by location in the web app; radios simulated in the demo and `sim` package | Bluetooth LE radar in the native apps | BLE + ultrasonic, UWB in the native apps |
| Outbreak | Real: weekly rounds, per-cell patient zero, bites/immunity/cures, sit-out, played by the event worker | Push notification when you're bitten or cured |
| Props (tbh-style polls) | Real: curated prompts, real votes only, unlock at 5, removal/block/deletion honoured | Instagram Sharing to Stories + Snapchat Creative Kit in the apps |

## Layout

```
protocol/   claim + receipt encoding, signatures, session keys, geohash, vectors
backend/    app (shared startup), cmd/tapd (API + web), cmd/tapsim (scenarios), internal/server, internal/store (memory, postgres, migrations)
sim/        virtual phones used by tests, tapsim and CI
cmd/server/ the Vercel entry point
web/        app (index.html, app.js), demo (demo.html, demo.js), shared phone UI (phone.js), protocol.js (checked against the Go vectors)
```

## Tests

```bash
gofmt -l . && go vet ./... && go test -race ./...   # unit, server, e2e scenarios (in-memory)
TAP_TEST_PG='postgres://postgres:postgres@localhost:5432/tap_test?sslmode=disable' \
  go test -race ./...                               # the same suites on Postgres, a fresh schema per test
node web/protocol.test.mjs                          # JS protocol vs Go vectors
TAP_UPDATE_VECTORS=1 go test ./protocol             # regenerate vectors (changes the signature only)
```
