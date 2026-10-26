// Motion is used for two things only: the recording drawing itself once, and the live pulse. Everything else
// that moves answers a tap. All of it is skipped when the person has asked their system for less motion.
const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
export const reduced = () => mq.matches;

const ease = (t) => 1 - Math.pow(1 - t, 3);

// Counts a number up from its previous value (or from zero the first time) to its new one.
export function countTo(node, to, { decimals = 0, ms = 900, suffix = "" } = {}) {
  const fmt = (v) => v.toFixed(decimals) + suffix;
  const from = Number(node.dataset.v ?? 0);
  if (node.dataset.v !== String(to)) node.dataset.v = String(to);
  if (reduced() || !Number.isFinite(to) || from === to) {
    if (node.textContent !== fmt(to)) node.textContent = fmt(to); // no write, no DOM change, when it already shows this
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms);
    node.textContent = fmt(from + (to - from) * ease(k));
    if (k < 1) requestAnimationFrame(step);
    else node.textContent = fmt(to);
  };
  requestAnimationFrame(step);
}

// Runs fn once per key for the life of the page, so an entrance never repeats on a refresh.
const seen = new Set();
export const once = (key, fn) => {
  if (seen.has(key)) return false;
  seen.add(key);
  fn();
  return true;
};
