import { data, lastNight } from "../store.js";
import { recording, heartChannel, moveChannel, tempChannel, beatChannel, stageChannel, findGaps, STAGE_COLOR, STAGE_NAME, h } from "../charts.js";
import { donut, hoursStack } from "../figures.js";
import { clock, hm, n0, dayName } from "../format.js";
import { once } from "../motion.js";
import { section, tag, how, empty, facts } from "./shared.js";

let host, built = "", ctl = null;

export function mount(root) { host = root; }
export function show() { refresh(); }
export function hide() { if (ctl) { ctl.destroy(); ctl = null; built = ""; } }
export function tick() { refresh(); }

async function refresh() {
  let ln, day;
  try { ln = await lastNight(); day = await data.day(ln.date); } catch (e) {
    host.replaceChildren(empty("Can't read last night", e.message));
    return;
  }
  const s = ln.sleep, g = s && s.stages, tt = g && g.totals;
  const key = tt && tt.tst_min > 0 ? `${ln.date}|${tt.final_wake}|${g.runs.length}` : "none";
  if (key === built) return;
  built = key;
  if (key === "none") {
    host.replaceChildren(empty("No night recorded yet", "Wear the band to bed. In the morning, open Band and download its recording; the night appears here with its heart rate, movement, temperature and sleep stages."));
    return;
  }
  await build(ln, s, g, tt, day.summary);
}

async function build(ln, s, g, tt, d) {
  const bedStart = Date.parse(tt.rest_onset || tt.sleep_onset), wake = Date.parse(tt.final_wake), onset = Date.parse(tt.sleep_onset);
  const inBed = Math.max(1, (wake - bedStart) / 60000), tst = n0(tt.tst_min);
  const m = s.motion, dv = s.device, night = d.night || {};
  let awakeMin = 0;
  for (const r of g.runs) {
    if (r.stage !== "wake") continue;
    const a = Math.max(bedStart, Date.parse(r.start)), b = Math.min(wake, Date.parse(r.end));
    if (b > a) awakeMin += (b - a) / 60000;
  }
  const eff = Math.min(1, tst / inBed);
  const wakes = g.runs.filter((r) => r.stage === "wake" && Date.parse(r.start) > onset && Date.parse(r.end) <= wake && Date.parse(r.end) - Date.parse(r.start) >= 120000).length;
  const short = 420 - tst;

  // ---- words
  const lede = h("h1", "lede");
  lede.append("You slept ", h("b", null, hm(tst)), short > 20 ? `, ${hm(short)} under the 7 hours adults need at minimum.` : ", enough for the 7 hour adult minimum.");
  const tags = h("div", "tags-row");
  tags.append(tag("Estimate"), tag(`${g.confidence[0].toUpperCase() + g.confidence.slice(1)} confidence`, g.confidence === "low" ? "warn" : "ok"));
  const sub = h("p", "lede-sub", `${dayName(wake)}. In bed ${clock(bedStart)} to ${clock(wake)}, asleep from ${clock(onset)}. The recording below is real; the stage labels are our estimate from it.`);
  const top = h("div", "sleep-top");
  top.append(lede, tags, sub);

  // ---- the night as a recording
  const t0 = bedStart - 15 * 60000, t1 = wake + 15 * 60000;
  const sig = await data.signals(t0, t1, 60);
  const rec = h("section", "recording");
  const head = h("div", "rec-head");
  const title = h("div");
  title.append(h("h2", null, "The night, minute by minute"), h("div", "sub", `${clock(bedStart)} to ${clock(wake)}`));
  head.append(title);
  const recHost = h("div");
  rec.append(head, recHost, h("p", "rec-note", "Hover or touch to read every channel at one moment. Grey bands are gaps in the recording."));

  // ---- the breakdown
  const rows = [["wake", awakeMin], ["rem", n0(tt.rem_min)], ["light", n0(tt.light_min)], ["deep", n0(tt.deep_min)]];
  const ring = h("div");
  const stages = h("ul", "stagelist");
  for (const [k, min] of rows) {
    const li = h("li");
    const nm = h("span", "nm");
    const i = h("i");
    i.style.background = STAGE_COLOR[k];
    nm.append(i, STAGE_NAME[k]);
    const tm = h("span", "tm", hm(min));
    tm.append(h("small", null, `${Math.round((min / inBed) * 100)}%`));
    const meter = h("div", "meter");
    const f = h("i");
    f.style.background = STAGE_COLOR[k];
    meter.append(f);
    li.append(nm, tm, meter);
    stages.append(li);
    requestAnimationFrame(() => requestAnimationFrame(() => (f.style.width = `${Math.min(100, (min / inBed) * 100)}%`)));
  }
  const split = h("div", "donut-row");
  split.append(ring, stages);
  const animate = once(`sleep-stage-figs|${tt.final_wake}`, () => {});
  donut(ring, rows, inBed, { size: 164, top: hm(tst), bottom: "asleep", animate });

  const need = h("div", "need");
  const nf = h("i");
  const nm = h("u");
  nm.style.left = `${(420 / 540) * 100}%`;
  need.append(nf, nm);
  requestAnimationFrame(() => requestAnimationFrame(() => (nf.style.width = `${Math.min(100, (tst / 540) * 100)}%`)));
  const needBox = h("div", "need-box");
  needBox.append(h("div", "k", "Against the 7 hour adult minimum"), need, h("div", "c", `${Math.round((tst / 420) * 100)}% of 7 hours. The bar runs to 9 hours; the mark is at 7.`));

  const factList = facts([
    ["Fell asleep", clock(onset)],
    ["Woke up", clock(wake)],
    ["Time in bed", hm(inBed)],
    ["Awake after falling asleep", `${Math.round(n0(tt.waso_min))} min`],
    ["Awakenings of 2+ minutes", String(wakes)],
    ["Sleep cycles", String(n0(tt.cycles))],
    ["Efficiency", `${Math.round(eff * 100)}%` + (m ? ` (${Math.round(n0(m.efficiency) * 100)}% by motion alone)` : "")],
    ["Resting heart rate", night.have_resting_hr ? `${Math.round(n0(night.resting_hr))} bpm` : "none yet"],
    ["Average while asleep", n0(s.average_hr) > 0 ? `${Math.round(s.average_hr)} bpm` : "none yet"],
    ["Heart rate variability", night.have_hrv ? `${Math.round(n0(night.rmssd))} ms` : "none yet"],
    ["Breathing", night.have_resp ? `${n0(night.resp_rate).toFixed(1)} per minute` : "none yet"],
  ]);

  const hoursHost = h("div", "fig");

  // ---- how reliable it is
  const methods = h("ul", "stagelist");
  const est = [["Motion alone", m ? m.asleep_hours * 60 : 0, "var(--move)"], ["With heart rate (shown above)", tst, "var(--accent)"], ["The band's own rule", dv ? dv.sleep_hours * 60 : 0, "var(--st-wake)"]].filter((x) => x[1] > 0);
  const mx = Math.max(...est.map((x) => x[1]), 1);
  for (const [name, min, color] of est) {
    const li = h("li");
    li.append(h("span", "nm", name), h("span", "tm", hm(min)));
    const meter = h("div", "meter");
    const f = h("i");
    f.style.background = color;
    meter.append(f);
    li.append(meter);
    methods.append(li);
    requestAnimationFrame(() => requestAnimationFrame(() => (f.style.width = `${(min / mx) * 100}%`)));
  }
  const failed = (g.checks || []).filter((c) => !c.pass);
  const checks = h("ul");
  failed.forEach((c) => checks.append(h("li", null, `${c.name}: ${c.detail}`)));
  const reliability = [
    how("Three ways to count the same night, and why they differ",
      "Each method looks at the same recording and answers a slightly different question. They disagree by about an hour, and nothing in this app can say which is closest to the truth: that would need a sleep study.", methods,
      "Motion alone counts any stillness as sleep until you move for a sustained stretch. With heart rate also watched, restless but quiet stretches are caught. The band's own rule only needs about 14 minutes of stillness to say sleep and ignores short wakes, so it runs long. We saw it call a still, awake desk session sleep."),
    how("How the stages were estimated",
      "Light, deep and REM are our own estimate from heart rate, beat intervals and movement. No sleep lab has checked them. Trained consumer trackers agree with a sleep lab on roughly 50 to 70% of 30-second epochs, and hand-made rules like these should be expected to do worse. The chart shows 5-minute bouts; shorter moments still count towards the awake time.",
      ...(failed.length ? ["Physiology checks this night did not pass:", checks] : []),
      h("p", "muted", g.method)),
    how("What would make this better", "One night recorded alongside a fingertip or headband reference would let us measure how far off the stages are and tune them honestly. More nights let the rules compare against your own normal instead of a single night."),
  ];

  host.replaceChildren(
    top, rec,
    section("How the night added up", null, (() => { const b = h("div", "split wide-left"); const l = h("div", "col"); l.append(split, needBox); const r = h("div"); r.append(factList); b.append(l, r); return b; })()),
    section("When each stage happened", "Minutes in each stage, hour by hour. Deep sleep is expected early in the night and REM later.", hoursHost),
    section("How far to trust it", null, ...reliability),
  );
  hoursStack(hoursHost, g.runs, bedStart, wake, { animate });
  const channels = [stageChannel(g.runs, { height: 108 }), heartChannel(sig, { height: 110 }), moveChannel(sig, { height: 50 }), tempChannel(sig, { height: 64 }), beatChannel(sig, { height: 38 })];
  ctl = recording(recHost, { t0, t1, channels, gaps: findGaps(sig.t, 60000), animate: once("sleep-rec", () => {}) });
}
