// The header's one button. The Bluetooth code (strap.js) owns the band controls inside the Band card; this button
// only presses the right one for the current state, so it works from anywhere on the page and, because the press
// happens inside a click, the browser still treats it as the person's own action.
import { ago } from "./format.js";

const $ = (id) => document.getElementById(id);
let btn, note, connect, sync, status, lastDownload = 0;

export function initSync() {
  btn = $("sync-btn");
  note = $("sync-note");
  connect = $("strap-connect");
  sync = $("strap-sync");
  status = $("strap-status");
  if (!btn || !connect || !sync || !status) return;
  btn.addEventListener("click", () => {
    const st = state();
    if (st === "connect") connect.click();
    else if (st === "sync") sync.click();
  });
  const obs = new MutationObserver(paint);
  obs.observe(connect, { attributes: true, attributeFilter: ["hidden", "disabled"] });
  obs.observe(sync, { attributes: true, attributeFilter: ["hidden", "disabled"], childList: true, characterData: true, subtree: true });
  obs.observe(status, { childList: true, characterData: true, subtree: true });
  paint();
  setInterval(paint, 30000); // keeps "9 min ago" honest between downloads
}

export function setLastDownload(ms) {
  if (ms && ms !== lastDownload) { lastDownload = ms; paint(); }
}

export function syncState() {
  return state();
}

function state() {
  if (!btn || !connect || !sync) return "none";
  const text = status.textContent || "";
  if (/not available/i.test(text)) return "unsupported";
  if (!connect.hidden) return /choose|connecting/i.test(text) ? "connecting" : "connect";
  if (sync.hidden) return "connected";
  return sync.disabled ? "syncing" : "sync";
}

function paint() {
  if (!btn) return;
  const st = state();
  const text = st === "connect" ? "Connect band" : st === "connecting" ? "Connecting…" : st === "sync" ? "Sync now" : st === "syncing" ? "Syncing…" : st === "connected" ? "Connected" : st === "unsupported" ? "Needs Chrome" : "Sync";
  if (btn.textContent !== text) btn.textContent = text;
  const disabled = st === "connecting" || st === "syncing" || st === "connected" || st === "unsupported" || st === "none";
  if (btn.disabled !== disabled) btn.disabled = disabled;
  btn.dataset.state = st;
  let line;
  if (st === "syncing") line = (sync.textContent || "").replace(/^Syncing…\s*/, "") || "Asking the band for its recording";
  else if (st === "unsupported") line = "This browser can't talk to the band over Bluetooth";
  else if (st === "connect" || st === "connecting") line = lastDownload ? `Not connected · last download ${ago(lastDownload)}` : "Not connected";
  else line = lastDownload ? `Last download ${ago(lastDownload)}` : "Nothing downloaded yet";
  if (note.textContent !== line) note.textContent = line;
  note.dataset.stale = String(lastDownload > 0 && Date.now() - lastDownload > 45 * 60000 && st !== "syncing");
}
