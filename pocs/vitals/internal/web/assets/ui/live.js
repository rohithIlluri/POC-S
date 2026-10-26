// The latest heart-rate reading, shared by the status chip and the views that show it live.
export const live = { bpm: 0, at: 0 };
const listeners = new Set();
export const onLive = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export function setLive(bpm, atMs) {
  if (!(bpm > 0)) return;
  if (atMs < live.at && live.bpm) return;
  live.bpm = bpm;
  live.at = atMs;
  for (const fn of listeners) fn(live);
}
// "live" within 15 s, "recent" within 5 minutes, otherwise "idle"
export const liveState = () => {
  const age = (Date.now() - live.at) / 1000;
  return live.at && age <= 15 ? "live" : live.at && age <= 300 ? "recent" : "idle";
};
