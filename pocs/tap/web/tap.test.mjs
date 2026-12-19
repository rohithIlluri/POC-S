// node --test web/tap.test.mjs: the phone-side pieces that the server can't check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { geohash } from './geo.js';
import { newIdentity, deviceId, seal, open, signRequest, verifyText, b64 } from './crypto.js';
import { isoWeek, outcome, meet, freshGame, thisWeek, startingSide, startingRole } from './game.js';
import { checkVoice, isPhoto, pickMime, formatDuration, VOICE_MAX_BYTES, VOICE_MAX_SECONDS, PHOTO_MAX_CHARS } from './media.js';
import { freshCareer, rankOf, record, todaysDare, dareInfo, dayKey, streakNow, DARES, BADGES, RANKS } from './career.js';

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

// ---- secret roles: Sleeper and Medic ----

const STATES = [
  { side: 'human', role: null }, { side: 'human', role: 'sleeper' }, { side: 'human', role: 'medic' },
  { side: 'zombie', role: null }, { side: 'immune', role: null },
];
const name = (x) => `${x.side}${x.role ? '/' + x.role : ''}`;

test('both phones agree on every one of the 25 pairings, roles included', () => {
  const partner = { bitten: 'bite', bite: 'bitten', cured: 'cure', cure: 'cured', ally: 'ally', horde: 'horde' };
  for (const a of STATES) for (const b of STATES) {
    const x = outcome(a, b), y = outcome(b, a);
    assert.equal(y.kind, partner[x.kind], `${name(a)} meets ${name(b)}: ${x.kind} vs ${y.kind}`);
    if (x.kind === 'bitten') assert.equal(x.side, 'zombie');
    if (x.kind === 'cured') assert.equal(x.side, 'immune');
    // what I learn about them is exactly what they are
    if (['bitten', 'cure', 'horde'].includes(x.kind)) assert.equal(!!x.exposed, b.role === 'sleeper', `${name(a)}/${name(b)} exposure`);
  }
});

test('a Sleeper looks human, bites in secret and stays hidden', () => {
  const sleeper = { side: 'human', role: 'sleeper' };
  const bite = outcome(sleeper, { side: 'human', role: null });
  assert.deepEqual([bite.kind, bite.side, bite.role], ['bite', 'human', 'sleeper']);
  const victim = outcome({ side: 'human', role: null }, sleeper);
  assert.deepEqual([victim.kind, victim.side, victim.exposed], ['bitten', 'zombie', true], 'only the person bitten finds out');
  const g = meet(freshGame('2026-W50', 'human', 'sleeper'), sleeper, { device: 'x', name: 'Xan', side: 'human' });
  assert.equal(g.game.role, 'sleeper', 'still a Sleeper afterwards');
  assert.equal(g.game.side, 'human', 'and still shown as human');
  assert.equal(g.game.bites, 1);
  assert.match(g.text, /never saw it coming/);
});

test('a cured Sleeper is exposed and immune; fellow Sleepers and zombies recognise each other', () => {
  const sleeper = { side: 'human', role: 'sleeper' };
  const cured = outcome(sleeper, { side: 'immune', role: null });
  assert.deepEqual([cured.kind, cured.side, cured.role, cured.exposed], ['cured', 'immune', null, true]);
  assert.equal(outcome(sleeper, { side: 'human', role: 'medic' }).kind, 'cured');
  assert.equal(outcome(sleeper, sleeper).kind, 'horde');
  assert.equal(outcome({ side: 'zombie', role: null }, sleeper).exposed, true);
});

test('a Medic has one dose: the first zombie or Sleeper is cured, the Medic is safe, the dose is spent', () => {
  const medic = { side: 'human', role: 'medic' };
  assert.equal(outcome(medic, { side: 'human', role: null }).role, 'medic', 'meeting humans keeps the dose');
  for (const them of [{ side: 'zombie', role: null }, { side: 'human', role: 'sleeper' }]) {
    const o = outcome(medic, them);
    assert.deepEqual([o.kind, o.side, o.role, o.spent], ['cure', 'human', null, true]);
    assert.equal(outcome(them, medic).kind, 'cured');
  }
  let g = freshGame('2026-W50', 'human', 'medic');
  g = meet(g, medic, { device: 'z', name: 'Zed', side: 'zombie' }).game;
  assert.equal(g.side, 'human');
  assert.equal(g.role, null);
  assert.equal(g.cures, 1);
  g = meet(g, { side: 'human', role: null }, { device: 'z2', name: 'Zia', side: 'zombie' }).game;
  assert.equal(g.side, 'zombie', 'the dose is gone: the next zombie bites');
});

test('roles are handed out by hash: fixed for the week, about 7% each, never to patient zero', async () => {
  const counts = { sleeper: 0, medic: 0, none: 0 };
  for (let i = 0; i < 3000; i++) counts[(await startingRole('2026-W50', `phone-${i}`, 'human')) || 'none']++;
  assert.ok(counts.sleeper > 150 && counts.sleeper < 280, JSON.stringify(counts));
  assert.ok(counts.medic > 150 && counts.medic < 280, JSON.stringify(counts));
  assert.equal(await startingRole('2026-W50', 'x', 'human'), await startingRole('2026-W50', 'x', 'human'));
  assert.equal(await startingRole('2026-W50', 'x', 'zombie'), null);
  const g = await thisWeek(null, 'phone-3', new Date(2026, 11, 12));
  assert.ok('role' in g && g.exposed === 0);
});

test('old phones that send only a side still play', () => {
  assert.equal(outcome('human', 'zombie').kind, 'bitten');
  assert.equal(meet(freshGame('w', 'human'), 'human', { device: 'a', name: 'A', side: 'human', role: 'nonsense' }).kind, 'ally');
});

test('random weeks with roles keep every invariant', () => {
  let seed = 99;
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const pick = () => STATES[Math.floor(rnd() * STATES.length)];
  for (let run = 0; run < 300; run++) {
    const st = pick();
    let g = { ...freshGame('w', st.side, st.role) };
    for (let i = 0; i < 40; i++) {
      const them = { ...pick(), device: `d${Math.floor(rnd() * 10)}`, name: 'X' };
      const before = g;
      g = meet(g, { side: g.side, role: g.role }, them).game;
      assert.ok(['human', 'zombie', 'immune'].includes(g.side));
      assert.ok(g.role === null || (g.side === 'human' && ['sleeper', 'medic'].includes(g.role)), `role only on humans: ${g.side}/${g.role}`);
      if (before.side === 'immune') assert.equal(g.side, 'immune');
      if (before.role !== 'sleeper' && g.role === 'sleeper') assert.fail('nobody becomes a Sleeper mid-week');
    }
  }
});

// ---- progression: ranks, streaks, dares, badges ----

const NOON = (d) => new Date(2026, 11, d, 12);

test('ranks climb with XP and report how far to the next', () => {
  assert.equal(rankOf(0).name, 'Rookie');
  assert.equal(rankOf(59).name, 'Rookie');
  assert.equal(rankOf(60).name, 'Drifter');
  assert.equal(rankOf(30).pct, 50);
  assert.equal(rankOf(30).toNext, 30);
  assert.equal(rankOf(99999).name, 'Legend');
  assert.equal(rankOf(99999).next, null);
  assert.deepEqual(RANKS.map((r) => r[0]), [...RANKS.map((r) => r[0])].sort((a, b) => a - b));
});

test('each day gets one dare that can always be done, and it is stable', async () => {
  for (const side of ['human', 'zombie', 'immune']) {
    for (let i = 0; i < 40; i++) {
      const c = await todaysDare(freshCareer(), side, `phone-${i}`, NOON(14));
      const d = DARES.find((x) => x.id === c.dare.id);
      assert.ok(!d.sides || d.sides.includes(side), `${side} was given "${d.text}"`);
      assert.equal(await todaysDare(c, side, `phone-${i}`, NOON(14)), c, 'same day, same dare');
    }
  }
  const ids = new Set();
  for (let day = 1; day <= 28; day++) ids.add((await todaysDare(freshCareer(), 'human', 'phone-1', NOON(day))).dare.id);
  assert.ok(ids.size >= 3, 'the dare changes from day to day');
});

test('finishing the dare earns XP and a streak; a missed day breaks it', async () => {
  const meetEv = { type: 'meet', kind: 'ally' };
  let c = await todaysDare(freshCareer(), 'human', 'p', NOON(14));
  c.dare = { day: dayKey(NOON(14)), id: 'connect1', have: 0, done: false };
  let r = record(c, meetEv, NOON(14));
  assert.ok(r.dareDone);
  assert.equal(r.career.streak, 1);
  assert.equal(r.career.xp, 10 + 10 + 40, 'connect + ally + dare');
  assert.equal(record(r.career, meetEv, NOON(14)).dareDone, false, 'the dare pays once a day');
  // next day: streak grows
  c = { ...r.career, dare: { day: dayKey(NOON(15)), id: 'connect1', have: 0, done: false } };
  r = record(c, meetEv, NOON(15));
  assert.equal(r.career.streak, 2);
  assert.equal(streakNow(r.career, NOON(15)), 2);
  assert.equal(streakNow(r.career, NOON(16)), 2, 'still alive until the end of tomorrow');
  assert.equal(streakNow(r.career, NOON(17)), 0, 'a missed day ends it');
  // skip a day: back to 1, but the best is remembered
  c = { ...r.career, dare: { day: dayKey(NOON(18)), id: 'connect1', have: 0, done: false } };
  r = record(c, meetEv, NOON(18));
  assert.equal(r.career.streak, 1);
  assert.equal(r.career.best, 2);
});

test('multi-step dares count up, and yesterday’s dare cannot be finished today', () => {
  let c = { ...freshCareer(), dare: { day: dayKey(NOON(14)), id: 'hi3', have: 0, done: false } };
  c = record(record(c, { type: 'hi' }, NOON(14)).career, { type: 'hi' }, NOON(14)).career;
  assert.equal(c.dare.have, 2);
  assert.equal(c.dare.done, false);
  const done = record(c, { type: 'hi' }, NOON(14));
  assert.ok(done.dareDone);
  const stale = record({ ...freshCareer(), dare: { day: dayKey(NOON(13)), id: 'hi3', have: 2, done: false } }, { type: 'hi' }, NOON(14));
  assert.equal(stale.dareDone, false);
});

test('bites, cures, unmasking and surviving earn XP and unlock badges once', () => {
  let c = freshCareer();
  let r = record(c, { type: 'meet', kind: 'bite', myRole: 'sleeper' });
  assert.deepEqual(r.unlocked.map((b) => b.id).sort(), ['bite', 'first']);
  assert.equal(r.career.totals.sleeperBites, 1);
  r = record(r.career, { type: 'meet', kind: 'bitten', exposed: true });
  assert.ok(r.unlocked.some((b) => b.id === 'unmasked'));
  assert.ok(r.gains.some((g) => g.why === 'Sleeper unmasked' && g.xp === 20));
  assert.equal(record(r.career, { type: 'meet', kind: 'bitten', exposed: true }).unlocked.length, 0, 'a badge is only unlocked once');
  r = record(r.career, { type: 'meet', kind: 'cure', spent: true });
  assert.ok(['cure', 'oath'].every((id) => r.career.badges.includes(id)));
  r = record(r.career, { type: 'week', side: 'immune', played: true });
  assert.ok(r.career.badges.includes('survivor'));
  assert.equal(record(freshCareer(), { type: 'week', side: 'zombie', played: true }).career.totals.weeksSurvived, 0);
  assert.equal(record(freshCareer(), { type: 'week', side: 'human', played: false }).career.totals.weeksSurvived, 0, 'sitting out a week is not surviving it');
});

test('a rank-up is reported, and every badge can be earned', () => {
  const r = record({ ...freshCareer(), xp: 55 }, { type: 'meet', kind: 'ally' });
  assert.equal(r.rankUp, 'Drifter');
  assert.equal(record(freshCareer(), { type: 'meet', kind: 'ally' }).rankUp, null);
  const c = { ...freshCareer(), best: 7, totals: { connects: 25, bites: 10, cures: 10, sleeperBites: 3, exposed: 1, immune: 1, weeksSurvived: 1, doses: 1 } };
  assert.equal(BADGES.filter((b) => !b.test(c)).length, 0);
  assert.equal(new Set(BADGES.map((b) => b.id)).size, BADGES.length, 'unique ids');
});

// ---- voice clips and photos from other phones are untrusted ----

test('only well-formed voice clips are accepted', () => {
  const ok = { t: 'voice', dur: 4.26, mime: 'audio/webm;codecs=opus', audio: 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2Vi' };
  assert.deepEqual(checkVoice(ok), { dur: 4.3, mime: 'audio/webm;codecs=opus', audio: ok.audio });
  // clips are encoded the way crypto.js encodes everything: URL-safe base64
  const real = b64.encode(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0xfb, 0xff, 0xfe, 0x3e, 0x3f]));
  assert.match(real, /[-_]/, 'the sample really uses the URL-safe characters');
  assert.ok(checkVoice({ ...ok, audio: real }), 'a clip from a real phone is accepted');
  for (const bad of [
    null, {}, { ...ok, audio: '' }, { ...ok, audio: 'not base64!!' }, { ...ok, audio: 'ab+/cd==' }, { ...ok, audio: 5 },
    { ...ok, mime: 'text/html' }, { ...ok, mime: 'audio/x-wav' }, { ...ok, mime: undefined },
    { ...ok, dur: 0 }, { ...ok, dur: -3 }, { ...ok, dur: NaN }, { ...ok, dur: 'a lot' }, { ...ok, dur: VOICE_MAX_SECONDS + 10 },
    { ...ok, audio: 'A'.repeat(Math.ceil(VOICE_MAX_BYTES * 1.5 * 4 / 3) + 4) },
  ]) assert.equal(checkVoice(bad), null, JSON.stringify(bad).slice(0, 80));
});

test('only small JPEG data URLs are accepted as photos', () => {
  const jpeg = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBD';
  assert.ok(isPhoto(jpeg));
  for (const bad of ['', null, 7, 'http://evil.test/x.jpg', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,iVBORw0KGgo=',
    'data:image/jpeg;base64,<script>', 'javascript:alert(1)', jpeg + '"onerror="x', 'data:image/jpeg;base64,' + 'A'.repeat(PHOTO_MAX_CHARS)]) {
    assert.equal(isPhoto(bad), false, String(bad).slice(0, 60));
  }
});

test('the recorder picks the first format the phone can make', () => {
  assert.equal(pickMime((m) => m === 'audio/webm'), 'audio/webm');
  assert.equal(pickMime((m) => m === 'audio/mp4'), 'audio/mp4', 'iPhones record mp4');
  assert.equal(pickMime(() => true), 'audio/webm;codecs=opus');
  assert.equal(pickMime(() => false), '');
});

test('durations read like a clock', () => {
  assert.deepEqual([0, 4, 59.6, 61, 600].map(formatDuration), ['0:00', '0:04', '1:00', '1:01', '10:00']);
});
