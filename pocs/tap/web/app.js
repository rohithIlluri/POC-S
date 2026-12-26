// Tap: see who's around you right now and send a connect request. If they
// accept, you're connected and can chat.
//
// Everything lives on this phone: your keys, your name, your chats, your
// people and your Outbreak side, in IndexedDB. The server is a switchboard.
// It shows you who else has the radar on within about 100 m, forgets you 30
// seconds after you stop, and passes along sealed messages it can't read.
//
// Browsers can't use Bluetooth to find each other, so "nearby" comes from
// location: a geohash-8 cell (about 38 x 19 m). Your coordinates never
// leave the phone; others only see "here" or "nearby".
import { newIdentity, signRequest, seal, open, deviceId, verifyText, b64 } from './crypto.js';
import { thisWeek, meet, duel, SIDES, ROLES, ALLIES_FOR_IMMUNITY } from './game.js';
import { freshCareer, rankOf, record, todaysDare, dareInfo, streakNow, BADGES, RANKS, XP } from './career.js';
import { geohash } from './geo.js';
import { createWorld, place, scoutSize } from './world.js';
import { startRound } from './arena.js';
import { replay } from './arena-sim.js';
import { portrait, HATS, isHat } from './critter.js';
import { play, shake, soundOn, setSound } from './fx.js';
import { VOICE_MAX_SECONDS, VOICE_MAX_BYTES, VOICE_BITS_PER_SECOND, PHOTO_PIXELS, PHOTO_MAX_CHARS, pickMime, normalMime, formatDuration, checkVoice, isPhoto } from './media.js';

const RADAR_MS = 4000;
const INBOX_MS = 2000;
const INBOX_HIDDEN_MS = 10000;
const INBOX_SLOWEST_MS = 30000; // when the server can't be reached, wait longer each time, up to this
const REQUEST_MS = 10000;
const ASK_EXPIRES_MS = 10 * 60 * 1000; // the server drops undelivered mail after 10 minutes
const MAX_TEXT = 500;
const MAX_NAME = 40;
const ICEBREAKERS = ['Hey 👋', 'What brings you here?', 'Grab a coffee?'];
// Phones sleep, and the server keeps mail for only 10 minutes, so anything
// that matters is resent until the other phone says it arrived.
const RETRY_FIRST_MS = 12000;
const RETRY_MAX_MS = 5 * 60 * 1000;
const OUTBOX_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_INCOMING = 20; // requests waiting for an answer; past this, new ones aren't even acknowledged
const DECLINES_HEARD = 2; // after this many declines in a day, someone's requests no longer reach you
const DAY_MS = 24 * 60 * 60 * 1000;
const PERMANENT = ['hidden', 'blocked', 'bad_recipient', 'bad_payload'];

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
      tx.onerror = tx.onabort = () => { db.close(); reject(tx.error); }; // a full phone aborts without an error event
    };
  });
}
const load = (key) => idb('readonly', (s) => s.get(key));
const store = (key, value) => idb('readwrite', (s) => s.put(value, key));
// wipe empties the store first, so the data is gone even if the browser holds
// the database open, then removes the database too.
const wipe = async () => {
  await idb('readwrite', (s) => s.clear()).catch(() => {});
  await new Promise((resolve) => {
    const req = indexedDB.deleteDatabase(DB);
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  });
};

// ---- state ----

const S = {
  me: null, // { name, device, signPub, boxPub, bind, sign, box }
  peers: {}, // device -> { device, name, signKey, boxKey, state, msgs, unread, myConnect, theirConnect, at, met }
  blocks: [],
  game: null,
  career: null, // XP, streak, daily dare, badges: what stays when the week starts over
  peek: false, // the secret role card is showing
  menu: false, // the chat's ··· menu is open (kept across redraws)
  rec: null, // a voice message being recorded
  playing: '', // the id of the voice message that is playing
  tab: 'radar',
  chat: null, // the device whose chat is open
  you: false, // the You screen is open
  radar: { on: false, status: 'off', people: [], more: 0, gh: '', watch: null, timer: null, sig: '' },
  toast: '',
  moment: null, // a full-screen Outbreak moment after connecting
  hidden: '', // why this phone is off the radar: 'hidden' (reported by several people, for a day) or 'blocked' (removed by the operator)
  declined: {}, // device -> { n, at }: whose requests we've turned down lately
  card: '', // the device whose player card is open
  round: null, // an Arena round being played: { el, stop }
  result: null, // how the last practice round went
  reports: [], // reports that haven't reached the server yet
  clockOffset: 0,
};

let saveTimer = null;
function save() {
  if (S.elsewhere || S.wiping) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 150);
}
// saveNow writes at once. Whatever we tell another phone we've received
// ("ack") is saved first, so a crash can't lose a message they've stopped
// resending.
function saveNow() {
  clearTimeout(saveTimer);
  if (S.elsewhere || S.wiping) return Promise.resolve(false);
  return store('data', { peers: S.peers, blocks: S.blocks, declined: S.declined, reports: S.reports, game: S.game, career: S.career }).then(() => true, () => false);
}
function changed() { save(); render(); }

// ---- the server: a handful of signed requests ----

async function api(method, path, body) {
  const raw = body ? JSON.stringify(body) : '';
  for (let attempt = 0; ; attempt++) {
    const headers = await signRequest(S.me, method, path, raw, Date.now() + S.clockOffset);
    if (raw) headers['Content-Type'] = 'application/json';
    // A request that never answers (a dead connection on the move) must not
    // freeze the inbox, so every request gives up after 10 seconds.
    const ctl = new AbortController();
    const giveUp = setTimeout(() => ctl.abort(), REQUEST_MS);
    let res;
    try {
      res = await fetch(path, { method, headers, body: raw || undefined, signal: ctl.signal });
    } finally {
      clearTimeout(giveUp);
    }
    const data = await res.json().catch(() => ({}));
    if (res.ok) return data;
    const date = Date.parse(res.headers.get('Date') || '');
    if (data.code === 'clock' && attempt === 0 && date) { // this phone's clock is off: use the server's
      S.clockOffset = date - Date.now();
      continue;
    }
    if (data.code === 'hidden' || data.code === 'blocked') onHidden(data.code);
    throw Object.assign(new Error(data.error || `${res.status}`), { status: res.status, code: data.code });
  }
}

async function send(p, msg) {
  const payload = await seal(S.me, p.device, p.boxKey, msg);
  return api('POST', '/v1/send', { to: p.device, payload });
}
const sendQuietly = (p, msg) => send(p, msg).catch(() => {});

const newId = () => b64.encode(crypto.getRandomValues(new Uint8Array(9)));

// sendReliably queues msg for p and sends it now. It stays queued, and is
// resent with backoff, until p acks it. Only errors that a retry can't fix
// are thrown.
async function sendReliably(p, msg) {
  msg.id ||= newId();
  const item = { id: msg.id, msg, at: Date.now(), last: 0, wait: RETRY_FIRST_MS, sent: false };
  (p.out ||= []).push(item);
  await saveNow(); // queued for good before the first try
  await attempt(p, item, true);
  return msg.id;
}

async function attempt(p, item, firstTime = false) {
  item.last = Date.now();
  if (!firstTime) item.wait = Math.min(item.wait * 2, RETRY_MAX_MS);
  try {
    await send(p, item.msg);
    item.sent = true;
  } catch (e) {
    if (!PERMANENT.includes(e.code)) return; // offline or rate limited: try again later
    p.out = (p.out || []).filter((o) => o !== item);
    if (firstTime) throw e;
  }
}

let retrying = false;
async function retryTick() {
  if (retrying || S.elsewhere) return false;
  retrying = true;
  let any = false;
  const now = Date.now();
  try {
    for (const p of Object.values(S.peers)) {
      if (!p.out?.length) continue;
      const keep = p.out.filter((o) => now - o.at < OUTBOX_TTL_MS);
      if (keep.length !== p.out.length) { p.out = keep; any = true; }
      for (const item of p.out.slice(0, 5)) {
        if (now - item.last >= item.wait) { await attempt(p, item); any = true; }
      }
    }
  } finally {
    retrying = false;
  }
  return any;
}

function onHidden(why) {
  S.hidden = why;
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
    if (S.radar.gh && err.code !== 1) return; // lost the signal for a moment: we still know where we were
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
  Object.assign(r, { on: false, status: 'off', people: [], more: 0, around: 0, gh: '', watch: null, timer: null, sig: '' });
  if (tellServer) {
    localStorage.removeItem('tap.radar');
    api('DELETE', '/v1/radar').catch(() => {});
  }
  render();
}

let radarBusy = false;
async function radarTick() {
  if (!S.radar.on || !S.radar.gh || radarBusy || S.elsewhere || document.hidden) return;
  radarBusy = true;
  try {
    const res = await api('POST', '/v1/radar', { name: S.me.name, geohash: S.radar.gh, box_key: S.me.boxPub, bind: S.me.bind });
    const people = [];
    for (const p of res.people || []) {
      if (!S.blocks.includes(p.device) && (await trustworthy(p))) people.push({ ...p, name: cleanName(p.name) });
    }
    if (S.radar.on) {
      S.radar.people = people;
      S.radar.more = res.more || 0;
      S.radar.around = res.around || 0;
      S.radar.status = 'on';
    } else if (!S.hidden) {
      api('DELETE', '/v1/radar').catch(() => {}); // turned off while this was on its way, which put us back
    }
    S.hidden = '';
  } catch (e) {
    if (!S.hidden && S.radar.on) S.radar.status = { rate_limited: 'slow', network_full: 'full' }[e.code] || 'trouble';
  } finally {
    radarBusy = false;
  }
  const sig = S.radar.status + JSON.stringify(S.radar.people.map((p) => [p.device, p.name, p.near])) + S.radar.more + '/' + S.radar.around;
  if (sig !== S.radar.sig) { S.radar.sig = sig; render(); }
}

const onRadar = (device) => S.radar.people.find((x) => x.device === device);

// ---- inbox ----

let inboxBusy = false;
let inboxFails = 0;
async function inboxTick() {
  if (inboxBusy || !S.me || S.elsewhere || !agreed()) return;
  inboxBusy = true;
  let got = false;
  let received = 0;
  let failed = false;
  const acks = new Map(); // device -> { device, boxKey, ids }
  try {
    const { mail } = await api('POST', '/v1/inbox');
    received = (mail || []).length;
    for (const m of mail || []) {
      try { got = (await receive(m, acks)) || got; } catch { /* one bad envelope can't cost us the rest */ }
    }
  } catch { failed = true; /* offline or busy; try again, a little slower each time */ }
  inboxFails = failed ? inboxFails + 1 : 0;
  // Keep it before telling them we have it. If this phone can't save (it's
  // full), say nothing, and they send it again.
  if (received && !(await saveNow())) acks.clear();
  for (const a of acks.values()) sendQuietly(a, { t: 'ack', ids: a.ids.slice(0, 100) });
  if (await retryTick()) save();
  await sendReports();
  inboxBusy = false;
  if (expireAsks()) got = true;
  if (got) changed();
}
let loopGen = 0;
function inboxLoop(gen = ++loopGen) {
  if (gen !== loopGen || S.elsewhere) return;
  inboxTick().finally(() => {
    const base = document.hidden ? INBOX_HIDDEN_MS : INBOX_MS;
    const wait = Math.min(base * 2 ** Math.min(inboxFails, 5), Math.max(base, INBOX_SLOWEST_MS));
    setTimeout(() => inboxLoop(gen), wait);
  });
}

// Chat opens only once the other person has accepted.
const talking = (p) => !!p && p.state === 'connected';

async function receive(m, acks) {
  if (S.blocks.includes(m.from)) return false;
  const got = await open(S.me, m.from, m.from_key, m.payload);
  if (!got) return false;
  const { msg, box } = got;
  let p = S.peers[m.from];
  const now = Date.now();

  if (msg.t === 'ack') return gotAck(p, msg.ids);
  // Their messages can overtake their accept. Don't acknowledge them yet: they
  // are resent, and by then the accept has arrived.
  if (p?.state === 'asked' && !['hi', 'accept', 'decline', 'leave'].includes(msg.t)) return false;
  // Someone we removed (or never connected with) can't put messages on our
  // phone. They aren't acknowledged either, so the sender never sees a false
  // "Delivered" for something we'll never read.
  if (!talking(p) && ['msg', 'voice', 'photo', 'look', 'duel', 'duelback'].includes(msg.t) && p?.state !== 'asked') return false;
  if (msg.t === 'hi' && !p) {
    if (Object.values(S.peers).filter((x) => x.state === 'incoming').length >= MAX_INCOMING) return false;
    const no = S.declined[m.from];
    if (no && no.n >= DECLINES_HEARD && now - no.at < DAY_MS) return false; // they aren't told, so they just see nobody answer
  }
  if (msg.t === 'accept' && !p) sendQuietly({ device: m.from, boxKey: box }, { t: 'gone' }); // we stopped waiting: tell them, or only they'd think we're connected
  if (typeof msg.id === 'string') {
    // Ack everything, even what we drop or already have, so they stop resending.
    if (!acks.has(m.from)) acks.set(m.from, { device: m.from, boxKey: p?.boxKey || box, ids: [] });
    acks.get(m.from).ids.push(msg.id);
    if (p?.got?.includes(msg.id)) return false;
  }
  const handled = await handle(p, m, msg, box, now);
  p = S.peers[m.from];
  if (handled && p && typeof msg.id === 'string') {
    (p.got ||= []).push(msg.id);
    if (p.got.length > 300) p.got.splice(0, p.got.length - 300);
  }
  return handled;
}

function gotAck(p, ids) {
  if (!p || !Array.isArray(ids)) return false;
  const done = new Set(ids);
  const before = p.out?.length || 0;
  p.out = (p.out || []).filter((o) => !done.has(o.id));
  let any = p.out.length !== before;
  for (const msg of p.msgs) if (msg.id && done.has(msg.id) && !msg.ok) { msg.ok = true; any = true; }
  return any;
}

async function handle(p, m, msg, box, now) {
  switch (msg.t) {
    case 'hi': // a connect request
      if (p?.state === 'asked') { // we asked each other at once: that's a yes both ways
        p.theirConnect = SIDES.includes(msg.side) ? msg.side : 'human';
        p.theirRole = roleOf(p.theirConnect, msg.role);
        await finishConnect(p);
      } else if (!p) {
        const side = SIDES.includes(msg.side) ? msg.side : 'human';
        p = S.peers[m.from] = newPeer(m.from, cleanName(msg.name), m.from_key, box, 'incoming');
        p.theirConnect = side;
        p.theirRole = roleOf(side, msg.role);
        play('request');
        notify(`${p.name} wants to connect`, 'Open Tap to accept or decline.', p.device);
        buzz();
      } else {
        return false; // already incoming or connected
      }
      break;
    case 'accept':
      if (p?.state !== 'asked') return false;
      p.theirConnect = SIDES.includes(msg.side) ? msg.side : 'human';
      p.theirRole = roleOf(p.theirConnect, msg.role);
      await finishConnect(p);
      break;
    case 'gone': // our yes came too late
      if (p?.state !== 'connected' || p.msgs.some((x) => !x.mine && !x.sys)) return false;
      leave(p);
      toast(`${p.name} had stopped waiting.`);
      return true;
    case 'decline':
      if (p?.state !== 'asked') return false;
      delete S.peers[m.from];
      toast(`${p.name} didn’t accept.`);
      return true;
    case 'msg': {
      if (!talking(p) || typeof msg.text !== 'string') return false;
      const text = msg.text.slice(0, MAX_TEXT).trim();
      if (!text) return false;
      p.msgs.push({ mine: false, text, at: now, id: msg.id });
      if (S.chat !== p.device) p.unread = (p.unread || 0) + 1;
      notify(p.name, text, p.device);
      if (S.chat !== p.device || document.hidden) buzz();
      break;
    }
    case 'voice': {
      const clip = talking(p) && checkVoice(msg);
      if (!clip || typeof msg.id !== 'string') return false;
      await store(`a:${msg.id}`, { mime: clip.mime, audio: clip.audio });
      p.msgs.push({ mine: false, voice: { dur: clip.dur, mime: clip.mime }, at: now, id: msg.id });
      if (S.chat !== p.device) p.unread = (p.unread || 0) + 1;
      notify(p.name, 'Voice message', p.device);
      if (S.chat !== p.device || document.hidden) buzz();
      break;
    }
    case 'photo':
      if (!talking(p)) return false;
      if (msg.img === '') delete p.photo;
      else if (isPhoto(msg.img)) p.photo = msg.img;
      else return false;
      break;
    case 'look':
      if (!talking(p) || !isHat(msg.hat)) return false;
      p.hat = msg.hat;
      break;
    case 'duel': { // they've played their round, and it's our turn
      if (!talking(p) || typeof msg.duel !== 'string' || msg.duel.length > 40 || p.msgs.some((x) => x.duel && !x.mine && !x.duel.result)) return false;
      const theirs = replay(msg.seed, msg.run);
      if (!theirs) return false;
      const side = SIDES.includes(msg.side) ? msg.side : 'human';
      p.msgs.push({ mine: false, at: now, id: msg.id, duel: { id: msg.duel, seed: msg.seed, theirs: theirs.score, them: { side, role: roleOf(side, msg.role) } } });
      if (S.chat !== p.device) p.unread = (p.unread || 0) + 1;
      notify(p.name, 'Challenged you to a duel', p.device);
      play('request');
      buzz();
      break;
    }
    case 'duelback': {
      const line = p?.msgs.find((x) => x.mine && x.duel?.id === msg.duel && !x.duel.result);
      const theirs = line && replay(line.duel.seed, msg.run);
      if (!theirs) return false;
      const side = SIDES.includes(msg.side) ? msg.side : 'human';
      Object.assign(line.duel, { theirs: theirs.score, them: { side, role: roleOf(side, msg.role) } });
      await settleDuel(p, line);
      notify(p.name, line.duel.text, p.device);
      buzz();
      break;
    }
    case 'leave': // they took their request back
      if (!p || p.state === 'connected') return false;
      delete S.peers[m.from];
      return true;
    default:
      return false;
  }
  if (['hi', 'accept'].includes(msg.t) && isHat(msg.hat)) p.hat = msg.hat;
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

// earn records something small that happened (the big one, connecting, is in
// finishConnect) and tells the person if it finished their dare.
async function earn(ev) {
  await refreshWeek();
  const rec = record(S.career, ev);
  S.career = rec.career;
  if (rec.dareDone) toast(`Daily dare done. +${XP.dare} XP`);
  else if (rec.unlocked.length) toast(`Badge: ${rec.unlocked[0].name}`);
  changed();
}

// connectTo sends a connect request. It carries my side and role as they are
// now, so both phones work out the same Outbreak result when it's accepted.
async function connectTo(person) {
  askToNotify();
  await refreshWeek();
  const p = newPeer(person.device, person.name, person.sign_key, person.box_key, 'asked');
  p.myConnect = S.game.side;
  p.myRole = S.game.role || null;
  S.peers[p.device] = p;
  changed();
  try {
    await sendReliably(p, { t: 'hi', name: S.me.name, side: p.myConnect, role: p.myRole, hat: S.me.hat });
    if (!(S.game.said ||= []).includes(p.device)) { // asking the same person again earns nothing
      S.game.said.push(p.device);
      await earn({ type: 'hi' });
    }
  } catch (e) {
    delete S.peers[p.device];
    toast(problem(e));
  }
  changed();
}

async function accept(p) {
  askToNotify();
  await refreshWeek();
  p.myConnect = S.game.side;
  p.myRole = S.game.role || null;
  openChat(p);
  const sent = sendReliably(p, { t: 'accept', name: S.me.name, side: p.myConnect, role: p.myRole, hat: S.me.hat });
  await finishConnect(p);
  try { await sent; } catch (e) { toast(problem(e)); }
  changed();
}

function decline(p) {
  const no = S.declined[p.device];
  S.declined[p.device] = { n: no && Date.now() - no.at < DAY_MS ? no.n + 1 : 1, at: Date.now() };
  delete S.peers[p.device];
  if (S.chat === p.device) S.chat = null;
  changed();
  sendQuietly(p, { t: 'decline' });
}

async function say(p, text) {
  text = text.trim().slice(0, MAX_TEXT);
  if (!text) return true;
  const msg = { t: 'msg', text };
  const mine = { mine: true, text, at: Date.now() };
  p.msgs.push(mine);
  p.at = Date.now();
  try {
    const sending = sendReliably(p, msg);
    mine.id = msg.id;
    changed();
    await sending;
  } catch (e) {
    mine.failed = true;
    toast(problem(e));
  }
  changed();
  return true;
}

// ---- voice messages ----

function micError(e) {
  return e?.name === 'NotAllowedError' ? 'Allow the microphone to send voice messages.'
    : e?.name === 'NotFoundError' ? 'No microphone found.' : 'Voice messages aren’t available here.';
}

async function startRecording(p) {
  if (S.rec || !talking(p)) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') { toast('Voice messages aren’t available here.'); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { toast(micError(e)); return; }
  const mimeType = pickMime((m) => MediaRecorder.isTypeSupported(m));
  let recorder;
  try { recorder = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: VOICE_BITS_PER_SECOND }); } catch { stream.getTracks().forEach((t) => t.stop()); toast('Voice messages aren’t available here.'); return; }
  const rec = { device: p.device, recorder, stream, chunks: [], bytes: 0, start: Date.now(), cancelled: false, mime: normalMime(recorder.mimeType || mimeType) };
  recorder.ondataavailable = (e) => {
    if (!e.data?.size) return;
    rec.chunks.push(e.data);
    rec.bytes += e.data.size;
    if (rec.bytes >= VOICE_MAX_BYTES) stopRecording(true); // the size limit, before the time limit
  };
  recorder.onstop = () => finishRecording(rec);
  S.rec = rec;
  recorder.start(500);
  rec.timer = setInterval(() => {
    const t = (Date.now() - rec.start) / 1000;
    const el = document.getElementById('rec-time');
    if (el) el.textContent = formatDuration(t);
    if (t >= VOICE_MAX_SECONDS) stopRecording(true);
  }, 250);
  render();
}

function stopRecording(send) {
  const rec = S.rec;
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  rec.cancelled = !send;
  clearInterval(rec.timer);
  if (rec.recorder.state !== 'inactive') rec.recorder.stop(); else finishRecording(rec);
}

async function finishRecording(rec) {
  rec.stream.getTracks().forEach((t) => t.stop());
  if (S.rec === rec) S.rec = null;
  const dur = Math.min((Date.now() - rec.start) / 1000, VOICE_MAX_SECONDS);
  render();
  const p = S.peers[rec.device];
  if (rec.cancelled || !p || !talking(p)) return;
  if (dur < 0.6 || !rec.chunks.length) { toast('Hold on a bit longer to record.'); return; }
  const bytes = new Uint8Array(await new Blob(rec.chunks).arrayBuffer());
  if (bytes.length > VOICE_MAX_BYTES * 1.5) { toast('That one’s too long. Keep it under 30 seconds.'); return; }
  if (!rec.mime) { toast('This browser records in a format other phones can’t play.'); return; }
  await sendVoice(p, { mime: rec.mime, audio: b64.encode(bytes), dur: Math.round(dur * 10) / 10 });
}

async function sendVoice(p, clip) {
  const id = newId();
  await store(`a:${id}`, { mime: clip.mime, audio: clip.audio }); // my own copy, to play back
  const mine = { mine: true, voice: { dur: clip.dur, mime: clip.mime }, at: Date.now(), id };
  p.msgs.push(mine);
  p.at = Date.now();
  try {
    const sending = sendReliably(p, { t: 'voice', id, dur: clip.dur, mime: clip.mime, audio: clip.audio });
    changed();
    await sending;
  } catch (e) {
    mine.failed = true;
    toast(problem(e));
  }
  changed();
}

const forgetAudio = (p) => Promise.all(p.msgs.filter((m) => m.voice && m.id).map((m) => idb('readwrite', (st) => st.delete(`a:${m.id}`)).catch(() => {})));

let player = null;
async function playVoice(m) {
  if (!player) {
    player = new Audio();
    player.addEventListener('ended', () => { S.playing = ''; render(); });
    player.addEventListener('timeupdate', () => {
      const bar = document.querySelector('.vbar i');
      if (bar && player.duration) bar.style.width = `${Math.min(100, (player.currentTime / player.duration) * 100)}%`;
    });
  }
  if (S.playing === m.id) { player.pause(); S.playing = ''; render(); return; }
  const clip = await load(`a:${m.id}`);
  if (!clip) { toast('That clip is no longer on this phone.'); return; }
  const bin = b64.decode(clip.audio);
  if (player.src.startsWith('blob:')) URL.revokeObjectURL(player.src);
  player.src = URL.createObjectURL(new Blob([bin], { type: clip.mime }));
  S.playing = m.id;
  render();
  try { await player.play(); } catch { S.playing = ''; toast('Couldn’t play that clip.'); render(); }
}

// ---- profile photo ----

// A photo is cut to a small square JPEG on this phone, which also drops the
// place and time it was taken. It is sent only to people you've connected
// with, sealed like a message. Strangers on the radar see only an initial.
async function makePhoto(file) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const side = Math.min(bmp.width, bmp.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PHOTO_PIXELS;
  canvas.getContext('2d').drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, PHOTO_PIXELS, PHOTO_PIXELS);
  bmp.close?.();
  for (let q = 0.82; q >= 0.3; q -= 0.12) {
    const url = canvas.toDataURL('image/jpeg', q);
    if (isPhoto(url)) return url;
  }
  throw new Error('too big');
}

async function setPhoto(file) {
  if (!file) return;
  try {
    S.me.photo = await makePhoto(file);
  } catch {
    toast('Couldn’t use that photo.');
    return;
  }
  await store('me', S.me);
  shareMyPhoto();
  toast('Photo saved');
  changed();
}

async function removePhoto() {
  delete S.me.photo;
  await store('me', S.me);
  shareMyPhoto();
  changed();
}

// shareMyPhoto sends the photo (or its removal) to connected people: one of
// them if given, or all.
function shareMyPhoto(only) {
  const img = S.me.photo || '';
  if (only && !img) return; // a new connection has nothing to hear about no photo
  const to = only ? [only] : Object.values(S.peers).filter((p) => p.state === 'connected');
  for (const p of to) sendReliably(p, { t: 'photo', img }).catch(() => {});
}

// refreshWeek makes sure this is this week's game. When a week ends, the
// person is paid for surviving it, and the daily dare is picked for today.
async function refreshWeek() {
  const g = await thisWeek(S.game, S.me.device);
  S.career ||= freshCareer();
  if (g !== S.game) {
    if (S.game) S.career = record(S.career, { type: 'week', side: S.game.side, played: S.game.log.length > 0 }).career;
    S.game = g;
  }
  S.career = await todaysDare(S.career, S.game.side, S.me.device);
  return g;
}

const roleOf = (side, role) => (side === 'human' && ROLES.includes(role) ? role : null);

// finishConnect runs on both phones once a request is accepted: the two are
// connected, and the Outbreak rules are applied to both sides as they were when
// each of us sent our request or accept.
async function finishConnect(p) {
  if (p.state === 'connected') return;
  p.state = 'connected';
  p.met = Date.now();
  await refreshWeek();
  // The same person counts once a week, or two friends could connect and
  // remove each other all day for XP.
  const again = (S.game.met || []).includes(p.device);
  const r = again
    ? { game: S.game, kind: 'again', text: 'You two already met this week, so Outbreak doesn’t change.' }
    : meet(S.game, { side: p.myConnect, role: p.myRole || null }, { device: p.device, name: p.name, side: p.theirConnect, role: p.theirRole || null });
  S.game = { ...r.game, met: [...new Set([...(S.game.met || []), p.device])] };
  const rec = again ? { career: S.career, gains: [], unlocked: [] } : record(S.career, { type: 'meet', kind: r.kind, exposed: r.exposed, spent: r.spent, myRole: r.myRole });
  S.career = rec.career;
  p.msgs.push(sys(`You’re connected. ${r.text}`));
  if (!S.chat) { S.chat = p.device; S.you = false; }
  shareMyPhoto(p);
  showMoment(p, r, rec, `Connected with ${p.name}`);
  notify(`Connected with ${p.name}`, r.text, p.device);
  buzz();
}

// ---- the big moment after connecting or duelling ----

function showMoment(p, r, rec, kicker, scores = null) {
  S.moment = {
    kicker, scores, device: p.device, hat: p.hat, was: p.myConnect,
    kind: r.kind, text: r.text, name: p.name, side: S.game.side, allies: S.game.allies.length,
    exposed: r.exposed, spent: r.spent, myRole: r.myRole,
    gains: rec.gains, unlocked: rec.unlocked.map((b) => b.name), rankUp: rec.rankUp, dareDone: rec.dareDone,
  };
  S.card = '';
  play(['bitten', 'lost'].includes(r.kind) ? 'bad' : 'good');
}

// ---- the Arena ----

function playRound(seed, done) {
  if (S.round) return;
  S.card = '';
  S.result = null;
  const close = () => { S.round?.el.remove(); S.round = null; };
  S.round = startRound({
    seed, me: { device: S.me.device, hat: S.me.hat },
    onQuit: () => { close(); render(); },
    onEnd: async (r) => { close(); await done(r); changed(); },
  });
  root.append(S.round.el);
}
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

function practice() {
  playRound(newSeed(), async (r) => {
    await refreshWeek();
    const best = S.career.arena?.best || 0;
    const rec = record(S.career, { type: 'round', score: r.score, saved: r.saved });
    S.career = rec.career;
    S.result = { ...r, isBest: r.score > best, xp: rec.gains.reduce((n, g) => n + g.xp, 0), dareDone: rec.dareDone, rankUp: rec.rankUp, unlocked: rec.unlocked.map((b) => b.name) };
  });
}

// A duel: I play a round and send it with its seed; they play the same one. The
// taps are sent, not the score, and each phone replays them.
const openDuel = (p) => { const open = p.msgs.filter((m) => m.duel && !m.duel.result && !m.failed); return open.find((m) => !m.mine) || open[0]; }; // theirs first: that one is waiting for me

function challenge(p) {
  if (!talking(p)) return;
  const open = openDuel(p);
  if (open && !open.mine) { answerDuel(p, open); return; }
  if (open) { toast(`${p.name} hasn’t played your last duel yet.`); return; }
  playRound(newSeed(), async (r) => {
    await refreshWeek();
    if (S.peers[p.device] !== p) return;
    const id = newId();
    const line = { mine: true, at: Date.now(), duel: { id, seed: r.seed, mine: r.score, me: { side: S.game.side, role: S.game.role || null } } };
    const msg = { t: 'duel', duel: id, seed: r.seed, run: r.run, ...line.duel.me };
    await postLine(p, line, msg);
    openChat(p);
  });
}

function answerDuel(p, line) {
  playRound(line.duel.seed, async (r) => {
    await refreshWeek();
    if (S.peers[p.device] !== p || line.duel.result) return;
    Object.assign(line.duel, { mine: r.score, me: { side: S.game.side, role: S.game.role || null } });
    openChat(p);
    await settleDuel(p, line);
    await sendReliably(p, { t: 'duelback', duel: line.duel.id, run: r.run, ...line.duel.me }).catch((e) => toast(problem(e)));
  });
}

async function postLine(p, line, msg) {
  p.msgs.push(line);
  p.at = Date.now();
  try {
    const sending = sendReliably(p, msg);
    line.id = msg.id;
    await sending;
  } catch (e) {
    line.failed = true;
    toast(problem(e));
  }
}

async function settleDuel(p, line) {
  await refreshWeek();
  const d = line.duel;
  const won = d.mine === d.theirs ? null : d.mine > d.theirs;
  const r = duel(S.game, d.me, { device: p.device, name: p.name, ...d.them }, won);
  S.game = r.game;
  const rec = record(S.career, { type: 'duel', won, kind: r.kind, exposed: r.exposed, spent: r.spent, myRole: r.myRole });
  S.career = rec.career;
  d.result = won === null ? 'draw' : won ? 'won' : 'lost';
  d.text = r.text;
  showMoment(p, r, rec, `Duel with ${p.name}`, [d.mine, d.theirs]);
}

function wearHat(id) {
  S.me.hat = id;
  store('me', S.me).catch(() => {});
  for (const p of Object.values(S.peers)) if (p.state === 'connected') sendReliably(p, { t: 'look', hat: id }).catch(() => {});
  render();
}

function leave(p) {
  forgetAudio(p);
  if (S.peers[p.device] && p.state !== 'connected') sendQuietly(p, { t: 'leave' });
  delete S.peers[p.device];
  if (S.chat === p.device) S.chat = null;
  changed();
}

// In-app confirmation. The browser's own confirm() is silently blocked in
// some in-app browsers, which made buttons look dead.
function ask(title, body, label, onYes) {
  S.ask = { title, body, label, onYes };
  render();
}

function report(p) {
  // We can't see who anyone is, so an email about someone needs their phone ID,
  // and it's gone from this phone once they're blocked.
  const about = `mailto:${CONTACT}?subject=${encodeURIComponent('Tap safety report')}&body=${encodeURIComponent(`About: ${p.name}\nTheir phone ID: ${p.device}\n\nWhat happened, when, and roughly where:\n\n(Attach screenshots if you have them.)\n`)}`;
  ask(`Report ${p.name}?`, [
    'They’ll be blocked on this phone and your chat with them deleted. If a few people report them, they’re off the radar for a day.',
    h('span', { class: 'sheet-more' }, 'Something serious? Take screenshots, then ', h('a', { href: about }, 'email us'), ' first. In danger, call 911 or your local emergency number.'),
  ], 'Report and block', () => doReport(p));
}

function doReport(p) {
  if (!S.reports.includes(p.device)) S.reports.push(p.device);
  if (!S.blocks.includes(p.device)) S.blocks.push(p.device);
  S.radar.people = S.radar.people.filter((x) => x.device !== p.device);
  S.card = '';
  leave(p);
  toast(`Reported and blocked ${p.name}.`);
  sendReports();
}

// Reports wait on this phone until the server has them, so one made with no
// signal still counts.
let reporting = false;
async function sendReports() {
  if (reporting) return;
  reporting = true;
  try {
    for (const about of [...S.reports]) {
      try {
        await api('POST', '/v1/report', { about });
      } catch (e) {
        if (!['bad_report', 'blocked'].includes(e.code)) break; // no signal or a busy server: next time
      }
      S.reports = S.reports.filter((d) => d !== about);
      save();
    }
  } finally {
    reporting = false;
  }
}

function problem(e) {
  return {
    rate_limited: 'Slow down a little.',
    hidden: 'Several people reported this phone, so it’s off the radar for a day.',
    blocked: 'This phone has been removed from Tap.',
    bad_payload: 'That message is too long.',
  }[e.code] || 'Couldn’t reach them. Check your connection.';
}

// ---- notifications, only while the page is in the background ----

function askToNotify() {
  if (!('Notification' in window) || Notification.permission !== 'default' || localStorage.getItem('tap.asked')) return;
  localStorage.setItem('tap.asked', '1');
  Notification.requestPermission().catch(() => {});
}

function notify(title, body, tag) {
  if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const n = new Notification(title, { body, tag, icon: 'icon-192.png' });
    n.onclick = () => { window.focus(); if (S.peers[tag]) openChat(S.peers[tag]); n.close(); };
  } catch { /* some browsers only notify from a service worker */ }
}

// ---- little things ----

// Invisible characters go too: they can make a name blank, or read backwards to
// pass for somebody else's.
function cleanName(s) {
  return String(s || '').replace(/[\u0000-\u001f\u007f-\u009f\u200b\u200c\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').trim().slice(0, MAX_NAME) || 'Someone';
}

function when(at) {
  const ago = Date.now() - at;
  if (ago < 60000) return 'now';
  if (ago < 3600000) return `${Math.floor(ago / 60000)}m`;
  const d = new Date(at);
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (ago < 6 * 86400000) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

let toastTimer = null;
function toast(text) {
  S.toast = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { S.toast = ''; render(); }, 3200);
  render();
}

function buzz() {
  shake(60);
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
  radar: 'M12 12m-1.2 0a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0M7.8 16.2a6 6 0 0 1 0-8.4M16.2 7.8a6 6 0 0 1 0 8.4M4.9 19.1a10 10 0 0 1 0-14.2M19.1 4.9a10 10 0 0 1 0 14.2',
  chats: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z',
  play: 'M12 2.5c3 2.2 6 2.8 8 2.8v6.2c0 5-3.6 8.6-8 10-4.4-1.4-8-5-8-10V5.3c2 0 5-.6 8-2.8z',
  back: 'M15 5l-7 7 7 7',
  send: 'M12 19V5M5 12l7-7 7 7',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  vplay: 'M8 5l11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  arena: 'M12 3v4M12 17v4M3 12h4M17 12h4M12 5.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 1 0 0-13M12 11.2a.8.8 0 1 0 0 1.6a.8.8 0 1 0 0-1.6',
  duel: 'M5 4l10.5 10.5M4 5V4h1M19 4L8.500 14.500M20 5V4h-1M14 17l3-3M10 17l-3-3M16 16l3.500 3.500M8 16l-3.500 3.500',
  close: 'M6 6l12 12M18 6L6 18',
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

// A person is a scout made from their phone's random ID (see critter.js), or
// their photo once you're connected. The ring is the side they were on when
// you met.
const avatar = (p, side = '', cls = '', size = 46) => h('div', { class: `avatar ${cls}${p.photo ? ' has-photo' : ''}`, 'data-side': side || null, 'aria-hidden': 'true' },
  p.photo ? h('img', { src: p.photo, alt: '' }) : portrait(p.device, size, { hat: p.hat }));
const sideName = (side) => ({ human: 'Human', zombie: 'Zombie', immune: 'Immune' }[side] || 'Human');

// ---- screens ----

const root = document.getElementById('app');
const world = createWorld();
const COLORS = { human: '#ff8a5c', zombie: '#b5f23d', immune: '#4cc9f0' };
const shownMsgs = {}; // device -> how many messages were already on screen, so only new ones animate
let lastView = '';

// Typing Japanese, Chinese or Korean builds each word up in the field. Redrawing
// it halfway would throw the word away, so the redraw waits.
let composing = false;
root.addEventListener('compositionstart', () => { composing = true; });
root.addEventListener('compositionend', () => { composing = false; setTimeout(render, 0); });

function render() {
  if (S.round || composing) return; // drawn when that's over
  // Keep what you're typing, and where, across redraws.
  const active = document.activeElement;
  const keep = active?.id && root.contains(active) ? { id: active.id, value: active.value, start: active.selectionStart } : null;
  const log = root.querySelector('.bubbles');
  const stick = !log || log.scrollHeight - log.scrollTop - log.clientHeight < 40;

  root.dataset.side = S.game?.side || 'human';
  const chat = S.me && S.chat && S.peers[S.chat];
  const view = !S.me ? 'start' : chat ? `chat:${S.chat}` : S.you ? 'you' : `tab:${S.tab}`;
  const entering = view !== lastView && (view.startsWith('chat') || view === 'you');
  const scrolled = view === lastView ? root.querySelector('main.screen')?.scrollTop || 0 : 0; // stay where they'd scrolled to
  lastView = view;

  let screen;
  if (S.elsewhere) screen = elsewhereScreen();
  else if (!S.me) screen = onboarding();
  else if (!agreed()) screen = agreeScreen();
  else if (chat) screen = chatScreen(chat);
  else if (S.you) screen = youScreen();
  else screen = tabbed();
  root.replaceChildren(...screen.filter(Boolean));
  root.classList.toggle('enter', entering);
  if (scrolled) { const main = root.querySelector('main.screen'); if (main) main.scrollTop = scrolled; }
  if (S.card && !S.ask) { const sheet = playerCard(); if (sheet) root.append(sheet); }
  if (S.result) root.append(resultCard());
  if (S.moment) root.append(momentCard());
  if (S.ask) root.append(askSheet());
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
  if (bubbles && (stick || entering)) bubbles.scrollTop = bubbles.scrollHeight;
}

let draft = { name: '', adult: false };
const CONTACT = 'rohith.illuri@gmail.com';
// The version of the Terms and Community rules people agree to. Change it
// (and the date on the pages) when they change in a way that matters: everyone
// is shown the new ones, and agrees, before Tap goes on.
const TERMS = '2026-12-26.2';
const agreed = () => S.me?.terms === TERMS;
const page = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

// A few scouts to say hello. They're nobody: made from fixed words.
const parade = () => h('div', { class: 'parade', 'aria-hidden': 'true' }, ['maple', 'orbit', 'pickle', 'fjord', 'comet'].map((w, i) => h('span', { style: `animation-delay:-${i * 0.37}s` }, portrait(w, 62, { full: true, hat: HATS[(i * 2) % 5].id }))));

function onboarding() {
  const go = h('button', { class: 'go', type: 'submit', disabled: !(draft.name.trim() && draft.adult) }, 'Start');
  const update = () => { go.disabled = !(draft.name.trim() && draft.adult); };
  const form = h('form', {
    class: 'start', onsubmit: async (e) => {
      e.preventDefault();
      if (go.disabled) return;
      go.disabled = true;
      go.textContent = 'Starting…';
      const id = await newIdentity();
      const me = { ...id, name: cleanName(draft.name), terms: TERMS };
      try {
        await store('me', me);
      } catch { // private browsing in some browsers, or a full phone
        go.disabled = false;
        go.textContent = 'Start';
        toast('This browser won’t let Tap save anything. Try outside private mode.');
        return;
      }
      keepForGood();
      S.me = me;
      S.game = await thisWeek(null, S.me.device);
      S.career = await todaysDare(freshCareer(), S.game.side, S.me.device);
      save();
      inboxLoop();
      render();
    },
  },
  parade(),
  h('h1', { class: 'wordmark' }, 'Tap'),
  h('p', { class: 'lede' }, 'See who’s around you right now.', h('br'), 'Send a connect request. If they accept, you chat.'),
  h('input', { class: 'text', id: 'name', value: draft.name, placeholder: 'Your first name', maxlength: MAX_NAME, autocomplete: 'given-name', 'aria-label': 'Your first name', oninput: (e) => { draft.name = e.target.value; update(); } }),
  h('label', { class: 'check' }, h('input', { type: 'checkbox', id: 'adult', checked: draft.adult, onchange: (e) => { draft.adult = e.target.checked; update(); } }), h('span', {}, 'I’m 18 or older and agree to the ', page('terms.html', 'Terms'), ' and ', page('rules.html', 'Community rules'))),
  go,
  h('p', { class: 'fine' }, 'No account. No phone number.', h('br'), 'Your chats stay on this phone. We keep nothing.', h('br'), page('privacy.html', 'Privacy policy'), ' · ', page('safety.html', 'Safety')));
  return [h('div', { class: 'screen' }, form)];
}

// Everything lives in this browser, and some browsers clear a site's storage
// when space runs low or it hasn't been opened for a while. Ask them not to.
function keepForGood() { navigator.storage?.persist?.().catch(() => {}); }

// For people who joined before these Terms or this Privacy policy.
function agreeScreen() {
  const go = h('button', {
    class: 'go', onclick: async () => {
      go.disabled = true;
      S.me.terms = TERMS;
      await store('me', S.me);
      keepForGood();
      await start();
    },
  }, 'Agree and continue');
  return [h('div', { class: 'screen' }, h('div', { class: 'start' },
    parade(),
    h('h2', { class: 'title' }, 'Before you go on'),
    S.me.terms
      ? h('p', { class: 'lede' }, 'Our ', page('privacy.html', 'Privacy policy'), ' changed. To stop floods of fake phones, our server now keeps a scrambled fingerprint of your network, never your IP address, for a day at most. The ', page('terms.html', 'Terms'), ' now say which state’s law applies: Missouri.')
      : h('p', { class: 'lede' }, 'Tap now has ', page('terms.html', 'Terms'), ' and ', page('rules.html', 'Community rules'), '. Please read them. To keep using Tap you need to be 18 or older and agree to them.'),
    go,
    h('p', { class: 'fine' }, page('terms.html', 'Terms'), ' · ', page('rules.html', 'Community rules'), ' · ', page('privacy.html', 'Privacy policy'), ' · ', page('safety.html', 'Safety')),
    h('button', { class: 'link', onclick: deleteEverything }, 'No thanks, delete everything')))];
}

function hud() {
  const c = S.career || freshCareer(), rank = rankOf(c.xp), streak = streakNow(c);
  return h('header', { class: 'status' },
    h('button', { class: 'me', 'aria-label': 'You', onclick: () => { S.you = true; render(); } }, avatar(S.me, S.game?.side, '', 44)),
    h('button', { class: 'xp', 'aria-label': `${rank.name}, ${c.xp} XP. Open Outbreak.`, onclick: () => { S.tab = 'play'; render(); } },
      h('span', { class: 'xp-name' }, rank.name), h('span', { class: 'xp-num' }, rank.next ? `${c.xp} / ${c.xp + rank.toNext}` : c.xp),
      h('span', { class: 'bar' }, h('i', { style: `width:${rank.pct}%` }))),
    streak ? h('span', { class: 'flame', title: 'Days in a row you finished the daily dare', 'aria-label': `${streak} day streak` }, streak) : null,
    h('button', { class: 'side-chip', onclick: () => { S.tab = 'play'; render(); }, 'aria-label': `You're ${sideName(S.game?.side)}. Open Outbreak.` },
      h('span', { class: 'dot' }), sideName(S.game?.side)));
}

function tabbed() {
  const screens = { radar: radarScreen, arena: arenaScreen, chats: chatsScreen, play: playScreen };
  const tabs = [['radar', 'Radar'], ['arena', 'Arena'], ['chats', 'Chats'], ['play', 'Outbreak']];
  const peers = Object.values(S.peers);
  const alert = { chats: peers.some((p) => p.unread || p.state === 'incoming'), arena: peers.some((p) => talking(p) && openDuel(p) && !openDuel(p).mine) };
  return [
    hud(),
    h('main', { class: `screen at-${S.tab}` }, screens[S.tab]()),
    h('nav', { class: 'tabs', role: 'tablist' },
      tabs.map(([key, label]) => h('button', {
        role: 'tab', 'aria-selected': String(S.tab === key), onclick: () => { S.tab = key; S.card = ''; render(); },
      }, h('span', { class: alert[key] ? 'badge' : '' }, icon(key)), label))),
  ];
}

// Tapping someone's request opens it, where they can also be reported.
function requestRow(p) {
  return h('div', { class: 'row incoming' }, avatar(p),
    h('button', { class: 'body row-open', 'aria-label': `See ${p.name}’s request`, onclick: () => openChat(p) },
      h('span', { class: 'name' }, p.name), h('span', { class: 'meta' }, 'Tap to see more')),
    h('span', { class: 'row-buttons' },
      h('button', { class: 'icon-btn', 'aria-label': `Decline ${p.name}`, onclick: () => decline(p) }, '✕'),
      h('button', { class: 'pill hot', onclick: () => accept(p) }, 'Accept')));
}

function personRow(person, meta, cls, ...actions) {
  return h('div', { class: `row ${cls || ''}` }, avatar(S.peers[person.device]?.state === 'connected' ? S.peers[person.device] : person),
    h('div', { class: 'body' }, h('div', { class: 'name' }, person.name), h('div', { class: 'meta' }, meta)),
    h('span', { class: 'row-buttons' }, ...actions));
}

function actionFor(person) {
  const p = S.peers[person.device];
  if (p?.state === 'incoming') return { label: 'Accept', go: () => accept(p), hot: true };
  if (p?.state === 'asked') return { label: 'Waiting…', wait: true };
  if (talking(p)) return { label: 'Open', go: () => openChat(p) };
  return { label: 'Connect', go: () => connectTo(person) };
}

// scene is the clearing with everyone in it. The picture is one canvas kept
// across redraws, so nobody jumps; each person also has a real button on top of
// them, so they can be tapped, tabbed to and read out.
function scene(people, cls) {
  const spots = world.update({
    cell: S.radar.gh.slice(0, 6), color: COLORS[S.game?.side || 'human'],
    me: { device: S.me.device, side: S.game?.side, hat: S.me.hat },
    people: people.map((person) => {
      const p = S.peers[person.device];
      return { device: person.device, name: person.name, near: person.near, mood: p?.state || 'near', hat: p?.hat };
    }),
  });
  const size = scoutSize(people.length);
  return h('div', { class: `world ${cls}` }, world.el, people.map((person) => {
    const a = actionFor(person), at = place(spots.get(person.device));
    return h('button', {
      class: `blip${a.hot ? ' hot' : ''}`, 'aria-label': `${person.name}: ${a.label}`,
      style: `left:${at.left * 100}%;top:${at.top * 100}%;width:${Math.max(44, size)}px;height:${size + 14}px`,
      onclick: () => { S.card = person.device; render(); },
    });
  }));
}

// playerCard opens when you tap someone on the radar: who they are, and
// everything you can do about them, reporting included.
function playerCard() {
  const person = onRadar(S.card), p = S.peers[S.card];
  if (!person && !p) { S.card = ''; return null; } // they've gone
  const who = p?.state === 'connected' ? p : { device: S.card, name: p?.name || person.name, hat: p?.hat };
  const close = () => { S.card = ''; render(); };
  const then = (go) => () => { S.card = ''; go(); };
  const where = person ? (person.near === 'here' ? 'Right here' : 'Nearby') : 'Out of range';
  const actions = !p ? [h('button', { class: 'go', onclick: then(() => connectTo(person)) }, 'Connect'), h('p', { class: 'fine' }, 'They’ll see your first name and can say yes or no.')]
    : p.state === 'incoming' ? [h('button', { class: 'go', onclick: then(() => accept(p)) }, 'Accept'), h('button', { class: 'go ghost', onclick: then(() => decline(p)) }, 'Decline')]
      : p.state === 'asked' ? [h('p', { class: 'sub' }, 'Waiting for them to accept.'), h('button', { class: 'go ghost', onclick: then(() => leave(p)) }, 'Take it back')]
        : [h('button', { class: 'go', onclick: then(() => openChat(p)) }, 'Open chat'), h('button', { class: 'go ghost', onclick: then(() => challenge(p)) }, 'Duel')];
  return h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'sheet player', role: 'dialog', 'aria-label': who.name },
      h('div', { class: 'player-top' }, avatar(who, p?.state === 'connected' ? p.theirConnect : '', 'big', 112),
        h('div', {}, h('p', { class: 'player-name' }, who.name), h('p', { class: 'sub' }, where)),
        h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close'))),
      actions,
      h('button', { class: 'link danger', onclick: () => report(p || { ...newPeer(person.device, person.name, person.sign_key, person.box_key, 'near') }) }, 'Report and block')));
}

function radarScreen() {
  const r = S.radar;
  if (S.hidden) {
    return [scene([], 'off'), h('div', { class: 'hero-block' },
      h('h2', { class: 'title' }, 'Off the radar'),
      h('p', { class: 'sub' }, S.hidden === 'blocked'
        ? ['This phone was removed from Tap for breaking the ', page('rules.html', 'Community rules'), '. If you think that’s a mistake, email ', h('a', { href: `mailto:${CONTACT}?subject=Tap&body=${encodeURIComponent(`My phone ID: ${S.me.device}`)}` }, CONTACT), '.']
        : 'Several people reported this phone, so it’s hidden, and can’t send messages, for a day.'),
      S.hidden === 'hidden' ? h('button', { class: 'pill', onclick: () => { S.hidden = ''; startRadar(); } }, 'Try again') : null)];
  }
  if (!r.on) {
    const why = {
      denied: 'Location is blocked for this site. Allow it in your browser’s settings, then try again.',
      nolocation: 'Couldn’t find where you are. Try again outside or near a window.',
      unsupported: 'This browser can’t share location.',
    }[r.status];
    return [scene([], 'off'), h('div', { class: 'hero-block' },
      h('h2', { class: 'title' }, 'Who’s here?'),
      h('p', { class: 'sub' }, 'See people within about 100 m who have Tap open. They see your first name. Nothing else.'),
      why ? h('p', { class: 'sub warn' }, why) : null,
      h('button', { class: 'go', onclick: startRadar }, 'Turn on radar'),
      h('p', { class: 'fine' }, 'Your exact location never leaves this phone.')),
    incomingSection()];
  }

  const count = r.people.length;
  const headline = r.status === 'locating' ? 'Finding you…'
    : r.status === 'trouble' ? 'Reconnecting…'
      : r.status === 'slow' ? 'Taking a short break'
      : r.status === 'full' ? 'This network is full'
      : count ? `${count} ${count === 1 ? 'person' : 'people'} nearby` : 'Nobody nearby yet';
  const listed = r.people.filter((person) => S.peers[person.device]?.state !== 'incoming');
  return [
    scene(r.people, 'live'),
    h('p', { class: 'radar-count' }, headline),
    h('p', { class: 'radar-hint' }, r.status === 'slow' ? 'The radar was turned on, or jumped to a new place, too many times. Leave it open: it carries on by itself in a few minutes.'
      : r.status === 'full' ? 'Too many phones on this Wi-Fi have the radar open. Switch to mobile data to join in.'
      : count ? 'Tap someone to meet them.' : r.status !== 'on' ? ''
      : r.around ? `${r.around}${r.around >= 10 ? '+' : ''} ${r.around === 1 ? 'person has' : 'people have'} Tap open within 2 km. Leave this open: people appear as they come near.`
        : 'You’re the first one around here. Tap works when people near you have it open.'),
    !count && r.status === 'on' ? h('div', { class: 'center two' }, h('button', { class: 'pill hot', onclick: invite }, 'Invite people nearby'), h('button', { class: 'pill', onclick: () => { S.tab = 'arena'; render(); } }, 'Play while you wait')) : null,
    safetyTip(),
    r.more ? h('p', { class: 'radar-more' }, `+${r.more} more nearby. Showing the closest ${count}.`) : null,
    incomingSection(),
    listed.length ? h('div', { class: 'list' }, listed.map((person) => {
      const a = actionFor(person);
      const p = S.peers[person.device];
      const meta = p?.state === 'connected' ? 'In your People' : person.near === 'here' ? 'Right here' : 'Nearby';
      return personRow(person, meta, '', h('button', { class: `pill${a.wait ? ' waiting' : ''}`, disabled: !a.go, onclick: a.go || null }, a.label));
    })) : null,
    h('div', { class: 'center' }, h('button', { class: 'link', onclick: () => stopRadar() }, 'Turn off radar')),
  ];
}

// invite shares a link to Tap. Tap only works with people around you, so the
// best moment is in person: everyone opens it at once.
async function invite() {
  const url = location.origin + '/';
  const text = 'I’m on Tap. Open it and we’ll find each other nearby.';
  try {
    if (navigator.share) { await navigator.share({ title: 'Tap', text, url }); return; }
    await navigator.clipboard.writeText(`${text} ${url}`);
    toast('Link copied. Send it to someone nearby.');
  } catch (e) {
    if (e?.name !== 'AbortError') toast(url);
  }
}

// A one-time note on meeting people from the radar in person.
function safetyTip() {
  if (localStorage.getItem('tap.safety') === 'seen') return null;
  const done = () => { localStorage.setItem('tap.safety', 'seen'); render(); };
  return h('div', { class: 'tip', role: 'note' },
    h('p', { class: 'tip-title' }, 'Meeting someone from Tap?'),
    h('ul', {},
      h('li', {}, 'Meet where other people are, and tell a friend.'),
      h('li', {}, 'You don’t owe anyone a reply. Decline or remove anytime.'),
      h('li', {}, 'Report and block anyone who makes you uneasy.')),
    h('div', { class: 'tip-foot' }, page('safety.html', 'More safety tips'), h('button', { class: 'link', onclick: done }, 'Got it')));
}

function incomingSection() {
  const incoming = Object.values(S.peers).filter((p) => p.state === 'incoming');
  if (!incoming.length) return null;
  return h('div', { class: 'list' },
    h('div', { class: 'section' }, 'Wants to connect'),
    incoming.map(requestRow));
}

function openChat(p) {
  S.menu = false;
  S.chat = p.device;
  S.you = false;
  p.unread = 0;
  changed();
}

function lastLine(p) {
  const m = p.msgs[p.msgs.length - 1];
  if (!m) return p.state === 'asked' ? 'Waiting for them to accept' : '';
  if (m.duel) return m.duel.result ? m.duel.text : m.mine ? 'You sent a duel' : 'Challenged you to a duel';
  return m.sys ? m.text : (m.mine ? 'You: ' : '') + (m.voice ? 'Voice message' : m.text);
}

function chatsScreen() {
  const all = Object.values(S.peers).sort((a, b) => b.at - a.at);
  const now = all.filter((p) => p.state === 'asked');
  const people = all.filter((p) => p.state === 'connected');
  const row = (p) => h('button', { class: `row tap-row ${p.unread ? 'unread' : ''}`, onclick: () => openChat(p) },
    avatar(p, p.state === 'connected' ? p.theirConnect : ''),
    h('div', { class: 'body' },
      h('div', { class: 'name-line' }, h('span', { class: 'name' }, p.name), h('span', { class: 'when' }, when(p.at))),
      h('div', { class: 'meta' }, lastLine(p))),
    p.unread ? h('span', { class: 'count' }, p.unread) : null);
  if (!all.length) {
    return [h('h2', { class: 'page-title' }, 'Chats'), h('div', { class: 'empty' },
      h('p', { class: 'empty-title' }, 'No chats yet'),
      h('p', { class: 'sub' }, 'Turn on the radar and connect with someone nearby.'),
      h('button', { class: 'pill', onclick: () => { S.tab = 'radar'; if (!S.radar.on) startRadar(); else render(); } }, 'Open radar'),
      h('button', { class: 'link', onclick: invite }, 'Invite a friend'))];
  }
  return [
    h('h2', { class: 'page-title' }, 'Chats'),
    incomingSection(),
    now.length ? h('div', { class: 'list' }, h('div', { class: 'section' }, 'Waiting'), now.map(row)) : null,
    h('div', { class: 'list' },
      h('div', { class: 'section' }, 'People', h('span', {}, people.length || '')),
      people.length ? people.map(row) : h('p', { class: 'sub' }, 'People who accept your connect request, or whose request you accept, stay here.')),
  ];
}

function chatScreen(p) {
  p.unread = 0;
  const near = onRadar(p.device);
  const where = near ? (near.near === 'here' ? 'Right here' : 'Nearby') : '';
  const status = {
    asked: 'Waiting for them to accept',
    connected: where ? `Connected · ${where.toLowerCase()}` : `Connected${p.met ? ` · met ${when(p.met)}` : ''}`,
    incoming: 'Wants to connect',
  }[p.state];
  const head = h('header', { class: 'chat-head' },
    h('button', { class: 'icon-btn back', 'aria-label': 'Back', onclick: () => { S.chat = null; render(); } }, icon('back')),
    avatar(p, p.state === 'connected' ? p.theirConnect : ''),
    h('div', { class: 'body' }, h('div', { class: 'name' }, p.name), h('div', { class: 'meta' }, status)),
    talking(p) ? h('button', { class: 'icon-btn duel-btn', 'aria-label': `Duel ${p.name}`, onclick: () => challenge(p) }, icon('duel')) : null,
    h('details', { class: 'menu', open: S.menu, ontoggle: (e) => { S.menu = e.target.open; } }, h('summary', { 'aria-label': 'More', class: 'icon-btn' }, icon('more')),
      h('div', { class: 'menu-items' },
        h('button', { onclick: () => { S.menu = false; if (p.state === 'incoming') decline(p); else leave(p); } }, { connected: 'Remove from People', incoming: 'Decline request' }[p.state] || 'Cancel request'),
        h('button', { class: 'danger', onclick: () => { S.menu = false; report(p); } }, 'Report and block'))));

  const before = shownMsgs[p.device] ?? p.msgs.length;
  shownMsgs[p.device] = p.msgs.length;
  const lines = [];
  let prevAt = 0;
  p.msgs.forEach((m, i) => {
    if (m.at - prevAt > 15 * 60000) lines.push(h('p', { class: 'stamp' }, when(m.at)));
    prevAt = m.at;
    const fresh = i >= before ? ' fresh' : '';
    lines.push(m.sys ? h('p', { class: `sys${fresh}` }, m.text)
      : m.duel ? duelBubble(p, m, fresh)
      : m.voice ? voiceBubble(m, fresh)
        : h('p', { class: `bubble${m.mine ? ' mine' : ''}${fresh}` }, m.text));
  });
  const last = [...p.msgs].reverse().find((m) => m.mine);
  if (last?.id || last?.failed) {
    const queued = (p.out || []).find((o) => o.id === last.id);
    const label = last.ok ? 'Delivered' : last.failed ? 'Not sent' : queued?.sent ? 'Sent' : queued ? 'Sending…' : last.id ? 'Not delivered' : ''; // a day of trying is enough
    if (label) {
      let i = lines.length - 1;
      while (i >= 0 && !lines[i].classList.contains('mine')) i--;
      lines.splice(i + 1, 0, h('p', { class: `receipt${last.ok ? ' ok' : ''}${last.failed ? ' bad' : ''}` }, label));
    }
  }
  const bubbles = h('div', { class: 'bubbles', 'aria-live': 'polite' }, lines);

  let bar = null;
  if (p.state === 'connected' && !p.msgs.some((m) => m.mine)) { // nobody knows what to say first
    bar = h('div', { class: 'chips' }, ICEBREAKERS.map((t) => h('button', { class: 'chip', onclick: () => say(p, t) }, t)), h('button', { class: 'chip', onclick: () => challenge(p) }, 'Duel?'));
  } else if (p.state === 'incoming') {
    bar = h('div', { class: 'connect-bar' }, h('span', {}, `${p.name} wants to connect.`),
      h('button', { class: 'pill', onclick: () => decline(p) }, 'Decline'),
      h('button', { class: 'pill hot', onclick: () => accept(p) }, 'Accept'));
  } else if (p.state === 'asked') {
    bar = h('div', { class: 'connect-bar' }, h('span', {}, `Waiting for ${p.name} to accept.`));
  }

  const canType = talking(p);
  const input = h('input', { class: 'text', id: `say-${p.device}`, maxlength: MAX_TEXT, autocomplete: 'off', enterkeyhint: 'send', placeholder: canType ? 'Message' : p.state === 'incoming' ? 'Accept to chat' : 'Waiting…', disabled: !canType, 'aria-label': 'Message' });
  const recording = S.rec && S.rec.device === p.device;
  const composer = recording
    ? h('div', { class: 'composer recording' },
      h('button', { type: 'button', class: 'mic cancel', 'aria-label': 'Cancel recording', onclick: () => stopRecording(false) }, icon('close')),
      h('div', { class: 'rec-info' }, h('span', { class: 'rec-dot' }), h('span', { id: 'rec-time' }, formatDuration((Date.now() - S.rec.start) / 1000)), h('span', { class: 'rec-max' }, `/ ${formatDuration(VOICE_MAX_SECONDS)}`)),
      h('button', { type: 'button', class: 'send', 'aria-label': 'Send voice message', onclick: () => stopRecording(true) }, icon('send')))
    : h('form', {
      class: 'composer', onsubmit: async (e) => {
        e.preventDefault();
        const text = input.value;
        input.value = '';
        if (!(await say(p, text))) {
          const now = document.getElementById(input.id);
          if (now && !now.value) now.value = text;
        }
      },
    }, input,
    h('button', { type: 'button', class: 'mic', disabled: !canType, 'aria-label': 'Record a voice message', onclick: () => startRecording(p) }, icon('mic')),
    h('button', { type: 'submit', class: 'send', disabled: !canType, 'aria-label': 'Send' }, icon('send')));
  return [head, bubbles, bar, composer];
}

function duelBubble(p, m, fresh) {
  const d = m.duel;
  const verdict = { won: 'You won', lost: `${p.name} won`, draw: 'A draw' }[d.result];
  return h('div', { class: `bubble duel-card${m.mine ? ' mine' : ''}${fresh}`, 'data-result': d.result || null },
    h('p', { class: 'duel-title' }, verdict || (m.mine ? 'Duel sent' : 'Duel!')),
    d.result ? h('p', { class: 'duel-score' }, `${d.mine} to ${d.theirs}`) : h('p', { class: 'duel-line' }, m.mine ? `You scored ${d.mine}. Waiting for ${p.name}.` : `${p.name} scored ${d.theirs}. Beat it.`),
    d.result ? h('p', { class: 'duel-line' }, d.text) : null,
    !d.result && !m.mine ? h('button', { class: 'pill hot', onclick: () => answerDuel(p, m) }, 'Play the same round') : null);
}

function voiceBubble(m, fresh) {
  const playing = S.playing === m.id;
  return h('div', { class: `bubble voice${m.mine ? ' mine' : ''}${fresh}` },
    h('button', { class: 'vplay', 'aria-label': playing ? 'Pause voice message' : 'Play voice message', onclick: () => playVoice(m) }, icon(playing ? 'pause' : 'vplay')),
    h('div', { class: 'vbar', 'aria-hidden': 'true' }, h('i', {})),
    h('span', { class: 'vdur' }, formatDuration(m.voice.dur)));
}

function arenaScreen() {
  const a = S.career?.arena || freshCareer().arena;
  const friends = Object.values(S.peers).filter(talking).sort((x, y) => y.at - x.at);
  const waiting = friends.filter((p) => openDuel(p) && !openDuel(p).mine);
  const row = (p) => {
    const open = openDuel(p);
    const mine = open && !open.mine;
    return h('div', { class: `row${mine ? ' challenged' : ''}` }, avatar(p, p.theirConnect),
      h('div', { class: 'body' }, h('div', { class: 'name' }, p.name), h('div', { class: 'meta' }, mine ? `Scored ${open.duel.theirs}. Your turn.` : open ? 'Their turn' : duelRecord(p))),
      h('button', { class: `pill${mine ? ' hot' : ''}${open && !mine ? ' waiting' : ''}`, disabled: !!open && !mine, 'aria-label': `Duel ${p.name}`, onclick: () => challenge(p) }, mine ? 'Play' : open ? 'Waiting…' : 'Duel'));
  };
  return [
    h('section', { class: 'poster' },
      h('div', { class: 'poster-cast', 'aria-hidden': 'true' },
        portrait('horde1', 74, { full: true, side: 'zombie' }), portrait(S.me.device, 104, { full: true, hat: S.me.hat }), portrait('horde2', 74, { full: true, side: 'zombie' })),
      h('h2', { class: 'poster-title' }, 'Hold the light'),
      h('p', { class: 'sub' }, '45 seconds. Three lives. Don’t let them reach you.'),
      h('button', { class: 'go', onclick: practice }, 'Play'),
      h('p', { class: 'poster-best' }, a.best ? `Your best: ${a.best}` : 'No score yet')),
    h('ul', { class: 'howto' },
      h('li', {}, portrait('howto', 46, { full: true, side: 'zombie' }), h('span', {}, h('b', {}, 'Tap zombies'), ' before they reach you')),
      h('li', {}, portrait('person2', 46, { full: true }), h('span', {}, h('b', {}, 'Let people in.'), ' Shooting one costs you')),
      h('li', {}, h('i', { class: 'flare', 'aria-hidden': 'true' }), h('span', {}, h('b', {}, 'Tap a flare'), ' to clear the ground around you'))),
    h('div', { class: 'section' }, 'Duels', waiting.length ? h('span', { class: 'hot-text' }, `${waiting.length} waiting for you`) : null),
    friends.length ? h('div', { class: 'list flat' }, [...waiting, ...friends.filter((p) => !waiting.includes(p))].map(row))
      : h('p', { class: 'sub' }, 'Connect with someone on the radar to duel them.'),
    h('p', { class: 'fine left' }, 'In a duel you both play the same round. The winner’s side counts in Outbreak: a zombie who wins bites, and someone immune who wins cures.'),
  ];
}

function duelRecord(p) {
  const done = p.msgs.filter((m) => m.duel?.result);
  if (!done.length) return 'No duels yet';
  const n = (what) => done.filter((m) => m.duel.result === what).length;
  return `Won ${n('won')} · lost ${n('lost')}`;
}

function resultCard() {
  const x = S.result;
  const extras = [x.dareDone ? 'Daily dare done' : null, x.rankUp ? rankLine(x.rankUp) : null, ...x.unlocked.map((n) => `Badge: ${n}`)].filter(Boolean);
  const close = () => { S.result = null; render(); };
  return h('div', { class: 'result', role: 'dialog', 'aria-label': `You scored ${x.score}` },
    h('p', { class: 'moment-kicker' }, x.lives > 0 ? 'You held the light' : 'They got you'),
    h('p', { class: 'result-score' }, x.score),
    x.isBest ? h('p', { class: 'result-best' }, 'New best') : null,
    h('div', { class: 'stats' },
      h('div', {}, h('b', {}, x.kills), h('span', {}, 'stopped')), h('div', {}, h('b', {}, x.saved), h('span', {}, 'saved')), h('div', {}, h('b', {}, x.best), h('span', {}, 'best combo'))),
    x.xp ? h('p', { class: 'moment-xp' }, `+${x.xp} XP`) : h('p', { class: 'fine' }, 'You’ve earned today’s Arena XP. Duels and new people still pay.'),
    extras.length ? h('ul', { class: 'moment-extras' }, extras.map((t) => h('li', {}, t))) : null,
    h('button', { class: 'go', onclick: practice }, 'Again'),
    h('button', { class: 'go ghost', onclick: close }, 'Done'));
}
const rankLine = (name) => { const hat = HATS[rankOf(S.career.xp).index]; return `Rank up: ${name}. New hat: ${hat.name}`; };

const MOMENTS = {
  bitten: (m) => (m.exposed
    ? ['Betrayed.', `${m.name} was a Sleeper. Nobody could have known. You’re a zombie now.`]
    : ['Bitten.', `${m.name} got you. You’re a zombie now. Go find humans.`]),
  bite: (m) => (m.myRole === 'sleeper'
    ? ['Unseen.', `You bit ${m.name}. They never saw it coming, and you’re still hidden.`]
    : ['Got one.', `You bit ${m.name}.`]),
  cured: (m) => (m.myRole === 'sleeper'
    ? ['Cover blown.', `${m.name} cured you. Everyone you meet from now on sees you’re immune.`]
    : ['Cured.', `${m.name} cured you. Nothing can bite you now.`]),
  cure: (m) => (m.spent
    ? ['Dose used.', `You cured ${m.exposed ? `${m.name}, who was a Sleeper` : m.name}. Your dose is spent, so you’re an ordinary human again.`]
    : ['Saved.', `You cured ${m.exposed ? `${m.name}, who was a Sleeper` : m.name}.`]),
  immune: () => ['Immune.', 'Three allies. Nothing can bite you now. Go cure some zombies.'],
  horde: (m) => (m.exposed ? ['One of yours.', `${m.name} is a Sleeper. They look human to everyone but you.`] : ['Horde.', `You and ${m.name}, both zombies.`]),
  again: (m) => ['Hello again.', m.text],
  won: (m) => ['You win.', `You held out better than ${m.name}.`],
  lost: (m) => ['Beaten.', `${m.name} held out better. Ask for a rematch.`],
  draw: (m) => ['Dead even.', `You and ${m.name} scored the same.`],
  ally: (m) => (m.side === 'human'
    ? [`Ally ${m.allies} of ${ALLIES_FOR_IMMUNITY}`, `${m.name} has your back. ${ALLIES_FOR_IMMUNITY - m.allies} more and you’re immune.`]
    : ['Connected.', `You and ${m.name} keep each other now.`]),
};

function momentCard() {
  const m = S.moment;
  const [big, line] = MOMENTS[m.kind](m);
  const close = () => { clearTimeout(m.timer); S.moment = null; render(); };
  m.timer ||= setTimeout(() => { if (S.moment === m) { S.moment = null; render(); } }, 6000); // from when it's first seen
  const shown = m.shown; // a redraw shouldn't play the entrance again
  m.shown = true;
  const xp = (m.gains || []).reduce((n, g) => n + g.xp, 0);
  const extras = [
    m.dareDone ? 'Daily dare done' : null,
    m.rankUp ? rankLine(m.rankUp) : null,
    ...(m.unlocked || []).map((n) => `Badge: ${n}`),
  ].filter(Boolean);
  const bitten = m.kind === 'bite'; // only what both of us now know: they look like a zombie once I've bitten them
  return h('div', { class: `moment${shown ? ' seen' : ''}`, 'data-kind': m.kind, role: 'dialog', 'aria-label': big, onclick: close },
    h('div', { class: 'versus', 'aria-hidden': 'true' },
      h('span', { class: 'fighter left' }, portrait(S.me.device, 132, { full: true, side: m.side, hat: S.me.hat })),
      h('span', { class: 'clash' }),
      h('span', { class: 'fighter right' }, portrait(m.device, 132, { full: true, side: bitten ? 'zombie' : '', hat: m.hat }))),
    h('p', { class: 'moment-kicker' }, m.kicker),
    m.scores ? h('p', { class: 'moment-scores' }, h('b', {}, m.scores[0]), ' to ', h('b', {}, m.scores[1])) : null,
    h('p', { class: 'moment-big' }, big),
    h('p', { class: 'moment-line' }, line),
    xp ? h('p', { class: 'moment-xp' }, `+${xp} XP`) : null,
    extras.length ? h('ul', { class: 'moment-extras' }, extras.map((x) => h('li', {}, x))) : null,
    h('p', { class: 'moment-tap' }, 'Tap to continue'));
}

function askSheet() {
  const a = S.ask;
  const close = () => { S.ask = null; render(); };
  return h('div', { class: 'sheet-back', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'sheet', role: 'alertdialog', 'aria-label': a.title },
      h('p', { class: 'sheet-title' }, a.title),
      h('p', { class: 'sheet-body' }, a.body),
      h('button', { class: 'go danger-fill', onclick: () => { S.ask = null; render(); a.onYes(); } }, a.label),
      h('button', { class: 'go ghost', onclick: close }, 'Cancel')));
}

function playScreen() {
  const g = S.game;
  if (!g) return [];
  const weekNo = Number(g.week.split('W')[1]);
  const line = {
    human: g.allies.length ? `${ALLIES_FOR_IMMUNITY - Math.min(g.allies.length, ALLIES_FOR_IMMUNITY)} more ${g.allies.length === ALLIES_FOR_IMMUNITY - 1 ? 'ally' : 'allies'} and you’re immune.` : `Connect with ${ALLIES_FOR_IMMUNITY} people to become immune. Avoid zombies.`,
    zombie: g.start === 'zombie' && !g.log.length ? 'You started this week infected. Connect with humans to spread it.' : 'Connect with humans to bite them. Someone immune can cure you.',
    immune: 'Nothing can bite you. Connect with zombies to cure them.',
  }[g.side];
  const pips = Array.from({ length: ALLIES_FOR_IMMUNITY }, (_, i) => h('i', { class: i < g.allies.length ? 'on' : '' }));
  return [
    h('div', { class: 'hero stage' },
      h('div', { class: 'stage-me', 'aria-hidden': 'true' }, portrait(S.me.device, 136, { full: true, side: g.side, hat: S.me.hat })),
      h('p', { class: 'kicker' }, `Outbreak · week ${weekNo}`),
      h('p', { class: 'state' }, sideName(g.side)),
      h('p', { class: 'sub' }, line),
      g.side === 'human' ? h('div', { class: 'pips', 'aria-label': `${g.allies.length} of ${ALLIES_FOR_IMMUNITY} allies` }, pips) : null),
    dareCard(),
    roleCard(g),
    rankCard(),
    h('div', { class: 'stats' },
      h('div', {}, h('b', {}, g.allies.length), h('span', {}, g.allies.length === 1 ? 'ally' : 'allies')),
      h('div', {}, h('b', {}, g.bites), h('span', {}, 'bitten')),
      h('div', {}, h('b', {}, g.cures), h('span', {}, 'cured'))),
    h('div', { class: 'section' }, 'This week', h('span', {}, 'starts over Monday')),
    g.log.length
      ? h('ol', { class: 'timeline' }, g.log.map((e) => h('li', { 'data-kind': e.kind }, h('span', {}, e.text), h('time', {}, when(e.at)))))
      : h('p', { class: 'sub' }, 'Nothing yet. Every connection this week counts.'),
    badgeShelf(),
    h('div', { class: 'section' }, 'How it works'),
    h('ul', { class: 'rules' },
      h('li', { style: '--c:var(--zombie)' }, h('span', { class: 'dot' }), h('span', {}, h('b', {}, 'Zombies'), ' bite the humans they connect with.')),
      h('li', { style: '--c:var(--human)' }, h('span', { class: 'dot' }), h('span', {}, h('b', {}, 'Humans'), ` with ${ALLIES_FOR_IMMUNITY} allies become immune.`)),
      h('li', { style: '--c:var(--immune)' }, h('span', { class: 'dot' }), h('span', {}, h('b', {}, 'Immune'), ' people cure the zombies they connect with.')),
      h('li', { style: '--c:var(--ink)' }, h('span', { class: 'dot' }), h('span', {}, h('b', {}, 'Already connected?'), ' Win a duel and your side counts again.'))),
    h('p', { class: 'fine left' }, 'One phone in ten starts each week as a zombie. Some phones also get a secret role. Your side, role and rank live on this phone only.'),
  ];
}

// ---- progression ----

function rankCard() {
  const c = S.career || freshCareer();
  const r = rankOf(c.xp);
  const streak = streakNow(c);
  return h('div', { class: 'rank', 'aria-label': `${r.name}, ${c.xp} XP` },
    h('div', { class: 'rank-top' },
      h('div', {}, h('p', { class: 'kicker' }, 'Your rank'), h('p', { class: 'rank-name' }, r.name)),
      h('div', { class: `streak${streak ? ' lit' : ''}`, title: 'Days in a row you finished the daily dare' }, h('b', {}, streak), h('span', {}, streak === 1 ? 'day streak' : 'day streak'))),
    h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': r.pct, 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: `width:${r.pct}%` })),
    h('p', { class: 'fine left' }, r.next ? `${c.xp} XP · ${r.toNext} to ${r.next}` : `${c.xp} XP · top rank`),
    h('ol', { class: 'trail', 'aria-label': 'Ranks and the hats they unlock' }, RANKS.map(([xp, name], i) => h('li', { class: i <= r.index ? 'got' : '' }, portrait(S.me.device, 44, { full: true, hat: HATS[i].id }), h('span', {}, name), h('small', {}, `${xp} XP`)))));
}

function dareCard() {
  const d = S.career && dareInfo(S.career);
  if (!d) return null;
  const pips = Array.from({ length: d.need }, (_, i) => h('i', { class: i < d.have ? 'on' : '' }));
  return h('div', { class: `dare${d.done ? ' done' : ''}` },
    h('div', {}, h('p', { class: 'kicker' }, 'Today’s dare'), h('p', { class: 'dare-text' }, d.text)),
    d.done
      ? h('span', { class: 'dare-xp' }, 'Done')
      : h('div', { class: 'dare-right' }, h('span', { class: 'dare-xp' }, `+${XP.dare} XP`), d.need > 1 ? h('div', { class: 'pips small' }, pips) : null));
}

const ROLE_TEXT = {
  sleeper: ['Sleeper', 'You’re a zombie in disguise. Everyone sees you as human, even the people you bite. Connect with humans to bite them without being seen. Someone immune, or a Medic, will cure you and expose you.'],
  medic: ['Medic', 'You have one dose. The first zombie or Sleeper you connect with is cured, and you’re safe from their bite. After that you’re an ordinary human.'],
};

function roleCard(g) {
  if (!g.role) return null;
  const [name, text] = ROLE_TEXT[g.role];
  const show = S.peek;
  const flip = () => {
    S.peek = !S.peek;
    render();
    if (S.peek) setTimeout(() => { if (S.peek) { S.peek = false; render(); } }, 6000);
  };
  return h('button', { class: `secret${show ? ' open' : ''}`, onclick: flip, 'aria-label': show ? `Your secret: ${name}. Tap to hide.` : 'You have a secret role. Tap to look.' },
    h('p', { class: 'kicker' }, 'Your secret'),
    show
      ? [h('p', { class: 'secret-name' }, name), h('p', { class: 'secret-text' }, text)]
      : [h('p', { class: 'secret-name' }, 'Tap to look'), h('p', { class: 'secret-text' }, 'Only you can see this. Make sure nobody is watching.')]);
}

function badgeShelf() {
  const have = new Set(S.career?.badges || []);
  return [
    h('div', { class: 'section' }, 'Badges', h('span', {}, `${have.size} of ${BADGES.length}`)),
    h('ul', { class: 'badges' }, BADGES.map((b) => h('li', { class: have.has(b.id) ? 'got' : '' },
      h('span', { class: 'medal' }, have.has(b.id) ? '★' : '?'),
      h('span', { class: 'b-name' }, have.has(b.id) ? b.name : '???'),
      h('span', { class: 'b-hint' }, b.hint)))),
  ];
}

function youScreen() {
  const nameInput = h('input', { class: 'text', id: 'rename', value: S.me.name, maxlength: MAX_NAME, 'aria-label': 'Your first name' });
  const people = Object.values(S.peers).filter((p) => p.state === 'connected').length;
  return [
    h('header', { class: 'chat-head' },
      h('button', { class: 'icon-btn back', 'aria-label': 'Back', onclick: () => { S.you = false; render(); } }, icon('back')),
      h('div', { class: 'body' }, h('div', { class: 'name' }, 'You'))),
    h('main', { class: 'screen' },
      h('div', { class: 'hero' },
        h('button', { class: 'photo-btn', 'aria-label': S.me.photo ? 'Change your photo' : 'Add a photo', onclick: () => document.getElementById('photo').click() }, avatar(S.me, S.game?.side, 'big', 112), h('span', { class: 'photo-add' }, S.me.photo ? 'Change' : 'Add photo')),
        h('input', { type: 'file', id: 'photo', accept: 'image/*', hidden: true, onchange: (e) => { setPhoto(e.target.files[0]); e.target.value = ''; } }),
        h('p', { class: 'you-name' }, S.me.name),
        h('p', { class: 'sub' }, `${sideName(S.game?.side)} · ${people} ${people === 1 ? 'person' : 'people'}`),
        S.me.photo ? h('button', { class: 'link', onclick: removePhoto }, 'Remove photo') : null),
      h('div', { class: 'section' }, 'Your scout', h('span', {}, 'hats come with ranks')),
      h('div', { class: 'hats' }, HATS.map((x, i) => {
        const locked = i > rankOf(S.career?.xp || 0).index;
        return h('button', { class: `hat${(S.me.hat || 'none') === x.id ? ' on' : ''}`, disabled: locked, 'aria-pressed': String((S.me.hat || 'none') === x.id), 'aria-label': locked ? `${x.name}, unlocks at ${RANKS[i][1]}` : x.name, onclick: () => wearHat(x.id) },
          portrait(S.me.device, 54, { full: true, hat: x.id }), h('span', {}, locked ? RANKS[i][1] : x.name));
      })),
      h('div', { class: 'section' }, 'Name'),
      h('form', {
        class: 'inline-form', onsubmit: async (e) => {
          e.preventDefault();
          S.me.name = cleanName(nameInput.value);
          await store('me', S.me);
          toast('Saved');
        },
      }, nameInput, h('button', { type: 'submit', class: 'pill' }, 'Save')),
      h('div', { class: 'section' }, 'Safety'),
      h('div', { class: 'card' },
        h('p', {}, h('b', {}, 'Meet where other people are,'), ' and tell a friend where you’re going.'),
        h('p', {}, h('b', {}, 'Nobody can message you until you accept,'), ' and you can remove, report or block anyone at any time. Blocked people aren’t told.'),
        h('p', {}, h('b', {}, 'Others never see your exact spot:'), ' only “right here” or “nearby”.')),
      h('div', { class: 'section' }, 'Privacy'),
      h('div', { class: 'card' },
        h('p', {}, h('b', {}, 'Your photo is only for people you connect with.'), ' It’s cut small on this phone and sent sealed. Strangers on the radar see your first name and your scout, which is made from your phone’s random ID.'),
        h('p', {}, h('b', {}, 'Everything lives on this phone.'), ' Your People, chats and game are stored here and nowhere else.'),
        h('p', {}, h('b', {}, 'We keep nothing.'), ' Our server passes sealed messages along without reading them, and forgets them within 10 minutes.'),
        h('p', {}, h('b', {}, 'Clear this site’s data and it’s gone.'), ' Download a copy if you want one.')),
      h('div', { class: 'card list-card' },
        h('button', { 'aria-pressed': String(soundOn()), onclick: () => { setSound(!soundOn()); play('good'); render(); } }, soundOn() ? 'Sound and vibration: on' : 'Sound and vibration: off'),
        h('button', { onclick: download }, 'Download my data'),
        S.blocks.length ? h('button', { onclick: () => { S.blocks = []; changed(); toast('Unblocked everyone'); } }, `Unblock ${S.blocks.length} ${S.blocks.length === 1 ? 'person' : 'people'}`) : null,
        h('button', { class: 'danger', onclick: deleteEverything }, 'Delete everything')),
      h('div', { class: 'section' }, 'About'),
      h('div', { class: 'card list-card' },
        page('safety.html', 'Safety tips and help'),
        page('rules.html', 'Community rules'),
        page('terms.html', 'Terms of use'),
        page('privacy.html', 'Privacy policy'),
        h('a', { href: `mailto:${CONTACT}?subject=Tap` }, `Contact: ${CONTACT}`)),
      h('p', { class: 'fine' }, `Phone ID ${S.me.device.slice(0, 8)}`)),
  ];
}

function download() {
  const people = Object.values(S.peers).map(({ device, name, state, msgs }) => ({ device, name, state, messages: msgs.map(({ duel: d, ...m }) => (d ? { ...m, duel: { mine: d.mine, theirs: d.theirs, result: d.result } } : m)) }));
  const data = { app: 'Tap', exported: new Date().toISOString(), me: { name: S.me.name, device: S.me.device }, people, blocked: S.blocks, outbreak: S.game, career: S.career };
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: 'tap-data.json' });
  document.body.append(a);
  a.click();
  a.remove();
}

function deleteEverything() {
  ask('Delete everything?', 'Your People, chats, game and keys go away from this phone for good. We have nothing to restore them from.', 'Delete everything', doDelete);
}

async function doDelete() {
  S.wiping = true; // nothing may save again
  clearTimeout(saveTimer);
  if (S.radar.on) {
    try { await api('DELETE', '/v1/radar'); } catch { /* it expires on its own */ }
  }
  clearInterval(S.radar.timer);
  localStorage.clear();
  await wipe();
  location.reload();
}

// ---- start ----

// Only one tab can be Tap at a time. Mail is handed out once, so two tabs
// would split your messages between them and overwrite each other's saves.
function claim(steal = false) {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks.request('tap-active', { ifAvailable: !steal, steal }, (lock) => {
      if (!lock) { resolve(false); return undefined; }
      resolve(true);
      return new Promise(() => {}); // held until this page goes away
    }).catch(takenOver); // another tab took over
  });
}

function takenOver() {
  S.elsewhere = true;
  S.round?.stop();
  S.round = null;
  clearInterval(S.radar.timer);
  if (S.radar.watch !== null && navigator.geolocation) navigator.geolocation.clearWatch(S.radar.watch);
  Object.assign(S.radar, { watch: null, timer: null });
  render();
}

async function useHere() {
  await claim(true);
  S.elsewhere = false;
  await start();
}

function elsewhereScreen() {
  return [h('div', { class: 'screen' }, h('div', { class: 'start' },
    parade(),
    h('h1', { class: 'wordmark' }, 'Tap'),
    h('p', { class: 'lede' }, 'Tap is open in another tab or window.'),
    h('button', { class: 'go', onclick: useHere }, 'Use Tap here'),
    h('p', { class: 'fine' }, 'Only one tab can be Tap at a time, so your messages never get split between them.')))];
}

async function boot() {
  indexedDB.deleteDatabase('tap'); // sessions from the old, account-based Tap
  if (!(await claim())) {
    S.elsewhere = true;
    render();
    return;
  }
  await start();
}

let weekTimer = null;
async function start() {
  try {
    S.me = (await load('me')) || null;
    const data = (await load('data')) || {};
    S.peers = data.peers || {};
    S.blocks = data.blocks || [];
    S.reports = data.reports || [];
    S.declined = Object.fromEntries(Object.entries(data.declined || {}).filter(([, no]) => Date.now() - no.at < DAY_MS));
    S.game = data.game || null;
    S.career = data.career || freshCareer();
  } catch {
    S.me = null; // no IndexedDB (some private modes): start fresh
  }
  if (S.me && agreed()) {
    await refreshWeek();
    expireAsks();
    // Older versions had a chat step before connecting. Anyone you were chatting
    // with is simply connected now.
    for (const p of Object.values(S.peers)) {
      if (p.state === 'chat') { p.state = 'connected'; p.met ||= Date.now(); }
      else if (p.state === 'ended') delete S.peers[p.device];
    }
    inboxLoop();
    if (localStorage.getItem('tap.radar') === 'on') startRadar();
  }
  render();
  clearInterval(weekTimer);
  weekTimer = setInterval(async () => { // a new week can start while the app is open
    if (agreed() && S.game && !S.elsewhere) {
      const before = [S.game, S.career?.dare?.day];
      await refreshWeek();
      if (S.game !== before[0] || S.career.dare?.day !== before[1]) changed(); // a new day or week began
    }
  }, 60000);
}

// Back online: don't wait out the slow-down.
window.addEventListener('online', () => {
  if (!S.me || S.elsewhere || !agreed()) return;
  inboxFails = 0;
  inboxTick();
  radarTick();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && !S.elsewhere) inboxTick(); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (S.ask) S.ask = null;
  else if (S.moment) S.moment = null;
  else if (S.result) S.result = null;
  else if (S.card) S.card = '';
  else if (S.chat) S.chat = null;
  else if (S.you) S.you = false;
  else return;
  render();
});
root.addEventListener('click', (e) => { if (e.target.closest('button:not(:disabled)')) play('tap'); });
boot();

// The app opens even with no signal, and quicker on a slow one: the app's own
// files are kept on the phone and used when the network is slow or gone.
// Nothing else is stored, and the files are re-fetched whenever they change.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
