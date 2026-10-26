# vitals: architecture, design and build plan

Status: draft 1, 2026-10-22. Facts below were measured on the real strap and database unless marked
*(estimate)* or *(to decide)*. The metric methods themselves are specified in
[metrics-research.md](metrics-research.md) (written alongside this plan; this document only references it).

## 1. What we have, measured

**Data (real strap, 24/7 wear).** Two captures reviewed this morning:

| Capture | Records | Result |
|---|---|---|
| Night (21:32 to 07:44) | 38,264 heart + 1,240 sensor | 0 gaps, 100% coverage with the Mac asleep |
| Day (08:42 to 10:30) | 6,775 heart + 240 sensor | contiguous record numbers, 0 artifacts, HR 58 to 136 bpm, activity visible at about 09:30 and 10:30 |

Signals decoded and confirmed: HR, RR (consecutive beats; **89% coverage asleep but only 0 to 15% awake**: the 10:30 capture,
measured per 10-minute window, has 316 RR beats of about 9,760 expected, so the strap sends RR essentially only when you are very still), 3-axis gravity,
movement scalar, the strap's own wake/still/sleep/up state, on-wrist flag, battery, 25 Hz optical bursts (3% of
the time). Likely but unconfirmed: activity counter (bytes 88-89, monotonic, r = 0.87 with movement; +4,461 in 108 minutes
of morning activity) and skin temperature: **u16 at byte 72** (27.2 to 35.8, 87 distinct values in 0.1 degree steps,
so likely the MAX30208 skin sensor); u16 at byte 15 moves only in whole-degree steps (coarse TMP103), so use 72, not 15. Not available: SpO2, gyroscope, EEG, stages (the
strap never sends them).

**Codebase.** 15.2 k lines of Go (about half tests) plus a 1.3 k line vanilla JS dashboard.
`go test -race ./...` passes in 28 s, `go vet` is clean, staticcheck is clean after two test nits fixed today, no
TODO markers. Two products are fused in one binary: the original manual log and WHOOP-API client (`store`, `entry`,
`metrics`, `insights`, `stats`, `whoop`, `config`) and the new strap stack (`whoopble`, `strapdb`, `ingest`,
`science`). `internal/web` and `view.go` mix both.

**Performance today** (17.6 MB in use, about 15 h of recording): `/api/day` 1 ms, `/api/status` 21 ms,
`/api/battery` 56 ms, `/api/sleep` 116 ms (re-decodes the night's raw records on every call), server 86 MB RSS.
The page polls four endpoints every 5 s and five more every 30 s.

**Storage growth.** records 73%, hr samples 20%, raw console/events 8%. bbolt left append-only pages 50% full,
so the file was 2x the data. Fixed today (section 6, item 1): about 14 MB/day in use, 5 GB/year, before
compression. After compaction the real file drops from 33.6 MB to 16.8 MB (verified on a copy: identical API output).

## 2. Principles

1. **Raw is truth, everything else is rebuildable.** Verbatim strap bytes are stored first and never edited. A
   decoder fix or a better algorithm means `vitals rebuild`, not data loss (we already did this once with `strap repair`).
2. **Every number says how it was made.** Each metric carries `provenance` (measured, estimated, unavailable),
   `confidence`, `as_of`, its inputs and its baseline. The UI never shows a bare number we cannot defend.
3. **Personal baselines, not population averages**, with explicit "calibrating" states and the minimum data each
   metric needs.
4. **Published methods only** (ground rule). Where none exists or it cannot be reproduced, we ship the honest
   subset (as with sleep stages) and say so.
5. **Local-first, cloud-synced.** The Mac or phone relay owns the strap; the laptop being off must not lose data.
6. **Boring, fast, observable.** Single writer, idempotent pipelines, budgets enforced in tests.

## 3. Target architecture

```
 strap --BLE--> relay (browser tab now; Android/Pi later)
                    |  frames
                    v
   L0 raw  ----> L1 signals ----> L2 features ----> L3 metrics ----> L4 insights
   verbatim      decoded, typed    30 s epochs,      per night/day,     alerts, journal
   append-only   1 row / record    1 min rollups     with provenance    correlations
                    |                                   |
                    +-------------- sync outbox --------+--> Neon (L2/L3 + recent L1) + Blob (L0 chunks)
                                                        \--> local API/SSE --> UI (local + cloud)
```

**L0 raw.** `records`, `raw` (console, events), kept verbatim with record number as key. Local bbolt, packed pages.
Daily zstd chunks after 7 days *(estimate: about 3 MB/day compressed)*, also pushed to cloud object storage.

**L1 signals** *(new)*. One typed row per record with every decoded channel: time in ms **with the sub-second
field**, HR, RR list, gravity x/y/z, movement, activity counter, temperature raw, strap state, wear flag. Today only
HR and RR are stored, so sleep re-decodes raw records on every call, and keying by whole second overwrites the
second record of a same-second pair (3.9% of RR lost, measured by the decoding agent). Each row carries a
`decoder_version`; a bump triggers a rebuild from L0.

**L2 features** *(new, cached)*. 30 s epochs (movement counts, HR, RMSSD, breathing, stage evidence) and 1 min
rollups. Keyed by day with `algo_version`; invalidated by new data, rebuilt on version change. This replaces the
per-request recomputation and the full scan in `/api/battery` (move the battery series to its own bucket).

**L3 metrics** *(extend)*. One function per metric returning
`{value, unit, provenance, confidence, as_of, baseline{mean,sd,n}, range, inputs[], note}`. Daily and nightly
summaries are persisted; trends read the summaries, never raw.

**L4 insights** *(extend)*. Alerts (low battery, RTC_LOST, clock unset, no sync for N hours, illness
early-warning) and the journal correlations that already exist in `insights`.

**Pipeline rules.** (a) one transaction stores L0 + L1, then the strap is acked; (b) features and metrics are
computed incrementally for the affected epochs and days; (c) every stage is idempotent and versioned;
(d) `vitals rebuild --from L0 [--since DATE]` regenerates L1 to L3.

**Storage choice.** Keep bbolt locally (embedded, single-writer, fast for time ranges, now packed). Revisit SQLite
only if ad-hoc querying becomes the bottleneck. Cloud: Neon Postgres holds L3 forever, 1-minute rollups for 1 year
(about 525 k rows), 1-second signals for 30 days only; L0 goes to object storage. *(Reason: 1 Hz rows are 31 M/year,
far over Neon's free tier; the first design in `vitals-cloud` stores raw hex per record and will not last months.)*

**Sync and relay.** Outbox pattern: local cursor = last uploaded record number, at-least-once, idempotent upserts,
resumable, token in a header (the browser-friendly `?key=` GET stays for status only). Relay options are unchanged
(Mac with Chrome tab + Go uploader + launchd, Android phone, Pi); pairing once and reconnecting via `getDevices()`;
set the clock on every connect; flag `RTC_LOST` (event 13). *(to decide: which device)*

**API v1.** Versioned and typed (one Go struct source, generated TS types); `GET /api/v1/today` returns everything
the home screen needs in one call (replaces five polls); `GET /api/v1/live` is Server-Sent Events for HR, battery and
sync state; ETag on read endpoints; windowed series are downsampled server-side (LTTB) so a day is under 2 k points.
The metric envelope above is the only shape for numbers. Cloud route handlers implement the same contract so one
UI serves both.

**Frontend.** *(to decide, recommended)* a small typed SPA (Preact or Svelte + Vite + TypeScript, uPlot for charts)
built to static files, embedded in the Go binary for local use and deployed on Vercel for the cloud, both talking
`/api/v1`. Budget: under 80 kB gzip, first paint under 1 s, 86 k points rendered via downsampling. Interim: split the
current `app.js` into ES modules without a build step so Phase 1 is not blocked.

## 4. App design

**Design principles.** One screen answers one question. Numbers first, explanation one tap away. Uncertainty is
visible (faded fill and an "Estimate" chip for low confidence, hatched for unavailable). Colour never carries
meaning alone (shape and label too). Works on a phone first, because the cloud view will be opened there.
Light and dark, one accent, semantic green/amber/red only for recovery and alerts.

**Screens**

1. **Today** (home): rings for Recovery, Strain and Sleep; live HR; "target strain today" from recovery; a day
   timeline (HR line with sleep, workouts and stress bands); strip of resting HR, HRV, respiratory rate, skin-temp
   deviation (when confirmed); device chip (battery, last sync, clock).
2. **Sleep**: hypnogram with per-epoch confidence, time asleep vs need, efficiency, latency, waking, consistency
   (regularity index), debt, overnight HR and HRV curves, HR dip; compare any two nights. States plainly that stages are
   an unvalidated estimate until a reference night exists.
3. **Recovery**: the score with each contributor shown as a delta against its own baseline (HRV, resting HR,
   respiratory rate, temperature, sleep, prior strain) and a one-line reason.
4. **Strain and activity**: day strain over time, zones, auto-detected workouts (duration, load, HR recovery,
   drift), 7 and 28 day load, steps only once the counter is confirmed.
5. **Stress and autonomic**: daytime curve gated by motion, quiet-window HRV, the long-term pattern.
6. **Trends and health**: 7/30/90 day lines with baseline bands, early-warning panel (resting HR up, HRV down,
   breathing up, temperature up), fitness (VO2max estimate with a range; fitness age only with a cited reference table).
7. **Journal**: tags (caffeine, alcohol, late meal, illness, stress) feeding correlation insights. This is the old
   manual log, kept and promoted; the WHOOP-API OAuth sync is the part to retire (it needs a membership and a developer app).
8. **Device and data**: battery trend and time left, sync history, strap clock state, coverage heatmap (which hours are
   recorded), decoder unknown-field counters, storage, export, raw-capture download.
9. **Methods**: one page per metric: definition, inputs, formula, citation, validity, limitations. This is what
   separates the app from a black box.

**Interaction notes.** Tap any number for its inputs and baseline. A "calibrating" ring shows progress
(night 3 of 7). Empty states say what unlocks the metric. No push noise: three alert classes only (battery, data loss
risk, health deviation).

## 5. Metric catalog (status now; full specification in metrics-research.md)

| Metric | Inputs | Status |
|---|---|---|
| Day strain (Edwards TRIMP to 0-21), zones | HR, max HR | Ready; replace the age formula with a learned max HR when data allows |
| Resting HR, nocturnal HR dip | HR asleep | Ready |
| HRV (RMSSD, ln RMSSD) overnight | RR | Ready; 89% coverage asleep |
| Respiratory rate | RR | Ready, provisional |
| Sleep duration, efficiency, WASO, onset | gravity, HR, strap state | Ready (motion estimate vs strap label, disagree by 1.2 h) |
| Sleep stages | HR, RR, motion | Estimate only; two physiology checks fail; needs a reference night |
| Readiness (recovery) | HRV, RHR, resp, sleep, prior strain | Shows its parts, no number before 7 nights; provisional at 7, full at 28 (1 so far) |
| Workout detection, HR recovery, drift | HR, motion | Buildable now |
| Sleep consistency, debt, need | sleep times | Needs about 7 nights |
| Stress / daytime HRV | HR, RR, motion | **Mostly blocked**: awake RR coverage is 0 to 15% (measured), so only still windows give HRV; the 25 Hz bursts (40 s every 20 min) give short snapshots; continuous needs optical raw mode (permission) |
| Skin temperature deviation | bytes 72-73 | Blocked until confirmed (strap-off test) |
| Steps, active minutes | bytes 88-89 | Blocked until confirmed (counted walk) |
| VO2max (Uth), fitness age | HR, age | VO2max as a range (±4.7 ml/kg/min) using the full-night mean HR, not the lowest; fitness age from HUNT reference data (Loe 2013), wide range |
| Calories | HR, age, weight | Estimate only; needs weight; clear warning |
| Resting-HR alert | RHR | 4 bpm or more above your own median for 2 nights (Alavi 2022); many false alarms, so worded as a prompt |
| Illness early warning (multi-signal) | RHR, HRV, resp, temp | Needs baselines; temperature optional |
| Slow-wave-sleep HRV, late alcohol/exercise flag | RR asleep | Ready after the nightly layer (Herzig 2017) |
| Sleep regularity (SRI) | sleep times | After 6 days of wear (Phillips 2017, Windred 2024) |
| Acute:chronic load | strain | Shown as two descriptive trends, never as an injury predictor (Impellizzeri 2020) |
| SpO2 | optical channels | Blocked: one optical channel enabled, no ratio possible |

## 6. Codebase hardening: Phase 0 (do before building metrics)

Done today (all tests pass; each has a test that fails without the fix). Independent recomputation of the headline
metrics is recorded in [metric-definitions.md](metric-definitions.md): resting HR and HRV reproduce exactly, strain to 2%,
respiratory rate and sleep stages are still unverified.

1. **Append-only buckets now fill their pages.** bbolt's `FillPercent` is per transaction, not stored in the file,
   so the old `FillPercent = 1.0` at bucket creation never applied. A `packed()` helper sets it on every write path.
   Pages 50% to above 85% full.
2. **`vitals strap compact`.** Rewrites the file with full pages, checks every bucket's key count, keeps the
   original as `strap.db.before-compact-<time>`, refuses while the server holds the file. Real file: 33.6 to 16.8 MB.
   *Not yet run on the real database; stop the server first.*
3. Staticcheck nits fixed; race detector run across all packages (clean).
4. **HRV method corrected** (it differenced across removed artifacts and read about 7% high); the night is now the detected sleep period with HRV over the 4 hours after sleep onset + 30 min; cached day summaries carry an algorithm version so a method change forces a recompute.

To do, in order:

| # | Task | Why | Size |
|---|---|---|---|
| 3 | Run compact on the real DB | halves the file | minutes |
| 4 | L1 signals bucket with sub-second keys, `decoder_version`, `vitals rebuild` | stop re-decoding, recover 3.9% of RR, enable fast features | 2 days |
| 4b | Time index over raw records (time to record number): `ingest.Sleep` and the battery read scan every record on each call, linear in database size (116 ms today, tens of seconds at a year of data) | would make the Today view unusable as data grows | 1 day |
| 5 | Cache L2/L3 by day with versions; dedicated battery bucket | `/api/sleep` 116 ms and `/api/battery` 56 ms grow with data | 1 day |
| 6 | Split legacy from strap code: `internal/journal` (log, insights, stats) and retire the WHOOP-API OAuth client; routers per domain; slim `view.go` | two products in one binary slow every change | 1 to 2 days |
| 7 | API v1: typed metric envelope, `/today`, SSE `/live`, ETag, downsampled series | one round trip, no 5 s polling | 2 days |
| 8 | Frontend: ES modules now, SPA later; shared formatters; JS unit tests (node:test) | 1.3 k line IIFE | 1 to 3 days |
| 9 | Test hardening: golden fixture from 30 minutes of real records (serial stripped), Go fuzz on the frame parser and decoders, idempotency property tests, budgets (ingest rate, API p95) as benchmarks | locks the decoders we worked hard to get right | 1 day |
| 10 | Diagnostics endpoint and data-quality score (gaps, clock state, unknown-byte counters, last sync age) | we found the clock and the sensor-record bug by hand | 1 day |
| 11 | CI (GitHub Actions): gofmt, vet, staticcheck, `-race`, build, JS tests, secret scan, size budget | repo is public | half a day |
| 11b | Align constants with sources: Banister women's constant is 1.67 in code, 1.62 in Teixeira 2021 (no effect on your numbers); drop any sleep-latency band until the sources agree (15, 30 or 45 min) | small correctness items from the research | hours |
| 12 | Cloud v2: outbox uploader, schema with signals and 1-minute rollups, header auth, versioned migrations, rate limit | current schema will not hold months of data | 2 to 3 days |

**Performance budgets (enforced in tests):** Today endpoint p95 under 50 ms at one year of data; ingest at least
5,000 records/s; one day of series under 2 k points on the wire; hot file growth under 16 MB/day (measured 14.5 MB/day
in use) and under 4 MB/day once old days are compressed into cold chunks *(estimate)*; server RSS under 150 MB.

**Privacy and security.** Loopback plus CSRF stays. The repo is public: the real date of birth was removed from tests
before the push; add a pre-commit scan for health data, serials and tokens. Captures and `~/.vitals` never leave
the machine. Cloud UI needs Vercel authentication before any health data is shown there.

## 7. Roadmap

| Phase | Outcome | Exit test |
|---|---|---|
| 0 Hardening | tasks 3 to 11 above | all budgets green in CI; `rebuild` reproduces today's numbers exactly |
| 1 Metrics v1 | in the research order: (1) data-quality layer (RR runs, coverage, still windows, wear time); (2) nightly resting HR, ln RMSSD and respiratory rate over the 4 h starting 30 min after sleep onset (Nuuttila 2024), feeding personal baselines; (3) sleep duration, efficiency, WASO, timing, 7 to 9 h need and a running balance; (4) workouts: learned max HR, detection, zones, Edwards/Banister load, 1-minute HR recovery, HR drift; (5) readiness (parts only until 7 nights); then the alert, SWS HRV, SRI and VO2max range | each metric reproduced on the two real captures; limits documented; every RR metric has a minimum-coverage rule and a fixed "not enough beat data" message |
| 2 UI v2 | Today, Sleep, Recovery, Strain, Device, Methods screens | usable on a phone; every number opens its inputs |
| 3 Relay and cloud | data arrives with the laptop off; cloud UI mirrors local | a full night uploaded unattended, verified against the local DB |
| 4 Advanced | stress, illness early warning, circadian, fitness, journal correlations | each validated against its paper's behaviour on 14+ days of data |
| 5 Validation | one reference night (home EEG headband) and two experiments (counted steps, strap-off temperature) | stage agreement measured and published in the app; or stages stay labelled unvalidated |

## 8. Decisions needed from you

1. **UI stack:** typed SPA (recommended) vs keep vanilla and modularise.
2. **WHOOP-API sync:** retire it (recommended: needs a membership and a developer app, against the project goal) or keep.
3. **Journal:** promote to a first-class screen (recommended).
4. **Relay device:** Mac, Android phone or Pi.
5. **Compact the real database now** (stop the server for about 10 seconds).
6. **Reference night:** are you willing to wear an EEG headband for one night, or accept stages as an unvalidated estimate?
7. **Experiments:** a counted-steps walk and a 10-minute strap-off test (both safe; neither sends anything to the strap).
8. **Optical raw mode (needs your permission, costs battery):** the only way to get continuous beat-to-beat data
   while awake, which daytime HRV, real stress and cleaner workout analysis all depend on. Worth a supervised
   trial after Phase 0; until then those metrics are shown as limited to still periods.
