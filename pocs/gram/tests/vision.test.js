import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { FOODS } from '../web/lib/foods.js';
import { makeIndex, parseMeal } from '../web/lib/parse.js';
import { coverBox, toTensor, rank, candidates, photoLine, nanoLines } from '../web/lib/vision-core.js';

const web = new URL('../web/', import.meta.url);
const meta = JSON.parse(readFileSync(new URL('model/classes.json', web)));
const src = JSON.parse(readFileSync(new URL('../tools/photo-classes.json', import.meta.url)));
const byId = new Map(FOODS.map((f) => [f.id, f]));
const index = makeIndex(FOODS);

test('model index matches the class list and the shipped files', () => {
  assert.deepEqual(meta.classes, src.classes.map(([id]) => id));
  assert.equal(statSync(new URL('model/text.bin', web)).size, meta.classes.length * meta.dim * 4);
  let bytes = 0;
  for (const p of meta.parts) {
    const size = statSync(new URL(`model/${p}`, web)).size;
    assert.ok(size < 50 * 1024 * 1024, `${p} under 50 MB (GitHub / hosting limits)`);
    bytes += size;
  }
  assert.equal(bytes, meta.bytes);
  assert.match(meta.sha256, /^[0-9a-f]{64}$/);
});

test('text embeddings are unit vectors', () => {
  const buf = readFileSync(new URL('model/text.bin', web));
  const T = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  for (let r = 0; r < meta.classes.length; r++) {
    let s = 0; for (let k = 0; k < meta.dim; k++) s += T[r * meta.dim + k] ** 2;
    assert.ok(Math.abs(Math.sqrt(s) - 1) < 1e-4, meta.classes[r]);
  }
});

test('every photo class is a real food whose suggested line parses back to it', () => {
  for (const id of meta.classes) {
    if (id.startsWith('!')) continue;
    const food = byId.get(id);
    assert.ok(food, `photo class ${id} is in foods.js`);
    const [item, ...rest] = parseMeal(photoLine(food), index);
    assert.equal(rest.length, 0, photoLine(food));
    assert.equal(item.food?.id, id, `"${photoLine(food)}" → ${item.food?.id}`);
    assert.ok(item.grams > 0 && item.grams < 1500, `${photoLine(food)} = ${item.grams} g`);
  }
});

test('coverBox fills the square and keeps the aspect ratio', () => {
  assert.deepEqual(coverBox(224, 224), { dx: 0, dy: 0, dw: 224, dh: 224 });
  const b = coverBox(4000, 3000);
  assert.equal(b.dh, 224); assert.equal(b.dw, 299); assert.equal(b.dx, -38); assert.equal(b.dy, 0);
  const t = coverBox(1080, 1920);
  assert.equal(t.dw, 224); assert.ok(t.dh >= 398 && t.dy < 0);
});

test('toTensor normalises into channel-first order', () => {
  const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 51, 102, 153, 255]); // 2×2
  const out = toTensor(rgba, 2, [0, 0, 0], [1, 1, 1]);
  assert.deepEqual([...out].map((v) => +v.toFixed(2)), [1, 0, 0, 0.2, 0, 1, 0, 0.4, 0, 0, 1, 0.6]);
  const norm = toTensor(new Uint8ClampedArray([255, 255, 255, 255]), 1, [0.5, 0.5, 0.5], [0.25, 0.5, 1]);
  assert.deepEqual([...norm], [2, 1, 0.5]);
});

test('rank: softmax over scaled cosine similarity, best first', () => {
  const text = new Float32Array([1, 0, 0, 1]);
  const r = rank([0.8, 0.6], text, ['a', 'b'], 10);
  assert.equal(r[0].id, 'a');
  assert.ok(Math.abs(r[0].p + r[1].p - 1) < 1e-9);
  assert.ok(Math.abs(r[0].p - 1 / (1 + Math.exp(-2))) < 1e-9);
});

test('candidates: non-food wins → nothing; else up to 3 foods above the floor', () => {
  const find = (id) => byId.get(id) || null;
  assert.deepEqual(candidates([{ id: '!person', p: 0.6 }, { id: 'ramen', p: 0.4 }], find), { isFood: false, items: [] });
  const c = candidates([{ id: 'ramen', p: 0.7 }, { id: '!room', p: 0.1 }, { id: 'pho', p: 0.12 }, { id: 'miso-soup', p: 0.06 }, { id: 'egg', p: 0.02 }], find);
  assert.deepEqual(c.items.map((x) => x.food.id), ['ramen', 'pho', 'miso-soup']);
  const lone = candidates([{ id: 'ramen', p: 0.99 }, { id: 'pho', p: 0.01 }], find);
  assert.deepEqual(lone.items.map((x) => x.food.id), ['ramen']);
});

test('nanoLines: model JSON → parseable lines; junk is ignored', () => {
  assert.deepEqual(nanoLines('{"items":[{"food":"fried egg","grams":46},{"food":"white rice","grams":180.4},{"food":"toast, buttered","grams":0}]}'),
    ['46 g fried egg', '180 g white rice', '1 serving toast buttered']);
  assert.deepEqual(nanoLines('not json'), []);
  assert.deepEqual(nanoLines({ items: [{ food: '', grams: 3 }, { food: '123', grams: 3 }, null] }), []);
  const parsed = parseMeal(nanoLines('{"items":[{"food":"fried egg","grams":46},{"food":"white rice","grams":180}]}').join(', '), index);
  assert.deepEqual(parsed.map((i) => [i.food.id, i.grams]), [['egg-fried', 46], ['white-rice-cooked', 180]]);
});
