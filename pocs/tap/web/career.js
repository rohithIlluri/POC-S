// What stays when the week starts over: XP and rank, a daily dare and its
// streak, and badges. Like the game it lives on the phone only. Everything
// here is a pure function of the career and the day, so it is easy to test.

export const XP = { connect: 10, bite: 15, cure: 25, immune: 30, bitten: 5, cured: 5, horde: 10, ally: 10, exposed: 20, dare: 40, survive: 50, sayHi: 2, duel: 10, duelWin: 15 };
export const ARENA_XP_A_DAY = 40; // practice pays, but meeting people pays more
export const DUELS_PAID_A_DAY = 5;

export const RANKS = [
  [0, 'Rookie'], [60, 'Drifter'], [160, 'Scout'], [360, 'Ranger'], [720, 'Hunter'], [1500, 'Legend'],
];

export function freshCareer() {
  return {
    xp: 0, streak: 0, best: 0, lastDay: '', dare: null, badges: [],
    totals: { connects: 0, bites: 0, cures: 0, sleeperBites: 0, exposed: 0, immune: 0, weeksSurvived: 0, doses: 0, duels: 0, duelWins: 0, saved: 0 },
    arena: { best: 0, rounds: 0, day: '', xp: 0, duels: 0 },
  };
}

// ---- rank ----

export function rankOf(xp) {
  let i = 0;
  while (i + 1 < RANKS.length && xp >= RANKS[i + 1][0]) i++;
  const [floor, name] = RANKS[i];
  const next = RANKS[i + 1];
  return {
    index: i, name, xp,
    next: next ? next[1] : null,
    toNext: next ? next[0] - xp : 0,
    pct: next ? Math.round(((xp - floor) / (next[0] - floor)) * 100) : 100,
  };
}

// ---- days and streaks ----

export function dayKey(date = new Date()) {
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${m}-${d}`;
}
const yesterdayKey = (date) => dayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() - 1));

// streakNow is the streak as of now: it is already over if yesterday's dare
// was missed, even though the number is only reset when the next dare is done.
export function streakNow(career, now = new Date()) {
  return career.lastDay === dayKey(now) || career.lastDay === yesterdayKey(now) ? career.streak : 0;
}

// ---- dares ----

// Each dare is about what you do, never where you go: nobody is asked to
// approach strangers or go anywhere, and at least one can be done alone, any
// day. `counts` names the events that move it. Retired ones are no longer
// handed out, but a phone may still be holding one.
export const DARES = [
  { id: 'round1', text: 'Play a round in the Arena', need: 1, counts: ['round'] },
  { id: 'score', text: 'Score 2,000 in one Arena round', need: 1, counts: ['score'] },
  { id: 'save', text: 'Save 8 people in one Arena round', need: 1, counts: ['save'] },
  { id: 'connect2', text: 'Connect with 2 people', need: 2, counts: ['connect'], retired: true },
  { id: 'hi3', text: 'Say hi to 3 people', need: 3, counts: ['hi'], retired: true },
  { id: 'ally1', text: 'Make a new ally', need: 1, counts: ['ally'], sides: ['human'] },
  { id: 'bite1', text: 'Bite someone', need: 1, counts: ['bite'], sides: ['zombie'] },
  { id: 'bite2', text: 'Bite 2 humans', need: 2, counts: ['bite'], sides: ['zombie'], retired: true },
  { id: 'cure1', text: 'Cure a zombie', need: 1, counts: ['cure'], sides: ['immune'] },
  { id: 'connect1', text: 'Connect with someone new', need: 1, counts: ['connect'] },
];

async function hashN(text) {
  const sum = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return ((sum[0] << 24) | (sum[1] << 16) | (sum[2] << 8) | sum[3]) >>> 0;
}

// todaysDare keeps one dare for the day, picked by a hash so that different
// phones (and different days) get different ones. It is chosen once, for the
// side you are on when you first look, so it can always be done.
export async function todaysDare(career, side, device, now = new Date()) {
  const day = dayKey(now);
  if (career.dare?.day === day) return career;
  const pool = DARES.filter((d) => !d.retired && (!d.sides || d.sides.includes(side)));
  const d = pool[(await hashN(`dare|${day}|${device}`)) % pool.length];
  return { ...career, dare: { day, id: d.id, have: 0, done: false } };
}

export const dareInfo = (career) => (career.dare ? { ...DARES.find((d) => d.id === career.dare.id), ...career.dare } : null);

// ---- badges ----

export const BADGES = [
  { id: 'first', name: 'First contact', hint: 'Connect with someone.', test: (c) => c.totals.connects >= 1 },
  { id: 'bite', name: 'First blood', hint: 'Bite a human.', test: (c) => c.totals.bites >= 1 },
  { id: 'cure', name: 'Antidote', hint: 'Cure a zombie.', test: (c) => c.totals.cures >= 1 },
  { id: 'immune', name: 'Unbitten', hint: 'Make three allies in one week.', test: (c) => c.totals.immune >= 1 },
  { id: 'unmasked', name: 'Unmasked', hint: 'Find out who a Sleeper is.', test: (c) => c.totals.exposed >= 1 },
  { id: 'cover', name: 'Deep cover', hint: 'Bite 3 humans as a Sleeper without being found out.', test: (c) => c.totals.sleeperBites >= 3 },
  { id: 'oath', name: 'The oath', hint: 'Use a Medic’s dose.', test: (c) => c.totals.doses >= 1 },
  { id: 'survivor', name: 'Survivor', hint: 'End a week that you played, not a zombie.', test: (c) => c.totals.weeksSurvived >= 1 },
  { id: 'fire', name: 'On fire', hint: 'Keep a 3-day streak.', test: (c) => c.best >= 3 },
  { id: 'week', name: 'Unstoppable', hint: 'Keep a 7-day streak.', test: (c) => c.best >= 7 },
  { id: 'plague', name: 'Contagion', hint: 'Bite 10 people.', test: (c) => c.totals.bites >= 10 },
  { id: 'doctor', name: 'Plague doctor', hint: 'Cure 10 people.', test: (c) => c.totals.cures >= 10 },
  { id: 'duelist', name: 'Duelist', hint: 'Win a duel.', test: (c) => (c.totals.duelWins || 0) >= 1 },
  { id: 'sharp', name: 'Sharpshooter', hint: 'Score 5,000 in one Arena round.', test: (c) => (c.arena?.best || 0) >= 5000 },
  { id: 'keeper', name: 'Lamp keeper', hint: 'Save 50 people in the Arena.', test: (c) => (c.totals.saved || 0) >= 50 },
  { id: 'local', name: 'Local legend', hint: 'Connect with 25 people.', test: (c) => c.totals.connects >= 25 },
];

// ---- recording what happened ----

// record applies one thing that happened and returns the new career, plus what
// to tell the person: gains (XP lines), badges unlocked, whether the dare is done.
// ev: { type: 'hi' } or { type: 'round', score, saved } or { type: 'duel', kind, … } or { type: 'meet', kind, exposed, spent, myRole } or { type: 'week', side, played }
export function record(career, ev, now = new Date()) {
  const c = { ...career, badges: [...career.badges], totals: { ...career.totals }, arena: { ...freshCareer().arena, ...career.arena } };
  if (c.arena.day !== dayKey(now)) Object.assign(c.arena, { day: dayKey(now), xp: 0, duels: 0 });
  const gains = [];
  const gain = (xp, why) => { if (xp) { c.xp += xp; gains.push({ xp, why }); } };
  const events = [];

  if (ev.type === 'hi') {
    gain(XP.sayHi, 'Said hi');
    events.push('hi');
  } else if (ev.type === 'round') {
    events.push('round');
    if (ev.score >= 2000) events.push('score');
    if (ev.saved >= 8) events.push('save');
    c.arena.rounds++;
    c.arena.best = Math.max(c.arena.best, ev.score);
    c.totals.saved = (c.totals.saved || 0) + ev.saved;
    const xp = Math.min(ARENA_XP_A_DAY - c.arena.xp, Math.floor(ev.score / 200));
    c.arena.xp += xp;
    gain(xp, 'Arena');
  } else if (ev.type === 'meet' || ev.type === 'duel') {
    if (ev.type === 'meet') {
      c.totals.connects++;
      events.push('connect');
      gain(XP.connect, 'Connected');
    } else {
      c.totals.duels = (c.totals.duels || 0) + 1;
      if (ev.won === true) c.totals.duelWins = (c.totals.duelWins || 0) + 1;
      if (++c.arena.duels <= DUELS_PAID_A_DAY) { gain(XP.duel, 'Duel'); if (ev.won === true) gain(XP.duelWin, 'Won'); }
    }
    const extra = { ally: ['ally'], bite: ['bite'], cure: ['cure'], immune: ['ally'], bitten: [], cured: [], horde: [] }[ev.kind] || []; // a plain won or lost duel has none
    events.push(...extra);
    if (ev.kind === 'bite') { c.totals.bites++; if (ev.myRole === 'sleeper') c.totals.sleeperBites++; gain(XP.bite, 'Bite'); }
    if (ev.kind === 'cure') { c.totals.cures++; gain(XP.cure, 'Cure'); }
    if (ev.kind === 'immune') { c.totals.immune++; gain(XP.immune, 'Immune'); }
    if (ev.kind === 'ally') gain(XP.ally, 'Ally');
    if (ev.kind === 'bitten') gain(XP.bitten, 'Bitten, but you’re in the game');
    if (ev.kind === 'cured') gain(XP.cured, 'Cured');
    if (ev.kind === 'horde') gain(XP.horde, 'Horde');
    if (ev.exposed) { c.totals.exposed++; gain(XP.exposed, 'Sleeper unmasked'); }
    if (ev.spent) c.totals.doses++;
  } else if (ev.type === 'week') {
    if (ev.played && ev.side !== 'zombie') { c.totals.weeksSurvived++; gain(XP.survive, 'Survived the week'); }
  }

  let dareDone = false;
  if (c.dare && !c.dare.done && c.dare.day === dayKey(now)) {
    const dare = DARES.find((d) => d.id === c.dare.id);
    const n = events.filter((e) => dare.counts.includes(e)).length;
    if (n) {
      c.dare = { ...c.dare, have: Math.min(dare.need, c.dare.have + n) };
      if (c.dare.have >= dare.need) {
        c.dare.done = true;
        dareDone = true;
        gain(XP.dare, 'Daily dare');
        c.streak = c.lastDay === yesterdayKey(now) ? c.streak + 1 : c.lastDay === dayKey(now) ? c.streak : 1;
        c.best = Math.max(c.best, c.streak);
        c.lastDay = dayKey(now);
      }
    }
  }

  const rankBefore = rankOf(career.xp).index;
  const unlocked = [];
  for (const b of BADGES) {
    if (!c.badges.includes(b.id) && b.test(c)) { c.badges.push(b.id); unlocked.push(b); }
  }
  return { career: c, gains, unlocked, dareDone, rankUp: rankOf(c.xp).index > rankBefore ? rankOf(c.xp).name : null };
}
