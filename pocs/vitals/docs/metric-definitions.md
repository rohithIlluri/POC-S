# Metric definitions and verification

Every number the app shows, how it is computed, and what has been checked. "Independent" means
recomputed from the raw strap records (or the stored 1 Hz series) with a separate script that shares no code
with vitals. A metric is only called **verified** when the independent number agrees with the app's.
Status date: 2026-10-22, one real night (21 to 22 Oct) plus two mornings of activity.

Algorithm versions: `ingest.SummaryVersion` stamps every cached day summary. A cached summary from another
version is recomputed, so a method change can never leave old numbers on screen. History: 1 first release;
2 RMSSD differences adjacent normal beats only; 3 the night is the detected sleep period.

## Data path (applies to everything below)

| Step | Rule | Known limit |
|---|---|---|
| Records | version 24 / kind 5, ~1.04 per second; HR at byte 17, RR count at 18, up to 4 RR (u16 ms) from 19 | other 0x2F kinds are stored raw and never read as HR (they once overwrote real samples) |
| Samples | keyed by whole second; a same-second pair keeps the later record | **3.9% of RR intervals are lost** (27,050 present, 26,004 kept, measured over one night); fixed by the planned signals store with the sub-second field |
| RR runs | a run breaks on a gap over 3 s or on a record with no RR | conservative: yields about 7% fewer pairs than a looser rule, but never joins beats that were not adjacent |

## Metrics

| Metric | Definition (as implemented) | Verification | Status |
|---|---|---|---|
| **Resting heart rate** (night) | lowest 5-minute **mean** HR inside the detected sleep period; a 5-minute bucket needs at least 120 samples | independent mean 58.3 bpm = app 58.3; the 5-minute **median** is 57.0 (a different, equally valid definition; the app uses the mean everywhere so the two cards can never disagree) | verified |
| **HRV (RMSSD)** | root mean square of successive differences between **adjacent** normal beats, over the 4 hours starting 30 minutes after sleep onset (Nuuttila 2024 window; Task Force 1996 adjacency). Artifacts: interval outside 300 to 2000 ms, more than 30% from the run's median, or more than 20% from the previous beat; an artifact breaks the chain on both sides | independent 39.8 ms from 13,144 pairs = app 39.8 ms from 12,193 pairs (RMSSD agrees; the pair count differs only because of the by-second key and the conservative run rule above) | verified |
| **ln RMSSD** | natural log of the above | follows from RMSSD | verified |
| **Respiratory rate** | respiratory sinus arrhythmia from RR windows, median over runs | reproduced by a second method on 25 Oct (2-minute windows, 4 Hz interpolated RR, Welch spectrum, peak 3x the band median): 16.5 vs the app's 17.1 and 15.5 vs 15.6 per minute on two nights. The estimator scans in 0.3 breaths/min steps. Not checked against a reference such as a breathing belt | **reproduced by a second method, not validated** |
| **Day strain** | Edwards TRIMP (weights 1 to 5) over minutes in five zones that start at **40% of heart-rate reserve** (resting HR to max HR; the lower edge of moderate intensity, ACSM), mapped to 0 to 21 by 21 x (1 - e^(-load/200)); max HR = Tanaka 208 - 0.7 x age; resting HR is last night's, else the day's lowest 5-minute mean, and only if it is at most 60% of max HR (otherwise zones fall back to 50 to 100% of max HR). Until 25 Oct the zones started at 50% of max HR (94 bpm), which counted ordinary seated heart rates as training and scored easy days 15 to 20 | independent recomputation 25 Oct: load 133 vs app 133, strain 10.2 vs 10.2 (and 405/405, 18.2/18.2 for 23 Oct). The mapping and the 40% floor are our own choices; the scale is not comparable with other apps | arithmetic verified; scale is a design |
| **Raised while still** | minutes whose mean HR is in a strain zone (40% of reserve or more) while the minute's median wrist movement is under 0.06, joined across gaps of up to 3 minutes, reported when at least 10 minutes long; also how many strain points those minutes carry | found 41 minutes of 125 to 133 bpm with median movement 0.047 on 25 Oct against 0.02 on calm minutes; the 0.06 threshold comes from earlier readings of the movement value, not a counted walk, so a slow walk may be called still | **heuristic**. The band cannot tell nicotine, caffeine, stress, heat or illness from cycling or lifting, so nothing is subtracted from strain; tags (below) let the wearer say which |
| **Tag response** | for a tag, mean HR in the 30 minutes before against the highest 5-minute mean HR in the 90 minutes after (a bucket needs 2 minutes of data); averaged per kind only over tags with no other tag within 90 minutes | tested on synthetic heart rate (rise of 18 bpm, peak 10 minutes in); no real tags yet | **an association in one person's data, not a cause**; reliable only after weeks of tags |
| **Sleep period (motion)** | van Hees 2015 sustained inactivity (5 degrees over 5 min) inside the van Hees 2018 HDCZA window, from the gravity vector | reproduced by the decoding agent from raw records; disagrees with the strap's own label by 1.2 h | estimate |
| **Strap's own sleep state** (byte 80, high nibble; live evidence it is motion-only: it said SLEEP for 5 min today while you sat still and awake) | a motion-only rule run on the strap, once per 30-record epoch: a record is "moving" when its movement value is above 0.03; it enters SLEEP only after a 900-record (about 14.4 min) window is about 98% still, and leaves it only when more than half of a 150-record (about 2.4 min) window moved. It does not use heart rate and it ignores short wakes (Round 12; reproduces all 8 logged transitions) | I re-derived the onset on the real night: last movement 23:32:30, state SLEEP at 23:41:54 (9.4 min later, 98.1% still in the preceding 900 records); only 3.1% of records inside the sleep stretch exceed 0.03 | verified as a description of the strap's rule. It is **not** a measurement of sleep: it lags onset by design and counts brief wakes as sleep, which is why it reads 6.5 h against our 5.3 to 6.3 h |
| **Skin temperature** (u16 at byte 72, tenths of a degree C) | read from the record; not yet shown or baselined | strap-off test 2026-10-22: 33.3 C on the wrist, cooled to 27.6 C in 15 min off the wrist, rewarmed to 29.0 C in 31 s after re-wear | **confirmed as a temperature**; a nightly deviation metric needs about 7 nights of baseline |
| **Not recorded time** | gaps over 10 s between samples within the day (the strap stops recording off the wrist, record numbers stay continuous) | strap-off test: 15.1 min gap, exactly the time it sat on the table | verified |
| **Blood oxygen (on-strap SpO2)** | byte 82 during SLEEP only, in a 30-record measurement window every ~1,200 records (about 19 min); about half the window's records hold 70 to 100, the rest are status codes | night values: n = 311, median 96, middle half 94 to 97, 5th percentile 86, minimum 70 (the low tail is probably status codes or artifacts); 0 of 13,844 awake records hold such a value | **experimental, not shown**: no oximeter reference yet |
| **RR availability** | byte 28 bits 5 to 6 is a 2-bit signal-quality gate; the strap withholds RR when quality is poor | RR present in 86% / 47% / 12% / 10% of records at quality 0 / 1 / 2 / 3 (my count; the decoding agent reported 82% and 5% at the ends, the ordering agrees) | verified: no extra HRV can be recovered from these records while awake; only raw optical data could add beats |
| **Sleep stages** | rule-based, 30 s epochs, ours and unvalidated | no reference (no polysomnography); two physiology checks fail | **estimate, low confidence** |
| **Battery** | the strap's own "SOC report" console lines; "charging" when the 6 h least-squares slope is rising; hours left = level / the faster of the 6 h drain and the 75th percentile of the hourly drain over the last 24 h (falling hours only). Until 25 Oct it used the 6 h slope alone, which said 39 h at 18% after a stretch off the wrist, where the band drains about a fifth as fast | level matches the strap's event 3 payload; drain about 1.0 to 1.2 points an hour worn and about 0.2 off the wrist, from the series 23 to 25 Oct | level verified; hours left is an estimate |
| **VO2max** | Uth (max HR / resting HR) | crude (error about 4.7 ml/kg/min); research advises using the full-night mean HR as resting HR, not the lowest | estimate |

## What changed today, and why it matters

- **HRV read about 7% high** because the old code removed an artifact and then differenced the beats either side of it,
  which are not adjacent. Fixed; a test fails on the old method (17.1 ms on data whose true value is 10.0).
- **The "night" was a fixed 22:00 to 08:00** "until sleep detection exists". HRV moved about 5% depending on the window
  (42 ms over 22:00 to 08:00, 39.7 over the in-bed hours, 39.8 over the recommended 4 hours). The night is now the
  detected sleep period, falling back to the old window only when no sleep is found, and the summary says which it used.
- **Two resting-HR numbers (58 and 57)** are now one.

- **Strain was inflated** (25 Oct). The zones started at 50% of max HR (94 bpm). A day of desk work scored 18.7 of 21 with the wearer reporting an easy day. Zones now start at 40% of heart-rate reserve; the same days score 6.5, 18.2, 11.1 and 10.2.
- **A short sleep is not a night** (25 Oct). The night of 23 to 24 Oct had 2 hours of detected sleep inside a window that began at 17:30, and reported a resting HR of 74 and HRV of 52.6 ms that were the heart awake. A day with under 3 hours of detected sleep now has no night readings and does not feed recovery.
- **The charging hour was dropped** (25 Oct): the strap writes version-24 / kind-7 records while on the charger, with the same fields as kind 5 (gravity length 1.02, RR x HR / 60000 = 0.999), and the decoder ignored them. Bracketed to the second by events 7 and 8 (charging on, off, by WHOOP's numbering; not confirmed here). The temperature field reads about 40 C there and is not shown.
- **The time index double-counted** (25 Oct): about 7 minutes of records stamped with the wrong time (the strap's clock read 9 hours behind for a few minutes) widened one minute's range over tens of thousands of records, so any wide window counted every record twice. Index ranges now stay separate when record numbers are far apart.

## Known gaps (do not trust these yet)

1. Respiratory rate agrees with a second method but has not been checked against a breathing reference.
2. Sleep stage totals and the three sleep durations (6h 16m staged, 5h 20m motion, 6h 31m strap) cannot be validated without
   a reference night; the 12-minute onset difference between our method (23:29) and the strap's state (23:41) is now explained (the strap needs about 14 minutes of stillness before it reports sleep), but which onset is closer to true sleep onset still needs a reference.
3. ~~The 3.9% RR loss from the by-second key~~ fixed 25 Oct: samples are keyed by the record's exact time, and a live sample beside a downloaded one is no longer counted twice (it was: 91% of live samples duplicated downloaded ones, about 7,300 beats on the first days).
4. `ingest.Sleep` scans every raw record on each call (116 ms now, linear in database size): it needs a time index before
   the database holds weeks of data.
5. The day-strain scale mapping (Edwards to 0 to 21) is our own choice and not comparable with any other app's strain.
6. The steps counter is decoded but unconfirmed (needs a counted-steps walk). Skin temperature is confirmed but not yet shown.
7. **Sleep onset from stillness is unreliable.** The strap called a still, awake desk session SLEEP, and our own motion method uses the same signal. Our staging uses heart rate to separate wake from sleep, but onset can still be too early; a bedtime/wake diary is the cheapest ground truth.
