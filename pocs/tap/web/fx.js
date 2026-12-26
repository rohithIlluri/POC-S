// Sounds, made on the spot with an oscillator, so there is nothing to
// download. They play only after a tap, as browsers require, and one switch
// turns them all off.
const KEY = 'tap.sound';
export const soundOn = () => localStorage.getItem(KEY) !== 'off';
export function setSound(on) { if (on) localStorage.removeItem(KEY); else localStorage.setItem(KEY, 'off'); }

let ctx = null, out = null;
function audio() {
  if (!soundOn() || !globalThis.AudioContext) return null;
  if (!ctx) {
    if (!navigator.userActivation?.hasBeenActive && navigator.userActivation) return null; // too early: the browser would refuse and complain
    ctx = new AudioContext();
    out = ctx.createGain();
    out.gain.value = 0.16;
    out.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

// note: from one pitch to another, for a while, starting later if asked.
function note(type, from, to, secs, { at = 0, loud = 1 } = {}) {
  const a = audio();
  if (!a) return;
  const t = a.currentTime + at;
  const osc = a.createOscillator(), g = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + secs);
  g.gain.setValueAtTime(loud, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + secs);
  osc.connect(g).connect(out);
  osc.start(t);
  osc.stop(t + secs + 0.02);
}
const tune = (type, notes, each) => notes.forEach((f, i) => note(type, f, f, each * 1.6, { at: i * each, loud: 0.7 }));

const SOUNDS = {
  tap: () => note('triangle', 520, 700, 0.06, { loud: 0.5 }),
  shot: () => note('square', 900, 180, 0.07, { loud: 0.4 }),
  kill: (combo = 0) => note('triangle', 300 + Math.min(combo, 30) * 22, 640 + Math.min(combo, 30) * 30, 0.1),
  hurt: () => note('square', 240, 150, 0.08, { loud: 0.5 }),
  miss: () => note('sine', 200, 120, 0.09, { loud: 0.6 }),
  saved: () => tune('triangle', [660, 990], 0.07),
  oops: () => note('sawtooth', 300, 90, 0.25, { loud: 0.5 }),
  bitten: () => note('sawtooth', 180, 45, 0.4),
  flare: () => { note('sine', 200, 1400, 0.35); note('square', 90, 40, 0.4, { loud: 0.4 }); },
  request: () => tune('triangle', [587, 784, 988], 0.09),
  good: () => tune('triangle', [523, 659, 784, 1047], 0.09),
  bad: () => tune('sawtooth', [330, 277, 220], 0.13),
  over: () => tune('triangle', [784, 659, 523], 0.12),
};
export function play(name, arg) {
  try { SOUNDS[name]?.(arg); } catch { /* sound is never worth an error */ }
}
export function shake(pattern) { if (soundOn()) navigator.vibrate?.(pattern); }
