// The Arena's screen: draws a round and turns taps into shots. The rules are
// in arena-sim.js; this only shows them.
import { FIELD, TICKS_PER_SECOND, ROUND_TICKS, LIVES, COOLDOWN, KINDS, FLARE_RADIUS, newRound, step, multiplier } from './arena-sim.js';
import { draw, lookOf, ZOMBIE_LOOK, hash32 } from './critter.js';
import { play, shake } from './fx.js';
import { tree } from './world.js';

const SIZES = { walker: 156, runner: 132, brute: 225, person: 140 };
// Trees stand round the edge, where they hide nobody for long.
const TREES = [[40, 230, 3], [955, 330, 8], [20, 620, 14], [985, 860, 5], [60, 1130, 11], [930, 1290, 2], [250, 1475, 9], [640, 60, 6], [300, 80, 12], [760, 1490, 4]].sort((a, b) => a[1] - b[1]);
const node = (cls, text = '') => { const n = document.createElement('div'); n.className = cls; n.textContent = text; return n; };

// startRound returns { el, stop }. onEnd gets { score, run, best, kills, saved, lives }.
export function startRound({ seed, me, onEnd, onQuit }) {
  const el = node('arena');
  el.setAttribute('role', 'application');
  el.setAttribute('aria-label', 'Arena. Tap zombies before they reach you. Let people through.');
  const canvas = document.createElement('canvas');
  const hud = node('arena-hud');
  const lives = node('arena-lives'), score = node('arena-score', '0'), clock = node('arena-clock');
  const quit = document.createElement('button');
  quit.className = 'arena-quit';
  quit.type = 'button';
  quit.textContent = '✕';
  quit.setAttribute('aria-label', 'Leave the round');
  const combo = node('arena-combo'), banner = node('arena-banner');
  hud.append(lives, score, clock, quit);
  el.append(canvas, hud, combo, banner);
  const c = canvas.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const s = newRound(seed);
  const run = [];
  let shot = null, raf = 0, last = 0, owed = 0, ready = 3 * TICKS_PER_SECOND, ended = false, jolt = 0;
  let sparks = [], words = [], beam = null, wave = 0;
  let view = { k: 1, ox: 0, oy: 0, w: 0, h: 0, dpr: 1 };

  function fit() {
    const w = el.clientWidth, h = el.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (!w || (w === view.w && h === view.h)) return;
    const k = Math.min(w / FIELD.w, h / FIELD.h);
    view = { k, ox: (w - FIELD.w * k) / 2, oy: (h - FIELD.h * k) / 2, w, h, dpr };
    canvas.width = w * dpr; canvas.height = h * dpr;
  }

  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (ready > 0 || s.over) return;
    const box = canvas.getBoundingClientRect();
    const x = Math.round((e.clientX - box.left - view.ox) / view.k), y = Math.round((e.clientY - box.top - view.oy) / view.k);
    shot = [Math.min(FIELD.w, Math.max(0, x)), Math.min(FIELD.h, Math.max(0, y))];
  });
  quit.addEventListener('click', () => { stop(); onQuit(); });

  function tick() {
    if (ready > 0) {
      if (ready % TICKS_PER_SECOND === 0) { banner.textContent = String(ready / TICKS_PER_SECOND); play('tap'); }
      if (--ready === 0) banner.textContent = '';
      return;
    }
    let use = null;
    if (shot && s.tick - s.lastShot >= COOLDOWN) { use = shot; shot = null; run.push(s.tick, use[0], use[1]); beam = { x: use[0], y: use[1], left: 4 }; play('shot'); }
    step(s, use);
    for (const e of s.events) show(e);
    if (s.over) finish();
  }

  function burst(x, y, color, n, power = 9) {
    for (let i = 0; i < (calm ? 0 : n); i++) { const a = Math.random() * 6.283, v = power * (0.4 + Math.random()); sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: 5 + Math.random() * 9, life: 1, color }); }
  }
  const say = (x, y, text, color) => words.push({ x, y, text, color, life: 1 });

  function show(e) {
    if (e.t === 'kill') { burst(e.x, e.y, '#b5f23d', 14); say(e.x, e.y - 40, `+${e.points}`, '#fff'); play('kill', s.combo); shake(12); }
    else if (e.t === 'hurt') { burst(e.x, e.y, '#dff7a0', 5); play('hurt'); }
    else if (e.t === 'saved') { burst(FIELD.cx, FIELD.cy - 40, '#4cc9f0', 12); say(FIELD.cx, FIELD.cy - 110, `Saved +${e.points}`, '#4cc9f0'); play('saved'); }
    else if (e.t === 'oops') { say(e.x, e.y - 40, 'Not them! −20', '#ff8a5c'); play('oops'); shake(80); }
    else if (e.t === 'miss') { play('miss'); say(e.x, e.y, 'miss', 'rgba(255,255,255,.55)'); }
    else if (e.t === 'flare') { wave = 1; play('flare'); shake([20, 30, 60]); }
    else if (e.t === 'bitten') { jolt = calm ? 0 : 1; el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); burst(FIELD.cx, FIELD.cy, '#e8574f', 18, 13); play('bitten'); shake(160); }
  }

  function finish() {
    if (ended) return;
    ended = true;
    banner.textContent = s.lives > 0 ? 'Survived!' : 'Overrun';
    play(s.lives > 0 ? 'good' : 'over');
    setTimeout(() => { if (!raf) return; stop(); onEnd({ seed: s.seed, score: s.score, run, best: s.best, kills: s.kills, saved: s.saved, lives: s.lives }); }, 1300);
  }

  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (document.hidden) { last = now; return; } // put away: the round waits
    owed = Math.min(owed + (now - (last || now)), 200);
    last = now;
    while (owed >= 1000 / TICKS_PER_SECOND) { owed -= 1000 / TICKS_PER_SECOND; if (!ended) tick(); }
    fit();
    paint(now / 1000, owed * TICKS_PER_SECOND / 1000);
  }

  function paint(t, part) {
    const { k, ox, oy, w, h, dpr } = view;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.fillStyle = '#0c1d24';
    c.fillRect(0, 0, w, h);
    const sx = jolt ? Math.sin(t * 70) * 9 * jolt : 0;
    jolt = Math.max(0, jolt - 0.05);
    c.translate(ox + sx, oy);
    c.scale(k, k);
    const g = c.createRadialGradient(FIELD.cx, FIELD.cy, 60, FIELD.cx, FIELD.cy, 880);
    g.addColorStop(0, '#3a7a72'); g.addColorStop(0.35, '#1f5157'); g.addColorStop(1, '#0c1d24');
    c.fillStyle = g;
    c.fillRect(-ox / k, -oy / k, w / k, h / k);
    c.fillStyle = 'rgba(160,220,200,.10)';
    for (let i = 0; i < 70; i++) { const n = hash32(`g${i}`); c.beginPath(); c.ellipse(n % 1000, (n >>> 10) % 1500, 6 + (n % 9), 4, 0, 0, 6.283); c.fill(); }
    for (const [x, y, n] of TREES) tree(c, x, y, 3.1 + (n % 10) / 9, (n % 7) / 7);
    const lamp = c.createRadialGradient(FIELD.cx, FIELD.cy, 20, FIELD.cx, FIELD.cy, 330);
    lamp.addColorStop(0, 'rgba(255,226,150,.55)'); lamp.addColorStop(1, 'rgba(255,226,150,0)');
    c.fillStyle = lamp; c.beginPath(); c.arc(FIELD.cx, FIELD.cy, 330, 0, 6.283); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.10)'; c.lineWidth = 3; c.setLineDash([4, 22]);
    c.beginPath(); c.arc(FIELD.cx, FIELD.cy, FLARE_RADIUS, 0, 6.283); c.stroke(); c.setLineDash([]);

    if (wave > 0) { c.globalAlpha = wave; c.strokeStyle = '#ffe9a8'; c.lineWidth = 26 * wave; c.beginPath(); c.arc(FIELD.cx, FIELD.cy, FLARE_RADIUS * (1.05 - wave), 0, 6.283); c.stroke(); c.globalAlpha = 1; wave = Math.max(0, wave - 0.045); }

    const cast = s.ents.map((e) => ({ ...e, x: e.x + e.vx * part, y: e.y + e.vy * part }));
    cast.push({ me: true, x: FIELD.cx, y: FIELD.cy });
    cast.sort((a, b) => a.y - b.y);
    for (const e of cast) {
      if (e.me) { draw(c, lookOf(me.device), { x: e.x, y: e.y + 66, s: 172, t, hat: me.hat }); continue; } // never shown as a zombie here: they'd look like a target
      if (e.kind === 'flare') {
        const left = 1 - (s.tick - e.born) / KINDS.flare.lasts;
        c.globalAlpha = left < 0.3 && Math.floor(t * 10) % 2 ? 0.4 : 1;
        c.fillStyle = 'rgba(255,220,120,.25)'; c.beginPath(); c.arc(e.x, e.y, 66 + Math.sin(t * 8) * 8, 0, 6.283); c.fill();
        c.fillStyle = '#e8574f'; c.beginPath(); c.roundRect(e.x - 15, e.y - 30, 30, 64, 9); c.fill();
        c.fillStyle = '#ffe9a8'; c.beginPath(); c.arc(e.x, e.y - 36, 17 + Math.sin(t * 20) * 4, 0, 6.283); c.fill();
        c.globalAlpha = 1;
        continue;
      }
      const size = SIZES[e.kind], person = e.kind === 'person';
      draw(c, person ? lookOf(`person${e.id}`) : ZOMBIE_LOOK, { x: e.x, y: e.y + size * 0.42, s: size, t: t + e.id, side: person ? 'human' : 'zombie', walk: 1, reach: person ? 0 : 1, lookX: e.vx > 0 ? 1 : -1 });
      if (person) { c.font = '26px Lilita, system-ui'; c.textAlign = 'center'; c.fillStyle = '#4cc9f0'; c.fillText('help!', e.x, e.y - size * 0.62); }
      if (e.kind === 'brute') { for (let i = 0; i < KINDS.brute.hp; i++) { c.fillStyle = i < e.hp ? '#b5f23d' : 'rgba(255,255,255,.25)'; c.fillRect(e.x - 42 + i * 30, e.y - size * 0.62, 24, 8); } }
    }
    if (beam) { c.strokeStyle = '#ffe9a8'; c.globalAlpha = beam.left / 4; c.lineWidth = 9; c.lineCap = 'round'; c.beginPath(); c.moveTo(FIELD.cx, FIELD.cy - 30); c.lineTo(beam.x, beam.y); c.stroke(); c.lineWidth = 5; c.beginPath(); c.arc(beam.x, beam.y, 34 - beam.left * 5, 0, 6.283); c.stroke(); c.globalAlpha = 1; if (--beam.left <= 0) beam = null; }
    for (const p of sparks) { p.x += p.vx; p.y += p.vy; p.vx *= 0.93; p.vy *= 0.93; p.life -= 0.035; c.globalAlpha = Math.max(0, p.life); c.fillStyle = p.color; c.beginPath(); c.arc(p.x, p.y, p.r * Math.max(0, p.life), 0, 6.283); c.fill(); }
    sparks = sparks.filter((p) => p.life > 0);
    c.font = '44px Lilita, system-ui'; c.textAlign = 'center';
    for (const p of words) { p.y -= 2.2; p.life -= 0.022; c.globalAlpha = Math.max(0, p.life); c.fillStyle = p.color; c.fillText(p.text, p.x, p.y); }
    words = words.filter((p) => p.life > 0);
    c.globalAlpha = 1;

    const put = (n, text) => { if (n.textContent !== text) n.textContent = text; };
    put(score, String(s.score));
    put(lives, '♥'.repeat(Math.max(0, s.lives)) + '♡'.repeat(LIVES - Math.max(0, s.lives)));
    put(clock, `${Math.ceil((ROUND_TICKS - s.tick) / TICKS_PER_SECOND)}s`);
    put(combo, s.combo >= 6 ? `×${multiplier(s.combo)}` : '');
  }

  function stop() { cancelAnimationFrame(raf); raf = 0; }
  raf = requestAnimationFrame(frame);
  return { el, stop };
}
