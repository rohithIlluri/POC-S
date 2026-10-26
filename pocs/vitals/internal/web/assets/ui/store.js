// A small cache in front of the read-only API, so several views can ask for the same thing without
// hitting the server twice, and a slow call never piles up behind itself.
import { api, postJSON } from "./api.js";
import { localDay } from "./format.js";

const cache = new Map();
function get(key, ttl, fetcher) {
  const c = cache.get(key);
  const now = Date.now();
  if (c && c.v !== undefined && now - c.t < ttl) return Promise.resolve(c.v);
  if (c && c.p) return c.p;
  const p = fetcher()
    .then((v) => { cache.set(key, { t: Date.now(), v }); return v; })
    .catch((e) => { cache.delete(key); throw e; });
  cache.set(key, { t: c ? c.t : 0, v: c ? c.v : undefined, p });
  return p;
}
export const invalidate = () => cache.clear();

const minute = (ms) => Math.floor(ms / 60000) * 60000;

export const data = {
  health: () => get("health", 2000, () => api("/api/health")),
  status: () => get("status", 10000, () => api("/api/status")),
  day: (date) => get(`day:${date}`, 8000, () => api(`/api/day?date=${date}`)),
  history: () => get("history", 8000, () => api("/api/history/status")),
  sleep: (date) => get(`sleep:${date}`, 60000, () => api(`/api/sleep?date=${date}`)),
  battery: () => get("battery", 30000, () => api("/api/battery")),
  trend: (days = 14) => get(`trend:${days}`, 30000, () => api(`/api/trend?days=${days}`)),
  profile: () => get("profile", 60000, () => api("/api/profile")),
  tags: (from, to) => get(`tags:${from}:${to}`, 3000, () => api(`/api/tags?from=${from}&to=${to}`)),
  tagEffects: () => get("tag-effects", 60000, () => api("/api/tags/effects?days=30")),
  signals: (from, to, step) => {
    const f = minute(from), t = minute(to);
    return get(`sig:${f}:${t}:${step}`, 30000, () => api(`/api/signals?from=${f}&to=${t + 60000}&step=${step}`));
  },
  beats: (from, to, max = 3000) => get(`beats:${from}:${to}:${max}`, 120000, () => api(`/api/beats?from=${from}&to=${to}&max=${max}`)),
};

// The night that ended most recently: today's date if it has one, otherwise yesterday's.
export async function lastNight() {
  const today = localDay(new Date());
  const a = await data.sleep(today).catch(() => null);
  if (a && a.stages && a.stages.totals && a.stages.totals.tst_min > 0) return { date: today, sleep: a };
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const yd = localDay(y);
  const b = await data.sleep(yd).catch(() => null);
  if (b && b.stages && b.stages.totals && b.stages.totals.tst_min > 0) return { date: yd, sleep: b };
  return { date: today, sleep: a };
}

// Tags change what several views show, so adding or removing one clears everything that depends on them.
const forgetTags = () => { for (const k of [...cache.keys()]) if (k.startsWith("tags:") || k === "tag-effects") cache.delete(k); };
export const addTag = (tag) => postJSON("/api/tags", tag).then((t) => { forgetTags(); return t; });
export const removeTag = (id) => postJSON("/api/tags/delete", { id }).then((r) => { forgetTags(); return r; });
