// The Arena's rules, and nothing else: no drawing, no clock, no randomness
// beyond the seed. The same seed and the same taps always give the same score,
// on any phone, so in a duel each phone replays the other's round instead of
// taking its word for the score.
//
// Only + - * / and Math.sqrt touch positions: those are exact on every
// browser. Math.sin and friends are not, so they are not used here.
//
// You stand at the middle of the field with a lamp. Zombies walk in from the
// edges: tap one to shoot it. People run in too: let them reach you. Tap a
// flare to clear everything near you.
export const FIELD = { w: 1000, h: 1500, cx: 500, cy: 750 };
export const TICKS_PER_SECOND = 30;
export const ROUND_TICKS = 45 * TICKS_PER_SECOND;
export const LIVES = 3;
export const COOLDOWN = 4; // ticks between shots
export const MAX_SHOTS = Math.ceil(ROUND_TICKS / COOLDOWN);
export const FLARE_RADIUS = 420;
const REACH = 78; // this close to you and it has arrived

export const KINDS = {
  walker: { speed: 4.2, hp: 1, r: 66, points: 10 },
  runner: { speed: 8, hp: 1, r: 62, points: 15 },
  brute: { speed: 2.7, hp: 3, r: 88, points: 40 },
  person: { speed: 5.2, hp: 1, r: 54, points: 30 },
  flare: { speed: 0, hp: 1, r: 70, points: 0, lasts: 3 * TICKS_PER_SECOND },
};

export const multiplier = (combo) => Math.min(5, 1 + Math.floor(combo / 6));

// mulberry32: a small generator made only of 32-bit integer steps.
function next(s) {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function newRound(seed) {
  return {
    seed: seed >>> 0, rng: seed | 0, tick: 0, nextSpawn: 20, nextFlare: 11 * TICKS_PER_SECOND, lastShot: -COOLDOWN, ids: 0,
    ents: [], score: 0, combo: 0, best: 0, lives: LIVES, kills: 0, saved: 0, over: false, events: [],
  };
}

function edgePoint(s) {
  const around = next(s) * 2 * (FIELD.w + FIELD.h);
  if (around < FIELD.w) return [around, 0];
  if (around < FIELD.w + FIELD.h) return [FIELD.w, around - FIELD.w];
  if (around < 2 * FIELD.w + FIELD.h) return [around - FIELD.w - FIELD.h, FIELD.h];
  return [0, around - 2 * FIELD.w - FIELD.h];
}

function spawn(s, kind, x, y) {
  const dx = FIELD.cx - x, dy = FIELD.cy - y;
  const d = Math.sqrt(dx * dx + dy * dy) || 1;
  const k = KINDS[kind];
  s.ents.push({ id: ++s.ids, kind, x, y, vx: (dx / d) * k.speed, vy: (dy / d) * k.speed, hp: k.hp, born: s.tick });
}

function shoot(s, x, y) {
  if (s.tick - s.lastShot < COOLDOWN) return;
  s.lastShot = s.tick;
  let hit = null, near = Infinity;
  for (const e of s.ents) {
    const d = (e.x - x) * (e.x - x) + (e.y - y) * (e.y - y);
    if (d <= KINDS[e.kind].r * KINDS[e.kind].r && d < near) { near = d; hit = e; }
  }
  if (!hit) { s.combo = 0; s.events.push({ t: 'miss', x, y }); return; }
  if (hit.kind === 'person') {
    remove(s, hit);
    s.combo = 0;
    s.score = Math.max(0, s.score - 20);
    s.events.push({ t: 'oops', x: hit.x, y: hit.y });
  } else if (hit.kind === 'flare') {
    remove(s, hit);
    s.events.push({ t: 'flare', x: FIELD.cx, y: FIELD.cy });
    for (const e of [...s.ents]) {
      const dx = e.x - FIELD.cx, dy = e.y - FIELD.cy;
      if (e.kind !== 'person' && e.kind !== 'flare' && dx * dx + dy * dy <= FLARE_RADIUS * FLARE_RADIUS) kill(s, e);
    }
  } else if (--hit.hp > 0) {
    s.events.push({ t: 'hurt', x: hit.x, y: hit.y, id: hit.id });
  } else {
    kill(s, hit);
  }
}

const remove = (s, e) => { s.ents.splice(s.ents.indexOf(e), 1); };

function kill(s, e) {
  remove(s, e);
  s.combo++;
  s.kills++;
  s.best = Math.max(s.best, s.combo);
  const points = KINDS[e.kind].points * multiplier(s.combo);
  s.score += points;
  s.events.push({ t: 'kill', kind: e.kind, x: e.x, y: e.y, points });
}

// step moves the round on by one tick. shot is [x, y] if the player tapped.
export function step(s, shot) {
  if (s.over) return s;
  s.events = [];
  if (shot) shoot(s, shot[0], shot[1]);
  for (const e of [...s.ents]) {
    e.x += e.vx;
    e.y += e.vy;
    if (e.kind === 'flare') {
      if (s.tick - e.born >= KINDS.flare.lasts) remove(s, e);
      continue;
    }
    const dx = e.x - FIELD.cx, dy = e.y - FIELD.cy;
    if (dx * dx + dy * dy > REACH * REACH) continue;
    remove(s, e);
    if (e.kind === 'person') {
      const points = KINDS.person.points * multiplier(s.combo);
      s.score += points;
      s.saved++;
      s.events.push({ t: 'saved', x: e.x, y: e.y, points });
    } else {
      s.lives--;
      s.combo = 0;
      s.events.push({ t: 'bitten', x: e.x, y: e.y });
    }
  }
  if (--s.nextSpawn <= 0) {
    const late = s.tick / ROUND_TICKS;
    const r = next(s);
    const kind = r < 0.17 ? 'person' : r < 0.17 + 0.3 * late ? 'runner' : r > 1 - 0.16 * late ? 'brute' : 'walker';
    const [x, y] = edgePoint(s);
    spawn(s, kind, x, y);
    s.nextSpawn = Math.floor(22 - 17 * late + next(s) * 5);
  }
  if (--s.nextFlare <= 0) {
    spawn(s, 'flare', 180 + next(s) * 640, (next(s) < 0.5 ? 260 : 1000) + next(s) * 240);
    s.nextFlare = 12 * TICKS_PER_SECOND;
  }
  s.tick++;
  if (s.lives <= 0 || s.tick >= ROUND_TICKS) {
    s.over = true;
    s.score += Math.max(0, s.lives) * 50;
  }
  return s;
}

// A run is what the player did: [tick, x, y, tick, x, y, …], whole numbers.
export function checkRun(run) {
  if (!Array.isArray(run) || run.length % 3 !== 0 || run.length > MAX_SHOTS * 3) return false;
  let last = -COOLDOWN;
  for (let i = 0; i < run.length; i += 3) {
    const [t, x, y] = [run[i], run[i + 1], run[i + 2]];
    if (![t, x, y].every(Number.isInteger)) return false;
    if (t - last < COOLDOWN || t < 0 || t >= ROUND_TICKS || x < 0 || x > FIELD.w || y < 0 || y > FIELD.h) return false;
    last = t;
  }
  return true;
}

// replay plays a run again and returns the finished round, or null if it isn't
// one a person could have played.
export function replay(seed, run) {
  if (!Number.isInteger(seed) || !checkRun(run)) return null;
  const s = newRound(seed);
  let i = 0;
  while (!s.over) {
    const shot = run[i] === s.tick ? [run[i + 1], run[i + 2]] : null;
    if (shot) i += 3;
    step(s, shot);
  }
  return i === run.length ? s : null; // shots after the end mean it's made up
}
