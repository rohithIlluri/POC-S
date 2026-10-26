// Figures that are not recordings: sparklines, donut, stacked hours, beat-to-beat plot, zone bars, gauge.
// Each is drawn at the real width of its container and redrawn when that changes.
import { s, h, scale, niceTicks, STAGE_COLOR, STAGE_NAME } from "./charts.js";
import { hourLabel, hm } from "./format.js";
import { reduced } from "./motion.js";

function fit(host, draw) {
  host._ro?.disconnect();
  let w = 0;
  const run = () => {
    const nw = Math.floor(host.getBoundingClientRect().width);
    if (nw && Math.abs(nw - w) > 1) {
      const first = w === 0;
      w = nw;
      draw(nw, first);
    }
  };
  run();
  host._ro = new ResizeObserver(run);
  host._ro.observe(host);
}

// A small line with its last value marked. values: numbers, with 0 or null meaning no reading.
export function sparkline(host, values, { color = "var(--ink-2)", height = 34, band = null } = {}) {
  fit(host, (w) => {
    const pts = values.map((v, i) => [i, v]).filter(([, v]) => v > 0);
    const svg = s("svg", { width: w, height, viewBox: `0 0 ${w} ${height}`, "aria-hidden": "true" });
    if (pts.length < 2) {
      svg.append(s("line", { x1: 0, x2: w, y1: height / 2, y2: height / 2, stroke: "var(--line)", "stroke-dasharray": "2 4" }));
      if (pts.length === 1) svg.append(s("circle", { cx: w - 4, cy: height / 2, r: 3.2, fill: color }));
      host.replaceChildren(svg);
      return;
    }
    const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
    const x = scale(0, values.length - 1, 3, w - 6), y = scale(lo, hi === lo ? lo + 1 : hi, height - 5, 5);
    if (band) svg.append(s("rect", { x: 0, width: w, y: y(band[1]), height: Math.max(2, y(band[0]) - y(band[1])), fill: color, opacity: 0.1, rx: 3 }));
    svg.append(s("path", { d: pts.map(([i, v], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(""), fill: "none", stroke: color, "stroke-width": 1.7, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    const last = pts[pts.length - 1];
    svg.append(s("circle", { cx: x(last[0]), cy: y(last[1]), r: 3.2, fill: color }));
    host.replaceChildren(svg);
  });
}

// rows: [[stage, minutes], ...]; total: the time they share (time in bed).
export function donut(host, rows, total, { size = 150, top = "", bottom = "", animate = true } = {}) {
  const R = 38, C = 2 * Math.PI * R;
  const svg = s("svg", { viewBox: "0 0 100 100", width: size, height: size, "aria-hidden": "true" });
  svg.style.transform = "rotate(-90deg)";
  svg.append(s("circle", { cx: 50, cy: 50, r: R, fill: "none", stroke: "var(--line-2)", "stroke-width": 14 }));
  let off = 0;
  const arcs = [];
  for (const [k, min] of rows) {
    const len = (min / total) * C;
    if (len <= 0.3) continue;
    const arc = s("circle", { cx: 50, cy: 50, r: R, fill: "none", stroke: STAGE_COLOR[k], "stroke-width": 14, "stroke-dasharray": `${Math.max(0, len - 0.7)} ${C}`, "stroke-dashoffset": -off });
    svg.append(arc);
    arcs.push([arc, len, off]);
    off += len;
  }
  const mid = h("div", "donut-mid");
  mid.append(h("b", null, top), h("span", null, bottom));
  const wrap = h("div", "donut-ring");
  wrap.style.width = wrap.style.height = `${size}px`;
  wrap.append(svg, mid);
  host.replaceChildren(wrap);
  if (!reduced() && animate) {
    arcs.forEach(([arc, len, o], i) => {
      arc.animate([{ strokeDasharray: `0 ${C}` }, { strokeDasharray: `${Math.max(0, len - 0.7)} ${C}` }], { duration: 900, delay: 120 * i, easing: "cubic-bezier(.3,.7,.2,1)", fill: "backwards" });
    });
  }
}

// Stacked minutes per clock hour: when the deep and REM sleep happened.
export function hoursStack(host, runs, bedStart, wake, { height = 168, animate = true } = {}) {
  fit(host, (w, firstDraw) => {
    const first = new Date(bedStart);
    first.setMinutes(0, 0, 0);
    const hours = [];
    for (let t = first.getTime(); t < wake; t += 3600e3) hours.push({ t, wake: 0, rem: 0, light: 0, deep: 0 });
    for (const r of runs) {
      let a = Math.max(bedStart, Date.parse(r.start));
      const b = Math.min(wake, Date.parse(r.end));
      while (a < b) {
        const i = Math.floor((a - hours[0].t) / 3600e3);
        const edge = Math.min(b, hours[0].t + (i + 1) * 3600e3);
        if (hours[i] && r.stage in hours[i]) hours[i][r.stage] += (edge - a) / 60000;
        a = edge;
      }
    }
    const padL = 36, padB = 24, padT = 8;
    const plotH = height - padB - padT;
    const svg = s("svg", { width: w, height, viewBox: `0 0 ${w} ${height}`, role: "img", "aria-label": "Minutes in each sleep stage, hour by hour" });
    const y = scale(0, 60, padT + plotH, padT);
    for (const v of [0, 30, 60]) {
      svg.append(s("line", { class: "gridline", x1: padL, x2: w, y1: Math.round(y(v)) + 0.5, y2: Math.round(y(v)) + 0.5 }));
      const t = s("text", { class: "ax", x: padL - 8, y: y(v) + 4, "text-anchor": "end" });
      t.textContent = v === 0 ? "0" : `${v}m`;
      svg.append(t);
    }
    const slot = (w - padL) / hours.length, bw = Math.min(46, slot * 0.64);
    const compact = w < 560;
    hours.forEach((hr, i) => {
      let top = y(0);
      const gx = padL + i * slot + (slot - bw) / 2;
      ["deep", "light", "rem", "wake"].forEach((k) => {
        const bh = Math.min(plotH, (hr[k] / 60) * plotH);
        if (bh < 0.6) return;
        top -= bh;
        const rect = s("rect", { x: gx, y: top, width: bw, height: bh, fill: STAGE_COLOR[k], rx: 2 });
        const tip = s("title");
        tip.textContent = `${hourLabel(hr.t)}: ${STAGE_NAME[k]} ${Math.round(hr[k])} min`;
        rect.append(tip);
        svg.append(rect);
      });
      if (!compact || i % 2 === 0) {
        const t = s("text", { class: "ax", x: gx + bw / 2, y: height - 6, "text-anchor": "middle" });
        t.textContent = hourLabel(hr.t, compact);
        svg.append(t);
      }
    });
    host.replaceChildren(svg);
    if (firstDraw && animate && !reduced()) {
      svg.querySelectorAll("rect").forEach((r, i) => r.animate([{ transform: "scaleY(0)" }, { transform: "scaleY(1)" }], { duration: 600, delay: 15 * i, easing: "cubic-bezier(.3,.7,.2,1)", fill: "backwards" }));
      svg.querySelectorAll("rect").forEach((r) => (r.style.transformBox = "fill-box", r.style.transformOrigin = "50% 100%"));
    }
  });
}

// Poincare plot: each beat interval against the next. A tight round cloud is a steady rhythm; spread along the
// diagonal is slow variation; spread across it is beat-to-beat variation (SD1, which RMSSD measures).
export function poincare(host, a, b, { sd1 = 0, sd2 = 0, height = 300 } = {}) {
  fit(host, (w) => {
    const size = Math.min(w, height);
    const pad = { l: 44, b: 30, t: 8, r: 8 };
    const all = a.concat(b);
    if (all.length < 20) { host.replaceChildren(h("p", "muted", "Not enough overnight beats yet.")); return; }
    let lo = Math.min(...all), hi = Math.max(...all);
    const span = Math.max(120, hi - lo);
    lo = Math.floor((lo - span * 0.08) / 50) * 50;
    hi = Math.ceil((hi + span * 0.08) / 50) * 50;
    const svg = s("svg", { width: size, height: size, viewBox: `0 0 ${size} ${size}`, role: "img", "aria-label": "Each overnight beat interval plotted against the next" });
    const x = scale(lo, hi, pad.l, size - pad.r), y = scale(lo, hi, size - pad.b, pad.t);
    for (const tk of niceTicks(lo, hi, 4)) {
      svg.append(s("line", { class: "gridline", x1: pad.l, x2: size - pad.r, y1: Math.round(y(tk)) + 0.5, y2: Math.round(y(tk)) + 0.5 }));
      svg.append(s("line", { class: "gridline", y1: pad.t, y2: size - pad.b, x1: Math.round(x(tk)) + 0.5, x2: Math.round(x(tk)) + 0.5 }));
      const t1 = s("text", { class: "ax", x: pad.l - 6, y: y(tk) + 4, "text-anchor": "end" });
      t1.textContent = tk;
      const t2 = s("text", { class: "ax", x: x(tk), y: size - 10, "text-anchor": "middle" });
      t2.textContent = tk;
      svg.append(t1, t2);
    }
    svg.append(s("line", { x1: x(lo), y1: y(lo), x2: x(hi), y2: y(hi), stroke: "var(--line)", "stroke-dasharray": "3 4" }));
    const dots = s("g");
    for (let i = 0; i < a.length; i++) dots.append(s("circle", { cx: x(a[i]).toFixed(1), cy: y(b[i]).toFixed(1), r: 1.7, fill: "var(--resp)", opacity: 0.32 }));
    svg.append(dots);
    if (sd1 > 0 && sd2 > 0) { // the SD1/SD2 ellipse, centred on the mean, long axis along the diagonal
      const m = a.reduce((p, q) => p + q, 0) / a.length, m2 = b.reduce((p, q) => p + q, 0) / b.length;
      const k = (x(hi) - x(lo)) / (hi - lo);
      const e = s("ellipse", { cx: x(m), cy: y(m2), rx: sd2 * k, ry: sd1 * k, fill: "none", stroke: "var(--ink)", "stroke-width": 1.4, opacity: 0.7, transform: `rotate(-45 ${x(m)} ${y(m2)})` });
      svg.append(e);
    }
    host.replaceChildren(svg);
    if (!reduced()) dots.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 900, easing: "ease-out" });
  });
}

// Horizontal bars: minutes in each heart-rate zone.
export function zoneBars(host, rows, { animate = true } = {}) {
  const max = Math.max(1, ...rows.map((r) => r.minutes));
  const ul = h("ul", "stagelist");
  for (const r of rows) {
    const li = h("li");
    const nm = h("span", "nm");
    const i = h("i");
    i.style.background = r.color;
    nm.append(i, r.name);
    const tm = h("span", "tm", hm(r.minutes));
    const meter = h("div", "meter");
    const f = h("i");
    f.style.background = r.color;
    meter.append(f);
    li.append(nm, tm, meter);
    ul.append(li);
    if (animate) requestAnimationFrame(() => requestAnimationFrame(() => (f.style.width = `${(r.minutes / max) * 100}%`)));
    else { f.style.transition = "none"; f.style.width = `${(r.minutes / max) * 100}%`; }
  }
  host.replaceChildren(ul);
}

// A three-quarter arc gauge, value out of max.
export function arcGauge(host, value, max, { size = 168, label = "", color = "var(--accent)", animate = true } = {}) {
  const R = 40, C = 2 * Math.PI * R, arc = C * 0.75;
  const svg = s("svg", { viewBox: "0 0 100 100", width: size, height: size, "aria-hidden": "true" });
  svg.style.transform = "rotate(135deg)";
  svg.append(s("circle", { cx: 50, cy: 50, r: R, fill: "none", stroke: "var(--line-2)", "stroke-width": 9, "stroke-linecap": "round", "stroke-dasharray": `${arc} ${C}` }));
  const f = Math.max(0, Math.min(1, value / max));
  const fill = s("circle", { cx: 50, cy: 50, r: R, fill: "none", stroke: color, "stroke-width": 9, "stroke-linecap": "round", "stroke-dasharray": `${Math.max(0.01, arc * f)} ${C}` });
  svg.append(fill);
  const wrap = h("div", "gauge-wrap");
  wrap.style.width = wrap.style.height = `${size}px`;
  const mid = h("div", "gauge-mid");
  mid.append(h("b", null, value.toFixed(1)), h("span", null, label));
  wrap.append(svg, mid);
  host.replaceChildren(wrap);
  if (!reduced() && animate) fill.animate([{ strokeDasharray: `0.01 ${C}` }, { strokeDasharray: `${Math.max(0.01, arc * f)} ${C}` }], { duration: 1100, easing: "cubic-bezier(.3,.7,.2,1)" });
}

// One value per day as dots on a line, with a few y ticks. points: [{ label, v }] where v <= 0 means no reading.
export function trend(host, points, { color = "var(--ink)", unit = "", height = 170, decimals = 0 } = {}) {
  fit(host, (w) => {
    const valid = points.filter((p) => p.v > 0);
    if (!valid.length) { host.replaceChildren(h("p", "muted", "No readings yet.")); return; }
    const padL = 40, padR = 14, padT = 12, padB = 28;
    let lo = Math.min(...valid.map((p) => p.v)), hi = Math.max(...valid.map((p) => p.v));
    const span = Math.max(hi - lo, Math.abs(hi) * 0.1, 1);
    lo -= span * 0.35; hi += span * 0.35;
    const x = scale(0, Math.max(1, points.length - 1), padL + 8, w - padR - 8), y = scale(lo, hi, height - padB, padT);
    const svg = s("svg", { width: w, height, viewBox: `0 0 ${w} ${height}`, role: "img", "aria-label": `${unit} by day` });
    for (const tk of niceTicks(lo, hi, 3)) {
      svg.append(s("line", { class: "gridline", x1: padL, x2: w - padR, y1: Math.round(y(tk)) + 0.5, y2: Math.round(y(tk)) + 0.5 }));
      const t = s("text", { class: "ax", x: padL - 8, y: y(tk) + 4, "text-anchor": "end" });
      t.textContent = +tk.toFixed(decimals);
      svg.append(t);
    }
    const idx = points.map((p, i) => [i, p]).filter(([, p]) => p.v > 0);
    if (idx.length > 1) svg.append(s("path", { d: idx.map(([i, p], k) => `${k ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(""), fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round" }));
    // x labels: as many as fit with at least 64 px between them, always ending on the last day
    const shown = [];
    points.forEach((p, i) => {
      const lastShown = shown[shown.length - 1];
      if (lastShown === undefined || x(i) - x(lastShown) >= 64) shown.push(i);
    });
    const endI = points.length - 1;
    if (shown[shown.length - 1] !== endI) {
      if (x(endI) - x(shown[shown.length - 1]) < 64) shown.pop();
      shown.push(endI);
    }
    for (const i of shown) {
      const t = s("text", { class: "ax", x: x(i), y: height - 8, "text-anchor": i === endI && points.length > 1 ? "end" : "middle" });
      t.textContent = points[i].label;
      svg.append(t);
    }
    for (const [i, p] of idx) {
      const c = s("circle", { cx: x(i), cy: y(p.v), r: 4.5, fill: color });
      const tip = s("title");
      tip.textContent = `${p.label}: ${p.v.toFixed(decimals)}${unit ? " " + unit : ""}`;
      c.append(tip);
      svg.append(c);
    }
    const last = idx[idx.length - 1], before = idx[idx.length - 2];
    const below = before && before[1].v > last[1].v; // the line arrives from above: put the value under the dot
    const lab = s("text", { x: x(last[0]) - 2, y: y(last[1].v) + (below ? 22 : -11), "text-anchor": "end", fill: "var(--ink)", "font-weight": 600, "font-size": 13 });
    lab.textContent = last[1].v.toFixed(decimals);
    svg.append(lab);
    host.replaceChildren(svg);
  });
}

// A distribution: counts of values in equal bins.
export function histogram(host, values, { bin = 5, color = "var(--hr)", unit = "bpm", height = 150 } = {}) {
  fit(host, (w) => {
    const v = values.filter((x) => x > 0);
    if (v.length < 5) { host.replaceChildren(h("p", "muted", "Not enough readings yet.")); return; }
    const lo = Math.floor(Math.min(...v) / bin) * bin, hi = Math.ceil((Math.max(...v) + 1) / bin) * bin;
    const n = Math.max(1, (hi - lo) / bin), counts = new Array(n).fill(0);
    for (const x of v) counts[Math.min(n - 1, Math.floor((x - lo) / bin))]++;
    const mx = Math.max(...counts);
    const padL = 6, padB = 24, padT = 6;
    const slot = (w - padL) / n;
    const svg = s("svg", { width: w, height, viewBox: `0 0 ${w} ${height}`, role: "img", "aria-label": `How much of the time the heart rate was at each level` });
    counts.forEach((c, i) => {
      const bh = (c / mx) * (height - padB - padT);
      const rect = s("rect", { x: padL + i * slot + 1, y: height - padB - bh, width: Math.max(1, slot - 2), height: Math.max(c ? 1 : 0, bh), rx: 2, fill: color, opacity: 0.85 });
      const tip = s("title");
      tip.textContent = `${lo + i * bin} to ${lo + (i + 1) * bin} ${unit}: ${Math.round((c / v.length) * 100)}% of the time`;
      rect.append(tip);
      svg.append(rect);
      if (i % Math.ceil(n / 8) === 0) {
        const t = s("text", { class: "ax", x: padL + i * slot, y: height - 6 });
        t.textContent = lo + i * bin;
        svg.append(t);
      }
    });
    host.replaceChildren(svg);
  });
}

// One bar per hour. items: [{ t, v }] with v in 0..max.
export function hourBars(host, items, { max = 60, color = "var(--move)", unit = "min", height = 140 } = {}) {
  fit(host, (w) => {
    const padL = 36, padB = 24, padT = 8;
    const svg = s("svg", { width: w, height, viewBox: `0 0 ${w} ${height}`, role: "img", "aria-label": `${unit} per hour` });
    const y = scale(0, max, height - padB, padT);
    for (const v of [0, max / 2, max]) {
      svg.append(s("line", { class: "gridline", x1: padL, x2: w, y1: Math.round(y(v)) + 0.5, y2: Math.round(y(v)) + 0.5 }));
      const t = s("text", { class: "ax", x: padL - 8, y: y(v) + 4, "text-anchor": "end" });
      t.textContent = Math.round(v);
      svg.append(t);
    }
    const slot = (w - padL) / Math.max(1, items.length), bw = Math.min(26, slot * 0.7);
    const compact = w < 560;
    items.forEach((it, i) => {
      const bh = Math.max(it.v > 0 ? 1.5 : 0, y(0) - y(Math.min(max, it.v)));
      const gx = padL + i * slot + (slot - bw) / 2;
      const rect = s("rect", { x: gx, y: y(0) - bh, width: bw, height: bh, rx: 2, fill: color, opacity: it.partial ? 0.45 : 0.9 });
      const tip = s("title");
      tip.textContent = `${hourLabel(it.t)}: ${Math.round(it.v)} ${unit}`;
      rect.append(tip);
      svg.append(rect);
      if (!compact || i % 2 === 0) {
        const t = s("text", { class: "ax", x: gx + bw / 2, y: height - 6, "text-anchor": "middle" });
        t.textContent = hourLabel(it.t, compact);
        svg.append(t);
      }
    });
    host.replaceChildren(svg);
  });
}

// Battery level over time, with a dotted line projecting to empty at the recent drain rate.
// series: [{ t, soc }] oldest first; drainPerHour: percentage points per hour (0 when unknown or charging).
export function batteryChart(host, series, { drainPerHour = 0, height = 200, animate = true } = {}) {
  fit(host, (w) => {
    if (series.length < 2) { host.replaceChildren(h("p", "muted", "The battery chart appears after the band's log has been downloaded a couple of times.")); return; }
    const padL = 40, padR = 12, padT = 10, padB = 26;
    const t0 = series[0].t, tn = series[series.length - 1].t;
    const lastSoc = series[series.length - 1].soc;
    const emptyAt = drainPerHour > 0 ? tn + (lastSoc / drainPerHour) * 3600e3 : null;
    const t1 = emptyAt ? Math.min(emptyAt, tn + 36 * 3600e3) : tn + 2 * 3600e3;
    const x = scale(t0, t1, padL, w - padR), y = scale(0, 100, height - padB, padT);
    const svg = s("svg", { width: w, height, viewBox: `0 0 ${w} ${height}`, role: "img", "aria-label": "Battery level over time" });
    for (const v of [0, 25, 50, 75, 100]) {
      svg.append(s("line", { class: "gridline", x1: padL, x2: w - padR, y1: Math.round(y(v)) + 0.5, y2: Math.round(y(v)) + 0.5 }));
      const t = s("text", { class: "ax", x: padL - 8, y: y(v) + 4, "text-anchor": "end" });
      t.textContent = `${v}%`;
      svg.append(t);
    }
    const compact = w < 520;
    const span = t1 - t0;
    const step = [3, 6, 12, 24].map((hh) => hh * 3600e3).find((st) => (w * st) / span >= (compact ? 60 : 90)) || 24 * 3600e3;
    const off = new Date(t0).getTimezoneOffset() * 60000;
    for (let t = Math.ceil((t0 - off) / step) * step + off; t < t1; t += step) {
      const lab = s("text", { class: "ax", x: x(t), y: height - 6, "text-anchor": "middle" });
      lab.textContent = hourLabel(t, compact);
      svg.append(lab);
    }
    const line = s("path", { d: series.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.soc).toFixed(1)}`).join(""), fill: "none", stroke: "var(--ok)", "stroke-width": 2.2, "stroke-linejoin": "round" });
    svg.append(line);
    if (emptyAt) {
      svg.append(s("line", { x1: x(tn), y1: y(lastSoc), x2: x(Math.min(emptyAt, t1)), y2: y(Math.max(0, lastSoc - drainPerHour * ((Math.min(emptyAt, t1) - tn) / 3600e3))), stroke: "var(--ok)", "stroke-width": 2, "stroke-dasharray": "2 5", "stroke-linecap": "round" }));
    }
    svg.append(s("circle", { cx: x(tn), cy: y(lastSoc), r: 4.5, fill: "var(--ok)" }));
    host.replaceChildren(svg);
    if (!reduced() && animate) line.animate([{ strokeDasharray: "1 1", strokeDashoffset: 1 }, { strokeDasharray: "1 1", strokeDashoffset: 0 }], { duration: 1000, easing: "ease-out" });
  });
}
