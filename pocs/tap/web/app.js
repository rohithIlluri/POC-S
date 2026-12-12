// Tap: see who's around you right now, say hi, chat, and if you both press
// Connect, keep each other.
//
// Everything lives on this phone: your keys, your name, your chats, your
// people and your Outbreak side, in IndexedDB. The server is a switchboard.
// It shows you who else has the radar on within about 100 m, forgets you 30
// seconds after you stop, and passes along sealed messages it can't read.
//
// Browsers can't use Bluetooth to find each other, so "nearby" comes from
// location: a geohash-8 cell (about 38 x 19 m). Your coordinates never
// leave the phone; others only see "here" or "nearby".
import { newIdentity, signRequest, seal, open, deviceId, verifyText } from './crypto.js';
import { thisWeek, meet, SIDES, ALLIES_FOR_IMMUNITY } from './game.js';
import { geohash } from './geo.js';

const RADAR_MS = 4000;
const INBOX_MS = 2000;
const INBOX_HIDDEN_MS = 10000;
const ASK_EXPIRES_MS = 10 * 60 * 1000; // the server drops undelivered mail after 10 minutes
const MAX_TEXT = 500;
const MAX_NAME = 40;
const LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|co|me|app|ly|gg)\b)/i;

// ---- this phone's storage ----

const DB = 'tap-local';
function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('kv');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('kv', mode);
      const r = fn(tx.objectStore('kv'));
      tx.oncomplete = () => { db.close(); resolve(r?.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}
const load = (key) => idb('readonly', (s) => s.get(key));
const store = (key, value) => idb('readwrite', (s) => s.put(value, key));
const wipe = () => new Promise((resolve) => {
  const req = indexedDB.deleteDatabase(DB);
  req.onsuccess = req.onerror = req.onblocked = () => resolve();
});

// ---- state ----

const S = {
  me: null, // { name, device, signPub, boxPub, bind, sign, box }
  peers: {}, // device -> { device, name, signKey, boxKey, state, msgs, unread, myConnect, theirConnect, at }
  blocks: [],
  game: null,
  tab: 'radar',
  chat: null, // the device whose chat is open
  radar: { on: false, status: 'off', people: [], gh: '', watch: null, timer: null, sig: '' },
  toast: '',
  hidden: false, // reported by several people: off the radar for a day
  clockOffset: 0,
};

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => store('data', { peers: S.peers, blocks: S.blocks, game: S.game }).catch(() => {}), 150);
}
function changed() { save(); render(); }

// ---- the server: a handful of signed requests ----

async function api(method, path, body) {
  const raw = body ? JSON.stringify(body) : '';
  for (let attempt = 0; ; attempt++) {
    const headers = await signRequest(S.me, method, path, raw, Date.now() + S.clockOffset);
    if (raw) headers['Content-Type'] = 'application/json';
    const res = await fetch(path, { method, headers, body: raw || undefined });
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const date = Date.parse(res.headers.get('Date') || '');
    if (data.code === 'clock' && attempt === 0 && date) { // this phone's clock is off: use the server's
      S.clockOffset = date - Date.now();
      continue;
    }
    if (data.code === 'hidden') onHidden();
    throw Object.assign(new Error(data.error || `${res.status}`), { status: res.status, code: data.code });
  }
}

async function send(p, msg) {
  const payload = await seal(S.me, p.device, p.boxKey, msg);
  return api('POST', '/v1/send', { to: p.device, payload });
}
const sendQuietly = (p, msg) => send(p, msg).catch(() => {});

function onHidden() {
  S.hidden = true;
  if (S.radar.on) stopRadar(false);
}

// ---- radar ----

const verified = new Set(); // device ids whose keys we've checked

async function trustworthy(person) {
  if (verified.has(person.device)) return true;
  const ok = (await deviceId(person.sign_key)) === person.device && (await verifyText(person.sign_key, person.box_key, person.bind));
  if (ok) verified.add(person.device);
  return ok;
}

function startRadar() {
  if (!navigator.geolocation) { S.radar.status = 'unsupported'; render(); return; }
  S.radar.on = true;
  S.radar.status = 'locating';
  localStorage.setItem('tap.radar', 'on');
  S.radar.watch = navigator.geolocation.watchPosition((pos) => {
    const first = !S.radar.gh;
    S.radar.gh = geohash(pos.coords.latitude, pos.coords.longitude, 8);
    if (first) radarTick();
  }, (err) => {
    stopRadar(false);
    S.radar.status = err.code === 1 ? 'denied' : 'nolocation';
    render();
  }, { enableHighAccuracy: true, maximumAge: 15000, timeout: 30000 });
  clearInterval(S.radar.timer);
  S.radar.timer = setInterval(radarTick, RADAR_MS);
  render();
}

function stopRadar(tellServer = true) {
  const r = S.radar;
  if (r.watch !== null) navigator.geolocation.clearWatch(r.watch);
  clearInterval(r.timer);
  Object.assign(r, { on: false, status: 'off', people: [], gh: '', watch: null, timer: null, sig: '' });
  if (tellServer) {
    localStorage.removeItem('tap.radar');
    api('DELETE', '/v1/radar').catch(() => {});
  }
  render();
}

let radarBusy = false;
async function radarTick() {
  if (!S.radar.on || !S.radar.gh || radarBusy) return;
  radarBusy = true;
  try {
    const res = await api('POST', '/v1/radar', { name: S.me.name, geohash: S.radar.gh, box_key: S.me.boxPub, bind: S.me.bind });
    const people = [];
    for (const p of res.people || []) {
      if (!S.blocks.includes(p.device) && (await trustworthy(p))) people.push({ ...p, name: cleanName(p.name) });
    }
    if (S.radar.on) {
      S.radar.people = people;
      S.radar.status = 'on';
    }
    S.hidden = false;
  } catch (e) {
    if (e.code !== 'hidden' && S.radar.on) S.radar.status = 'trouble';
  } finally {
    radarBusy = false;
  }
  const sig = S.radar.status + JSON.stringify(S.radar.people.map((p) => [p.device, p.name, p.near]));
  if (sig !== S.radar.sig) { S.radar.sig = sig; render(); }
}

// ---- inbox ----

let inboxBusy = false;
async function inboxTick() {
  if (inboxBusy || !S.me) return;
  inboxBusy = true;
  let got = false;
  try {
    const { mail } = await api('POST', '/v1/inbox');
    for (const m of mail || []) got = (await receive(m)) || got;
  } catch { /* offline or busy; try again soon */ }
  inboxBusy = false;
  if (expireAsks()) got = true;
  if (got) changed();
}
function inboxLoop() {
  inboxTick().finally(() => setTimeout(inboxLoop, document.hidden ? INBOX_HIDDEN_MS : INBOX_MS));
}

const talking = (p) => !!p && (p.state === 'chat' || p.state === 'connected');

async function receive(m) {
  if (S.blocks.includes(m.from)) return false;
  const got = await open(S.me, m.from, m.from_key, m.payload);
  if (!got) return false;
  const { msg, box } = got;
  let p = S.peers[m.from];
  const now = Date.now();
  switch (msg.t) {
    case 'hi':
      if (p?.state === 'asked') { // we both said hi
        p.state = 'chat';
        p.msgs.push(sys(`You and ${p.name} both said hi.`));
      } else if (!talking(p)) {
        p = S.peers[m.from] = newPeer(m.from, cleanName(msg.name), m.from_key, box, 'incoming');
        buzz();
      } else {
        return false;
      }
      break;
    case 'accept':
      if (p?.state !== 'asked') return false;
      p.state = 'chat';
      p.msgs.push(sys(`${p.name} said yes. Say something.`));
      if (!S.chat) { S.chat = p.device; S.tab = 'chats'; }
      buzz();
      break;
    case 'decline':
      if (p?.state !== 'asked') return false;
      delete S.peers[m.from];
      toast(`${p.name} can’t chat right now.`);
      return true;
    case 'msg': {
      if (!talking(p) || typeof msg.text !== 'string') return false;
      const text = msg.text.slice(0, MAX_TEXT).trim();
      if (!text) return false;
      p.msgs.push({ mine: false, text, at: now });
      if (S.chat !== p.device) p.unread = (p.unread || 0) + 1;
      if (S.chat !== p.device || document.hidden) buzz();
      break;
    }
    case 'connect':
      if (p?.state !== 'chat') return false;
      p.theirConnect = SIDES.includes(msg.side) ? msg.side : 'human';
      if (!p.myConnect) p.msgs.push(sys(`${p.name} wants to connect.`));
      await maybeConnected(p);
      break;
    case 'leave':
      if (!p || p.state === 'connected') return false;
      if (p.state === 'chat') {
        p.state = 'ended';
        p.msgs.push(sys(`${p.name} left.`));
      } else {
        delete S.peers[m.from];
        return true;
      }
      break;
    default:
      return false;
  }
  p.at = now;
  return true;
}

function newPeer(device, name, signKey, boxKey, state) {
  return { device, name, signKey, boxKey, state, msgs: [], unread: 0, myConnect: null, theirConnect: null, at: Date.now() };
}
const sys = (text) => ({ sys: true, text, at: Date.now() });

// Asks nobody answered within ten minutes can't be answered any more.
function expireAsks() {
  let any = false;
  for (const p of Object.values(S.peers)) {
    if ((p.state === 'asked' || p.state === 'incoming') && Date.now() - p.at > ASK_EXPIRES_MS) {
      delete S.peers[p.device];
      any = true;
    }
  }
  return any;
}

// ---- what you can do ----

async function sayHi(person) {
  const p = newPeer(person.device, person.name, person.sign_key, person.box_key, 'asked');
  S.peers[p.device] = p;
  changed();
  try {
    await send(p, { t: 'hi', name: S.me.name });
  } catch (e) {
    delete S.peers[p.device];
    toast(problem(e));
    changed();
  }
}

async function accept(p) {
  p.state = 'chat';
  p.at = Date.now();
  p.msgs.push(sys(`You’re chatting with ${p.name}. Be kind.`));
  S.chat = p.device;
  changed();
  try { await send(p, { t: 'accept', name: S.me.name }); } catch (e) { toast(problem(e)); }
}

function decline(p) {
  delete S.peers[p.device];
  changed();
  sendQuietly(p, { t: 'decline' });
}

async function say(p, text) {
  text = text.trim().slice(0, MAX_TEXT);
  if (!text) return true;
  if (p.state !== 'connected' && LINK.test(text)) {
    toast('Links can be shared once you’re connected.');
    return false;
  }
  try {
    await send(p, { t: 'msg', text });
  } catch (e) {
    toast(problem(e));
    return false;
  }
  p.msgs.push({ mine: true, text, at: Date.now() });
  p.at = Date.now();
  changed();
  return true;
}

async function pressConnect(p) {
  S.game = await thisWeek(S.game, S.me.device);
  p.myConnect = S.game.side;
  changed();
  try {
    await send(p, { t: 'connect', side: p.myConnect });
  } catch (e) {
    p.myConnect = null;
    toast(problem(e));
    changed();
    return;
  }
  await maybeConnected(p);
  changed();
}

async function maybeConnected(p) {
  if (p.state !== 'chat' || !p.myConnect || !p.theirConnect) return;
  p.state = 'connected';
  S.game = await thisWeek(S.game, S.me.device);
  const r = meet(S.game, p.myConnect, { device: p.device, name: p.name, side: p.theirConnect });
  S.game = r.game;
  p.msgs.push(sys(`You’re connected. ${r.text}`));
  toast(`Connected with ${p.name}`);
  buzz();
}

function leave(p) {
  if (p.state !== 'connected') sendQuietly(p, { t: 'leave' });
  delete S.peers[p.device];
  if (S.chat === p.device) S.chat = null;
  changed();
}

function report(p) {
  if (!confirm(`Report ${p.name}? They’ll be blocked on this phone, and if a few people report them they’re off the radar for a day.`)) return;
  api('POST', '/v1/report', { about: p.device }).catch(() => {});
  if (!S.blocks.includes(p.device)) S.blocks.push(p.device);
  S.radar.people = S.radar.people.filter((x) => x.device !== p.device);
  leave(p);
  toast(`Reported and blocked ${p.name}.`);
}

function problem(e) {
  return {
    rate_limited: 'Slow down a little.',
    hidden: 'Several people reported this phone, so it’s off the radar for a day.',
    bad_payload: 'That message is too long.',
  }[e.code] || 'Couldn’t reach them. Check your connection.';
}

// ---- little things ----

function cleanName(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, MAX_NAME) || 'Someone';
}
const initial = (name) => (name.trim()[0] || '?').toUpperCase();

let toastTimer = null;
function toast(text) {
  S.toast = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { S.toast = ''; render(); }, 3200);
  render();
}

function buzz() {
  navigator.vibrate?.(60);
  root.classList.remove('buzz');
  void root.offsetWidth;
  root.classList.add('buzz');
}

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false || kid === '') continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

const ICONS = {
  radar: 'M12 12m-1 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2',
  chats: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z',
  play: 'M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z',
  you: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
};
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

const avatar = (name, cls = '') => h('div', { class: `avatar ${cls}`, 'aria-hidden': 'true' }, initial(name));
const sideName = (side) => ({ human: 'Human', zombie: 'Zombie', immune: 'Immune' }[side] || 'Human');

// ---- screens ----

const root = document.getElementById('app');

function render() {
  // Keep what you're typing, and where, across redraws.
  const active = document.activeElement;
  const keep = active?.id && root.contains(active) ? { id: active.id, value: active.value, start: active.selectionStart } : null;
  const log = root.querySelector('.bubbles');
  const stick = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 40;

  root.dataset.side = S.game?.side || 'human';
  const inChat = S.me && S.chat && S.peers[S.chat];
  root.classList.toggle('in-chat', !!inChat);
  root.replaceChildren(...(S.me ? (inChat ? chatScreen(S.peers[S.chat]) : tabbed()) : onboarding()).filter(Boolean));
  if (S.toast) root.append(h('div', { class: 'toast', role: 'status' }, S.toast));

  const waiting = Object.values(S.peers).reduce((n, p) => n + (p.unread || 0) + (p.state === 'incoming' ? 1 : 0), 0);
  document.title = waiting ? `(${waiting}) Tap` : 'Tap';

  if (keep) {
    const el = document.getElementById(keep.id);
    if (el && !el.disabled) {
      if (typeof keep.value === 'string' && 'value' in el) el.value = keep.value;
      el.focus();
      try { el.setSelectionRange(keep.start, keep.start); } catch { /* not a text field */ }
    }
  }
  const bubbles = root.querySelector('.bubbles');
  if (bubbles && stick) bubbles.scrollTop = bubbles.scrollHeight;
}

let draft = { name: '', adult: false };
function onboarding() {
  const go = h('button', { class: 'go', type: 'submit', disabled: !(draft.name.trim() && draft.adult) }, 'Start');
  const update = () => { go.disabled = !(draft.name.trim() && draft.adult); };
  const form = h('form', {
    class: 'home', onsubmit: async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      go.disabled = true;
      go.textContent = 'Starting…';
      const id = await newIdentity();
      const me = { ...id, name: cleanName(draft.name) };
      await store('me', me);
      S.me = me;
      S.game = await thisWeek(null, S.me.device);
      save();
      inboxLoop();
      render();
    },
  },
  h('div', { class: 'wordmark' }, 'Tap'),
  h('p', { class: 'sub' }, 'See who’s around you right now. Say hi. If you both like it, connect.'),
  h('input', { class: 'text', id: 'name', value: draft.name, placeholder: 'Your first name', maxlength: MAX_NAME, autocomplete: 'given-name', 'aria-label': 'Your first name', oninput: (e) => { draft.name = e.target.value; update(); } }),
  h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'adult', checked: draft.adult, onchange: (e) => { draft.adult = e.target.checked; update(); } }), 'I’m 18 or older'),
  go,
  h('p', { class: 'small fine' }, 'No account, no phone number, no photo. Your chats and people stay on this phone. Our server only passes sealed messages along and forgets them.'));
  return [h('div', { class: 'screen' }, form)];
}

function tabbed() {
  const screens = { radar: radarScreen, chats: chatsScreen, play: playScreen, you: youScreen };
  const tabs = [['radar', 'Radar'], ['chats', 'Chats'], ['play', 'Outbreak'], ['you', 'You']];
  const attention = Object.values(S.peers).some((p) => p.unread || p.state === 'incoming');
  return [
    h('div', { class: 'status' },
      h('span', { class: 'brand' }, 'Tap'),
      h('span', { class: 'side' }, h('span', { class: 'dot' }), sideName(S.game?.side))),
    h('div', { class: 'screen' }, screens[S.tab]()),
    h('nav', { class: 'tabs', role: 'tablist', style: `--n:${tabs.length}` },
      tabs.map(([key, label]) => h('button', {
        role: 'tab', 'aria-selected': String(S.tab === key), onclick: () => { S.tab = key; render(); },
      }, h('span', { class: key === 'chats' && attention ? 'badge' : '' }, icon(key)), label))),
  ];
}

function personRow(name, meta, cls, ...actions) {
  return h('div', { class: `row ${cls || ''}` }, avatar(name),
    h('div', { class: 'body' }, h('div', { class: 'name' }, name), h('div', { class: 'meta' }, meta)),
    h('span', { class: 'row-buttons' }, ...actions));
}

function radarScreen() {
  const r = S.radar;
  if (S.hidden) {
    return [h('div', { class: 'home' }, h('div', { class: 'radar idle' }),
      h('div', { class: 'home-title' }, 'Off the radar'),
      h('p', { class: 'sub' }, 'Several people reported this phone, so it’s hidden for a day. You can still talk to the people you’re connected with.'))];
  }
  if (!r.on) {
    const why = {
      denied: 'Location is blocked for this site. Allow it in your browser’s settings, then try again.',
      nolocation: 'Couldn’t find where you are. Try again outside or near a window.',
      unsupported: 'This browser can’t share location.',
    }[r.status];
    return [h('div', { class: 'home' },
      h('div', { class: 'radar idle' }, h('div', { class: 'radar-dot' })),
      h('div', { class: 'home-title' }, 'Who’s here?'),
      h('p', { class: 'sub' }, 'Turn on the radar to see people within about 100 m who have Tap open. They see your first name, nothing else.'),
      why ? h('p', { class: 'sub warn' }, why) : null,
      h('button', { class: 'go', onclick: startRadar }, 'Turn on radar'),
      h('p', { class: 'small fine' }, 'Your exact location never leaves this phone. The server forgets you 30 seconds after you turn it off.')),
    incomingSection()];
  }
  const people = r.people.filter((person) => S.peers[person.device]?.state !== 'incoming'); // those are shown above
  const count = r.people.length;
  return [
    h('div', { class: 'radar' }, h('div', { class: 'sweep' }), h('div', { class: 'radar-dot' })),
    h('p', { class: 'center radar-count' }, r.status === 'locating' ? 'Finding where you are…'
      : r.status === 'trouble' ? 'Reconnecting…'
        : count ? `${count} ${count === 1 ? 'person' : 'people'} nearby` : 'Nobody nearby yet'),
    incomingSection(),
    h('div', { class: 'radar-list' },
      people.length ? h('div', { class: 'section' }, 'Nearby') : null,
      people.map((person) => {
        const p = S.peers[person.device];
        const near = person.near === 'here' ? 'Right here' : 'Nearby';
        if (p?.state === 'asked') return personRow(person.name, near, '', h('button', { class: 'pill waiting', disabled: true }, 'Waiting…'));
        if (talking(p)) return personRow(person.name, p.state === 'connected' ? 'Connected' : 'Chatting', '', h('button', { class: 'pill', onclick: () => openChat(p) }, 'Open'));
        return personRow(person.name, near, '', h('button', { class: 'pill', onclick: () => sayHi(person) }, 'Say hi'));
      }),
      !count && r.status === 'on' ? h('p', { class: 'sub center' }, 'Leave this open. People show up when they open Tap around you.') : null),
    h('div', { class: 'center' }, h('button', { class: 'link', onclick: () => stopRadar() }, 'Turn off radar')),
  ];
}

function incomingSection() {
  const incoming = Object.values(S.peers).filter((p) => p.state === 'incoming');
  if (!incoming.length) return null;
  return h('div', {},
    h('div', { class: 'section' }, 'Wants to chat'),
    incoming.map((p) => personRow(p.name, 'Said hi', 'incoming',
      h('button', { class: 'more-btn', 'aria-label': `Decline ${p.name}`, onclick: () => decline(p) }, '✕'),
      h('button', { class: 'pill', onclick: () => accept(p) }, 'Chat'))));
}

function openChat(p) {
  S.chat = p.device;
  p.unread = 0;
  changed();
}

function lastLine(p) {
  const m = p.msgs[p.msgs.length - 1];
  if (!m) return p.state === 'asked' ? 'Waiting for them to say yes' : '';
  return m.sys ? m.text : (m.mine ? 'You: ' : '') + m.text;
}

function chatsScreen() {
  const all = Object.values(S.peers).sort((a, b) => b.at - a.at);
  const now = all.filter((p) => ['chat', 'asked', 'ended'].includes(p.state));
  const people = all.filter((p) => p.state === 'connected');
  const row = (p) => h('button', { class: `row tap-row ${p.unread ? 'unread' : ''}`, onclick: () => openChat(p) },
    avatar(p.name), h('div', { class: 'body' }, h('div', { class: 'name' }, p.name), h('div', { class: 'meta' }, lastLine(p))),
    p.unread ? h('span', { class: 'count' }, p.unread) : null);
  if (!all.length) {
    return [h('h2', {}, 'Chats'), h('p', { class: 'empty' }, 'No chats yet. Turn on the radar and say hi to someone nearby.')];
  }
  return [
    h('h2', {}, 'Chats'),
    incomingSection(),
    now.length ? [h('div', { class: 'section' }, 'Now'), now.map(row)] : null,
    h('div', { class: 'section' }, 'People', h('span', {}, people.length || '')),
    people.length ? people.map(row) : h('p', { class: 'sub' }, 'When you both press Connect in a chat, they stay here.'),
  ];
}

function chatScreen(p) {
  p.unread = 0;
  const status = {
    asked: 'Waiting for them to say yes',
    chat: 'Chatting · ends when one of you leaves',
    ended: 'Left the chat',
    connected: 'Connected',
    incoming: 'Wants to chat',
  }[p.state];
  const head = h('div', { class: 'chat-head' },
    h('button', { class: 'back', 'aria-label': 'Back', onclick: () => { S.chat = null; if (p.state === 'ended') leave(p); else render(); } }, '‹'),
    avatar(p.name),
    h('div', { class: 'body' }, h('div', { class: 'name' }, p.name), h('div', { class: 'meta' }, status)),
    h('details', { class: 'menu' }, h('summary', { 'aria-label': 'More' }, '•••'),
      h('div', { class: 'menu-items' },
        h('button', { onclick: () => leave(p) }, p.state === 'connected' ? 'Remove from People' : 'Leave chat'),
        h('button', { class: 'danger', onclick: () => report(p) }, 'Report and block'))));

  const bubbles = h('div', { class: 'bubbles', 'aria-live': 'polite' },
    p.msgs.map((m) => (m.sys ? h('p', { class: 'sys' }, m.text) : h('p', { class: `bubble ${m.mine ? 'mine' : ''}` }, m.text))));

  let bar = null;
  if (p.state === 'chat') {
    if (p.myConnect && !p.theirConnect) {
      bar = h('div', { class: 'connect-bar' }, h('span', {}, `Waiting for ${p.name} to press Connect too.`));
    } else {
      bar = h('div', { class: 'connect-bar' },
        h('span', {}, p.theirConnect ? `${p.name} wants to connect.` : 'Press Connect, both of you, to stay in touch.'),
        h('button', { class: 'pill', onclick: () => pressConnect(p) }, 'Connect'));
    }
  } else if (p.state === 'incoming') {
    bar = h('div', { class: 'connect-bar' }, h('span', {}, `${p.name} said hi.`), h('button', { class: 'pill', onclick: () => accept(p) }, 'Chat'));
  }

  const canType = talking(p);
  const input = h('input', { class: 'text', id: `say-${p.device}`, maxlength: MAX_TEXT, autocomplete: 'off', placeholder: canType ? 'Message' : p.state === 'ended' ? 'They left' : 'Waiting…', disabled: !canType, 'aria-label': 'Message' });
  const composer = h('form', {
    class: 'composer', onsubmit: async (e) => {
      e.preventDefault();
      const text = input.value;
      input.value = '';
      if (!(await say(p, text))) {
        const now = document.getElementById(input.id);
        if (now && !now.value) now.value = text;
      }
    },
  }, input, h('button', { type: 'submit', disabled: !canType, 'aria-label': 'Send' }, '↑'));
  return [head, bubbles, bar, composer];
}

function playScreen() {
  const g = S.game;
  if (!g) return [];
  const weekNo = Number(g.week.split('W')[1]);
  const line = {
    human: g.allies.length ? `${g.allies.length} of ${ALLIES_FOR_IMMUNITY} allies on the way to immunity.` : `Connect with ${ALLIES_FOR_IMMUNITY} people to become immune.`,
    zombie: g.start === 'zombie' && !g.log.length ? 'You started this week infected. Connect with humans to spread it.' : 'Connect with humans to bite them. Someone immune can cure you.',
    immune: 'Nothing can bite you. Connect with zombies to cure them.',
  }[g.side];
  return [
    h('div', { class: 'hero' }, h('p', { class: 'state' }, g.side), h('p', { class: 'sub' }, line)),
    h('div', { class: 'stats' },
      h('div', {}, h('b', {}, `${Math.min(g.allies.length, ALLIES_FOR_IMMUNITY)}/${ALLIES_FOR_IMMUNITY}`), h('span', {}, 'allies')),
      h('div', {}, h('b', {}, g.bites), h('span', {}, 'bitten')),
      h('div', {}, h('b', {}, g.cures), h('span', {}, 'cured'))),
    h('div', { class: 'section' }, `Week ${weekNo}`, h('span', {}, 'starts over Monday')),
    g.log.length ? g.log.map((e) => h('p', { class: 'log-line' }, e.text)) : h('p', { class: 'sub' }, 'Nothing yet. Every connection this week counts.'),
    h('div', { class: 'section' }, 'How it works'),
    h('ul', { class: 'rules' },
      h('li', {}, h('span', { class: 'dot', style: '--c:var(--zombie)' }), h('span', {}, h('b', {}, 'Zombies'), ' bite the humans they connect with.')),
      h('li', {}, h('span', { class: 'dot', style: '--c:var(--human)' }), h('span', {}, h('b', {}, 'Humans'), ` with ${ALLIES_FOR_IMMUNITY} allies become immune.`)),
      h('li', {}, h('span', { class: 'dot', style: '--c:var(--immune)' }), h('span', {}, h('b', {}, 'Immune'), ' people cure the zombies they connect with.'))),
    h('p', { class: 'small' }, 'One phone in ten starts each week as a zombie. Your side lives on this phone only.'),
  ];
}

function youScreen() {
  const nameInput = h('input', { class: 'text', id: 'rename', value: S.me.name, maxlength: MAX_NAME, 'aria-label': 'Your first name' });
  return [
    h('div', { class: 'hero' }, avatar(S.me.name, 'big'), h('p', { class: 'you-name' }, S.me.name),
      h('p', { class: 'small' }, `Phone ID ${S.me.device.slice(0, 8)}`)),
    h('form', {
      class: 'note-row', onsubmit: async (e) => {
        e.preventDefault();
        S.me.name = cleanName(nameInput.value);
        await store('me', S.me);
        toast('Name saved');
      },
    }, nameInput, h('button', { type: 'submit' }, 'Save')),
    h('div', { class: 'section' }, 'Your data'),
    h('p', { class: 'sub' }, 'Your people, chats and game live on this phone and nowhere else. Our server passes sealed messages along and forgets them within 10 minutes. If you clear this site’s data, they’re gone for good.'),
    h('div', { class: 'actions' },
      h('button', { class: 'link', onclick: download }, 'Download my data'),
      S.blocks.length ? h('button', { class: 'link', onclick: () => { S.blocks = []; changed(); toast('Unblocked everyone'); } }, `Unblock ${S.blocks.length}`) : null,
      h('button', { class: 'link danger', onclick: deleteEverything }, 'Delete everything')),
  ];
}

function download() {
  const people = Object.values(S.peers).map(({ device, name, state, msgs }) => ({ device, name, state, messages: msgs }));
  const data = { app: 'Tap', exported: new Date().toISOString(), me: { name: S.me.name, device: S.me.device }, people, blocked: S.blocks, outbreak: S.game };
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'tap-data.json' });
  document.body.append(a);
  a.click();
  a.remove();
}

async function deleteEverything() {
  if (!confirm('Delete everything on this phone? Your people, chats and keys go away for good.')) return;
  if (S.radar.on) {
    stopRadar();
    await new Promise((r) => setTimeout(r, 300));
  }
  clearTimeout(saveTimer);
  localStorage.clear();
  await wipe();
  location.reload();
}

// ---- start ----

async function boot() {
  indexedDB.deleteDatabase('tap'); // sessions from the old, account-based Tap
  try {
    S.me = (await load('me')) || null;
    const data = (await load('data')) || {};
    S.peers = data.peers || {};
    S.blocks = data.blocks || [];
    S.game = data.game || null;
  } catch {
    S.me = null; // no IndexedDB (some private modes): start fresh
  }
  if (S.me) {
    S.game = await thisWeek(S.game, S.me.device);
    expireAsks();
    inboxLoop();
    if (localStorage.getItem('tap.radar') === 'on') startRadar();
  }
  render();
  setInterval(async () => { // a new week can start while the app is open
    if (S.me && S.game) {
      const g = await thisWeek(S.game, S.me.device);
      if (g !== S.game) { S.game = g; changed(); }
    }
  }, 60000);
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) inboxTick(); });
boot();
