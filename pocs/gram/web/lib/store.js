// All state lives in this browser's localStorage under one key. Nothing is
// sent anywhere. Export/import is a plain JSON file the user holds.

export const KEY = 'gram.v1';

export function emptyState() {
  return {
    v: 1,
    profile: { activity: 'light', goal: 'maintain' }, // + sex, age, cm, kg
    override: null,       // manual kcal target, or null
    days: {},             // 'YYYY-MM-DD' → [entry]
    custom: [],           // user foods, same shape as built-ins (+ barcode)
    weights: [],          // [{d: 'YYYY-MM-DD', kg}] sorted by date, one per day
    settings: { lookups: false, units: 'metric' },
  };
}

export function dayKey(d = new Date()) {
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function shiftDay(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n));
}

const num = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;

function cleanEntry(e) {
  if (!e || typeof e.name !== 'string' || !num(e.grams) || !num(e.kcal)) return null;
  return {
    id: String(e.id || Math.random().toString(36).slice(2)),
    t: num(e.t) ? e.t : Date.now(),
    name: e.name.slice(0, 120),
    foodId: typeof e.foodId === 'string' ? e.foodId : null,
    grams: e.grams, kcal: e.kcal,
    p: num(e.p) ? e.p : 0, c: num(e.c) ? e.c : 0, f: num(e.f) ? e.f : 0,
    meal: ['breakfast', 'lunch', 'dinner', 'snack'].includes(e.meal) ? e.meal : 'snack',
  };
}

function cleanFood(f) {
  if (!f || typeof f.name !== 'string' || !f.name.trim() || ![f.kcal, f.p, f.c, f.f].every(num)) return null;
  const portions = {};
  for (const [k, v] of Object.entries(f.portions || {})) if (num(v) && v > 0) portions[String(k).slice(0, 20)] = v;
  if (!Object.keys(portions).length) portions.serving = 100;
  return {
    id: String(f.id || 'custom-' + Math.random().toString(36).slice(2)),
    name: f.name.trim().slice(0, 80),
    kcal: f.kcal, p: f.p, c: f.c, f: f.f,
    portions,
    def: f.def in portions ? f.def : Object.keys(portions)[0],
    aliases: Array.isArray(f.aliases) ? f.aliases.filter((a) => typeof a === 'string').slice(0, 10) : [],
    density: num(f.density) ? f.density : undefined,
    barcode: typeof f.barcode === 'string' ? f.barcode : undefined,
    custom: true,
  };
}

/** Validate untrusted JSON (import or storage) into a well-formed state. */
export function sanitize(raw) {
  const s = emptyState();
  if (!raw || typeof raw !== 'object') return s;
  const p = raw.profile || {};
  if (p.sex === 'male' || p.sex === 'female') s.profile.sex = p.sex;
  for (const k of ['age', 'cm', 'kg']) if (num(p[k]) && p[k] > 0) s.profile[k] = p[k];
  if (typeof p.activity === 'string') s.profile.activity = p.activity;
  if (typeof p.goal === 'string') s.profile.goal = p.goal;
  s.override = num(raw.override) && raw.override > 0 ? raw.override : null;
  for (const [k, list] of Object.entries(raw.days || {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || !Array.isArray(list)) continue;
    const clean = list.map(cleanEntry).filter(Boolean);
    if (clean.length) s.days[k] = clean;
  }
  s.custom = (Array.isArray(raw.custom) ? raw.custom : []).map(cleanFood).filter(Boolean);
  s.settings.lookups = !!(raw.settings && raw.settings.lookups);
  s.settings.units = raw.settings && raw.settings.units === 'imperial' ? 'imperial' : 'metric';
  const byDay = new Map();
  for (const w of Array.isArray(raw.weights) ? raw.weights : []) {
    if (w && /^\d{4}-\d{2}-\d{2}$/.test(w.d) && num(w.kg) && w.kg >= 20 && w.kg <= 400) byDay.set(w.d, Math.round(w.kg * 100) / 100);
  }
  s.weights = [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([d, kg]) => ({ d, kg }));
  return s;
}

export function load(storage = globalThis.localStorage) {
  try { return sanitize(JSON.parse(storage.getItem(KEY) || 'null')); } catch { return emptyState(); }
}

export function save(state, storage = globalThis.localStorage) {
  storage.setItem(KEY, JSON.stringify(state));
}

/** Insert or replace the weight for a day; keeps the list sorted. */
export function setWeight(state, d, kg) {
  const list = state.weights.filter((w) => w.d !== d);
  if (kg > 0) list.push({ d, kg: Math.round(kg * 100) / 100 });
  list.sort((a, b) => (a.d < b.d ? -1 : 1));
  state.weights = list;
  const latest = list[list.length - 1];
  if (latest) state.profile.kg = latest.kg;
  return state;
}

export const LB = 0.45359237;
export const IN = 2.54;

export function mealFor(date = new Date()) {
  const h = date.getHours() + date.getMinutes() / 60;
  if (h >= 4 && h < 11) return 'breakfast';
  if (h >= 11 && h < 15) return 'lunch';
  if (h >= 17 && h < 21.5) return 'dinner';
  return 'snack';
}
