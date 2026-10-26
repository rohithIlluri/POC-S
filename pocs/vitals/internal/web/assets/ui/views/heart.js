import { data, lastNight } from "../store.js";
import { recording, heartChannel, beatChannel, findGaps, h } from "../charts.js";
import { poincare, trend, histogram } from "../figures.js";
import { clock, hm, n0, localDay, shortDay } from "../format.js";
import { once } from "../motion.js";
import { section, tag, how, empty, facts, rangeSwitch, reading, trimLeading } from "./shared.js";

let host, range = "24h", ctl = null, built = "", el = {};

export function mount(root) { host = root; }
export function show() { refresh(true); }
export function hide() { if (ctl) { ctl.destroy(); ctl = null; } built = ""; }
export function tick() { refresh(false); }

async function refresh(force) {
  let ln, day, tr, st;
  try {
    [ln, day, tr, st] = await Promise.all([lastNight(), data.day(localDay(new Date())), data.trend(14), data.status()]);
  } catch (e) { host.replaceChildren(empty("Can't read your heart data", e.message)); return; }
  const d = day.summary, n = d.night || {}, nights = n0(st.nights);
  // Night numbers are settled; the rolling 24 hour and 7 day views refresh every 5 minutes, not with every sample.
  const bucket = range === "night" ? 0 : Math.floor(Date.now() / 300000);
  const key = `${range}|${bucket}|${Math.round(n0(n.rmssd))}|${Math.round(n0(n.resting_hr))}|${ln.sleep && ln.sleep.stages ? ln.sleep.stages.totals.final_wake : ""}`;
  if (!force && key === built) return;
  built = key;

  const lede = h("h1", "lede");
  if (n.have_resting_hr) lede.append("Your heart rested at ", h("b", null, `${Math.round(n.resting_hr)} bpm`), n.have_hrv ? " last night, with a variability of " : "", n.have_hrv ? h("b", null, `${Math.round(n.rmssd)} ms`) : "", ".");
  else lede.append("Your heart rate has ranged from ", h("b", null, `${Math.round(n0(d.min_hr))}`), " to ", h("b", null, `${Math.round(n0(d.max_hr))} bpm`), " today.");
  const sub = h("p", "lede-sub", nights < 7 ? `These are single nights so far. A change in your heart only means something against your own normal, and that baseline needs 7 nights of recording. You have ${Math.max(0, nights)}.` : "Compared against your own recent nights.");

  // ---- the recording
  const rec = h("section", "recording");
  const head = h("div", "rec-head");
  const title = h("div");
  el.title = h("h2", null, "Heart rate");
  el.sub = h("div", "sub");
  title.append(el.title, el.sub);
  head.append(title, rangeSwitch([["24h", "24 hours"], ["7d", "7 days"], ["night", "Last night"]], range, (k) => { range = k; built = ""; refresh(true); }));
  const recHost = h("div");
  rec.append(head, recHost, h("p", "rec-note", "The soft band behind the line is the lowest and highest heart rate in each stretch. Beat data below it shows when the band sent beat-to-beat intervals."));

  // ---- across nights
  const labelOf = (x) => shortDay(new Date(x.day + "T12:00:00").getTime());
  const rhHost = h("div", "fig"), hvHost = h("div", "fig");
  const across = h("div", "split");
  const f1 = h("figure", "fig"), f2 = h("figure", "fig");
  f1.append((() => { const c = h("figcaption"); c.append(h("b", null, "Resting heart rate"), h("span", null, "lowest 5-minute average asleep, bpm")); return c; })(), rhHost);
  f2.append((() => { const c = h("figcaption"); c.append(h("b", null, "Heart rate variability"), h("span", null, "RMSSD, ms")); return c; })(), hvHost);
  across.append(f1, f2);

  // ---- beat to beat
  const beatsHost = h("div", "beats-host");
  const beatFacts = h("div");
  const split = h("div", "split wide-left");
  const plotBox = h("div");
  plotBox.append(beatsHost);
  split.append(plotBox, beatFacts);

  // ---- distribution
  const histHost = h("div", "fig");

  host.replaceChildren(
    lede, sub, rec,
    section("Across the nights", "One point per night.", across),
    section("Beat to beat, overnight", "Each dot is one heartbeat interval plotted against the next. A tight round cloud is a steady rhythm; spread across the diagonal is the beat-to-beat variation that RMSSD measures.", split),
    section("Where your heart spent the day", "How much of the last 24 hours the heart rate was at each level.", histHost),
    section("How to read these", null,
      how("Resting heart rate", "The lowest 5-minute average while you slept, taken inside the sleep period we detected. It is the cleanest picture of your heart at rest because you are still and unstimulated. Lower is generally fitter, but the useful signal is a change from your own normal, not the number."),
      how("Heart rate variability (RMSSD)", "The typical beat-to-beat change in the time between heartbeats, measured over the 4 hours that start 30 minutes after you fall asleep. Higher usually means a more relaxed, recovered nervous system. Only compare it with your own nights, and only the same way: it changes by about 5% depending on the window, which is why we always use the same one."),
      how("Why there is little beat data during the day", "The band only sends beat-to-beat intervals when its signal is clean, which in practice means when you are very still. Overnight it sends about 89% of beats; during an ordinary day, between 0 and 15%. That is the band's own choice, not a gap in this app, and it is why variability is a nightly number here."),
    ),
  );

  // ---- fill the pieces
  const rest = tr.days.map((x) => ({ label: labelOf(x), v: x.have_resting_hr ? x.resting_hr : 0 }));
  const hrv = tr.days.map((x) => ({ label: labelOf(x), v: x.have_hrv ? x.rmssd : 0 }));
  trend(rhHost, trimLeading(rest), { color: "var(--hr)", unit: "bpm" });
  trend(hvHost, trimLeading(hrv), { color: "var(--resp)", unit: "ms" });
  await drawRecording(recHost, ln);
  await drawBeats(beatsHost, beatFacts, ln);
  const now = Date.now();
  try {
    const sig = await data.signals(now - 24 * 3600e3, now, 60);
    histogram(histHost, sig.hr, { bin: 5, color: "var(--hr)" });
    const v = sig.hr.filter((x) => x > 0);
    if (v.length > 20) { // say in words what the chart shows: the busiest 10 bpm range
      let best = 0, at = 0;
      for (let lo = 40; lo <= 180; lo += 5) { const n = v.filter((x) => x >= lo && x < lo + 10).length; if (n > best) { best = n; at = lo; } }
      histHost.append(h("p", "muted small", `You spent ${Math.round((best / v.length) * 100)}% of the last 24 hours between ${at} and ${at + 10} bpm. The scale along the bottom is beats per minute.`));
    }
  } catch (e) { histHost.replaceChildren(h("p", "muted", e.message)); }
}

async function drawRecording(recHost, ln) {
  const now = Date.now();
  let t0, t1, step, title, sub;
  if (range === "night") {
    const g = ln.sleep && ln.sleep.stages && ln.sleep.stages.totals;
    if (!g || !(g.tst_min > 0)) { recHost.replaceChildren(empty("No night recorded yet", "Choose another range.")); return; }
    t0 = Date.parse(g.rest_onset) - 10 * 60000; t1 = Date.parse(g.final_wake) + 10 * 60000; step = 60; title = "Heart rate, last night"; sub = `${clock(t0)} to ${clock(t1)}`;
  } else if (range === "7d") { t0 = now - 7 * 86400e3; t1 = now; step = 900; title = "Heart rate, 7 days"; sub = "15-minute averages"; }
  else { t0 = now - 24 * 3600e3; t1 = now; step = 120; title = "Heart rate, 24 hours"; sub = "ending now"; }
  const sig = await data.signals(t0, t1, step);
  el.title.textContent = title;
  el.sub.textContent = sub;
  if (!sig.t.length) { recHost.replaceChildren(empty("Nothing recorded in this window", "Choose another range.")); return; }
  if (ctl) ctl.destroy();
  ctl = recording(recHost, { t0, t1, channels: [heartChannel(sig, { height: 190 }), beatChannel(sig, { height: 40 })], gaps: findGaps(sig.t, step * 1000, Math.max(120000, step * 2000)), animate: once(`heart-rec-${range}`, () => {}) });
}

async function drawBeats(plotHost, factsHost, ln) {
  const g = ln.sleep && ln.sleep.stages && ln.sleep.stages.totals;
  let a, b, label;
  if (g && g.tst_min > 0) { a = Date.parse(g.sleep_onset); b = Date.parse(g.final_wake); label = "last night"; }
  else { b = Date.now(); a = b - 6 * 3600e3; label = "the last 6 hours"; }
  let bt;
  try { bt = await data.beats(a, b, 2500); } catch (e) { plotHost.replaceChildren(h("p", "muted", e.message)); return; }
  if (!bt.pairs) { plotHost.replaceChildren(empty("No clean beat intervals yet", "The band sends them mostly while you sleep. Wear it to bed and download its recording.")); factsHost.replaceChildren(); return; }
  poincare(plotHost, bt.a, bt.b, { sd1: bt.sd1, sd2: bt.sd2 });
  factsHost.replaceChildren(
    facts([
      ["Heartbeats used", bt.pairs.toLocaleString()],
      ["Average interval", `${Math.round(bt.mean_rr)} ms (${Math.round(60000 / bt.mean_rr)} bpm)`],
      ["RMSSD", `${bt.rmssd.toFixed(1)} ms`],
      ["SD1, beat-to-beat spread", `${bt.sd1.toFixed(1)} ms`],
      ["SD2, slower spread", `${bt.sd2.toFixed(1)} ms`],
    ]),
    h("p", "muted small", `Over ${label}. The ring marks one standard deviation of each spread, centred on the average.`),
  );
}
