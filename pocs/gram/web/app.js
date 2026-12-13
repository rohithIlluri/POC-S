import { FOODS } from './lib/foods.js';
import { makeIndex, parseMeal, suggest, splitSegment } from './lib/parse.js';
import { nutrientsFor, total } from './lib/nutrition.js';
import { ACTIVITY, GOALS, computeTargets, splitMacros } from './lib/targets.js';
import { load, save, sanitize, dayKey, shiftDay, mealFor, emptyState, setWeight, LB, IN } from './lib/store.js';
import { lookupBarcode, isBarcode } from './lib/lookup.js';
import { candidates, photoLine } from './lib/vision-core.js';

// ── state ────────────────────────────────────────────────────────────
let state = load();
let index = buildIndex();
let viewDay = dayKey();
let followToday = true; // keep showing "today" across midnight unless the user navigated away
const draft = { text: '', overrides: {}, meal: null, items: [] };

function buildIndex() { return makeIndex([...state.custom, ...FOODS]); }
function allFoods() { return [...state.custom, ...FOODS]; }
function findFood(id) { return allFoods().find((f) => f.id === id) || null; }
let saveWarned = false;
function persist() {
  try { save(state); saveWarned = false; } catch {
    // Deferred so it isn't replaced by the action's own "Logged…" toast.
    if (!saveWarned) setTimeout(() => toast('Couldn’t save — this browser’s storage is full or blocked. Export your data from Settings.', null, 8000));
    saveWarned = true;
  }
}
function goDay(key) { viewDay = key; followToday = key === dayKey(); draft.meal = null; render(); }
function imperial() { return state.settings.units === 'imperial'; }
const showKg = (kg) => (imperial() ? `${g1(kg / LB)} lb` : `${g1(kg)} kg`);

function targets() {
  const kg = state.profile.kg || 70;
  if (state.override) return splitMacros(state.override, kg, (state.profile.goal || '').startsWith('lose'));
  return computeTargets(state.profile);
}

const MEALS = ['breakfast', 'lunch', 'dinner', 'snack'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const fmt = (n) => Math.round(n).toLocaleString();
const g1 = (n) => (Math.round(n * 10) / 10).toLocaleString();
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const $ = (sel, root = document) => root.querySelector(sel);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const ICON = {
  prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M15 6l-6 6 6 6"/></svg>',
  next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 6l6 6-6 6"/></svg>',
  gear: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  scan: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M8 9v6M11 9v6M14 9v6M17 9v6"/></svg>',
  photo: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8a2 2 0 0 1 2-2h1.5l1.2-1.8A1 1 0 0 1 9.5 4h5a1 1 0 0 1 .8.4L16.5 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/></svg>',
  x: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

// ── shell ────────────────────────────────────────────────────────────
function shell() {
  $('#app').innerHTML = `
    <header class="top">
      <div class="daynav">
        <button class="icon" data-act="prev" aria-label="Previous day">${ICON.prev}</button>
        <h1 id="dayTitle"></h1>
        <button class="icon" data-act="next" aria-label="Next day">${ICON.next}</button>
      </div>
      <div class="tr">
        <button class="install" data-act="install" hidden>Install</button>
        <button class="icon" data-act="settings" aria-label="Settings">${ICON.gear}</button>
      </div>
    </header>
    <section class="hero" id="hero"></section>
    <section class="macros" id="macros"></section>
    <nav class="week" id="week" aria-label="This week"></nav>
    <form class="compose" id="compose" autocomplete="off">
      <label for="q" class="sr">What did you eat?</label>
      <textarea id="q" rows="1" enterkeyhint="done" spellcheck="false"
        placeholder="What did you eat?  e.g. 2 eggs, 1 slice toast, 10g butter"></textarea>
      <ul class="preview" id="preview"></ul>
      <div class="actions">
        <select id="meal" aria-label="Meal">${MEALS.map((m) => `<option value="${m}">${cap(m)}</option>`).join('')}</select>
        <button type="button" class="icon" data-act="photo" aria-label="Recognise food from a photo" title="Photo of your food">${ICON.photo}</button>
        <button type="button" class="icon" data-act="scan" aria-label="Scan a barcode">${ICON.scan}</button>
        <input type="file" id="photoFile" accept="image/*" hidden>
        <span class="sum num" id="sum"></span>
        <button class="btn" id="logBtn" disabled>Log</button>
      </div>
    </form>
    <div class="chips" id="chips"></div>
    <section id="log"></section>
    <section class="weight" id="weight"></section>
    <p class="foot">Stored only on this device · no account · no tracking</p>`;

  const q = $('#q');
  q.addEventListener('input', () => { draft.text = q.value; autosize(q); renderPreview(); });
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); logDraft(); }
  });
  $('#compose').addEventListener('submit', (e) => { e.preventDefault(); logDraft(); });
  $('#meal').addEventListener('change', (e) => { draft.meal = e.target.value; });
  $('#photoFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) openPhoto(f); });
  // Paste or drop a photo onto the composer, too.
  q.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); openPhoto(f); }
  });
  const compose = $('#compose');
  compose.addEventListener('dragover', (e) => { if ([...e.dataTransfer.items].some((i) => i.type.startsWith('image/'))) { e.preventDefault(); compose.classList.add('drop'); } });
  compose.addEventListener('dragleave', () => compose.classList.remove('drop'));
  compose.addEventListener('drop', (e) => {
    compose.classList.remove('drop');
    const f = [...e.dataTransfer.files].find((x) => x.type.startsWith('image/'));
    if (f) { e.preventDefault(); openPhoto(f); }
  });
  $('#preview').addEventListener('input', (e) => {
    const inp = e.target.closest('input[data-raw]');
    if (!inp) return;
    const v = parseFloat(inp.value);
    draft.overrides[inp.dataset.raw] = Number.isFinite(v) && v >= 0 ? v : 0;
    renderPreview(true);
  });
  document.addEventListener('click', onClick);
  $('#log').addEventListener('change', (e) => {
    const inp = e.target.closest('input[data-entry]');
    if (inp) regram(inp.dataset.entry, parseFloat(inp.value));
    const sel = e.target.closest('select[data-move]');
    if (sel) moveEntry(sel.dataset.move, sel.value);
  });
  $('#weight').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = parseFloat($('#wIn').value);
    if (!(v > 0)) return;
    const kg = imperial() ? v * LB : v;
    if (kg < 20 || kg > 400) { toast('That weight looks off — check the units in Settings.'); return; }
    setWeight(state, viewDay, kg); persist(); render();
    toast(`Weight saved · ${showKg(kg)}`);
  });
}

function autosize(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 180) + 'px'; }

function applyWidths(root) {
  root.querySelectorAll('[data-w]').forEach((el) => { el.style.width = el.dataset.w + '%'; });
  root.querySelectorAll('[data-h]').forEach((el) => { el.style.height = el.dataset.h + '%'; });
}

// ── rendering ────────────────────────────────────────────────────────
function dayEntries(key = viewDay) { return state.days[key] || []; }

function dayTitle(key) {
  const today = dayKey();
  if (key === today) return 'Today';
  if (key === shiftDay(today, -1)) return 'Yesterday';
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function render() {
  const today = dayKey();
  $('#dayTitle').textContent = dayTitle(viewDay);
  $('[data-act="next"]').disabled = viewDay >= today;
  if (!draft.meal) $('#meal').value = viewDay === today ? mealFor() : 'snack';
  renderSummary();
  renderWeek();
  renderPreview();
  renderChips();
  renderLog();
  renderWeight();
}

function renderSummary() {
  const t = targets();
  const eaten = total(dayEntries());
  const hero = $('#hero');
  if (t) {
    const left = t.kcal - eaten.kcal;
    const over = left < 0;
    // Shown in the Chrome tab / installed-app window title.
    document.title = viewDay === dayKey() ? `${fmt(Math.abs(left))} kcal ${over ? 'over' : 'left'} · Gram` : 'Gram';
    hero.innerHTML = `
      <div class="big num ${over ? 'over' : ''}">${fmt(Math.abs(left))}</div>
      <div class="big-label">${over ? 'kcal over' : 'kcal left'} · <span class="num">${fmt(eaten.kcal)}</span> of <span class="num">${fmt(t.kcal)}</span></div>
      <div class="bar ${over ? 'over' : ''}"><i data-w="${Math.min(100, (eaten.kcal / t.kcal) * 100).toFixed(1)}"></i></div>`;
  } else {
    document.title = viewDay === dayKey() && eaten.kcal ? `${fmt(eaten.kcal)} kcal · Gram` : 'Gram';
    hero.innerHTML = `
      <div class="big num">${fmt(eaten.kcal)}</div>
      <div class="big-label">kcal eaten</div>
      <button class="setgoal" data-act="settings">Set a daily goal</button>`;
  }
  const macro = (k, label, val, goal) => `
    <div class="macro ${k}">
      <div class="k">${label}</div>
      <div class="v num">${g1(val)}${goal ? `<small> / ${fmt(goal)} g</small>` : '<small> g</small>'}</div>
      <div class="bar"><i data-w="${goal ? Math.min(100, (val / goal) * 100).toFixed(1) : 0}"></i></div>
    </div>`;
  $('#macros').innerHTML = macro('p', 'Protein', eaten.p, t && t.p) + macro('c', 'Carbs', eaten.c, t && t.c) + macro('f', 'Fat', eaten.f, t && t.f);
  applyWidths(hero); applyWidths($('#macros'));
}

function renderWeek() {
  const [y, m, d] = viewDay.split('-').map(Number);
  const dow = (new Date(y, m - 1, d).getDay() + 6) % 7; // Monday = 0
  const monday = shiftDay(viewDay, -dow);
  const today = dayKey();
  const t = targets();
  const days = Array.from({ length: 7 }, (_, i) => shiftDay(monday, i));
  const kcals = days.map((k) => total(dayEntries(k)).kcal);
  const scale = t ? t.kcal * 1.25 : Math.max(1, ...kcals);
  $('#week').innerHTML = days.map((k, i) => {
    const [yy, mm, dd] = k.split('-').map(Number);
    const label = new Date(yy, mm - 1, dd).toLocaleDateString(undefined, { weekday: 'narrow' });
    const h = Math.min(100, (kcals[i] / scale) * 100).toFixed(1);
    const over = t && kcals[i] > t.kcal;
    const future = k > today;
    return `<button class="wd ${k === viewDay ? 'sel' : ''} ${over ? 'over' : ''}" data-act="day" data-day="${k}" ${future ? 'disabled' : ''}
      aria-label="${esc(dayTitle(k))}: ${fmt(kcals[i])} kcal"><div class="col"><i data-h="${h}"></i></div><span>${label}</span></button>`;
  }).join('');
  applyWidths($('#week'));
}

function renderPreview(keepInputs = false) {
  draft.items = parseMeal(draft.text, index).map((it) => {
    if (it.food && it.raw in draft.overrides) {
      const grams = draft.overrides[it.raw];
      return { ...it, grams, approx: false, label: 'edited', ...nutrientsFor(it.food, grams) };
    }
    return it;
  });
  const ok = draft.items.filter((it) => it.food && it.grams > 0);
  const sum = total(ok);
  $('#sum').textContent = ok.length ? `${fmt(sum.kcal)} kcal` : '';
  $('#logBtn').disabled = !ok.length;

  const ul = $('#preview');
  if (keepInputs && ul.children.length === draft.items.length) {
    // Only refresh numbers so the focused grams input keeps its caret.
    draft.items.forEach((it, i) => {
      const kc = ul.children[i].querySelector('.kc');
      if (kc && it.food) kc.textContent = `${fmt(it.kcal)} kcal`;
    });
    return;
  }
  ul.innerHTML = draft.items.map((it) => {
    if (!it.food) {
      const sug = suggest(index, it.name);
      const label = splitSegment(it.raw).name || it.raw;
      return `<li class="miss"><div class="nm">Not found: <b>${esc(it.raw)}</b>${sug.length ? `<small class="sug">Did you mean ${
        sug.map((f) => `<button type="button" class="link" data-act="usefood" data-raw="${esc(it.raw)}" data-food="${esc(f.id)}">${esc(f.name)}</button>`).join(', ')}?</small>` : ''}</div>
        <button type="button" class="link" data-act="newfood" data-name="${esc(label)}">Add food</button></li>`;
    }
    return `<li>
      <div class="nm"><b>${esc(it.food.name)}</b><small>${esc(it.label)}${it.approx ? ' · estimated, check grams' : ''}${it.partial ? ` · closest match for “${esc(it.name)}”` : ''} · P ${g1(it.p)} C ${g1(it.c)} F ${g1(it.f)}</small></div>
      <label class="grams"><input type="number" inputmode="decimal" min="0" step="any" value="${it.grams}" data-raw="${esc(it.raw)}" aria-label="Grams of ${esc(it.food.name)}">g</label>
      <div class="kc num">${it.approx ? '~' : ''}${fmt(it.kcal)} kcal</div>
      ${it.partial ? `<div class="alt"><button type="button" class="link" data-act="newfood" data-name="${esc(splitSegment(it.raw).name || it.raw)}">Not it? Add “${esc(splitSegment(it.raw).name || it.raw)}”</button></div>` : ''}
    </li>`;
  }).join('');
}

function recents() {
  const seen = new Set(), out = [];
  const keys = Object.keys(state.days).sort().reverse();
  for (const k of keys) {
    for (const e of [...state.days[k]].reverse()) {
      const sig = `${e.name}|${e.grams}`;
      if (seen.has(sig)) continue;
      seen.add(sig); out.push(e);
      if (out.length >= 8) return out;
    }
  }
  return out;
}

function renderChips() {
  const r = recents();
  $('#chips').innerHTML = r.map((e, i) =>
    `<button class="chip" data-act="relog" data-i="${i}" title="Log again">${esc(e.name)} · ${g1(e.grams)} g</button>`).join('');
}

function renderLog() {
  const entries = dayEntries();
  if (!entries.length) {
    $('#log').innerHTML = `<p class="empty">Nothing logged ${viewDay === dayKey() ? 'yet today' : 'this day'}.<br>Type what you ate, or snap a photo — every gram stays editable.</p>`;
    return;
  }
  $('#log').innerHTML = MEALS.map((meal) => {
    const list = entries.filter((e) => e.meal === meal);
    if (!list.length) return '';
    const t = total(list);
    return `<div class="meal"><h2><span>${cap(meal)}</span><span class="num">${fmt(t.kcal)} kcal</span></h2><ul class="entries">${
      list.map((e) => `<li>
        <div class="nm"><b>${esc(e.name)}</b><small class="num">P ${g1(e.p)} · C ${g1(e.c)} · F ${g1(e.f)} ·
          <select class="move" data-move="${esc(e.id)}" aria-label="Move ${esc(e.name)} to another meal"><option value="" selected>move</option>${
            MEALS.filter((m) => m !== e.meal).map((m) => `<option value="${m}">${cap(m)}</option>`).join('')}</select></small></div>
        <label class="grams"><input type="number" inputmode="decimal" min="0" step="any" value="${e.grams}" data-entry="${esc(e.id)}" aria-label="Grams of ${esc(e.name)}">g</label>
        <div class="kc num">${fmt(e.kcal)}</div>
        <button class="del" data-act="del" data-id="${esc(e.id)}" aria-label="Remove ${esc(e.name)}">${ICON.x}</button>
      </li>`).join('')}</ul></div>`;
  }).join('');
}

function renderWeight() {
  const ws = state.weights;
  const todays = ws.find((w) => w.d === viewDay);
  const recent = ws.filter((w) => w.d >= shiftDay(dayKey(), -90));
  let spark = '', trend = '';
  if (recent.length >= 2) {
    const kgs = recent.map((w) => w.kg);
    const lo = Math.min(...kgs), hi = Math.max(...kgs), span = hi - lo || 1;
    const t0 = Date.parse(recent[0].d), t1 = Date.parse(recent[recent.length - 1].d), tspan = t1 - t0 || 1;
    const pts = recent.map((w) => `${(((Date.parse(w.d) - t0) / tspan) * 100).toFixed(2)},${(28 - ((w.kg - lo) / span) * 26).toFixed(2)}`).join(' ');
    spark = `<svg class="spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linejoin="round"/></svg>`;
    const diff = recent[recent.length - 1].kg - recent[0].kg;
    const days = Math.round(tspan / 86400000);
    trend = `${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${showKg(Math.abs(diff))} over ${days} day${days === 1 ? '' : 's'}`;
  }
  const latest = ws[ws.length - 1];
  const unit = imperial() ? 'lb' : 'kg';
  const val = todays ? (imperial() ? +(todays.kg / LB).toFixed(1) : todays.kg) : '';
  $('#weight').innerHTML = `<form class="wform" autocomplete="off">
    <h2><span>Weight</span><span class="num">${latest ? showKg(latest.kg) : ''}</span></h2>
    ${spark}${trend ? `<p class="note num">${trend}</p>` : ''}
    <div class="wrow">
      <label class="grams"><input id="wIn" type="number" inputmode="decimal" min="0" step="0.1" value="${val}" placeholder="—" aria-label="Weight on ${esc(dayTitle(viewDay))} in ${unit}">${unit}</label>
      <button class="btn ghost">${todays ? 'Update' : 'Save'}</button>
    </div></form>`;
}

// ── actions ──────────────────────────────────────────────────────────
function entryTime() {
  if (viewDay === dayKey()) return Date.now();
  const [y, m, d] = viewDay.split('-').map(Number);
  return new Date(y, m - 1, d, 12).getTime();
}

function addEntries(list, day = viewDay) {
  (state.days[day] ||= []).push(...list);
  persist();
}

function logDraft() {
  const ok = draft.items.filter((it) => it.food && it.grams > 0);
  if (!ok.length) return;
  const meal = $('#meal').value;
  const t = entryTime();
  const added = ok.map((it) => ({
    id: uid(), t, name: it.food.name, foodId: it.food.id, grams: it.grams,
    ...nutrientsFor(it.food, it.grams), meal,
  }));
  addEntries(added);
  protectStorage();
  draft.text = ''; draft.overrides = {};
  const q = $('#q'); q.value = ''; autosize(q);
  render();
  const sum = total(added);
  const day = viewDay;
  toast(`Logged ${added.length === 1 ? added[0].name : `${added.length} items`} · ${fmt(sum.kcal)} kcal`, () => removeIds(added.map((a) => a.id), day));
}

function removeIds(ids, day = viewDay) {
  state.days[day] = dayEntries(day).filter((e) => !ids.includes(e.id));
  if (!state.days[day].length) delete state.days[day];
  persist(); render();
}

function regram(id, grams) {
  const list = dayEntries();
  const e = list.find((x) => x.id === id);
  if (!e || !Number.isFinite(grams) || grams < 0) return render();
  const food = e.foodId && findFood(e.foodId);
  let n;
  if (food) n = nutrientsFor(food, grams);
  else {
    const k = e.grams > 0 ? grams / e.grams : 0;
    const r = (x) => Math.round(x * k * 10) / 10;
    n = { kcal: r(e.kcal), p: r(e.p), c: r(e.c), f: r(e.f) };
  }
  Object.assign(e, { grams }, n);
  persist(); render();
}

function moveEntry(id, meal) {
  const e = dayEntries().find((x) => x.id === id);
  if (!e || !MEALS.includes(meal)) return;
  e.meal = meal; persist(); render();
}

function onClick(e) {
  const close = e.target.closest('[data-close]');
  if (close) { close.closest('dialog')?.close(); return; }
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const act = b.dataset.act;
  if (act === 'prev') goDay(shiftDay(viewDay, -1));
  else if (act === 'next') { if (viewDay < dayKey()) goDay(shiftDay(viewDay, 1)); }
  else if (act === 'day') goDay(b.dataset.day);
  else if (act === 'usefood') {
    const food = findFood(b.dataset.food);
    if (!food) return;
    const { qty, unit } = splitSegment(b.dataset.raw);
    const seg = [qty ?? '', unit ? unit.word : '', food.name].filter((x) => x !== '').join(' ');
    draft.text = draft.text.replace(b.dataset.raw, seg);
    const q = $('#q'); q.value = draft.text; autosize(q); renderPreview();
  } else if (act === 'editfood') {
    const food = state.custom.find((f) => f.id === b.dataset.id);
    if (food) openFoodForm({ food, onSaved: () => openSettings() });
  }
  else if (act === 'settings') openSettings();
  else if (act === 'install') promptInstall();
  else if (act === 'scan') openScan();
  else if (act === 'photo') $('#photoFile').click();
  else if (act === 'newfood') openFoodForm({ name: b.dataset.name });
  else if (act === 'del') {
    const entry = dayEntries().find((x) => x.id === b.dataset.id);
    if (!entry) return;
    const day = viewDay;
    removeIds([entry.id], day);
    toast(`Removed ${entry.name}`, () => { addEntries([entry], day); render(); });
  } else if (act === 'relog') {
    const src = recents()[+b.dataset.i];
    if (!src) return;
    const food = src.foodId && findFood(src.foodId);
    const n = food ? nutrientsFor(food, src.grams) : { kcal: src.kcal, p: src.p, c: src.c, f: src.f };
    const entry = { ...src, ...n, id: uid(), t: entryTime(), meal: $('#meal').value };
    const day = viewDay;
    addEntries([entry], day); render();
    toast(`Logged ${entry.name} · ${fmt(entry.kcal)} kcal`, () => removeIds([entry.id], day));
  }
}

let toastTimer;
function toast(msg, undo, ms = 4500) {
  document.querySelector('.toast')?.remove();
  clearTimeout(toastTimer);
  const el = document.createElement('div');
  el.className = 'toast'; el.setAttribute('role', 'status');
  el.innerHTML = `<span>${esc(msg)}</span>${undo ? '<button type="button">Undo</button>' : ''}`;
  if (undo) el.querySelector('button').addEventListener('click', () => { el.remove(); undo(); });
  document.body.append(el);
  toastTimer = setTimeout(() => el.remove(), ms);
}

// ── settings ─────────────────────────────────────────────────────────
function openSettings() {
  const dlg = $('#settings');
  const p = state.profile;
  dlg.innerHTML = `<form class="sheet">
    <header><h3>Settings</h3><button type="button" class="icon" data-close aria-label="Close">${ICON.x}</button></header>

    <h4>Daily goal</h4>
    <div class="seg" role="group" aria-label="Sex (for the energy formula)">
      <button type="button" data-sex="female" aria-pressed="${p.sex === 'female'}">Female</button>
      <button type="button" data-sex="male" aria-pressed="${p.sex === 'male'}">Male</button>
    </div>
    <div class="seg units" role="group" aria-label="Units">
      <button type="button" data-units="metric" aria-pressed="${!imperial()}">kg · cm</button>
      <button type="button" data-units="imperial" aria-pressed="${imperial()}">lb · ft</button>
    </div>
    <div class="row" id="bodyRow"></div>
    <label class="field"><span>Activity</span><select name="activity">${ACTIVITY.map((a) => `<option value="${a.id}" ${a.id === p.activity ? 'selected' : ''}>${a.label}</option>`).join('')}</select></label>
    <label class="field"><span>Goal</span><select name="goal">${GOALS.map((g) => `<option value="${g.id}" ${g.id === p.goal ? 'selected' : ''}>${g.label}</option>`).join('')}</select></label>
    <label class="field"><span>Or set calories yourself (kcal)</span><input name="override" type="number" inputmode="numeric" min="800" max="8000" placeholder="Calculated" value="${state.override ?? ''}"></label>
    <div class="result" id="goalResult"></div>

    <h4>My foods</h4>
    <ul class="list" id="customList"></ul>
    <div class="btns"><button type="button" class="btn ghost" data-sact="addfood">Add a food</button></div>

    <h4>Barcode lookups</h4>
    <label class="check"><input type="checkbox" name="lookups" ${state.settings.lookups ? 'checked' : ''}>
      <span>Look up scanned barcodes on Open Food Facts without asking. Only the barcode number is sent; the result is saved here and works offline afterwards. Off: Gram asks every time.</span></label>

    <h4>Photo recognition</h4>
    <p class="note" id="modelNote">Checking…</p>
    <div class="btns" id="modelBtns"></div>

    <h4>Your data</h4>
    <p class="note">Everything is stored in this browser on this device. Nothing is uploaded. Export a copy to move it or keep a backup.</p>
    <p class="note" id="persistNote"></p>
    <div class="btns">
      <button type="button" class="btn ghost" data-sact="export">Export</button>
      <button type="button" class="btn ghost" data-sact="import">Import</button>
      <button type="button" class="btn danger" data-sact="wipe">Delete everything</button>
      <input type="file" accept="application/json,.json" id="importFile" hidden>
    </div>
    <p class="note">Values: USDA FoodData Central reference data. Energy target: Mifflin–St Jeor. Not medical advice.</p>
  </form>`;

  const form = dlg.querySelector('form');
  form.addEventListener('submit', (e) => e.preventDefault());
  const bodyRow = () => {
    const pr = state.profile;
    const age = `<label class="field"><span>Age</span><input name="age" type="number" inputmode="numeric" min="10" max="110" value="${pr.age ?? ''}"></label>`;
    if (!imperial()) {
      $('#bodyRow').innerHTML = age +
        `<label class="field"><span>Height (cm)</span><input name="cm" type="number" inputmode="decimal" min="100" max="250" value="${pr.cm ? +pr.cm.toFixed(1) : ''}"></label>
         <label class="field"><span>Weight (kg)</span><input name="kg" type="number" inputmode="decimal" min="25" max="350" step="0.1" value="${pr.kg ? +pr.kg.toFixed(1) : ''}"></label>`;
      return;
    }
    const totalIn = pr.cm ? pr.cm / IN : null;
    let ft = totalIn ? Math.floor(totalIn / 12) : '', inch = totalIn ? Math.round(totalIn - ft * 12) : '';
    if (inch === 12) { ft += 1; inch = 0; }
    $('#bodyRow').innerHTML = age +
      `<label class="field"><span>Height (ft)</span><input name="ft" type="number" inputmode="numeric" min="3" max="8" value="${ft}"></label>
       <label class="field"><span>(in)</span><input name="in" type="number" inputmode="numeric" min="0" max="11" value="${inch}"></label>
       <label class="field"><span>Weight (lb)</span><input name="lb" type="number" inputmode="decimal" min="50" max="800" step="0.1" value="${pr.kg ? +(pr.kg / LB).toFixed(1) : ''}"></label>`;
  };
  const update = () => {
    const t = targets();
    $('#goalResult').innerHTML = t
      ? `<b class="num">${fmt(t.kcal)}</b> kcal / day<div class="note num">Protein ${t.p} g · Carbs ${t.c} g · Fat ${t.f} g</div>`
      : '<span class="note">Fill in sex, age, height and weight — or type a calorie number.</span>';
  };
  const renderCustom = () => {
    $('#customList').innerHTML = state.custom.length
      ? state.custom.map((f) => `<li><div><button type="button" class="link" data-act="editfood" data-id="${esc(f.id)}">${esc(f.name)}</button><small class="num">${g1(f.kcal)} kcal · P ${g1(f.p)} C ${g1(f.c)} F ${g1(f.f)} per 100 g${f.barcode ? ' · ' + esc(f.barcode) : ''}</small></div>
          <button type="button" class="del" data-sact="delfood" data-id="${esc(f.id)}" aria-label="Delete ${esc(f.name)}">${ICON.x}</button></li>`).join('')
      : '<li class="note">Foods you add or scan appear here.</li>';
  };
  form.addEventListener('input', (e) => {
    const { name, value, checked } = e.target;
    const setP = (k, v) => { if (Number.isFinite(v) && v > 0) state.profile[k] = v; else delete state.profile[k]; };
    if (['age', 'cm', 'kg'].includes(name)) setP(name, parseFloat(value));
    else if (name === 'lb') setP('kg', parseFloat(value) * LB);
    else if (name === 'ft' || name === 'in') {
      const ft = parseFloat(form.elements.ft.value) || 0, inch = parseFloat(form.elements.in.value) || 0;
      setP('cm', ft || inch ? (ft * 12 + inch) * IN : NaN);
    } else if (name === 'activity' || name === 'goal') state.profile[name] = value;
    else if (name === 'override') { const v = parseFloat(value); state.override = Number.isFinite(v) && v >= 800 ? Math.round(v) : null; }
    else if (name === 'lookups') state.settings.lookups = checked;
    else return;
    persist(); update(); render();
  });
  form.addEventListener('click', (e) => {
    const un = e.target.closest('[data-units]');
    if (un) {
      state.settings.units = un.dataset.units;
      form.querySelectorAll('[data-units]').forEach((b) => b.setAttribute('aria-pressed', String(b === un)));
      persist(); bodyRow(); render(); return;
    }
    const sx = e.target.closest('[data-sex]');
    if (sx) {
      state.profile.sex = sx.dataset.sex;
      form.querySelectorAll('[data-sex]').forEach((b) => b.setAttribute('aria-pressed', String(b === sx)));
      persist(); update(); render(); return;
    }
    const b = e.target.closest('[data-sact]');
    if (!b) return;
    const a = b.dataset.sact;
    if (a === 'addfood') openFoodForm({ onSaved: renderCustom });
    else if (a === 'delfood') {
      state.custom = state.custom.filter((f) => f.id !== b.dataset.id);
      persist(); index = buildIndex(); renderCustom(); renderPreview();
    } else if (a === 'export') exportData();
    else if (a === 'import') $('#importFile').click();
    else if (a === 'wipe') {
      if (confirm('Delete all entries, foods and settings from this device? This cannot be undone.')) {
        state = emptyState(); persist(); index = buildIndex(); dlg.close(); render();
        toast('Everything deleted from this device');
      }
    }
  });
  $('#importFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const incoming = sanitize(JSON.parse(await file.text()));
      const n = Object.values(incoming.days).reduce((a, l) => a + l.length, 0);
      if (!confirm(`Replace current data with ${n} entries and ${incoming.custom.length} foods from this file?`)) return;
      state = incoming; persist(); index = buildIndex(); dlg.close(); render();
      toast('Imported');
    } catch { alert('That file is not a Gram export.'); }
  });
  bodyRow(); update(); renderCustom();
  storageStatus().then((msg) => { const el = $('#persistNote'); if (el) el.textContent = msg; });
  modelSettings();
  if (!dlg.open) dlg.showModal();
}

async function modelSettings() {
  const note = $('#modelNote'), btns = $('#modelBtns');
  if (!note) return;
  try {
    const v = await vision();
    const [status, size] = await Promise.all([v.modelStatus(), v.modelSize().catch(() => 0)]);
    if (!note.isConnected) return;
    if (status === 'unsupported') { note.textContent = 'Not available in this browser.'; return; }
    if (status === 'none') { note.textContent = `Photos are recognised on this device. The food model${size ? ` (${mb(size)})` : ''} downloads the first time you use a photo.`; btns.innerHTML = ''; return; }
    note.textContent = `Food model downloaded${size ? ` (${mb(size)})` : ''} — photos are recognised offline, on this device.`;
    btns.innerHTML = '<button type="button" class="btn ghost" id="rmModel">Remove model</button>';
    $('#rmModel').addEventListener('click', async () => { await v.removeModel(); toast('Food model removed'); modelSettings(); });
  } catch { note.textContent = 'Not available right now.'; }
}

function exportData() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `gram-${dayKey()}.json`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ── custom food form ─────────────────────────────────────────────────
function openFoodForm({ name = '', barcode = '', food: editing = null, onSaved } = {}) {
  const dlg = $('#food');
  if (editing) { name = editing.name; barcode = editing.barcode || ''; }
  const srv = editing && editing.portions.serving !== 100 ? editing.portions.serving : '';
  const pre = (k) => (editing ? editing[k] : '');
  dlg.innerHTML = `<form class="sheet" id="foodForm">
    <header><h3>${editing ? 'Edit food' : 'Add a food'}</h3><button type="button" class="icon" data-close aria-label="Close">${ICON.x}</button></header>
    <p class="note">Copy the numbers from the nutrition label for exact results.</p>
    <label class="field"><span>Name</span><input name="name" required maxlength="80" value="${esc(name)}"></label>
    <div class="row">
      <label class="field"><span>Values are per</span><select name="basis"><option value="100">100 g / ml</option><option value="serving">Serving</option></select></label>
      <label class="field"><span>Serving size (g)</span><input name="serving" type="number" inputmode="decimal" min="0" step="any" placeholder="optional" value="${srv}"></label>
    </div>
    <div class="row">
      <label class="field"><span>Calories</span><input name="kcal" type="number" inputmode="decimal" min="0" step="any" required value="${pre('kcal')}"></label>
      <label class="field"><span>Protein g</span><input name="p" type="number" inputmode="decimal" min="0" step="any" required value="${pre('p')}"></label>
      <label class="field"><span>Carbs g</span><input name="c" type="number" inputmode="decimal" min="0" step="any" required value="${pre('c')}"></label>
      <label class="field"><span>Fat g</span><input name="f" type="number" inputmode="decimal" min="0" step="any" required value="${pre('f')}"></label>
    </div>
    <p class="note" id="foodErr" role="alert"></p>
    <div class="btns"><button class="btn" id="saveFood">Save food</button></div>
  </form>`;
  const form = $('#foodForm');
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    const v = (k) => parseFloat(fd.get(k));
    const serving = v('serving');
    const basis = fd.get('basis');
    const nm = String(fd.get('name') || '').trim();
    const vals = ['kcal', 'p', 'c', 'f'].map(v);
    if (!nm || vals.some((x) => !Number.isFinite(x) || x < 0)) { $('#foodErr').textContent = 'Name and all four numbers are needed.'; return; }
    if (basis === 'serving' && !(serving > 0)) { $('#foodErr').textContent = 'Enter the serving size in grams to convert per-serving values.'; return; }
    const k = basis === 'serving' ? 100 / serving : 1;
    const r1 = (x) => Math.round(x * k * 10) / 10;
    const food = {
      id: editing ? editing.id : 'custom-' + uid(), name: nm, kcal: r1(vals[0]), p: r1(vals[1]), c: r1(vals[2]), f: r1(vals[3]),
      portions: serving > 0 ? { serving } : { serving: 100 }, def: 'serving', aliases: [], custom: true,
      ...(barcode ? { barcode } : {}),
    };
    state.custom = [food, ...state.custom.filter((f) => f.id !== food.id && f.name.toLowerCase() !== nm.toLowerCase())];
    persist(); index = buildIndex();
    dlg.close();
    onSaved?.();
    renderPreview();
    toast(`Saved ${nm}`);
  });
  if (!dlg.open) dlg.showModal();
}

// ── barcode ──────────────────────────────────────────────────────────
let stream = null, scanning = false;

function stopCamera() {
  scanning = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

async function openScan() {
  const dlg = $('#scan');
  const canDetect = 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
  dlg.innerHTML = `<form class="sheet">
    <header><h3>Scan a barcode</h3><button type="button" class="icon" data-close aria-label="Close">${ICON.x}</button></header>
    ${canDetect ? '<video id="cam" playsinline muted></video><p class="note">Point the camera at the barcode. Video is processed on this device and never recorded.</p>' : '<p class="note">This browser can’t read barcodes from the camera. Type the digits instead.</p>'}
    <div class="row">
      <label class="field"><span>Barcode digits</span><input id="code" inputmode="numeric" pattern="[0-9]*" maxlength="14"></label>
    </div>
    <p class="note" id="scanMsg" role="status"></p>
    <div class="btns" id="scanBtns"><button type="button" class="btn" id="useCode">Use code</button></div>
  </form>`;
  stopCamera();
  dlg.addEventListener('close', stopCamera, { once: true });
  $('#useCode').addEventListener('click', () => handleCode($('#code').value.trim()));
  dlg.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); handleCode($('#code').value.trim()); });
  if (!dlg.open) dlg.showModal();
  if (!canDetect) { $('#code').focus(); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    const video = $('#cam');
    video.srcObject = stream;
    await video.play();
    const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
    const supported = window.BarcodeDetector.getSupportedFormats ? await window.BarcodeDetector.getSupportedFormats() : wanted;
    const formats = wanted.filter((f) => supported.includes(f));
    if (!formats.length) throw new Error('No retail barcode formats on this device');
    const detector = new window.BarcodeDetector({ formats });
    scanning = true;
    const tick = async () => {
      if (!scanning || !dlg.open) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length) { stopCamera(); $('#code').value = codes[0].rawValue; return handleCode(codes[0].rawValue); }
      } catch { /* frame not ready */ }
      setTimeout(tick, 200);
    };
    tick();
  } catch {
    stopCamera();
    $('#cam')?.remove();
    $('#scanMsg').textContent = 'Camera scanning isn’t available here — type the digits instead.';
  }
}

async function handleCode(code) {
  const msg = $('#scanMsg');
  if (!isBarcode(code)) { msg.textContent = 'A barcode has 8–14 digits.'; return; }
  const known = state.custom.find((f) => f.barcode === code);
  if (known) return useScanned(known);
  const go = async () => {
    msg.textContent = 'Looking up…';
    try {
      const food = await lookupBarcode(code);
      if (!food) { msg.textContent = 'Not in Open Food Facts. Add it from the label instead.'; return offerManual(code); }
      state.custom = [food, ...state.custom.filter((f) => f.barcode !== code)];
      persist(); index = buildIndex();
      useScanned(food);
    } catch {
      msg.textContent = 'Lookup failed (offline?). Add it from the label instead.';
      offerManual(code);
    }
  };
  if (state.settings.lookups) return go();
  msg.textContent = `Look up ${code} on Open Food Facts? Only these digits are sent.`;
  $('#scanBtns').innerHTML = `<button type="button" class="btn" id="once">Look up</button>
    <button type="button" class="btn ghost" id="always">Always allow</button>
    <button type="button" class="btn ghost" id="manual">Enter label myself</button>`;
  $('#once').addEventListener('click', go);
  $('#always').addEventListener('click', () => { state.settings.lookups = true; persist(); go(); });
  $('#manual').addEventListener('click', () => { $('#scan').close(); openFoodForm({ barcode: code }); });
}

function offerManual(code) {
  $('#scanBtns').innerHTML = '<button type="button" class="btn" id="manual">Enter label</button>';
  $('#manual').addEventListener('click', () => { $('#scan').close(); openFoodForm({ barcode: code }); });
}

function useScanned(food) {
  $('#scan').close();
  appendLines([`1 serving ${food.name}`]);
}

function appendLines(lines) {
  const q = $('#q');
  const add = lines.join(', ');
  draft.text = draft.text.trim() ? `${draft.text.trim()}, ${add}` : add;
  q.value = draft.text; autosize(q);
  renderPreview();
  q.focus();
}

// ── photo → food (on this device only) ───────────────────────────────
// The picture is decoded in memory, shrunk to 224×224 for the model and
// dropped. It is never saved and never leaves the device.
const vision = () => import('./lib/vision.js');
const mb = (b) => `${Math.round(b / 1e6)} MB`;

async function openPhoto(file) {
  const dlg = $('#photo');
  const url = URL.createObjectURL(file);
  dlg.innerHTML = `<form class="sheet">
    <header><h3>Photo</h3><button type="button" class="icon" data-close aria-label="Close">${ICON.x}</button></header>
    <img class="shot" id="shot" alt="Your photo" src="${url}">
    <div id="photoBody" aria-live="polite"><p class="note">Looking…</p></div>
    <p class="note fine">Recognised on this device. The photo isn’t saved or uploaded.</p>
  </form>`;
  dlg.addEventListener('close', () => { URL.revokeObjectURL(url); dlg.innerHTML = ''; }, { once: true });
  if (!dlg.open) dlg.showModal();
  const body = $('#photoBody');
  const alive = () => dlg.open && body.isConnected;
  let v;
  try { v = await vision(); } catch { body.innerHTML = '<p class="note">Photo recognition couldn’t load. Type what you ate instead.</p>'; return; }

  if (await v.nanoReady()) {
    body.innerHTML = '<p class="note">Looking with Chrome’s on-device AI…</p>';
    try {
      const lines = await v.nanoDescribe(file);
      if (!alive()) return;
      if (lines.length) return showLines(body, lines.map((l) => ({ line: l })), 'Chrome on-device AI');
    } catch { /* fall back to Gram's own model */ }
  }

  const status = await v.modelStatus();
  if (!alive()) return;
  if (status === 'unsupported') { body.innerHTML = '<p class="note">This browser can’t run photo recognition. Type what you ate instead.</p>'; return; }
  if (status === 'none') {
    const size = await v.modelSize().catch(() => 0);
    body.innerHTML = `<p class="note">Photo recognition runs entirely on this device. It needs a one-time download of Gram’s food model${size ? ` (${mb(size)})` : ''} from this site — after that it works offline. You can remove it in Settings.</p>
      <div class="btns"><button type="button" class="btn" id="getModel">Download &amp; recognise</button></div>`;
    $('#getModel').addEventListener('click', async () => {
      body.innerHTML = '<p class="note">Downloading… <span class="num" id="dlPct">0%</span></p><progress id="dlBar" max="1" value="0"></progress>';
      try {
        await v.downloadModel((f) => { const b = $('#dlBar'), pc = $('#dlPct'); if (b) b.value = f; if (pc) pc.textContent = `${Math.round(f * 100)}%`; });
      } catch (e) {
        if (alive()) body.innerHTML = `<p class="note">Download failed (${esc(e.message)}). Check your connection and try again.</p>`;
        return;
      }
      if (alive()) runModel(v, file, body, alive);
    });
    return;
  }
  runModel(v, file, body, alive);
}

async function runModel(v, file, body, alive) {
  body.innerHTML = '<p class="note">Recognising…</p>';
  let result;
  try {
    result = candidates(await v.recognise(file), findFood);
  } catch {
    if (alive()) body.innerHTML = '<p class="note">Couldn’t read that image. Try another photo, or type what you ate.</p>';
    return;
  }
  if (!alive()) return;
  if (!result.isFood) { body.innerHTML = '<p class="note">No food spotted. Try a closer photo of the plate, or type what you ate.</p>'; return; }
  showLines(body, result.items.map(({ food, p }) => ({ line: photoLine(food), p })), 'Gram’s on-device model');
}

function showLines(body, rows, engine) {
  const items = rows.map((r) => ({ ...r, parsed: parseMeal(r.line, index)[0] }));
  body.innerHTML = `<p class="note">${rows.length > 1 && rows[0].p != null ? 'Best guesses — tick what’s on the plate.' : 'Found — untick anything that’s wrong.'}</p>
    <ul class="list picks">${items.map((it, i) => `<li><label class="check">
      <input type="checkbox" data-pick="${i}" ${i === 0 || it.p == null ? 'checked' : ''}>
      <span><b>${esc(it.parsed?.food?.name || it.line)}</b>
      <small class="num">${it.parsed?.food ? `${esc(it.parsed.label || `${g1(it.parsed.grams)} g`)} · ~${fmt(it.parsed.kcal)} kcal` : 'not in the food list — you can add it'}${it.p != null ? ` · ${Math.round(it.p * 100)}% match` : ''}</small></span>
    </label></li>`).join('')}</ul>
    <p class="note">Portions are estimates — a photo can’t weigh food. Adjust the grams before logging.</p>
    <div class="btns"><button type="button" class="btn" id="usePhoto">Add to meal</button></div>
    <p class="note fine">${esc(engine)}</p>`;
  $('#usePhoto').addEventListener('click', () => {
    const lines = items.filter((_, i) => body.querySelector(`[data-pick="${i}"]`).checked).map((it) => it.line);
    $('#photo').close();
    if (lines.length) appendLines(lines);
  });
}

// ── Chrome / installable-app integration ─────────────────────────────
let installEvent = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: minimal-ui)').matches;

window.addEventListener('beforeinstallprompt', (e) => {
  // Chrome would show its own mini-infobar; offer a quiet button instead.
  e.preventDefault();
  installEvent = e;
  const b = $('[data-act="install"]');
  if (b && !standalone()) b.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  const b = $('[data-act="install"]'); if (b) b.hidden = true;
  protectStorage();
  toast('Installed — Gram now opens like an app and works offline');
});

async function promptInstall() {
  if (!installEvent) return;
  const ev = installEvent;
  installEvent = null;
  $('[data-act="install"]').hidden = true;
  await ev.prompt(); // if dismissed, Chrome fires beforeinstallprompt again later
}

/** Ask the browser not to evict our storage under disk pressure (Chrome grants this silently to engaged/installed sites). */
async function protectStorage() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch { /* unsupported */ }
}

async function storageStatus() {
  try {
    if (!navigator.storage?.persisted) return '';
    if (await navigator.storage.persisted()) return 'Storage is protected: the browser won’t clear it to free space.';
    return 'The browser may clear site data if the device runs low on space. Installing Gram (or exporting backups) protects it.';
  } catch { return ''; }
}

function focusComposer() { const q = $('#q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }

// "/" jumps to the food input (desktop Chrome); Esc leaves it.
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target.tagName || '').toLowerCase();
  const typing = ['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable;
  if (e.key === '/' && !typing && !document.querySelector('dialog[open]')) { e.preventDefault(); focusComposer(); }
  else if (e.key === 'Escape' && e.target.id === 'q') e.target.blur();
});

// App shortcut "Log food" (manifest) and re-launches into the open window.
// (A query, not "#log": that fragment would scroll to the #log section and steal focus.)
function handleLaunch(url) {
  if (new URL(url, location.href).searchParams.get('action') !== 'log') return;
  goDay(dayKey());
  focusComposer();
  history.replaceState(null, '', location.pathname); // keep reloads/bookmarks clean
}
if ('launchQueue' in window) window.launchQueue.setConsumer((params) => { if (params.targetURL) handleLaunch(params.targetURL); });

// ── boot ─────────────────────────────────────────────────────────────
shell();
render();
handleLaunch(location.href);
if (standalone()) protectStorage();
// Re-render when the date rolls over or the tab returns.
function checkRollover() {
  if (followToday && viewDay !== dayKey()) { viewDay = dayKey(); draft.meal = null; }
  render();
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkRollover(); });
setInterval(() => { if (!document.hidden && followToday && viewDay !== dayKey()) checkRollover(); }, 60_000);
window.addEventListener('storage', (e) => { if (e.key === 'gram.v1') { state = load(); index = buildIndex(); render(); } });
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
