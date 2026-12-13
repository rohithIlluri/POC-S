import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FOODS } from '../web/lib/foods.js';
import { makeIndex, parseMeal, splitSegment, matchFood, segments } from '../web/lib/parse.js';

const index = makeIndex(FOODS);
const one = (text) => {
  const items = parseMeal(text, index);
  assert.equal(items.length, 1, `expected one item for "${text}"`);
  return items[0];
};

test('segments split on commas, and, with, plus, newlines', () => {
  assert.deepEqual(segments('2 eggs, toast and butter\n1 coffee with milk + 1 apple'),
    ['2 eggs', 'toast', 'butter', '1 coffee', 'milk', '1 apple']);
});

test('counts use the default portion', () => {
  const it = one('2 eggs');
  assert.equal(it.food.id, 'egg');
  assert.equal(it.grams, 100);
  assert.equal(it.kcal, 143);
});

test('explicit grams win', () => {
  const it = one('150g white rice');
  assert.equal(it.food.id, 'white-rice-cooked');
  assert.equal(it.grams, 150);
  assert.equal(it.kcal, 195);
});

test('trailing quantity: "chicken breast 200 g"', () => {
  const it = one('chicken breast 200 g');
  assert.equal(it.food.id, 'chicken-breast-cooked');
  assert.equal(it.grams, 200);
  assert.equal(it.kcal, 330);
  assert.equal(it.p, 62);
});

test('named portions and sizes', () => {
  assert.equal(one('1 medium banana').grams, 118);
  assert.equal(one('2 large eggs').grams, 100);
  assert.equal(one('a large apple').grams, 223);
  assert.equal(one('2 slices whole wheat bread').grams, 64);
  assert.equal(one('1 tbsp peanut butter').grams, 16);
  assert.equal(one('1 cup cooked rice').grams, 158);
});

test('fractions, words and unicode', () => {
  assert.equal(one('half an avocado').grams, 75);
  assert.equal(one('½ cup oats').grams, 40.5);
  assert.equal(one('1 1/2 cups milk').grams, 366);
  assert.equal(one('two bananas').grams, 236);
  assert.equal(one('3x eggs').grams, 150);
});

test('mass units convert', () => {
  assert.equal(one('4 oz salmon').grams, 113.4);
  assert.equal(one('0.5 kg chicken').grams, 500);
});

test('volume uses density where known', () => {
  assert.equal(one('250 ml whole milk').grams, 257.5);
  const oil = one('1 tbsp olive oil');
  assert.equal(oil.grams, 13.5);
  assert.equal(oil.kcal, 119.3);
});

test('bare large number on a non-countable food means grams', () => {
  assert.equal(one('180 rice').grams, 180);
  assert.equal(one('20 almonds').grams, 24); // almonds are countable: 20 × 1.2 g
});

test('aliases resolve', () => {
  assert.equal(one('toast').food.id, 'white-bread');
  assert.equal(one('greek yoghurt').food.id, 'greek-yogurt-nonfat');
  assert.equal(one('oatmeal').food.id, 'oatmeal-cooked');
  assert.equal(one('coke').food.id, 'cola');
  assert.equal(one('strawberries').food.id, 'strawberries');
  assert.equal(one('tomatoes').food.id, 'tomato');
});

test('unknown foods are returned unmatched, not guessed', () => {
  const it = one('3 spoonfuls of moonrock gravel');
  assert.equal(it.food, null);
  assert.equal(it.grams, 0);
});

test('custom foods take precedence when listed first', () => {
  const mine = { id: 'my-bar', name: 'Protein bar', kcal: 380, p: 30, c: 40, f: 12, portions: { bar: 60 }, def: 'bar', aliases: [] };
  const idx = makeIndex([mine, ...FOODS]);
  const [it] = parseMeal('1 protein bar', idx);
  assert.equal(it.food.id, 'my-bar');
  assert.equal(it.grams, 60);
  assert.equal(it.kcal, 228);
});

test('splitSegment shapes', () => {
  assert.deepEqual(splitSegment('200g chicken'), { qty: 200, unit: { kind: 'mass', factor: 1, word: 'g', next: 2 }, name: 'chicken' });
  assert.equal(splitSegment('rice 1.5 cups').qty, 1.5);
  assert.equal(splitSegment('rice 1.5 cups').name, 'rice');
});

test('matchFood prefers more specific entries', () => {
  assert.equal(matchFood(index, 'brown rice').food.id, 'brown-rice-cooked');
  assert.equal(matchFood(index, 'chicken thigh').food.id, 'chicken-thigh-cooked');
  assert.equal(matchFood(index, 'sweet potato').food.id, 'sweet-potato-baked');
});

// ── regressions found in review ──────────────────────────────────────
import { suggest } from '../web/lib/parse.js';

test('counts of a food whose default is a cup use the single-piece weight', () => {
  assert.equal(one('10 strawberries').grams, 120);
  assert.equal(one('20 grapes').grams, 100);
});

test('loose amounts: splash, drizzle', () => {
  const items = parseMeal('a cup of coffee with a splash of milk', index);
  assert.equal(items[1].food.id, 'milk-whole');
  assert.ok(items[1].grams < 40);
});

test('"and a half" is a quantity, not a separator', () => {
  const it = one('two and a half cups milk');
  assert.equal(it.grams, 610);
});

test('descriptor-only overlap is not a match', () => {
  assert.equal(one('mixed nuts').food.id, 'mixed-nuts');
  assert.equal(one('chocolate milk').food.id, 'chocolate-milk');
  assert.equal(one('apple juice').food.id, 'apple-juice');
  assert.equal(one('grape soda').food?.id === 'orange-juice', false);
});

test('partial matches are flagged for review; descriptors are not', () => {
  assert.equal(one('tuna sandwich').partial, true);
  assert.equal(one('lentil soup').partial, true);
  assert.equal(one('grilled salmon fillet').partial, false);
  assert.equal(one('2 eggs').partial, false);
});

test('misses keep the typed text and offer typo-tolerant suggestions', () => {
  assert.equal(one('big mac').name, 'big mac');
  assert.equal(suggest(index, 'bananna')[0].id, 'banana');
  assert.equal(suggest(index, 'brocoli')[0].id, 'broccoli');
  assert.ok(suggest(index, 'chiken')[0].id.startsWith('chicken'));
  assert.deepEqual(suggest(index, 'zzzz'), []);
});

test('dish names containing "and"/"with" stay whole; lists still split', () => {
  const ids = (s) => parseMeal(s, index).map((i) => i.food?.id ?? null);
  assert.deepEqual(ids('mac and cheese'), ['macaroni-and-cheese']);
  assert.deepEqual(ids('fish and chips with ketchup'), ['fish-and-chips', 'ketchup']);
  assert.deepEqual(ids('1 bowl hot and sour soup, 2 eggs and toast'), ['hot-and-sour-soup', 'egg', 'white-bread']);
  assert.deepEqual(ids('rice and beans'), ['white-rice-cooked', 'black-beans-cooked']);
  assert.deepEqual(ids('two and a half eggs').length, 1);
  assert.equal(parseMeal('big mac', index)[0].food, null);
});
