// Everyone on Tap is a scout: a small character made from their random phone
// ID, so it is always the same for the same phone, on every phone, and says
// nothing about the person. Drawn with code: no pictures to download.
const TAU = Math.PI * 2;

// Body colours keep clear of the three side colours (coral, lime, cyan).
export const COATS = [
  ['#f2c14e', '#c98f1d'], ['#e76fa3', '#b1446f'], ['#a98bf0', '#7557c4'], ['#f0e6d2', '#bfb296'], ['#6f8cff', '#4660cf'],
  ['#e8574f', '#ab322d'], ['#4fbf9a', '#2c8a6b'], ['#d98cf0', '#a35bbb'], ['#b98a62', '#875f3d'], ['#8fa3b0', '#5f7480'],
];
export const TOPS = ['ears', 'sprout', 'horns', 'tuft', 'antenna', 'fin'];
const EYES = ['round', 'wide', 'sleepy', 'one'];

// Hats are earned: one for each rank. The first is bare-headed.
export const HATS = [
  { id: 'none', name: 'No hat' }, { id: 'beanie', name: 'Beanie' }, { id: 'phones', name: 'Headphones' },
  { id: 'ranger', name: 'Ranger hat' }, { id: 'hood', name: 'Goggles' }, { id: 'crown', name: 'Crown' },
];
export const isHat = (id) => HATS.some((x) => x.id === id);

export function hash32(s) {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 16777619);
  x ^= x >>> 15; // spread it: device ids differ late in the string
  x = Math.imul(x, 2246822507);
  return (x ^ (x >>> 13)) >>> 0;
}

export function lookOf(device) {
  const n = hash32(device);
  return {
    coat: COATS[n % COATS.length], top: TOPS[(n >>> 5) % TOPS.length], eyes: EYES[(n >>> 9) % EYES.length],
    plump: 0.94 + ((n >>> 12) % 13) / 100, phase: ((n >>> 16) % 628) / 100,
  };
}
export const ZOMBIE_LOOK = { coat: ['#86a644', '#546b22'], top: 'tuft', eyes: 'uneven', plump: 1, phase: 0 };

const ell = (c, x, y, rx, ry, fill) => { c.beginPath(); c.ellipse(x, y, rx, ry, 0, 0, TAU); c.fillStyle = fill; c.fill(); };
function line(c, color, width, ...pts) {
  c.beginPath();
  c.moveTo(pts[0], pts[1]);
  if (pts.length === 6) c.quadraticCurveTo(pts[2], pts[3], pts[4], pts[5]); else c.lineTo(pts[2], pts[3]);
  c.strokeStyle = color; c.lineWidth = width; c.lineCap = 'round'; c.stroke();
}

function drawTop(c, top, [light, dark]) {
  if (top === 'ears') { ell(c, -24, -84, 11, 14, dark); ell(c, 24, -84, 11, 14, dark); ell(c, -24, -83, 5, 8, light); ell(c, 24, -83, 5, 8, light); }
  else if (top === 'horns') { for (const k of [-1, 1]) { c.beginPath(); c.moveTo(k * 28, -76); c.quadraticCurveTo(k * 36, -92, k * 24, -104); c.quadraticCurveTo(k * 20, -88, k * 12, -84); c.fillStyle = '#f0e6d2'; c.fill(); } }
  else if (top === 'antenna') { line(c, dark, 4, 0, -84, 6, -100, 0, -108); ell(c, 0, -110, 7, 7, light); }
  else if (top === 'sprout') { line(c, '#4c8f4a', 4, 0, -84, 0, -100); ell(c, -9, -102, 10, 5, '#6cc06a'); ell(c, 9, -105, 10, 5, '#83d67f'); }
  else if (top === 'fin') { c.beginPath(); c.moveTo(-18, -80); c.quadraticCurveTo(0, -122, 20, -78); c.fillStyle = dark; c.fill(); }
  else { line(c, dark, 7, -8, -84, -14, -100); line(c, dark, 7, 2, -85, 2, -104); line(c, dark, 7, 11, -83, 18, -98); }
}

function drawHat(c, hat) {
  if (hat === 'beanie') {
    c.beginPath(); c.moveTo(-34, -68); c.bezierCurveTo(-34, -112, 34, -112, 34, -68); c.fillStyle = '#c8443c'; c.fill();
    c.beginPath(); c.roundRect(-37, -76, 74, 14, 7); c.fillStyle = '#f0e6d2'; c.fill(); ell(c, 0, -104, 9, 9, '#f0e6d2');
  } else if (hat === 'phones') {
    c.beginPath(); c.arc(0, -58, 40, Math.PI, 0); c.strokeStyle = '#22272b'; c.lineWidth = 8; c.stroke();
    for (const k of [-1, 1]) { c.beginPath(); c.roundRect(k * 40 - 8, -66, 16, 28, 7); c.fillStyle = '#f2c14e'; c.fill(); }
  } else if (hat === 'ranger') {
    ell(c, 0, -76, 50, 9, '#7a5230'); c.beginPath(); c.moveTo(-28, -77); c.quadraticCurveTo(-26, -112, 0, -104); c.quadraticCurveTo(26, -112, 28, -77); c.fillStyle = '#96683f'; c.fill();
    c.fillStyle = '#3d2a19'; c.fillRect(-28, -86, 56, 7);
  } else if (hat === 'hood') {
    c.fillStyle = '#3d2a19'; c.fillRect(-38, -82, 76, 9);
    for (const k of [-1, 1]) { ell(c, k * 14, -79, 14, 12, '#b98a62'); ell(c, k * 14, -79, 9, 8, '#bfe9f5'); }
  } else if (hat === 'crown') {
    c.beginPath(); c.moveTo(-28, -76); c.lineTo(-32, -108); c.lineTo(-14, -92); c.lineTo(0, -114); c.lineTo(14, -92); c.lineTo(32, -108); c.lineTo(28, -76); c.closePath(); c.fillStyle = '#ffd24a'; c.fill();
    ell(c, 0, -86, 5, 5, '#e8574f'); ell(c, -17, -84, 3.5, 3.5, '#6f8cff'); ell(c, 17, -84, 3.5, 3.5, '#6f8cff');
  }
}

function drawEyes(c, kind, blink, lookX, zombie) {
  const lid = (x, y, rx, ry) => {
    if (blink) { line(c, '#1a2327', 4, x - rx * 0.7, y, x + rx * 0.7, y); return; }
    ell(c, x, y, rx, ry, zombie ? '#f3ffb8' : '#fff');
    ell(c, x + lookX * 3, y + 1, zombie ? 3 : rx * 0.5, zombie ? 3 : ry * 0.55, '#1a2327');
    if (!zombie) ell(c, x + lookX * 3 + 2, y - 3, 2, 2, '#fff');
  };
  if (kind === 'one') return lid(0, -54, 16, 15);
  const [rx, ry] = kind === 'wide' ? [12, 13] : [10, 11];
  lid(-14, -54, rx, ry);
  lid(14, -54, zombie || kind === 'uneven' ? 7 : rx, zombie || kind === 'uneven' ? 7 : ry);
  if (kind === 'sleepy' && !blink) { for (const x of [-14, 14]) { c.beginPath(); c.ellipse(x, -57, rx + 1, 8, 0, Math.PI, 0); c.fillStyle = 'rgba(26,35,39,.55)'; c.fill(); } }
}

// draw paints a scout standing at (x, y), its feet, s pixels tall. t is in
// seconds and drives the idle bob. side tints it: a zombie looks like one.
export function draw(c, look, { x, y, s, t = 0, side = 'human', hat = 'none', faded = 1, walk = 0, still = false, reach = 0, lookX = 0 } = {}) {
  const zombie = side === 'zombie';
  const [light, dark] = zombie ? ['#a5c85a', '#5f7a2a'] : look.coat;
  const beat = still ? 0 : Math.sin(t * (walk ? 9 : 2.6) + look.phase);
  const blink = !still && (t + look.phase) % 3.7 < 0.13;
  c.save();
  c.translate(x, y);
  c.scale(s / 110, s / 110);
  c.globalAlpha *= faded;
  ell(c, 0, 2, 36, 9, 'rgba(0,0,0,.35)');
  if (side === 'immune') { c.beginPath(); c.ellipse(0, 2, 46, 13, 0, 0, TAU); c.strokeStyle = '#4cc9f0'; c.lineWidth = 4; c.stroke(); }
  const lift = walk ? beat * 5 : 0;
  ell(c, -15, -3 + Math.min(0, lift), 12, 8, dark);
  ell(c, 15, -3 + Math.min(0, -lift), 12, 8, dark);
  c.rotate(walk ? beat * 0.05 : 0);
  c.scale(look.plump * (1 - beat * 0.015), 1 + beat * 0.02);
  if (!hat || hat === 'none' || hat === 'phones' || hat === 'hood') drawTop(c, look.top, [light, dark]);
  c.beginPath();
  c.moveTo(-34, -10);
  c.bezierCurveTo(-44, -52, -30, -88, 0, -88);
  c.bezierCurveTo(30, -88, 44, -52, 34, -10);
  c.quadraticCurveTo(0, 4, -34, -10);
  c.fillStyle = light;
  c.fill();
  c.save();
  c.clip();
  ell(c, 34, -30, 26, 60, dark); // shade on one side
  ell(c, -4, -44, 40, 54, light);
  ell(c, -2, -14, 20, 16, 'rgba(255,255,255,.22)');
  c.restore();
  if (reach) { for (const k of [-1, 1]) line(c, dark, 11, k * 26, -34, k * 34 + reach * 16, -42); } else { ell(c, -35, -30, 7, 11, dark); ell(c, 35, -30, 7, 11, dark); }
  drawEyes(c, zombie ? 'uneven' : look.eyes, blink, lookX, zombie);
  if (zombie) { line(c, '#2c3a12', 4, -12, -32, -4, -28); line(c, '#2c3a12', 4, -4, -28, 4, -33); line(c, '#2c3a12', 4, 4, -33, 12, -29); } else line(c, '#1a2327', 3.5, -7, -35, 0, -29, 7, -35);
  drawHat(c, hat);
  c.restore();
}

// portrait is a scout in a small canvas: head and shoulders for avatars, or
// full: true for all of them, feet included.
export function portrait(device, size, { side = '', hat = 'none', full = false } = {}) {
  const el = document.createElement('canvas');
  const px = size * Math.min(3, globalThis.devicePixelRatio || 1);
  el.width = el.height = px;
  const c = el.getContext('2d');
  draw(c, lookOf(device), { x: px / 2, y: px * (full ? 0.94 : 1.06), s: px * (full ? 0.86 : 0.98), side: side === 'zombie' ? 'zombie' : 'human', hat, still: true });
  return el;
}
