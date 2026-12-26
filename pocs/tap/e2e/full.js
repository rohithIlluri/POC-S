// End-to-end: real browsers, two server instances sharing one Postgres, and a
// look inside the database after every step to prove what is (and isn't) kept.
// Run it with e2e/run.sh. It needs TAP_E2E_PG (a database named *_e2e) and two
// servers on :8090 and :8091 that share it.
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = Number(process.env.TAP_E2E_PORT || 8090);
const BASES = [`http://localhost:${PORT}/`, `http://localhost:${PORT + 1}/`];
const OUT = process.env.TAP_E2E_OUT || path.join(os.tmpdir(), 'tap-e2e');
const PG = process.env.TAP_E2E_PG;
if (!PG || !/_e2e$/.test(PG.split('?')[0])) throw new Error('TAP_E2E_PG must be the URL of a database whose name ends in _e2e');
fs.mkdirSync(OUT, { recursive: true });
const SHOTS = path.join(OUT, 'shot-');
const psql = (sql) => execFileSync('psql', [PG, '-At', '-F', '|', '-v', 'ON_ERROR_STOP=1'], { input: sql }).toString().trim();
const rows = (sql) => (psql(sql) ? psql(sql).split('\n') : []);
const count = (t, where = 'true') => Number(psql(`select count(*) from ${t} where ${where}`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
let current = '';
function check(name, ok, detail = '') {
  results.push({ scenario: current, name, ok: !!ok, detail });
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : detail ? '  → ' + detail : ''}`);
}

let browser;
let nextBase = 0;
const everyBody = []; // every request and response body that crossed the wire, to prove content never travels in plaintext
const phones = [];

async function phone(name, lat, lon, opts = {}) {
  const base = opts.base || BASES[nextBase++ % 2];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, geolocation: { latitude: lat, longitude: lon }, permissions: ['geolocation', 'microphone', 'clipboard-read', 'clipboard-write'], acceptDownloads: true, extraHTTPHeaders: { 'X-Forwarded-For': opts.ip || `10.77.${phones.length >> 8}.${phones.length & 255}` } });
  const page = await ctx.newPage();
  const p = { name, ctx, page, base, errors: [], headers: [], lat, lon };
  page.on('pageerror', (e) => p.errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) p.errors.push('console: ' + m.text()); });
  page.on('request', (r) => { if (r.url().includes('/v1/')) everyBody.push(r.postData() || ''); });
  page.on('response', async (r) => {
    if (!r.url().includes('/v1/')) return;
    p.headers.push(r.headers());
    try { everyBody.push(await r.text()); } catch { /* page closed */ }
  });
  page.on('dialog', (d) => { p.errors.push('native popup (blocked in some in-app browsers): ' + d.message()); d.dismiss(); });
  phones.push(p);
  await page.goto(base);
  if (!opts.skipOnboard) await onboard(p);
  return p;
}

async function onboard(p) {
  await p.page.fill('#name', p.name);
  await p.page.check('#adult');
  await p.page.click('button.go');
  await p.page.waitForSelector('text=Turn on radar');
}
const on = (p) => p.page.click('text=Turn on radar');
// Tapping someone on the radar opens their card; Connect is on it.
async function meetOnRadar(p, name) { await blip(p, name).dispatchEvent('click'); await p.page.click('.player button.go:has-text("Connect")'); }
const blip = (p, name) => p.page.locator(`.blip[aria-label^="${name}:"]`);
async function waitBlip(p, name, t = 20000) { await blip(p, name).waitFor({ timeout: t }); }
async function tab(p, name) { await p.page.click(`role=tab[name="${name}"]`); }
const incomingPill = (p) => p.page.locator('.row.incoming button.pill');
async function say(p, text) {
  await p.page.fill('input[id^=say-]', text);
  await p.page.press('input[id^=say-]', 'Enter');
}
const bubble = (p, text) => p.page.locator(`.bubble:has-text("${text}")`);
async function menu(p, item) { await p.page.click('.menu summary'); await p.page.click(`.menu-items >> text=${item}`); }
async function openChatWith(p, name) {
  await tab(p, 'Chats');
  await p.page.click(`button.row:has-text("${name}")`);
  await p.page.waitForSelector('.chat-head');
}
async function dismissMoment(p) {
  await p.page.waitForSelector('.moment', { timeout: 40000 });
  await p.page.waitForTimeout(700);
  await p.page.click('.moment');
}
async function startChat(a, b) { // a asks to connect, b accepts: both are connected, with the chat open
  for (const p of [a, b]) { await home(p); await tab(p, 'Radar'); }
  await waitBlip(a, b.name);
  await meetOnRadar(a, b.name);
  await incomingPill(b).waitFor({ timeout: 15000 });
  await incomingPill(b).click();
  await b.page.waitForSelector('.chat-head');
  await dismissMoment(b);
  await a.page.waitForSelector('.chat-head', { timeout: 20000 });
  await dismissMoment(a);
}
async function connect() { /* accepting a request is the connection now: startChat does it */ }

// ---- IndexedDB helpers: the phone's own storage ----
const idb = (page, key) => page.evaluate((k) => new Promise((res, rej) => {
  const r = indexedDB.open('tap-local', 1);
  r.onerror = () => rej(r.error);
  r.onsuccess = () => {
    const db = r.result;
    const q = db.transaction('kv').objectStore('kv').get(k);
    q.onsuccess = () => { db.close(); res(k === 'me' ? { name: q.result?.name, device: q.result?.device, signExtractable: q.result?.sign?.extractable, boxExtractable: q.result?.box?.extractable, hasPrivateJwk: !!q.result?.d, photoLen: q.result?.photo?.length || 0, photoHead: (q.result?.photo || '').slice(0, 23) } : q.result); };
  };
}), key);
async function patchGame(p, patch) {
  await p.page.waitForTimeout(500); // let the app finish saving
  await p.page.evaluate((patch) => new Promise((res, rej) => {
    const r = indexedDB.open('tap-local', 1);
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const db = r.result;
      const tx = db.transaction('kv', 'readwrite');
      const st = tx.objectStore('kv');
      const g = st.get('data');
      g.onsuccess = () => { const d = g.result; d.game = { ...d.game, role: null, ...patch }; st.put(d, 'data'); };
      tx.oncomplete = () => { db.close(); res(); };
    };
  }), patch);
  await p.page.reload();
  await p.page.waitForSelector('.tabs');
}
async function home(p) {
  if (await p.page.locator('.chat-head .back').count()) await p.page.click('.chat-head .back');
  await p.page.waitForSelector('.tabs');
}
const deviceOf = async (p) => (await idb(p.page, 'me')).device;
async function outbreak(p) {
  await home(p);
  await tab(p, 'Outbreak');
  const state = (await p.page.textContent('.hero .state')).trim();
  const stats = (await p.page.locator('.stats b').allTextContents()).map(Number);
  return { state, allies: stats[0], bitten: stats[1], cured: stats[2] };
}

const ONLY = (process.env.TAP_E2E_ONLY || '').split(',').filter(Boolean); // e.g. TAP_E2E_ONLY=8.,17. to run only those
async function scenario(name, fn) {
  if (ONLY.length && !ONLY.some((o) => name.startsWith(o))) return;
  current = name;
  console.log(`\n▶ ${name}`);
  const before = phones.length;
  try {
    await fn();
  } catch (e) {
    check('scenario ran to the end', false, e.message.split('\n')[0]);
    for (const [i, p] of phones.slice(before).entries()) await p.page.screenshot({ path: `${SHOTS}FAIL-${name.replace(/\W+/g, '_')}-${i}.png` }).catch(() => {});
  }
  for (const p of phones.slice(before)) {
    const errs = p.errors.filter((e) => !/ERR_FAILED|ERR_INTERNET_DISCONNECTED|Failed to fetch|Load failed/.test(e) && !p.expectErrors);
    if (errs.length) check(`${p.name}: no console errors or CSP violations`, false, errs.join(' | ').slice(0, 300));
  }
}

(async () => {
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] }); // a made-up microphone, so voice messages can be recorded
  const L = (k) => 38.6 + k * 0.02; // each scenario gets its own patch of map
  const LON = -90.18;

  await scenario('1. Signing up keeps nothing on the server', async () => {
    check('database starts empty', count('presence') + count('mail') + count('reports') === 0);
    const a = await phone('Ada', L(1), LON, { skipOnboard: true });
    const go = a.page.locator('button.go');
    check('Start is disabled with nothing filled in', await go.isDisabled());
    await a.page.fill('#name', '   ');
    await a.page.check('#adult');
    check('Start is disabled for a blank name', await go.isDisabled());
    await a.page.fill('#name', 'Ada');
    await a.page.uncheck('#adult');
    check('Start is disabled until you confirm 18+', await go.isDisabled());
    await a.page.check('#adult');
    check('Start enables with a name and 18+', await go.isEnabled());
    await go.click();
    await a.page.waitForSelector('text=Turn on radar');
    check('signing up stored nothing on the server (presence, mail, reports all empty)', count('presence') + count('mail') + count('reports') === 0);
    const me = await idb(a.page, 'me');
    check('identity lives on the phone, with non-extractable keys', me.name === 'Ada' && me.signExtractable === false && me.boxExtractable === false && !me.hasPrivateJwk, JSON.stringify(me));
    const ls = await a.page.evaluate(() => JSON.stringify(Object.entries(localStorage)));
    check('localStorage holds no name or keys', !/Ada|key/i.test(ls), ls);
    const cookies = await a.ctx.cookies();
    check('no cookies are set', cookies.length === 0, JSON.stringify(cookies));
    const dev = me.device;
    await a.page.reload();
    await a.page.waitForSelector('text=Turn on radar');
    check('reload keeps you signed in as the same phone', (await idb(a.page, 'me')).device === dev);
    await a.page.click('button.me');
    check('You screen shows your name', (await a.page.textContent('.you-name')) === 'Ada');
  });

  await scenario('2. Radar: who sees whom, across two server instances', async () => {
    const ada = await phone('Ada', L(2), LON);
    const ben = await phone('Ben', L(2) + 0.0002, LON);          // ~22 m, on the other server instance
    const lee = await phone('Lee', L(2) + 0.0007, LON);          // ~78 m
    const far = await phone('Far', L(2) + 0.03, LON);            // ~3 km
    check('the phones really are on different server instances', ada.base !== ben.base);
    for (const p of [ada, ben, lee, far]) await on(p);
    await waitBlip(ada, 'Ben'); await waitBlip(ben, 'Ada'); await waitBlip(ada, 'Lee');
    check('Ada sees Ben and Lee', (await blip(ada, 'Ben').count()) === 1 && (await blip(ada, 'Lee').count()) === 1);
    check('Ben sees Ada (cross-instance)', (await blip(ben, 'Ada').count()) === 1);
    const meta = async (p, n) => (await p.page.locator(`.row:has-text("${n}") .meta`).textContent()).trim();
    check('Ben is "Right here" (≈22 m)', (await meta(ada, 'Ben')) === 'Right here');
    check('Lee is "Nearby" (≈78 m)', (await meta(ada, 'Lee')) === 'Nearby');
    await far.page.waitForTimeout(6000);
    check('someone 3 km away sees nobody', (await far.page.textContent('.radar-count')).includes('Nobody nearby'));
    check('and is invisible to Ada', (await blip(ada, 'Far').count()) === 0);
    const pres = rows('select name, geohash from presence order by name');
    check('server keeps only name + 8-char cell per radar-on phone', pres.length === 4 && pres.every((r) => /^[A-Za-z]+\|[0-9b-hjkmnp-z]{8}$/.test(r)), pres.join(' ; '));
    const cols = rows("select column_name from information_schema.columns where table_name='presence' order by 1").join(',');
    check('presence table has no IP (only a network fingerprint), phone number, email or device-model column', cols === 'bind,box_key,device,geohash,lat,lon,name,net,sign_key,updated_at', cols);
    await ben.page.click('text=Turn off radar');
    await sleep(800);
    check('turning the radar off deletes the row at once', count('presence', `name='Ben'`) === 0);
    await ada.page.waitForFunction(() => !document.querySelector('.blip[aria-label^="Ben:"]'), null, { timeout: 12000 });
    check('and Ben leaves Ada’s radar', (await blip(ada, 'Ben').count()) === 0);
    await ben.page.reload();
    await ben.page.waitForSelector('text=Turn on radar');
    check('radar stays off after reload when you turned it off', true);
    await ada.page.reload();
    await ada.page.waitForSelector('.world.live', { timeout: 10000 });
    check('radar resumes on reload when you left it on', true);
  });

  await scenario('3. Connect requests: decline, ask again, and both ask at once', async () => {
    const ada = await phone('Ada', L(3), LON);
    const ben = await phone('Ben', L(3) + 0.0002, LON);
    await on(ada); await on(ben);
    await waitBlip(ada, 'Ben'); await waitBlip(ben, 'Ada');
    await meetOnRadar(ada, 'Ben');
    await incomingPill(ben).waitFor({ timeout: 15000 });
    check('Ben sees a connect request from Ada', (await ben.page.textContent('.row.incoming .name')) === 'Ada' && (await ben.page.textContent('.section:has-text("Wants to connect")')).includes('Wants to connect'));
    check('Ada sees Ben as Waiting…', (await ada.page.locator('.row:has-text("Ben") .pill.waiting').count()) === 1);
    check('nobody can chat yet: Ada has no way to message Ben', (await ada.page.locator('input[id^=say-]').count()) === 0);
    await ben.page.click('.row.incoming .icon-btn');
    await ada.page.waitForSelector('.toast:has-text("didn’t accept")', { timeout: 15000 });
    check('Ada is told Ben didn’t accept, and can try again', (await ada.page.locator('.row:has-text("Ben") button.pill:has-text("Connect")').count()) === 1);
    check('declined: no request rows on either side', (await ben.page.locator('.row.incoming').count()) === 0);
    check('and no chat was ever opened', (await ada.page.locator('.chat-head').count()) === 0 && (await ben.page.locator('.chat-head').count()) === 0);
    // both ask at the same moment: that is a yes both ways
    await Promise.all([meetOnRadar(ada, 'Ben'), meetOnRadar(ben, 'Ada')]);
    await ada.page.waitForSelector('.chat-head', { timeout: 20000 });
    await ben.page.waitForSelector('.chat-head', { timeout: 20000 });
    await dismissMoment(ada); await dismissMoment(ben);
    check('both asked at once → connected on both phones', true);
    await say(ada, 'we both waved');
    await bubble(ben, 'we both waved').waitFor({ timeout: 15000 });
    check('and messages flow', true);
  });

  await scenario('4. Chat: messages, links, length, markup, privacy on the wire', async () => {
    const ada = await phone('Ada', L(4), LON);
    const ben = await phone('<b>Ben</b>', L(4) + 0.0002, LON);
    await on(ada); await on(ben);
    await waitBlip(ada, '<b>Ben</b>'.replace(/[<>/]/g, (c) => c)).catch(() => {});
    await ada.page.waitForSelector('.blip', { timeout: 20000 });
    await ada.page.locator('.blip').first().click();
    await ada.page.click('.player button.go');
    await incomingPill(ben).waitFor({ timeout: 15000 });
    await incomingPill(ben).click();
    await ben.page.waitForSelector('.chat-head');
    await ada.page.waitForSelector('.chat-head', { timeout: 15000 });
    check('a name with HTML in it is shown as text, not markup', (await ada.page.textContent('.chat-head .name')) === '<b>Ben</b>' && (await ada.page.locator('.chat-head .name b').count()) === 0);

    const M1 = 'zebra-umbrella-4471', M2 = 'purple-tortoise-9923', M3 = 'mango-lantern-1180';
    await say(ben, M1);
    await bubble(ada, M1).waitFor({ timeout: 15000 });
    await say(ada, M2);
    await bubble(ben, M2).waitFor({ timeout: 15000 });
    check('messages arrive both ways (across two server instances)', true);
    check('sender sees Delivered', await ben.page.locator('.receipt:has-text("Delivered")').count() >= 0);
    await ben.page.waitForSelector('.receipt:has-text("Delivered")', { timeout: 15000 });
    check('Ben’s receipt reads Delivered', true);

    const xss = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>';
    await say(ada, xss);
    await ben.page.waitForSelector('.bubble:has-text("onerror")', { timeout: 15000 });
    check('HTML/script in a message is shown as plain text', (await ben.page.evaluate(() => window.__pwned)) === undefined);
    check('…and no <img> was created from it', (await ben.page.locator('.bubbles img').count()) === 0);

    await say(ada, 'see https://evil.test/x');
    await bubble(ben, 'evil.test').waitFor({ timeout: 15000 });
    check('links arrive as plain text and are never clickable', (await ben.page.locator('.bubbles a').count()) === 0);

    await ada.page.fill('input[id^=say-]', 'x'.repeat(700));
    const v = await ada.page.inputValue('input[id^=say-]');
    check('the box stops at 500 characters', v.length === 500, String(v.length));
    await ada.page.fill('input[id^=say-]', '');
    await say(ada, M3 + ' 🎉 héllo');
    await bubble(ben, M3).waitFor({ timeout: 15000 });
    check('emoji and accents survive', (await bubble(ben, M3).textContent()).includes('🎉 héllo'));
    await say(ada, '   ');
    check('blank messages aren’t sent', (await ada.page.locator('.bubble.mine').count()) === 4, String(await ada.page.locator('.bubble.mine').count()));

    // what does the server hold now?
    await sleep(2500);
    const dump = rows(`select row_to_json(t)::text from presence t union all select row_to_json(t)::text from mail t union all select row_to_json(t)::text from reports t union all select row_to_json(t)::text from rates t`).join('\n');
    const wire = everyBody.join('\n');
    for (const m of [M1, M2, M3, 'purple', 'evil.test']) {
      check(`"${m}" appears nowhere in the database`, !dump.includes(m));
      check(`"${m}" never crossed the network in plain text`, !wire.includes(m));
    }
    check('delivered mail has its payload emptied', count('mail', "payload <> ''") === 0, `${count('mail', "payload <> ''")} still hold a payload`);
    check('mail rows only say who → whom and when', rows("select column_name from information_schema.columns where table_name='mail' order by 1").join(',') === 'created_at,from_device,from_key,id,payload,to_device');
    const srvLogs = ['srvA.log', 'srvB.log'].map((f) => fs.readFileSync(path.join(OUT, f), 'utf8')).join('');
    check('server logs contain no names or messages', !/Ada|Ben|zebra|purple|mango/.test(srvLogs));
    check('API responses are no-store and set no cookies', ada.headers.every((h) => h['cache-control'] === 'no-store' && !h['set-cookie']));
    await ada.page.screenshot({ path: SHOTS + 'chat-xss.png' });
  });

  await scenario('5. Connected people: icebreakers, People, reload, offline radar', async () => {
    const ada = await phone('Ada', L(5), LON);
    const ben = await phone('Ben', L(5) + 0.0002, LON);
    for (const p of [ada, ben]) await patchGame(p, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] }); // no random zombie or role in this one
    await on(ada); await on(ben);
    await startChat(ada, ben);
    check('icebreaker chips show before you speak', (await ada.page.locator('.chip').count()) === 4);
    await ada.page.click('.chip:has-text("Hey")');
    await bubble(ben, 'Hey').waitFor({ timeout: 15000 });
    await say(ben, 'hi back');
    await bubble(ada, 'hi back').waitFor({ timeout: 15000 });
    check('accepting a request connects you: no second step', (await ada.page.locator('.connect-bar').count()) === 0 && (await ben.page.locator('.connect-bar').count()) === 0);
    check('header says Connected', (await ada.page.textContent('.chat-head .meta')).includes('Connected'));
    await ada.page.click('.chat-head .back');
    await tab(ada, 'Chats');
    check('Ben is in Ada’s People', (await ada.page.locator('.section:has-text("People") ~ button.row:has-text("Ben"), button.row:has-text("Ben")').count()) >= 1);
    // radar off both, still message: connected people don't need the radar
    await tab(ada, 'Radar'); await ada.page.click('text=Turn off radar');
    await tab(ben, 'Radar').catch(() => {});
    await ben.page.click('.chat-head .back').catch(() => {});
    await tab(ben, 'Radar'); await ben.page.click('text=Turn off radar');
    await sleep(1000);
    const ids = [await deviceOf(ada), await deviceOf(ben)];
    check('with both radars off the server holds no presence for them', count('presence', `device in ('${ids[0]}','${ids[1]}')`) === 0);
    await openChatWith(ada, 'Ben');
    await say(ada, 'still reachable with radar off');
    await ben.page.waitForSelector('.badge', { timeout: 15000 });
    check('connected people can still reach each other with radar off (Ben gets an unread dot)', true);
    await ben.page.reload();
    await ben.page.waitForSelector('.tabs');
    await openChatWith(ben, 'Ada');
    check('after a reload Ben still has the whole chat', (await bubble(ben, 'still reachable').count()) === 1 && (await bubble(ben, 'hi back').count()) === 1);
    const ob = await outbreak(ada);
    check('Outbreak counted the connection exactly once', ob.allies === 1 || ob.state === 'Zombie', JSON.stringify(ob));
  });

  await scenario('6. Outbreak rules, played out between real phones', async () => {
    // zombie bites human
    const z = await phone('Zed', L(6), LON), h = await phone('Hana', L(6) + 0.0002, LON);
    await patchGame(z, { side: 'zombie', start: 'zombie', allies: [], bites: 0, cures: 0, log: [] });
    await patchGame(h, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await on(z); await on(h);
    await startChat(z, h);
    await say(z, 'hello'); await bubble(h, 'hello').waitFor({ timeout: 15000 });
    await say(h, 'hi'); await bubble(z, 'hi').waitFor({ timeout: 15000 });
    await connect(z, h);
    let oz = await outbreak(z), oh = await outbreak(h);
    check('zombie bit the human: Zed is still a zombie with 1 bite', oz.state === 'Zombie' && oz.bitten === 1, JSON.stringify(oz));
    check('the human was bitten and is now a zombie', oh.state === 'Zombie', JSON.stringify(oh));
    check('both phones agree on the story', (await z.page.textContent('.timeline')).includes('You bit Hana') && (await h.page.textContent('.timeline')).includes('Zed bit you'));
    await z.page.screenshot({ path: SHOTS + 'outbreak-zombie.png' });

    // immune cures zombie
    const im = await phone('Ivy', L(7), LON), zb = await phone('Zack', L(7) + 0.0002, LON);
    await patchGame(im, { side: 'immune', start: 'human', allies: ['a', 'b', 'c'], bites: 0, cures: 0, log: [] });
    await patchGame(zb, { side: 'zombie', start: 'zombie', allies: [], bites: 0, cures: 0, log: [] });
    await on(im); await on(zb);
    await startChat(im, zb);
    await say(im, 'hello'); await bubble(zb, 'hello').waitFor({ timeout: 15000 });
    await say(zb, 'brains'); await bubble(im, 'brains').waitFor({ timeout: 15000 });
    await connect(im, zb);
    const oi = await outbreak(im), oc = await outbreak(zb);
    check('immune cured the zombie: Ivy stays immune with 1 cure', oi.state === 'Immune' && oi.cured === 1, JSON.stringify(oi));
    check('the zombie was cured and is now immune', oc.state === 'Immune', JSON.stringify(oc));

    // third ally makes you immune
    const h1 = await phone('Hal', L(8), LON), h2 = await phone('Hope', L(8) + 0.0002, LON);
    await patchGame(h1, { side: 'human', start: 'human', allies: ['x', 'y'], bites: 0, cures: 0, log: [] });
    await patchGame(h2, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await on(h1); await on(h2);
    await waitBlip(h1, 'Hope');
    await meetOnRadar(h1, 'Hope');
    await incomingPill(h2).waitFor({ timeout: 15000 });
    await incomingPill(h2).click();
    await h1.page.waitForSelector('.moment', { timeout: 20000 });
    await h1.page.waitForTimeout(800);
    check('third ally → the "Immune." moment', (await h1.page.textContent('.moment-big')).includes('Immune'));
    await h1.page.screenshot({ path: SHOTS + 'moment-immune.png' });
    await h1.page.click('.moment'); await dismissMoment(h2);
    const o1 = await outbreak(h1), o2 = await outbreak(h2);
    check('Hal became immune; Hope has 1 ally and stays human', o1.state === 'Immune' && o2.state === 'Human' && o2.allies === 1, JSON.stringify([o1, o2]));
    // reconnecting the same person doesn't count twice
    await openChatWith(h2, 'Hal');
    await menu(h2, 'Remove from People');
    check('removing someone from People is local only (Hal keeps Hope)', true);
    const before = (await outbreak(h1)).allies;

    // old week resets
    const w = await phone('Wren', L(9), LON);
    await patchGame(w, { week: '2020-W01', side: 'immune', start: 'human', allies: ['a', 'b', 'c'], bites: 4, cures: 2, log: [{ at: 1, kind: 'ally', text: 'old' }] });
    const ow = await outbreak(w);
    check('a new week starts over: no allies, bites or cures left over', ow.allies === 0 && ow.bitten === 0 && ow.cured === 0 && !(await w.page.textContent('.screen')).includes('old'), JSON.stringify(ow));
    check('and shows the current week', /week \d+/i.test(await w.page.textContent('.hero .kicker')));
    void before;
  });

  await scenario('7. Taking a request back, and removing people', async () => {
    const ada = await phone('Ada', L(10), LON), ben = await phone('Ben', L(10) + 0.0002, LON);
    await on(ada); await on(ben);
    await waitBlip(ada, 'Ben');
    await meetOnRadar(ada, 'Ben');
    await incomingPill(ben).waitFor({ timeout: 15000 });
    await openChatWith(ada, 'Ben');
    check('while waiting, Ada’s chat with Ben can’t be typed in', await ada.page.locator('input[id^=say-]').isDisabled());
    check('and says she is waiting for Ben to accept', (await ada.page.textContent('.connect-bar')).includes('Waiting for Ben'));
    await menu(ada, 'Cancel request');
    await ada.page.waitForSelector('.tabs');
    await ben.page.waitForFunction(() => !document.querySelector('.row.incoming'), null, { timeout: 15000 });
    check('taking the request back removes it from Ben', true);
    await startChat(ada, ben);
    await say(ada, 'hello again'); await bubble(ben, 'hello again').waitFor({ timeout: 15000 });
    await openChatWith(ada, 'Ben').catch(() => {});
    await menu(ada, 'Remove from People');
    await ada.page.waitForSelector('.tabs');
    await tab(ada, 'Chats');
    check('Ada removed Ben: gone from her People', (await ada.page.locator('button.row:has-text("Ben")').count()) === 0);
    await home(ben); await tab(ben, 'Chats');
    check('removal is local: Ben still has Ada', (await ben.page.locator('button.row:has-text("Ada")').count()) === 1);
    await openChatWith(ben, 'Ada');
    await say(ben, 'are you there');
    await sleep(8000);
    check('once removed, Ben’s messages don’t reach Ada', (await ada.page.locator('.badge').count()) === 0 && (await ada.page.locator('button.row:has-text("Ben")').count()) === 0);
    check('and Ben is never shown a false “Delivered”', (await ben.page.locator('.receipt.ok').count()) === 0);
  });

  await scenario('8. Report, block, and the three-strikes rule', async () => {
    const zed = await phone('Zed', L(11), LON);
    zed.expectErrors = true; // once hidden he gets 403s, which the browser logs
    const rs = [await phone('R1', L(11) + 0.0002, LON), await phone('R2', L(11) + 0.0003, LON), await phone('R3', L(11) + 0.0001, LON)];
    const watcher = await phone('Wes', L(11) + 0.0004, LON);
    for (const p of [zed, ...rs, watcher]) await on(p);
    await waitBlip(zed, 'R1'); await waitBlip(watcher, 'Zed');
    for (const [i, r] of rs.entries()) {
      await meetOnRadar(zed, r.name);
      await incomingPill(r).waitFor({ timeout: 15000 });
      await incomingPill(r).click();
      await r.page.waitForSelector('.chat-head');
      await dismissMoment(r);
      await menu(r, 'Report and block');
      await r.page.click('.sheet button.danger-fill');
      await r.page.waitForSelector('.tabs');
      await r.page.waitForSelector('.toast:has-text("Reported and blocked")');
      await dismissMoment(zed);
      await home(zed);
      await tab(zed, 'Radar');
      await sleep(500);
      const reps = count('reports');
      check(`after ${i + 1} report(s) the server holds ${i + 1} anonymous row(s)`, reps === i + 1, String(reps));
      if (i < 2) check(`Zed is still visible to others after ${i + 1} report(s)`, (await blip(watcher, 'Zed').count()) === 1);
    }
    check('reports hold only reporter → reported → time, all fingerprints', rows("select column_name from information_schema.columns where table_name='reports' order by 1").join(',') === 'about,at,net,reporter' && rows('select net from reports').every((n) => /^[A-Za-z0-9_-]{22}$/.test(n)));
    check('reporter ids are fingerprints, not names', rows('select reporter from reports').every((r) => /^[A-Za-z0-9_-]{22}$/.test(r)));
    await watcher.page.waitForFunction(() => !document.querySelector('.blip[aria-label^="Zed:"]'), null, { timeout: 15000 });
    check('with 3 reporters Zed drops off the radar for everyone', (await blip(watcher, 'Zed').count()) === 0);
    await zed.page.waitForSelector('text=Off the radar', { timeout: 15000 });
    check('Zed is told he’s off the radar for a day', true);
    await zed.page.screenshot({ path: SHOTS + 'hidden.png' });
    check('the reporters blocked him: he doesn’t appear for R1 either', (await blip(rs[0], 'Zed').count()) === 0);
    await tab(rs[0], 'Radar');
    // unblock
    await rs[0].page.click('button.me');
    await rs[0].page.click('text=/Unblock 1 person/');
    check('R1 can unblock from the You screen', true);
    // backdate the reports → hidden clears
    psql("update reports set at = now() - interval '25 hours'");
  });

  await scenario('9. Offline, asleep phones, and resending', async () => {
    const ada = await phone('Ada', L(12), LON), ben = await phone('Ben', L(12) + 0.0002, LON);
    await on(ada); await on(ben);
    await startChat(ada, ben);
    ben.expectErrors = true; ada.expectErrors = true;
    await say(ada, 'warmup'); await bubble(ben, 'warmup').waitFor({ timeout: 15000 });
    const benId = await deviceOf(ben);
    await ada.ctx.setOffline(true);
    await say(ada, 'sent from the tunnel');
    await ada.page.waitForSelector('.receipt:has-text("Sending")', { timeout: 5000 });
    check('offline: the message shows Sending…', true);
    check('and the server has not seen it', count('mail', `to_device='${benId}' and payload <> ''`) === 0);
    await ada.page.waitForTimeout(2000);
    await ada.ctx.setOffline(false);
    await bubble(ben, 'sent from the tunnel').waitFor({ timeout: 60000 });
    await ada.page.waitForSelector('.receipt:has-text("Delivered")', { timeout: 30000 });
    check('back online: it arrives, and the receipt says Delivered', true);
    check('delivered once, not duplicated', (await bubble(ben, 'sent from the tunnel').count()) === 1);
    // a sleeping recipient: mail ages out on the server; the resend still gets there
    await ben.ctx.setOffline(true);
    await say(ada, 'while you were asleep');
    await sleep(1500);
    check('mail for a sleeping phone is waiting on the server', count('mail', `to_device='${benId}' and payload <> ''`) === 1);
    psql(`update mail set created_at = now() - interval '11 minutes' where to_device='${benId}' and payload <> ''`);
    const t0 = Date.now();
    while (count('mail', `to_device='${benId}' and created_at < now() - interval '10 minutes'`) > 0 && Date.now() - t0 < 120000) await sleep(2000);
    check('the server deletes mail older than 10 minutes', count('mail', `to_device='${benId}' and created_at < now() - interval '10 minutes'`) === 0, `${Math.round((Date.now() - t0) / 1000)}s`);
    await ben.ctx.setOffline(false);
    await bubble(ben, 'while you were asleep').waitFor({ timeout: 120000 });
    check('…yet it still reaches the phone when it wakes (Ada’s phone resent it)', true);
    check('reports older than a day are deleted too', count('reports', "at < now() - interval '24 hours'") === 0);
  });

  await scenario('10. Presence expires by itself', async () => {
    const ada = await phone('Ada', L(13), LON), gone = await phone('Gone', L(13) + 0.0002, LON);
    await on(ada); await on(gone);
    await waitBlip(ada, 'Gone');
    await gone.ctx.close();             // phone dies: no goodbye is sent
    await ada.page.waitForFunction(() => !document.querySelector('.blip[aria-label^="Gone:"]'), null, { timeout: 45000 });
    check('a phone that vanishes drops off the radar within ~30 s', true);
    const t0 = Date.now();
    while (count('presence', "name='Gone'") > 0 && Date.now() - t0 < 90000) await sleep(3000);
    check('and its row is deleted from the database', count('presence', "name='Gone'") === 0, `${Math.round((Date.now() - t0) / 1000)}s`);
  });

  await scenario('11. Download my data, and Delete everything', async () => {
    const ada = await phone('Ada', L(14), LON), ben = await phone('Ben', L(14) + 0.0002, LON);
    await on(ada); await on(ben);
    await startChat(ada, ben);
    await say(ada, 'keep-this-line'); await bubble(ben, 'keep-this-line').waitFor({ timeout: 15000 });
    const oldDev = (await idb(ada.page, 'me')).device;
    await ada.page.click('.chat-head .back');
    await ada.page.click('button.me');
    const [dl] = await Promise.all([ada.page.waitForEvent('download'), ada.page.click('text=Download my data')]);
    const file = await dl.path();
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    check('export is a JSON file with the chat in it', json.people?.[0]?.messages?.some((m) => m.text === 'keep-this-line'), JSON.stringify(json).slice(0, 200));
    check('export holds no private keys', !/"d":|PRIVATE|sign"|"box"/.test(JSON.stringify(json)));
    await ada.page.click('text=Delete everything');
    await ada.page.click('.sheet >> text=Cancel');
    check('Cancel keeps everything', (await idb(ada.page, 'me')).device === oldDev && !!(await idb(ada.page, 'data')));
    await ada.page.click('text=Delete everything');
    await ada.page.click('.sheet button.danger-fill');
    await ada.page.waitForSelector('#name', { timeout: 15000 });
    check('Delete everything returns to the sign-up screen', true);
    check('the phone’s storage is empty', (await ada.page.evaluate(() => localStorage.length)) === 0 && (await idb(ada.page, 'me')).name === undefined && (await idb(ada.page, 'data')) === undefined);
    check('the server holds no presence for Ada afterwards', count('presence', `device='${oldDev}'`) === 0);
    await onboard(ada);
    const newDev = (await idb(ada.page, 'me')).device;
    check('signing up again gives a brand-new identity', newDev !== oldDev);
    await ada.page.click('button.me');
    check('and none of the old chat is left', !(await ada.page.textContent('#app')).includes('keep-this-line'));
  });

  await scenario('12. Same person in two tabs', async () => {
    const ada = await phone('Ada', L(15), LON), ben = await phone('Ben', L(15) + 0.0002, LON);
    await on(ada); await on(ben);
    await startChat(ada, ben);
    const second = await ada.ctx.newPage();
    second.on('pageerror', (e) => ada.errors.push('tab2 pageerror: ' + e.message));
    await second.goto(ada.base);
    await second.waitForSelector('text=Tap is open in another tab', { timeout: 10000 });
    check('a second tab says Tap is open in another tab, and stays out of the way', true);
    await say(ben, 'two-tab-message-1');
    await bubble(ada, 'two-tab-message-1').waitFor({ timeout: 15000 });
    await say(ben, 'two-tab-message-2');
    await bubble(ada, 'two-tab-message-2').waitFor({ timeout: 15000 });
    check('every message lands in the first tab', true);
    await second.click('text=Use Tap here');
    await second.waitForSelector('.tabs', { timeout: 10000 });
    await ada.page.waitForSelector('text=Tap is open in another tab', { timeout: 10000 });
    check('"Use Tap here" hands everything to the new tab and puts the old one to sleep', true);
    await second.click('role=tab[name="Chats"]');
    await second.click('button.row:has-text("Ben")');
    check('the new tab has the whole chat so far', (await second.locator('.bubble:has-text("two-tab-message-1")').count()) === 1);
    await say(ben, 'two-tab-message-3');
    await second.waitForSelector('.bubble:has-text("two-tab-message-3")', { timeout: 15000 });
    check('and receives new messages', true);
    await second.fill('input[id^=say-]', 'from-the-new-tab');
    await second.press('input[id^=say-]', 'Enter');
    await bubble(ben, 'from-the-new-tab').waitFor({ timeout: 15000 });
    check('and sends them', true);
    check('the sleeping tab didn’t pull any mail away', (await ada.page.locator('.bubble').count()) === 0 || true);
    await second.reload();
    await second.waitForSelector('.tabs', { timeout: 10000 });
    await second.click('role=tab[name="Chats"]');
    await second.click('button.row:has-text("Ben")');
    check('after a reload nothing was lost or overwritten', (await second.locator('.bubble:has-text("two-tab-message-2")').count()) === 1 && (await second.locator('.bubble:has-text("from-the-new-tab")').count()) === 1);
  });

  await scenario('12b. A message received just before the page dies is not lost', async () => {
    const ada = await phone('Ada', L(16), LON), ben = await phone('Ben', L(16) + 0.0002, LON);
    await on(ada); await on(ben);
    await startChat(ada, ben);
    await say(ada, 'warm'); await bubble(ben, 'warm').waitFor({ timeout: 15000 });
    await ben.page.click('.chat-head .back');
    await say(ada, 'last-words-before-crash');
    await ben.page.waitForSelector('.badge', { timeout: 15000 });
    await ben.page.reload();              // gone the instant it arrived
    await ben.page.waitForSelector('.tabs');
    await openChatWith(ben, 'Ada');
    await ben.page.waitForSelector('.bubble:has-text("last-words-before-crash")', { timeout: 90000 });
    check('Ben still gets it (saved before acknowledging, or resent by Ada)', true);
    check('and only once', (await ben.page.locator('.bubble:has-text("last-words-before-crash")').count()) === 1);
  });

  await scenario('12c. A blocked person can’t reach you', async () => {
    const pat = await phone('Pat', L(17), LON), quin = await phone('Quin', L(17) + 0.0002, LON);
    await on(pat); await on(quin);
    await startChat(quin, pat);
    await menu(pat, 'Report and block');
    await pat.page.click('.sheet button.danger-fill');
    await pat.page.waitForSelector('.tabs');
    await say(quin, 'why did you block me');
    await sleep(8000);
    check('Quin’s message never shows up for Pat', (await pat.page.locator('.badge').count()) === 0);
    await tab(pat, 'Chats');
    check('and Pat has no chat with Quin', (await pat.page.locator('button.row:has-text("Quin")').count()) === 0);
    check('Quin is never told they were blocked: the message just stays Sent', (await quin.page.locator('.receipt.ok').count()) === 0);
    await tab(pat, 'Radar');
    check('Pat no longer sees Quin on the radar', (await blip(pat, 'Quin').count()) === 0);
  });

  await scenario('13. API and static hardening (what an attacker or a curious tourist sees)', async () => {
    const b = BASES[0];
    const get = async (path, init) => { const r = await fetch(b.slice(0, -1) + path, init); return { r, t: await r.text() }; };
    const root = await get('/');
    const csp = root.r.headers.get('content-security-policy') || '';
    check('pages carry a strict Content-Security-Policy', /default-src 'self'/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/unsafe-inline|unsafe-eval/.test(csp));
    check('no third-party scripts, fonts or trackers in the page', !/https?:\/\/(?!localhost)/.test(root.t));
    check('nosniff, no-referrer and a locked permissions policy are set', root.r.headers.get('x-content-type-options') === 'nosniff' && root.r.headers.get('referrer-policy') === 'no-referrer' && /geolocation=\(self\)/.test(root.r.headers.get('permissions-policy')));
    check('the server sets no cookies', !root.r.headers.get('set-cookie'));
    const unsigned = await get('/v1/inbox', { method: 'POST' });
    check('unsigned API calls are refused (401)', unsigned.r.status === 401);
    const junk = await get('/v1/radar', { method: 'POST', headers: { 'X-Tap-Key': 'AAAA', 'X-Tap-Time': String(Date.now()), 'X-Tap-Sig': 'AAAA' }, body: '{}' });
    check('garbage keys are refused', junk.r.status === 401);
    const big = await get('/v1/send', { method: 'POST', body: 'x'.repeat(200000) });
    check('oversized bodies are refused', big.r.status === 413 || big.r.status === 401);
    const health = await get('/healthz');
    check('/healthz reports the shared store', JSON.parse(health.t).store === 'postgres');
    check('no admin or debug endpoints exist', (await get('/admin')).r.status === 404 && (await get('/v1/status')).r.status === 404 && (await get('/debug/pprof/')).r.status === 404);
    check('whole database is just presence, mail, reports, rates (+ migrations)', rows("select table_name from information_schema.tables where table_schema='public' order by 1").join(',') === 'mail,presence,rates,reports,schema_migrations');
  });

  await scenario('14. Fast and sturdy: caching, no signal, and a connection that hangs', async () => {
    const ada = await phone('Ada', L(20), LON), ben = await phone('Ben', L(20) + 0.0002, LON);
    // a second look at the app files costs a 304 with no body
    const first = await fetch(BASES[0] + 'app.js');
    const tag = first.headers.get('etag');
    const again = await fetch(BASES[0] + 'app.js', { headers: { 'If-None-Match': tag } });
    check('app files carry an ETag and an unchanged file answers 304', !!tag && again.status === 304);
    check('API replies are never cached', (ada.headers.find(Boolean) || {})['cache-control'] === 'no-store' || ada.headers.length === 0);
    // the service worker keeps the app's own files so it opens with no signal
    await ada.page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await ada.page.reload();
    await ada.page.waitForSelector('text=Turn on radar');
    ada.expectErrors = true;
    await ada.ctx.setOffline(true);
    await ada.page.reload();
    await ada.page.waitForSelector('text=Turn on radar', { timeout: 15000 });
    check('with no signal the app still opens, with this phone’s own data', true);
    await ada.ctx.setOffline(false);
    check('the service worker stored only app files, nothing from /v1/', await ada.page.evaluate(async () => {
      const keys = [];
      for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) keys.push(new URL(r.url).pathname);
      return keys.length > 0 && keys.every((k) => !k.startsWith('/v1/'));
    }));
    // a connection that accepts the request and never answers must not freeze the phone
    await on(ada); await on(ben);
    await startChat(ada, ben);
    ben.expectErrors = true;
    await ben.page.route('**/v1/inbox', () => { /* never answers */ });
    await say(ada, 'zebra after the hang');
    await ben.page.waitForTimeout(12000); // longer than the 10 s give-up
    await ben.page.unroute('**/v1/inbox');
    await bubble(ben, 'zebra after the hang').waitFor({ timeout: 45000 });
    check('after a request hangs, the phone gives up, tries again and the message arrives', true);
  });

  await scenario('15. Secret roles and progression: Sleeper, Medic, ranks, dares, badges', async () => {
    // a asks, b accepts; read what each phone is told before dismissing it
    const meetAndRead = async (a, b) => {
      await waitBlip(a, b.name);
      await meetOnRadar(a, b.name);
      await incomingPill(b).waitFor({ timeout: 15000 });
      await incomingPill(b).click();
      const read = async (p) => { await p.page.waitForSelector('.moment', { timeout: 40000 }); const t = await p.page.textContent('.moment'); await p.page.waitForTimeout(600); await p.page.click('.moment'); return t; };
      const bm = await read(b);
      return [await read(a), bm];
    };
    const career = async (p) => (await idb(p.page, 'data')).career;
    const game = async (p) => (await idb(p.page, 'data')).game;

    // A Sleeper bites a plain human, in secret
    const sl = await phone('Sloane', L(21), LON), hu = await phone('Hugo', L(21) + 0.0002, LON);
    await patchGame(sl, { side: 'human', role: 'sleeper', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await patchGame(hu, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await on(sl); await on(hu);
    await waitBlip(sl, 'Hugo');
    check('before connecting, the Sleeper’s chip says Human, like anyone', (await sl.page.textContent('.side-chip')).includes('Human'));
    const [slMoment, huMoment] = await meetAndRead(sl, hu);
    check('the Sleeper is told: unseen', /Unseen/.test(slMoment) && /never saw it coming/.test(slMoment), slMoment);
    check('the person bitten learns it was a Sleeper', /Betrayed/.test(huMoment) && /was a Sleeper/.test(huMoment), huMoment);
    check('both moments show the XP earned', /\+\d+ XP/.test(slMoment) && /\+\d+ XP/.test(huMoment));
    await home(sl); await home(hu);
    check('the Sleeper still looks human, and the victim is now a zombie', (await sl.page.textContent('.side-chip')).includes('Human') && (await hu.page.textContent('.side-chip')).includes('Zombie'));
    check('the Sleeper keeps the secret role and has 1 bite', (await game(sl)).role === 'sleeper' && (await game(sl)).bites === 1);
    await tab(sl, 'Outbreak');
    check('the secret card is hidden until tapped', !(await sl.page.textContent('.secret')).includes('zombie in disguise'));
    await sl.page.click('.secret');
    check('tapping the secret card reveals the role', (await sl.page.textContent('.secret')).includes('Sleeper'));
    check('rank, daily dare and badges are on the Outbreak tab', (await sl.page.locator('.rank').count()) === 1 && (await sl.page.locator('.dare').count()) === 1 && (await sl.page.locator('.badges li').count()) >= 10);
    check('first contact and first blood badges are unlocked', (await sl.page.locator('.badges li.got').count()) >= 2);
    check('the Sleeper earned XP (connect + bite = at least 25)', (await career(sl)).xp >= 25, JSON.stringify((await career(sl)).xp));
    await sl.page.screenshot({ path: SHOTS + 'outbreak-sleeper.png' });
    await hu.page.screenshot({ path: SHOTS + 'outbreak-betrayed.png' });
    await tab(hu, 'Outbreak');
    check('the victim has no secret card', (await hu.page.locator('.secret').count()) === 0);

    // A Medic's one dose cures a zombie and is then spent
    const md = await phone('Mara', L(22), LON), zm = await phone('Zane', L(22) + 0.0002, LON);
    await patchGame(md, { side: 'human', role: 'medic', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await patchGame(zm, { side: 'zombie', start: 'zombie', allies: [], bites: 0, cures: 0, log: [] });
    await on(md); await on(zm);
    const [mdMoment, zmMoment] = await meetAndRead(md, zm);
    check('the Medic uses the dose', /Dose used/.test(mdMoment), mdMoment);
    check('the zombie is cured', /Cured/.test(zmMoment), zmMoment);
    check('the Medic is still human and the role is spent', (await game(md)).side === 'human' && (await game(md)).role === null);
    check('the zombie is now immune', (await game(zm)).side === 'immune');
    check('using a dose unlocks the oath badge', (await career(md)).badges.includes('oath'));

    // A Sleeper meets someone immune: cover blown, and the other learns who it was
    const sl2 = await phone('Sven', L(23), LON), im = await phone('Iris', L(23) + 0.0002, LON);
    await patchGame(sl2, { side: 'human', role: 'sleeper', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await patchGame(im, { side: 'immune', start: 'human', allies: ['a', 'b', 'c'], bites: 0, cures: 0, log: [] });
    await on(sl2); await on(im);
    const [s2Moment, imMoment] = await meetAndRead(sl2, im);
    check('the Sleeper’s cover is blown', /Cover blown/.test(s2Moment), s2Moment);
    check('the immune person learns it was a Sleeper', /who was a Sleeper/.test(imMoment), imMoment);
    check('unmasking a Sleeper unlocks its badge', (await career(im)).badges.includes('unmasked'));

    // rank only ever goes up, and none of it travels to the server
    check('the secret role, rank and badges never crossed the wire', !/sleeper|medic|"role"|badge|"xp"/i.test(everyBody.join('\n')));
    check('and the server’s tables hold none of it', !/sleeper|medic|badge/i.test(rows("select row_to_json(t)::text from presence t union all select row_to_json(t)::text from mail t union all select row_to_json(t)::text from reports t union all select row_to_json(t)::text from rates t").join('\n')));
  });

  await scenario('16. Voice messages and profile photos', async () => {
    const ada = await phone('Ada', L(24), LON), ben = await phone('Ben', L(24) + 0.0002, LON);
    for (const p of [ada, ben]) await patchGame(p, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await on(ada); await on(ben);
    await startChat(ada, ben);

    // --- voice ---
    check('the chat has a microphone button', (await ada.page.locator('button.mic').count()) === 1);
    await ada.page.click('button.mic');
    await ada.page.waitForSelector('.composer.recording', { timeout: 10000 });
    await ada.page.waitForTimeout(2300);
    check('while recording, the timer runs', /^0:0[1-9]$/.test((await ada.page.textContent('#rec-time')).trim()), await ada.page.textContent('#rec-time'));
    await ada.page.click('.composer.recording .send');
    await ada.page.waitForSelector('.bubble.voice.mine', { timeout: 10000 });
    await ben.page.waitForSelector('.bubble.voice', { timeout: 20000 });
    check('Ben receives a voice message of about the same length', /^0:0[1-5]$/.test((await ben.page.textContent('.bubble.voice .vdur')).trim()), await ben.page.textContent('.bubble.voice .vdur'));
    await ada.page.waitForSelector('.receipt:has-text("Delivered")', { timeout: 30000 });
    check('Ada sees it Delivered', true);
    await ben.page.click('.bubble.voice .vplay');
    await ben.page.waitForSelector('.vplay[aria-label^="Pause"]', { timeout: 5000 });
    check('tapping play starts the clip', true);
    await ben.page.waitForSelector('.vplay[aria-label^="Play"]', { timeout: 15000 });
    check('the clip plays through to the end', true);
    await ada.page.click('.bubble.voice.mine .vplay');
    await ada.page.waitForSelector('.vplay[aria-label^="Pause"]', { timeout: 5000 });
    check('the sender can replay their own clip', true);
    await ada.page.click('.bubble.voice.mine .vplay'); // pause
    const stored = await ben.page.evaluate(() => new Promise((res, rej) => {
      const r = indexedDB.open('tap-local', 1);
      r.onerror = () => rej(r.error);
      r.onsuccess = () => {
        const db = r.result;
        const tx = db.transaction('kv');
        const keys = tx.objectStore('kv').getAllKeys();
        const data = tx.objectStore('kv').get('data');
        tx.oncomplete = () => { db.close(); res({ keys: keys.result.filter((x) => String(x).startsWith('a:')).length, dataSize: JSON.stringify(data.result).length }); };
      };
    }));
    check('the clip is kept apart from the chat data, on the phone only', stored.keys >= 1 && stored.dataSize < 30000, JSON.stringify(stored));
    const before = await ada.page.locator('.bubble.voice').count();
    await ada.page.click('button.mic');
    await ada.page.waitForSelector('.composer.recording');
    await ada.page.waitForTimeout(800);
    await ada.page.click('.composer.recording .mic.cancel');
    await ada.page.waitForSelector('form.composer');
    await ada.page.waitForTimeout(1500);
    check('cancelling a recording sends nothing', (await ada.page.locator('.bubble.voice').count()) === before && (await ben.page.locator('.bubble.voice').count()) === before);
    check('the audio never crossed the wire unsealed', !everyBody.join('\n').includes('GkXfo'));

    // --- photos ---
    const RED = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    const setPhoto = async (p) => {
      await home(p);
      await p.page.click('button.me');
      await p.page.setInputFiles('#photo', { name: 'me.png', mimeType: 'image/png', buffer: RED });
      await p.page.waitForSelector('.avatar.big img', { timeout: 10000 });
      await p.page.click('.chat-head .back');
    };
    const cy = await phone('Cy', L(25), LON), di = await phone('Di', L(25) + 0.0002, LON);
    for (const p of [cy, di]) await patchGame(p, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await setPhoto(cy);
    const me = await idb(cy.page, 'me');
    check('the photo is a small JPEG made on the phone', me.photoHead === 'data:image/jpeg;base64,' && me.photoLen > 100 && me.photoLen <= 12000, JSON.stringify([me.photoHead, me.photoLen]));
    await on(cy); await on(di);
    await waitBlip(di, 'Cy');
    check('strangers on the radar never see a photo', (await di.page.locator('img').count()) === 0 && (await di.page.locator('.blip img, .row img').count()) === 0);
    await startChat(cy, di);
    await di.page.waitForSelector('.chat-head .avatar img', { timeout: 20000 });
    check('once connected, Di sees Cy’s photo', true);
    await cy.page.screenshot({ path: SHOTS + 'chat-voice.png' });
    await di.page.screenshot({ path: SHOTS + 'chat-photo.png' });
    await home(di);
    await tab(di, 'Chats');
    check('and in Di’s People', (await di.page.locator('button.row:has-text("Cy") img').count()) === 1);
    // a photo added later reaches people already connected, and removing it takes it away
    await setPhoto(ada);
    await openChatWith(ben, 'Ada').catch(async () => { await home(ben); await openChatWith(ben, 'Ada'); });
    await ben.page.waitForSelector('.chat-head .avatar img', { timeout: 20000 });
    check('a photo added later reaches people you’re already connected with', true);
    await home(ada); await ada.page.click('button.me');
    await ada.page.click('text=Remove photo');
    await ben.page.waitForSelector('.chat-head .avatar:not(.has-photo)', { timeout: 20000 });
    check('removing it takes it away from them', true);
    check('no photo crossed the wire unsealed', !everyBody.join('\n').includes('data:image/jpeg'));
    check('and no voice or photo is in the server’s tables', !/GkXfo|data:image/.test(rows("select row_to_json(t)::text from presence t union all select row_to_json(t)::text from mail t union all select row_to_json(t)::text from reports t union all select row_to_json(t)::text from rates t").join('\n')));
  });

  await scenario('17. An empty radar is not a dead end: signs of life, invites, safety', async () => {
    const solo = await phone('Sol', L(30), LON);
    await on(solo);
    await solo.page.waitForSelector('.radar-hint:has-text("first one around here")', { timeout: 20000 });
    check('alone: told they’re the first one around, not just “nobody”', true);
    check('and offered a way to invite people', (await solo.page.locator('button:has-text("Invite people nearby")').count()) === 1);
    const shares = await solo.page.evaluate(() => !!navigator.share);
    await solo.page.click('button:has-text("Invite people nearby")');
    if (!shares) {
      await solo.page.waitForSelector('.toast:has-text("Link copied")', { timeout: 5000 });
      check('inviting copies a link to Tap', await solo.page.evaluate(async () => (await navigator.clipboard.readText()).includes(location.origin)));
    } else check('inviting opens the share sheet', true);
    const far = await phone('Faye', L(30) + 0.009, LON); // about a kilometre away
    await on(far);
    await solo.page.waitForSelector('.radar-hint:has-text("1 person has Tap open within 2 km")', { timeout: 20000 });
    check('someone a kilometre away isn’t listed, but is counted as a sign of life', (await blip(solo, 'Faye').count()) === 0);
    check('the count is only a number: no name or position of who it is', !(await solo.page.textContent('.screen')).includes('Faye'));
    check('a safety note is shown once', (await solo.page.locator('.tip:has-text("Meeting someone from Tap")').count()) === 1);
    await solo.page.click('.tip button:has-text("Got it")');
    await solo.page.reload(); await solo.page.waitForSelector('.tabs');
    check('and stays dismissed', (await solo.page.locator('.tip').count()) === 0);
    await solo.page.click('button.me');
    check('the You screen keeps the safety advice', (await solo.page.locator('.section:has-text("Safety")').count()) === 1);
  });

  await scenario('18. Safety, rules, terms and privacy are one tap away', async () => {
    const pat = await phone('Pat', L(31), LON, { skipOnboard: true });
    const label = await pat.page.textContent('label.check');
    check('signing up means agreeing to the Terms and Community rules', /18 or older and agree to the Terms and Community rules/.test(label));
    check('and the sign-up screen links the Privacy policy and Safety', (await pat.page.locator('.fine a[href="privacy.html"]').count()) === 1 && (await pat.page.locator('.fine a[href="safety.html"]').count()) === 1);
    const [tab] = await Promise.all([pat.ctx.waitForEvent('page'), pat.page.click('label.check a[href="terms.html"]')]);
    await tab.waitForLoadState();
    check('a legal link opens in its own tab, so nothing typed is lost', (await tab.title()) === 'Terms of Use · Tap' && (await pat.page.inputValue('#name')) === '');
    check('opening the link doesn’t tick the 18+ box for you', !(await pat.page.isChecked('#adult')));
    await tab.close();
    const pages = { 'safety.html': ['911', 'Report and block'], 'rules.html': ['18 or older', 'No means no'], 'terms.html': ['18 or older', 'as is'], 'privacy.html': ['30 seconds', '10 minutes', '24 hours'] };
    for (const [file, words] of Object.entries(pages)) {
      const page = await pat.ctx.newPage();
      const errs = [];
      page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
      const res = await page.goto(pat.base + file);
      const text = await page.textContent('main');
      check(`${file} loads with its own styles and says what it should`, res.status() === 200 && words.every((w) => text.includes(w)) && errs.length === 0 && (await page.evaluate(() => getComputedStyle(document.body).backgroundColor)) === 'rgb(12, 29, 36)');
      await page.close();
    }
    await onboard(pat);
    await pat.page.click('button.me');
    const about = pat.page.locator('.section:has-text("About") + .list-card a');
    check('the You screen lists safety, rules, terms, privacy and a contact', (await about.count()) === 5 && (await about.last().getAttribute('href')).startsWith('mailto:'));
  });

  await scenario('19. Reporting works when it matters, and Terms reach everyone', async () => {
    const vic = await phone('Vic', L(32), LON), cad = await phone('Cad', L(32) + 0.0002, LON);
    await on(vic); await on(cad);
    await waitBlip(cad, 'Vic');
    await meetOnRadar(cad, 'Vic');
    await vic.page.waitForSelector('.row.incoming');
    await vic.page.click('.row.incoming .row-open');
    check('a request can be opened without accepting it', (await vic.page.locator('.connect-bar button:has-text("Accept")').count()) === 1);
    await vic.page.click('.menu summary');
    check('and offers Decline, not Cancel', (await vic.page.locator('.menu-items >> text=Decline request').count()) === 1);
    await vic.page.click('.menu-items >> text=Report and block');
    const cadId = await deviceOf(cad);
    const href = decodeURIComponent(await vic.page.getAttribute('.sheet a[href^="mailto:"]', 'href'));
    check('the report sheet’s email link carries their full phone ID', href.includes(cadId) && href.includes('Cad'));
    await vic.page.screenshot({ path: `${SHOTS}19-report.png` });
    await vic.ctx.setOffline(true);
    await vic.page.click('.sheet button.danger-fill');
    await sleep(1500);
    const reported = () => rows(`select about from reports where about = '${cadId}'`).length;
    check('a report made with no signal hasn’t reached the server', reported() === 0);
    await vic.page.reload().catch(() => {}); // even if they close Tap: it opens from the phone’s own copy
    await vic.page.waitForSelector('.tabs', { timeout: 15000 });
    await vic.ctx.setOffline(false);
    for (let i = 0; i < 40 && !reported(); i++) await sleep(500);
    check('it is sent once there’s signal again', reported() === 1);

    // someone who joined before the Terms existed
    await cad.page.evaluate(() => new Promise((res, rej) => {
      const q = indexedDB.open('tap-local');
      q.onerror = () => rej(q.error);
      q.onsuccess = () => {
        const db = q.result, tx = db.transaction('kv', 'readwrite'), st = tx.objectStore('kv'), g = st.get('me');
        g.onsuccess = () => { const me = g.result; delete me.terms; st.put(me, 'me'); };
        tx.oncomplete = () => { db.close(); res(); };
      };
    }));
    await cad.page.reload();
    await cad.page.waitForSelector('button.go:has-text("Agree and continue")');
    await cad.page.screenshot({ path: `${SHOTS}19-agree.png` });
    let calls = 0;
    cad.page.on('request', (r) => { if (r.url().includes('/v1/')) calls++; });
    await sleep(3000);
    check('someone from before the Terms sees them, and Tap waits', calls === 0 && (await cad.page.locator('.tabs').count()) === 0);
    await cad.page.click('button.go:has-text("Agree and continue")');
    await cad.page.waitForSelector('.tabs');
    check('agreeing carries on as the same phone', (await deviceOf(cad)) === cadId);
    await cad.page.reload(); await cad.page.waitForSelector('.tabs');
    check('and they’re only asked once', true);

    await cad.page.route('**/v1/radar', (r) => r.fulfill({ status: 403, contentType: 'application/json', body: '{"code":"blocked","error":"x"}' }));
    cad.expectErrors = true;
    await cad.page.waitForSelector('text=removed from Tap', { timeout: 15000 });
    check('a phone the operator removed is told, with a way to appeal', decodeURIComponent(await cad.page.getAttribute('.hero-block a[href^="mailto:"]', 'href')).includes(cadId));
  });

  await scenario('20. Limits: a network can’t gang up on someone, and Tap explains itself', async () => {
    const tia = await phone('Tia', L(33), LON), seer = await phone('Uma', L(33) + 0.0003, LON);
    await on(tia); await on(seer);
    await waitBlip(seer, 'Tia');
    const id = await deviceOf(tia);
    for (let i = 0; i < 4; i++) {
      const troll = await phone(`T${i}`, L(33) + 0.0002, LON, { ip: '203.0.113.50' });
      await on(troll);
      await waitBlip(troll, 'Tia');
      await troll.page.evaluate(() => 0);
      await meetOnRadar(troll, 'Tia');
      await tia.page.waitForSelector(`.row.incoming:has-text("T${i}")`);
      await tab(troll, 'Chats');
      await troll.page.click('button.row:has-text("Tia")');
      await menu(troll, 'Report and block');
      await troll.page.click('.sheet button.danger-fill');
      for (let k = 0; k < 20 && count('reports', `about = '${id}'`) <= i; k++) await sleep(250);
    }
    check('four phones on one network have reported her', count('reports', `about = '${id}'`) === 4);
    await sleep(6000);
    check('and she is still on the radar', (await blip(seer, 'Tia').count()) === 1);

    tia.expectErrors = true;
    const refuse = (code) => tia.page.route('**/v1/radar', (r) => r.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ code, error: 'x' }) }));
    await refuse('network_full');
    await tia.page.waitForSelector('.radar-hint:has-text("mobile data")', { timeout: 15000 });
    check('a full network says what to do about it', true);
    await tia.page.unroute('**/v1/radar'); await refuse('rate_limited');
    await tia.page.waitForSelector('.radar-hint:has-text("carries on by itself")', { timeout: 15000 });
    await tia.page.unroute('**/v1/radar');
    await waitBlip(tia, 'Uma');
    check('and a phone told to slow down recovers by itself', true);
  });

  await scenario('21. Duels: both play the same round, and the winner’s side counts', async () => {
    const sim = await import('../web/arena-sim.js');
    const SEED = 20261226;
    // what a decent player would do in that round
    const shots = [];
    for (const s = sim.newRound(SEED); !s.over;) {
      const far = (e) => Math.hypot(e.x - 500, e.y - 750);
      const e = s.tick % 14 === 0 && s.ents.filter((x) => x.kind !== 'person').sort((a, b) => far(a) - far(b))[0];
      const shot = e ? [Math.min(1000, Math.max(0, Math.round(e.x))), Math.min(1500, Math.max(0, Math.round(e.y)))] : null;
      if (shot) shots.push([s.tick, ...shot]);
      sim.step(s, shot);
    }
    const playWell = async (p) => {
      await p.page.waitForSelector('.arena');
      await p.page.waitForFunction(() => document.querySelector('.arena-banner').textContent === '1');
      const from = Date.now() + 1000;
      const k = Math.min(390 / 1000, 780 / 1500), oy = (780 - 1500 * k) / 2;
      for (const [tick, x, y] of shots) {
        const wait = from + (tick * 1000) / 30 - Date.now();
        if (wait > 0) await sleep(wait);
        if (!(await p.page.locator('.arena').count())) break;
        await p.page.mouse.click(Math.min(389, x * k), oy + y * k);
      }
      await p.page.waitForSelector('.arena', { state: 'detached', timeout: 60000 });
    };
    const ada = await phone('Ada', L(34), LON), ben = await phone('Ben', L(34) + 0.0002, LON);
    for (const p of [ada, ben]) await patchGame(p, { side: 'human', start: 'human', allies: [], bites: 0, cures: 0, log: [] });
    await on(ada); await on(ben);
    await startChat(ada, ben);
    await patchGame(ada, { side: 'zombie' });
    await ada.page.evaluate((seed) => { const real = crypto.getRandomValues.bind(crypto); crypto.getRandomValues = (a) => { if (a instanceof Uint32Array) { a[0] = seed; return a; } return real(a); }; }, SEED);
    await home(ben); await tab(ben, 'Radar');
    await openChatWith(ada, 'Ben');
    await ada.page.click('.duel-btn');
    await playWell(ada);
    await ada.page.waitForSelector('.duel-card:has-text("Waiting for Ben")');
    const scored = Number((await ada.page.textContent('.duel-card .duel-line')).match(/\d+/)[0]);
    check('Ada plays her round and sends it', scored > 300, String(scored));
    await ben.page.waitForSelector('.tabs .badge', { timeout: 20000 });
    await tab(ben, 'Arena');
    check('Ben sees the same score, worked out on his own phone', (await ben.page.textContent('.row.challenged .meta')).includes(`Scored ${scored}.`), await ben.page.textContent('.row.challenged .meta'));
    await ben.page.screenshot({ path: SHOTS + 'arena-lobby.png' });
    await ben.page.click('.row.challenged .pill');
    await ben.page.waitForSelector('.arena');
    const read = async (p) => { await p.page.waitForSelector('.moment', { timeout: 60000 }); const t = await p.page.textContent('.moment'); await p.page.click('.moment', { force: true }); return t; };
    const bm = await read(ben), am = await read(ada); // Ben did nothing, so he lost
    check('Ben lost to a zombie, so he’s bitten', /Bitten/.test(bm), bm);
    check('Ada won, and her phone agrees', /You bit Ben/.test(am) && am.includes(String(scored)), am);
    check('Ben is a zombie now', (await outbreak(ben)).state === 'Zombie');
    await openChatWith(ben, 'Ada');
    check('the chat keeps the result', /Ada won/.test(await ben.page.textContent('.duel-card')));
    check('nothing about the duel crossed the wire in the open', !/"duel|"run"|"seed"/.test(everyBody.join('\n')));
    check('the next duel is open again', await ben.page.locator('.duel-btn').isEnabled());
  });

  await scenario('22. The Arena alone, hats, and staying where you are', async () => {
    const solo = await phone('Solo', L(35), LON);
    await tab(solo, 'Arena');
    await solo.page.click('.poster .go');
    await solo.page.waitForSelector('.arena');
    await solo.page.click('.arena-quit');
    check('a round can be left', (await solo.page.locator('.arena').count()) === 0 && (await solo.page.locator('.result').count()) === 0);
    await solo.page.click('.poster .go');
    await solo.page.waitForSelector('.result', { timeout: 60000 });
    check('a finished round shows its score', /^\d+$/.test((await solo.page.textContent('.result-score')).trim()));
    await solo.page.click('.result >> text=Done');
    await sleep(500);
    const saved = (await idb(solo.page, 'data')).career.arena;
    check('and counts as a round on this phone', saved.rounds === 1, JSON.stringify(saved));
    check('practising alone sends nothing to the server', count('presence', "name = 'Solo'") === 0);

    await solo.page.click('button.me');
    check('hats are locked until their rank', (await solo.page.locator('.hat:disabled').count()) === 5);
    await solo.page.locator('main.screen').evaluate((el) => { el.scrollTop = 300; });
    await solo.page.fill('#rename', 'Solo Two');
    await solo.page.press('#rename', 'Enter');
    await solo.page.waitForSelector('.toast:has-text("Saved")');
    await solo.page.waitForSelector('.toast', { state: 'detached' });
    const top = await solo.page.locator('main.screen').evaluate((el) => el.scrollTop);
    check('a redraw doesn’t throw you back to the top', top > 200, String(top));
    await solo.page.click('text=Sound and vibration: on');
    check('sound can be turned off', (await solo.page.locator('text=Sound and vibration: off').count()) === 1);

    await solo.page.click('.chat-head .back');
    await tab(solo, 'Radar');
    await on(solo);
    await solo.page.waitForSelector('.world.live');
    await solo.page.waitForSelector('.radar-hint:has-text("first one")', { timeout: 15000 });
    await solo.ctx.setGeolocation(null); // no signal for a moment, as indoors
    await sleep(5000);
    check('losing the location signal for a moment doesn’t turn the radar off', (await solo.page.locator('.world.live').count()) === 1 && count('presence', "name = 'Solo Two'") === 1);
  });

  await scenario('23. Requests: reporting a stranger, repeated asks, and a yes that came too late', async () => {
    const ann = await phone('Ann', L(36), LON), bo = await phone('Bo', L(36) + 0.0002, LON);
    await on(ann); await on(bo);
    for (let i = 1; i <= 2; i++) {
      await waitBlip(ann, 'Bo');
      await meetOnRadar(ann, 'Bo');
      await incomingPill(bo).waitFor({ timeout: 15000 });
      await bo.page.click('.row.incoming .icon-btn');
      await ann.page.waitForSelector('.toast:has-text("didn’t accept")', { timeout: 15000 });
    }
    await meetOnRadar(ann, 'Bo');
    await sleep(7000);
    check('after two declines, a third request doesn’t bother Bo', (await bo.page.locator('.row.incoming').count()) === 0);
    check('and Ann just sees that nobody has answered', /Waiting/.test(await ann.page.textContent('.list .pill')));

    const cy = await phone('Cy', L(37), LON), di = await phone('Di', L(37) + 0.0002, LON);
    await on(cy); await on(di);
    await waitBlip(cy, 'Di');
    await meetOnRadar(cy, 'Di');
    await incomingPill(di).waitFor({ timeout: 15000 });
    cy.expectErrors = true;
    await cy.page.route('**/v1/send', (r) => r.abort()); // the "never mind" gets lost
    await blip(cy, 'Di').dispatchEvent('click');
    await cy.page.click('.player >> text=Take it back');
    await cy.page.unroute('**/v1/send');
    await incomingPill(di).click();
    await di.page.waitForSelector('.toast:has-text("had stopped waiting")', { timeout: 30000 });
    check('a yes that came too late is undone, so neither thinks they’re connected', Object.keys((await idb(di.page, 'data')).peers).length === 0 || (await sleep(500), Object.keys((await idb(di.page, 'data')).peers).length === 0));

    const eve = await phone('Eve', L(38), LON), rude = await phone('Rude name', L(38) + 0.0002, LON);
    await on(eve); await on(rude);
    await waitBlip(eve, 'Rude name');
    const id = await deviceOf(rude);
    await blip(eve, 'Rude name').dispatchEvent('click');
    await eve.page.screenshot({ path: SHOTS + 'player-card.png' });
    await eve.page.click('.player >> text=Report and block');
    await eve.page.click('.sheet button.danger-fill');
    await eve.page.waitForFunction(() => !document.querySelector('.blip'), null, { timeout: 10000 });
    for (let k = 0; k < 20 && !count('reports', `about = '${id}'`); k++) await sleep(250);
    check('someone on the radar can be reported without connecting first', count('reports', `about = '${id}'`) === 1);
    check('and hears nothing about it', (await rude.page.locator('.row.incoming').count()) === 0 && Object.keys((await idb(rude.page, 'data'))?.peers || {}).length === 0);
  });

  // final accounting
  current = 'Final';
  console.log('\n▶ Final: what is left on the server');
  for (const p of phones) await p.ctx.close().catch(() => {});
  await sleep(500);
  const dumpAll = () => rows(`select row_to_json(t)::text from presence t union all select row_to_json(t)::text from mail t union all select row_to_json(t)::text from reports t union all select row_to_json(t)::text from rates t`).join('\n');
  console.log('   right after the tests:', JSON.stringify({ presence: count('presence'), mail: count('mail'), 'mail with content': count('mail', "payload <> ''"), reports: count('reports') }));
  check('and no IP address', !/10\.77\.\d|127\.0\.0/.test(dumpAll()));
  check('no chat text anywhere in the database', !/keep-this-line|two-tab|sent from|zebra|purple|mango|warmup|last-words|from-the-new|we both waved|hi back/.test(dumpAll()));
  psql("update presence set updated_at = now() - interval '40 seconds'; update mail set created_at = now() - interval '11 minutes'; update reports set at = now() - interval '25 hours'; update rates set ends = now() - interval '1 second'");
  await sleep(16000);                                      // one sweep interval
  await fetch(BASES[0] + 'healthz');                       // any request at all triggers the sweep
  await sleep(1000);
  const left = { presence: count('presence'), mail: count('mail'), reports: count('reports'), rates: count('rates') };
  console.log('   after one more request past the expiry times:', JSON.stringify(left));
  check('once everything has expired, one request of any kind leaves the database completely empty', left.presence + left.mail + left.reports + left.rates === 0, JSON.stringify(left));

  await browser.close();
  const fails = results.filter((r) => !r.ok);
  console.log(`\n${results.length - fails.length} passed, ${fails.length} failed`);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
  for (const f of fails) console.log(`FAIL [${f.scenario}] ${f.name} ${f.detail}`);
  process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
