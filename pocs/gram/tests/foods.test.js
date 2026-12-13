import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOODS } from '../web/lib/foods.js';
import { atwater } from '../web/lib/nutrition.js';

test('ids are unique', () => {
  const ids = FOODS.map((f) => f.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every food has sane numbers and a default portion', () => {
  for (const f of FOODS) {
    for (const k of ['kcal', 'p', 'c', 'f']) assert.ok(f[k] >= 0 && f[k] <= 900, `${f.name}.${k}`);
    assert.ok(f.p + f.c + f.f <= 101, `${f.name} macros exceed 100 g`);
    assert.ok(f.portions[f.def] > 0, `${f.name} default portion`);
  }
});

// Precision guard: label energy should agree with energy implied by macros.
// Fibre and specific Atwater factors explain small gaps; big gaps mean a typo.
test('energy agrees with macros (Atwater) within tolerance', () => {
  const bad = [];
  for (const f of FOODS) {
    if (f.alcohol || f.kcal < 20) continue;
    const a = atwater(f);
    const ratio = f.kcal / a;
    const close = Math.abs(f.kcal - a) <= 8; // low-energy, high-fibre veg
    if (!close && (ratio < 0.8 || ratio > 1.12)) bad.push(`${f.name}: ${f.kcal} vs ${a.toFixed(0)}`);
  }
  assert.deepEqual(bad, []);
});

test('alias collisions do not shadow another food name', () => {
  const names = new Map(FOODS.map((f) => [f.name.toLowerCase(), f.id]));
  for (const f of FOODS) for (const a of f.aliases) {
    const owner = names.get(a.toLowerCase());
    assert.ok(!owner || owner === f.id, `alias "${a}" of ${f.name} equals another food's name`);
  }
});
