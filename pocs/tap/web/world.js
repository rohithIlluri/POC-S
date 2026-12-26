// The radar, as a place: a clearing at night with you in the middle and the
// people near you standing around your fire. The scenery is made up from your
// map cell, so each place looks like itself, but it is not a map, and where
// someone stands says only "right here" (inner ring) or "nearby" (outer).
import { draw, lookOf, hash32 } from './critter.js';

const TILT = 0.74; // the ground is seen at an angle, so circles are ellipses
const RINGS = { here: 0.58, nearby: 0.9 };
export const SIZE = { w: 390, h: 340 };

// layout gives everyone a place to stand, in units of the ground's radius.
// It starts from a spot made from their id, so people don't jump about when
// somebody joins, then nudges apart any two who overlap, and anyone standing
// on you. Scouts are taller than they are wide (more so on tilted ground), so
// they need more room up and down than side to side.
export function layout(people) {
  const spots = people.map((p) => {
    const a = (hash32(p.device) % 3600) / 3600 * Math.PI * 2;
    const [lo, hi] = p.near === 'here' ? [0.3, RINGS.here] : [RINGS.here + 0.08, RINGS.nearby + 0.08];
    const r = lo + ((hash32(`${p.device}r`) % 1000) / 1000) * (hi - lo);
    return { device: p.device, x: Math.cos(a) * r, y: Math.sin(a) * r, lo, hi };
  });
  const n = people.length;
  const room = n > 18 ? [0.24, 0.3] : n > 9 ? [0.31, 0.42] : [0.38, 0.56];
  const all = [...spots, { x: 0, y: 0.06, fixed: true }]; // the last one is you
  for (let round = 0; round < 160; round++) {
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j];
        const dx = (b.x - a.x) / room[0] || 0.01, dy = (b.y - a.y) / room[1] || 0.01;
        const d = Math.hypot(dx, dy);
        if (d >= 1) continue;
        const push = ((1 - d) / d) * (b.fixed ? 1 : 0.5);
        a.x -= dx * push * room[0]; a.y -= dy * push * room[1];
        if (!b.fixed) { b.x += dx * push * room[0]; b.y += dy * push * room[1]; }
      }
    }
    for (const s of spots) { // back into their own ring
      const r = Math.hypot(s.x, s.y) || 0.001;
      const to = Math.min(s.hi, Math.max(s.lo, r));
      s.x *= to / r; s.y *= to / r;
    }
  }
  return new Map(spots.map((s) => [s.device, { x: s.x, y: s.y }]));
}

// Where a spot is on the picture, as fractions of its width and height.
const GROUND = { x: 195, y: 178, r: 172 };
export const place = (spot) => ({ left: (GROUND.x + spot.x * GROUND.r) / SIZE.w, top: (GROUND.y + spot.y * GROUND.r * TILT) / SIZE.h });
export const scoutSize = (n) => (n > 18 ? 34 : n > 9 ? 42 : 50);

function rng(seed) {
  let s = seed | 0;
  return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const oval = (c, x, y, r, fill, squash = TILT) => { c.beginPath(); c.ellipse(x, y, r, r * squash, 0, 0, Math.PI * 2); c.fillStyle = fill; c.fill(); };

export function tree(c, x, y, s, r) {
  oval(c, x, y, 13 * s, 'rgba(0,0,0,.3)', 0.4);
  c.fillStyle = '#3a2c22'; c.fillRect(x - 2.5 * s, y - 12 * s, 5 * s, 13 * s);
  const greens = r < 0.5 ? ['#1e5a50', '#2a7364', '#35887a'] : ['#24524a', '#2f6a57', '#418468'];
  greens.forEach((g, i) => { c.beginPath(); const w = (17 - i * 4) * s, top = y - (30 + i * 11) * s, base = y - (8 + i * 11) * s; c.moveTo(x, top); c.quadraticCurveTo(x + w * 0.6, base - 6 * s, x + w, base); c.quadraticCurveTo(x, base + 5 * s, x - w, base); c.quadraticCurveTo(x - w * 0.6, base - 6 * s, x, top); c.fillStyle = g; c.fill(); });
}
function tent(c, x, y, color) {
  oval(c, x, y, 24, 'rgba(0,0,0,.3)', 0.35);
  c.beginPath(); c.moveTo(x - 24, y); c.lineTo(x - 3, y - 27); c.lineTo(x + 11, y); c.fillStyle = color; c.fill();
  c.beginPath(); c.moveTo(x + 11, y); c.lineTo(x - 3, y - 27); c.lineTo(x + 24, y - 6); c.fillStyle = '#0d2026'; c.globalAlpha = 0.35; c.fill(); c.globalAlpha = 1;
  c.beginPath(); c.moveTo(x - 12, y); c.lineTo(x - 5, y - 15); c.lineTo(x + 2, y); c.fillStyle = '#0d2026'; c.fill();
}
function rock(c, x, y, s) { oval(c, x, y, 9 * s, '#2b444b', 0.6); oval(c, x - 1.5, y - 2, 7 * s, '#41606a', 0.55); }

// scenery is drawn once per place and size, then reused for every frame.
function scenery(cell, scale) {
  const el = document.createElement('canvas');
  el.width = SIZE.w * scale; el.height = SIZE.h * scale;
  const c = el.getContext('2d');
  c.scale(scale, scale);
  const r = rng(hash32(cell || 'nowhere'));
  const edge = c.createRadialGradient(GROUND.x, GROUND.y, 40, GROUND.x, GROUND.y, 215);
  edge.addColorStop(0, '#24565a'); edge.addColorStop(0.62, '#173f47'); edge.addColorStop(1, 'rgba(12,29,36,0)');
  c.save(); c.translate(0, GROUND.y * (1 - TILT)); c.scale(1, TILT); c.fillStyle = edge; c.fillRect(0, -80, SIZE.w, SIZE.h + 160); c.restore();
  for (let i = 0; i < 90; i++) { // tufts and pebbles
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * 185;
    const x = GROUND.x + Math.cos(a) * d, y = GROUND.y + Math.sin(a) * d * TILT;
    c.fillStyle = r() < 0.7 ? 'rgba(120,190,170,.18)' : 'rgba(240,230,210,.14)';
    c.beginPath(); c.ellipse(x, y, 1 + r() * 3.5, 1 + r(), 0, 0, Math.PI * 2); c.fill();
  }
  const props = [];
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + r() * 0.2, d = 192 + r() * 26;
    props.push([GROUND.x + Math.cos(a) * d, GROUND.y + Math.sin(a) * d * TILT, r()]);
  }
  props.sort((a, b) => a[1] - b[1]);
  props.forEach(([x, y, k], i) => { if (k < 0.66) tree(c, x, y, 0.8 + k * 0.7, r()); else if (k < 0.9) rock(c, x, y, 0.8 + r()); else if (i % 2) tent(c, x, y, ['#c8743c', '#7a6fc0', '#b84f5e'][Math.floor(r() * 3)]); });
  return el;
}

export function createWorld() {
  const el = document.createElement('canvas');
  el.className = 'world-canvas';
  el.setAttribute('aria-hidden', 'true');
  const c = el.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let scene = { cell: '', color: '#ff8a5c', me: null, people: [] };
  let ground = null, groundKey = '', raf = 0, last = 0;
  const at = new Map(); // device -> where it is drawn now, on its way to its spot

  function frame(now) {
    raf = 0;
    if (!el.isConnected) return; // off screen: stop until the next update
    raf = requestAnimationFrame(frame);
    if (document.hidden || now - last < 32) return; // 30 frames a second is plenty, and easy on the battery
    last = now;
    paint(now / 1000);
    if (still.matches && at.size === scene.people.length) { cancelAnimationFrame(raf); raf = 0; }
  }

  function paint(t) {
    const width = el.clientWidth || SIZE.w;
    const scale = (width / SIZE.w) * Math.min(2, devicePixelRatio || 1);
    if (el.width !== Math.round(SIZE.w * scale)) { el.width = Math.round(SIZE.w * scale); el.height = Math.round(SIZE.h * scale); }
    const key = `${scene.cell}@${scale}`;
    if (key !== groundKey) { ground = scenery(scene.cell, scale); groundKey = key; }
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, el.width, el.height);
    c.drawImage(ground, 0, 0);
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.save();
    c.translate(GROUND.x, GROUND.y);
    c.scale(1, TILT);
    c.strokeStyle = scene.color;
    for (const [i, r] of [RINGS.here, RINGS.nearby].entries()) { c.globalAlpha = 0.5 - i * 0.18; c.lineWidth = 1.5; c.setLineDash(i ? [3, 9] : []); c.beginPath(); c.arc(0, 0, r * GROUND.r, 0, Math.PI * 2); c.stroke(); }
    c.setLineDash([]);
    if (!still.matches) {
      const ping = (t % 3) / 3;
      c.globalAlpha = (1 - ping) * 0.5; c.lineWidth = 3; c.beginPath(); c.arc(0, 0, 20 + ping * GROUND.r * 1.02, 0, Math.PI * 2); c.stroke();
    }
    c.globalAlpha = 1;
    const glow = c.createRadialGradient(0, 0, 4, 0, 0, 92);
    glow.addColorStop(0, `${scene.color}77`); glow.addColorStop(1, `${scene.color}00`);
    c.fillStyle = glow; c.beginPath(); c.arc(0, 0, 92, 0, Math.PI * 2); c.fill();
    c.restore();

    const size = scoutSize(scene.people.length);
    const cast = scene.people.map((p) => {
      const to = place(p.spot);
      const tx = to.left * SIZE.w, ty = to.top * SIZE.h;
      let pos = at.get(p.device);
      if (!pos) { // new here: they walk in from the edge
        const far = Math.hypot(p.spot.x, p.spot.y) || 1;
        pos = still.matches ? { x: tx, y: ty } : { x: GROUND.x + (p.spot.x / far) * 215, y: GROUND.y + (p.spot.y / far) * 215 * TILT };
        at.set(p.device, pos);
      }
      const dx = tx - pos.x, dy = ty - pos.y, d = Math.hypot(dx, dy);
      const stepBy = Math.min(d, still.matches ? d : 2.4);
      if (d > 0.5) { pos.x += (dx / d) * stepBy; pos.y += (dy / d) * stepBy; }
      return { ...p, x: pos.x, y: pos.y, walk: d > 2 ? 1 : 0, size };
    });
    for (const d of at.keys()) if (!scene.people.some((p) => p.device === d)) at.delete(d);
    if (scene.me) cast.push({ ...scene.me, x: GROUND.x, y: GROUND.y + 14, size: Math.max(44, size + 8), me: true });
    cast.sort((a, b) => a.y - b.y);
    for (const p of cast) {
      draw(c, lookOf(p.device), { x: p.x, y: p.y, s: p.size, t: still.matches ? 0 : t, still: still.matches, side: p.side, hat: p.hat, walk: p.walk, faded: p.mood === 'asked' ? 0.75 : 1, lookX: p.me ? 0 : p.x > GROUND.x ? -0.7 : 0.7 });
    }
    c.textAlign = 'center';
    for (const p of cast) {
      if (p.me) continue;
      if (scene.people.length <= 14) {
        c.font = '600 11.5px system-ui, sans-serif';
        const name = p.name.length > 11 ? `${p.name.slice(0, 10)}…` : p.name;
        const w = c.measureText(name).width + 12;
        c.fillStyle = 'rgba(8,20,25,.78)'; c.beginPath(); c.roundRect(p.x - w / 2, p.y + 6, w, 16, 8); c.fill();
        c.fillStyle = '#f4f1e8'; c.fillText(name, p.x, p.y + 18);
      }
      if (p.mood === 'near') continue;
      const hop = p.mood === 'incoming' && !still.matches ? Math.abs(Math.sin(t * 5)) * 5 : 0;
      const by = p.y - p.size - 10 - hop;
      c.fillStyle = p.mood === 'incoming' ? scene.color : '#f4f1e8';
      c.beginPath(); c.roundRect(p.x - 14, by - 10, 28, 20, 9); c.fill();
      c.beginPath(); c.moveTo(p.x - 4, by + 9); c.lineTo(p.x, by + 15); c.lineTo(p.x + 4, by + 9); c.fill();
      c.fillStyle = '#0c1d24';
      if (p.mood === 'asked') { for (const k of [-1, 0, 1]) { c.beginPath(); c.arc(p.x + k * 6, by, 2, 0, Math.PI * 2); c.fill(); } } else { c.font = '16px Lilita, system-ui'; c.fillText(p.mood === 'incoming' ? '!' : '♥', p.x, by + 6); }
    }
  }

  return {
    el,
    update(next) {
      const spots = layout(next.people);
      scene = { ...next, people: next.people.map((p) => ({ ...p, spot: spots.get(p.device) })) };
      if (!raf) raf = requestAnimationFrame(frame);
      return spots;
    },
  };
}
