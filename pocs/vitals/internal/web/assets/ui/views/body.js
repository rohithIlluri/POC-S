import { data, lastNight } from "../store.js";
import { recording, tempChannel, beatChannel, findGaps, h } from "../charts.js";
import { clock, n0, localDay } from "../format.js";
import { once } from "../motion.js";
import { section, how, empty, reading, rangeSwitch, tag } from "./shared.js";

let host, range = "night", ctl = null, built = "";

export function mount(root) { host = root; }
export function show() { refresh(true); }
export function hide() { if (ctl) { ctl.destroy(); ctl = null; } built = ""; }
export function tick() { refresh(false); }

async function refresh(force) {
  let ln, day, st;
  try { [ln, day, st] = await Promise.all([lastNight(), data.day(localDay(new Date())), data.status()]); } catch (e) { host.replaceChildren(empty("Can't read your body data", e.message)); return; }
  const d = day.summary, n = d.night || {};
  const g = ln.sleep && ln.sleep.stages && ln.sleep.stages.totals;
  const hasNight = g && g.tst_min > 0;
  const now = Date.now();
  let t0, t1, step, title, sub;
  if (range === "night" && hasNight) { t0 = Date.parse(g.rest_onset) - 10 * 60000; t1 = Date.parse(g.final_wake) + 10 * 60000; step = 60; title = "Skin temperature, last night"; sub = `${clock(t0)} to ${clock(t1)}`; }
  else { t0 = now - 24 * 3600e3; t1 = now; step = 120; title = "Skin temperature, 24 hours"; sub = "ending now"; }
  const sig = await data.signals(t0, t1, step);
  const key = range === "night" && hasNight ? `night|${g.final_wake}|${n.resp_rate}` : `day|${Math.floor(now / 300000)}|${n.resp_rate}`; // a night is settled; the 24 hour view refreshes every 5 minutes
  if (!force && key === built) return;
  built = key;

  const temps = sig.temp.filter((v) => v > 0);
  const avg = temps.length ? temps.reduce((p, q) => p + q, 0) / temps.length : 0;
  const lede = h("h1", "lede");
  if (avg) lede.append("Your skin ran at ", h("b", null, `${avg.toFixed(1)} °C`), range === "night" && hasNight ? " last night" : " over the last day", n.have_resp ? `, and you breathed ${n0(n.resp_rate).toFixed(1)} times a minute while asleep.` : ".");
  else lede.append("No skin temperature recorded yet");
  const nights = n0(st.nights);
  const sub2 = h("p", "lede-sub", nights < 7 ? `Skin temperature is most useful as a change from your own normal, and that normal needs about 7 nights. You have ${Math.max(0, nights)}.` : "Compared against your recent nights.");

  const rec = h("section", "recording");
  const head = h("div", "rec-head");
  const tt = h("div");
  tt.append(h("h2", null, title), h("div", "sub", sub));
  head.append(tt, rangeSwitch([["night", "Last night"], ["day", "24 hours"]], range, (k) => { range = k; built = ""; refresh(true); }));
  const recHost = h("div");
  rec.append(head, recHost, h("p", "rec-note", "The line is the band's skin sensor. It reads a degree or two below core body temperature and falls quickly if the band comes off, which is how we checked it."));

  const readings = h("div", "readings");
  const lastTemp = [...sig.temp].reverse().find((v) => v > 0);
  readings.append(
    avg ? reading({ label: range === "night" && hasNight ? "Average last night" : "Average over 24 hours", value: avg, unit: "°C", decimals: 1, context: temps.length ? `from ${temps.length.toLocaleString()} one-minute readings, ranging ${Math.min(...temps).toFixed(1)} to ${Math.max(...temps).toFixed(1)}` : "" }) : reading({ label: "Skin temperature", value: null, dim: true, context: "wear the band" }),
    lastTemp ? reading({ label: "Latest reading", value: lastTemp, unit: "°C", decimals: 1, context: "the most recent minute recorded" }) : reading({ label: "Latest reading", value: null, dim: true }),
    n.have_resp ? reading({ label: "Breathing while asleep", value: n.resp_rate, unit: "per min", decimals: 1, context: "estimated from the beat intervals; adults at rest are usually 12 to 20" }) : reading({ label: "Breathing while asleep", value: null, dim: true, context: "needs a night of beat intervals" }),
  );

  const oxy = h("div", "calm-card");
  oxy.append(h("h3", null, "Blood oxygen"), h("p", null, "The band measures this itself, in short windows about every 19 minutes while you sleep, and stores a percentage. We read those values but do not show them. Nothing has checked them against a fingertip oximeter yet, and a health number you might act on should be checked first."), tag("Not shown until validated", "warn"));

  host.replaceChildren(lede, sub2, rec,
    section("Your body, measured", null, readings),
    section("What the band also measures", null, oxy),
    section("How to read these", null,
      how("Skin temperature", "The sensor sits against your wrist, so it reads cooler than the inside of your body and follows the room and what you are doing. It is warmest while you sleep and cools when you are active outdoors. A single reading says little; what helps is how tonight compares with your normal nights, for example a night that runs warmer than usual can accompany illness, alcohol or a hot room. That comparison needs about a week of nights, so we do not show one yet."),
      how("Breathing rate", "Your breathing speeds and slows the heart slightly with each breath, so the rhythm of the beat intervals carries your breathing rate. We estimate it from the overnight beat intervals. It is toward the upper end of the usual adult range and has not been checked against a direct measure, so treat it as a trend to watch, not a clinical value."),
    ),
  );
  if (ctl) ctl.destroy();
  if (!sig.t.length) { recHost.replaceChildren(empty("Nothing recorded in this window", "Wear the band and download its recording from Band.")); return; }
  ctl = recording(recHost, { t0, t1, channels: [tempChannel(sig, { height: 190 }), beatChannel(sig, { height: 38 })], gaps: findGaps(sig.t, step * 1000, Math.max(120000, step * 2000)), animate: once(`body-rec-${range}`, () => {}) });
}
