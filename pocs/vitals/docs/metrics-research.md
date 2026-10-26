# vitals metrics research: a buildable specification

Status: research specification, 2026-10-22. Nothing here has been validated on this
strap against a reference device. It extends `metrics-plan.md` (which it supersedes
where they differ), `sleep-staging-research.md` (sleep staging, not repeated here) and
`backend.md` (storage, APIs). Code that exists today lives in `internal/science`,
`internal/hrv`, `internal/ingest`.

**Ground rules followed.** Every method is from published research, or is labelled as
adapted or ours. No WHOOP algorithm, score, scale or threshold is used or approximated;
vitals' numbers will not match WHOOP's and should not be presented as if they would.
Every citation in section D was opened in this session, at least to the abstract; the
depth is stated there (abstract / full text / quoted by a second paper). Nothing in this
work sent anything to the strap.

User profile used for worked examples: male, 27 y, wears the strap 24/7, one real night
plus one morning of data so far.

## 0. How to read this document

### 0.1 Labels

| Label | Meaning |
|---|---|
| **PUBLISHED** | formula and constants taken from the cited paper (or quoted identically by two independent peer-reviewed papers, stated as such) |
| **ADAPTED** | a published method changed to fit our signals (the change is stated) |
| **OURS** | a vitals design choice; tune or replace when data allow |

| Status | Meaning |
|---|---|
| **READY** | computable now from signals we have, on day 1 (may still be shown without a baseline) |
| **NEEDS-MORE-DATA** | the method is computable, but only means something after N days/nights of personal baseline |
| **NEEDS-CONFIRMATION** | depends on a field whose meaning is a hypothesis (steps counter, temperature); a cheap experiment settles it (section C) |
| **BLOCKED** | a required signal is missing; says what would unblock it |

### 0.2 The signals, and the one fact that shapes everything

| Signal | Rate | Status |
|---|---|---|
| Heart rate (bpm) | ~1.04 Hz, 24/7 | CONFIRMED |
| RR intervals (ms), consecutive beats | per record, 0-4 values | CONFIRMED; **coverage depends on stillness** (below) |
| Gravity vector (g), movement scalar | ~1 Hz | CONFIRMED (movement unit unknown) |
| u16@88 cumulative motion counter | ~1 Hz | CONFIRMED monotonic; *steps* is a hypothesis |
| u16@72 and u16@15 | ~1 Hz | temperature hypothesis, strengthened in this session (0.6) |
| Strap state WAKE/STILL/SLEEP/UP | per record | CONFIRMED |
| On-wrist flag | realtime packet only | CONFIRMED "on" side only |
| 25 Hz optical pulse waveform | 40 s every ~20 min | CONFIRMED pulse signal, one channel |
| Battery % | ~10 min | CONFIRMED |
| SpO2, gyroscope, EEG, EDA, continuous raw PPG, posture | none | NOT AVAILABLE |

**RR coverage (corrected by the coordinator from the 2026-10-22 daytime capture):** RR
covers about **89 % of elapsed time asleep**, but only **about 3 % while awake and
moving** (316 beats for ~9,760 expected between 08:42 and 10:30; 0-15 % in every
10-minute window even with light movement and HR 74-87 bpm). The strap reports beat
timing essentially only when the wearer is very still. Consequences used throughout:

- Every HRV-based metric is a **night metric**, or a **still-window spot metric** by day.
- Workout HRV, post-exercise HRV, and continuous daytime stress from HRV are **BLOCKED**.
- Heart rate itself (not RR) is continuous, so HR-only metrics (load, zones, HR recovery,
  daytime resting HR, circadian HR rhythm) are unaffected.

### 0.3 Global data-quality rules (implement once, use everywhere)

All OURS unless stated; the numbers are starting points, not validated.

1. **Clean RR** (existing `hrv.Clean`): keep 300-2000 ms, drop a beat whose change from the
   previous accepted beat exceeds 20 %. Differences are taken only inside a *run* of
   consecutive beats; a run breaks when two records are more than 2.5 s apart or a record
   has no RR. A published upgrade with time-varying thresholds and beat classification
   (Lipponen & Tarvainen 2019: 96.97 % sensitivity / 99.94 % specificity for real ectopic
   beats; HRV error < 2 % after correction for missed/extra beats) is worth porting later.
2. **RR coverage** of a window = (sum of clean RR ms) / (window length ms). Store it next
   to every RR-derived number.
3. **Coverage gates** (apply to every RR-based metric):

   | Use | Minimum to compute | Show as "low confidence" | Below the gate, display |
   |---|---|---|---|
   | Nightly HRV window (Sleep4h, 0.4) | coverage >= 0.60 and >= 1,000 clean successive differences | 0.30-0.60 | "Not enough beat data tonight (coverage NN %)" and no value |
   | Daytime spot HRV (still window) | >= 3 min contiguous still, coverage >= 0.70, >= 120 differences | 1-3 min still ("ultra-short") | "Only measurable while you are still" |
   | Respiratory rate window | >= 2 min unbroken RR (existing rule) | - | no value for that window |
   | Nightly respiratory rate | >= 30 valid 2-min windows in the sleep period | 10-29 windows | "Not enough beat data" |
   | Any baseline | a night counts toward a baseline only if it passed the gate | - | baseline counts only passing nights |

4. **Still window** (OURS): movement scalar below the night's 25th-percentile-of-wake
   value (or strap state STILL/SLEEP) for every second of the window, and arm-angle change
   < 5 degrees per minute (the van Hees sustained-inactivity idea, already in `sleep.go`).
5. **Wear**: off-wrist samples never enter any metric (already in place). Count wear time
   per day; a day with < 20 h wear is flagged "partial" for day-level totals (OURS).
6. **HR artefact**: drop HR < 30 or > 230 (existing); additionally drop a 1-s HR that jumps
   by > 30 bpm from the 5-s median and returns within 5 s (OURS; wrist PPG is least
   accurate during walking and in people with darker skin or higher BMI, Shcherbina 2017).

### 0.4 Shared definitions

- **Sleep period**: the van Hees 2018 HDCZA window already in `sleep.go`, cross-checked
  with the strap's own SLEEP state (91 % agreement on the real night).
- **Sleep4h window** (PUBLISHED, Nuuttila et al. 2024): the 4 hours starting 30 min after
  sleep onset. In that study the within-person CV of nocturnal LnRMSSD was 4.6 % (Sleep4h)
  and 4.2 % (whole night), versus 8.2 % for a morning supine measurement and 16.1 %
  standing, i.e. nocturnal values are about twice as stable as morning spot checks.
  Use Sleep4h as the primary nightly HRV/HR window; also store SleepFull (whole sleep
  period). If a night is shorter than 4.5 h, use SleepFull and flag it.
- **First-3-hours window** (PUBLISHED, Pietilä et al. 2018): 3 h starting 30 min after
  bedtime; used there for alcohol effects. Store it for the late-stressor signature (14.4).
- **HRmax** (see 2.2): learned value when available, else age-predicted.
- **Resting HR, nightly** (ADAPTED): mean HR over Sleep4h. Also store the nadir (lowest
  rolling 5-min mean HR in the sleep period, OURS). Do not mix the two in one trend.

### 0.5 Baselines (one engine for all trend metrics)

ADAPTED from the HRV-guided-training literature (Kiviniemi 2007; Plews 2012/2013;
Vesterinen 2016; Javaloyes 2019; Buchheit 2014; the "± 0.5 x within-individual SD"
normal range is stated as the convention in Nuuttila 2024 citing those trials).

- For each nightly metric x (ln RMSSD, RHR, resp rate, temperature, sleep duration, ...):
  - `today` = tonight's value (if it passed its gate).
  - `roll7` = mean of the last 7 passing nights (needs >= 4 of 7).
  - `base` = mean and SD of the passing nights in the previous 28 days (excluding the
    last 7, so a developing change does not hide itself), needs >= 14 nights; until then
    use all available passing nights and label "calibrating".
  - `SD` floored: 0.03 for ln RMSSD (existing `MinSD`), 1 bpm for HR, 0.3 breaths/min,
    0.1 degC (OURS floors).
  - **Normal range** = base.mean ± 0.5 x base.SD (the SWC band). Buchheit 2014 notes the
    SWC choice is context-dependent and that changes should be judged against both the
    typical error (CV) and the SWC; his Table 1 lists typical errors of ~12 % for
    ln rMSSD and ~10 % for resting HR in morning spot measurements.
  - **Deviation** z = (today − base.mean) / SD.
- Robust alternative for alerting (PUBLISHED, Alavi 2022): the *streaming median* of all
  previous nightly values (less sensitive to a few sick nights in the baseline).
- Data maturity, shown on every card: **1 night** = raw value + population context only;
  **7 nights** = provisional baseline, trend arrows allowed, no alerts; **28 nights** =
  full baseline, alerts allowed.

---

## 1. Recovery / readiness

**Definition and why.** A morning summary of whether the autonomic system looks recovered
relative to the user's own norm. The evidence base is HRV-guided training: daily vagal HRV
compared with a personal reference was used to decide hard vs easy days (Kiviniemi 2007;
Vesterinen 2016; Javaloyes 2019). A meta-analysis found HRV-guided training better than
predefined training for vagal HRV (SMD 0.50) but only small, non-significant advantages
for VO2max (0.20) and performance (0.20) (Manresa-Rocamora 2021). So this is a readiness
*trend*, not a prescription or a proven performance tool.

**Published methods.**
- Kiviniemi 2007 (PUBLISHED rule): reference = 10-day mean − SD of morning HF power; a value
  below it, or a decreasing trend for 2 days, meant low-intensity training or rest.
- Plews 2012/2013, Buchheit 2014 (PUBLISHED approach): use the **7-day rolling average of
  ln rMSSD**, compare with a personal SWC band; also read ln rMSSD with resting HR / RR
  because very high vagal tone can "saturate" (HRV falls while HR also falls; Buchheit
  recommends the ln rMSSD : RR-interval ratio for this). Day-to-day variation (CV of
  ln rMSSD) carries information too: in Flatt & Esco 2016, a falling weekly CV of
  ln rMSSD in the first 3 weeks correlated with later fitness gains (r = −0.74, n = 12).
- Altini & Plews 2021 (n = 28,175, 9 million measurements; PUBLISHED effect sizes):
  training changed HRV 4.6 % and HR 1.3 %; high alcohol: HR +6 %, HRV −12 %; sickness:
  HR +6 %, HRV −10 %. "HRV is a more sensitive but not specific marker of stress."
- No validated multi-signal recovery composite (HRV + RHR + resp + sleep + load) was found
  in the literature read. Any composite is OURS.

**Inputs.** Nightly ln RMSSD (Sleep4h), nightly RHR (Sleep4h mean), nightly respiratory
rate, sleep duration vs need (section 4), yesterday's load (section 2).

**Algorithm.**
1. (PUBLISHED, Plews/Buchheit) Primary signal: `roll7(lnRMSSD)` vs normal range
   base.mean ± 0.5 SD. Secondary: `today(lnRMSSD)` vs the same band.
2. (PUBLISHED, Kiviniemi-style) "Low" if today's ln RMSSD < base.mean − 1 SD, or two
   consecutive nights below the band.
3. (PUBLISHED, Buchheit Table 2 logic) Interpretation matrix using direction of change of
   roll7(lnRMSSD) and roll7(RHR):
   - HRV up, RHR down: coping well.
   - HRV down, RHR up: likely accumulated fatigue, illness, alcohol, stress: "strained".
   - HRV down, RHR down, ln rMSSD:RR ratio falling: possible saturation in a very fit person:
     do not call it "strained" on HRV alone.
4. (OURS) Display state: **Recovered** (roll7 and today inside or above band, RHR not above
   base + 1 SD, resp rate not above base + 2 SD), **Strained** (rule 2, or RHR > base + 1 SD
   with HRV below band), **Mixed** otherwise. A 0-100 number may be shown as
   `100 x Phi(z_combined)`, with z_combined = mean(z_lnRMSSD, −z_RHR) clipped to ±3 (OURS),
   always next to its components. Sleep and prior load are shown as *context* ("you slept
   5.3 h; yesterday's load was high"), not weighted into the number, because no published
   weighting exists.
5. CV of ln RMSSD over the last 7 nights (Flatt & Esco) shown as "night-to-night variability",
   informational.

**Minimum data / maturity.** 1 night: show tonight's ln RMSSD, RHR and resp rate as raw
numbers with no colour. 7 nights: provisional state, "calibrating". 28 nights: full.
Missing nights (failed coverage gate) do not count and are drawn as gaps.

**Validity and failure modes.** Group effects are small; individual responses vary;
direction of HRV change can be ambiguous in very fit people (Plews 2013: both increases and
decreases have accompanied negative adaptation in elites). Wrist PPG HRV on our strap is
unvalidated; Nuuttila 2024 also used a wrist PPG device for nocturnal HRV, which is
encouraging but not proof for this device. Alcohol, late exercise (Leota 2025), illness and
psychological stress all move the same signals (Altini 2021; Alavi 2022).

**Present honestly.** "Readiness estimate (your own baseline, not a diagnosis)". Always show
the three components with their normal bands. Never show a number before 7 passing nights.

**Status.** Components READY now; readiness state NEEDS-MORE-DATA (7 / 28 nights).

---

## 2. Day strain and training load

### 2.1 Definition and why
Cardiovascular load from heart rate over the day and per workout. Built today as Edwards
TRIMP mapped to a 0-21 display scale (OURS mapping). HR is continuous, so the RR coverage
problem does not affect this section.

### 2.2 Max heart rate (needed by everything in this section)

| Equation | Value at 27 y | Source / spread |
|---|---|---|
| 208 − 0.7 x age | 189.1 | Tanaka 2001, PUBLISHED; meta-analysis of 18,712 subjects; no sex or activity effect |
| 207 − 0.7 x age | 188.1 | Gellish 2007, PUBLISHED; longitudinal, 132 people, 908 tests |
| 211 − 0.64 x age | 193.7 | Nes 2013 (HUNT, 3,320 healthy adults), PUBLISHED; **SEE 10.8 bpm** |
| measured, men 20-29 | 196 ± 10 | Loe 2013 HUNT3 Table 2 (n = 199) |

So for this user the population estimate is ~188-194 with an individual SD of ~11 bpm.

**Learning true HRmax (OURS).** Candidate = the highest **30-s rolling median** HR inside a
detected workout (section 3) that also has elevated movement, after artefact rule 0.3.6.
Accept it as HRmax only if it exceeds the current value and is sustained >= 20 s; keep the
three highest candidates and use their median when three exist. Never let HRmax fall
because of a quiet month. Until a candidate beats the age estimate, use Tanaka and label
zones "estimated from age". Note: wrist PPG under-reads and over-reads in vigorous arm
movement (Shcherbina 2017), so a spike above ~210 at 27 y should be rejected (OURS cap:
age estimate + 3 SD = ~222).

### 2.3 Load methods

| Method | Formula | Label | Notes |
|---|---|---|---|
| Edwards TRIMP | sum over zones of minutes x weight; zones 50-60/60-70/70-80/80-90/90-100 % HRmax weighted 1-5 | PUBLISHED (quoted identically by Jean-Christophe 2018 and Teixeira 2021) | built (`EdwardsTRIMP`) |
| Banister TRIMP | minutes x HRr x 0.64 x e^(1.92 x HRr) for men, HRr = (HR − HRrest)/(HRmax − HRrest) | PUBLISHED constants for men quoted by Jean-Christophe 2018 and Teixeira 2021; original Morton 1990 abstract gives the model, not the constants | women's constant: code uses 1.67 (a = 0.86); Teixeira 2021 prints 1.62. **Unresolved**; user is male so it does not matter now |
| Lucia TRIMP | minutes below VT1 x 1 + between VT1 and RCP x 2 + above RCP x 3 | PUBLISHED structure (Lucia 2003; multipliers as tabulated by Teixeira 2021) | **BLOCKED**: needs ventilatory thresholds from a lab test. Could be ADAPTED with %HRmax cut-offs, but then it is just a coarser Edwards |
| %HRR (Karvonen) zones | HRr as above | ADAPTED | Karvonen 1957 not opened; HRR is the quantity inside Banister |

Implementation per sample interval (existing `Intervals`, max gap 5 s): accumulate minutes
in zones and both TRIMPs; day load = sum over the local day (wake-to-wake is an option
later, OURS).

**Day strain display** (OURS, exists): strain = 21 x (1 − e^(−TRIMP/200)). Keep, but label
"vitals strain (not WHOOP's)". Recalibrate τ after 28 days so that the user's median
workout day sits mid-scale (OURS).

### 2.4 Load over weeks

- **Acute:chronic workload ratio** (Hulin 2016 introduced 1-week / 4-week rolling; PUBLISHED
  definition). Strong critique: Impellizzeri 2020 concludes "there is no evidence supporting
  the use of ACWR in training-load-management systems or for training recommendations aimed
  at reducing injury risk", ratio data add noise and artefacts; Lolli 2019 shows mathematical
  coupling when the acute week is inside the chronic window. **Do not show ACWR as an injury
  risk.**
- **EWMA loads** (PUBLISHED formula, Williams 2017 as written out in Cousins 2019):
  EWMA_today = load_today x λ + (1 − λ) x EWMA_yesterday, λ = 2/(N + 1), N = 7 (acute) or
  28 (chronic). Show both lines ("last week" and "last month" load) as a trend chart; if
  a ratio is shown at all, label it "descriptive, not an injury predictor".
- **Monotony and strain** (Foster 1998, PUBLISHED with sRPE load; ADAPTED here to TRIMP):
  monotony = weekly mean daily load / SD of daily load; weekly strain = weekly load x
  monotony. Foster found illnesses clustered when individuals exceeded *individually
  identifiable* thresholds, mostly of strain; no universal cut-off. Show weekly values
  and the user's own history, no threshold. Note that Foster's word "strain" differs from
  our 0-21 day strain; name it "training monotony load" in the UI to avoid confusion.
- **Fitness-fatigue model** (Morton, Fitz-Clarke & Banister 1990): needs repeated
  *performance* measurements to fit; BLOCKED as a fitted model. The EWMA pair is the
  honest substitute.

**Inputs.** HR 1 Hz, HRmax, RHR (nightly), sex.
**Data.** Day load READY day 1 (HRmax from age). Weekly monotony: 7 days. EWMA chronic: 28 days.
**Validity.** HR-based load misses resistance work and non-cardio stress; Edwards and Banister
correlated with sRPE r = 0.50-0.85 across studies summarised by Teixeira 2021; Foster 2001
showed sRPE and an HR method track each other in cycling and basketball.
**Status.** Edwards/Banister/strain READY; EWMA/monotony NEEDS-MORE-DATA; Lucia and fitted
Banister model BLOCKED.

---

## 3. Workout detection and per-workout metrics

### 3.1 Detection (OURS; no published open algorithm for HR + wrist motion was found)
Idea borrowed from Brage 2004 (branched HR + movement models: trust HR when movement
confirms activity, discount HR rises without movement), but the thresholds are ours.

1. Per 10-s bin: median HR, mean movement, strap state.
2. Candidate active bin: HR >= HRrest + 0.40 x (HRmax − HRrest) (40 % HRR, OURS) **and**
   movement above the user's awake-median movement, **or** HR >= 0.64 x HRmax with any
   movement (secondary-source moderate cut-off, 2.5 note).
3. A workout = >= 10 min of candidate bins, gaps < 2 min merged, not inside the sleep period.
4. Bouts with high HR but near-zero movement for >= 5 min are labelled "elevated HR at rest"
   (possible stress, heat, caffeine, illness, or a stationary bike/lifting) and offered to
   the user to confirm; never silently counted as exercise.
5. The existing "Start workout" button wins over detection; user-logged workouts are the
   labelled data for tuning steps 2-3 later.

### 3.2 Per-workout metrics

| Metric | Method | Label | Status |
|---|---|---|---|
| Duration, avg/peak HR, time in zones | zones from 2.3 | PUBLISHED zones | READY |
| Load | Edwards + Banister TRIMP | PUBLISHED | READY |
| **HR recovery at 1 min (HRR60)** | HR at end of exercise minus HR 60 s later (Cole 1999 definition: peak − HR at 1 min). End = last 10-s bin before movement drops below the awake median for >= 60 s. Use 5-s medians at both points | ADAPTED (Cole used a graded treadmill test with a cool-down protocol; our end-point is uncontrolled) | READY, but only trend-comparable within similar workouts |
| Cardiac drift | HR rise between the first and second halves of a >= 30-min steady segment (movement within ± 20 % of its median) | ADAPTED from Coyle & González-Alonso 2001 (drift = rising HR with falling stroke volume during prolonged exercise) | READY as a descriptive number |
| Aerobic decoupling (pace or power : HR) | needs external work rate | - | **BLOCKED**: no speed/power; GPS or a power meter would unblock |
| Workout HRV, post-exercise HRV | needs RR during and after exercise | - | **BLOCKED**: awake RR coverage ~3 %. Unblocked only by continuous raw optical mode (needs user permission) |
| Evening-exercise flag | workout end time relative to habitual sleep onset | PUBLISHED association (Leota 2025): bouts ending >= 4 h before sleep onset were not associated with sleep changes; maximal vs light exercise ending 2 h before sleep onset was associated with +3.9 bpm nocturnal RHR, and +9.4 bpm if it ended 2 h after habitual onset | READY |

**HRR60 interpretation.** Cole 1999: in 2,428 clinical patients, a fall of <= 12 bpm in the
first minute after a symptom-limited test predicted mortality (adjusted RR 2.0). That
threshold belongs to a clinical treadmill protocol; **do not** apply it to free-living
workouts. Show the user's own HRR60 trend for similar workouts; Bellenger 2016
meta-analysis: HRR increases with positive adaptation but *also* with overreaching, so a
rising HRR is not unambiguously good.

**Accuracy note.** Wrist HR error is lowest in cycling and highest in walking (Shcherbina
2017, seven wrist devices vs ECG); peak HR and HRR depend on optical tracking in motion.

---

## 4. Sleep

Staging is covered in `sleep-staging-research.md` (rule-based, unvalidated, two sanity checks
fail). This section covers everything else.

### 4.1 Duration, efficiency, latency, WASO, awakenings

| Metric | Definition | Label |
|---|---|---|
| Time in bed (TIB) | from first STILL/SLEEP strap state or HDCZA window start (whichever is earlier) to final wake | ADAPTED: we cannot see lights-out; the strap's STILL state is the proxy |
| Total sleep time (TST) | sleep epochs inside the sleep period (van Hees 2015 sustained inactivity, already built) | PUBLISHED method |
| Sleep efficiency | TST / TIB x 100 | standard definition |
| Sleep onset latency (SOL) | TIB start to first 10 min of unbroken sleep | ADAPTED |
| WASO | wake minutes between sleep onset and final wake | standard definition |
| Awakenings > 5 min | count | NSF indicator (Ohayon 2017 lists it as a quality indicator) |

**Reference values.** Ohayon 2017 (NSF) agreed that latency, awakenings > 5 min, WASO and
efficiency are appropriate indicators of good sleep quality; the abstract gives no numbers.
Secondary sources quoting it agree on **efficiency >= 85 %** and **WASO <= 20 min**, but
disagree on the latency cut-off (15, 30 and 45 min have all been attributed to it).
Show efficiency and WASO against those bands labelled "NSF (2017) indicator", and show
latency as a number with no band until the primary paper's tables are read.

**Validity.** Actigraphy and wrist devices detect sleep well and wake poorly (see staging doc:
wake specificity 0.18-0.68 across devices). The van Hees 2015 rule has 45 % specificity
against PSG; WASO and latency are therefore the least trustworthy numbers here.
Berryhill 2020 (WHOOP vs PSG, 32 adults) found sleep-duration bias 13.8 min with WHOOP's
own algorithm; that says nothing about ours.

**Status.** READY (1 night).

### 4.2 Regularity and timing

- **Sleep Regularity Index** (PUBLISHED, Phillips 2017): the probability that the user is in
  the same state (asleep/awake) at two time points 24 h apart, over all minute pairs,
  rescaled as SRI = 200 x (p − 0.5): 100 = perfectly regular, 0 = random. Inputs: 1-min
  (or 30-s) sleep/wake series across the whole 24 h (naps count). Exclude pairs where either
  minute is off-wrist. Windred 2024 required >= 120 h (5 days) of valid 24-h-separated pairs;
  UK Biobank median SRI was 81.0 (IQR 73.8-86.3) in adults averaging 62.8 y; the most regular
  quintiles had 20-48 % lower all-cause mortality than the least regular, and SRI predicted
  mortality better than duration. **Minimum: 6 days of wear** (5 days of pairs).
- **Sleep midpoint and its SD** (PUBLISHED as "StDev" in Fischer 2021): Fischer showed StDev
  and interdaily stability need **more than a week** of data for unbiased estimates; show
  the 14-day SD.
- **Social jet lag** (Wittmann 2006, PUBLISHED concept): |midsleep on free days − midsleep
  on work days|. Needs day labels: default Sat/Sun = free (ADAPTED), with a profile setting.
  Fischer 2021: social jet lag captures weekly, not daily, irregularity. Minimum: 2 weeks.
- **Bedtime and wake-time drift** (OURS): 7-day rolling median of sleep onset and offset,
  shown as lines; flag a shift > 60 min vs the 28-day median.

**Status.** NEEDS-MORE-DATA (SRI 6 days, SD/IS 8+ days, social jet lag 14 days).

### 4.3 Sleep need and sleep debt

- **Population need** (PUBLISHED): AASM/SRS consensus (Watson 2015): "Adults should sleep 7 or
  more hours per night on a regular basis"; "Sleeping more than 9 hours per night on a
  regular basis may be appropriate for young adults, individuals recovering from sleep debt,
  and individuals with illnesses." NSF (Hirshkowitz 2015): 7-9 h for young adults and adults.
- **Cost of short sleep** (PUBLISHED): 14 days at 6 h or 4 h time in bed caused cumulative,
  dose-dependent cognitive deficits; subjective sleepiness barely rose, so people do not feel
  their debt (Van Dongen 2003). After 7 days at 5-7 h TIB, performance did not recover within
  3 days of 8 h TIB (Belenky 2003).
- **Personal need** (PUBLISHED idea, Kitamura 2016): individual optimal sleep duration varies;
  1 h of potential sleep debt took about 4 days to recover; the rebound in TST on the first
  unrestricted night is a simple indicator of debt.
- **vitals rule (ADAPTED/OURS):**
  - need = 7.5 h by default (inside the 7-9 h consensus band; OURS midpoint choice), shown
    as "assumed". After >= 4 free days with no alarm (user-tagged), personal need = median TST
    of free nights excluding the first night after a short week (to drop the rebound), clipped
    to 7-9 h.
  - nightly balance = TST − need; **sleep debt** = sum of negative balances over the last
    14 nights minus surplus (OURS, no decay model claimed). Display hours, not a score.
  - Never claim that one long night "repays" a debt (Belenky, Kitamura).
- **Restorative-sleep surrogates** (instead of trusting stages): Sleep4h ln RMSSD and HR (0.4),
  the SWS-anchored HRV segment (14.1), and the overnight HR slope (14.2). These are measured
  physiology; stage minutes are an estimate.

**Status.** Need and balance READY (with assumed need); personal need NEEDS-MORE-DATA.

### 4.4 Staging limits (summary)
See `sleep-staging-research.md`. Published wrist devices reach 4-class kappa 0.2-0.5; ours is
unvalidated and failed the deep-early and ~90-min-cycle checks on the only night. Show stages
only behind an "estimate, low confidence" label, and never feed stage minutes into any score.

---

## 5. Stress / autonomic load

**Definition and why.** Periods when autonomic balance shifts away from parasympathetic
activity beyond what physical activity explains. Kim 2018 (meta-review, 37 studies): stress
most often lowers HF HRV and raises LF. Verkuil 2016 showed that *non-metabolic* HRV
reductions (HRV lower than movement predicts, sustained >= 7.5 min) tracked worry and tension
in daily life, after a short per-person calibration of the movement-RMSSD relation.

**The coverage constraint.** RR is present only when still (0.2). So:

| Mode | What is valid | Label | Status |
|---|---|---|---|
| A. Still-window HRV stress | In each still window passing the daytime gate (0.3.3), ln RMSSD and HR vs the user's **daytime still** baseline for the same hour band (morning/afternoon/evening). Flag "elevated" when ln RMSSD < base − 1 SD **and** HR > base + 1 SD (existing `StressLevel` logic) | ADAPTED from Verkuil (stillness replaces movement calibration) | READY now as raw; flags NEEDS-MORE-DATA (>= 20 still windows per hour band, ~1-2 weeks) |
| B. HR-only non-metabolic HR | Per 1-min bin while awake: expected HR = per-person regression of HR on movement (and posture proxy = arm angle) fitted on the last 14 days; excess HR = observed − expected; flag runs of >= 7.5 min with excess > 2 residual SD and no workout | ADAPTED (Verkuil's logic applied to HR rather than RMSSD; "additional heart rate" literature not opened) | NEEDS-MORE-DATA (14 days); covers the whole waking day |
| C. Baevsky stress index | histogram index (existing) | PUBLISHED, but bin-width dependent; only relative to own baseline | READY in still windows only |
| D. 25 Hz optical bursts | 40-s snapshots every ~20 min: beat times at 40-ms resolution; HR snapshot valid; RMSSD inflated by timing jitter (see note) | ADAPTED | NEEDS-CONFIRMATION (experiment C6) |
| E. Continuous day HRV | needs beat timing while moving | - | **BLOCKED**; continuous raw optical mode (ENABLE_OPTICAL_DATA / TOGGLE_OPTICAL_MODE) would unblock, **needs the user's permission**, costs battery, persistence unknown |

**Jitter note (OURS, arithmetic).** With 25 Hz sampling, a peak time is uncertain by about
±20 ms (uniform, SD ≈ 11.5 ms). A successive RR difference involves three peak times
(t(i+1) − 2t(i) + t(i−1)), so jitter adds SD ≈ sqrt(6) x 11.5 ≈ 28 ms to each difference, the
same order as a typical resting RMSSD (20-100 ms). Parabolic peak interpolation can reduce
this; it must be validated against the strap's own RR in still bursts before burst RMSSD is
shown (experiment C6). Until then, bursts give HR and a pulse-quality check only.

**Display.** Show "stress assessable N % of your waking day" every day; a period with no still
window shows "not measurable while moving", never a low-stress colour. Never label it as
anxiety or mental state; say "autonomic load higher than your norm while at rest".

---

## 6. Resting HR and HRV trends, baselines, deviation alerts

**Nightly values (READY):**
- RHR: mean HR over Sleep4h (ADAPTED from Nuuttila 2024's nocturnal segments); nadir: lowest
  rolling 5-min mean (OURS). On the real night: lowest 5-min median 57 bpm, sleep mean 63.5.
- HRV: ln RMSSD over Sleep4h and SleepFull (PUBLISHED windows), with coverage.
- Overnight HR change: SleepStart and SleepEnd = start and end of a linear fit of 5-min mean
  HR across the night (PUBLISHED definition, Nuuttila 2024; recreational runners averaged a
  5.3 ± 2.7 bpm fall and a 0.26 ± 0.19 rise in LnRMSSD across 7.2 h of sleep).
- Daytime resting HR (12.2).

**Reference ranges.** Population HRV norms depend heavily on recording length, age and sex
and are not interchangeable between 24 h, 5 min and ultra-short recordings (Shaffer &
Ginsberg 2017); Altini & Plews 2021 found HRV falls with age (r = −0.35) and RHR relates to
activity (r = 0.30) and sex. Show population context once, softly; the personal baseline is
the reference.

**Alerts (NEEDS-MORE-DATA: 14 nights minimum, 28 preferred).**
- RHR alert (PUBLISHED rule, Alavi 2022 NightSignal): baseline = streaming median of nightly
  average RHR; **red when the nightly RHR is >= 4 bpm above baseline for two consecutive
  nights**. In that prospective study it alerted for 80 % of COVID-19 infections at a
  per-day specificity of 87.7 % (so false alert days are common), and also fired with
  other infections, stress, alcohol and travel (1.15 alert days per person vs 3.42 for
  COVID-19 cases).
- HRV alert (ADAPTED): roll7(ln RMSSD) below base − 0.5 SD for 3 consecutive days, or today
  below base − 2 SD with RHR above base + 1 SD.
- Wording: "Your resting heart rate has been higher than usual for 2 nights. Common causes:
  illness, alcohol, late hard exercise, stress, travel." Offer tags; never "you may be sick".

---

## 7. Respiratory rate and illness early warning

**Respiratory rate (READY).** Existing `RespiratoryRate`: spectral/peak method on the RR
series (respiratory sinus arrhythmia). Schäfer & Kratky 2008: RSA gives good approximations
of mean breathing rate in young supine subjects for series longer than 1 min, worse in the
elderly. Charlton 2018 reviews ECG/PPG breathing-rate algorithms and their assessment
framework. WHOOP's own respiratory rate had bias 1.8 % and precision 6.7 % vs PSG
(Berryhill 2020): that validates *their* algorithm and suggests wrist RR can carry the
signal, nothing more.
- Nightly value = median of 2-min window estimates over the sleep period (gates 0.3.3).
- Known failure: on the real night the RR-derived rate in "REM" was lower than in NREM (11.7 vs
  14.0), which is physiologically unexpected and suggests artefact in some windows; report the
  median and the IQR, and drop windows whose spectral peak is not dominant (OURS).

**Illness early warning (NEEDS-MORE-DATA: 28 nights).**
Published evidence:
- Mishra 2020: 26/32 COVID-19 cases had alterations in HR, steps or sleep; 22/25 were detected
  at or before symptom onset; an online two-tier rule (CuSum on resting HR vs a 28-day
  baseline; yellow at first P < 0.01, red if elevated for 24 h) caught 63 % before symptoms,
  with 0.66 alarms per month in healthy periods. Their RHR = HR when the previous 12 min had
  zero steps.
- Alavi 2022: NightSignal (6.0) 80 % sensitivity prospectively.
- Quer 2021: sensor + symptom data AUC 0.80 vs symptoms alone 0.71 for COVID-19 in
  symptomatic people.
- Natarajan 2020 (preprint): respiration rate and HR rise and HRV falls with illness;
  AUC 0.77 for "sick on a given day" with 4 previous days of data.
- Miller 2020 (preprint, WHOOP data): a nocturnal respiratory-rate model flagged 20 % of
  positives in the 2 days before symptoms and 80 % by day 3 of symptoms.
- Radin 2020: population-level only (elevated RHR + more sleep improved state influenza
  forecasts); not an individual detector.
- Smarr 2020: wearable distal temperature rises with fever (8).

**vitals rule (ADAPTED combination; thresholds partly OURS).**
Flag "body under strain" when, on 2 consecutive nights, at least two of:
1. nightly RHR >= baseline median + 4 bpm (Alavi);
2. nightly respiratory rate z >= 2 vs the 28-night baseline (OURS threshold);
3. Sleep4h ln RMSSD z <= −2 (OURS threshold);
4. nightly skin temperature >= baseline + 0.5 degC (OURS; only after section 8 is confirmed).
Show which signals moved. Expected behaviour: false alerts after alcohol, late hard exercise
(Leota 2025), travel and stress (Alavi 2022). Never diagnose, never mention a disease.

---

## 8. Skin temperature deviation

**What we know (this session added a granularity check of the captured records, read-only):**
- u16@15 takes only multiples of 10 (6 distinct values overnight, 9 in the morning capture):
  if in tenths of a degree, a **1.0 degC resolution** reading. That matches the board's TMP103
  (TI: 1 degC resolution, ±1 degC typical / ±2 degC max). LIKELY a coarse board/ambient-side
  temperature.
- u16@72 changes in steps of 1 (49 distinct values overnight 31.0-35.8; 70 values in the
  morning 27.2-34.1): **0.1 degC resolution**. The strap's MAX30208 is a clinical-grade skin
  temperature sensor (±0.1 degC from 30 to 50 degC, 0.005 degC native resolution). LIKELY
  u16@72 = skin temperature in tenths of a degree, reported at 0.1 degC. Still a hypothesis.
- The two correlate 0.95 at 5-min resolution and are independent of HR and motion (Round 11).

**To trust u16@72 (experiment C2, no command needed).** Take the strap off for 15 min on a
table (WRIST_OFF/ON events give labels): skin temperature should fall towards room
temperature over minutes and rise again after re-wear; hold the strap sensor-side in a closed
hand: it should rise towards ~34-35. Confirm the u16@15 vs u16@72 split with the same test.

**Method once confirmed (ADAPTED from Smarr 2020).**
- Nightly temperature = median of u16@72/10 over the sleep period, excluding the first 60 min
  after sleep onset (equilibration; OURS).
- Deviation = tonight − median of the previous 28 passing nights (streaming median for the
  first weeks, Alavi-style robustness). Display in degC with one decimal, e.g. "+0.4 degC".
- Smarr 2020 (Oura finger temperature, 50 COVID-19 cases): inter-individual mean
  31.2 ± 1.7 degC, so a single absolute fever threshold is inappropriate; the symptom window
  averaged +0.63 ± 1 degC vs baseline. Their proof-of-concept "fever-like day" used
  per-person normalised daily maximum > 1.2 or minimum > −0.2, explicitly not optimised.
- Wrist skin temperature is distal and follows room temperature, bedding and circadian
  vasodilation; never call it body temperature or fever. Menstrual-cycle use: not applicable.

**Status.** NEEDS-CONFIRMATION (field meaning), then NEEDS-MORE-DATA (14-28 nights).

---

## 9. Cardiorespiratory fitness

### 9.1 VO2max estimate (heart-rate ratio method)
PUBLISHED: VO2max ≈ k x HRmax / HRrest (ml/kg/min).

| k | Population | Source |
|---|---|---|
| 15.3 (SD 0.7) | 46 well-trained men 21-51 y; SEE 2.7 with measured HRmax, 4.7 with age-predicted | Uth 2004 |
| 14.6 ± 2.6 | 66 untrained male recreational footballers, 39 ± 6 y; using 15 overestimated by ~2 | Castagna 2022 |
| ≈ 12 at ~50 y, −0.1 per year of age, −0.6 per BMI class, −0.4 per smoking class | 634 Finnish men 49 ± 6 y | Voutilainen 2021 |

vitals (ADAPTED): show a **range**, k = 14.6 to 15.3 for a 27-year-old man (Voutilainen's age
slope extrapolated to 27 y would give ~14.3, outside its sample; mention only). HRrest must be
comparable to the papers' supine resting HR: use the **SleepFull mean HR**, not the nadir
(Nuuttila 2024 found SleepFull HR ≈ morning supine HR, 53.3 vs 52.8 bpm, whereas the night's
end was ~2 bpm lower). Using the nadir would inflate VO2max. HRmax: learned value (2.2) when
available, else age-predicted (larger error).

Illustrative only (not the user's result): HRmax 189, HRrest 63.5 → ratio 2.98 → 43.5-45.6.

Error to show: ± 4.7 ml/kg/min (age-predicted HRmax) or ± 2.7 (measured HRmax, best case,
well-trained men). Smooth: 14-day median of nightly estimates.

### 9.2 Comparison and "fitness age"
- **Reference data (PUBLISHED, Loe 2013, HUNT3, treadmill VO2max, healthy Norwegians):**

  | Age group | Men VO2max (ml/kg/min) | Women |
  |---|---|---|
  | 20-29 | 54.4 ± 8.4 (n 199) | 43.0 ± 7.7 (n 215) |
  | 30-39 | 49.1 ± 7.5 (n 324) | 40.0 ± 6.8 |
  | 40-49 | 47.2 ± 7.7 (n 526) | 38.4 ± 6.9 |
  | 50-59 | 42.6 ± 7.4 (n 466) | 34.4 ± 5.7 |
  | 60-69 | 39.2 ± 6.7 (n 300) | 31.1 ± 5.1 |
  | 70+ | 35.3 ± 6.5 (n 76) | 28.3 ± 5.2 |

- **Percentile (ADAPTED):** z = (estimate − group mean)/group SD for the user's decade (normal
  approximation; Loe reports QQ plots supporting normality), shown as "about the Nth
  percentile of healthy Norwegian men in their 20s".
- **Fitness age (ADAPTED):** linear interpolation of the age at which the HUNT3 *group mean*
  equals the user's estimate, using decade midpoints 25, 35, 45, 55, 65, 75. Above the 20-29
  mean → "younger than 25 (below the youngest reference group)"; below the 70+ mean → "over 75".
  The term "fitness age" and its HUNT origin were seen only in secondary sources; Nes 2014
  (abstract) shows a non-exercise fitness estimate predicts mortality (each MET higher: CVD
  mortality HR 21 % lower), which motivates the idea but does not define this calculation.
  The Nes 2011 non-exercise model (SEE 5.70 in men) needs waist circumference and a physical
  activity questionnaire and its coefficients were not read: **not built**.
- Label: "estimated cardiorespiratory fitness age"; always show ± from the VO2max error
  (± 4.7 ml/kg/min ≈ ± 10-15 years of "fitness age" at this slope, which is the honest
  message).

### 9.3 Trends
Show the 28-day trend of the 14-day median estimate; a change smaller than the SEE is
"no clear change". Because HRmax is fixed for long periods, the trend is effectively a
trend in nocturnal HR; say so in the info panel.

**Status.** READY (wide error); percentile/fitness age READY as adapted estimates.

---

## 10. Circadian rhythm and chronotype

**Inputs.** Hourly (or 10-min) mean movement scalar (or counter increments once confirmed);
hourly mean HR; sleep/wake series; off-wrist hours excluded.

**Methods.**
- **Nonparametric rest-activity variables** (PUBLISHED: Witting 1990 introduced them; Van
  Someren 1999 showed they detect changes that cosinor misses because activity is far from
  sinusoidal; Gonçalves 2014 summarises and extends them):
  - IS (interdaily stability, synchronisation to 24 h; 0-1):
    IS = [n x sum over h of (mean_h − mean)^2] / [p x sum over i of (x_i − mean)^2],
    with n samples, p samples per day, mean_h = mean of hour-of-day h across days.
  - IV (intradaily variability, fragmentation; ~0-2): ratio of the mean square of successive
    differences to the population variance, IV = [n x sum (x_i − x_{i−1})^2] / [(n − 1) x
    sum (x_i − mean)^2] (Gonçalves's verbal definition; formula transcription from the
    standard definition, Van Someren 1999 full text not opened, check before relying on the
    exact normalisation).
  - M10 / L5: mean activity in the most active 10 h and least active 5 h (and their onset
    times); relative amplitude RA = (M10 − L5)/(M10 + L5) (standard; source not opened).
  - Fischer 2021: IS needs more than a week for unbiased estimates.
- **Cosinor** (PUBLISHED, Cornelissen 2014): least-squares fit of
  Y(t) = M + A cos(2πt/24 + φ) + e(t) via Y = M + β cos(2πt/24) + γ sin(2πt/24);
  A = sqrt(β² + γ²), φ = atan2(−γ, β). F-test for zero amplitude: F = (MSS/2)/(RSS/(N − 3)).
  Works with non-equidistant data (gaps are fine). Apply to hourly HR over a rolling 7-day
  window: MESOR (rhythm-adjusted mean HR), amplitude, acrophase (time of daily HR peak).
  Shifts in HR acrophase or bathyphase track the daily rhythm (OURS interpretation).
- **Chronotype** (ADAPTED from Wittmann 2006 / MCTQ logic): midsleep on free days; corrected
  for sleep debt is MCTQ's MSFsc (formula not read; not built).

**Data.** 3 days for a first cosinor fit (flag "early"); 7-14 days for IS/IV. Status:
NEEDS-MORE-DATA. Movement unit unknown: compare IS/IV only within this strap.

---

## 11. Activity

| Metric | Method | Label | Status |
|---|---|---|---|
| Steps | daily increments of u16@88 (handle 16-bit wrap: add 65,536 when it decreases) | hypothesis | **NEEDS-CONFIRMATION** (C1). Morning capture: +4,461 counts in 108 min awake; plausible, unproven |
| Step context | Paluch 2022 (15 cohorts, 47,471 adults): quartile medians 3,553 / 5,801 / 7,842 / 10,901 steps/day, more steps associated with lower mortality, levelling off; Tudor-Locke 2011: adults typically 4,000-18,000/day | PUBLISHED | after C1 |
| Cadence-based intensity | >= 100 steps/min ≈ moderate-intensity walking (Tudor-Locke 2011) | PUBLISHED | after C1 |
| Active minutes | minutes at moderate (64-76 % HRmax) or vigorous (>= 77 % HRmax) HR, in bouts >= 1 min, counting vigorous double vs WHO's 150-300 moderate or 75-150 vigorous min/week (Bull 2020) | PUBLISHED target; HR cut-offs **secondary** (attributed to ACSM/Garber 2011, not read in the primary; vigorous HRR upper bound varies between sources) | READY |
| Stationary (not "sedentary") time | awake, on wrist, movement below the still threshold, not in a workout | ADAPTED: SBRN (Tremblay 2017) defines sedentary behaviour as low energy expenditure while sitting/reclining/lying; we cannot see posture or energy, so call it "stationary time" (SBRN also defines stationary behaviour) | READY |
| Inactivity bouts | stationary runs >= 30 min and >= 60 min, count and longest | OURS (WHO 2020: reduce sedentary time, no threshold quantified) | READY |

---

## 12. HR recovery, daytime resting HR, response to standing

- **HR recovery**: see 3.2 (READY, HR-based, not affected by RR coverage).
- **Daytime resting HR** (ADAPTED from Mishra 2020's "HR when the previous 12 min had zero
  steps"): lowest 5-min mean HR while awake, on wrist, still for >= 12 min (counter flat once
  C1 confirms it; movement scalar until then), excluding 60 min after a workout. Show beside
  the nightly RHR; it is typically higher. READY.
- **HR response to standing (orthostatic test)** (PUBLISHED protocol, Nuuttila 2024): 2 min
  supine then 2 min standing, every morning, chest-strap HR in that study. Runners' HR rose
  21.4 ± 5.8 bpm on standing, peak +38.0 ± 7.0 bpm; standing LnRMSSD fell by 1.1. vitals
  version (ADAPTED): a guided test in the UI (user presses start, lies still, stands when told);
  HR from the strap; HRV only if RR arrives while standing still (unknown: experiment C3).
  Posture cannot be detected (no posture sensor; arm angle is not body angle), so it must be
  guided. Clinical thresholds (POTS etc.) were not read in a primary source; show the user's
  own trend only. NEEDS-MORE-DATA (repeat tests), READY to build.

---

## 13. Energy expenditure (with a warning)

**PUBLISHED (Keytel 2005)**, coefficients as quoted identically by two independent
peer-reviewed papers (Chiu 2022; Hsieh 2025), output in kJ/min, divide by 4.184 for kcal/min:

- men:   EE = −55.0969 + 0.6309 x HR + 0.1988 x weight(kg) + 0.2017 x age(y)
- women: EE = −20.4022 + 0.4472 x HR − 0.1263 x weight(kg) + 0.074 x age(y)

Derived on 115 regularly exercising adults aged 18-45, body mass 47-120 kg, at steady-state
exercise of 57-90 % HRmax; the model without VO2max explained 73.4 % of variance
(r = 0.857). Validity limits (OURS application rules):
- Apply only to minutes with HR >= 57 % HRmax (the lowest calibration stage) and inside a
  workout; below that, the equation extrapolates outside its data.
- Non-exercise minutes: show no number, or a resting estimate only if height is added to the
  profile (Mifflin-St Jeor is quoted in Chiu 2022; not read in the primary; optional).
- Needs weight (profile field exists).
- Brage 2004: combining HR and movement in a branched model reduced error versus either alone
  (group calibration −4.4 ± 29 % a priori; individually calibrated post hoc −1.5 ± 13 %); a
  future improvement once movement units are understood.
- Shcherbina 2017: no wrist device estimated energy expenditure within 20 %.

Display: "Workout energy estimate: ~NNN kcal (could be 20-30 % off)". Never a daily
"calories burned" total presented as precise. Status: READY for workouts (with warning).

---

## 14. Additional honest metrics (not requested)

### 14.1 SWS-anchored nocturnal HRV (PUBLISHED method)
Herzig et al. 2017 (PSG, 15 young men, 3 nights): HRV is most reproducible in slow-wave sleep
(between-subject variance 84 % of total for RMSSD and HF in SWS), and an RR-only algorithm
picked a 5-min segment inside SWS 87 % of the time:
1. Pearson correlation of consecutive RR intervals (rRR) in moving 5-min windows, 20-s steps.
2. Remove the linear trend of the rRR series.
3. Find the first stretch where rRR stays >= 0.1 below its mean for >= 10 min; take the 5-min
   segment in its middle.
Report RMSSD and HR of that segment as a second, stage-anchored nightly HRV. Needs the
overnight RR coverage we have (89 %). READY; verify with real nights (no PSG to check
accuracy on our strap). Also gives an independent check of our deep-sleep rules.

### 14.2 Overnight HR curve
SleepStart/SleepEnd and their difference (6.0). A flat or rising curve late in the night
(compared with the user's norm) is a signature of late exercise, alcohol, illness or heat
(Leota 2025; Pietilä 2018). READY (trend after 14 nights).

### 14.3 Nocturnal HR nadir time
Time of the lowest rolling 5-min HR, as a fraction of the sleep period (OURS). Later nadirs
with late exercise or alcohol are plausible (Leota 2025 links late, hard exercise to higher
nocturnal RHR) but the timing claim is OURS and unvalidated. READY.

### 14.4 Late-evening stressor signature
Pietilä 2018 (4,098 employees, within-person): alcohol dose-dependently raised HR and lowered
RMSSD in the first 3 h of sleep, even at <= 0.25 g/kg; an HRV-derived recovery measure fell
9.3, 24.0 and 39.2 percentage points for low, moderate, high intake; effects stronger in
younger people. Altini 2021: high alcohol intake HR +6 %, HRV −12 %. vitals (ADAPTED): flag
when first-3-h HR z >= 1.5 and ln RMSSD z <= −1.5 and no workout ended within 4 h of sleep;
ask the user to tag the cause (alcohol, late meal, stress, illness). Never assert alcohol.
NEEDS-MORE-DATA (14 nights).

### 14.5 Night-to-night HRV variability (CV)
7-day CV of ln RMSSD (Flatt & Esco 2016; Plews 2012). READY after 7 nights.

### 14.6 Data-quality metrics shown to the user
Wear hours, RR coverage per night and per day, still-window minutes, battery runway. Not
physiology, but they make every other number honest. READY.

### 14.7 Time-zone change / jet lag
The strap clock is UTC; a change of the computer's time zone marks travel (OURS). Re-anchor
"night" to local time, pause baselines for 3 days, and show sleep-timing drift vs the new local
clock. Waterhouse 2007 explains that jet lag comes from the body clock's misalignment with
the new zone; re-entrainment rates were not taken from it (abstract only). READY to build.

### 14.8 Evening-exercise advisory
From Leota 2025: exercise ending >= 4 h before habitual sleep onset showed no association with
sleep changes; harder and later exercise was associated with later sleep onset, shorter and
worse sleep, higher nocturnal RHR and lower HRV. vitals: "Your hard workout ended 1.5 h before
your usual sleep time; on such nights your RHR has been +X" (personal, after enough examples).
READY (needs workouts + nights).

---

## A. Build order (value x effort x validity)

| Rank | Item | Value | Effort | Validity | Depends on |
|---|---|---|---|---|---|
| 1 | Data-quality layer: RR runs, coverage, gates, still windows, wear (0.3) | prerequisite | S | n/a | - |
| 2 | Nightly RHR (Sleep4h mean + nadir), ln RMSSD (Sleep4h/Full), resp rate, overnight HR slope, with baseline engine (0.5) | high | M | good (published windows; nocturnal CV ~4-6 %) | 1 |
| 3 | Sleep summary: TST, efficiency, WASO, awakenings, timing; sleep need/balance | high | S (mostly built) | moderate (wake detection weak) | - |
| 4 | Learned HRmax, workout detection, per-workout zones/load/HRR60/drift, evening-exercise flag | high | M | good for HR; detection OURS | 1 |
| 5 | Readiness (rule-based, components first) | high | S | moderate | 2 (7 nights) |
| 6 | RHR/HRV deviation alerts (NightSignal rule) and multi-signal "body under strain" | high | S | published sensitivity, many false alarms | 2 (14-28 nights) |
| 7 | SWS-anchored HRV (Herzig) + late-stressor signature | medium-high | M | published method, unverified here | 2 |
| 8 | Regularity: SRI, midsleep SD, drift, social jet lag | medium-high | S | good (published, strong outcome data) | 3 (6-14 days) |
| 9 | Load trends: EWMA acute/chronic, monotony | medium | S | descriptive only | 4 (7-28 days) |
| 10 | VO2max range + percentile + fitness age | medium | S | wide error | 2, 4 |
| 11 | Circadian: cosinor HR, IS/IV/M10/L5 | medium | M | good method, unit-dependent | 7-14 days |
| 12 | Active minutes, stationary time, inactivity bouts | medium | S | moderate | 1 |
| 13 | Skin temperature deviation | high once confirmed | S | depends on C2 | C2 |
| 14 | Steps and cadence | medium | S | depends on C1 | C1 |
| 15 | Stress mode A (still windows) then B (HR-only) | medium | M | weak-moderate, coverage-limited | 1, 14 days |
| 16 | Workout energy (Keytel) | low | S | poor (±20 %+) | 4 |
| 17 | Burst-based HRV snapshots | low | M | unknown | C6 |

## B. Data requirements

| Metric | Computable from | Provisional | Full | Show before that |
|---|---|---|---|---|
| Nightly RHR / ln RMSSD / resp rate | night 1 | 7 nights | 28 nights | raw values, coverage, population context, no colour |
| Readiness state | - | 7 passing nights | 28 | components only, "calibrating N/7" |
| RHR/HRV alerts, illness flag | - | 14 nights | 28 | nothing (no alerts while calibrating) |
| Day strain, zones, workout load, HRR60 | day 1 | - | HRmax learned after a hard session | "zones from age-estimated HRmax" |
| EWMA acute load | 7 days | 7 | 28 (chronic) | daily load bars only |
| Monotony / weekly strain | 7 days | 7 | 28 | - |
| Sleep duration/efficiency/WASO | night 1 | - | - | values; WASO/latency marked "rough" |
| Sleep need (personal) | - | 4 free nights | 4 weeks | assumed 7.5 h |
| Sleep debt | night 1 | 7 | 14 | "balance tonight" only |
| SRI | 6 days wear | 6 days | 14 | "needs N more days" |
| Midsleep SD, IS | 8 days | 8 | 14 | individual onset/offset times |
| Social jet lag | 2 weekends | 14 days | 28 | - |
| Cosinor (HR) | 3 days | 7 | 14 | hourly HR profile |
| IS/IV/M10/L5 | 7 days | 8 | 14 | hourly movement profile |
| VO2max range | night 1 | 14 nights (median) | after learned HRmax | range with ± error |
| Fitness age | as VO2max | 14 nights | - | percentile first |
| Skin temp deviation | after C2 | 7 nights | 28 | absolute nightly median, "unconfirmed field" |
| Steps | after C1 | day 1 | - | "motion counter (unconfirmed)" |
| Stress mode A flags | - | 20 still windows per hour band | 4 weeks | still-window HRV values, assessable % |
| Stress mode B | - | 14 days | 28 | nothing |
| Orthostatic response | test 1 | 5 tests | 14 tests | single result, no band |

## C. Unknowns that one cheap experiment would settle

| # | Unknown | Experiment | Sends a command? | Needs permission |
|---|---|---|---|---|
| C1 | Is u16@88 a step count? | Walk exactly 200 counted steps, then 500; also 2 min of arm-waving while seated (false steps?); sync; compare increments | No | No (just wear time) |
| C2 | Is u16@72 skin temperature (0.1 degC) and u16@15 a 1 degC board/ambient reading? | Strap off on a table 15 min (WRIST_OFF/ON events label it), then sensor-side in a closed hand 5 min, then back on; sync; watch both fields | No | No |
| C3 | Does RR arrive while still and awake (sitting, lying, standing)? | 10 min lying still, 10 min sitting still, 5 min standing still, each separated by 2 min walking; sync; RR coverage per block | No | No |
| C4 | Respiratory-rate accuracy of our RSA estimator | Lie still, breathe to a metronome at 6, 10 and 15 breaths/min for 3 min each; compare estimator output | No | No |
| C5 | True HRmax and peak-HR tracking | One supervised hard effort (e.g. hill repeats) only if the user is healthy and willing; optionally a chest strap for comparison | No | User's own health decision |
| C6 | Can 25 Hz bursts give a usable RMSSD? | Offline, existing data: bursts that occur during sleep with strap RR present; compare burst-derived beat intervals (with parabolic interpolation) vs strap RR for the same 40 s | No (existing data) | No |
| C7 | Sleep-latency proxy | User presses "lights out" for 7 nights; compare with first STILL state | No | No |
| C8 | Continuous beat timing by day (unlocks daytime HRV, workout HRV, stress mode E) | ENABLE_OPTICAL_DATA / TOGGLE_OPTICAL_MODE for 30 s supervised, then off; watch battery | **Yes** | **Yes, explicit user permission required**; persistence and battery cost unknown |
| C9 | Better motion (gyro) for steps/workout typing | TOGGLE_IMU_MODE (realtime, 0x33 packets) | **Yes** | **Yes**; never the HISTORICAL or PERSISTENT variants |
| C10 | Strap memory capacity | Let the trim pointer wrap (no command), or GET_DATA_RANGE (read command) | No / Yes | GET_DATA_RANGE needs permission |

## D. Glossary

- **RR interval**: time between consecutive heartbeats (ms). **RR coverage**: fraction of a
  window's time covered by clean RR intervals.
- **RMSSD / ln RMSSD**: root mean square of successive RR differences; its natural log
  (vagal HRV index, Task Force 1996 standard; Shaffer & Ginsberg 2017 overview).
- **Sleep4h / SleepFull / SleepStart / SleepEnd**: Nuuttila 2024 nocturnal segments (0.4, 6).
- **SWC**: smallest worthwhile change; here the band ± 0.5 x within-person SD.
- **CV**: coefficient of variation, SD/mean.
- **HRR (reserve)**: HRmax − HRrest; **HRr** fraction of it. **HRR60**: HR recovery in the first
  minute after exercise (different abbreviation context; spelled out in the UI).
- **TRIMP**: training impulse (Edwards zones, Banister exponential, Lucia threshold zones).
- **EWMA**: exponentially weighted moving average. **ACWR**: acute:chronic workload ratio.
- **Monotony**: weekly mean daily load / SD (Foster).
- **SRI**: Sleep Regularity Index. **IS / IV**: interdaily stability / intradaily variability.
  **M10 / L5**: most active 10 h / least active 5 h.
- **MESOR / amplitude / acrophase**: cosinor rhythm-adjusted mean, half the predictable range,
  time of the peak.
- **WASO**: wake after sleep onset. **SOL**: sleep onset latency.
- **VO2max**: maximal oxygen uptake (ml/kg/min).
- **RSA**: respiratory sinus arrhythmia (breathing-linked HR modulation).

## D2. Citations (all opened in this session; depth stated)

Depth: **abs** = abstract read; **full** = full text searched; **quoted** = the specific
numbers came from a second peer-reviewed paper quoting the original.

| Citation | Depth | What was taken |
|---|---|---|
| Alavi A, et al. Real-time alerting system for COVID-19 and other stress events using wearable data. Nat Med 2022;28:175-184. doi:10.1038/s41591-021-01593-2 | full | NightSignal: streaming median baseline, >= 4 bpm for 2 nights; 80 % sensitivity; specificity 87.7 %; other triggers |
| Altini M, Amft O. HRV4Training: large-scale longitudinal training load analysis... IEEE EMBC 2016:2610-2613. doi:10.1109/embc.2016.7591265 | abs | smartphone HR/HRV tracks self-reported load; HRV changes larger than HR |
| Altini M, Plews D. What is behind changes in resting HR and HRV? Sensors 2021;21:7932. doi:10.3390/s21237932 | full | effect sizes of training, alcohol, sickness; age/sex associations; HRV sensitive not specific |
| Belenky G, et al. Patterns of performance degradation and restoration during sleep restriction... J Sleep Res 2003;12:1-12. doi:10.1046/j.1365-2869.2003.00337.x | abs | incomplete recovery after 3 days of 8 h |
| Bellenger CR, et al. Monitoring athletic training status through autonomic HR regulation. Sports Med 2016;46:1461-1486. doi:10.1007/s40279-016-0484-2 | abs | HRV and HRR rise with adaptation and with overreaching (ambiguity) |
| Berryhill S, et al. Effect of wearables on sleep in healthy individuals... J Clin Sleep Med 2020;16:775-783. doi:10.5664/jcsm.8356 | abs | WHOOP vs PSG: duration bias 13.8 min; resp rate bias 1.8 %, precision 6.7 % |
| Brage S, et al. Branched equation modeling of simultaneous accelerometry and HR monitoring... J Appl Physiol 2004;96:343-351. doi:10.1152/japplphysiol.00703.2003 | abs | branched HR+movement logic; error figures |
| Buchheit M. Monitoring training status with HR measures: do all roads lead to Rome? Front Physiol 2014;5:73. doi:10.3389/fphys.2014.00073 | full | SWC and typical-error framework; ln rMSSD CV ~12 %, RHR ~10 %; saturation and ln rMSSD:RR ratio; interpretation matrix |
| Bull FC, et al. WHO 2020 guidelines on physical activity and sedentary behaviour. Br J Sports Med 2020;54:1451-1462. doi:10.1136/bjsports-2020-102955 | abs | 150-300 min moderate / 75-150 vigorous per week; no sedentary threshold |
| Castagna C, Krustrup P, Póvoas S. Estimation of VO2max using the HR ratio method in male recreational football players. Eur J Appl Physiol 2022;122:1421-1428. doi:10.1007/s00421-022-04928-0 | abs | k = 14.6 ± 2.6 in untrained men; 15 overestimates by ~2 |
| Charlton PH, et al. Breathing rate estimation from the ECG and PPG: a review. IEEE Rev Biomed Eng 2018;11:2-20. doi:10.1109/rbme.2017.2763681 | abs | algorithm structure and assessment framework |
| Chiu YW, et al. Day-to-day variation of HR, HRV and EE during FIFA 11+ and dynamic warm-up. 2022 (PMC8884869) | full | quotes Keytel equations (sex-coded form); Mifflin-St Jeor |
| Cole CR, et al. Heart-rate recovery immediately after exercise as a predictor of mortality. N Engl J Med 1999;341:1351-1357. doi:10.1056/nejm199910283411804 | abs | HRR definition; <= 12 bpm abnormal in clinical testing |
| Cornelissen G. Cosinor-based rhythmometry. Theor Biol Med Model 2014;11:16. doi:10.1186/1742-4682-11-16 | full | single-component cosinor model, F test, non-equidistant data |
| Cousins BEW, et al. Match and training load exposure and time-loss incidence in elite rugby union players. Front Physiol 2019 (PMC6877544) | full | EWMA formula with λ = 2/(N+1) (Williams 2017) |
| Coyle EF, González-Alonso J. Cardiovascular drift during prolonged exercise. Exerc Sport Sci Rev 2001;29:88-92. doi:10.1097/00003677-200104000-00009 | abs | drift concept (rising HR, falling stroke volume) |
| Fischer D, Klerman EB, Phillips AJK. Measuring sleep regularity. Sleep 2021;44:zsab103. doi:10.1093/sleep/zsab103 | abs | StDev/IS need > 1 week; SJL captures weekly variation |
| Flatt AA, Esco MR. Evaluating individual training adaptation with smartphone-derived HRV. J Strength Cond Res 2016;30:378-385. doi:10.1519/jsc.0000000000001095 | abs | falling ln rMSSD CV predicted adaptation (r = −0.74) |
| Foster C. Monitoring training in athletes with reference to overtraining syndrome. Med Sci Sports Exerc 1998;30:1164-1168. doi:10.1097/00005768-199807000-00023 | abs | monotony = mean/SD; strain = load x monotony; individual thresholds |
| Foster C, et al. A new approach to monitoring exercise training. J Strength Cond Res 2001;15:109-115 | abs | sRPE vs HR method agreement |
| Gellish RL, et al. Longitudinal modeling of the relationship between age and maximal HR. Med Sci Sports Exerc 2007;39:822-829. doi:10.1097/mss.0b013e31803349c6 | abs | HRmax = 207 − 0.7 x age |
| Gonçalves BS, et al. Nonparametric methods in actigraphy: an update. Sleep Sci 2014;7:158-164. doi:10.1016/j.slsci.2014.09.013 | full | IS, IV, M10, L5 definitions (verbal) |
| Herzig D, et al. Reproducibility of HRV is parameter and sleep stage dependent. Front Physiol 2017;8:1100. doi:10.3389/fphys.2017.01100 | full | SWS most reproducible; rRR algorithm finds SWS segments 87 % |
| Hirshkowitz M, et al. NSF's sleep time duration recommendations. Sleep Health 2015;1:40-43. doi:10.1016/j.sleh.2014.12.010 | abs | 7-9 h adults |
| Hsieh SS, et al. MVPA and light aerobic exercise... 2025 (PMC12678172) | full | second independent quote of Keytel coefficients (kJ to kcal /4.184) |
| Hulin BT, et al. The acute:chronic workload ratio predicts injury. Br J Sports Med 2016;50:231-236. doi:10.1136/bjsports-2015-094817 | abs | ACWR definition (1-week / 4-week) |
| Impellizzeri FM, et al. ACWR: conceptual issues and fundamental pitfalls. Int J Sports Physiol Perform 2020;15:907-913. doi:10.1123/ijspp.2019-0864 | abs | no evidence for ACWR use; ratio artefacts |
| Javaloyes A, et al. Training prescription guided by HRV in cycling. Int J Sports Physiol Perform 2019;14:23-32. doi:10.1123/ijspp.2018-0122 | abs | 4-week HRV baseline; HRV-guided benefits |
| Jean-Christophe H, et al. Effects of intensity distribution changes on performance and on training loads quantification. 2018 (PMC6135970) | full | Banister (0.64, 1.92) and Edwards zone weights written out |
| Keytel LR, et al. Prediction of energy expenditure from HR monitoring during submaximal exercise. J Sports Sci 2005;23:289-297. doi:10.1080/02640410470001730089 | abs (+quoted) | sample, calibration range 57-90 % HRmax, r = 0.857; coefficients via Chiu 2022 and Hsieh 2025 |
| Kim HG, et al. Stress and HRV: a meta-analysis and review. Psychiatry Investig 2018;15:235-245. doi:10.30773/pi.2017.08.17 | abs | stress lowers HF, raises LF |
| Kitamura S, et al. Estimating individual optimal sleep duration and potential sleep debt. Sci Rep 2016;6:35812. doi:10.1038/srep35812 | full | individual need varies; 1 h debt ~4 days to recover; rebound as indicator |
| Kiviniemi AM, et al. Endurance training guided individually by daily HRV. Eur J Appl Physiol 2007;101:743-751. doi:10.1007/s00421-007-0552-2 | abs | 10-day mean − SD rule; 2-day decrease rule |
| Leota J, et al. Dose-response relationship between evening exercise and sleep. Nat Commun 2025;16:3297. doi:10.1038/s41467-025-58271-x | full | >= 4 h rule; +3.9 / +9.4 bpm contrasts |
| Lipponen JA, Tarvainen MP. A robust algorithm for HRV time series artefact correction. J Med Eng Technol 2019;43:173-181. doi:10.1080/03091902.2019.1640306 | abs | artefact-correction performance |
| Loe H, et al. Aerobic capacity reference data in 3816 healthy men and women 20-90 years. PLoS One 2013;8:e64319. doi:10.1371/journal.pone.0064319 | full (Table 2) | VO2max and HRmax by age and sex |
| Lolli L, et al. Mathematical coupling causes spurious correlation within the conventional ACWR. Br J Sports Med 2019;53:921-922. doi:10.1136/bjsports-2017-098110 | title/record only (no abstract) | the coupling critique (named only) |
| Lucia A, et al. Tour de France versus Vuelta a España: which is harder? Med Sci Sports Exerc 2003;35:872-878. doi:10.1249/01.mss.0000064999.82036.b4 | abs | three-phase TRIMP structure (VT, RCP) |
| Manresa-Rocamora A, et al. HRV-guided training... meta-analysis. Int J Environ Res Public Health 2021;18:10299. doi:10.3390/ijerph181910299 | abs | SMD 0.50 vagal HRV; 0.20 VO2max/performance (n.s.) |
| Miller DJ, et al. Analyzing changes in respiratory rate to predict the risk of COVID-19 infection. medRxiv 2020. doi:10.1101/2020.06.18.20131417 | abs | 20 % before symptoms, 80 % by day 3 |
| Mishra T, et al. Pre-symptomatic detection of COVID-19 from smartwatch data. Nat Biomed Eng 2020;4:1208-1220. doi:10.1038/s41551-020-00640-6 | abs + full (methods via PMC page) | RHR definition (12 min zero steps), CuSum two-tier rule, 63 %, 0.66 alarms/month |
| Morton RH, Fitz-Clarke JR, Banister EW. Modeling human performance in running. J Appl Physiol 1990;69:1171-1177. doi:10.1152/jappl.1990.69.3.1171 | abs | fitness-fatigue model needs performance data |
| Natarajan A, Su H, Heneghan C. Assessment of physiological signs associated with COVID-19 measured using wearable devices. medRxiv 2020. doi:10.1101/2020.08.14.20175265 | abs | RR/HR up, HRV down; AUC 0.77 |
| Nes BM, et al. Estimating VO2peak from a nonexercise prediction model: the HUNT Study. Med Sci Sports Exerc 2011;43:2024-2030. doi:10.1249/mss.0b013e31821d3f6f | abs | needs waist and activity; SEE 5.70 men (not built) |
| Nes BM, et al. Age-predicted maximal heart rate in healthy subjects: the HUNT fitness study. Scand J Med Sci Sports 2013;23:697-704. doi:10.1111/j.1600-0838.2012.01445.x | abs | 211 − 0.64 x age, SEE 10.8 |
| Nes BM, et al. A simple nonexercise model of cardiorespiratory fitness predicts long-term mortality. Med Sci Sports Exerc 2014;46:1159-1165. doi:10.1249/mss.0000000000000219 | abs | per-MET mortality associations (motivation for fitness age) |
| Letnes JM, Nes BM, Wisløff U. Age-related decline in peak oxygen uptake: cross-sectional vs longitudinal findings. Int J Cardiol Cardiovasc Risk Prev 2023. doi:10.1016/j.ijcrp.2023.200171 | page summary | age alone explains 30-40 % of CRF variation; need for age-referenced data |
| Nuuttila OP, et al. Morning versus nocturnal HR and HRV responses to intensified training in recreational runners. 2024 (PMC11541970) | full | Sleep4h/SleepFull/SleepStart/SleepEnd definitions, CVs, orthostatic test values, "± 0.5 x within-individual SD" convention |
| Ohayon M, et al. NSF's sleep quality recommendations: first report. Sleep Health 2017;3:6-19. doi:10.1016/j.sleh.2016.11.006 | abs (thresholds only via secondary sources, conflicting) | indicators: latency, awakenings > 5 min, WASO, efficiency |
| Paluch AE, et al. Daily steps and all-cause mortality: meta-analysis of 15 cohorts. Lancet Public Health 2022;7:e219-e228. doi:10.1016/s2468-2667(21)00302-9 | abs | step quartiles and mortality |
| Phillips AJK, et al. Irregular sleep/wake patterns... Sci Rep 2017;7:3216. doi:10.1038/s41598-017-03171-4 | full | SRI definition and rescaling |
| Pietilä J, et al. Acute effect of alcohol intake on cardiovascular autonomic regulation during the first hours of sleep. JMIR Ment Health 2018;5:e23. doi:10.2196/mental.9519 | full | first-3-h window; dose-dependent effects |
| Plews DJ, et al. HRV in elite triathletes, is variation in variability the key...? Eur J Appl Physiol 2012. doi:10.1007/s00421-012-2354-4 | abs | 77-day case study; HRV variation |
| Plews DJ, et al. Training adaptation and HRV in elite endurance athletes. Sports Med 2013;43:773-781. doi:10.1007/s40279-013-0071-8 | abs | averaging, saturation, individual fingerprint |
| Plews DJ, et al. HRV and training-intensity distribution in elite rowers. Int J Sports Physiol Perform 2014;9:1026-1032. doi:10.1123/ijspp.2013-0497 | abs | weekly ln rMSSD vs intensity distribution |
| Quer G, et al. Wearable sensor data and self-reported symptoms for COVID-19 detection. Nat Med 2021;27:73-77. doi:10.1038/s41591-020-1123-x | abs | AUC 0.80 with sensors + symptoms |
| Radin JM, et al. Harnessing wearable device data to improve state-level real-time surveillance of ILI. Lancet Digit Health 2020;2:e85-e93. doi:10.1016/s2589-7500(19)30222-5 | abs | population-level only |
| Schäfer A, Kratky KW. Estimation of breathing rate from RSA. Ann Biomed Eng 2008;36:476-485. doi:10.1007/s10439-007-9428-1 | abs | good in young supine subjects for > 1 min |
| Shaffer F, Ginsberg JP. An overview of HRV metrics and norms. Front Public Health 2017;5:258. doi:10.3389/fpubh.2017.00258 | abs | norms not interchangeable across recording lengths |
| Shcherbina A, et al. Accuracy in wrist-worn, sensor-based measurements of HR and EE. J Pers Med 2017;7:3. doi:10.3390/jpm7020003 | abs | HR error highest walking; EE error > 20 % for all devices |
| Smarr BL, et al. Feasibility of continuous fever monitoring using wearable devices. Sci Rep 2020;10:21640. doi:10.1038/s41598-020-78355-6 | full | 31.2 ± 1.7 degC inter-individual; +0.63 degC; normalised max/min thresholds |
| Tanaka H, Monahan KD, Seals DR. Age-predicted maximal heart rate revisited. J Am Coll Cardiol 2001;37:153-156. doi:10.1016/s0735-1097(00)01054-8 | abs | 208 − 0.7 x age |
| Teixeira JE, et al. Monitoring accumulated training and match load in football: a systematic review. 2021 (PMC8068156) | full | TRIMP formula table (Edwards, Banister incl. 1.62 for women, Lucia k = 1-3); TRIMP vs sRPE correlations |
| Tremblay MS, et al. SBRN Terminology Consensus Project. Int J Behav Nutr Phys Act 2017;14:75. doi:10.1186/s12966-017-0525-8 | abs | sedentary vs stationary terminology |
| Tudor-Locke C, et al. How many steps/day are enough? For adults. Int J Behav Nutr Phys Act 2011;8:79. doi:10.1186/1479-5868-8-79 | abs | 4,000-18,000/day; 100 steps/min ≈ moderate |
| Uth N, et al. Estimation of VO2max from the ratio between HRmax and HRrest. Eur J Appl Physiol 2004;91:111-115. doi:10.1007/s00421-003-0988-y | abs | k = 15.3, SEE 2.7 / 4.7 |
| Van Dongen HP, et al. The cumulative cost of additional wakefulness. Sleep 2003;26:117-126. doi:10.1093/sleep/26.2.117 | abs | cumulative deficits at 4-6 h; unawareness |
| Van Someren EJ, et al. Bright light therapy... nonparametric methods. Chronobiol Int 1999;16:505-518. doi:10.3109/07420529908998724 | abs | nonparametric > cosinor for non-sinusoidal activity |
| Verkuil B, et al. Prolonged non-metabolic HRV reduction as a marker of psychological stress in daily life. Ann Behav Med 2016;50:704-714. doi:10.1007/s12160-016-9795-7 | abs | movement-calibrated RMSSD; 7.5-min periods |
| Vesterinen V, et al. Individual endurance training prescription with HRV. Med Sci Sports Exerc 2016;48:1347-1354. doi:10.1249/mss.0000000000000910 | abs | SWC-based daily decisions |
| Voutilainen A, Setti MO, Tuomainen TP. Estimating VO2max from the ratio of HRmax to HRrest in middle-aged men. World J Mens Health 2021;39:666-672. doi:10.5534/wjmh.200055 | abs | k ≈ 12 at ~50 y; −0.1/yr; BMI and smoking effects |
| Walch O, et al. Sleep stage prediction with raw acceleration and PPG HR. Sleep 2019;42:zsz180. doi:10.1093/sleep/zsz180 | abs | see staging doc |
| Waterhouse J, et al. Jet lag: trends and coping strategies. Lancet 2007;369:1117-1129. doi:10.1016/s0140-6736(07)60529-7 | abs | jet lag = body-clock misalignment |
| Watson NF, et al. Recommended amount of sleep for a healthy adult (AASM/SRS). Sleep 2015;38:843-844. doi:10.5665/sleep.4716 (also J Clin Sleep Med 2015;11:591-592) | full statement | ">= 7 h"; "> 9 h may be appropriate for young adults..." |
| Windred DP, et al. Sleep regularity is a stronger predictor of mortality risk than sleep duration. Sleep 2024;47:zsad253. doi:10.1093/sleep/zsad253 | full | SRI >= 120 h of pairs; UK Biobank distribution and mortality |
| Witting W, et al. Alterations in the circadian rest-activity rhythm in aging and Alzheimer's disease. Biol Psychiatry 1990;27:563-572. doi:10.1016/0006-3223(90)90523-5 | abs | origin of the nonparametric rest-activity variables |
| Wittmann M, et al. Social jetlag. Chronobiol Int 2006;23:497-509. doi:10.1080/07420520500545979 | abs | social jet lag concept |
| Hardware: TI TMP103 product page/datasheet summary; Analog Devices MAX30208 product page/datasheet summary (via search results) | product pages | 1 degC resolution (TMP103); ±0.1 degC 30-50 degC, 0.005 degC resolution (MAX30208) |

Named but not opened (do not cite as evidence): Karvonen 1957, Edwards 1993 book, Banister
1991, Williams 2017 letter (formula via Cousins 2019), Garber 2011 ACSM table, Freeman 2011
consensus, Task Force 1996 (record only, no abstract), Roenneberg MCTQ MSFsc.
