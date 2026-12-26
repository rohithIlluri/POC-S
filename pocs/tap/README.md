# Tap

See who's around you right now and send a connect request. If they accept,
you're connected and can chat by text or voice. No account, an optional photo
that only your connections see, and **nothing is stored on our end**.

Live: https://poc-s-dusky.vercel.app

## How it works for people

1. **Open Tap.** Type your first name, confirm you're 18 or older. That's it.
2. **Turn on the radar.** People within about 100 m who have Tap open appear
   in a clearing around you: closer in for "Right here", further out for
   "Nearby". Each is a **scout**, a small character drawn from their phone's
   random ID, so it says nothing about them. In a crowd you see the nearest
   30, and a count of the rest. They see your first name and scout. Nothing
   else, never your photo. If nobody is in
   range, it says how many people have Tap open within 2 km (only a number)
   and offers a link to invite people nearby.
3. **Connect.** Tap someone for their card, then Connect (or use the list). You
   can also report them from there. They can
   accept or decline. Nobody can message you until you accept.
4. **Chat.** Once accepted you're connected: they're in your People, and you
   can send text or voice messages (up to 30 seconds). A full-screen moment
   shows what connecting did in this week's **Outbreak**.
5. **Photo (optional).** Add one on the You screen. It's cut to a small
   square on your phone (which also removes where and when it was taken) and
   sent, sealed, only to people you're connected with.

Add it to your home screen and it opens full screen like an app. While Tap is
open in the background, it can notify you of new requests and messages.

Outbreak is the game in the background. Every phone is human (coral),
zombie (acid lime) or immune (cyan), and your side colours the whole app.
- A zombie who connects with a human bites them.
- A human with three allies becomes immune.
- Someone immune who connects with a zombie cures them.

It starts over every Monday, and one phone in ten starts the week as a
zombie.

**Secret roles** make it a game of who you can trust. They are handed out by a
hash of the week and the phone, so nobody picks and nobody can tell:
- A **Sleeper** (about 7% of phones) is a zombie that looks human to everyone.
  It bites in secret. Only the person it bites finds out, and only an immune
  person or a Medic can cure and expose it.
- A **Medic** (about 7%) has one dose: the first zombie or Sleeper they connect
  with is cured and the Medic is safe from that bite. Then they are an ordinary
  human.

**The Arena** is a game you play with your thumbs, alone or against each other.
You hold a lamp for 45 seconds while zombies walk in: tap them before they reach
you, let people through, tap flares to clear the ground.
- **Practice** any time, so there is something to do when nobody is around.
- **Duel** anyone you're connected with. You both play the same round, whenever
  each of you likes. The winner's side counts in Outbreak: a zombie who wins
  bites, someone immune who wins cures. So the weekly game goes on after you've
  connected.

A phone sends its taps, not its score, and the other phone replays them
(`arena-sim.js` gives the same result everywhere). A made-up score is refused. A
bot playing well, or someone who practised a round before sending it, is not.

**Progression** is what makes you come back, and it survives the weekly reset:
- XP and a **rank**: Rookie, Drifter, Scout, Ranger, Hunter, Legend.
- A **hat** for your scout with each rank. People you're connected with see it.
- A **daily dare** (some can be done alone in the Arena) and a **streak** of days
  you finished it.
- **Badges**, with the locked ones showing only a hint.

All of it is worked out on the phone, from the same rules on both sides.
Nothing about it reaches the server (the end-to-end suite checks).

## Nothing stored

Everything lives on the phone, in the browser's IndexedDB:
- the keys
- the name
- chats and People
- blocks
- the Outbreak side, secret role, rank, streak and badges
- voice clips and photos

The server is a switchboard and only ever holds short-lived rows:

| What | Held for | Why |
|---|---|---|
| Radar presence: device key, first name, geohash-8 cell, network fingerprint | 30 s after the last ping, or until the radar is turned off | so people nearby can see you |
| Sealed messages (text, voice, photos) | until delivered, then emptied; deleted after 10 min | so a message can wait for the other phone's next poll |
| Reports: reporter and reported device, reporter's network fingerprint | 24 h | 3 reports hide a phone for a day, at most 2 of them from one network |
| Limits: a counter per phone and network, under a fingerprint | an hour at most | to stop floods, spam and false reports |

Rows stop being visible the moment they expire. They are physically erased
by the next request to any server instance (each sweeps at most every 15 s),
so if nobody is using Tap an expired row waits until the next visit.

There are no accounts, sessions, profiles, chat logs, connections or game
state on the server. In Postgres, that's four tables (`presence`, `mail`,
`reports`, `rates`), and old rows are deleted as requests come in.

- **Identity.** The phone makes an ECDSA P-256 signing key and an ECDH P-256
  box key, both non-extractable. The device id is the first 22 characters of
  base64url(SHA-256(signing public key)). Every request carries `X-Tap-Key`,
  `X-Tap-Time` and `X-Tap-Sig`. The signature covers
  `METHOD\nPATH\nTIME\nbase64url(sha256(body))`, and allowed clock skew is
  60 s.
- **End to end.** Messages are sealed with ECDH, then HKDF-SHA256
  (`tap-box-v1`), then AES-256-GCM. Sender and recipient are bound in as
  additional data. The box key is signed by the signing key (`bind`), and
  both the server and the receiving phone check that. The server can't read
  messages, or redirect them to someone else.
- **Location.** Only a geohash-8 cell (about 38 × 19 m) leaves the phone,
  never coordinates. Others see only "here" (≤ 40 m) or "nearby" (≤ 100 m).
- **Your data.** *You → Download my data* exports everything as JSON.
  *Delete everything* wipes the phone.
- **One tab at a time.** Mail is handed out once, so a second tab would
  split your messages with the first. The second tab asks before taking over.
- **Hardening.** Strict Content-Security-Policy (no outside scripts or
  fonts), `no-referrer`, no cookies, and every API answer is `no-store`.
- **Never lose a message.** A phone saves what it received before telling
  the sender "got it"; the sender resends until then.

The trade-offs of keeping nothing:
- Clearing the browser's site data loses your People and chats for good.
- Both phones need to be online within 10 minutes of each other for a
  message to arrive.
- Blocks are per phone.
- Someone determined can come back with a new key.
- The game is honour-system: each phone computes its own side.

## API

Every `/v1` request is signed as described above, and responses are
`Cache-Control: no-store`. Errors are `{ "code", "error" }`.

| Request | Body | Answer |
|---|---|---|
| `POST /v1/radar` | `{ name, geohash, box_key, bind }` | `{ people: [{ device, name, sign_key, box_key, bind, near }], more }`: the nearest 30, closest first; `more` counts the rest; `around` is how many others have Tap open within 2 km (a number only, rounded down to tens above 10) |
| `DELETE /v1/radar` | | turns your radar off now |
| `POST /v1/send` | `{ to, payload }` (≤ 96 KB, sealed; room for a 30-second voice clip) | `{}`; 60 a minute, and see [Limits](#limits) |
| `POST /v1/inbox` | | `{ mail: [{ from, from_key, payload, at }] }`, each delivered once |
| `POST /v1/report` | `{ about }` | `{}` |
| `GET /healthz` | | `{ "status": "ok", "store": "postgres" }` (or `"memory"`) |

Phones sleep and mail lasts 10 minutes, so anything that matters is
resent with backoff (12 s, doubling up to 5 min, for a day) until the other
phone acks it. Repeats are ignored by message id. Under your last message
you see Sending…, Sent, or Delivered.

Inside a sealed payload, phones exchange these messages:
- `hi`: a connect request, carrying your side and role
- `accept` (also carrying side and role) and `decline`
- `leave`: takes a request back
- `msg`, `voice`, `photo`: only between connected people; anything else
  is not acked, so the sender never sees a false "Delivered"
- `ack`

## Run it

```sh
cd pocs/tap
go run ./backend/cmd/tapd                       # in-memory, http://localhost:8080
DATABASE_URL=postgres://… go run ./backend/cmd/tapd
```

The radar needs location, which browsers only allow on `https` or
`localhost`.

**Vercel.** The project root is `pocs/tap` with the Go preset; it runs
`cmd/server`. Connect a Neon database so every instance shares the same
short-lived rows: Neon sets `DATABASE_URL`, and migrations run on start.
Without a database each instance has its own memory, and two phones can land
on different instances and miss each other.

**`TAP_BLOCKED`** (optional) is a comma-separated list of full phone IDs removed
from Tap. See [TRUST_AND_SAFETY.md](TRUST_AND_SAFETY.md).

## Layout

```
backend/app              start-up: picks the store, serves, shuts down
backend/cmd/tapd         the server binary
backend/internal/relay   the switchboard: signed requests, radar, mail, reports
backend/internal/store   memory and Postgres stores (presence, mail, reports)
cmd/server               Vercel entry point
geo                      geohash and distance
web                      the app: app.js (screens), crypto.js, geo.js, game.js and career.js (Outbreak rules)
                         arena-sim.js (the Arena's rules), arena.js (its screen), world.js (the radar scene),
                         critter.js (scouts, drawn in code), fx.js (sounds, made in code), lilita.woff2 (OFL font)
```

## Tests

One command runs them all:

```sh
./test.sh          # fast, about 20 s: gofmt, vet, Go tests (race detector), phone-side tests
./test.sh pg       # + the Go tests on Postgres        (set TAP_TEST_PG)
./test.sh all      # + the browser suite, about 5 min  (also set TAP_E2E_PG)
```

| Layer | What it proves | Where |
| --- | --- | --- |
| Store contract | memory and Postgres behave the same; mail is emptied on delivery; concurrent senders and pollers deliver every envelope exactly once; eight instances can migrate at once | `backend/internal/store` |
| Switchboard | signed requests, radar, mail, rate limits, reports, security headers, ETags, a retried transaction never repeats mail | `backend/internal/relay` |
| Phone | keys, sealing, signing, geohash, and Outbreak rules, including properties that must hold across thousands of random connections | `web/tap.test.mjs` |
| End to end | everything above in real browsers against two servers and one Postgres, with a look inside the database after every step | `e2e/` |

CI runs all four on every change to Tap (`.github/workflows/ci-tap.yml`).
See `e2e/README.md` for the browser suite.

## Limits

Keys are free, so limits per phone alone stop nobody. Tap also limits each
network: an IPv4 address, or an IPv6 /64. A party or campus shares one address,
so these are generous (`DefaultLimits` in `backend/internal/relay/limits.go`):

| | One phone | One network |
|---|---|---|
| Appearing on the radar, or jumping further than a fast train could go | 30 per 10 min | 1000 per 10 min |
| Phones on the radar at once | | 250 |
| Places on a crowded radar (over 30) before others are served | | 10 |
| Messages | 60 a minute | 3000 a minute |
| Voice and photos | 3 MB a minute | 60 MB a minute |
| Reports | 20 an hour | 200 an hour; 2 count against any one phone |

The server keeps a fingerprint of the address (HMAC-SHA-256), never the address.
The key comes from `DATABASE_URL`, so it isn't in the database. On Vercel the
address comes from a header Vercel overwrites. Behind another proxy that sets
`X-Forwarded-For`, start `tapd` with `TAP_TRUST_PROXY=1`. If the address can't be
read, network limits are skipped rather than treating everyone as one network.

They slow abuse down; they don't end it. Someone with many addresses gets that
many times more, and moving a fake location in small steps looks like walking.

## Safety and legal

The app serves [Safety](web/safety.html), [Community rules](web/rules.html),
[Terms](web/terms.html) and [Privacy](web/privacy.html) pages. Signing up
means agreeing to the Terms and rules. [TRUST_AND_SAFETY.md](TRUST_AND_SAFETY.md)
is the operator's playbook for reports, child safety and legal requests.

## Audit

See [AUDIT.md](AUDIT.md) for the latest end-to-end and product-fit audit:
what was fixed, open risks before a public launch, and the roadmap.
