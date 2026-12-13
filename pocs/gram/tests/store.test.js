import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitize, emptyState, load, save, shiftDay, dayKey, mealFor, KEY } from '../web/lib/store.js';
import { productToFood, isBarcode } from '../web/lib/lookup.js';

const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };

test('round-trips through storage', () => {
  const st = mem();
  const s = emptyState();
  s.days['2026-12-12'] = [{ id: 'a', t: 1, name: 'Egg', foodId: 'egg', grams: 50, kcal: 71.5, p: 6.3, c: 0.4, f: 4.8, meal: 'breakfast' }];
  save(s, st);
  assert.deepEqual(load(st), s);
  assert.ok(st.m.has(KEY));
});

test('sanitize drops malformed and hostile input', () => {
  const s = sanitize({
    profile: { sex: 'robot', kg: -3, cm: 'tall' },
    override: 'lots',
    days: { 'not-a-date': [{}], '2026-01-01': [{ name: 'x', grams: 'NaN', kcal: 1 }, { name: '<img onerror>', grams: 10, kcal: 5, meal: 'brunch' }] },
    custom: [{ name: '', kcal: 1, p: 1, c: 1, f: 1 }, { name: 'Bar', kcal: 380, p: 30, c: 40, f: 12, portions: { bar: 60, bad: -1 } }],
  });
  assert.equal(s.profile.sex, undefined);
  assert.equal(s.profile.kg, undefined);
  assert.equal(s.override, null);
  assert.deepEqual(Object.keys(s.days), ['2026-01-01']);
  assert.equal(s.days['2026-01-01'].length, 1);
  assert.equal(s.days['2026-01-01'][0].meal, 'snack');
  assert.equal(s.custom.length, 1);
  assert.deepEqual(s.custom[0].portions, { bar: 60 });
  assert.equal(sanitize('garbage').v, 1);
});

test('load survives corrupt storage', () => {
  const st = mem(); st.setItem(KEY, '{not json');
  assert.deepEqual(load(st), emptyState());
});

test('day keys shift across month and year boundaries', () => {
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
  assert.match(dayKey(), /^\d{4}-\d{2}-\d{2}$/);
});

test('meal by time of day', () => {
  const at = (h, m = 0) => mealFor(new Date(2026, 0, 1, h, m));
  assert.equal(at(7), 'breakfast');
  assert.equal(at(12, 30), 'lunch');
  assert.equal(at(16), 'snack');
  assert.equal(at(19), 'dinner');
  assert.equal(at(23), 'snack');
});

test('Open Food Facts product → food', () => {
  const f = productToFood({ status: 1, product: { product_name: 'Oat Bar', brands: 'Acme, Other', serving_quantity: '40', nutriments: { 'energy-kcal_100g': 410, proteins_100g: 9, carbohydrates_100g: 60.25, fat_100g: 14 } } }, '5000000000001');
  assert.equal(f.name, 'Acme Oat Bar');
  assert.equal(f.c, 60.3);
  assert.deepEqual(f.portions, { serving: 40 });
  const kj = productToFood({ status: 1, product: { product_name: 'X', nutriments: { energy_100g: 1000, proteins_100g: 1, carbohydrates_100g: 1, fat_100g: 1 } } }, '12345678');
  assert.equal(kj.kcal, 239);
  assert.equal(productToFood({ status: 0 }, '12345678'), null);
  assert.equal(productToFood({ status: 1, product: { nutriments: {} } }, '12345678'), null);
  assert.ok(isBarcode('5000000000001') && !isBarcode('12a45678') && !isBarcode('123'));
});

import { setWeight, LB } from '../web/lib/store.js';

test('weights: one per day, sorted, latest drives the profile', () => {
  const s = emptyState();
  setWeight(s, '2026-12-10', 81.2);
  setWeight(s, '2026-12-08', 82);
  setWeight(s, '2026-12-10', 80.9); // replace same day
  assert.deepEqual(s.weights, [{ d: '2026-12-08', kg: 82 }, { d: '2026-12-10', kg: 80.9 }]);
  assert.equal(s.profile.kg, 80.9);
  setWeight(s, '2026-12-10', 0); // delete
  assert.equal(s.weights.length, 1);
  assert.equal(s.profile.kg, 82);
});

test('sanitize weights and units', () => {
  const s = sanitize({ settings: { units: 'imperial' }, weights: [{ d: '2026-01-02', kg: 80 }, { d: 'x', kg: 80 }, { d: '2026-01-01', kg: 5000 }, { d: '2026-01-01', kg: 81 }] });
  assert.equal(s.settings.units, 'imperial');
  assert.deepEqual(s.weights, [{ d: '2026-01-01', kg: 81 }, { d: '2026-01-02', kg: 80 }]);
  assert.equal(sanitize({ settings: { units: 'furlongs' } }).settings.units, 'metric');
  assert.ok(Math.abs(180 * LB - 81.65) < 0.01);
});
