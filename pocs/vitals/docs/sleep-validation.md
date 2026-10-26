# Sleep stage validation, Phase A (open PSG-labelled data)

Status: Phase A complete (2026-10-22). Phase B (a reference on the user's own strap) not started.
Code and data: `~/whoop-study/sleep-lab/` (outside git; `sh ~/whoop-study/sleep-lab/code/run_all.sh`
reproduces every number). The rule for each section: numbers here were computed by those scripts;
nothing is copied from a paper unless a paper is cited next to it.

## Plain-language summary

**The question.** vitals shows a hypnogram (awake, light, deep, REM) made by hand-written rules
that had never been checked against a sleep lab. Can a heart-rate + motion stager do better, and
how far can its output be trusted?

**What was done.** Two open, PSG- or EEG-labelled datasets were used: Walch 2019 (31 people, one
lab night each, Apple Watch) and Song 2026 (47 people, 252 nights, Apple Watch with an EEG
headband as the reference). The rules in `stages.go` were ported to Python (the port gives
**identical** output to the Go code on all 30 nights), and compared with simple baselines and a
small learned model, using only signals the WHOOP strap also has (no beat-to-beat intervals, which
these datasets lack). The protocol and the pass/fail rule were written down before any result was
seen (section 1).

**Results, in one line each** (Cohen's kappa: 0 = chance, 1 = perfect; 4 stages).
- Our current rules: kappa **0.27** (95% CI 0.22-0.32) for 4 stages, 0.40 for wake/NREM/REM,
  0.36 for sleep/wake. They catch 41% of the awake epochs and 92% of the sleep epochs. Clearly
  better than chance, about the level of the weakest commercial watches in Miller 2022.
- The learned model (gradient boosting + HMM smoothing): kappa **0.38** (0.33-0.43), 0.45 and 0.44.
  It beats the rules by **+0.11** kappa (95% CI +0.06 to +0.18), which meets the pre-registered
  criterion. On the second dataset, which was never used for training, its heart-rate-only
  version held up (0.39-0.40; the motion files could not be downloaded in time). A
  "night-normalised" version (section 1.8) is slightly better (0.40 on both datasets).
- For comparison, published commercial wrist devices against PSG: kappa about 0.20-0.52 for
  4 stages (WHOOP 0.44-0.47, Oura 0.43). **Nobody's wrist stager is reliable epoch by epoch.**
- Weak spot for every method: telling quiet wake from sleep, and light from deep. The learned
  model over-counts deep sleep by about 15-30 min and REM by about 10-40 min per night
  (depending on dataset and variant); the rules under-count both slightly but miss most deep epochs.

**Does it transfer to the strap? Not yet shown.** The strap's heart rate is noisier than the Apple
Watch's (its 5-minute HR spread is about 1.5 times larger), and on the one real strap night the
learned model (heart-rate-only version; the motion version could not be run there) called
35-43% of sleep REM and 18-31% deep, which is not believable for a healthy adult. So the learned model is an
artefact to test, not something to ship. The rules are also unproven on the strap.

**What the label should say.** The proposal (section 8): today's rules earn "low", now backed by a
measured number on open data. "Moderate" needs at least 5 nights of the strap against an EEG
headband. "High" needs 14+ nights with 4-stage kappa >= 0.45, i.e. as good as the best
commercial wrist devices. Even "high" will never mean "as good as a sleep lab".

**What to do next (Phase B).** Wear the strap together with a Muse S EEG headband (about $475;
kappa 0.76 against lab PSG in an independent study) for 14 nights (10 at least), with a tap mark
for clock alignment at lights-out and wake. That pins the 4-stage kappa to about +/-0.06-0.08 and
the sleep-time bias to about +/-22 min (section 9).

## 1. Pre-registered protocol (written 2026-10-22, before any model was run or any held-out result was seen)

Sections 1.1-1.4 were fixed before the first evaluation and have not been changed since. When
they were written, only file formats and checksums had been looked at (no labels tabulated, no
features computed). Sections 1.5-1.8 are dated addenda. Each was written before the analysis it
governs, and each says what prompted it; 1.7 and 1.8 were prompted by Walch results and are
post hoc with respect to Walch.

### 1.1 Data
- **Primary: Walch et al., PhysioNet `sleep-accel` 1.0.0** (31 subjects, one PSG night each, Apple
  Watch raw acceleration and PPG heart rate, PSG stages 0 wake, 1 N1, 2 N2, 3 N3, 5 REM).
  Epochs are the PSG's 30 s epochs. Epochs labelled anything other than {0,1,2,3,5} (e.g. -1)
  are excluded from scoring. Label sets: 4-class wake / light (N1+N2) / deep (N3) / REM;
  3-class wake / NREM / REM; 2-class wake / sleep.
- **Secondary (external test, exploratory): Song et al., PhysioNet `bidsleep-dataset` 1.0.1**
  (47 subjects, 3-7 nights each, Apple Watch instantaneous HR at about 0.2 Hz + accelerometer;
  labels from a Dreem 2 EEG headband, `expert_label`, 0 wake, 1 N1, 2 N2, 3 N3, 4 REM, 5 unknown
  (excluded)). PhysioNet serves it at about 35 kB/s per connection and the motion files are
  about 100 MB per night (26 GB in total), so the full set cannot be downloaded in this session.
  Decided before looking: (B1) HR + labels are downloaded for **all** nights and used for an
  HR-and-time-only external test; (B2) motion is downloaded for the **first night of each
  subject in subject-ID order**, and every night whose motion file has finished downloading when
  the Walch analysis is complete is used for a full-feature external test. Selection is by file
  order, not by content. Models for Song are trained on **all** Walch subjects only (Song is
  never used for training or tuning). Dreem 2 is not PSG; results on it are "agreement with an
  EEG headband".
- **DREAMT** is restricted access and is not used.
- Walch and Song data are not redistributed: they live under `~/whoop-study/sleep-lab/data/`,
  outside the git repository.

### 1.2 Features (restricted to what the WHOOP 4.0 strap provides)
The strap gives a gravity vector at about 1 Hz, a movement scalar of unknown unit, HR at about
1 Hz, RR intervals when still, skin temperature and its own motion-only sleep state. To keep the
result transferable:
- **Motion (primary)** is computed ONLY from a 1 Hz gravity vector: the Apple Watch acceleration is
  averaged per second (this is the closest analogue of the strap's per-record gravity vector).
  Per second: arm angle z = atan(az / sqrt(ax^2 + ay^2)) (van Hees 2015) and the gravity change
  |g(t) - g(t-1)| (vector norm, g). Per epoch: mean gravity change, angle range, and the share of
  "still" 5-second blocks in centred 5-min and 15-min windows, where a 5 s block is still when its
  mean angle differs from the previous block's by <= 5 degrees (the van Hees 2015 threshold),
  plus log of the mean gravity change over centred 5-min and 15-min windows.
- **Motion (secondary, not transferable without calibration)**: a high-frequency activity value,
  the per-second SD of |a| from the raw samples, as a stand-in for the strap's movement scalar.
  Used only in a labelled variant model.
- **Heart rate**: interpolated linearly to 1 Hz (gaps > 60 s left missing), then per epoch: mean;
  night z-score (median / MAD over the recording); percentile within the night; deviation from a
  centred 10-min rolling median; slope over a centred 5-min window; SD over centred 5-min and
  10-min windows; and the Walch 2019 feature (difference-of-Gaussians filter sigma 120 s and 600 s,
  then SD over a centred 10-min window), normalised per night.
- **Position in the night**: hours since, and fraction of the span between, the start and end of
  the motion-only sleep period found by van Hees 2018 HDCZA on the per-second angle (what the strap
  can compute). PSG start / lights-out times are never used as features.
- Not available here and not emulated: RR intervals (so RMSSD and RR-derived breathing), the
  strap's movement scalar (only its stand-in above), the strap's sleep state, skin temperature,
  SpO2.

### 1.3 Methods (all scored with the same protocol)
- **(a1) Trivial**: always light (4-class), always NREM (3-class), always sleep (2-class).
- **(a2) Motion-only rule**: van Hees 2015 sustained inactivity (no 5 s angle change > 5 degrees
  for >= 5 min) = sleep, else wake; every sleep epoch is "light" / "NREM".
- **(b) Our current rules**: a line-by-line Python port of `internal/science/stages.go`
  (`StageNight`, default options, time prior 0.25) and of `SleepPeriod` in `sleep.go`, fed with
  1 Hz samples (interpolated HR, per-second gravity, the secondary activity value as `Movement`;
  the rule only uses movement relative to 4 x the night's median, so its unit does not matter).
  RR is absent, so the rule runs on its documented "no RR" path. Epochs it does not score
  (no data, outside its span) count as wake. Every other deviation is listed in the results.
- **(c) Learned**: L2 logistic regression and gradient boosting (scikit-learn
  `HistGradientBoostingClassifier`) on the primary features, each followed by HMM smoothing
  (Viterbi with emissions = posterior / training class prior, transition matrix and initial
  distribution counted from the training subjects' PSG labels; cf. Kortelainen 2010, whose
  stager used an HMM). Also reported: the same models unsmoothed, with a 5-epoch median filter,
  with the secondary activity feature, and HR+time only. Hyper-parameters: chosen by an inner
  5-fold GroupKFold on the training subjects only, by mean per-night 4-class kappa, from the grid
  LR C in {0.01, 0.1, 1}; GB max_iter in {100, 300}, learning_rate 0.05, max_depth 3,
  l2_regularization 1.0. Separate models are trained for 4-, 3- and 2-class targets.
  **Primary learned model: gradient boosting + HMM, primary features.**

### 1.4 Evaluation
- Leave-one-subject-out (LOSO) on Walch: 31 folds, each subject's night is scored by a model that
  never saw that subject. Song: train on all Walch, test on Song, split by subject by construction.
- Seeds: numpy / scikit-learn random_state 20261022 everywhere.
- Metrics per method and label set: Cohen's kappa and accuracy (pooled over all epochs, and per
  night with median and range); per-stage precision, recall, F1; confusion matrix; wake
  sensitivity (wake epochs scored wake) and specificity (sleep epochs scored sleep), as in
  Chinoy 2021 the "sensitivity" for sleep is also given; total sleep time (TST), deep and REM
  minutes per night: bias (method minus PSG), SD, 95% limits of agreement (bias +/- 1.96 SD).
- Uncertainty: 95% percentile bootstrap over subjects (2000 resamples, seed 20261022) for the
  mean per-night kappa and for paired differences between methods.
- **Primary comparison (decides task 7)**: mean per-night 4-class kappa of the primary learned
  model minus that of our current rules. **The learned model "beats" the rules only if the
  paired 95% bootstrap CI of this difference lies entirely above 0**, AND it is not worse on
  sleep/wake (paired CI of the 2-class kappa difference has its lower bound above -0.05).
  If not met, no model is exported.
- **Literature reference points (stated before the run)**: published 4-stage wrist
  HR+motion results are kappa about 0.4-0.5 (Miller 2020 WHOOP 0.47; Miller 2022 0.20-0.52;
  Beattie 2017 0.52); Walch 2019 itself reached wake/NREM/REM kappa about 0.2-0.3 on this
  dataset (different protocol: Monte Carlo splits, wake threshold fixed). We expect our
  4-class kappa to be BELOW the commercial devices (no RR, ~0.2 Hz HR, 31 subjects).
- Confidence-tier thresholds (section 7) are set after seeing the results by design, from the
  measured numbers and the literature; they are a proposal, not a test.

### 1.5 Addendum, 2026-10-22: data-handling decisions after the data-quality pass, before any model was run
The quality pass (section 2) showed three things the protocol did not foresee. Decided before
any feature or model was computed:
1. **Scored span.** Only epochs between the first and last moments where BOTH acceleration and
   heart rate exist are scored (the Walch paper also cropped to valid data). Inside that span,
   epochs with missing sensor data are still scored (a method that cannot score them counts as
   wake).
2. **Subject 7749105 is excluded**: its watch data stop 67 minutes into an 8-hour PSG (13.5 %
   acceleration coverage, 82 heart-rate gaps over 60 s). 30 subjects remain.
3. **Label code 4** (undefined on the dataset page) appears in 3 subjects (5383425: 190 epochs,
   8258170: 83, 9618981: 83). Under the pre-registered rule these epochs are **excluded** (primary
   analysis). Code 4 is most likely R&K stage 4 (slow-wave sleep), so a **sensitivity analysis**
   maps 4 to N3 and is reported separately.
4. Acceleration was sampled at 10 Hz for two subjects (5383425, 8258170) and 38-66 Hz for the
   rest. The primary motion features use per-second means, so they are rate-independent; the
   secondary activity value (per-second SD of |a|) is not, which is one more reason it is secondary.
5. Only about 0.2-0.6 h of acceleration precede PSG start, so the HDCZA sleep period is found on
   the PSG night plus that margin (not a noon-to-noon day as in `sleep.go`); its percentile
   threshold therefore comes from a mostly-asleep span. Listed again as a deviation in section 5.

### 1.6 Addendum, 2026-10-22: Song handling, fixed before any Song night was scored
1. A Song night is scored only where heart rate (and motion, for B2) overlaps the labelled
   period; nights with **less than 4 h** of scored epochs (known label and heart rate) are
   excluded. Unknown labels (code 5) are excluded epoch by epoch.
2. B1 has no motion, so the HDCZA window (used for the time features) cannot be computed. For B1
   ONLY, a separate HR+time model is trained on Walch with the time features measured from the
   first to the last scored epoch (in both Walch training and Song testing), with the same
   nested hyper-parameter choice. This is a forced deviation; B1 tells us whether the
   heart-rate stage signal transfers across cohorts, not how the full stager behaves.
3. Song nights are not independent within a subject. Song uncertainty is a bootstrap over
   subjects (all of a subject's nights move together).

### 1.7 Addendum, 2026-10-22: a follow-up question raised by the Walch results, registered before any Song night was scored
On Walch, the pre-registered primary model (gradient boosting + HMM) passed the primary
criterion, but the unsmoothed gradient-boosting output had a slightly higher 4-class kappa and
much smaller deep/REM minute biases (the HMM's posterior / prior emissions push epochs into the
rarer classes). Choosing the unsmoothed variant from those Walch numbers would be selection on
the test folds, so it is NOT adopted from Walch. Instead, on Song (not yet scored) the same
models are applied with all three outputs (unsmoothed, 5-epoch median filter, HMM), and the
question "is the unsmoothed output at least as good in 4-class kappa (paired subject-bootstrap
CI of unsmoothed minus HMM has its lower bound above -0.02) and smaller in absolute deep and
REM minute bias?" is answered there. The primary artefact stays the pre-registered GB + HMM
unless Song answers yes.

### 1.8 Addendum, 2026-10-22: a transfer-robust feature variant (post hoc idea, rule fixed before it was evaluated)
Applied to one real strap night (no labels), the HR+time model called 43 % of sleep REM.
The strap's 5-min HR SD is about 1.5 x the Apple Watch's (section 6), so features in absolute
bpm do not transfer. Variant "norm": the same model class with every scale-dependent feature
made relative to the night (motion logs minus the night median; HR deviation and slope divided
by the night's robust HR scale; HR SDs divided by the night's median SD; absolute mean HR
dropped). Rule fixed now: "norm" replaces the primary features **in the exported artefact
only if** its 4-class mean per-night kappa is within 0.03 of the primary's on Walch LOSO AND
(HR+time version) within 0.03 on Song B1. It does not change the primary comparison in 1.4,
which was decided on the pre-registered features.

## 2. Data provenance, licences, quality

| | Walch (primary) | Song (external) | DREAMT (not used) |
|---|---|---|---|
| Source | PhysioNet `sleep-accel` 1.0.0, doi:10.13026/hmhs-py35; paper Walch et al., *Sleep* 2019;42:zsz180 | PhysioNet `bidsleep-dataset` 1.0.1, doi:10.13026/rees-1092; paper Song et al., *IEEE TBME* 2025, doi:10.1109/TBME.2025.3612158 | PhysioNet `dreamt`, **restricted** access; not requested |
| Licence | Open Data Commons Attribution 1.0 | Open Data Commons Attribution 1.0 | credentialed |
| Also cite | Pollard et al. 2026, *Nature Health*, doi:10.1038/s44360-026-00096-z (PhysioNet) | same | |
| Reference | in-lab PSG, AASM, RPSGT | Dreem 2 EEG headband, AASM, expert-corrected (`expert_label`) | PSG |
| Wearable | Apple Watch: raw acceleration (10-66 Hz here), PPG HR about every 5 s | Apple Watch: HR about 0.2 Hz (HealthKit), accelerometer | Empatica E4: BVP (beat intervals), skin temperature, EDA, acceleration |
| What it would add | | | beat intervals (HRV, RR-derived breathing) and skin temperature, the two strap signals the open sets lack |
| Downloaded | all 124 files, SHA-256 verified (AWS open bucket) | `hr.csv` + `labels.mat` for all 253 nights, SHA-256 verified (3 interrupted downloads were caught by the checksum and re-fetched before the final run); motion: 0 of 47 first nights completed (PhysioNet served about 35 kB/s per connection; 26 GB in total) | - |

Licence terms are met by citing the three references above. The data stay in
`~/whoop-study/sleep-lab/data/` and are never committed or redistributed.

**Walch quality.** 31 subjects; **1 excluded** (7749105: watch data stop 67 min into an 8-h PSG).
30 subjects, 26,169 epochs inside the valid span, **25,390 scored** (excluded: 423 with label -1, 356
with label 4, see 1.5). Scored night length median 7.9 h (3.5-8.2 h; five nights are 3.5-4.7 h
because the watch battery died). Label balance (4-class): wake 2,180 (8.6%), light 14,353 (56.5%),
deep 3,196 (12.6%), REM 5,661 (22.3%). Heart rate missing in 33 epochs, gravity in 347. Two
subjects were recorded at 10 Hz (5383425, 8258170).

**Song quality.** 253 nights; **1 excluded** (Bidslab63/3, 3.7 h scored < 4 h). 252 nights, 47
subjects, scored night length median 6.9 h (4.85-10.0 h). Labels: wake 23,773, N1 15,368, N2 80,740,
N3 39,790, REM 55,700, unknown 2,186 (excluded). Median HR spacing 5.0 s; 3 nights have more than 10 HR gaps over 60 s.
Deep sleep is more common in Song (79 min per night on average, vs 53 min in Walch): Dreem
scoring, a different cohort, or both.

## 3. Our current rules, ported (task 3b)

`rules_port.py` is a line-by-line port of `SleepPeriod` (sleep.go) and `StageNight` (stages.go,
default options, time prior 0.25). To prove the port, the Go files were copied verbatim (with
`clamp` from science.go) into `~/whoop-study/sleep-lab/gocheck/` and run on the **same** input
files: the HDCZA window was identical on **30/30** nights and the stage on **27,324/27,324** epochs.

Deviations forced by the data (all inputs, none in the logic):
1. **No RR** in either dataset: RMSSD is always missing, so the REM score uses heart rate alone
   (the code's documented no-RR path; on the strap it would also use RMSSD). The rules were
   therefore tested in a handicapped mode; their real-strap accuracy could be higher or lower.
2. **Heart rate**: Apple's ~0.2 Hz PPG HR, linearly interpolated to 1 Hz (gaps > 60 s left empty)
   and rounded to integers, instead of the strap's native 1 Hz.
3. **Movement**: the per-second SD of |a| stands in for the strap's movement value. The rule only
   uses it relative to 4 x the night's median, so its unit does not matter, but its distribution
   shape is not the strap's (section 6).
4. **Gravity**: the per-second mean of raw acceleration; the Apple Watch z axis is perpendicular to
   the face (the strap's axis is unknown, sleep.go notes the window moved < 2 min between axes).
5. **HDCZA window** found on the PSG night plus 0.2-0.6 h before it, not a noon-to-noon day. On 4
   nights the window ended hours before lights-on, and the rule scores everything after
   window + 30 min as wake. Sensitivity check ("rules, span window": the window set to the
   recording): 4-class kappa unchanged (+0.006, CI -0.016 to +0.031), wake sensitivity 0.41 -> 0.26,
   TST bias -9 -> +20 min.
6. Strap state unknown (only used for reporting); epochs the rule does not score count as wake.

## 4. Results on Walch, leave-one-subject-out (30 nights)

Kappa: pooled over all epochs / **mean per night [95% subject-bootstrap CI]** / median per night
(range). Wake and sleep sensitivity: share of PSG-wake epochs scored wake, and of PSG-sleep epochs
scored sleep (Chinoy 2021 calls the first "specificity"); for learned models from the separately
trained 2-class model. TST = total sleep time, minutes, method minus PSG, bias (95% limits of
agreement).

| Method | 4-class kappa | 4-cl. acc | 3-class kappa | 2-class kappa | Wake sens. | Sleep sens. | TST bias (LoA) |
|---|---|---|---|---|---|---|---|
| Always light / NREM / sleep | 0 | 0.57 | 0 | 0 | 0.00 | 1.00 | +36 (+2, +71) |
| van Hees 2015 inactivity, whole night | 0.10 / **0.10** [0.07, 0.12] | 0.55 | 0.17 [0.13, 0.21] | 0.34 [0.27, 0.41] | 0.48 | 0.91 | -16 (-89, +58) |
| van Hees 2015 inside HDCZA (what vitals ships as "asleep") | 0.10 / **0.09** [0.07, 0.12] | 0.54 | 0.16 [0.12, 0.21] | 0.34 [0.26, 0.42] | 0.54 | 0.87 | -33 (-156, +90) |
| **Our rules** (stages.go port) | 0.29 / **0.27** [0.22, 0.32] / 0.27 (-0.05-0.53) | 0.57 | 0.40 [0.34, 0.46] | 0.36 [0.29, 0.42] | 0.41 | 0.92 | -9 (-137, +119) |
| Our rules, span window (sensitivity) | 0.30 / 0.28 [0.22, 0.32] | 0.59 | 0.41 [0.36, 0.46] | 0.32 [0.28, 0.35] | 0.26 | 0.98 | +20 (-16, +56) |
| Logistic regression + HMM | 0.36 / **0.34** [0.29, 0.39] / 0.36 (-0.06-0.59) | 0.55 | 0.41 [0.35, 0.47] | 0.44 [0.38, 0.51] | 0.66 | 0.90 | -10 (-63, +42) |
| GB, unsmoothed | 0.41 / 0.40 [0.36, 0.45] | 0.67 | 0.48 [0.43, 0.53] | 0.54 [0.48, 0.60] | 0.49 | 0.98 | +9 (-34, +51) |
| GB, 5-epoch median filter | 0.42 / 0.40 [0.35, 0.45] | 0.68 | 0.48 [0.42, 0.53] | 0.51 [0.44, 0.58] | 0.43 | 0.99 | +14 (-28, +56) |
| **GB + HMM (pre-registered primary)** | 0.39 / **0.38** [0.33, 0.43] / 0.40 (0.10-0.70) | 0.58 | 0.45 [0.39, 0.51] | 0.44 [0.37, 0.51] | 0.64 | 0.91 | -14 (-87, +59) |
| GB + HMM, + activity stand-in (`hf`) | 0.40 / 0.39 [0.34, 0.44] | 0.59 | 0.44 [0.39, 0.50] | 0.45 [0.37, 0.53] | 0.64 | 0.91 | -15 (-82, +53) |
| GB + HMM, HR + time only | 0.39 / 0.38 [0.33, 0.42] | 0.58 | 0.46 [0.40, 0.51] | 0.42 [0.34, 0.50] | 0.60 | 0.91 | -10 (-107, +86) |
| GB + HMM, night-normalised (1.8) | 0.41 / **0.40** [0.35, 0.45] / 0.42 (0.13-0.70) | 0.60 | 0.46 [0.41, 0.52] | 0.46 [0.39, 0.53] | 0.63 | 0.92 | -11 (-88, +65) |

**Primary decision (pre-registered, 1.4): the learned model beats the rules.** Paired difference
in mean per-night kappa, GB + HMM minus rules: 4-class **+0.114 [+0.059, +0.176]**; 2-class
**+0.085 [+0.037, +0.133]**; 3-class +0.054 [+0.011, +0.100]. Other paired differences: logistic
regression + HMM minus rules +0.072 [+0.019, +0.126] (4-class); GB + HMM minus LR + HMM +0.042
[+0.007, +0.077]; rules minus trivial +0.269 [+0.221, +0.318].

**Label-4 sensitivity analysis (1.5).** Mapping code 4 to N3 changes nothing material: rules 4-class
0.26 [0.22, 0.31], GB + HMM 0.38 [0.34, 0.43].

Per-stage precision / recall / F1 (4-class, pooled):

| Method | Wake | Light | Deep | REM |
|---|---|---|---|---|
| Our rules | 0.33 / 0.41 / 0.37 | 0.66 / 0.68 / 0.67 | 0.31 / 0.28 / 0.29 | 0.60 / 0.52 / 0.56 |
| GB + HMM (primary) | 0.45 / 0.62 / 0.52 | 0.76 / 0.50 / 0.60 | 0.41 / 0.64 / 0.50 | 0.54 / 0.75 / 0.63 |
| GB + HMM, night-normalised | 0.47 / 0.62 / 0.53 | 0.76 / 0.55 / 0.64 | 0.43 / 0.60 / 0.50 | 0.54 / 0.73 / 0.62 |
| GB unsmoothed | 0.67 / 0.51 / 0.58 | 0.69 / 0.82 / 0.75 | 0.59 / 0.34 / 0.43 | 0.64 / 0.53 / 0.58 |

Confusion matrices (rows PSG wake, light, deep, REM; columns predicted, epochs):
- Our rules: [896, 964, 113, 207], [1052, 9816, 1905, 1580], [140, 2026, 893, 137], [630, 2094, 11, 2926]
- GB + HMM: [1348, 448, 57, 327], [1323, 7149, 2702, 3179], [97, 873, 2061, 165], [245, 932, 238, 4246]

Per-night stage minutes, method minus PSG (PSG means: TST 387, deep 53, REM 94 min):

| Method | TST bias (LoA), MAE | Deep bias (LoA), MAE | REM bias (LoA), MAE |
|---|---|---|---|
| Our rules | -9 (-137, +119), 38 | -5 (-68, +59), 27 | -14 (-91, +63), 32 |
| GB + HMM | -14 (-87, +59), 26 | **+31** (-38, +101), 38 | **+38** (-77, +152), 51 |
| GB + HMM, night-normalised | -11 (-88, +65) | +21 (-57, +99) | +33 (-67, +134) |
| GB unsmoothed | +9 (-34, +51), 18 | -22 (-86, +41), 34 | -16 (-91, +60), 33 |

Reading: the learned model's gain is in epoch agreement and in sleep/wake (wake sensitivity 0.64
vs 0.41). The rules' small minute biases are partly luck: they miss 72% of deep epochs and
misplace others, so the totals come out roughly right. The HMM (posterior / prior emissions)
pushes epochs into the rarer classes, so deep and REM are over-counted. The unsmoothed model
looked better on Walch, but that was a post hoc observation. It was tested on Song as
pre-registered in 1.7 and lost there (section 5).

## 5. External test on Song (models trained on Walch only)

**B1 (heart rate + time, all 252 kept nights, 47 subjects)**, time features from the first scored epoch
(1.6). Mean per-night kappa with a subject-bootstrap CI:

| Method | 4-class | 3-class | 2-class | Wake / sleep sens. (2-cl.) | TST bias (LoA) | Deep bias (LoA) | REM bias (LoA) |
|---|---|---|---|---|---|---|---|
| Always light / NREM / sleep | 0 | 0 | 0 | 0.00 / 1.00 | +45 (-13, +102) | -79 | -109 |
| LR + HMM | 0.30 [0.28, 0.33] | 0.30 [0.27, 0.33] | 0.30 [0.27, 0.34] | 0.75 / 0.78 | -34 (-107, +40) | +28 | -20 |
| GB unsmoothed | 0.29 [0.26, 0.31] | 0.31 [0.28, 0.34] | 0.51 [0.48, 0.54] | 0.40 / 0.99 | +15 (-38, +67) | -44 (-115, +27) | -49 (-130, +33) |
| **GB + HMM** | **0.39** [0.36, 0.41] | 0.44 [0.41, 0.47] | 0.47 [0.44, 0.51] | 0.62 / 0.92 | -3 (-58, +53) | +24 (-79, +127) | +9 (-102, +120) |
| GB + HMM, night-normalised (1.8) | **0.40** [0.38, 0.43] | - | - | 0.59 / 0.94 (4-cl. collapsed) | -5 (-62, +52) | +16 | +8 |

- The HR+time model reaches the same 4-class kappa on Song (0.39) as on Walch (0.38): the
  heart-rate stage signal transfers between Apple Watch cohorts and from PSG to EEG-headband
  labels. Per-night range -0.11 to 0.68, so single nights can still be useless.
- **Addendum 1.7 answered NO**: unsmoothed minus HMM, 4-class kappa **-0.100 [-0.118, -0.083]**,
  and the unsmoothed output under-counts deep by 44 min and REM by 49 min. The HMM stays.
- **Addendum 1.8 answered YES**: night-normalised minus primary, Walch +0.017 [-0.007, +0.042],
  Song +0.017 [+0.005, +0.029]. The exported artefact uses the night-normalised features.
- Night-to-night spread within one person (Song, GB + HMM, 4-class): SD **0.11** (between people
  0.08); 2-class: 0.17 within, 0.10 between. Used for Phase B planning.
- **B2 (full methods with motion on Song) was not done**: no motion file had finished when the
  Walch analysis finished (the pre-registered cut-off). `code/fetch_song_motion.sh` resumes the
  26 GB download (estimated at least 16 h at the observed rate); a later B2 run would be a new,
  exploratory analysis.

## 6. Transfer to the WHOOP strap

How the open data differ from the strap:

| Aspect | Walch / Song | WHOOP 4.0 strap (findings Rounds 10-13) | Consequence |
|---|---|---|---|
| Heart rate | Apple PPG, ~0.2 Hz, smoothed by Apple | 1.04 Hz, integer bpm, the strap's own algorithm | HR-variability features differ in scale (below) |
| Beat intervals | none | RR when still (~86-89% of sleep), gated by a quality bit | the strap has more information than tested; rules' RMSSD path and any RR features are untested |
| Motion | raw 10-66 Hz acceleration | one gravity vector + one movement value per record | gravity-only features chosen on purpose; still need a noise-floor check |
| Movement unit | g (SD of |a| as stand-in) | unknown unit, "moving" > 0.03 | rules are unit-free (4 x median); the `hf` variant is not |
| Axes | Apple z = perpendicular to the face | unknown which axis is perpendicular | angle features may differ |
| Skin temperature | none | u16@72, 0.1 C | unused, could help (DREAMT has it) |
| Reference | lab PSG / home EEG headband, one or several nights | none yet | Phase B |
| Lights-out | known (PSG start); epochs only inside it | unknown; the strap scores a motion window | night-relative features see a slightly different span |
| People | healthy volunteers (Walch: 21 F, mean age 29.4; 3 apnoea and 1 RBD excluded; Song: healthy adults) | one healthy 27-year-old | population is similar, which helps |

**Measured on the real strap night (2026-10-21/22, read-only GETs to `/api/signals` and `/api/sleep`; no
labels).** The strap's 5-min HR SD has a median of **3.18 bpm** at 1 Hz and 2.99 bpm when one
sample every 5 s is kept, against **2.08 bpm** in Walch's PSG periods. The difference is not
explained by the sampling rate. Applied to this night, the HR+time learned model gives light 39%,
deep 18%, **REM 43%** of sleep, and the night-normalised version gives light 35%, deep 31%,
**REM 35%**. Both are outside the adult REM range of about 18-25% (Dijk 2009, as summarised
in sleep-staging-research.md). The rules said light 76%, deep 12%, REM 12% on the same night.
Neither can be called right without a reference. The motion features could not be computed for
this night: the gravity vector is not in `/api/signals`, and reading the database copy was not
permitted in this session.

**What transfers (belief, not proof):**
- the *direction* of the physiology: heart rate above its own trend and more variable in REM,
  lower and steadier in deep (the learned trees and the rules both use it, and it held from
  Walch to Song);
- the *ceiling*: wrist HR + motion staging is around kappa 0.3-0.45 for 4 stages, and wake is
  the weak class;
- the night-relative features (z-scores, percentiles, ratios to the night median), more than
  absolute ones.

**What does not transfer:** any number in bpm or g (HR SD, gravity-change magnitude), the movement
value's scale, the learned decision thresholds, and the accuracy figures themselves. The strap
also has RR, which none of this tested.

**Calibrating the movement value (a proposal, not validated).** Quantile matching over the scored
night: the strap's 0.03 "moving" threshold sits at the 92.4th percentile of its movement values
on the real night, which corresponds to a per-second SD of |a| of 0.0029 g in Walch (pooled; per
subject 0.0014-0.0040 g). Strap deciles (0.005-0.015) and Walch deciles (0.0010-0.0027 g) differ
in shape, so a single scale factor will not do. What to do:
(1) use the gravity-only features (`still5`, `still15`, `ang_range`, in degrees) and the
night-relative motion logs, which do not need the movement unit;
(2) when the database can be read, compare the per-second |delta g| distribution on strap
nights with Walch's during PSG sleep, to check the noise floor;
(3) settle it in Phase B, where the reference gives labels on the strap's own data.

## 7. Comparison with the literature (only sources opened in this session)

| Source | Device / method | 4-stage | Sleep/wake | TST |
|---|---|---|---|---|
| Miller et al. 2020, *J Sports Sci* 38:2631 (abstract) | WHOOP vs PSG, 12 adults, 86 nights | 64% agreement, **kappa 0.47**; light 62%, SWS 68%, REM 70% sensitivity | 89%, kappa 0.49; sleep sens. 95%, wake 51% | +8.2 +/- 32.9 min |
| Miller et al. 2022, *Sensors* 22:6317 (PMC full text) | six devices vs PSG, 53 adults | kappa 0.20 (Apple S6) to 0.52 (Somfit); WHOOP 3.0 60%, 0.44; Oura 61%, 0.43 | WHOOP 86%, kappa 0.44, wake sens. 56%; Apple 26% | WHOOP -12.2 +/- 36.3; Oura +1.5 +/- 40.9 min |
| Chinoy et al. 2021, *Sleep* 44:zsaa291 (PMC full text) | seven consumer devices vs PSG, 34 adults | stage sensitivities: light 0.57-0.76, deep 0.53-0.68, REM 0.49-0.69 | sleep sens. 0.93-0.99, **wake 0.18-0.54** | bias -0.3 to +46.8 min |
| Walch et al. 2019, *Sleep* 42:zsz180 (full text) | Apple Watch motion + HR + circadian proxy, same data as here, Monte Carlo splits | wake/NREM/REM best kappa about 0.30 (accuracy about 0.72); MESA 0.40 | at 90% sleep sens., wake 0.68, kappa 0.42 | - |
| **This work** (Walch LOSO / Song external) | our rules | 0.27 / not run | 0.36; wake 0.41 | -9 (-137, +119) |
| **This work** | GB + HMM, night-normalised | 0.40 / 0.40 (HR-only on Song) | 0.46; wake 0.63 | -11 (-88, +65) |

Our numbers are not directly comparable: different data, no RR, and our 3-class result (0.45-0.46)
is above Walch 2019's own (about 0.30) mainly because of protocol (they fixed the wake threshold;
we used an HMM and richer HR features). On the 4-stage scale, the learned model sits at the low
end of the commercial range (WHOOP 0.44-0.47), and our rules sit with Apple and Garmin
(0.20-0.25) in Miller 2022. Every method shares the documented weakness: low wake sensitivity.

## 8. Confidence tiers (proposal, replaces the hard-coded "low")

The tier is computed, not typed. A tier counts only evidence whose `algorithm.source_files`
hashes match the code (or model file) actually running, so changing a threshold or retraining
drops the label back to "unvalidated" until it is re-measured. Per-night downgrades stay as they
are now (no RR, naps under 3 h, poor coverage: one tier down, never below "unvalidated").

| Tier | Requires (all of) | Rationale for the numbers |
|---|---|---|
| **unvalidated** | nothing | no measured agreement |
| **low** | `open_psg` evidence for this exact code: LOSO (or never trained), >= 20 subjects; 4-class mean per-night kappa >= 0.25 with 95% CI lower bound >= 0.20; 2-class kappa >= 0.30 | clearly above chance, at the level of the weakest commercial devices (Apple S6 0.20, Garmin 0.25 in Miller 2022). **Our rules qualify today: 0.27 [0.22, 0.32], 2-class 0.36** |
| **moderate** | "low", plus: open-PSG 4-class kappa >= 0.35 (CI lower bound >= 0.30) and external-dataset kappa >= 0.35; a Go-vs-reference implementation check with >= 99.9% identical epochs; `strap_reference` evidence: >= 5 nights on THIS strap against a reference with published PSG kappa >= 0.70, 4-class mean kappa >= 0.30, abs(TST bias) <= 30 min | 0.35 is what we measured a learned stager reaching (0.38-0.40) minus a margin; 5 nights is the least that gives a CI of about +/-0.14 (section 9); the strap check is required because the open data are not the strap (section 6) |
| **high** | "moderate", plus `strap_reference` over >= 14 nights: 4-class mean kappa >= 0.45 with CI lower bound >= 0.40; 2-class kappa >= 0.45; abs(TST bias) <= 20 min with LoA inside +/-60 min; abs(deep bias) and abs(REM bias) <= 15 min | the best published wrist devices: WHOOP 0.47 (Miller 2020), 0.44 (Miller 2022), Oura 0.43, Somfit 0.52; TST bias of good devices is within about 0-15 min with LoA about +/-60-75 min (Miller 2022, Chinoy 2021) |

What "high" can realistically mean: as good as the best commercial wrist stagers, i.e. about 60-65%
of 30 s epochs right and kappa about 0.45-0.5, good night-level totals, poor epoch-level wake. It
will never mean lab-grade staging. Automated scoring of full PSG EEG reaches about kappa 0.8
against human scorers (YASA: 0.78-0.82, Vallat & Walker 2021), and an EEG headband reference itself
sits near 0.76 (Muse S, Lanthier 2025), which caps what the
strap can show against it. Applying this today: the rules are "low" (open-data evidence, the
right word for what is shown); the learned model would also be "low" until it is ported, checked
in Go and measured on the strap. Nothing is "moderate" yet.

**`validation.json` format** (committed next to the code, e.g. `internal/science/validation.json`;
example with today's real numbers: `~/whoop-study/sleep-lab/validation.example.json`):

```json
{
  "schema": 1,
  "tier_rules": "vitals-sleep-tiers-v1",
  "algorithm": {
    "name": "rules-v1",
    "source_files": {"internal/science/stages.go": "<sha256>", "internal/science/sleep.go": "<sha256>"},
    "model_file_sha256": null
  },
  "evidence": [
    {"kind": "open_psg", "date": "2026-10-22", "dataset": "...", "reference": "PSG",
     "sensor": "...", "protocol": "LOSO", "subjects": 30, "nights": 30, "inputs_missing": ["rr"],
     "metrics": {"kappa4_mean": 0.27, "kappa4_ci95": [0.22, 0.32], "kappa3_mean": 0.40,
                 "kappa2_mean": 0.36, "kappa2_ci95": [0.29, 0.42], "wake_sensitivity": 0.41,
                 "sleep_sensitivity": 0.92, "tst_bias_min": -9.0, "tst_loa_min": [-137, 119],
                 "deep_bias_min": -4.6, "rem_bias_min": -13.5},
     "implementation_check": {"kind": "python_port_vs_go", "epochs_identical": 27324, "epochs_total": 27324}},
    {"kind": "strap_reference", "date": "...", "device": "Muse S Athena", "reference_kappa_vs_psg": 0.76,
     "reference_citation": "Lanthier 2025 Sleep Adv zpaf089", "strap_serial_hash": "<sha256 of serial>",
     "nights": 14, "metrics": {"...": "same keys as above, per-night mean and subject/night bootstrap CI"}}
  ]
}
```

Go side: on start, hash the stager sources (or embed the hashes at build time), load the file,
drop evidence with mismatched hashes, apply the table above top-down, and put the resulting tier
and the evidence summary into `Hypnogram.Confidence` and the caveats. Hand-editing the tier is
impossible because only metrics are stored, and the rules for turning metrics into tiers live in
code (versioned by `tier_rules`).

## 9. Phase B protocol (the user's part, one page)

**Goal.** Measure the strap's stager (rules and the learned model, both run on the strap data)
against an EEG reference on the user's own nights, and compute the tiers in section 8.

**Reference device.** Candidates, checked 2026-10-22:
- **Muse S (Athena), InteraXon, $474.99** (choosemuse.com; no subscription needed for overnight
  staging). An independent validation (Lanthier et al., *Sleep Advances* 2025;7:zpaf089, 47 adults
  vs level-1 PSG; InteraXon supplied headbands only) found overall **kappa 0.76** (wake 0.84, N1
  0.41, N2 0.75, N3 0.77, REM 0.85) and a TST bias of +6.7 min, using Muse's own automated staging
  (v2). 16% of recordings were excluded for poor signal. The paper does not state the hardware
  generation; the model on sale now is the Athena, so the validation may not carry over
  exactly. **Check before buying**: the product page
  does not say whether per-epoch stages can be exported. Raw EEG can be recorded as CSV with the
  third-party Mind Monitor app and staged with YASA (open source, BSD-3; Vallat & Walker 2021,
  kappa about 0.8 vs humans **on central PSG electrodes**). YASA has not been validated on Muse's
  forehead and behind-the-ear electrodes, so that route is a weaker reference.
  **Recommended.**
- **Dreem 2 / Dreem 3S**: the reference in the Song dataset. From search results only (not
  opened): Dreem stopped direct consumer sales in 2021, and the Dreem 3S is FDA-cleared (2023) and
  sold to clinicians and researchers through Beacon Biosignals. Not realistically obtainable.
- **Hypnodyne ZMax**: a research headband. From search results only: the evidence is mainly
  preprints; one medRxiv home dataset reports kappa about 0.37-0.45 with open scoring software and
  about 10% failed recordings. Too weak.
- **Lab PSG or a clinic home PSG**: the gold standard, but it needs a referral, costs a lot and
  gives 1-2 nights, too few (below). A Type-3 home sleep apnoea test records breathing and oxygen,
  not EEG, so it cannot stage sleep.

**How many nights.** From section 5 (one person's night-to-night SD of kappa: 0.11 for 4 stages)
and Walch (SD of TST error 37 min), the 95% CI half-width of the mean is:

| Nights | 4-class kappa | 2-class kappa | TST bias |
|---|---|---|---|
| 5 | +/-0.14 | +/-0.21 | +/-46 min |
| 7 | +/-0.10 | +/-0.16 | +/-35 min |
| 10 | +/-0.08 | +/-0.12 | +/-27 min |
| **14** | **+/-0.06** | **+/-0.10** | **+/-22 min** |
| 20 | +/-0.05 | +/-0.08 | +/-17 min |

**Plan: 14 nights (two weeks), minimum 10.** Include normal variety (late nights, a nap-free
weekend), and do not change habits for the study.

**Each night.**
1. Evening: charge both. Open the vitals dashboard so the strap clock is set from the Mac
   (Autopilot does this). Check the Mac and the phone that runs the Muse app show the same time
   (both use network time).
2. In bed, both devices on, Muse sleep session started: **time mark**. Hold the strap wrist
   against the headband and tap the headband firmly **5 times, 1 per second**, then lie still for
   30 s. Both accelerometers register the taps (the strap's gravity/movement, the headband's
   accelerometer and an EEG artefact). Note the clock time on paper.
3. Lights out, sleep normally.
4. On waking, before getting up: the same 5-tap mark, then stop the Muse session.
5. Morning: sync the strap in vitals (history download), export the Muse session (stages if
   exportable, otherwise raw EEG via Mind Monitor). Write down: bedtime, lights-out, rough sleep
   onset, awakenings remembered, alcohol/caffeine, illness. Drop the files into
   `~/whoop-study/phaseB/<date>/` (never into the repo).

**Alignment.** Find the tap bursts in both motion streams; the offset between them gives the clock
difference (expected < 2 s, since both clocks come from the network); the evening and morning
marks give the drift. Accept a night if the residual offset is < 15 s (half an epoch). Shift the
reference epochs onto the strap's 30 s grid. Score only the reference's sleep window (its first
to last scored epoch).

**Pre-specified exclusions.** Reference epochs unscored or bad signal > 20% of the night; strap
recording gaps > 10% of the night; alignment residual >= 15 s. Count and report every exclusion.

**Comparison (by the agent, with the Phase A scripts).** For each night: run the rules (with RR,
as shipped) and the learned model on the strap data; compute 4-, 3- and 2-class kappa, wake and
sleep sensitivity, confusion matrix, TST / deep / REM minutes vs the reference. Across nights:
mean kappa with a bootstrap CI over nights, Bland-Altman for minutes. Write the protocol and the
pass/fail rule into the document **before** looking at the strap-vs-reference agreement, as here.
Then compute the tier with section 8 and write `validation.json`. If the learned model is better
on the strap with a CI that excludes 0, port it; otherwise keep the rules. Either way the label
then says what was measured.

## 10. Task 7: the learned model artefact (the criterion was met; NOT ported)

**Flag: the pre-registered criterion was met on open data (section 4), but section 6 shows the model
does not yet transfer credibly to the strap. Port it only behind a switch, keep "low", and let
Phase B decide.**

- Files: `~/whoop-study/sleep-lab/model/stager_gb_hmm_v1.json` (night-normalised features, adopted
  by 1.8; sha256 3210137188744f9147b18eb43ad0700a604eb23ed8c21047044c51d97ccfe5d3, 1.6 MB) and
  `stager_gb_hmm_v1_primaryfeatures.json` (pre-registered features; sha256 ea7b4cfb...87cb).
  Each holds three models (4-, 3-, 2-class), trained on all 30 Walch subjects. Hyper-parameters
  came from the same inner 5-fold subject CV: 4-class 300 trees per class, 3-class 100, 2-class 300.
  Learning rate 0.05, depth 3, L2 1.0.
- Features (15), defined exactly in the JSON (`feature_definitions`), with
  `code/features.py` (`build_night`, `add_norm`) as the normative reference: gravity-only motion
  (`mv_mean_n`, `ang_range`, `still5`, `still15`, `lmv5_n`, `lmv15_n`), night-relative heart rate
  (`hr_z`, `hr_pct`, `hr_dev10_n`, `hr_slope5_n`, `hr_sd5_n`, `hr_sd10_n`, `dog_sd`), and position
  in the HDCZA window (`t_onset_h`, `t_frac`). No RR, no movement value, no temperature.
- Inference: for each class c, score = `baseline[c]` + the sum of leaf values of `trees[i][c]` over
  all iterations i. At a split, NaN goes to `missing_left`; otherwise go left if
  `x[feature] <= threshold`. Probabilities come from a softmax over the class scores (sigmoid for
  2-class: p(sleep) = 1/(1+e^-s)). Then Viterbi over the night: log emission =
  ln(max(p, 1e-9)) - ln(prior), plus `hmm.transition` and `hmm.initial` (PSG label counts,
  add-one). A pure-Python evaluator of the JSON (`eval_json` in `export_model.py`) matches
  scikit-learn's probabilities exactly (max abs difference 0.0 on 3,000 epochs per model). A
  Go port should be checked the same way on the Walch epoch tables.
- Not exported: logistic regression. It is simpler to port but significantly worse (4-class -0.042
  [-0.077, -0.007] vs GB + HMM).

## 11. What could not be done, and why

- **Song B2 (full model with motion on a second dataset)**: PhysioNet served about 35 kB/s per
  connection, and the 26 GB of motion files would take at least 16 h. No night had finished by
  the pre-registered cut-off. HR-only external testing (B1) was done on all 252 kept nights.
- **Gravity features on the real strap**: `/api/signals` has no gravity vector, and reading a copy
  of `strap.db` was not permitted in this session. So the motion part of the learned model, and
  the movement noise floor, are unchecked on the strap.
- **RR-based features**: neither open dataset has beat intervals. DREAMT does, but it is
  restricted. So the rules' RMSSD path and any HRV staging feature are untested.
- **Cole-Kripke**: not implemented. Its coefficients are tied to a specific actigraph's count
  unit, and the paper was not opened here. The van Hees 2015 rule (already in vitals) was used
  as the published motion-only baseline instead.
- The Beattie 2017, Fonseca 2017, Kortelainen 2010, van Hees 2015/2018 and Dijk 2009 references
  rest on `sleep-staging-research.md`; they were not reopened in this session.

## 12. Reproduce

`sh ~/whoop-study/sleep-lab/code/run_all.sh` (it downloads Walch and the Song HR/labels if they are
missing, verifies checksums, parses, rebuilds the epoch tables, re-runs the Go-vs-Python check if
Go is installed, then LOSO, the report, Song, the 1.8 variant, the export, the Phase B table and
the strap checks). Outputs: `work/results_walch.md|json`, `work/results_song.md|json`,
`work/results_norm.json`, `work/phaseb_power.json`, `work/strap/transfer.json`,
`work/strap/harmonise.json`, `model/*.json`. Every script that reads downloaded files runs as
`python3 -I` from a directory with no code in it. Seeds: 20261022.

## References opened in this session
- Walch O, Huang Y, Forger D, Goldstein C. Sleep stage prediction with raw acceleration and
  photoplethysmography heart rate data derived from a consumer wearable device. *Sleep*
  2019;42(12):zsz180. doi:10.1093/sleep/zsz180. Dataset doi:10.13026/hmhs-py35.
- Song T-A, Zhang Y, Zhou Z, Dutta J. BIDSleep dataset, PhysioNet 1.0.1 (2026),
  doi:10.13026/rees-1092; paper *IEEE TBME* 2025, doi:10.1109/TBME.2025.3612158 (dataset page and
  README read; paper not opened).
- Pollard T, et al. PhysioNet, *Nature Health* 2026, doi:10.1038/s44360-026-00096-z (required citation).
- Miller DJ, et al. A validation study of the WHOOP strap against polysomnography to assess sleep.
  *J Sports Sci* 2020;38(22):2631-2636. doi:10.1080/02640414.2020.1797448 (abstract).
- Miller DJ, Sargent C, Roach GD. A validation of six wearable devices for estimating sleep, heart
  rate and heart rate variability in healthy adults. *Sensors* 2022;22(16):6317 (PMC9412437).
- Chinoy ED, et al. Performance of seven consumer sleep-tracking devices compared with
  polysomnography. *Sleep* 2021;44(5):zsaa291 (PMC8120339).
- Lanthier M, et al. Assessing the performance of a portable electroencephalographic sleep
  monitor against level 1 polysomnography. *Sleep Adv* 2025;7(1):zpaf089 (PMC12782022).
- Vallat R, Walker MP. An open-source, high-performance tool for automated sleep staging. *eLife*
  2021;10:e70092.
- Muse S Athena product page (choosemuse.com/pages/athena-sleep), read 2026-10-22, for price and
  features only.
- Search-result summaries only (not opened, used only for device availability): Dealroom and
  MassDevice / AASM news on Dreem and Beacon Biosignals; medRxiv preprints on ZMax staging;
  Mind Monitor forum and MNE threads on Muse raw-EEG export.
- Arnal PJ, et al. The Dreem Headband compared to polysomnography. *Sleep* 2020;43:zsaa097. Seen
  via search results only (83.5% accuracy vs a 5-expert consensus); not opened.
