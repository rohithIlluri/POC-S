// Formatting shared by every view. Times are shown in the viewer's local time and locale.
export const pad = (n) => String(n).padStart(2, "0");
export const n0 = (v) => (Number.isFinite(v) ? v : 0);
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const timeFmt = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const hourFmt = new Intl.DateTimeFormat([], { hour: "numeric" });
const dayFmt = new Intl.DateTimeFormat([], { weekday: "long", day: "numeric", month: "long" });
const shortDayFmt = new Intl.DateTimeFormat([], { weekday: "short", day: "numeric" });

export const clock = (ms) => timeFmt.format(ms);
export const hourLabel = (ms, compact = false) => {
  const s = hourFmt.format(ms);
  return compact ? s.replace(/\s?([AP])M$/i, (_, c) => c.toLowerCase()) : s;
};
export const dayName = (ms) => dayFmt.format(ms);
export const shortDay = (ms) => shortDayFmt.format(ms);

// 376 minutes -> "6h 16m"; 45 -> "45m"
export const hm = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h > 0 ? `${h}h ${pad(m)}m` : `${m}m`;
};
export const ago = (ms, now = Date.now()) => {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return "just now";
  if (s < 90) return `${s} seconds ago`;
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
};
