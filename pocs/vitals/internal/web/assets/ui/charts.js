// Chart primitives and the "recording": several channels (heart rate, movement, temperature, sleep stages...)
// drawn on one shared time axis, with one cursor that reads every channel at once. Charts are drawn at their real
// pixel size (and redrawn on resize), so text and strokes are never stretched.
import { clock, hourLabel, dayName, n0 } from "./format.js";
import { reduced } from "./motion.js";

export const NS = "http://www.w3.org/2000/svg";

export function s(tag, attrs = {}, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) e.setAttribute(k, attrs[k]);
  for (const kid of kids) if (kid != null) e.append(kid);
  return e;
}
export function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

export function scale(d0, d1, r0, r1) {
  const span = d1 - d0 || 1;
  const f = (v) => r0 + ((v - d0) / span) * (r1 - r0);
  f.invert = (p) => d0 + ((p - r0) / (r1 - r0 || 1)) * span;
  return f;
}

// "Nice" round tick values between lo and hi.
export function niceTicks(lo, hi, count = 4) {
  const span = hi - lo;
  if (!(span > 0)) return [lo];
  const raw = span / count, mag = Math.pow(10, Math.floor(Math.log10(raw))), err = raw / mag;
  const step = (err >= 5 ? 10 : err >= 2.2 ? 5 : err >= 1.2 ? 2 : 1) * mag;
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

const STEPS = [10, 15, 30, 60, 120, 180, 240, 360, 720, 1440].map((m) => m * 60000);
// Clock-aligned ticks (on the local hour grid) spaced at least minPx apart.
export function timeTicks(t0, t1, width, minPx = 64) {
  const span = t1 - t0;
  const step = STEPS.find((st) => (width * st) / span >= minPx) || STEPS[STEPS.length - 1];
  const off = new Date(t0).getTimezoneOffset() * 60000;
  const out = [];
  for (let t = Math.ceil((t0 - off) / step) * step + off; t < t1; t += step) out.push({ t, step });
  return out;
}

// Binary search: index of the sample whose time is closest to t.
export function nearest(ts, t) {
  let lo = 0, hi = ts.length - 1;
  if (hi < 0) return -1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ts[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && Math.abs(ts[lo - 1] - t) <= Math.abs(ts[lo] - t) ? lo - 1 : lo;
}

// An SVG path through (t, v) pairs that lifts the pen across gaps and across values that are not readings.
export function linePath(ts, vs, x, y, gapMs, valid = (v) => v > 0) {
  let d = "", pen = false, prev = null;
  for (let i = 0; i < ts.length; i++) {
    if (!valid(vs[i])) { pen = false; continue; }
    if (prev !== null && ts[i] - prev > gapMs) pen = false;
    d += `${pen ? "L" : "M"}${x(ts[i]).toFixed(1)},${y(vs[i]).toFixed(1)}`;
    pen = true;
    prev = ts[i];
  }
  return d;
}

// A filled band between lo and hi, broken at gaps.
export function bandPath(ts, lo, hi, x, y, gapMs) {
  let d = "";
  let seg = [];
  const flush = () => {
    if (seg.length > 1) {
      d += "M" + seg.map((i) => `${x(ts[i]).toFixed(1)},${y(hi[i]).toFixed(1)}`).join("L");
      d += "L" + seg.slice().reverse().map((i) => `${x(ts[i]).toFixed(1)},${y(lo[i]).toFixed(1)}`).join("L") + "Z";
    }
    seg = [];
  };
  for (let i = 0; i < ts.length; i++) {
    if (!(hi[i] > 0) || !(lo[i] > 0)) { flush(); continue; }
    if (seg.length && ts[i] - ts[seg[seg.length - 1]] > gapMs) flush();
    seg.push(i);
  }
  flush();
  return d;
}

// Stretches of time inside the data where the band recorded nothing: off the wrist, a flat battery, or not yet
// downloaded. Time before the first reading or after the last is not a gap, it is just outside the recording.
export function findGaps(ts, stepMs, minMs = 120000) {
  const gaps = [];
  for (let i = 0; i < ts.length - 1; i++) {
    const a = ts[i] + stepMs, b = ts[i + 1];
    if (b - a >= Math.max(minMs, stepMs)) gaps.push([a, b]);
  }
  return gaps;
}

let uid = 0;

// recording(host, { t0, t1, channels, gaps, onCursor, animate })
//   channel: { id, label, height, draw(ctx), read(t) -> string }
//   ctx:     { g, x, w, h, t0, t1 }  (g is the group to draw into)
export function recording(host, opts) {
  const id = ++uid;
  let o = { ...opts };
  let body = null, plotW = 0, ro = null, lastW = 0;
  const outputs = {};
  const cursors = [];

  const render = (animate) => {
    body = h("div", "rec-body");
    for (const ch of o.channels) {
      const row = h("div", "ch");
      const label = h("div", "ch-label");
      const out = h("output");
      out.setAttribute("aria-live", "off");
      outputs[ch.id] = out;
      if (ch.rowLabels) { // a channel with named rows (the hypnogram) puts the names in the label column, beside its rows
        label.classList.add("rows");
        label.style.height = `${ch.height}px`;
        ch.rowLabels.forEach((nm, ri) => {
          const sp = h("span", null, nm);
          sp.style.top = `${((ri + 0.5) / ch.rowLabels.length) * 100}%`;
          label.append(sp);
        });
        label.append(out);
      } else label.append(h("b", null, ch.label), out);
      label.setAttribute("aria-label", ch.label);
      row.append(label, h("div", "ch-plot"));
      row.dataset.ch = ch.id;
      body.append(row);
    }
    const axisRow = h("div", "axis-row");
    axisRow.append(h("div"), h("div", "ch-plot"));
    body.append(axisRow);
    host.replaceChildren(body);

    const first = body.querySelector(".ch-plot");
    plotW = Math.max(120, Math.floor(first.getBoundingClientRect().width));
    lastW = plotW;
    const x = scale(o.t0, o.t1, 0, plotW);
    const compact = plotW < 520;
    const ticks = timeTicks(o.t0, o.t1, plotW, compact ? 46 : 70);
    cursors.length = 0;
    const reveals = [];

    o.channels.forEach((ch, i) => {
      const row = body.children[i];
      const plot = row.querySelector(".ch-plot");
      const svg = s("svg", { width: plotW, height: ch.height, viewBox: `0 0 ${plotW} ${ch.height}`, role: "img", "aria-label": ch.label });
      const clipId = `clip-${id}-${i}`;
      const clipRect = s("rect", { x: 0, y: -6, width: plotW, height: ch.height + 12 });
      svg.append(s("defs", {}, s("clipPath", { id: clipId }, clipRect)));
      const grid = s("g");
      for (const tk of ticks) grid.append(s("line", { class: "gridline", x1: Math.round(x(tk.t)) + 0.5, x2: Math.round(x(tk.t)) + 0.5, y1: 0, y2: ch.height }));
      svg.append(grid);
      for (const [a, b] of o.gaps || []) {
        const xa = Math.max(0, x(a)), xb = Math.min(plotW, x(b));
        if (xb > xa) svg.append(s("rect", { x: xa, y: 0, width: xb - xa, height: ch.height, fill: "var(--gap)", opacity: 0.28 }));
      }
      const g = s("g", { "clip-path": `url(#${clipId})` });
      svg.append(g);
      ch.draw({ g, svg, x, w: plotW, h: ch.height, t0: o.t0, t1: o.t1 });
      const cur = s("line", { class: "cursor", x1: 0, x2: 0, y1: 0, y2: ch.height });
      cursors.push(cur);
      svg.append(cur);
      plot.append(svg);
      reveals.push(clipRect);
    });

    // time axis
    const axisPlot = axisRow.querySelector(".ch-plot");
    const axis = s("svg", { width: plotW, height: 26, viewBox: `0 0 ${plotW} 26` });
    for (const tk of ticks) {
      const px = x(tk.t);
      if (px < 14 || px > plotW - 14) continue;
      const midnight = new Date(tk.t).getHours() === 0 && new Date(tk.t).getMinutes() === 0;
      const label = tk.step >= 3600000 ? hourLabel(tk.t, compact) : clock(tk.t);
      const t = s("text", { class: "ax", x: px, y: 16, "text-anchor": "middle" });
      t.textContent = midnight && tk.step >= 3600000 ? new Date(tk.t).toLocaleDateString([], { weekday: "short" }) : label;
      axis.append(t);
    }
    const stamp = h("div", "cursor-time");
    axisPlot.append(axis, stamp);

    // one cursor reads every channel
    const move = (ev) => {
      const r = first.getBoundingClientRect();
      const px = Math.max(0, Math.min(plotW, ev.clientX - r.left));
      const t = x.invert(px);
      body.dataset.hover = "1";
      for (const c of cursors) { c.setAttribute("x1", px); c.setAttribute("x2", px); }
      for (const ch of o.channels) outputs[ch.id].textContent = ch.read ? ch.read(t) || "" : "";
      stamp.textContent = clock(t) + (new Date(t).toDateString() !== new Date(o.t1 - 1).toDateString() ? " " + dayName(t).split(",")[0] : "");
      stamp.style.left = `${px}px`;
      stamp.style.opacity = 1;
      if (o.onCursor) o.onCursor(t);
    };
    const leave = () => {
      delete body.dataset.hover;
      stamp.style.opacity = 0;
      for (const ch of o.channels) outputs[ch.id].textContent = "";
      if (o.onCursor) o.onCursor(null);
    };
    body.addEventListener("pointermove", (ev) => { if (ev.target.closest(".ch-plot")) move(ev); });
    body.addEventListener("pointerleave", leave);
    // The same reading from the keyboard: focus the recording, then Left and Right move the cursor, Escape clears it.
    body.tabIndex = 0;
    body.setAttribute("aria-label", "Recording. Use the left and right arrow keys to read every channel at one moment.");
    let kt = null;
    body.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { kt = null; leave(); return; }
      if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight" && ev.key !== "Home" && ev.key !== "End") return;
      ev.preventDefault();
      const stepMs = (o.t1 - o.t0) / 60;
      kt = ev.key === "Home" ? o.t0 : ev.key === "End" ? o.t1 : (kt === null ? (o.t0 + o.t1) / 2 : kt) + (ev.key === "ArrowRight" ? stepMs : -stepMs);
      kt = Math.max(o.t0, Math.min(o.t1, kt));
      const r = first.getBoundingClientRect();
      move({ clientX: r.left + x(kt) });
    });
    body.addEventListener("pointerdown", (ev) => { if (ev.target.closest(".ch-plot")) move(ev); });

    // the recording writes itself, left to right, once
    if (animate && !reduced() && reveals.length && reveals[0].animate) {
      const dur = 1500;
      for (const r of reveals) {
        r.setAttribute("width", 0);
        r.animate([{ width: "0px" }, { width: `${plotW}px` }], { duration: dur, easing: "cubic-bezier(.35,.55,.2,1)", fill: "forwards" });
      }
      const rows = body.querySelectorAll(".ch-plot");
      const pen = h("div", "penline");
      const left = rows[0].offsetLeft;
      pen.style.left = `${left}px`;
      pen.style.height = `${body.getBoundingClientRect().height - 26}px`;
      body.append(pen);
      // The pen travels exactly with the reveal (same duration, same easing), then fades out in the extra 160 ms.
      const travel = pen.animate([{ transform: "translateX(0)" }, { transform: `translateX(${plotW}px)` }], { duration: dur, easing: "cubic-bezier(.35,.55,.2,1)", fill: "forwards" });
      pen.animate([{ opacity: 1 }, { opacity: 1, offset: 0.97 }, { opacity: 0 }], { duration: dur + 220, fill: "forwards" });
      travel.onfinish = () => setTimeout(() => pen.remove(), 240);
    }
  };

  render(opts.animate !== false);
  ro = new ResizeObserver(() => {
    const w = Math.floor(host.querySelector(".ch-plot")?.getBoundingClientRect().width || 0);
    if (w && Math.abs(w - lastW) > 2) render(false);
  });
  ro.observe(host);
  return {
    update(next) { o = { ...o, ...next }; render(false); },
    destroy() { ro.disconnect(); host.replaceChildren(); },
  };
}

// ---- channel kinds -------------------------------------------------------------------------------------------

const yPad = (lo, hi, pad, round) => [Math.floor((lo - pad) / round) * round, Math.ceil((hi + pad) / round) * round];

// Heart rate: a line through the mean with the step's min and max as a soft band behind it.
export function heartChannel(sig, { height = 120 } = {}) {
  const stepMs = sig.step * 1000;
  const valid = sig.hr.filter((v) => v > 0);
  const lo = valid.length ? Math.min(...sig.hr_min.filter((v) => v > 0)) : 50;
  const hi = valid.length ? Math.max(...sig.hr_max) : 100;
  const [y0, y1] = yPad(lo, hi, 4, 10);
  return {
    id: "hr", label: "Heart rate", height,
    draw({ g, x, w, h: ht }) {
      const y = scale(y0, y1, ht - 6, 6);
      for (const tk of niceTicks(y0, y1, 3)) {
        g.append(s("line", { class: "gridline", x1: 0, x2: w, y1: Math.round(y(tk)) + 0.5, y2: Math.round(y(tk)) + 0.5 }));
        const t = s("text", { class: "ax", x: 4, y: y(tk) - 3 });
        t.textContent = tk;
        g.append(t);
      }
      const gap = stepMs * 2.5;
      g.append(s("path", { class: "band-hr", d: bandPath(sig.t, sig.hr_min, sig.hr_max, x, y, gap) }));
      g.append(s("path", { class: "trace-hr", d: linePath(sig.t, sig.hr, x, y, gap) }));
    },
    read(t) {
      const i = nearest(sig.t, t);
      if (i < 0 || Math.abs(sig.t[i] - t) > stepMs * 2 || !(sig.hr[i] > 0)) return "";
      return `${Math.round(sig.hr[i])} bpm`;
    },
  };
}

// Movement: bars, square-rooted so quiet sleep and a walk both show.
export function moveChannel(sig, { height = 56 } = {}) {
  const stepMs = sig.step * 1000;
  return {
    id: "move", label: "Movement", height,
    draw({ g, x, h: ht }) {
      for (let i = 0; i < sig.t.length; i++) {
        const v = Math.min(1, Math.sqrt(Math.max(0, sig.move[i]) / 0.8));
        const bw = Math.max(1, x(sig.t[i] + stepMs) - x(sig.t[i]) - 0.6);
        const bh = Math.max(1, v * (ht - 6));
        g.append(s("rect", { class: "bar-move", x: x(sig.t[i]), y: ht - 2 - bh, width: bw, height: bh, rx: 0.8, opacity: sig.move[i] > 0.03 ? 0.95 : 0.5 }));
      }
    },
    read(t) {
      const i = nearest(sig.t, t);
      if (i < 0 || Math.abs(sig.t[i] - t) > stepMs * 2) return "";
      return sig.move[i] > 0.03 ? "moving" : "still";
    },
  };
}

// Skin temperature: a line on a tight scale, because it only ever moves a few degrees.
export function tempChannel(sig, { height = 70 } = {}) {
  const stepMs = sig.step * 1000;
  const valid = sig.temp.filter((v) => v > 0);
  const lo = valid.length ? Math.min(...valid) : 30, hi = valid.length ? Math.max(...valid) : 35;
  const span = Math.max(2, hi - lo);
  const mid = (lo + hi) / 2;
  const y0 = mid - span / 2 - 0.3, y1 = mid + span / 2 + 0.3;
  return {
    id: "temp", label: "Skin temperature", height,
    draw({ g, x, w, h: ht }) {
      const y = scale(y0, y1, ht - 6, 6);
      for (const tk of niceTicks(y0, y1, ht > 120 ? 4 : 2)) {
        const t = s("text", { class: "ax", x: 4, y: y(tk) - 3 });
        t.textContent = `${tk}°`;
        g.append(s("line", { class: "gridline", x1: 0, x2: w, y1: Math.round(y(tk)) + 0.5, y2: Math.round(y(tk)) + 0.5 }), t);
      }
      g.append(s("path", { class: "trace-temp", d: linePath(sig.t, sig.temp, x, y, stepMs * 2.5, (v) => v > 0) }));
    },
    read(t) {
      const i = nearest(sig.t, t);
      if (i < 0 || Math.abs(sig.t[i] - t) > stepMs * 2 || !(sig.temp[i] > 0)) return "";
      return `${sig.temp[i].toFixed(1)} °C`;
    },
  };
}

// How much beat-to-beat data the band sent: it withholds it when the signal is poor, which is most of the day.
export function beatChannel(sig, { height = 40 } = {}) {
  const stepMs = sig.step * 1000;
  const cov = sig.t.map((_, i) => (sig.hr[i] > 0 ? Math.min(1, sig.rr[i] / Math.max(1, (sig.hr[i] / 60) * sig.step)) : 0));
  return {
    id: "beats", label: "Beat data", height,
    draw({ g, x, h: ht }) {
      for (let i = 0; i < sig.t.length; i++) {
        if (cov[i] <= 0.02) continue;
        const bw = Math.max(1, x(sig.t[i] + stepMs) - x(sig.t[i]) - 0.6);
        const bh = Math.max(1.5, cov[i] * (ht - 6));
        g.append(s("rect", { x: x(sig.t[i]), y: ht - 2 - bh, width: bw, height: bh, rx: 0.8, fill: "var(--resp)", opacity: 0.85 }));
      }
    },
    read(t) {
      const i = nearest(sig.t, t);
      if (i < 0 || Math.abs(sig.t[i] - t) > stepMs * 2) return "";
      return `${Math.round(cov[i] * 100)}% of beats`;
    },
  };
}

export const STAGE_COLOR = { wake: "var(--st-wake)", rem: "var(--st-rem)", light: "var(--st-light)", deep: "var(--st-deep)" };
export const STAGE_NAME = { wake: "Awake", rem: "REM", light: "Light", deep: "Deep" };
const STAGE_ROW = { wake: 0, rem: 1, light: 2, deep: 3 };
const BIN = 5 * 60000;

// Sleep stages as a stepped hypnogram at 5-minute resolution (the totals still count every 30-second epoch).
export function binStages(runs, t0, t1, binMs = BIN) {
  const n = Math.max(1, Math.ceil((t1 - t0) / binMs));
  const bins = Array.from({ length: n }, () => ({ wake: 0, rem: 0, light: 0, deep: 0, c: 0, w: 0 }));
  for (const r of runs) {
    if (!(r.stage in STAGE_ROW)) continue;
    let a = Math.max(t0, Date.parse(r.start));
    const b = Math.min(t1, Date.parse(r.end));
    while (a < b) {
      const i = Math.min(n - 1, Math.floor((a - t0) / binMs));
      const edge = Math.min(b, t0 + (i + 1) * binMs);
      bins[i][r.stage] += edge - a;
      bins[i].c += r.confidence * (edge - a);
      bins[i].w += edge - a;
      a = edge;
    }
  }
  const segs = [];
  bins.forEach((bn, i) => {
    let best = null, bv = 0;
    for (const k of ["wake", "rem", "light", "deep"]) if (bn[k] > bv) { best = k; bv = bn[k]; }
    if (!best) return;
    const conf = bn.c / bn.w, last = segs[segs.length - 1];
    if (last && last.stage === best && last.end === i) { last.end = i + 1; last.c += conf; last.n++; }
    else segs.push({ stage: best, start: i, end: i + 1, c: conf, n: 1 });
  });
  return { segs, n, binMs, t0 };
}

export function stageChannel(runs, { height = 108 } = {}) {
  return {
    id: "stage", label: "Sleep stage", height, rowLabels: ["Awake", "REM", "Light", "Deep"],
    draw({ g, x, w, h: ht, t0, t1 }) {
      const rowH = ht / 4;
      for (let r = 0; r < 4; r++) g.append(s("line", { class: "gridline", x1: 0, x2: w, y1: Math.round(r * rowH + rowH / 2) + 0.5, y2: Math.round(r * rowH + rowH / 2) + 0.5 }));
      const { segs, binMs } = binStages(runs, t0, t1);
      const cy = (k) => STAGE_ROW[k] * rowH + rowH / 2;
      segs.forEach((sg, i) => {
        const nx = segs[i + 1];
        if (nx && nx.start === sg.end) {
          const xe = x(t0 + sg.end * binMs);
          g.append(s("line", { x1: xe, x2: xe, y1: cy(sg.stage), y2: cy(nx.stage), stroke: "var(--ink-2)", "stroke-width": 1, opacity: 0.45 }));
        }
      });
      segs.forEach((sg) => {
        const a = x(t0 + sg.start * binMs), b = x(Math.min(t1, t0 + sg.end * binMs));
        const rect = s("rect", { x: a, y: cy(sg.stage) - 5, width: Math.max(1.5, b - a), height: 10, rx: 3, fill: STAGE_COLOR[sg.stage], opacity: sg.c / sg.n < 0.55 ? 0.55 : 1 });
        const tip = s("title");
        tip.textContent = `${STAGE_NAME[sg.stage]} ${clock(t0 + sg.start * binMs)} to ${clock(Math.min(t1, t0 + sg.end * binMs))}, confidence ${Math.round((sg.c / sg.n) * 100)}%`;
        rect.append(tip);
        g.append(rect);
      });
    },
    read(t) {
      for (const r of runs) {
        if (t >= Date.parse(r.start) && t < Date.parse(r.end)) return STAGE_NAME[r.stage] || "";
      }
      return "";
    },
  };
}

// A thin ribbon showing when the band was worn and recording, with the strap's own (motion-only) sleep state.
export function wearChannel(sig, { height = 22 } = {}) {
  const stepMs = sig.step * 1000;
  return {
    id: "wear", label: "Recording", height,
    draw({ g, x, h: ht }) {
      for (let i = 0; i < sig.t.length; i++) {
        const bw = Math.max(1, x(sig.t[i] + stepMs) - x(sig.t[i]) + 0.4);
        g.append(s("rect", { x: x(sig.t[i]), y: 4, width: bw, height: ht - 8, fill: "var(--ok)", opacity: 0.55 }));
      }
    },
    read(t) {
      const i = nearest(sig.t, t);
      return i >= 0 && Math.abs(sig.t[i] - t) <= stepMs * 2 ? "recording" : "not recorded";
    },
  };
}

export { n0 };
