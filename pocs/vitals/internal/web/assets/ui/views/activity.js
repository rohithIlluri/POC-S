import { data } from "../store.js";
import { recording, heartChannel, moveChannel, findGaps, h } from "../charts.js";
import { arcGauge, zoneBars, hourBars, trend } from "../figures.js";
import { hm, n0, clock, localDay, shortDay } from "../format.js";
import { once } from "../motion.js";
import { section, how, empty, facts, trimLeading } from "./shared.js";
import { chipRow, kindName, addTag, removeTag } from "../tags.js";

let host, ctl = null, built = "";
const ZONE_NAME = ["Resting", "Light", "Moderate", "Hard", "Very hard", "Maximum"];
const ZONE_RANGE_MAX = ["under 50% of max", "50 to 60%", "60 to 70%", "70 to 80%", "80 to 90%", "90% and up"];
const ZONE_RANGE_RESERVE = ["under 40% of reserve", "40 to 50%", "50 to 60%", "60 to 70%", "70 to 80%", "80% and up"];
const ZONE_COLOR = ["var(--line)", "color-mix(in srgb, var(--hr) 22%, var(--line))", "color-mix(in srgb, var(--hr) 42%, var(--line))", "color-mix(in srgb, var(--hr) 62%, var(--line))", "color-mix(in srgb, var(--hr) 82%, var(--line))", "var(--hr)"];

// Stretches where the heart was working and the wrist was not. The band cannot say why, so this only describes them.
function stillSection(d) {
  const eps = d.raised_still || [];
  if (!eps.length) return h("span");
  const rows = h("div", "still-rows");
  const slots = [];
  for (const e of eps) {
    const row = h("div", "still-row");
    const text = h("p");
    text.append(h("b", null, `${clock(e.start_ms)} to ${clock(e.end_ms)}`), ` · ${hm(e.minutes)} · heart rate averaged ${Math.round(e.avg_hr)}, peaked at ${Math.round(e.peak_hr)}, with almost no movement at the wrist.`);
    const slot = h("div", "still-tag");
    row.append(text, slot);
    rows.append(row);
    slots.push([e, slot]);
  }
  fillTags(slots, d.day);
  const share = n0(d.raised_still_strain);
  return section("Raised while you were still", `${hm(n0(d.raised_still_minutes))} of today your heart rate was well above resting while the band felt almost no movement${share >= 0.5 ? `, about ${share.toFixed(1)} of today's strain` : ""}.`, rows,
    how("What can cause this", "A heart that is working while the wrist is still. Nicotine, caffeine, stress or anxiety, a hot room, a large meal, dehydration, poor sleep and the start of an illness can all do it, and so can cycling or lifting, where the wrist barely moves. The band cannot tell these apart, so nothing is taken off your strain. If one of these stretches was not exercise, read that part of strain as your body under load rather than training."),
  );
}

// Under each stretch: what was it? A tag that starts inside the stretch, or within the hour before it, belongs to it.
async function fillTags(slots, day) {
  const from = new Date(day + "T00:00:00").getTime() - 3600000, to = from + 26 * 3600000;
  let tags;
  try { tags = (await data.tags(from, to)).tags; } catch (e) { return; }
  for (const [e, slot] of slots) {
    const mine = tags.filter((t) => t.start_ms >= e.start_ms - 3600000 && t.start_ms <= e.end_ms);
    slot.replaceChildren();
    if (mine.length) {
      for (const t of mine) {
        const tagged = h("span", "tagged");
        tagged.append(`Tagged ${kindName(t.kind).toLowerCase()} `);
        const rm = h("button", "btn quiet", "Remove");
        rm.type = "button";
        rm.addEventListener("click", async () => { rm.disabled = true; try { await removeTag(t.id); } catch (err) { rm.disabled = false; return; } fillTags(slots, day); });
        tagged.append(rm);
        slot.append(tagged);
      }
      continue;
    }
    slot.append(h("span", "muted small", "What was it? "), chipRow(async (kind, btn) => {
      btn.disabled = true;
      try { await addTag({ start_ms: e.start_ms, end_ms: e.end_ms, kind }); } catch (err) { btn.disabled = false; return; }
      fillTags(slots, day);
    }));
  }
}

export function mount(root) { host = root; }
export function show() { refresh(true); }
export function hide() { if (ctl) { ctl.destroy(); ctl = null; } built = ""; }
export function tick() { refresh(false); }

async function refresh(force) {
  let day, tr;
  try { [day, tr] = await Promise.all([data.day(localDay(new Date())), data.trend(14)]); } catch (e) { host.replaceChildren(empty("Can't read your activity", e.message)); return; }
  const d = day.summary;
  // Today-so-far figures move slowly: redraw at most every 5 minutes, quietly, instead of with every heartbeat.
  const key = `${Math.floor(Date.now() / 300000)}|${Math.round(n0(d.strain) * 10)}`;
  if (!force && key === built) return;
  built = key;
  const animate = once("activity-first", () => {});
  if (!d.samples) { host.replaceChildren(empty("Nothing recorded today", "Wear the band and download its recording from Band.")); return; }

  const zones = d.zones_minutes || [];
  const reserve = d.zone_basis === "reserve";
  const ZONE_RANGE = reserve ? ZONE_RANGE_RESERVE : ZONE_RANGE_MAX;
  const hard = zones.slice(2).reduce((p, q) => p + n0(q), 0);
  const lede = h("h1", "lede");
  if (d.have_strain) lede.append("Strain is ", h("b", null, `${n0(d.strain).toFixed(1)} out of 21`), " so far today.");
  else lede.append("Strain needs your date of birth in the profile.");
  const sub = h("p", "lede-sub", `You have worn the band for ${hm(n0(d.minutes))} today and spent ${hm(hard)} at moderate effort or harder. Your highest heart rate was ${Math.round(n0(d.max_hr))} bpm.`);

  // ---- gauge and zones
  const gaugeHost = h("div", "gauge-host");
  const zonesHost = h("div");
  const split = h("div", "split");
  const left = h("div", "gauge-col");
  left.append(gaugeHost, h("p", "muted small", d.have_strain ? `Training load ${Math.round(n0(d.edwards))}. Strain is our own 0 to 21 scale on that load, so it is not comparable with other apps.` : ""));
  split.append(left, zonesHost);

  // ---- recording of today
  const rec = h("section", "recording");
  const head = h("div", "rec-head");
  const title = h("div");
  title.append(h("h2", null, "Today so far"), h("div", "sub", "heart rate and movement since midnight"));
  head.append(title);
  const recHost = h("div");
  rec.append(head, recHost);

  const hoursHost = h("div", "fig");
  const trendHost = h("div", "fig");

  host.replaceChildren(
    lede, sub,
    section("Effort today", reserve ? `Time at each effort level, set by how far your heart rate rose from your resting ${Math.round(n0(d.zone_rest_hr))} bpm toward your maximum. Ordinary seated and walking-around heart rates do not count.` : "Time at each effort level, set by what share of your maximum heart rate you reached.", split),
    stillSection(d),
    rec,
    section("Moving and still", "Minutes in each hour the band felt you moving. This is the band's own movement sensor, so it counts walking, typing and fidgeting alike.", hoursHost),
    section("Strain by day", "Each day's strain once the day is over, so far.", trendHost),
    section("How to read these", null,
      how("What strain is", `Strain adds up how long your heart spent in each zone, weighting harder zones more (the Edwards method, a published training-load measure), and maps the total onto 0 to 21.${reserve ? " Zones start at 40% of the way from your resting heart rate to your maximum, the lower edge of moderate effort in the American College of Sports Medicine's scale, so a day at a desk scores low." : ""} Your maximum heart rate comes from your age (Tanaka's formula), which can be off by about 10 bpm for any one person, so treat strain as a guide to a hard day versus an easy one.`),
      how("Steps", "The band has what looks like a step counter, and it rises when you walk. We have not checked its scale against a counted walk, so we do not show steps yet."),
    ),
  );

  arcGauge(gaugeHost, n0(d.strain), 21, { label: "of 21", color: "var(--hr)", animate });
  zoneBars(zonesHost, zones.map((m, i) => ({ name: `${ZONE_NAME[i]}, ${ZONE_RANGE[i]}`, minutes: n0(m), color: ZONE_COLOR[i] })), { animate });
  trend(trendHost, trimLeading(tr.days.map((x) => ({ label: shortDay(new Date(x.day + "T12:00:00").getTime()), v: x.have_strain ? x.strain : 0 }))), { color: "var(--accent)", unit: "strain", decimals: 1 });

  const d0 = new Date(); d0.setHours(0, 0, 0, 0);
  const now = Date.now();
  const sig = await data.signals(d0.getTime(), now, 60);
  const perHour = new Map();
  sig.t.forEach((t, i) => {
    const k = new Date(t).setMinutes(0, 0, 0);
    perHour.set(k, (perHour.get(k) || 0) + (sig.move[i] > 0.03 ? 1 : 0));
  });
  const items = [...perHour.entries()].sort((a, b) => a[0] - b[0]).map(([t, v]) => ({ t, v, partial: t === new Date(now).setMinutes(0, 0, 0) }));
  hourBars(hoursHost, items, { max: 60, unit: "min moving" });
  if (ctl) ctl.destroy();
  ctl = recording(recHost, { t0: d0.getTime(), t1: now, channels: [heartChannel(sig, { height: 150 }), moveChannel(sig, { height: 60 })], gaps: findGaps(sig.t, 60000), animate: once("activity-rec", () => {}) });
}
