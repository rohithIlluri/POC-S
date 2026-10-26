// The home page. Three rings (recovery, strain, sleep), the readings behind them, and the last 24 hours, all on one
// page. Anything that has more to say expands in place: the detail views (heart, activity, sleep, body, band) are
// the same modules as before, shown inside a panel instead of on a page of their own.
import { data, lastNight } from "../store.js";
import { h, s } from "../charts.js";
import { hm, clock, ago, n0, localDay } from "../format.js";
import { reduced } from "../motion.js";
import { tag, hold, reading } from "./shared.js";
import { syncState } from "../sync.js";
import * as today from "./today.js";
import * as sleep from "./sleep.js";
import * as heart from "./heart.js";
import * as activity from "./activity.js";
import * as body from "./body.js";
import * as band from "./band.js";
import * as tagcard from "./tagcard.js";

const views = { sleep, heart, activity, body, band };
const SLEEP_TARGET_MIN = 420; // 7 hours, the least an adult needs (Watson et al. 2015, AASM/SRS consensus)
const CIRC = 2 * Math.PI * 52;

let root, strip, heroHost, ringRow, tileRow, tagHost, timelineHost, bandHost;
const cards = {};
const panels = { rings: null, tiles: null };
const mounted = new Set();
const painted = { strip: "", tiles: "" };
let bandClock = { state: "unknown", drift: 0, since: 0 }; // the band's clock, as the Bluetooth code last reported it
window.addEventListener("vitals:clock", (e) => { bandClock = { ...e.detail, since: Date.now() }; painted.strip = ""; });
let last = null; // the last good set of readings, kept on screen if the server stops answering

export function mount(host) {
  root = host;
  root.classList.add("dash");
  strip = h("div", "strip");
  strip.setAttribute("role", "status");
  heroHost = h("div", "hero-host");

  ringRow = h("div", "rings");
  ringRow.append(
    (cards.recovery = makeCard("recovery", "Recovery")).btn,
    (cards.strain = makeCard("strain", "Strain")).btn,
    (cards.sleep = makeCard("sleep", "Sleep")).btn,
  );
  panels.rings = makePanel("rings");
  tileRow = h("div", "tiles");
  panels.tiles = makePanel("tiles");
  tagHost = h("section");
  timelineHost = h("div", "timeline");
  bandHost = h("details", "bandcard");
  const sum = h("summary", null, "Band connection");
  bandHost.append(sum);
  bandHost.addEventListener("toggle", () => {
    if (bandHost.open) openBand(); else closeBand();
  });

  root.append(strip, heroHost, ringRow, panels.rings.el, tileRow, panels.tiles.el, tagHost, timelineHost, bandHost);
  tagcard.mount(tagHost);
  today.mount(heroHost, timelineHost);
  today.show();
  window.addEventListener("hashchange", fromHash);
  fromHash();
}

export function show() { refresh(true); }
export function hide() {}
export function tick() {
  refresh(false);
  today.tick();
  tagcard.tick();
  for (const k of ["rings", "tiles"]) {
    const p = panels[k];
    if (p.key && views[p.view]) views[p.view].tick?.();
  }
  if (bandHost.open) band.tick?.();
}

// ---- expanding ------------------------------------------------------------------------------------------
const RING_VIEW = { recovery: "heart", strain: "activity", sleep: "sleep" };
const TILE_VIEW = { rhr: "heart", hrv: "heart", resp: "heart", temp: "body", battery: "band" };
const TITLE = { recovery: "Recovery in detail", strain: "Strain in detail", sleep: "Last night in detail", rhr: "Resting heart rate", hrv: "Heart rate variability", resp: "Breathing", temp: "Skin temperature", battery: "Band battery" };

function makePanel(group) {
  const el = h("section", "panel");
  el.hidden = true;
  const head = h("div", "panel-head");
  const title = h("h2");
  const close = h("button", "btn quiet", "Close");
  close.type = "button";
  head.append(title, close);
  const bodyEl = h("div", "panel-body");
  el.append(head, bodyEl);
  const p = { el, title, bodyEl, key: "", view: "", group };
  close.addEventListener("click", () => closePanel(p, true));
  return p;
}

function closePanel(p, refocus) {
  if (!p.key) return;
  const prev = p.view;
  views[prev]?.hide?.();
  const btn = document.querySelector(`[data-open="${p.key}"]`);
  if (btn) btn.setAttribute("aria-expanded", "false");
  p.key = "";
  p.view = "";
  p.el.hidden = true;
  if (refocus && btn) btn.focus({ preventScroll: true });
  if (location.hash && /^#(recovery|strain|sleep|rhr|hrv|resp|temp|battery)$/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
}

function openPanel(p, key, viewName) {
  if (p.key === key) { closePanel(p, false); return; }
  if (p.key) closePanel(p, false);
  const host = document.getElementById(`view-${viewName}`);
  if (!host) return;
  p.key = key;
  p.view = viewName;
  p.title.textContent = TITLE[key] || "";
  p.bodyEl.replaceChildren(host);
  host.hidden = false;
  if (!mounted.has(viewName)) { views[viewName].mount(host); mounted.add(viewName); }
  views[viewName].show?.();
  p.el.hidden = false;
  const btn = document.querySelector(`[data-open="${key}"]`);
  if (btn) btn.setAttribute("aria-expanded", "true");
  p.el.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
}

function openBand() {
  const host = document.getElementById("view-band");
  if (!host) return;
  if (host.parentNode !== bandHost) bandHost.append(host);
  host.hidden = false;
  if (!mounted.has("band")) { band.mount(host); mounted.add("band"); }
  band.show?.();
}
function closeBand() { band.hide?.(); }

export function openBandCard() {
  bandHost.open = true;
  bandHost.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
}

function fromHash() {
  const key = (location.hash || "").slice(1);
  if (key === "band") { openBandCard(); return; }
  if (RING_VIEW[key] && panels.rings.key !== key) openPanel(panels.rings, key, RING_VIEW[key]);
  else if (TILE_VIEW[key] && panels.tiles.key !== key) openPanel(panels.tiles, key, TILE_VIEW[key]);
}

// ---- the rings ------------------------------------------------------------------------------------------
function makeCard(kind, title) {
  const btn = h("button", "ringcard");
  btn.type = "button";
  btn.dataset.open = kind;
  btn.dataset.kind = kind;
  btn.setAttribute("aria-expanded", "false");
  const wrap = h("div", "ring");
  const svg = s("svg", { viewBox: "0 0 120 120", "aria-hidden": "true" });
  const track = s("circle", { cx: 60, cy: 60, r: 52, class: "ring-track" });
  const arc = s("circle", { cx: 60, cy: 60, r: 52, class: "ring-arc", transform: "rotate(-90 60 60)", "stroke-dasharray": CIRC.toFixed(2), "stroke-dashoffset": CIRC.toFixed(2) });
  svg.append(track, arc);
  const mid = h("div", "ring-mid");
  const num = h("div", "ring-num", "--");
  const sub = h("div", "ring-sub");
  mid.append(num, sub);
  wrap.append(svg, mid);
  const text = h("div", "rc-text");
  const name = h("h2", "rc-title", title);
  const word = h("div", "rc-word");
  const ctx = h("p", "rc-ctx");
  const tags = h("div", "tags");
  text.append(name, word, ctx, tags);
  const more = h("span", "rc-more", "Details");
  more.setAttribute("aria-hidden", "true");
  btn.append(wrap, text, more);
  btn.addEventListener("click", () => openPanel(panels.rings, kind, RING_VIEW[kind]));
  return { btn, arc, num, sub, word, ctx, tags, key: "", drawn: false };
}

function setText(node, text) { if (node.textContent !== text) node.textContent = text; }

function paintCard(c, m) {
  const key = JSON.stringify(m);
  if (key === c.key) return;
  c.key = key;
  c.btn.dataset.tone = m.tone || "none";
  c.btn.dataset.dim = String(!!m.dim);
  c.btn.style.setProperty("--ring", m.color || "var(--line)");
  const target = CIRC * (1 - Math.max(0, Math.min(1, m.fill || 0)));
  if (!c.drawn && !reduced()) { // the first time a ring is drawn it fills from empty; after that it only eases
    c.drawn = true;
    requestAnimationFrame(() => c.arc.setAttribute("stroke-dashoffset", target.toFixed(2)));
  } else {
    c.drawn = true;
    c.arc.setAttribute("stroke-dashoffset", target.toFixed(2));
  }
  setText(c.num, m.num);
  c.num.dataset.long = String(m.num.length > 4);
  setText(c.sub, m.sub || "");
  setText(c.word, m.word || "");
  setText(c.ctx, m.ctx || "");
  c.tags.replaceChildren(...(m.tags || []).map(([t, cls]) => tag(t, cls)));
}

const STRAIN_WORD = (v) => (v < 10 ? "Light" : v < 14 ? "Moderate" : v < 18 ? "High" : "Very high");
const TIER_WORD = { low: "Low", moderate: "Moderate", high: "High" };
const TIER_COLOR = { low: "var(--bad)", moderate: "var(--warn)", high: "var(--ok)" };

function recoveryModel(vm) {
  const { recovery, nightD, readiness } = vm;
  const n = nightD && nightD.night ? nightD.night : null;
  const have = n && n.have_hrv && n.have_resting_hr;
  const last = have ? `Last night: HRV ${Math.round(n.rmssd)} ms, resting heart rate ${Math.round(n.resting_hr)}.` : "";
  if (recovery && recovery.Score != null) {
    const sc = Math.round(recovery.Score);
    return { fill: recovery.Score / 100, color: TIER_COLOR[recovery.Tier], tone: recovery.Tier, num: `${sc}%`, word: TIER_WORD[recovery.Tier] || "", ctx: `${last} Compared with your own last ${readiness.recovery ? readiness.recovery.have : "few"} nights.`.trim(), tags: recovery.Full ? [["Estimate", "est"]] : [["Estimate", "est"], ["Still calibrating", "warn"]] };
  }
  const r = readiness.recovery || { have: 0, provisional: 7 };
  const need = r.provisional || 7;
  return { fill: Math.min(1, r.have / need), color: "var(--ink-2)", tone: "calibrating", dim: true, num: `${r.have}/${need}`, sub: "nights", word: "Calibrating", ctx: `Recovery compares a night with your own normal, so it needs ${need} nights. ${last}`.trim(), tags: [["Needs more nights", "warn"]] };
}

function strainModel(vm) {
  const d = vm.today;
  if (!d || !d.have_strain) return { fill: 0, tone: "none", dim: true, num: "--", word: "No reading", ctx: "Strain needs your date of birth in the profile, and some time worn.", tags: [] };
  const v = hold(`strain:${d.day}`, n0(d.strain), 5 * 60000);
  return { fill: v / 21, color: "var(--accent)", tone: "strain", num: v.toFixed(1), sub: "of 21", word: STRAIN_WORD(v), ctx: `${hm(n0(d.minutes))} worn today.${n0(d.raised_still_minutes) >= 10 ? ` ${hm(d.raised_still_minutes)} of it was a raised heart rate while you barely moved${n0(d.raised_still_strain) >= 0.5 ? `, about ${d.raised_still_strain.toFixed(1)} of the strain` : ""}.` : " Updates every few minutes."}`, tags: [["Estimate", "est"]] };
}

function sleepModel(vm) {
  const g = vm.ln && vm.ln.sleep && vm.ln.sleep.stages && vm.ln.sleep.stages.totals;
  if (!g || !(g.tst_min > 0)) return { fill: 0, tone: "none", dim: true, num: "--", word: "No night yet", ctx: "Wear the band to bed, then download its recording in the morning.", tags: [] };
  const pct = Math.round((g.tst_min / SLEEP_TARGET_MIN) * 100);
  const where = `In bed ${clock(Date.parse(g.rest_onset))} to ${clock(Date.parse(g.final_wake))}.`;
  return { fill: Math.min(1, g.tst_min / SLEEP_TARGET_MIN), color: "var(--st-rem)", tone: "sleep", num: hm(g.tst_min), sub: "asleep", word: `${pct}% of 7 hours`, ctx: where, tags: [["Estimate", "est"], ["Low confidence", "warn"]] };
}

// ---- readings -------------------------------------------------------------------------------------------
function tileModels(vm) {
  const n = (vm.nightD && vm.nightD.night) || {};
  const tr = vm.trend;
  const rh = tr ? tr.days.map((x) => (x.have_resting_hr ? x.resting_hr : 0)) : [];
  const hv = tr ? tr.days.map((x) => (x.have_hrv ? x.rmssd : 0)) : [];
  const out = [];
  out.push(["rhr", n.have_resting_hr ? { label: "Resting heart rate", value: Math.round(n.resting_hr), unit: "bpm", context: "lowest 5-minute average asleep", spark: rh, sparkColor: "var(--hr)" } : { label: "Resting heart rate", value: null, context: "needs a night from the band", dim: true }]);
  out.push(["hrv", n.have_hrv ? { label: "Heart rate variability", value: Math.round(n.rmssd), unit: "ms", context: "RMSSD, 4 hours after falling asleep", spark: hv, sparkColor: "var(--resp)" } : { label: "Heart rate variability", value: null, context: "needs a quiet night of beat intervals", dim: true }]);
  out.push(["resp", n.have_resp ? { label: "Breathing", value: +n0(n.resp_rate).toFixed(1), unit: "per min", decimals: 1, context: "overnight, estimated, not checked against a reference" } : { label: "Breathing", value: null, context: "needs a night of beat intervals", dim: true }]);
  const t = vm.skinTemp;
  out.push(["temp", t ? { label: "Skin temperature", value: +t.toFixed(1), unit: "°C", decimals: 1, context: "at the wrist, in the last 15 minutes" } : { label: "Skin temperature", value: null, context: "none in the last 15 minutes: off the wrist or not downloaded", dim: true }]);
  const b = vm.battery;
  out.push(["battery", b && b.have ? { label: "Band battery", value: Math.round(b.soc), unit: "%", context: b.charging ? "charging" : n0(b.hours_left) > 0 ? `about ${hm(b.hours_left * 60)} left` : "level from the band's own log" } : { label: "Band battery", value: null, context: "download the band's recording once to learn it", dim: true }]);
  return out;
}

function paintTiles(vm) {
  const models = tileModels(vm);
  const key = JSON.stringify(models);
  if (key === painted.tiles) return;
  painted.tiles = key;
  tileRow.replaceChildren(...models.map(([k, m]) => {
    const b = h("button", "tile");
    b.type = "button";
    b.dataset.open = k;
    b.setAttribute("aria-expanded", String(panels.tiles.key === k));
    b.append(reading(m));
    b.addEventListener("click", () => {
      if (k === "battery") { if (bandHost.open) bandHost.open = false; else openBandCard(); return; }
      openPanel(panels.tiles, k, TILE_VIEW[k]);
    });
    return b;
  }));
}

// ---- the status strip ------------------------------------------------------------------------------------
function problems(vm) {
  const out = [];
  if (vm.offline) out.push(["bad", "Can't reach the vitals server on this computer. Showing the last numbers it gave. Start it again with: vitals serve"]);
  const hint = document.getElementById("strap-clock-hint");
  if (hint && !hint.hidden && /not set|1971/i.test(hint.textContent)) out.push(["bad", "The band's clock is not set, so it is not saving anything. Open the Band card and press Set clock.", "Open Band"]);
  if (bandClock.state === "wrong" && Date.now() - bandClock.since > 5000) {
    const secs = Math.abs(bandClock.drift);
    const off = bandClock.valid ? `${secs < 90 ? `${secs} seconds` : hm(secs / 60)} ${bandClock.drift < 0 ? "behind" : "ahead"}` : "not set";
    out.push(["warn", `The band's clock is ${off}. Autopilot is setting it, and tries again every 30 seconds until it takes. Until then what the band records gets wrong times.`]);
  }
  const b = vm.battery;
  if (b && b.have && b.soc < 20 && !b.charging) out.push(["warn", `The band is at ${Math.round(b.soc)}%. Charge it soon: if it runs out it loses its clock and records nothing until the clock is set again.`]);
  const st = syncState();
  const age = vm.lastDownload ? Date.now() - vm.lastDownload : Infinity;
  if (st !== "syncing" && vm.lastDownload && age > 2 * 3600000) out.push(["warn", `Nothing has been downloaded from the band for ${ago(vm.lastDownload).replace(" ago", "")}. Connect the band to catch up.`]);
  const nr = n0(vm.today && vm.today.not_recorded_minutes);
  if (nr >= 30) out.push(["info", `The band recorded nothing for ${hm(nr)} today: off the wrist, charging without data, or not downloaded yet.`]);
  return out;
}

function paintStrip(vm) {
  const list = problems(vm);
  const d = vm.today;
  const calm = d ? `${vm.days} ${vm.days === 1 ? "day" : "days"} of data · ${hm(n0(d.minutes))} recorded today${vm.lastDownload ? ` · downloaded ${ago(vm.lastDownload)}` : ""}` : "";
  const key = JSON.stringify([list, calm.replace(/downloaded .*/, "")]);
  if (key === painted.strip) return;
  painted.strip = key;
  const rows = list.map(([level, text, action]) => {
    const row = h("div", `alert alert-${level}`);
    row.append(h("span", null, text));
    if (action) {
      const b = h("button", "btn quiet", action);
      b.type = "button";
      b.addEventListener("click", () => openBandCard());
      row.append(b);
    }
    return row;
  });
  if (calm) rows.push(h("div", "calm", calm));
  strip.replaceChildren(...rows);
}

// ---- refresh ----------------------------------------------------------------------------------------------
async function refresh() {
  const todayKey = localDay(new Date());
  const [dayR, lnR, stR, batR, hsR, trR] = await Promise.allSettled([data.day(todayKey), lastNight(), data.status(), data.battery(), data.history(), data.trend(14)]);
  const ok = (r) => (r.status === "fulfilled" ? r.value : undefined);
  const offline = [dayR, stR, hsR].some((r) => r.status === "rejected" && r.reason && r.reason.offline);
  if (!ok(dayR) && !last) {
    const msg = dayR.reason && dayR.reason.message ? dayR.reason.message : "unknown error";
    strip.replaceChildren(h("div", "alert alert-bad", `Can't read the stored recording: ${msg}`));
    painted.strip = "";
    return;
  }
  const ln = ok(lnR) || (last && last.ln);
  let nightD = null;
  if (ln) {
    if (ln.date === todayKey) nightD = ok(dayR) ? ok(dayR).summary : null;
    else nightD = await data.day(ln.date).then((x) => x.summary).catch(() => null);
  }
  const dayV = ok(dayR);
  const st = ok(stR) || (last && last.st) || {};
  const readiness = {};
  for (const r of st.readiness || []) readiness[r.metric] = r;
  const hs = ok(hsR);
  const lastDownload = hs && hs.synced_at ? hs.synced_at * 1000 : last ? last.lastDownload : 0;
  let recovery = null;
  if (ln && ln.date === todayKey && dayV) recovery = dayV.recovery || null;
  else if (ln) recovery = await data.day(ln.date).then((x) => x.recovery || null).catch(() => null);

  let skinTemp = last ? last.skinTemp : null;
  try {
    const now = Date.now();
    const sig = await data.signals(now - 15 * 60000, now, 60);
    const ts = (sig.temp || []).filter((v) => v > 15);
    skinTemp = ts.length ? hold("skintemp", ts[ts.length - 1], 5 * 60000) : null;
  } catch (e) { /* keeps the previous reading */ }

  const vm = {
    offline,
    today: dayV ? dayV.summary : last ? last.today : null,
    ln, nightD, recovery, readiness,
    battery: ok(batR) || (last && last.battery),
    trend: ok(trR) || (last && last.trend),
    days: n0(st.days),
    lastDownload, skinTemp,
  };
  last = vm;
  paintCard(cards.recovery, recoveryModel(vm));
  paintCard(cards.strain, strainModel(vm));
  paintCard(cards.sleep, sleepModel(vm));
  paintTiles(vm);
  paintStrip(vm);
  window.dispatchEvent(new CustomEvent("vitals:download", { detail: lastDownload }));
}
