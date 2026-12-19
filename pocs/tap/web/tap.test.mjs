// node --test web/tap.test.mjs: the phone-side pieces that the server can't check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { geohash } from './geo.js';
import { newIdentity, deviceId, seal, open, signRequest, verifyText, b64 } from './crypto.js';
import { isoWeek, outcome, meet, freshGame, thisWeek, startingSide } from './game.js';

test('geohash matches the reference', () => {
  assert.equal(geohash(42.6, -5.6, 5), 'ezs42');
  assert.equal(geohash(57.64911, 10.40744, 11), 'u4pruydqqvj');
  assert.equal(geohash(38.6247, -90.1848).length, 8);
});

test('a device id is the hash of the signing key', async () => {
  const a = await newIdentity();
  assert.equal(a.device, await deviceId(a.signPub));
  assert.match(a.device, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(b64.decode(a.signPub).length, 65);
  assert.ok(await verifyText(a.signPub, a.boxPub, a.bind), 'box key is bound to the signing key');
});

test('requests are signed over method, path, time and body', async () => {
  const a = await newIdentity();
  const h = await signRequest(a, 'POST', '/v1/send', '{"to":"x"}', 1700000000000);
  assert.equal(h['X-Tap-Key'], a.signPub);
  assert.equal(h['X-Tap-Time'], '1700000000000');
  assert.equal(b64.decode(h['X-Tap-Sig']).length, 64);
  const sum = b64.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('{"to":"x"}'))));
  assert.ok(await verifyText(a.signPub, `POST\n/v1/send\n1700000000000\n${sum}`, h['X-Tap-Sig']));
});

test('only the recipient can open a sealed message, and only from its sender', async () => {
  const [ada, ben, eve] = await Promise.all([newIdentity(), newIdentity(), newIdentity()]);
  const sealed = await seal(ada, ben.device, ben.boxPub, { t: 'msg', text: 'hi Ben' });
  assert.ok(!sealed.includes('hi Ben'));
  const got = await open(ben, ada.device, ada.signPub, sealed);
  assert.deepEqual(got, { msg: { t: 'msg', text: 'hi Ben' }, box: ada.boxPub });
  assert.equal(await open(eve, ada.device, ada.signPub, sealed), null, 'someone else');
  assert.equal(await open(ben, eve.device, eve.signPub, sealed), null, 'a lie about the sender');
  // Eve can't pass off her box key as Ada's.
  const forged = JSON.parse(await seal(eve, ben.device, ben.boxPub, { t: 'msg', text: 'I am Ada' }));
  forged.bind = JSON.parse(sealed).bind;
  assert.equal(await open(ben, ada.device, ada.signPub, JSON.stringify(forged)), null, 'a stolen bind');
  const env = JSON.parse(sealed);
  env.ct = env.ct.slice(0, -2) + (env.ct.endsWith('A') ? 'BB' : 'AA');
  assert.equal(await open(ben, ada.device, ada.signPub, JSON.stringify(env)), null, 'tampered');
});

test('weeks are ISO weeks', () => {
  assert.equal(isoWeek(new Date(2026, 11, 12)), '2026-W50');
  assert.equal(isoWeek(new Date(2027, 0, 1)), '2026-W53');
  assert.equal(isoWeek(new Date(2025, 11, 29)), '2026-W01');
});

test('patient zero is about one phone in ten, and fixed for the week', async () => {
  let zombies = 0;
  for (let i = 0; i < 2000; i++) if ((await startingSide('2026-W50', `phone-${i}`)) === 'zombie') zombies++;
  assert.ok(zombies > 140 && zombies < 260, `${zombies} zombies in 2000`);
  assert.equal(await startingSide('2026-W50', 'x'), await startingSide('2026-W50', 'x'));
  const g = await thisWeek(null, 'x', new Date(2026, 11, 12));
  assert.equal(g.week, '2026-W50');
  assert.equal(await thisWeek(g, 'x', new Date(2026, 11, 13)), g, 'same week, same game');
  assert.equal((await thisWeek(g, 'x', new Date(2026, 11, 14))).week, '2026-W51');
});

test('both phones agree on every pairing', () => {
  const expect = {
    'human/zombie': ['zombie', 'zombie'], 'zombie/immune': ['immune', 'immune'],
    'human/human': ['human', 'human'], 'human/immune': ['human', 'immune'],
    'zombie/zombie': ['zombie', 'zombie'], 'immune/immune': ['immune', 'immune'],
  };
  for (const [pair, [a2, b2]] of Object.entries(expect)) {
    const [a, b] = pair.split('/');
    assert.equal(outcome(a, b).side, a2, pair);
    assert.equal(outcome(b, a).side, b2, pair + ' (other phone)');
  }
});

test('three allies make a human immune; immune cures zombies', () => {
  let g = freshGame('2026-W50', 'human');
  for (const [i, name] of ['Ada', 'Ben', 'Ada', 'Cy'].entries()) {
    g = meet(g, g.side, { device: name, name, side: i === 3 ? 'immune' : 'human' }).game;
  }
  assert.equal(g.side, 'immune');
  assert.deepEqual(g.allies, ['Ada', 'Ben', 'Cy'], 'the same person counts once');
  const r = meet(g, 'immune', { device: 'Zed', name: 'Zed', side: 'zombie' });
  assert.equal(r.game.cures, 1);
  assert.equal(r.text, 'You cured Zed.');
  const z = meet(freshGame('2026-W50', 'human'), 'human', { device: 'Zed', name: 'Zed', side: 'zombie' });
  assert.equal(z.game.side, 'zombie');
  assert.equal(z.kind, 'bitten');
});

// ---- Outbreak: properties that must hold for any play ----

const SIDES_ALL = ['human', 'zombie', 'immune'];

test('rules are the same on both phones: a bite is never one-sided, a cure never one-sided', () => {
  for (const a of SIDES_ALL) for (const b of SIDES_ALL) {
    const x = outcome(a, b), y = outcome(b, a);
    if (x.kind === 'bitten') assert.equal(y.kind, 'bite', `${a}/${b}`);
    if (x.kind === 'bite') assert.equal(y.kind, 'bitten', `${a}/${b}`);
    if (x.kind === 'cured') assert.equal(y.kind, 'cure', `${a}/${b}`);
    if (x.kind === 'cure') assert.equal(y.kind, 'cured', `${a}/${b}`);
  }
});

test('nobody ever loses immunity, and only a bite makes a zombie', () => {
  for (const b of SIDES_ALL) {
    assert.equal(outcome('immune', b).side, 'immune');
    if (outcome('human', b).side === 'zombie') assert.equal(b, 'zombie');
  }
});

test('a random week of connections keeps the game consistent', () => {
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let run = 0; run < 200; run++) {
    let g = freshGame('2026-W50', SIDES_ALL[Math.floor(rnd() * 3)]);
    for (let i = 0; i < 60; i++) {
      const them = { device: `d${Math.floor(rnd() * 12)}`, name: 'X', side: SIDES_ALL[Math.floor(rnd() * 3)] };
      const before = g;
      g = meet(g, g.side, them).game;
      assert.ok(SIDES_ALL.includes(g.side));
      assert.ok(g.allies.length === new Set(g.allies).size, 'an ally counts once');
      assert.ok(g.log.length <= 50);
      if (before.side === 'immune') assert.equal(g.side, 'immune');
      assert.ok(g.bites >= before.bites && g.cures >= before.cures, 'counts never go down');
    }
  }
});
