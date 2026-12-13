// Pure nutrition math. Everything is per 100 g in, absolute out.

const r1 = (x) => Math.round(x * 10) / 10;

/** Nutrients for `grams` of `food` (per-100 g values). */
export function nutrientsFor(food, grams) {
  const k = grams / 100;
  return { kcal: r1(food.kcal * k), p: r1(food.p * k), c: r1(food.c * k), f: r1(food.f * k) };
}

/** Sum of a list of {kcal,p,c,f}. */
export function total(items) {
  const t = { kcal: 0, p: 0, c: 0, f: 0 };
  for (const it of items) { t.kcal += it.kcal; t.p += it.p; t.c += it.c; t.f += it.f; }
  return { kcal: r1(t.kcal), p: r1(t.p), c: r1(t.c), f: r1(t.f) };
}

/** Energy implied by macros (Atwater general factors). */
export function atwater({ p, c, f }) {
  return 4 * p + 4 * c + 9 * f;
}
