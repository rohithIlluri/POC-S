// The shell: the live status chip, the header's sync button, and a heartbeat that keeps the page fresh. The page
// itself is views/dashboard.js; the other modules in views/ are its expandable details.
import { data, invalidate } from "./store.js";
import { clock, ago } from "./format.js";
import { live, setLive, liveState } from "./live.js";
import * as dashboard from "./views/dashboard.js";
import { initSync, setLastDownload } from "./sync.js";

const homeHost = document.getElementById("view-today");

// ---- live heart rate: freshest of the server's latest sample and the Bluetooth code's own readout ----------
const chip = document.getElementById("live-chip");
const chipBpm = document.getElementById("live-bpm");
const chipText = document.getElementById("live-text");

function paintChip() {
  const state = liveState();
  chip.dataset.state = state;
  chip.style.setProperty("--beat", `${live.bpm > 30 ? 60 / live.bpm : 1}s`);
  chipBpm.textContent = state !== "idle" && live.bpm ? String(Math.round(live.bpm)) : "";
  chipText.textContent = state === "live" ? "live" : state === "recent" ? `last heard ${ago(live.at)}` : live.at ? `last heard ${clock(live.at)}` : "band not connected";
}
const strapBpm = document.getElementById("strap-bpm");
if (strapBpm) {
  new MutationObserver(() => {
    const v = parseFloat(strapBpm.textContent);
    if (v > 0) { setLive(v, Date.now()); paintChip(); }
  }).observe(strapBpm, { childList: true, characterData: true, subtree: true });
}
async function pollHealth() {
  try {
    const hl = await data.health();
    if (hl.latest_hr > 0 && hl.latest_sample_age_seconds != null) setLive(hl.latest_hr, Date.now() - hl.latest_sample_age_seconds * 1000);
    if (hl.latest_sample && live.at === 0) live.at = hl.latest_sample * 1000;
    paintChip();
  } catch (e) { /* the chip simply keeps its last state */ }
}

// ---- the page --------------------------------------------------------------------------------------------
// One page. The dashboard shows the three rings and the readings; the detail views expand inside it.
homeHost.hidden = false;
dashboard.mount(homeHost);
dashboard.show();
initSync();
chip.addEventListener("click", (e) => { e.preventDefault(); dashboard.openBandCard(); });

// ---- heartbeat ----------------------------------------------------------------------------------------------
let lastSync = null;
async function tick() {
  await pollHealth();
  try {
    const hs = await data.history();
    if (lastSync !== null && hs.synced_at !== lastSync) invalidate(); // a download finished: everything derived has changed
    lastSync = hs.synced_at;
    if (hs.synced_at) setLastDownload(hs.synced_at * 1000);
  } catch (e) { /* offline server: views show their own error */ }
  dashboard.tick();
}
tick();
setInterval(tick, 3000);
setInterval(paintChip, 1000);
