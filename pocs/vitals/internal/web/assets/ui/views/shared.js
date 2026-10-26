// Small building blocks used by several views.
import { h, s } from "../charts.js";
import { countTo, reduced } from "../motion.js";
import { sparkline } from "../figures.js";

export const section = (title, sub, ...body) => {
  const sec = h("section", "section");
  if (title) sec.append(h("h2", null, title));
  if (sub) sec.append(h("p", "sub", sub));
  if (body.length) {
    const b = h("div", "body");
    b.append(...body);
    sec.append(b);
  }
  return sec;
};

export const tag = (text, cls = "est") => h("span", `tag ${cls}`, text);

// The last value each number showed. A number that is rebuilt with the same value appears as it was, with no
// animation; one that changed eases from its previous value. Nothing counts up from zero more than once.
const shown = new Map();
export function stableNumber(id, node, value, { decimals = 0, ms = 700 } = {}) {
  const prev = shown.get(id);
  if (prev !== undefined) node.dataset.v = String(prev);
  shown.set(id, value);
  countTo(node, value, { decimals, ms });
}

// Holds a slow-moving value steady for ttlMs, so a figure that changes a little every minute is not redrawn every
// few seconds. key identifies the thing and the context it belongs to (for example the day).
const held = new Map();
export function hold(key, value, ttlMs) {
  const h0 = held.get(key);
  const now = Date.now();
  if (h0 && now - h0.t < ttlMs) return h0.v;
  held.set(key, { v: value, t: now });
  return value;
}

// One reading: a label, a big number, a line of context, an optional sparkline.
export function reading({ label, value, unit = "", decimals = 0, context = "", spark = null, sparkColor, dim = false }) {
  const r = h("div", "reading" + (dim ? " dim" : ""));
  r.append(h("div", "k", label));
  const v = h("div", "v");
  const num = h("span");
  if (value == null || Number.isNaN(value)) num.textContent = "none yet";
  else stableNumber(`reading:${label}`, num, value, { decimals });
  v.append(num);
  if (unit && value != null) v.append(h("small", null, unit));
  r.append(v);
  if (context) r.append(h("div", "c", context));
  if (spark && spark.filter((v) => v > 0).length >= 4) { // a trend line needs a few nights; two dots look like noise
    const sp = h("div", "spark");
    r.append(sp);
    requestAnimationFrame(() => sparkline(sp, spark, { color: sparkColor || "var(--ink-2)" }));
  }
  return r;
}

export function how(summary, ...paras) {
  const d = h("details", "how");
  d.append(h("summary", null, summary));
  const inner = h("div", "inner");
  for (const p of paras) inner.append(typeof p === "string" ? h("p", null, p) : p);
  d.append(inner);
  return d;
}

export function empty(title, text, action) {
  const e = h("div", "empty");
  e.append(h("h2", null, title), h("p", null, text));
  if (action) e.append(action);
  return e;
}

export const facts = (rows) => {
  const dl = h("dl", "facts");
  for (const [k, v] of rows) {
    const f = h("div", "fact");
    f.append(h("dt", null, k), h("dd", null, v));
    dl.append(f);
  }
  return dl;
};

export const rangeSwitch = (options, current, onChange) => {
  const seg = h("div", "seg");
  seg.setAttribute("role", "group");
  for (const [key, label] of options) {
    const b = h("button", null, label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(key === current));
    b.addEventListener("click", () => {
      seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", "false"));
      b.setAttribute("aria-pressed", "true");
      onChange(key);
    });
    seg.append(b);
  }
  return seg;
};

export { h, s, reduced };

// Drops the empty days before the first reading, so a trend chart starts where the recording starts.
export const trimLeading = (points) => {
  const i = points.findIndex((p) => p.v > 0);
  return i <= 0 ? points : points.slice(i);
};
