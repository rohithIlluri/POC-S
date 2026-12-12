// Tap, the app: one phone, the one in your hand. Browsers have no
// short-range radio, so a tap goes over a QR code: one phone shows a code,
// the other scans it, and both sign the same handshake the native apps sign
// over BLE. The server still checks nonces, clocks and that the phones are
// in the same place.
import { Phone, P, hooks, h, sleep, REASONS } from './phone.js';

const QR_REFRESH_MS = 12000; // well inside the server's 20 s nonce lifetime
const QR_MEASURE = { distance: 20, transport: 'qr_ble' };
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

// ---- location ----
// Only a geohash-7 cell (about 150 m) ever leaves the phone, and only inside
// a signed tap claim.

let here = '';
let locationAsked = false;
function locate({ prompt = false } = {}) {
  if (!navigator.geolocation) return Promise.resolve('');
  return new Promise((resolve) => {
    const go = () => navigator.geolocation.getCurrentPosition(
      (pos) => { here = P.geohash(pos.coords.latitude, pos.coords.longitude, 7); resolve(here); },
      () => resolve(here),
      { maximumAge: 60000, timeout: 8000 },
    );
    if (prompt) return go();
    // Without a prompt, only read a location the person already allowed.
    navigator.permissions?.query({ name: 'geolocation' })
      .then((p) => (p.state === 'granted' ? go() : resolve(here)), () => resolve(here));
  });
}

// ---- QR codes ----

// A code is a link, so a phone's own camera app can open it too.
const codeLink = (s) => `${location.origin}/#t=${s.nonce}.${s.eph}.${here}`;

function parseCode(text) {
  const m = /#t=([\w-]+)\.([\w-]+)\.([0-9b-hjkmnp-z]{7})?$/.exec(text || '');
  return m && { nonce: m[1], eph: m[2], geohash: m[3] || '' };
}

function drawCode(canvas, text) {
  const qr = window.qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 3;
  canvas.width = canvas.height = (n + quiet * 2) * 8;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * 8, (r + quiet) * 8, 8, 8);
}

// The decoder is big, so it loads only when someone scans on a browser
// without a built-in QR detector.
let jsQRLoaded;
function loadJsQR() {
  jsQRLoaded ??= new Promise((resolve, reject) => {
    document.head.append(h('script', { src: 'vendor/jsQR.js', onload: resolve, onerror: reject }));
  });
  return jsQRLoaded;
}

async function qrDetector() {
  if ('BarcodeDetector' in window) {
    try {
      if ((await window.BarcodeDetector.getSupportedFormats()).includes('qr_code')) {
        const d = new window.BarcodeDetector({ formats: ['qr_code'] });
        return async (video) => (await d.detect(video))[0]?.rawValue;
      }
    } catch { /* fall through to jsQR */ }
  }
  await loadJsQR();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return (video) => {
    const scale = Math.min(1, 640 / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data;
  };
}

// ---- the phone ----

let persistent = true;
let booted = false; // until the saved session loads, draw nothing rather than flash the sign-in screen

class AppPhone extends Phone {
  constructor(root) {
    super(root, 'Tap', { name: '' });
    this.mode = 'home';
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

  render() {
    this.stopTap();
    if (booted) super.render();
  }

  stopTap() {
    this.tapRun?.abort();
    this.tapRun = null;
    this.camera?.getTracks().forEach((t) => t.stop());
    this.camera = null;
  }

  renderOnboarding(screen) {
    super.renderOnboarding(screen);
    if (!persistent) screen.append(h('p', { class: 'small center' }, 'Preview server: accounts reset when it restarts.'));
  }

  renderTap(screen) {
    if (this.result) {
      super.renderTap(screen);
      screen.append(h('button', { class: 'go ghost', onclick: () => this.goTo('home') }, 'Done'));
      return;
    }
    if (this.mode === 'scan') return this.renderScan(screen);
    if (this.mode === 'show') return this.renderShow(screen);
    this.renderHome(screen);
  }

  goTo(mode) {
    Object.assign(this, { mode, result: null });
    this.render();
  }

  // renderHome is the start of a tap: one of you shows a code, the other
  // scans it. Nothing is on screen until someone picks.
  renderHome(screen) {
    const firstTime = !localStorage.getItem('tap.tapped');
    screen.append(
      h('div', { class: 'home' },
        h('h2', {}, 'Met someone?'),
        h('p', { class: 'home-title' }, 'Tap phones.'),
        firstTime && h('p', { class: 'sub' }, 'One of you shows a code, the other scans it. That\'s the whole thing.')),
      h('button', { class: 'go', onclick: () => this.goTo('show') }, 'Show my code'),
      h('button', { class: 'go ghost', onclick: () => this.goTo('scan') }, 'Scan their code'),
      this.side && h('p', { class: 'move home-move' }, ...this.idleLine()),
      this.locationLink(),
    );
  }

  locationLink() {
    if (here) return '';
    return h('p', { class: 'center' }, h('button', {
      class: 'link',
      onclick: async (e) => {
        locationAsked = true;
        e.target.textContent = (await locate({ prompt: true })) ? 'Location on' : 'Location is off in your browser settings';
      },
    }, locationAsked ? 'Location is off' : 'Turn on location (rough area only)'));
  }

  // renderShow shows this phone's code and waits for someone to scan it.
  renderShow(screen) {
    const canvas = h('canvas', { class: 'qr', role: 'img', 'aria-label': 'Your tap code' });
    const line = h('p', { class: 'center sub' }, 'Hold up your phone. They scan this.');
    screen.append(
      h('div', { class: 'qr-wrap' }, canvas),
      line,
      h('p', { class: 'center' }, h('button', { class: 'link', onclick: () => this.goTo('home') }, 'Cancel')),
      this.locationLink(),
    );
    const run = new AbortController();
    this.tapRun = run;
    this.showLoop(canvas, line, run.signal).catch((e) => {
      if (!run.signal.aborted) line.textContent = e.message;
    });
  }

  async showLoop(canvas, line, signal) {
    while (!signal.aborted) {
      const mine = await this.startTap();
      if (signal.aborted) return;
      drawCode(canvas, codeLink(mine));
      const until = Date.now() + QR_REFRESH_MS;
      while (!signal.aborted && Date.now() < until) {
        const res = await fetch(`/v1/tap/relay?nonce=${encodeURIComponent(mine.nonce)}`, {
          headers: { Authorization: `Bearer ${this.token}` }, signal,
        });
        const got = await res.json();
        if (!res.ok) throw new Error(got.error || 'Something went wrong.');
        if (got.scanned) {
          line.textContent = 'Scanned. Tapping…';
          this.tapRun = null; // the tap is under way; a re-render must not cancel it
          return this.finish(mine, { nonce: got.nonce, eph: got.eph_pub }, here || got.geohash);
        }
      }
    }
  }

  // renderScan opens the camera and waits for a code.
  renderScan(screen) {
    const video = h('video', { class: 'cam', playsinline: true, muted: true, autoplay: true });
    const line = h('p', { class: 'center sub' }, 'Point at their code.');
    screen.append(
      h('div', { class: 'qr-wrap' }, video),
      line,
      h('p', { class: 'center' }, h('button', { class: 'link', onclick: () => this.goTo('home') }, 'Cancel')),
    );
    const run = new AbortController();
    this.tapRun = run;
    this.scanLoop(video, line, run.signal).catch((e) => {
      if (run.signal.aborted) return;
      line.textContent = {
        NotAllowedError: 'Camera access is off. Allow it in your browser settings.',
        NotFoundError: 'No camera found on this device.',
      }[e.name] || e.message;
    });
  }

  async scanLoop(video, line, signal) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access.');
    const [detect, stream] = await Promise.all([
      qrDetector(),
      navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false }),
    ]);
    if (signal.aborted) return stream.getTracks().forEach((t) => t.stop());
    this.camera = stream;
    video.srcObject = stream;
    await video.play().catch(() => {});
    while (!signal.aborted) {
      await sleep(150);
      if (video.readyState < 2) continue;
      const code = parseCode(await Promise.resolve(detect(video)).catch(() => null));
      if (!code) continue;
      this.stopTap();
      line.textContent = 'Got it. Tapping…';
      return this.scanned(code);
    }
  }

  // scanned does the scanning phone's half: send our nonce and key to the
  // phone that showed the code, then sign.
  async scanned(code) {
    try {
      const mine = await this.startTap();
      await this.api('POST', '/v1/tap/relay', { to_nonce: code.nonce, nonce: mine.nonce, eph_pub: mine.eph, geohash: here });
      await this.finish(mine, code, here || code.geohash);
    } catch (e) {
      await this.done({ status: 'error', code: e.code, message: e.message });
    }
  }

  async finish(mine, peer, geohash) {
    if (!geohash) return this.done({ status: 'error', code: 'no_location' });
    let r;
    try {
      r = await this.api('POST', '/v1/tap/claim', await this.claim(mine, peer, { ...QR_MEASURE, geohash }));
    } catch (e) {
      r = { status: 'error', code: e.code, message: e.message };
    }
    if (r.status === 'expired') r.code = 'expired';
    await this.done(r);
  }

  async done(r) {
    this.stopTap();
    Object.assign(this, { mode: 'home', result: r, tab: 'tap', open: null });
    if (r.status === 'matched') {
      localStorage.setItem('tap.tapped', '1');
      this.buzz();
      await this.refreshGame(r.receipt.tap_id).catch(() => {});
    }
    this.render();
  }

  async renderYou(screen) {
    await super.renderYou(screen);
    screen.append(
      h('p', { class: 'small' }, 'Your account lives in this browser on this phone. Clearing site data signs you out for good.'),
      h('p', { class: 'small' }, h('a', { href: '/demo.html' }, 'Try the two-phone demo')),
    );
  }
}

REASONS.no_location = 'One of you needs location on to tap.';
REASONS.code_expired = 'That code expired. Ask them to show it again.';
REASONS.code_used = 'Someone else scanned that code first.';

// ---- boot ----

const phone = new AppPhone(document.getElementById('app'));

hooks.changed = async (p) => {
  await p.persist();
  p.render();
};

(async () => {
  const code = parseCode(location.hash);
  if (code) history.replaceState(null, '', location.pathname);
  const [status] = await Promise.all([
    fetch('/v1/status').then((r) => r.json()).catch(() => ({ persistent: true })),
    locate(),
  ]);
  persistent = status.persistent;
  const signedIn = await phone.restore().catch(() => false);
  booted = true;
  phone.render();
  if (code && signedIn) await openCode(code);
})();

// A code opened from the phone's own camera app: finish the tap here. If
// the app was already open, only the hash changes.
async function openCode(code) {
  phone.stopTap();
  await phone.scanned(code);
}
window.addEventListener('hashchange', () => {
  const code = parseCode(location.hash);
  if (!code) return;
  history.replaceState(null, '', location.pathname);
  if (booted && phone.ready) openCode(code);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) phone.stopTap();
  else if (phone.ready && phone.tab === 'tap' && !phone.result) phone.render();
});
