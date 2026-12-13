// Turns free text like "2 eggs, 1 slice toast with 10g butter" into
// weighed items. Deterministic, offline, no model — every gram is visible
// and editable before it is logged.

import { nutrientsFor } from './nutrition.js';

const FRACS = { '½': ' 1/2', '¼': ' 1/4', '¾': ' 3/4', '⅓': ' 1/3', '⅔': ' 2/3', '⅛': ' 1/8' };

const WORDNUM = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, couple: 2, few: 3,
  half: 0.5, quarter: 0.25,
};

const MASS = {
  g: 1, gm: 1, gr: 1, gram: 1, grams: 1, gramme: 1, grammes: 1,
  kg: 1000, kilo: 1000, kilos: 1000, kilogram: 1000, kilograms: 1000,
  oz: 28.3495, ounce: 28.3495, ounces: 28.3495,
  lb: 453.592, lbs: 453.592, pound: 453.592, pounds: 453.592,
};

const VOLUME = {
  ml: 1, milliliter: 1, milliliters: 1, millilitre: 1, millilitres: 1,
  cl: 10, dl: 100, l: 1000, liter: 1000, liters: 1000, litre: 1000, litres: 1000,
  floz: 29.5735,
};

// unit word → canonical portion key
const NAMED = {
  cup: 'cup', cups: 'cup',
  tbsp: 'tbsp', tbsps: 'tbsp', tbs: 'tbsp', tablespoon: 'tbsp', tablespoons: 'tbsp',
  tsp: 'tsp', tsps: 'tsp', teaspoon: 'tsp', teaspoons: 'tsp',
  slice: 'slice', slices: 'slice', piece: 'piece', pieces: 'piece', pc: 'piece', pcs: 'piece',
  small: 'small', medium: 'medium', med: 'medium', large: 'large', big: 'large', jumbo: 'jumbo',
  serving: 'serving', servings: 'serving', portion: 'serving', portions: 'serving',
  scoop: 'scoop', scoops: 'scoop', can: 'can', cans: 'can', tin: 'can', tins: 'can',
  glass: 'glass', glasses: 'glass', bottle: 'bottle', bottles: 'bottle', mug: 'mug', mugs: 'mug',
  pint: 'pint', pints: 'pint', shot: 'shot', shots: 'shot',
  clove: 'clove', cloves: 'clove', square: 'square', squares: 'square',
  handful: 'handful', handfuls: 'handful', pat: 'pat', pats: 'pat', ear: 'ear', ears: 'ear',
  bowl: 'bowl', bowls: 'bowl', container: 'container', containers: 'container', pot: 'container',
  strip: 'strip', strips: 'strip', rasher: 'rasher', rashers: 'rasher', fillet: 'fillet', fillets: 'fillet',
  bar: 'bar', bars: 'bar', bag: 'bag', bags: 'bag', block: 'block', patty: 'patty', patties: 'patty',
  wedge: 'wedge', wedges: 'wedge', leaf: 'leaf', leaves: 'leaf', spear: 'spear', spears: 'spear',
  floret: 'floret', florets: 'floret', box: 'box', cube: 'cube', cubes: 'cube',
  splash: 'splash', splashes: 'splash', dash: 'splash', drizzle: 'drizzle',
  plate: 'plate', plates: 'plate',
};

const VOL_ML = { cup: 240, tbsp: 15, tsp: 5, glass: 240, mug: 350, can: 355, bottle: 500, pint: 473, shot: 30, splash: 30, drizzle: 5 };
// Rough grams for loose amounts when a food has no density.
const LOOSE_G = { splash: 30, drizzle: 5, handful: 30 };
const COUNTABLE = ['piece', 'medium', 'large', 'small', 'slice'];
const STOP = new Set(['of', 'some', 'the', 'my', 'fresh', 'plain', 'x']);
// Food nouns that are also in MODIFIERS: a dish word like "soup" left unexplained means a partial match.
const FOODWORDS = new Set(['salad', 'sauce', 'oil', 'milk', 'juice', 'soup', 'butter', 'cream', 'bread', 'cheese', 'powder', 'bar', 'mix']);
// Descriptors: help rank, but can't be the only thing that matches.
const MODIFIERS = new Set(['mixed', 'grilled', 'baked', 'boiled', 'fried', 'roast', 'roasted', 'steamed', 'raw', 'cooked', 'dry',
  'whole', 'white', 'brown', 'green', 'red', 'black', 'sweet', 'small', 'medium', 'large', 'baby', 'sliced', 'deli', 'frozen',
  'canned', 'unsweetened', 'nonfat', 'full', 'fat', 'low', 'light', 'homemade', 'salad', 'sauce', 'oil', 'milk', 'juice', 'soup',
  'butter', 'cream', 'bread', 'cheese', 'powder', 'bar', 'mix', 'fillet', 'piece', 'slice', 'organic', 'skinless', 'boneless', 'lean']);

function singular(w) {
  if (w.length <= 3 || /(ss|us|is)$/.test(w)) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.endsWith('oes')) return w.slice(0, -2);
  if (/(ch|sh|x)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s')) return w.slice(0, -1);
  return w;
}

function words(s) {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9% ]+/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map(singular);
}

/** Build a matcher over foods (custom foods first so they win ties). */
export function makeIndex(foods) {
  const index = foods.map((food, order) => ({
    food, order,
    names: [food.name, ...(food.aliases || [])].map((n) => words(n)).filter((t) => t.length),
  }));
  // Dish names that contain a list separator ("fish and chips") must not be split apart.
  index.joined = [...new Set(foods.flatMap((f) => [f.name, ...(f.aliases || [])])
    .map((n) => n.toLowerCase()).filter((n) => JOINER.test(n)))].sort((a, b) => b.length - a.length);
  return index;
}

function tokenMatch(a, b) {
  if (a === b) return 1;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return 0.7;
  return 0;
}

/** Best food for a name, or null. Returns {food, score}. */
export function matchFood(index, name) {
  const q = words(name);
  if (!q.length) return null;
  const qj = q.join(' ');
  let best = null;
  for (const entry of index) {
    for (const cand of entry.names) {
      let score, partial = false;
      if (cand.join(' ') === qj) score = 2;
      else {
        let hit = 0, core = false;
        for (const ct of cand) {
          let m = 0;
          for (const qt of q) m = Math.max(m, tokenMatch(qt, ct));
          hit += m;
          if (m && !MODIFIERS.has(ct)) core = true;
        }
        if (!core && cand.length > 1) continue;
        const coverC = hit / cand.length, coverQ = hit / q.length;
        if (coverC < 0.5) continue;
        score = 0.6 * coverC + 0.4 * coverQ;
        // Partial: the query has a real word (not a descriptor) that this food doesn't explain.
        partial = q.some((qt) => !(MODIFIERS.has(qt) && !FOODWORDS.has(qt)) && !cand.some((ct) => tokenMatch(qt, ct)));
      }
      if (score <= 0.5) continue; // exactly half is a coin toss — let the user decide
      if (!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && entry.order < best.order)) {
        best = { food: entry.food, score, order: entry.order, partial };
      }
    }
  }
  return best && { food: best.food, score: best.score, partial: best.partial };
}

/** 0.6 when two longer words are one or two edits apart (typos), else 0. */
function typo(a, b) {
  if (a.length < 4 || b.length < 4 || Math.abs(a.length - b.length) > 2) return 0;
  const max = Math.min(a.length, b.length) >= 7 ? 2 : 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length] <= max ? 0.6 : 0;
}

/** Up to n loose candidates for an unmatched name (for "Did you mean"). */
export function suggest(index, name, n = 3) {
  const q = words(name);
  if (!q.length) return [];
  const scored = [];
  for (const entry of index) {
    let best = 0;
    for (const cand of entry.names) {
      let hit = 0;
      for (const ct of cand) { let m = 0; for (const qt of q) m = Math.max(m, tokenMatch(qt, ct), typo(qt, ct)); hit += m; }
      if (hit) best = Math.max(best, 0.5 * (hit / cand.length) + 0.5 * (hit / q.length));
    }
    if (best >= 0.3) scored.push({ food: entry.food, s: best, o: entry.order });
  }
  scored.sort((a, b) => b.s - a.s || a.o - b.o);
  const out = [], seen = new Set();
  for (const x of scored) { if (!seen.has(x.food.id)) { seen.add(x.food.id); out.push(x.food); } if (out.length >= n) break; }
  return out;
}

function parseNumberToken(t) {
  if (/^\d+(\.\d+)?$/.test(t)) return parseFloat(t);
  if (/^\.\d+$/.test(t)) return parseFloat(t);
  const fr = t.match(/^(\d+)\/(\d+)$/);
  if (fr && +fr[2] > 0) return +fr[1] / +fr[2];
  return null;
}

/** Normalises a segment into tokens, splitting "200g" → "200 g", "2x" → "2". */
function tokenize(seg) {
  let s = seg.toLowerCase();
  for (const [k, v] of Object.entries(FRACS)) s = s.split(k).join(v);
  s = s.replace(/fl\.?\s*oz/g, 'floz')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/(\d)\s*x\b/g, '$1')
    .replace(/\bx\s*(\d)/g, '$1')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[()[\]]/g, ' ')
    .replace(/[^a-z0-9./%' -]+/g, ' ');
  return s.split(/\s+/).filter(Boolean);
}

/** Consume a quantity at tokens[i]. Returns {qty, next} or null. */
function readQty(tokens, i) {
  let qty = null, j = i, articleOnly = true;
  while (j < tokens.length) {
    const t = tokens[j];
    const n = parseNumberToken(t);
    if (n !== null) { qty = (qty === null || !articleOnly ? (qty || 0) : 0) + n; articleOnly = false; j++; continue; }
    if (t in WORDNUM) {
      const v = WORDNUM[t];
      if (t === 'a' || t === 'an') { if (qty === null) qty = 1; j++; continue; }
      if (t === 'half' || t === 'quarter') { qty = (qty === null || articleOnly) ? v : qty + v; articleOnly = false; j++; continue; }
      qty = (qty === null || articleOnly) ? v : qty + v; articleOnly = false; j++; continue;
    }
    break;
  }
  return qty === null ? null : { qty, next: j };
}

function readUnit(tokens, i) {
  const t = tokens[i];
  if (t === undefined) return null;
  if (t in MASS) return { kind: 'mass', factor: MASS[t], word: t, next: i + 1 };
  if (t in VOLUME) return { kind: 'volume', factor: VOLUME[t], word: t, next: i + 1 };
  if (t in NAMED) return { kind: 'named', key: NAMED[t], word: t, next: i + 1 };
  return null;
}

/** Split a segment into {qty, unit, name} without knowing the food yet. */
export function splitSegment(seg) {
  const tokens = tokenize(seg);
  let qty = null, unit = null, name;
  const lead = readQty(tokens, 0);
  let i = 0;
  if (lead) { qty = lead.qty; i = lead.next; }
  const u = readUnit(tokens, i);
  // Don't swallow a size word that is really the food ("medium" alone) — require a remaining name.
  if (u && u.next < tokens.length) { unit = u; i = u.next; }
  if (tokens[i] === 'of') i++;
  let rest = tokens.slice(i);
  // A size word right after a unit ("1 cup large…") is just a descriptor; also support "2 large eggs".
  if (!unit && rest.length > 1 && rest[0] in NAMED && ['small', 'medium', 'large', 'jumbo'].includes(NAMED[rest[0]])) {
    unit = { kind: 'named', key: NAMED[rest[0]], word: rest[0] };
    rest = rest.slice(1);
  }
  // Trailing quantity: "chicken breast 200 g", "rice 1.5 cups", "eggs 2".
  if (qty === null) {
    for (let k = 1; k < rest.length; k++) {
      const tq = readQty(rest, k);
      if (!tq || (rest[k] in WORDNUM && !parseNumberToken(rest[k]))) continue;
      const tu = readUnit(rest, tq.next);
      const end = tu ? tu.next : tq.next;
      if (end === rest.length) {
        qty = tq.qty;
        if (tu) unit = tu;
        rest = rest.slice(0, k);
        break;
      }
    }
  }
  name = rest.join(' ').trim();
  return { qty, unit, name };
}

/** Grams for qty+unit of a food. Returns {grams, approx, label}. */
export function resolveGrams(food, qty, unit) {
  const portions = food.portions || {};
  const defKey = food.def && portions[food.def] ? food.def : null;
  const defG = defKey ? portions[defKey] : 100;
  const defLabel = defKey || 'serving';
  const n = qty === null ? 1 : qty;
  const fmt = (x) => +x.toFixed(2);

  if (!unit) {
    const countKey = COUNTABLE.includes(defKey) ? defKey : COUNTABLE.find((k) => k in portions);
    if (qty !== null && countKey) return { grams: n * portions[countKey], approx: false, label: `${fmt(n)} ${countKey}` };
    if (qty !== null && qty >= 20) return { grams: qty, approx: false, label: `${fmt(qty)} g` };
    return { grams: n * defG, approx: false, label: `${fmt(n)} ${defLabel}` };
  }
  if (unit.kind === 'mass') return { grams: n * unit.factor, approx: false, label: `${fmt(n)} ${unit.word}` };
  if (unit.kind === 'volume') {
    return { grams: n * unit.factor * (food.density || 1), approx: !food.density, label: `${fmt(n)} ${unit.word}` };
  }
  const key = unit.key;
  if (key in portions) return { grams: n * portions[key], approx: false, label: `${fmt(n)} ${key}` };
  if (key === 'serving' || key === 'piece') return { grams: n * defG, approx: !defKey, label: `${fmt(n)} ${defLabel}` };
  if (key in VOL_ML && food.density) return { grams: n * VOL_ML[key] * food.density, approx: false, label: `${fmt(n)} ${key}` };
  if (key === 'bowl' && portions.cup) return { grams: n * portions.cup * 1.5, approx: true, label: `${fmt(n)} bowl` };
  if (key in LOOSE_G) return { grams: n * LOOSE_G[key], approx: true, label: `${fmt(n)} ${key}` };
  if (['small', 'medium', 'large', 'jumbo'].includes(key) && defKey) {
    const scale = { small: 0.75, medium: 1, large: 1.3, jumbo: 1.6 }[key];
    return { grams: n * defG * scale, approx: true, label: `${fmt(n)} ${key}` };
  }
  return { grams: n * defG, approx: true, label: `${fmt(n)} ${defLabel}` };
}

/** Split free text into item segments. */
const JOINER = /[+&]|\b(and|with|plus)\b/i;
const HOLD = { and: '\u0001', with: '\u0002', plus: '\u0003', '&': '\u0004', '+': '\u0005' };
const UNHOLD = Object.fromEntries(Object.entries(HOLD).map(([k, v]) => [v, k]));
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Split a meal into item segments; `joined` lists dish names to keep whole. */
export function segments(text, joined = []) {
  let s = text.replace(/\s+and\s+(a\s+)?half\b/gi, ' ½');
  for (const name of joined) {
    const re = new RegExp(`(^|[^a-z])(${reEsc(name).replace(/\s+/g, '\\s+')})(?![a-z])`, 'gi');
    s = s.replace(re, (_, pre, hit) => pre + hit.replace(/\band\b|\bwith\b|\bplus\b|[&+]/gi, (w) => HOLD[w.toLowerCase()]));
  }
  return s
    .split(/[\n,;+&]|\band\b|\bwith\b|\bplus\b/i)
    .map((x) => x.replace(/[\u0001-\u0005]/g, (c) => UNHOLD[c]).trim())
    .filter((x) => /[a-z]/i.test(x));
}

/** Parse free text into items: {raw, name, food|null, grams, approx, label, kcal,p,c,f}. */
export function parseMeal(text, index) {
  return segments(text, index.joined).map((raw) => {
    const { qty, unit, name } = splitSegment(raw);
    const m = name ? matchFood(index, name) : null;
    if (!m) return { raw, name: raw, food: null, grams: 0, approx: false, partial: false, label: '' };
    const g = resolveGrams(m.food, qty, unit);
    const grams = Math.round(g.grams * 10) / 10;
    return { raw, name, food: m.food, grams, approx: g.approx, partial: m.partial, label: g.label, ...nutrientsFor(m.food, grams) };
  });
}
