// Outbreak, played on your phone. There is no server-side game: each phone
// keeps its own side, and when two people connect each phone applies the same
// rules to both sides as they were when they pressed Connect, so both phones
// agree on what happened.
//
//   A zombie who connects with a human bites them.
//   A human with three allies (people who weren't zombies) becomes immune.
//   An immune person who connects with a zombie cures them; cured is immune.
//
// It starts over every Monday. One phone in ten starts the week as a zombie,
// picked by a hash of the week and the phone, so nobody can choose.
export const SIDES = ['human', 'zombie', 'immune'];
export const ALLIES_FOR_IMMUNITY = 3;
export const PATIENT_ZERO_ONE_IN = 10;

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

export function freshGame(week, side) {
  return { week, start: side, side, allies: [], bites: 0, cures: 0, log: [] };
}

// thisWeek returns game if it is this week's, or a new one.
export async function thisWeek(game, device, now = new Date()) {
  const week = isoWeek(now);
  if (game?.week === week) return game;
  return freshGame(week, await startingSide(week, device));
}

// outcome is what one connection does to "me", given both sides as they were
// when each of us pressed Connect. It is pure, so both phones agree.
export function outcome(mine, theirs) {
  if (mine === 'human' && theirs === 'zombie') return { side: 'zombie', kind: 'bitten' };
  if (mine === 'zombie' && theirs === 'human') return { side: 'zombie', kind: 'bite' };
  if (mine === 'zombie' && theirs === 'immune') return { side: 'immune', kind: 'cured' };
  if (mine === 'immune' && theirs === 'zombie') return { side: 'immune', kind: 'cure' };
  if (mine === 'zombie') return { side: 'zombie', kind: 'horde' };
  return { side: mine, kind: 'ally' };
}

// meet applies a connection to this week's game and returns the new game and
// a line about it. mine is the side I had when I pressed Connect; if my side
// changed since, the counts still move but my side keeps its newer value.
export function meet(game, mine, them) {
  const g = { ...game, allies: [...game.allies], log: [...game.log] };
  const o = outcome(mine, them.side);
  let text;
  switch (o.kind) {
    case 'bitten': text = `${them.name} bit you. You're a zombie now.`; break;
    case 'bite': g.bites++; text = `You bit ${them.name}.`; break;
    case 'cured': text = `${them.name} cured you. You're immune.`; break;
    case 'cure': g.cures++; text = `You cured ${them.name}.`; break;
    case 'horde': text = `You and ${them.name}: both zombies.`; break;
    default:
      if (!g.allies.includes(them.device)) g.allies.push(them.device);
      if (mine === 'human' && g.allies.length >= ALLIES_FOR_IMMUNITY) {
        o.side = 'immune';
        o.kind = 'immune';
        text = `${them.name} is your third ally. You're immune.`;
      } else if (mine === 'human') {
        text = `${them.name} is an ally (${g.allies.length} of ${ALLIES_FOR_IMMUNITY}).`;
      } else {
        text = `You and ${them.name} connected.`;
      }
  }
  if (game.side === mine) g.side = o.side;
  g.log.unshift({ at: Date.now(), kind: o.kind, text });
  g.log.length = Math.min(g.log.length, 50);
  return { game: g, kind: o.kind, text };
}
