// Outbreak, played on your phone. There is no server-side game: each phone
// keeps its own side, and when two people connect each phone applies the same
// rules to both sides as they were when they pressed Connect, so both phones
// agree on what happened.
//
//   A zombie who connects with a human bites them.
//   A human with three allies (people who weren't zombies) becomes immune.
//   An immune person who connects with a zombie cures them; cured is immune.
//
// Two secret roles make it a game of who you can trust (see roles below):
//
//   A Sleeper is a zombie that looks human to everyone, even to the people it
//   bites. Only the person it bites (or one who cures it) finds out.
//   A Medic is a human with one dose: it cures the first zombie or Sleeper
//   they connect with, and the Medic is safe from that bite.
//
// Connecting plays once per person a week. After that, two connected people can
// duel in the Arena (see arena-sim.js): the winner's side acts on the loser, so
// a zombie has to win to bite, and someone immune has to win to cure.
//
// It starts over every Monday. One phone in ten starts the week as a zombie,
// picked by a hash of the week and the phone, so nobody can choose.
export const SIDES = ['human', 'zombie', 'immune'];
export const ALLIES_FOR_IMMUNITY = 3;
export const PATIENT_ZERO_ONE_IN = 10;
export const ROLES = ['sleeper', 'medic'];

// isoWeek names the ISO-8601 week a date falls in, like "2026-W50".
export function isoWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day); // the Thursday of this week decides its year
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

export async function startingSide(week, device) {
  const sum = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${week}|${device}`)));
  const n = ((sum[0] << 24) | (sum[1] << 16) | (sum[2] << 8) | sum[3]) >>> 0;
  return n % PATIENT_ZERO_ONE_IN === 0 ? 'zombie' : 'human';
}


// startingRole hands out the secret roles the same way: a hash of the week and
// the phone. About 7 in 100 phones are Sleepers and 7 in 100 are Medics. Patient
// zero is never also a Sleeper.
export async function startingRole(week, device, side) {
  if (side !== 'human') return null;
  const sum = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(`role|${week}|${device}`)));
  const n = ((sum[0] << 24) | (sum[1] << 16) | (sum[2] << 8) | sum[3]) >>> 0;
  const r = n % 100;
  return r < 7 ? 'sleeper' : r < 14 ? 'medic' : null;
}

export function freshGame(week, side, role = null) {
  return { week, start: side, side, role, allies: [], bites: 0, cures: 0, exposed: 0, log: [] };
}

// thisWeek returns game if it is this week's, or a new one.
export async function thisWeek(game, device, now = new Date()) {
  const week = isoWeek(now);
  if (game?.week === week) return game;
  const side = await startingSide(week, device);
  return freshGame(week, side, await startingRole(week, device, side));
}

// A phone says its side and role when it presses Connect. Older phones say
// only the side, so everything here takes either a name or { side, role }.
const snap = (x) => (typeof x === 'string' ? { side: x, role: null } : { side: x?.side, role: ROLES.includes(x?.role) ? x.role : null });
const biter = (x) => x.side === 'zombie' || x.role === 'sleeper'; // can bite: a zombie, or a Sleeper in hiding
const plainHuman = (x) => x.side === 'human' && !x.role;

// outcome is what one connection does to "me", given both of us as we were
// when each pressed Connect. It is pure, so both phones agree. exposed means
// I now know the other person was a Sleeper.
export function outcome(mine, theirs) {
  const a = snap(mine), b = snap(theirs);
  const exposed = b.role === 'sleeper';
  if (a.side === 'immune') {
    return biter(b) ? { side: 'immune', role: null, kind: 'cure', exposed } : { side: 'immune', role: null, kind: 'ally' };
  }
  if (a.role === 'medic') { // human with a dose
    return biter(b)
      ? { side: 'human', role: null, kind: 'cure', exposed, spent: true }
      : { side: 'human', role: 'medic', kind: 'ally' };
  }
  if (a.role === 'sleeper') {
    if (b.side === 'immune' || b.role === 'medic') return { side: 'immune', role: null, kind: 'cured', exposed: true }; // cover blown
    if (biter(b)) return { side: 'human', role: 'sleeper', kind: 'horde', exposed };
    return { side: 'human', role: 'sleeper', kind: 'bite' }; // a plain human: bitten, and the Sleeper stays hidden
  }
  if (a.side === 'zombie') {
    if (b.side === 'immune' || b.role === 'medic') return { side: 'immune', role: null, kind: 'cured', exposed: false };
    if (plainHuman(b)) return { side: 'zombie', role: null, kind: 'bite' };
    return { side: 'zombie', role: null, kind: 'horde', exposed };
  }
  // a plain human
  if (biter(b)) return { side: 'zombie', role: null, kind: 'bitten', exposed };
  return { side: 'human', role: null, kind: 'ally' };
}

// meet applies a connection to this week's game and returns the new game and
// a line about it. mine is how I was when I pressed Connect; if my side
// changed since, the counts still move but my side keeps its newer value.
export function meet(game, mine, them) {
  const g = { ...game, allies: [...game.allies], log: [...game.log] };
  const me = snap(mine);
  const o = outcome(me, them);
  const who = o.exposed ? `${them.name} (a Sleeper)` : them.name;
  let text;
  switch (o.kind) {
    case 'bitten': text = o.exposed ? `${them.name} was a Sleeper and bit you. You're a zombie now.` : `${them.name} bit you. You're a zombie now.`; break;
    case 'bite': g.bites++; text = me.role === 'sleeper' ? `You bit ${them.name}. They never saw it coming.` : `You bit ${them.name}.`; break;
    case 'cured': text = me.role === 'sleeper' ? `${them.name} cured you. Your cover is blown. You're immune.` : `${them.name} cured you. You're immune.`; break;
    case 'cure': g.cures++; text = o.spent ? `You used your dose and cured ${who}.` : `You cured ${who}.`; break;
    case 'horde': text = o.exposed ? `${them.name} is a Sleeper, one of yours.` : `You and ${them.name}: both zombies.`; break;
    default:
      if (!g.allies.includes(them.device)) g.allies.push(them.device);
      if (me.side === 'human' && g.allies.length >= ALLIES_FOR_IMMUNITY) {
        o.side = 'immune';
        o.role = null;
        o.kind = 'immune';
        text = `${them.name} is your third ally. You're immune.`;
      } else if (me.side === 'human') {
        text = `${them.name} is an ally (${g.allies.length} of ${ALLIES_FOR_IMMUNITY}).`;
      } else {
        text = `You and ${them.name} connected.`;
      }
  }
  if (o.exposed) g.exposed = (g.exposed || 0) + 1;
  if (game.side === me.side && (game.role || null) === me.role) { // still who I was when I pressed Connect
    g.side = o.side;
    g.role = o.role;
  }
  g.log.unshift({ at: Date.now(), kind: o.kind, text });
  g.log.length = Math.min(g.log.length, 50);
  return { game: g, kind: o.kind, text, exposed: !!o.exposed, spent: !!o.spent, myRole: me.role };
}

// duel applies a finished duel. Both phones know both scores and both sides as
// they were when each played, so they agree. Only the winner's power counts:
// the loser can't bite or cure, and a draw changes nothing. It returns the
// same as meet, with kind 'won', 'lost' or 'draw' when no side changed.
export function duel(game, mine, them, won) {
  const o = outcome(mine, them);
  const acts = won === true ? ['bite', 'cure'] : won === false ? ['bitten', 'cured'] : [];
  if (acts.includes(o.kind)) return meet(game, mine, them);
  const kind = won === true ? 'won' : won === false ? 'lost' : 'draw';
  const text = { won: `You beat ${them.name} in a duel.`, lost: `${them.name} beat you in a duel.`, draw: `You and ${them.name} drew a duel.` }[kind];
  const log = [{ at: Date.now(), kind, text }, ...game.log].slice(0, 50);
  return { game: { ...game, log }, kind, text, exposed: false, spent: false, myRole: snap(mine).role };
}
