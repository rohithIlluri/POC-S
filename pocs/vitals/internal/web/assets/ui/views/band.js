import { data } from "../store.js";
import { batteryChart } from "../figures.js";
import { h } from "../charts.js";
import { clock, hm, n0, ago, localDay, dayName } from "../format.js";
import { countTo } from "../motion.js";
import { section, how, tag, facts, empty, stableNumber } from "./shared.js";
import { once } from "../motion.js";

let host, top, bottom, built = "";

export function mount(root) {
  host = root;
  top = root.querySelector("#band-top");
  bottom = root.querySelector("#band-bottom");
}
export function show() { refresh(true); }
export function hide() {}
export function tick() { refresh(false); }

const CAPS = [
  ["Heart rate", "Optical sensor on the wrist, about once a second.", "Used", "ok"],
  ["Beat-to-beat intervals", "Sent mostly when you are still: about 89% of beats asleep, under 15% awake. Basis for variability and breathing.", "Used", "ok"],
  ["Motion", "Accelerometer: movement and orientation, once a second. Basis for sleep and activity.", "Used", "ok"],
  ["Skin temperature", "A skin sensor and a second, coarser board sensor. Confirmed by taking the band off.", "Shown, baseline pending", "est"],
  ["Wear detection", "The band stops recording when it comes off your wrist and resumes when it goes back on.", "Used", "ok"],
  ["Battery", "Level and drain from the band's own log, as fresh as the last download.", "Used", "ok"],
  ["Sleep state", "The band's own rule: about 14 minutes of stillness counts as asleep. Motion only, so it runs long.", "Shown as a comparison", "est"],
  ["Blood oxygen", "Measured on the band in short windows during sleep. Not checked against an oximeter.", "Not shown", "warn"],
  ["Step counter", "A counter that rises as you walk. Its scale is unchecked.", "Not shown", "warn"],
  ["Pulse waveform", "A raw 25 Hz optical signal for 40 seconds every 20 minutes. Stored, not used.", "Stored only", ""],
];

async function refresh(force) {
  let bat, hs, status, day, hl;
  try { [bat, hs, status, day, hl] = await Promise.all([data.battery(), data.history(), data.status(), data.day(localDay(new Date())), data.health()]); } catch (e) { top.replaceChildren(empty("Can't read the band's status", e.message)); return; }
  const d = day.summary;
  // The battery changes only when the band's log is downloaded; the recording-health numbers move slowly. Neither
  // should redraw with every live sample, so the key is the last download plus a 5 minute bucket.
  const key = `${bat.at}|${bat.soc}|${hs.synced_at}|${Math.floor(Date.now() / 300000)}`;
  if (!force && key === built) return;
  built = key;

  const lede = h("h1", "lede");
  if (bat.have) {
    if (bat.charging) lede.append("Your band is ", h("b", null, `charging at ${Math.round(bat.soc)}%`), ".");
    else lede.append("Your band is at ", h("b", null, `${Math.round(bat.soc)}%`), bat.hours_left > 0 ? `, about ${hm(bat.hours_left * 60)} from empty.` : ".");
  } else lede.append("The band's battery is not known yet");
  const sub = h("p", "lede-sub", bat.have ? (bat.soc < 20 && !bat.charging ? "Charge it soon. If it runs out it loses its clock and records nothing until the clock is set again." : "The level comes from the band's own log, so it is only as fresh as the last download.") : "Download the band's recording once and its battery history appears here.");

  const pct = h("div", "battery");
  const num = h("span", "pct");
  pct.append(num, h("small", "muted", bat.have ? `as of ${clock(Date.parse(bat.at))}` : ""));
  if (bat.have) { const n = h("span"); stableNumber("battery", n, Math.round(bat.soc), { decimals: 0 }); num.append(n, h("small", null, "%")); } else num.textContent = "--";
  const chartHost = h("div", "fig");
  const batRow = h("div", "band-grid");
  const lc = h("div");
  lc.append(pct, h("p", "muted", bat.have && bat.drain_per_hour > 0 ? `Losing about ${n0(bat.drain_per_hour).toFixed(1)} percentage points an hour.` : ""), bat.have && bat.soc < 20 && !bat.charging ? tag("Charge soon", "bad") : h("span"));
  batRow.append(lc, chartHost);
  top.replaceChildren(lede, sub, section(null, null, batRow));
  batteryChart(chartHost, (bat.series || []).map((p) => ({ t: p.t, soc: p.soc })), { drainPerHour: bat.charging ? 0 : n0(bat.drain_per_hour), animate: once("band-battery-chart", () => {}) });

  const lastSync = hs.synced_at ? hs.synced_at * 1000 : 0;
  const worn = n0(d.minutes), missing = n0(d.not_recorded_minutes);
  const caps = h("ul", "caps");
  for (const [name, desc, state, cls] of CAPS) {
    const li = h("li");
    li.append(h("span", "n", name), tag(state, cls || "est"), h("span", "d", desc));
    li.querySelector(".tag").classList.add("s");
    caps.append(li);
  }
  bottom.replaceChildren(
    section("Recording health", null, facts([
      ["Last download", lastSync ? `${clock(lastSync)}, ${ago(lastSync)}` : "none yet"],
      ["Worn today", hm(worn)],
      ["Not recorded today", missing >= 1 ? `${Math.round(missing)} minutes` : "no gaps"],
      ["Newest record", hl.last_history_record ? `#${hl.last_history_record.toLocaleString()}` : "none"],
      ["Stored on this computer", `${(n0(status.db_bytes) / 1048576).toFixed(1)} MB over ${n0(status.days)} days`],
      ["First day recorded", status.day_zero || "none"],
    ])),
    section("What this band measures", "Everything the band sends, and what this app does with it.", caps),
    section("How the band records", null,
      how("The band records on its own", "It keeps its recording in its own memory whether or not anything is connected, so a night with the computer off is still on the band in the morning. Downloading copies it here, and the band is only told it may free that memory after it is safely stored."),
      how("The clock matters", "The band only records while its clock is set. If the battery runs flat it loses the clock and stops saving until the clock is set again, which this page does for you when you connect. That is why the battery level is the first thing on this page."),
      how("Why it pauses when you take it off", "It detects your wrist with a touch sensor and the optical sensor together, and stops writing records while it is off. The gap in the recording is the time it was off; no record numbers are lost."),
    ),
  );
}
