// Pure helpers for photo recognition: no DOM, no network — unit-tested in Node.
// The photo itself never reaches this file; only a 512-number embedding does.

/** Box to draw an image into: shortest side → size, centred, so a centre crop of size×size remains. */
export function coverBox(w, h, size = 224) {
  const s = size / Math.min(w, h);
  const dw = Math.max(size, Math.round(w * s)), dh = Math.max(size, Math.round(h * s));
  return { dx: Math.floor((size - dw) / 2), dy: Math.floor((size - dh) / 2), dw, dh };
}

/** RGBA pixels (size×size) → normalised CHW Float32Array, as CLIP expects. */
export function toTensor(rgba, size, mean, std) {
  const n = size * size, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) out[c * n + i] = (rgba[i * 4 + c] / 255 - mean[c]) / std[c];
  }
  return out;
}

/** Cosine similarity × scale → softmax over classes, highest first: [{id, p}]. */
export function rank(embedding, text, ids, scale = 100) {
  const d = embedding.length;
  const logits = ids.map((_, r) => {
    let s = 0;
    for (let k = 0; k < d; k++) s += embedding[k] * text[r * d + k];
    return s * scale;
  });
  const max = Math.max(...logits);
  const ex = logits.map((l) => Math.exp(l - max));
  const sum = ex.reduce((a, b) => a + b, 0);
  return ids.map((id, i) => ({ id, p: ex[i] / sum })).sort((a, b) => b.p - a.p);
}

/**
 * Turn a ranking into what the user sees: up to k foods worth showing, or
 * { food: false } when the picture most resembles a non-food reject class.
 */
export function candidates(ranked, findFood, { k = 3, min = 0.05 } = {}) {
  if (!ranked.length || ranked[0].id.startsWith('!')) return { isFood: false, items: [] };
  const items = [];
  for (const r of ranked) {
    if (r.id.startsWith('!')) continue;
    if (items.length && r.p < min) break;
    const food = findFood(r.id);
    if (food) items.push({ food, p: r.p });
    if (items.length >= k) break;
  }
  return { isFood: items.length > 0, items };
}

/** A composer line for one typical portion of a recognised food, e.g. "1 bowl Ramen". */
export function photoLine(food) {
  return `1 ${food.def} ${food.name.replace(/[,;+&\n]/g, ' ').replace(/\s+/g, ' ')}`;
}

// ── Chrome built-in AI (Gemini Nano) ────────────────────────────────
export const NANO_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      maxItems: 8,
      items: {
        type: 'object',
        properties: { food: { type: 'string' }, grams: { type: 'number' } },
        required: ['food', 'grams'],
      },
    },
  },
  required: ['items'],
};

export const NANO_PROMPT = 'List each distinct food or drink visible in this photo with your best estimate of its weight in grams. '
  + 'Use short, common food names (for example "fried egg", "white rice", "grilled chicken breast"). '
  + 'If there is no food, return an empty list.';

/** Model reply (JSON text) → composer lines like "150 g grilled chicken breast". Tolerates junk. */
export function nanoLines(reply) {
  let data;
  try { data = typeof reply === 'string' ? JSON.parse(reply) : reply; } catch { return []; }
  const items = Array.isArray(data?.items) ? data.items : [];
  return items
    .map((it) => ({ food: String(it?.food ?? '').replace(/[\n,;+&]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60), grams: Number(it?.grams) }))
    .filter((it) => it.food && /[a-z]/i.test(it.food))
    .slice(0, 8)
    .map((it) => (Number.isFinite(it.grams) && it.grams > 0 && it.grams < 3000 ? `${Math.round(it.grams)} g ${it.food}` : `1 serving ${it.food}`));
}
