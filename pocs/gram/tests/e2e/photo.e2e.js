// End-to-end: photo → food, with the real on-device model in headless Chromium.
// Run: npm run e2e. Optional real-photo accuracy check:
//   GRAM_FOOD_PHOTOS=/path/to/food-101/test npm run e2e   (folders named like "ramen", "pizza")
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { start } from '../serve.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const fixture = (f) => new URL(`../fixtures/${f}`, import.meta.url).pathname;

let server, browser, base;
before(async () => {
  if (process.env.GRAM_URL) base = process.env.GRAM_URL.replace(/\/?$/, '/');
  else { server = await start(0); base = `http://localhost:${server.address().port}/`; }
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

/** Fresh profile; records errors and every off-origin request (and blocks it). */
async function open({ init, serviceWorkers = 'block' } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers });
  const page = await ctx.newPage();
  const errors = [], external = [], requests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await ctx.route('**/*', (route) => {
    const r = route.request();
    requests.push({ url: r.url(), method: r.method(), body: r.postDataBuffer()?.length || 0 });
    if (r.url().startsWith(base) || r.url().startsWith('blob:')) return route.continue();
    external.push(r.url());
    return route.abort();
  });
  if (init) await ctx.addInitScript(init);
  await page.goto(base);
  return { ctx, page, errors, external, requests };
}
const text = async (page, sel) => (await page.textContent(sel)).replace(/\s+/g, ' ').trim();
const waitText = (page, sel, re, timeout = 60000) => page.waitForFunction(([s, src, fl]) => new RegExp(src, fl).test(document.querySelector(s)?.textContent || ''), [sel, re.source, re.flags], { timeout });

/** Everything this origin has stored, to prove the photo isn't kept. */
async function storedEverything(page) {
  return page.evaluate(async () => {
    const ls = Object.fromEntries(Object.keys(localStorage).map((k) => [k, localStorage.getItem(k)]));
    const caches_ = {};
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      caches_[name] = (await c.keys()).map((r) => new URL(r.url).pathname);
    }
    const idb = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
    return { ls, caches: caches_, idb };
  });
}

test('photo: asks before the one-time model download, then recognises on-device; photo is never stored or sent', async () => {
  const { ctx, page, errors, external, requests } = await open();
  // Settings explains the model before it is downloaded.
  await page.click('[data-act="settings"]');
  await waitText(page, '#modelNote', /downloads the first time you use a photo/);
  await page.click('#settings [data-close]');

  await page.setInputFiles('#photoFile', fixture('pattern-224.png'));
  await page.waitForSelector('#photo[open]');
  assert.equal(await page.getAttribute('#shot', 'src').then((s) => s.startsWith('blob:')), true, 'preview is an in-memory blob URL');
  await waitText(page, '#photoBody', /one-time download of Gram’s food model \(\d+ MB\)/);
  const beforeConsent = requests.filter((r) => r.url.includes('/model/clip-image-')).length;
  assert.equal(beforeConsent, 0, 'model is not fetched before the user agrees');

  await page.click('#getModel');
  await waitText(page, '#photoBody', /Best guesses|Found|No food spotted/, 120000);
  assert.ok(requests.filter((r) => r.url.includes('/model/clip-image-')).length >= 3, 'model parts fetched from this site');

  // Nothing was uploaded: no request carried a body, nothing left this origin.
  assert.deepEqual(requests.filter((r) => r.body > 0 || r.method !== 'GET'), []);
  assert.deepEqual(external, []);

  // Nothing about the photo was stored: no image data in localStorage, no IndexedDB,
  // and the only cache entries are the model's own files.
  await page.click('#photo [data-close]');
  const stored = await storedEverything(page);
  assert.ok(!JSON.stringify(stored.ls).includes('image'), 'no image in localStorage');
  assert.ok(JSON.stringify(stored.ls).length < 5000);
  assert.deepEqual(stored.idb, []);
  assert.deepEqual(Object.keys(stored.caches), ['gram-model-v1']);
  assert.ok(stored.caches['gram-model-v1'].every((p) => /\/model\/clip-image-w8\.onnx\.part\d$/.test(p)));
  assert.equal(await page.$eval('#photo', (d) => d.innerHTML), '', 'dialog (and its blob URL) cleared on close');

  // Settings now reports the model, and can remove it.
  await page.click('[data-act="settings"]');
  await waitText(page, '#modelNote', /Food model downloaded \(\d+ MB\)/);
  await page.click('#rmModel');
  await waitText(page, '#modelNote', /downloads the first time/);
  assert.deepEqual(Object.keys((await storedEverything(page)).caches), []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('photo: browser inference matches the Python build (same model, same preprocessing)', async () => {
  const { ctx, page, errors } = await open();
  const png = readFileSync(fixture('pattern-224.png')).toString('base64');
  const want = JSON.parse(readFileSync(fixture('pattern-224.embedding.json')));
  const cos = await page.evaluate(async ({ png, want }) => {
    const v = await import('./lib/vision.js');
    await v.downloadModel();
    const blob = new Blob([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], { type: 'image/png' });
    const ctx2d = new OffscreenCanvas(224, 224).getContext('2d');
    ctx2d.drawImage(await createImageBitmap(blob), 0, 0);
    const e = await v.embedPixels(new Uint8ClampedArray(ctx2d.getImageData(0, 0, 224, 224).data));
    return want.reduce((s, w, i) => s + w * e[i], 0);
  }, { png, want });
  assert.ok(cos > 0.999, `cosine ${cos}`);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('photo: picks go into the composer as editable, estimated lines and log normally', async () => {
  const { ctx, page, errors } = await open();
  // Pretend the model saw ramen (first) and pho, so the UI path is deterministic.
  await page.route('**/lib/vision.js', async (route) => {
    const res = await route.fetch();
    const src = (await res.text()).replace('export async function recognise(file) {', 'export async function recognise(file) {\n  if (self.__ranked) return self.__ranked;');
    route.fulfill({ response: res, body: src });
  });
  await page.evaluate(() => {
    window.__ranked = [{ id: 'ramen', p: 0.81 }, { id: 'pho', p: 0.12 }, { id: 'miso-soup', p: 0.04 }];
  });
  await page.evaluate(async () => { const v = await import('./lib/vision.js'); await v.downloadModel(); });
  await page.setInputFiles('#photoFile', fixture('pattern-224.png'));
  await waitText(page, '#photoBody', /Best guesses/);
  const body = await text(page, '#photoBody');
  assert.match(body, /Ramen 1 bowl · ~540 kcal · 81% match/);
  assert.match(body, /Pho/);
  assert.match(body, /Portions are estimates/);
  assert.equal(await page.isChecked('[data-pick="0"]'), true);
  assert.equal(await page.isChecked('[data-pick="1"]'), false);
  await page.check('[data-pick="1"]');
  await page.click('#usePhoto');
  assert.equal(await page.inputValue('#q'), '1 bowl Ramen, 1 bowl Pho');
  assert.match(await text(page, '#preview'), /Ramen/);
  await page.click('#logBtn');
  assert.match(await text(page, '#hero'), /960 kcal eaten/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('photo: uses Chrome built-in AI (Gemini Nano) when it is already on the device', async () => {
  const init = () => {
    window.__prompts = [];
    window.LanguageModel = {
      availability: async (o) => (o.expectedInputs.some((i) => i.type === 'image') ? 'available' : 'unavailable'),
      create: async () => ({
        prompt: async (msgs, opts) => {
          window.__prompts.push({ hasImage: msgs[0].content.some((c) => c.type === 'image' && c.value instanceof Blob), schema: !!opts.responseConstraint });
          return JSON.stringify({ items: [{ food: 'fried egg', grams: 46 }, { food: 'white toast', grams: 30 }, { food: 'avocado', grams: 70 }] });
        },
        destroy() {},
      }),
    };
  };
  const { ctx, page, errors, requests } = await open({ init });
  await page.setInputFiles('#photoFile', fixture('pattern-224.png'));
  await waitText(page, '#photoBody', /Found/);
  assert.match(await text(page, '#photoBody'), /Chrome on-device AI/);
  assert.deepEqual(await page.evaluate(() => window.__prompts), [{ hasImage: true, schema: true }]);
  assert.equal(requests.filter((r) => r.url.includes('/model/')).length, 0, 'bundled model not needed');
  await page.click('#usePhoto');
  assert.equal(await page.inputValue('#q'), '46 g fried egg, 30 g white toast, 70 g avocado');
  const preview = await text(page, '#preview');
  assert.match(preview, /Egg, fried/); assert.match(preview, /White bread/); assert.match(preview, /Avocado/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('photo: a non-image file is handled gracefully', async () => {
  const { ctx, page } = await open();
  await page.evaluate(async () => { const v = await import('./lib/vision.js'); await v.downloadModel(); });
  await page.setInputFiles('#photoFile', { name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('not really a jpeg') });
  await waitText(page, '#photoBody', /Couldn’t read that image/);
  await ctx.close();
});

const photos = process.env.GRAM_FOOD_PHOTOS;
test('photo: real food photos are recognised (top-3)', { skip: !photos || !existsSync(photos) }, async () => {
  const { ctx, page } = await open();
  const want = { ramen: 'ramen', pizza: 'cheese-pizza', sushi: 'sushi-roll', caesar_salad: 'caesar-salad', omelette: 'omelette',
    hamburger: 'cheeseburger', french_fries: 'french-fries', pancakes: 'pancake', fried_rice: 'fried-rice', chicken_wings: 'chicken-wings' };
  const imgs = Object.entries(want).flatMap(([dir, id]) => readdirSync(`${photos}/${dir}`).sort().slice(0, 6)
    .map((f) => ({ id, b64: readFileSync(`${photos}/${dir}/${f}`).toString('base64') })));
  const res = await page.evaluate(async (imgs) => {
    const v = await import('./lib/vision.js');
    await v.downloadModel();
    const out = [];
    for (const { id, b64 } of imgs) {
      const ranked = await v.recognise(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' }));
      out.push({ top1: ranked[0].id === id, top3: ranked.slice(0, 3).some((r) => r.id === id) });
    }
    return out;
  }, imgs);
  const top1 = res.filter((r) => r.top1).length / res.length, top3 = res.filter((r) => r.top3).length / res.length;
  console.log(`real photos: ${res.length}, top-1 ${(top1 * 100).toFixed(0)}%, top-3 ${(top3 * 100).toFixed(0)}%`);
  assert.ok(top3 >= 0.85, `top-3 ${top3}`);
  await ctx.close();
});

test('photo: works offline once the model is downloaded (service worker + model cache)', async () => {
  const { ctx, page, errors } = await open({ serviceWorkers: 'allow' });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload(); // controlled by the SW from here
  await page.evaluate(async () => {
    const v = await import('./lib/vision.js');
    await v.downloadModel();
    await v.recognise(new Blob([await (await fetch('icon-512.png')).arrayBuffer()], { type: 'image/png' })); // warms the runtime cache
  });
  await ctx.setOffline(true);
  await page.reload();
  await page.setInputFiles('#photoFile', fixture('pattern-224.png'));
  await waitText(page, '#photoBody', /Best guesses|Found|No food spotted/);
  assert.deepEqual(errors.filter((e) => !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)), []);
  await ctx.close();
});
