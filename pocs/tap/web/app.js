// Tap, the app. Open it and see who's here. Tap someone; when they tap you
// back, you're connected. Your Outbreak side colours everything.
//
// Browsers can't use Bluetooth to find each other, so "nearby" comes from
// location here: a geohash-8 cell (about 38 x 19 m), and others only ever
// see "here" or "nearby". The native apps will use Bluetooth for the same
// screens and the same API.
import { Phone, P, hooks, h, initial, REASONS, SIDES } from './phone.js';

const RADAR_EVERY_MS = 4000;
const DB = { name: 'tap', store: 'session', key: 'me' };

// ---- this phone's session, kept in IndexedDB ----
// The device key is a non-extractable CryptoKey: IndexedDB can hold it, but
// nothing, this page included, can read the private key out.

function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB.name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(DB.store);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const req = fn(open.result.transaction(DB.store, mode).objectStore(DB.store));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    };
  });
}
const loadSession = () => idb('readonly', (s) => s.get(DB.key)).catch(() => null);
const saveSession = (v) => idb('readwrite', (s) => s.put(v, DB.key));
const clearSession = () => idb('readwrite', (s) => s.delete(DB.key));

// Matches already shown, so a reload doesn't celebrate them twice.
const seen = new Set(JSON.parse(localStorage.getItem('tap.seen') || '[]'));
function markSeen(id) {
  seen.add(id);
  localStorage.setItem('tap.seen', JSON.stringify([...seen].slice(-50)));
}

REASONS.not_nearby = "They're not nearby anymore.";
REASONS.radar_off = 'Your radar is off.';

let persistent = true;
let booted = false; // until the saved session loads, draw nothing rather than flash the sign-in screen

class AppPhone extends Phone {
  constructor(root) {
    super(root, 'Tap', { name: '' });
    this.radar = { on: localStorage.getItem('tap.radar') === 'on', people: null, error: '' };
  }

  async restore() {
    const s = await loadSession();
    if (!s?.token) return false;
    Object.assign(this, { token: s.token, user: s.user, deviceId: s.deviceId, key: { privateKey: s.privateKey, publicKey: s.publicKey } });
    try {
      this.user = (await this.api('GET', '/v1/me')).user;
    } catch (e) {
      if (e.status !== 401) throw e;
      await clearSession(); // the account was deleted, or the server forgot it
      Object.assign(this, { token: '', user: null, deviceId: null });
      return false;
    }
    await this.refreshGame();
    return true;
  }

  persist() {
    if (!this.ready) return clearSession();
    return saveSession({ token: this.token, user: this.user, deviceId: this.deviceId, privateKey: this.key.privateKey, publicKey: this.key.publicKey });
  }

  // ---- frame ----

  tabList() { return [['tap', 'Radar'], ['people', 'People'], ['play', 'Outbreak']]; }

  statusBar() {
    const bar = h('div', { class: 'status' }, h('span', { class: 'brand' }, 'Tap'));
    if (this.user) {
      bar.append(h('span', { class: 'status-right' },
        h('span', { class: 'side' }, ...this.sideLabel()),
        h('button', { class: 'me', 'aria-label': 'You and settings', onclick: () => { this.tab = 'you'; this.render(); } }, initial(this.user.display_name))));
    }
    return bar;
  }

  sideLabel() {
    return this.side ? [h('i', { class: 'dot' }), SIDES[this.side]] : [];
  }

  render() {
    if (!booted) return;
    if (this.radarRun && (this.tab !== 'tap' || this.result || !this.radar.on)) {
      if (!this.result) this.goInvisible(); // left the radar
      this.stopRadar();
    }
    super.render();
  }

  renderOnboarding(screen) {
    super.renderOnboarding(screen);
    screen.querySelector('.sub').textContent = 'The only social network where everyone you know, you met.';
    if (!persistent) screen.append(h('p', { class: 'small center' }, 'Preview server: accounts reset when it restarts.'));
  }

  // ---- radar ----

  renderTap(screen) {
    if (this.result) {
      super.renderTap(screen);
      screen.append(h('button', { class: 'go ghost', onclick: () => { this.result = null; this.render(); } }, 'Done'));
      return;
    }
    if (!this.radar.on) return this.renderRadarOff(screen);
    const list = h('div', { class: 'radar-list' });
    screen.append(
      h('div', { class: 'radar' }, h('div', { class: 'sweep' }), h('div', { class: 'radar-dot' })),
      list,
      h('p', { class: 'center' }, h('button', { class: 'link', onclick: () => this.setRadar(false) }, 'Turn off radar')),
    );
    this.radarList = list;
    this.paintRadar();
    this.startRadar();
  }

  renderRadarOff(screen) {
    screen.append(
      h('div', { class: 'home' },
        h('div', { class: 'radar idle' }, h('div', { class: 'radar-dot' })),
        h('p', { class: 'home-title' }, "See who's here."),
        h('p', { class: 'sub' }, 'Turn on your radar to see people nearby with Tap open. They see you too, only while your radar is on, and never where you are.')),
      h('button', { class: 'go', onclick: () => this.setRadar(true) }, 'Turn on radar'),
      this.radar.error && h('p', { class: 'center small' }, this.radar.error),
    );
  }

  setRadar(on) {
    localStorage.setItem('tap.radar', on ? 'on' : 'off');
    Object.assign(this.radar, { on, people: null, error: '' });
    if (!on) this.goInvisible();
    this.render();
  }

  startRadar() {
    if (this.radarRun) return;
    const run = { stop: false };
    this.radarRun = run;
    if (navigator.geolocation) {
      run.watch = navigator.geolocation.watchPosition(
        (pos) => {
          this.here = P.geohash(pos.coords.latitude, pos.coords.longitude, 8);
          if (!run.polled) this.pollRadar(run);
        },
        (err) => {
          if (err.code === err.PERMISSION_DENIED) {
            this.radar.error = 'Tap needs your location to find people nearby. Allow it in your browser settings, then turn the radar on again.';
            this.setRadar(false);
          }
        },
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 },
      );
    } else {
      this.radar.error = "This browser can't share location.";
      this.setRadar(false);
      return;
    }
    run.timer = setInterval(() => this.pollRadar(run), RADAR_EVERY_MS);
  }

  stopRadar() {
    const run = this.radarRun;
    if (!run) return;
    run.stop = true;
    clearInterval(run.timer);
    if (run.watch != null) navigator.geolocation.clearWatch(run.watch);
    this.radarRun = null;
  }

  // goInvisible takes this phone off everyone's radar right away, rather
  // than waiting for its presence to go stale.
  goInvisible() {
    if (!this.token) return;
    fetch('/v1/radar', { method: 'DELETE', headers: { Authorization: `Bearer ${this.token}` }, keepalive: true }).catch(() => {});
  }

  async pollRadar(run) {
    if (run.stop || !this.here || run.busy) return;
    run.busy = run.polled = true;
    try {
      const v = await this.api('POST', '/v1/radar', { device_id: this.deviceId, geohash: this.here });
      if (run.stop) return;
      const fresh = (v.matches || []).find((m) => !seen.has(m.tap_id));
      if (fresh) return this.matched({ status: 'matched', receipt: { tap_id: fresh.tap_id }, tap_count: fresh.tap_count, peer: fresh.peer });
      this.radar.people = v.people || [];
      this.paintRadar();
    } catch (e) {
      if (e.status === 401) return;
      this.radar.people ??= [];
      this.paintRadar(e.message);
    } finally {
      run.busy = false;
    }
  }

  paintRadar(problem) {
    const list = this.radarList;
    if (!list?.isConnected) return;
    const people = this.radar.people;
    if (!people) return list.replaceChildren(h('p', { class: 'center sub' }, 'Looking around…'));
    if (!people.length) {
      return list.replaceChildren(
        h('p', { class: 'center radar-empty' }, 'Nobody nearby yet.'),
        h('p', { class: 'center small' }, problem || 'Anyone within about 100 m with Tap open shows up here.'),
      );
    }
    list.replaceChildren(...people.map((p) => this.radarRow(p)));
  }

  radarRow(p) {
    const meta = [p.near === 'here' ? 'Right here' : 'Nearby'];
    if (p.tap_count) meta.push(`met ${p.tap_count === 1 ? 'once' : `${p.tap_count} times`}`);
    if (p.state === 'received') meta.unshift('Tapped you');
    let action;
    if (p.state === 'received') {
      action = h('span', { class: 'row-buttons' },
        h('button', { class: 'pill', onclick: () => this.tapPerson(p) }, 'Tap back'),
        h('button', { class: 'more-btn', 'aria-label': `Turn down ${p.display_name}`, onclick: () => this.untap(p) }, '✕'));
    } else if (p.state === 'sent') {
      action = h('button', { class: 'pill waiting', 'aria-label': `Cancel tap on ${p.display_name}`, onclick: () => this.untap(p) }, 'Waiting');
    } else {
      action = h('button', { class: 'pill', onclick: () => this.tapPerson(p) }, 'Tap');
    }
    return h('div', { class: `row${p.state === 'received' ? ' incoming' : ''}` },
      h('div', { class: 'avatar', 'data-side': p.game || (p.tap_count ? 'human' : '') }, initial(p.display_name)),
      h('div', { class: 'body' }, h('div', { class: 'name' }, p.display_name), h('div', { class: 'meta' }, meta.join(' · '))),
      action);
  }

  async tapPerson(p) {
    try {
      const r = await this.api('POST', '/v1/radar/tap', { user_id: p.user_id, device_id: this.deviceId });
      if (r.status === 'matched') return this.matched(r);
      p.state = 'sent';
      this.paintRadar();
    } catch (e) {
      if (e.code === 'not_nearby') this.radar.people = this.radar.people.filter((x) => x.user_id !== p.user_id);
      this.paintRadar(REASONS[e.code] || e.message);
    }
  }

  async untap(p) {
    await this.api('DELETE', `/v1/radar/tap/${encodeURIComponent(p.user_id)}`).catch(() => {});
    p.state = '';
    this.paintRadar();
  }

  async matched(r) {
    markSeen(r.receipt.tap_id);
    this.stopRadar();
    this.radar.people = null; // stale now: redraw from the next refresh
    Object.assign(this, { result: r, tab: 'tap', open: null });
    this.buzz();
    await this.refreshGame(r.receipt.tap_id).catch(() => {});
    this.render();
  }

  // ---- other tabs ----

  // Outbreak is the whole Play tab now.
  async renderPlay(screen) {
    await this.refreshGame();
    screen.append(this.renderOutbreak(this.game));
  }

  async renderYou(screen) {
    await super.renderYou(screen);
    screen.append(h('p', { class: 'small' }, 'Your account lives in this browser on this phone. Clearing site data signs you out for good.'));
  }
}

// ---- boot ----

const phone = new AppPhone(document.getElementById('app'));

hooks.changed = async (p) => {
  await p.persist();
  p.render();
};

(async () => {
  const status = await fetch('/v1/status').then((r) => r.json()).catch(() => ({ persistent: true }));
  persistent = status.persistent;
  await phone.restore().catch(() => false);
  booted = true;
  phone.render();
})();

// You're on the radar only while it's on screen.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    phone.stopRadar();
    if (phone.radar.on) phone.goInvisible();
  } else if (phone.ready && phone.tab === 'tap' && !phone.result) {
    phone.render();
  }
});
window.addEventListener('pagehide', () => phone.radar.on && phone.goInvisible());
