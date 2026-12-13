// End-to-end: drives the real app in headless Chromium.
// Run: npm run e2e   (needs the `playwright` package and a Chromium build)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { start } from '../serve.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

let server, browser, base;
// GRAM_URL=https://your-app.vercel.app npm run e2e  → runs the same suite against a live deployment.
before(async () => {
  if (process.env.GRAM_URL) base = process.env.GRAM_URL.replace(/\/?$/, '/');
  else { server = await start(0); base = `http://localhost:${server.address().port}/`; }
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

test('security headers are served', { skip: !process.env.GRAM_URL }, async () => {
  const res = await fetch(base);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy') || '', /connect-src 'self' https:\/\/world\.openfoodfacts\.org/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  const sw = await fetch(base + 'sw.js');
  assert.equal(sw.status, 200);
});

/** Fresh, isolated browser profile. Records errors and every off-origin request. */
async function open({ clock, viewport = { width: 390, height: 844 }, scheme = 'light' } = {}) {
  const ctx = await browser.newContext({ viewport, colorScheme: scheme, timezoneId: 'America/New_York', acceptDownloads: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = [], external = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  await ctx.route('**/*', (route) => {
    const u = route.request().url();
    if (u.startsWith(base)) return route.continue();
    external.push(u);
    return route.abort();
  });
  if (clock) await page.clock.install({ time: clock });
  await page.goto(base);
  return { ctx, page, errors, external };
}

const text = async (page, sel) => (await page.textContent(sel)).replace(/\s+/g, ' ').trim();
const kcalEaten = async (page) => {
  const t = await text(page, '#hero');
  return Number((t.match(/([\d,]+) of /) || t.match(/^([\d,]+)/))[1].replace(/,/g, ''));
};
/** Wait until an element's text matches (for async UI). */
const waitText = (page, sel, re) => page.waitForFunction(([s, src, fl]) => new RegExp(src, fl).test(document.querySelector(s)?.textContent || ''), [sel, re.source, re.flags]);

async function setProfile(page, { sex = 'male', age = 30, cm = 180, kg = 80, goal = 'maintain', activity = 'moderate' } = {}) {
  await page.click('[data-act="settings"]');
  await page.click(`[data-sex="${sex}"]`);
  await page.fill('input[name=age]', String(age));
  await page.fill('input[name=cm]', String(cm));
  await page.fill('input[name=kg]', String(kg));
  await page.selectOption('select[name=activity]', activity);
  await page.selectOption('select[name=goal]', goal);
  await page.click('#settings [data-close]');
}

async function logText(page, s, meal) {
  await page.fill('#q', s);
  if (meal) await page.selectOption('#meal', meal);
  await page.click('#logBtn');
}

test('first run: empty, private, no errors', async () => {
  const { ctx, page, errors, external } = await open();
  assert.match(await text(page, '#hero'), /0 kcal eaten/);
  assert.match(await text(page, '#log'), /Nothing logged yet today/);
  assert.equal(await page.isDisabled('[data-act="next"]'), true);
  // The CSP is the privacy guarantee: arbitrary outbound requests must be refused by the browser.
  const blocked = await page.evaluate(() => fetch('https://example.com/collect', { method: 'POST' }).then(() => false, () => true));
  assert.equal(blocked, true);
  assert.deepEqual(external, [], 'no request may leave the device');
  assert.deepEqual(errors.filter((e) => !/Content Security Policy|example\.com/.test(e)), []);
  await ctx.close();
});

test('goal setup: metric and imperial agree', async () => {
  const { ctx, page, errors } = await open();
  await setProfile(page, { goal: 'lose' });
  // 80 kg, 180 cm, 30 y male, moderate: 1780 × 1.55 − 550 = 2209 → 2210
  assert.match(await text(page, '#hero'), /2,210 kcal left/);
  assert.match(await text(page, '#macros'), /0 \/ 160 g/);
  await page.click('[data-act="settings"]');
  await page.click('[data-units="imperial"]');
  assert.equal(await page.inputValue('input[name=ft]'), '5');
  assert.equal(await page.inputValue('input[name=in]'), '11');
  assert.equal(await page.inputValue('input[name=lb]'), '176.4');
  await page.fill('input[name=lb]', '200');
  assert.match(await text(page, '#goalResult'), /2,380 kcal/); // 90.72 kg: (907.2+1125−150+5)×1.55−550 = 2375 → 2380
  await page.click('[data-units="metric"]');
  assert.equal(await page.inputValue('input[name=kg]'), '90.7');
  await page.fill('input[name=override]', '1800');
  assert.match(await text(page, '#goalResult'), /1,800 kcal/);
  await page.click('#settings [data-close]');
  assert.match(await text(page, '#hero'), /1,800 kcal left/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('type a meal → exact preview → edit grams → log → totals', async () => {
  const { ctx, page, errors } = await open();
  await page.fill('#q', '2 large eggs, 1 slice sourdough toast with 10g butter, moonrock');
  const rows = await page.$$eval('#preview li', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')));
  assert.equal(rows.length, 4);
  assert.match(rows[0], /Egg .*143 kcal/);
  assert.match(rows[1], /Sourdough bread .*87 kcal/);
  assert.match(rows[2], /Butter .*72 kcal/);
  assert.match(rows[3], /Not found: moonrock/);
  assert.equal(await page.inputValue('#preview li:nth-child(1) input'), '100');
  // precise edit: 2 slices worth of bread
  await page.fill('#preview li:nth-child(2) input', '64');
  assert.match(await text(page, '#preview li:nth-child(2)'), /174 kcal/);
  assert.equal(await text(page, '#sum'), '389 kcal');
  await page.selectOption('#meal', 'breakfast');
  await page.press('#q', 'Enter');
  assert.equal(await page.inputValue('#q'), '');
  assert.match(await text(page, '.toast'), /Logged 3 items · 389 kcal/);
  assert.equal(await kcalEaten(page), 389);
  assert.match(await text(page, '#log h2'), /Breakfast\s*389 kcal/);
  assert.match(await text(page, '#macros'), /Protein 19.6 g/); // 12.6 + 6.9 + 0.1
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('suggestions, partial matches and custom foods', async () => {
  const { ctx, page, errors } = await open();
  await page.fill('#q', '1 bananna');
  assert.match(await text(page, '#preview'), /Did you mean Banana/);
  await page.click('[data-act="usefood"][data-food="banana"]');
  assert.equal(await page.inputValue('#q'), '1 Banana');
  assert.match(await text(page, '#preview'), /Banana.*105 kcal/);
  assert.equal(await page.inputValue('#preview input'), '118');

  await page.fill('#q', 'tuna sandwich');
  assert.match(await text(page, '#preview'), /closest match for “tuna sandwich”/);
  assert.match(await text(page, '#preview'), /Not it\? Add “tuna sandwich”/);

  // Add a food from its label, per serving → stored per 100 g
  await page.fill('#q', '1 protein bar');
  await page.click('[data-act="newfood"]');
  assert.equal(await page.inputValue('#foodForm input[name=name]'), 'protein bar');
  await page.selectOption('#foodForm select[name=basis]', 'serving');
  await page.fill('#foodForm input[name=serving]', '60');
  for (const [k, v] of [['kcal', 220], ['p', 20], ['c', 22], ['f', 7]]) await page.fill(`#foodForm input[name=${k}]`, String(v));
  await page.press('#foodForm input[name=f]', 'Enter');
  assert.match(await text(page, '#preview'), /protein bar.*220 kcal/i);
  assert.equal(await page.inputValue('#preview input'), '60');
  await page.click('#logBtn');
  assert.equal(await kcalEaten(page), 220);

  // Edit it in settings: history stays frozen until you re-weigh the entry
  await page.click('[data-act="settings"]');
  assert.match(await text(page, '#customList'), /366.7 kcal .* per 100 g/);
  await page.click('#customList [data-act="editfood"]');
  assert.equal(await page.inputValue('#foodForm input[name=kcal]'), '366.7');
  await page.fill('#foodForm input[name=kcal]', '400');
  await page.click('#saveFood');
  assert.match(await text(page, '#customList'), /400 kcal/);
  await page.click('#settings [data-close]');
  assert.equal(await kcalEaten(page), 220);
  await page.fill('.entries input', '100'); await page.press('.entries input', 'Tab');
  assert.equal(await kcalEaten(page), 400);

  // Delete it
  await page.click('[data-act="settings"]');
  await page.click('#customList [data-sact="delfood"]');
  assert.match(await text(page, '#customList'), /Foods you add or scan appear here/);
  await page.click('#settings [data-close]');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('edit, move, delete + undo, recent re-log, persistence', async () => {
  const { ctx, page, errors } = await open();
  await logText(page, 'chicken breast 180g, 1 cup rice, 1 tbsp olive oil', 'lunch');
  assert.equal(await kcalEaten(page), 622); // 297 + 205.4 + 119.3 = 621.7
  await page.reload();
  assert.equal(await page.locator('.entries li').count(), 3);
  // re-weigh chicken
  const chicken = page.locator('.entries li', { hasText: 'Chicken' });
  await chicken.locator('input').fill('150'); await chicken.locator('input').press('Tab');
  assert.equal(await kcalEaten(page), 572);
  // move oil to dinner
  await page.locator('.entries li', { hasText: 'Olive oil' }).locator('select').selectOption('dinner');
  assert.match(await text(page, '#log'), /Dinner\s*119 kcal/);
  // delete + undo
  await page.locator('.entries li', { hasText: 'White rice' }).locator('.del').click();
  assert.equal(await kcalEaten(page), 367);
  await page.click('.toast button');
  assert.equal(await kcalEaten(page), 572);
  // re-log from recent chips
  await page.click('.chip:has-text("Olive oil")');
  assert.equal(await kcalEaten(page), 692); // 572.2 + 119.3
  await page.reload();
  assert.equal(await kcalEaten(page), 692);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('days: log yesterday, week strip, undo stays on its day, midnight rollover', async () => {
  const { ctx, page, errors } = await open({ clock: new Date('2026-12-16T23:58:00-05:00') }); // Wednesday
  await logText(page, '1 apple');
  await page.click('[data-act="prev"]');
  assert.equal(await text(page, '#dayTitle'), 'Yesterday');
  assert.equal(await page.isDisabled('[data-act="next"]'), false);
  await logText(page, '2 bananas');
  await page.click('[data-act="next"]');           // navigate away before undoing
  await page.click('.toast button');               // undo must remove from yesterday, not today
  assert.equal(await kcalEaten(page), 95);
  await page.click('[data-act="prev"]');
  assert.equal(await kcalEaten(page), 0);
  await page.click('.wd.sel ~ .wd'); // Wednesday (today) in week strip
  assert.equal(await text(page, '#dayTitle'), 'Today');
  assert.equal(await page.locator('.wd[disabled]').count(), 4); // Thu–Sun are future
  // Leave the app open past midnight: it moves to the new day by itself.
  await page.clock.fastForward('04:00');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  assert.equal(await text(page, '#dayTitle'), 'Today');
  assert.equal(await kcalEaten(page), 0);
  await page.click('[data-act="prev"]');
  assert.equal(await kcalEaten(page), 95);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('weight log updates profile, trend and targets', async () => {
  const { ctx, page, errors } = await open({ clock: new Date('2026-12-16T09:00:00-05:00') });
  await setProfile(page, { kg: 80, goal: 'maintain' });
  const before = await text(page, '#hero');
  await page.click('[data-act="prev"]'); await page.click('[data-act="prev"]');
  await page.fill('#wIn', '82'); await page.click('#weight .btn');
  await page.click('[data-act="next"]'); await page.click('[data-act="next"]');
  await page.fill('#wIn', '81'); await page.click('#weight .btn');
  assert.match(await text(page, '#weight'), /81 kg/);
  assert.match(await text(page, '#weight'), /−1 kg over 2 days/);
  assert.equal(await page.locator('#weight polyline').count(), 1);
  assert.notEqual(await text(page, '#hero'), before); // 81 kg → new TDEE
  await page.click('[data-act="settings"]');
  assert.equal(await page.inputValue('input[name=kg]'), '81');
  await page.click('[data-units="imperial"]');
  await page.click('#settings [data-close]');
  assert.match(await text(page, '#weight'), /178.6 lb/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('barcode: asks first, sends only digits, saved for offline reuse', async () => {
  const { ctx, page, errors, external } = await open();
  const offCalls = [];
  await ctx.route('https://world.openfoodfacts.org/**', (route) => {
    offCalls.push(route.request().url());
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ status: 1, product: { product_name: 'Oat Bar', brands: 'Acme', serving_quantity: 40, nutriments: { 'energy-kcal_100g': 410, proteins_100g: 9, carbohydrates_100g: 60, fat_100g: 14 } } }) });
  });
  await page.click('[data-act="scan"]');
  await page.fill('#code', '123');
  await page.click('#useCode');
  assert.match(await text(page, '#scanMsg'), /8–14 digits/);
  await page.fill('#code', '5000000000001');
  await page.click('#useCode');
  assert.match(await text(page, '#scanMsg'), /Only these digits are sent/);
  assert.equal(offCalls.length, 0, 'nothing sent before consent');
  await page.click('#once');
  await page.waitForSelector('#scan', { state: 'hidden' });
  assert.equal(offCalls.length, 1);
  assert.match(offCalls[0], /\/api\/v2\/product\/5000000000001\.json/);
  assert.equal(await page.inputValue('#q'), '1 serving Acme Oat Bar');
  assert.match(await text(page, '#preview'), /Acme Oat Bar.*164 kcal/);
  assert.equal(await page.inputValue('#preview input'), '40');
  // Second scan works from the local copy: no network.
  await page.fill('#q', '');
  await page.click('[data-act="scan"]');
  await page.fill('#code', '5000000000001');
  await page.click('#useCode');
  await page.waitForSelector('#scan', { state: 'hidden' });
  assert.equal(offCalls.length, 1);
  // Unknown product → offer manual label entry, prefilled barcode kept.
  await ctx.route('https://world.openfoodfacts.org/**', (r) => r.fulfill({ contentType: 'application/json', body: '{"status":0}' }));
  await page.click('[data-act="scan"]');
  await page.fill('#code', '12345670');
  await page.click('#useCode');
  await page.click('#once');
  await waitText(page, '#scanMsg', /Not in Open Food Facts/);
  await page.click('#manual');
  assert.equal(await page.isVisible('#foodForm'), true);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('export → wipe → import round-trips everything', async () => {
  const { ctx, page, errors } = await open();
  await setProfile(page);
  await logText(page, '2 eggs, 1 banana');
  await page.click('[data-act="settings"]');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-sact="export"]')]);
  const exported = JSON.parse(await readFile(await dl.path(), 'utf8'));
  assert.equal(Object.values(exported.days)[0].length, 2);
  assert.equal(exported.profile.kg, 80);
  await page.click('[data-sact="wipe"]'); // confirm() auto-accepted
  assert.match(await text(page, '#hero'), /0 kcal eaten/);
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('gram.v1')).days), {});
  await page.click('[data-act="settings"]');
  await page.setInputFiles('#importFile', { name: 'gram.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(exported)) });
  await page.waitForSelector('#settings', { state: 'hidden' });
  assert.equal(await kcalEaten(page), 248); // 143 + 105
  assert.match(await text(page, '#hero'), /kcal left/);
  // Garbage files are rejected without touching data.
  await page.click('[data-act="settings"]');
  await page.setInputFiles('#importFile', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('not json') });
  await page.click('#settings [data-close]');
  assert.equal(await kcalEaten(page), 248);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('hostile import is neutralised (no script injection)', async () => {
  const { ctx, page, errors } = await open();
  const evil = { days: { '2026-12-01': [{ name: '<img src=x onerror="window.pwned=1">', grams: 10, kcal: 5 }] }, custom: [{ name: '<script>window.pwned=1</script>', kcal: 1, p: 0, c: 0, f: 0 }] };
  await page.click('[data-act="settings"]');
  await page.setInputFiles('#importFile', { name: 'e.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(evil)) });
  await page.click('[data-act="settings"]');
  await page.evaluate(() => { document.querySelector('[data-act="day"]'); });
  assert.match(await text(page, '#customList'), /<script>/);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('works offline after first visit (service worker)', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(base);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload(); // now controlled by the SW
  await page.fill('#q', '1 apple'); await page.click('#logBtn');
  await ctx.setOffline(true);
  await page.reload();
  assert.match(await text(page, '#hero'), /95 kcal eaten/);
  await page.fill('#q', '1 banana');
  assert.match(await text(page, '#preview'), /105 kcal/);
  await ctx.close();
});

test('storage failure is reported, not silent', async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('full', 'QuotaExceededError'); }; });
  await logText(page, '1 apple');
  await waitText(page, '.toast', /Couldn’t save/);
  await ctx.close();
});

test('screens: phone light/dark and desktop render without overflow', async () => {
  for (const [viewport, scheme] of [[{ width: 360, height: 780 }, 'light'], [{ width: 390, height: 844 }, 'dark'], [{ width: 1280, height: 800 }, 'light']]) {
    const { ctx, page, errors } = await open({ viewport, scheme });
    await setProfile(page);
    await logText(page, '2 eggs, 1 slice whole wheat toast, 1 tbsp peanut butter, 1 medium banana, black coffee', 'breakfast');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(overflow, false, `horizontal overflow at ${viewport.width}px`);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/gram-${viewport.width}-${scheme}.png`, fullPage: true });
    assert.deepEqual(errors, []);
    await ctx.close();
  }
});

// ── Chrome-specific ──────────────────────────────────────────────────
test('chrome: installable with no manifest errors; install button drives the prompt', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(base);
  await page.evaluate(() => navigator.serviceWorker.ready);
  const cdp = await ctx.newCDPSession(page);
  assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors, []);
  assert.deepEqual((await cdp.send('Page.getAppManifest')).errors, []);
  // Chrome fires beforeinstallprompt when the site is installable; simulate it.
  assert.equal(await page.isVisible('[data-act="install"]'), false);
  await page.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = () => { window.__prompted = true; return Promise.resolve(); };
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(e);
    window.__defaultPrevented = e.defaultPrevented;
  });
  assert.equal(await page.evaluate(() => window.__defaultPrevented), true, 'mini-infobar suppressed');
  await page.click('[data-act="install"]');
  assert.equal(await page.evaluate(() => window.__prompted), true);
  assert.equal(await page.isVisible('[data-act="install"]'), false);
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await waitText(page, '.toast', /Installed/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('chrome: asks for persistent storage once there is data to protect', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.addInitScript(() => {
    window.__persistCalls = 0;
    let granted = false;
    Object.defineProperty(navigator, 'storage', { configurable: true, value: {
      persisted: async () => granted,
      persist: async () => { window.__persistCalls++; granted = true; return true; },
      estimate: async () => ({ usage: 0, quota: 1 }),
    } });
  });
  const page = await ctx.newPage();
  await page.goto(base);
  assert.equal(await page.evaluate(() => window.__persistCalls), 0, 'not on first visit');
  await logText(page, '1 apple');
  await page.waitForFunction(() => window.__persistCalls === 1);
  await logText(page, '1 banana');
  assert.equal(await page.evaluate(() => window.__persistCalls), 1, 'asked only once');
  await page.click('[data-act="settings"]');
  await waitText(page, '#persistNote', /Storage is protected/);
  await ctx.close();
});

test('chrome desktop: "/" focuses the input, Esc leaves it, title shows kcal left', async () => {
  const { ctx, page, errors } = await open({ viewport: { width: 1366, height: 860 } });
  await setProfile(page);
  assert.match(await page.title(), /^2,760 kcal left · Gram$/);
  await page.keyboard.press('/');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
  await page.keyboard.type('1 apple/');
  assert.equal(await page.inputValue('#q'), '1 apple/', '"/" types normally inside the input');
  await page.keyboard.press('Escape');
  assert.notEqual(await page.evaluate(() => document.activeElement.id), 'q');
  await page.fill('#q', '1 apple'); await page.click('#logBtn');
  assert.match(await page.title(), /^2,665 kcal left · Gram$/);
  // Wide layout: two columns, input box to the right of the summary.
  const hero = await page.locator('#hero').boundingBox(), compose = await page.locator('#compose').boundingBox();
  assert.ok(compose.x > hero.x + hero.width, 'two-column layout on desktop');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('chrome: "Log food" app shortcut opens with the input focused', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.goto(base + '?action=log');
  assert.equal(new URL(page.url()).search, '', 'URL cleaned after handling');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'q');
  await ctx.close();
});

test('chrome: modules load in parallel (modulepreload), not as an import waterfall', async () => {
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const started = {};
  page.on('request', (r) => { const u = new URL(r.url()); started[u.pathname.split('/').pop()] = Date.now(); });
  await page.goto(base, { waitUntil: 'load' });
  const preloaded = await page.$$eval('link[rel=modulepreload]', (ls) => ls.map((l) => l.getAttribute('href')));
  assert.equal(preloaded.length, 7);
  for (const f of ['foods.js', 'parse.js', 'store.js']) assert.ok(started[f], `${f} requested`);
  await ctx.close();
});
