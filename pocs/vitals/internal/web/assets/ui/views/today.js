import { data, lastNight } from "../store.js";
import { recording, heartChannel, moveChannel, tempChannel, beatChannel, stageChannel, findGaps, scale } from "../charts.js";
import { s, h } from "../charts.js";
import { clock, hm, ago, n0, localDay, pad } from "../format.js";
import { live, onLive, liveState } from "../live.js";
import { countTo, once, reduced } from "../motion.js";
import { section, reading, tag, how, empty, rangeSwitch, hold } from "./shared.js";

let host, el = {}, range = "24h", recCtl = null, recKey = "", trace = [], nightCache = null;
const painted = { words: "", readings: "", night: "" }; // what each part last drew, so an unchanged part is left alone
let cat = { name: "", since: 0 };                          // the heart's state in words, with a short settling delay

export function mount(heroHost, recHost) {
  host = heroHost;
  const hero = h("div", "hero");
  const pulse = h("div", "pulse");
  pulse.dataset.state = "idle";
  el.pulse = pulse;
  el.bpm = h("div", "pulse-num", "--");
  const side = h("div", "pulse-side");
  el.note = h("div", null, "beats per minute");
  side.append(h("span", "beatdot"), el.note);
  const tr = h("div", "pulse-trace");
  el.trace = s("svg", { viewBox: "0 0 240 54", preserveAspectRatio: "none", "aria-hidden": "true" });
  el.tracePath = s("path", { "vector-effect": "non-scaling-stroke" });
  el.trace.append(el.tracePath);
  tr.append(el.trace);
  pulse.append(el.bpm, side, tr);
  const words = h("div");
  el.lede = h("h1", "lede", "Reading your band");
  el.sub = h("p", "lede-sub");
  words.append(el.lede, el.sub);
  hero.append(pulse, words);

  el.recHost = h("div");
  el.rec = h("section", "recording");
  el.recHead = h("div", "rec-head");
  const title = h("div");
  el.recTitle = h("h2", null, "The last 24 hours");
  el.recSub = h("div", "sub");
  title.append(el.recTitle, el.recSub);
  el.recHead.append(title, rangeSwitch([["24h", "24 hours"], ["day", "Today"], ["night", "Last night"]], range, (k) => { range = k; recKey = ""; refresh(true); }));
  el.rec.append(el.recHead, el.recHost, h("p", "rec-note", "Hover or touch the recording to read every channel at that moment. Grey bands are time the band recorded nothing: off the wrist, or not downloaded yet."));

  heroHost.append(hero);
  recHost.append(el.rec);

  onLive(paintLive);
}

export function show() { refresh(true); }
export function hide() {}
export function tick() { paintLive(live); refresh(false); }

// ---- the live pulse --------------------------------------------------------------------------------------
// Writes only when the value differs, so a quiet screen causes no DOM changes at all.
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setData = (node, k, v) => { if (node.dataset[k] !== v) node.dataset[k] = v; };
let beatVar = "";
function paintLive() {
  const state = liveState();
  setData(el.pulse, "state", state);
  const beat = `${live.bpm > 30 ? (60 / live.bpm).toFixed(2) : 1}s`;
  if (beat !== beatVar) { beatVar = beat; el.pulse.style.setProperty("--beat", beat); }
  if (live.bpm > 0) countTo(el.bpm, Math.round(live.bpm), { ms: 500 });
  setText(el.note, state === "live" ? "beats per minute, live" : live.at ? `beats per minute, ${ago(live.at)}` : "beats per minute");
  if (state === "live") {
    const last = trace[trace.length - 1];
    if (!last || live.at - last[0] >= 900) trace.push([live.at, live.bpm]);
    const cutoff = Date.now() - 90000;
    while (trace.length && trace[0][0] < cutoff) trace.shift();
    drawTrace();
  }
}
function drawTrace() {
  if (trace.length < 2) return;
  const lo = Math.min(...trace.map((p) => p[1])) - 3, hi = Math.max(...trace.map((p) => p[1])) + 3;
  const t1 = Date.now(), t0 = t1 - 90000;
  const x = scale(t0, t1, 0, 240), y = scale(lo, Math.max(hi, lo + 10), 50, 4);
  el.tracePath.setAttribute("d", trace.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join(""));
}

// ---- the page ------------------------------------------------------------------------------------------
async function refresh(force) {
  const todayKey = localDay(new Date());
  let day, ln;
  try {
    [day, ln] = await Promise.all([data.day(todayKey), lastNight()]);
  } catch (e) {
    el.lede.textContent = "Can't read the stored recording";
    el.sub.textContent = e.message;
    painted.words = ""; // so the next good read repaints the headline instead of leaving this message up
    recKey = "";
    return;
  }
  const d = day.summary;
  nightCache = ln;
  paintWords(d, ln);
  await paintRecording(ln, force);
}

// The heart's state in words. It follows the live rate but only changes after the new state has held for 15 seconds,
// so the headline does not flicker with every beat.
function heartState(rest) {
  if (liveState() !== "live" || !(live.bpm > 0)) return "";
  const delta = rest ? live.bpm - rest : null;
  const want = delta === null ? "on" : delta <= 12 ? "resting" : delta <= 35 ? "raised" : "high";
  const now = Date.now();
  if (!cat.name) cat = { name: want, since: now, pending: want, at: now };
  if (want !== cat.name) {
    if (cat.pending !== want) { cat.pending = want; cat.at = now; }
    else if (now - cat.at >= 15000) cat = { name: want, since: now, pending: want, at: now };
  } else cat.pending = want;
  return cat.name;
}

function paintWords(d, ln) {
  const rest = n0(d.night && d.night.have_resting_hr ? d.night.resting_hr : 0);
  const state = liveState();
  const g = ln.sleep && ln.sleep.stages && ln.sleep.stages.totals;
  const state2 = heartState(rest);
  const strain = hold(`strain:${d.day}`, d.have_strain ? n0(d.strain) : -1, 5 * 60000);
  const key = [state2 || state, state === "live" ? "" : Math.floor(live.at / 60000) + ":" + Math.floor(Date.now() / 60000), g ? Math.round(g.tst_min) : "", strain.toFixed(1), Math.round(n0(d.not_recorded_minutes) / 5), Math.round(rest)].join("|");
  if (key === painted.words) return;
  painted.words = key;
  if (state === "live" && live.bpm > 0) {
    const phrase = { resting: [`Your heart is at rest, close to your usual ${Math.round(rest)}.`], raised: [`Your heart is a little raised, above your resting ${Math.round(rest)}.`], high: [`Your heart is working hard, well above your resting ${Math.round(rest)}.`], on: ["Your heart is beating."] }[state2] || ["Your heart is beating."];
    el.lede.replaceChildren(phrase[0]);
  } else if (live.at) {
    el.lede.replaceChildren("Your band last reported ", h("b", null, clock(live.at)), `, ${ago(live.at)}.`);
  } else {
    el.lede.textContent = "No heartbeat heard yet today";
  }
  const sub = [];
  if (g && g.tst_min > 0) {
    const gap = 420 - g.tst_min;
    sub.push(`You slept ${hm(g.tst_min)} last night${gap > 20 ? `, ${hm(gap)} under the 7 hours adults need at minimum` : ", enough for an adult's 7 hour minimum"}.`);
  }
  if (strain >= 0) sub.push(`Strain so far today is ${strain.toFixed(1)} out of 21.`);
  if (n0(d.not_recorded_minutes) >= 5) sub.push(`The band recorded nothing for ${Math.round(d.not_recorded_minutes)} minutes today.`);
  el.sub.textContent = sub.join(" ");
}

function paintReadings(d, ln) {
  const n = d.night || {};
  const strainNow = hold(`strain:${d.day}`, d.have_strain ? n0(d.strain) : -1, 5 * 60000);
  data.trend(14).then((tr) => data.status().then((st) => {
    const nights = n0(st.nights);
    // Night readings are settled once a night is downloaded; strain moves slowly through the day (held for 5 minutes).
    const key = [Math.round(n0(n.resting_hr)), Math.round(n0(n.rmssd)), n0(n.resp_rate).toFixed(1), strainNow.toFixed(1), nights, tr.days.length, Math.round(n0(d.minutes) / 5)].join("|");
    if (key === painted.readings) return;
    painted.readings = key;
    const hrv = tr.days.map((x) => (x.have_hrv ? x.rmssd : 0));
    const rh = tr.days.map((x) => (x.have_resting_hr ? x.resting_hr : 0));
    const base = nights < 7 ? `Night ${Math.max(1, nights)} of 7 for a personal baseline` : "";
    const cards = [
      n.have_resting_hr ? reading({ label: "Resting heart rate", value: Math.round(n.resting_hr), unit: "bpm", context: "lowest 5-minute average while asleep" + (base ? `. ${base}` : ""), spark: rh, sparkColor: "var(--hr)" }) : reading({ label: "Resting heart rate", value: null, context: "needs a night of sleep from the band", dim: true }),
      n.have_hrv ? reading({ label: "Heart rate variability", value: Math.round(n.rmssd), unit: "ms", context: "RMSSD over the 4 hours after falling asleep", spark: hrv, sparkColor: "var(--resp)" }) : reading({ label: "Heart rate variability", value: null, context: "needs a quiet night: the band sends beat intervals mostly when you are still", dim: true }),
      n.have_resp ? reading({ label: "Breathing", value: +n0(n.resp_rate).toFixed(1), unit: "per min", decimals: 1, context: "overnight, estimated from the beat intervals" }) : reading({ label: "Breathing", value: null, context: "needs a night of beat intervals", dim: true }),
      strainNow >= 0 ? reading({ label: "Strain today", value: +strainNow.toFixed(1), unit: "of 21", decimals: 1, context: `${hm(n0(d.minutes))} worn so far`, spark: tr.days.map((x) => (x.have_strain ? x.strain : 0)), sparkColor: "var(--accent)" }) : reading({ label: "Strain today", value: null, context: "needs your date of birth in the profile", dim: true }),
    ];
    el.readings.replaceChildren(...cards);
  })).catch(() => {});
}

function paintNight(ln, d) {
  const g = ln.sleep && ln.sleep.stages;
  const nightKey = g && g.totals ? `${g.totals.final_wake}|${g.runs.length}` : "none";
  if (nightKey === painted.night) return; // last night does not change until the next download
  painted.night = nightKey;
  if (!g || !g.totals || !(g.totals.tst_min > 0)) {
    el.night.replaceChildren(section("Last night", null, empty("No night recorded yet", "Wear the band to bed and download its recording in the morning. Open Band to connect and download.")));
    return;
  }
  const t = g.totals;
  const link = h("a", "btn", "Open the full night");
  link.href = "#sleep";
  const mini = h("div");
  const body = h("div", "night-mini");
  const big = h("div", "night-big");
  big.append(h("div", "k", "Time asleep"), h("div", "v", hm(t.tst_min)), h("div", "c", `${Math.round((t.tst_min / 420) * 100)}% of 7 hours`), h("div", "tags"));
  big.querySelector(".tags").append(tag("Estimate"), tag("Low confidence", "warn"));
  body.append(big, mini);
  const actions = h("div", "actions");
  actions.append(link);
  el.night.replaceChildren(section("Last night", `In bed ${clock(Date.parse(t.rest_onset))} to ${clock(Date.parse(t.final_wake))}`, body, actions));
  const t0 = Date.parse(t.rest_onset) - 10 * 60000, t1 = Date.parse(t.final_wake) + 10 * 60000;
  recording(mini, { t0, t1, channels: [stageChannel(g.runs, { height: 84 })], animate: false });
}

async function paintRecording(ln, force) {
  // The rolling windows end on a 5 minute boundary, so the chart is stable between boundaries and redraws once per boundary.
  const now = Math.floor(Date.now() / 300000) * 300000;
  let t0, t1, step, title, sub;
  if (range === "night") {
    const g = ln.sleep && ln.sleep.stages && ln.sleep.stages.totals;
    if (!g || !(g.tst_min > 0)) { el.recHost.replaceChildren(empty("No night recorded yet", "Choose another range, or wear the band to bed.")); recKey = ""; return; }
    t0 = Date.parse(g.rest_onset) - 15 * 60000; t1 = Date.parse(g.final_wake) + 15 * 60000; step = 60;
    title = "Last night"; sub = `${clock(t0)} to ${clock(t1)}`;
  } else if (range === "day") {
    const d0 = new Date(); d0.setHours(0, 0, 0, 0);
    t0 = d0.getTime(); t1 = now; step = 120; title = "Today"; sub = "since midnight";
  } else {
    t0 = now - 24 * 3600e3; t1 = now; step = 120; title = "The last 24 hours"; sub = "ending now";
  }
  let sig;
  try { sig = await data.signals(t0, t1, step); } catch (e) { el.recHost.replaceChildren(empty("Can't draw the recording", e.message)); return; }
  if (!sig.t.length) { el.recHost.replaceChildren(empty("Nothing recorded in this window", "Wear the band and download its recording from Band.")); recKey = ""; return; }
  const key = range === "night" ? `night|${t0}|${t1}` : `${range}|${now}`;
  if (!force && key === recKey) return;
  recKey = key;
  el.recTitle.textContent = title;
  el.recSub.textContent = sub;
  const channels = [heartChannel(sig), moveChannel(sig), tempChannel(sig), beatChannel(sig)];
  if (range === "night" && ln.sleep.stages) channels.unshift(stageChannel(ln.sleep.stages.runs));
  const opts = { t0, t1, channels, gaps: findGaps(sig.t, sig.step * 1000), animate: once(`today-rec-${range}`, () => {}) };
  if (recCtl && recCtl.range === range) { recCtl.update({ t0, t1, channels, gaps: opts.gaps }); return; }
  if (recCtl) recCtl.destroy();
  recCtl = recording(el.recHost, opts);
  recCtl.range = range;
}
